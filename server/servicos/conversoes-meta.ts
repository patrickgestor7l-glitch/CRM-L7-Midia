/**
 * Avisar vendas ao Meta (Conversions API) — C-12 + conector Meta.
 *
 * O CRM registra a venda (evento_conversao, por gatilho) e uma CÓPIA vai ao
 * Meta (RN-TRACK-01): falha aqui nunca mexe na venda. Caminho: action_source
 * "chat" + telefone com hash SHA-256 (sem Cloud API oficial não há o caminho
 * "business_messaging" com ctwa_clid). Token só no backend, cifrado; nunca em
 * log nem em mensagem de erro.
 */
import { createHash } from 'node:crypto';
import { comTenant, semTenant, type Cliente } from '../db/conexao.ts';
import type { IntegracaoMetaDTO, RegraEventoMetaDTO } from '../compartilhado/tipos.ts';
import { cifrarCredencial, decifrarCredencial } from '../lib/crypto.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import { log } from '../lib/logger.ts';

export interface ConfigMeta {
  /** https://graph.facebook.com (trocável nos testes). */
  graphUrl: string;
  versao: string;
}
export const META_PADRAO: ConfigMeta = { graphUrl: 'https://graph.facebook.com', versao: 'v25.0' };

/** O Meta recusa eventos com mais de 7 dias. */
const IDADE_MAXIMA_S = 7 * 86400;
const MAX_TENTATIVAS = 6;

const sha256 = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');

/** Telefone normalizado como o Meta pede: só dígitos, com DDI, sem "+". */
export function hashTelefone(e164: string): string {
  return sha256(e164.replace(/\D/g, ''));
}

/** Corpo do evento de venda. Exportado para os testes. */
export function montarEventoCompra(d: {
  eventoId: string; ocorridoEm: Date; telefoneE164: string; contatoId: string; valorCents: number | null; moeda: string;
  primeiroNome?: string | null;
  /** Nome do evento de regra (etapa/ganho/perdido). Ausente = venda ("Purchase", sempre com valor). */
  nomeEvento?: string | null;
}): Record<string, unknown> {
  const userData: Record<string, string[]> = {
    ph: [hashTelefone(d.telefoneE164)],
    external_id: [sha256(d.contatoId)],
  };
  const fn = d.primeiroNome?.trim().toLowerCase();
  if (fn) userData['fn'] = [sha256(fn)];
  const regra = Boolean(d.nomeEvento);
  return {
    event_name: d.nomeEvento || 'Purchase',
    event_time: Math.floor(d.ocorridoEm.getTime() / 1000),
    event_id: d.eventoId,
    action_source: 'chat',
    user_data: userData,
    // Evento de regra sem valor vai sem valor (como no sistema antigo); a venda sempre leva valor.
    custom_data: regra && d.valorCents == null ? {} : { currency: d.moeda, value: (d.valorCents ?? 0) / 100 },
  };
}

type RespostaMeta = { ok: true } | { ok: false; definitivo: boolean; erro: string };

async function postarMeta(cfg: ConfigMeta, datasetId: string, token: string, corpo: Record<string, unknown>): Promise<RespostaMeta> {
  let resp: Response;
  try {
    resp = await fetch(`${cfg.graphUrl}/${cfg.versao}/${datasetId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { ok: false, definitivo: false, erro: 'Sem resposta do Meta (rede). Nova tentativa em instantes.' };
  }
  if (resp.ok) return { ok: true };
  let msg = `O Meta recusou (HTTP ${resp.status}).`;
  try {
    const j = (await resp.json()) as { error?: { message?: string; error_user_msg?: string } };
    const m = j.error?.error_user_msg || j.error?.message;
    // Mensagem do Meta, sem eco de token (o Meta não devolve o token; por garantia, corta qualquer "EAA…").
    if (m) msg = `O Meta recusou: ${m.replace(/EAA[A-Za-z0-9]+/g, '[token]').slice(0, 300)}`;
  } catch { /* corpo não-JSON */ }
  const definitivo = resp.status >= 400 && resp.status < 500 && resp.status !== 429;
  return { ok: false, definitivo, erro: msg };
}

// ─────────────────────────── Configuração ───────────────────────────

export async function obterIntegracaoMeta(c: Cliente, chaveDisponivel: boolean): Promise<IntegracaoMetaDTO> {
  const cfg = await c.query<{ dataset_id: string; ativa: boolean; atualizado_em: Date }>(
    'SELECT dataset_id, ativa, atualizado_em FROM integracao_meta WHERE empresa_id = tenant_atual()');
  const resumo = await c.query<{ estado: string; n: number }>(
    `SELECT estado, count(*)::int AS n FROM entrega_conversao
      WHERE destino = 'meta' AND atualizado_em > now() - interval '30 days' GROUP BY estado`);
  const recentes = await c.query(
    `SELECT e.id, e.estado, e.erro, e.enviado_em, e.tentativas, ev.ocorrido_em, ev.valor_cents, ev.moeda,
            coalesce(ev.nome_evento, 'Purchase') AS nome_evento,
            coalesce(ct.nome, ct.telefone_e164) AS contato
       FROM entrega_conversao e
       JOIN evento_conversao ev ON ev.id = e.evento_id
       JOIN contato ct ON ct.id = ev.contato_id
      WHERE e.destino = 'meta'
      ORDER BY ev.ocorrido_em DESC
      LIMIT 20`);
  const n = (s: string) => resumo.rows.find((r) => r.estado === s)?.n ?? 0;
  const linha = cfg.rows[0];
  return {
    configurada: Boolean(linha),
    datasetId: linha?.dataset_id ?? null,
    ativa: linha?.ativa ?? false,
    atualizadoEm: linha ? linha.atualizado_em.toISOString() : null,
    chaveDisponivel,
    resumo: { enviados: n('enviado'), pendentes: n('pendente') + n('processando'), falhas: n('falha'), ignorados: n('ignorado') },
    recentes: recentes.rows.map((r) => ({
      id: String(r['id']),
      contato: String(r['contato']),
      evento: String(r['nome_evento']),
      valorCents: r['valor_cents'] == null ? null : Number(r['valor_cents']),
      moeda: String(r['moeda']),
      ocorridoEm: (r['ocorrido_em'] as Date).toISOString(),
      estado: r['estado'] as IntegracaoMetaDTO['recentes'][number]['estado'],
      erro: (r['erro'] as string | null) ?? null,
      enviadoEm: r['enviado_em'] ? (r['enviado_em'] as Date).toISOString() : null,
    })),
  };
}

export async function salvarIntegracaoMeta(
  c: Cliente, d: { datasetId: string; token: string | null; ativa: boolean }, usuarioId: string, chaveMestra: Buffer,
): Promise<void> {
  const atual = await c.query('SELECT 1 FROM integracao_meta WHERE empresa_id = tenant_atual()');
  if (!atual.rows[0] && !d.token) throw new ErroHttp(422, 'token_obrigatorio', 'Cole o token de acesso do Meta.');
  if (d.token) {
    await c.query(
      `INSERT INTO integracao_meta (empresa_id, dataset_id, token_cifrado, ativa, atualizado_por)
       VALUES (tenant_atual(), $1, $2, $3, $4)
       ON CONFLICT (empresa_id) DO UPDATE SET dataset_id = EXCLUDED.dataset_id, token_cifrado = EXCLUDED.token_cifrado,
         ativa = EXCLUDED.ativa, atualizado_por = EXCLUDED.atualizado_por, atualizado_em = now()`,
      [d.datasetId, cifrarCredencial(d.token, chaveMestra), d.ativa, usuarioId]);
  } else {
    await c.query(
      `UPDATE integracao_meta SET dataset_id = $1, ativa = $2, atualizado_por = $3, atualizado_em = now() WHERE empresa_id = tenant_atual()`,
      [d.datasetId, d.ativa, usuarioId]);
  }
  if (d.ativa) {
    // Vendas dos últimos 7 dias que ainda não foram ao Meta (o Meta não aceita mais antigas).
    await c.query(
      `INSERT INTO entrega_conversao (empresa_id, evento_id, destino)
       SELECT ev.empresa_id, ev.id, 'meta' FROM evento_conversao ev
        WHERE ev.ocorrido_em > now() - interval '7 days'
          AND NOT EXISTS (SELECT 1 FROM entrega_conversao e WHERE e.evento_id = ev.id AND e.destino = 'meta')`);
  }
}

export async function excluirIntegracaoMeta(c: Cliente): Promise<void> {
  await c.query('DELETE FROM integracao_meta WHERE empresa_id = tenant_atual()');
  await c.query(`UPDATE entrega_conversao SET estado = 'ignorado', erro = 'Integração removida.', atualizado_em = now()
                  WHERE destino = 'meta' AND estado = 'pendente'`);
}

/** Falha → pendente de novo. Mesmo event_id: o Meta não conta duas vezes. */
export async function reenviarEntrega(c: Cliente, id: string): Promise<void> {
  const r = await c.query(
    `UPDATE entrega_conversao SET estado = 'pendente', proxima_em = now(), tentativas = 0, erro = NULL, atualizado_em = now()
      WHERE id = $1 AND estado IN ('falha', 'ignorado') RETURNING id`, [id]);
  if (!r.rows[0]) throw naoEncontrado('Envio não encontrado ou já enviado.');
}

/** Evento de teste: aparece só em "Eventos de teste" no Gerenciador de Eventos (test_event_code). */
export async function enviarTesteMeta(c: Cliente, codigoTeste: string, chaveMestra: Buffer, cfg: ConfigMeta): Promise<void> {
  const r = await c.query<{ dataset_id: string; token_cifrado: string }>(
    'SELECT dataset_id, token_cifrado FROM integracao_meta WHERE empresa_id = tenant_atual()');
  const m = r.rows[0];
  if (!m) throw new ErroHttp(409, 'nao_configurada', 'Salve o ID do conjunto de dados e o token primeiro.');
  const evento = {
    event_name: 'Purchase',
    event_time: Math.floor(Date.now() / 1000),
    event_id: `teste-${Date.now()}`,
    action_source: 'chat',
    user_data: { external_id: [sha256('teste-crm-l7')] },
    custom_data: { currency: 'BRL', value: 1 },
  };
  const res = await postarMeta(cfg, m.dataset_id, decifrarCredencial(m.token_cifrado, chaveMestra), { data: [evento], test_event_code: codigoTeste });
  if (!res.ok) throw new ErroHttp(502, 'meta_recusou', res.erro);
}

// ─────────────────────────── Worker ───────────────────────────

async function processar(c: Cliente, id: string, chaveMestra: Buffer, cfg: ConfigMeta): Promise<'enviado' | 'falha' | 'adiado' | 'ignorado'> {
  const r = await c.query<{
    estado: string; tentativas: number; evento_id: string; ocorrido_em: Date; valor_cents: string | null; moeda: string;
    contato_id: string; telefone_e164: string; nome: string | null; nome_evento: string | null; dataset_id: string | null; token_cifrado: string | null; ativa: boolean | null;
  }>(
    `SELECT e.estado, e.tentativas, ev.id AS evento_id, ev.ocorrido_em, ev.valor_cents, ev.moeda, ev.nome_evento,
            ct.id AS contato_id, ct.telefone_e164, ct.nome, m.dataset_id, m.token_cifrado, m.ativa
       FROM entrega_conversao e
       JOIN evento_conversao ev ON ev.id = e.evento_id
       JOIN contato ct ON ct.id = ev.contato_id
       LEFT JOIN integracao_meta m ON m.empresa_id = e.empresa_id
      WHERE e.id = $1 FOR UPDATE OF e`, [id]);
  const x = r.rows[0];
  if (!x || x.estado !== 'processando') return 'ignorado';
  const marcar = (estado: string, erro: string | null, extra = '') =>
    c.query(`UPDATE entrega_conversao SET estado = $2, erro = $3, atualizado_em = now()${extra} WHERE id = $1`, [id, estado, erro]);

  if (!x.dataset_id || !x.token_cifrado || !x.ativa) {
    await marcar('ignorado', 'Integração com o Meta desligada.');
    return 'ignorado';
  }
  if (Date.now() / 1000 - x.ocorrido_em.getTime() / 1000 > IDADE_MAXIMA_S) {
    await marcar('ignorado', 'Evento com mais de 7 dias: o Meta não aceita mais.');
    return 'ignorado';
  }
  const evento = montarEventoCompra({
    eventoId: x.evento_id, ocorridoEm: x.ocorrido_em, telefoneE164: x.telefone_e164, contatoId: x.contato_id,
    valorCents: x.valor_cents == null ? null : Number(x.valor_cents), moeda: x.moeda, primeiroNome: x.nome?.split(/\s+/)[0] ?? null,
    nomeEvento: x.nome_evento,
  });
  const res = await postarMeta(cfg, x.dataset_id, decifrarCredencial(x.token_cifrado, chaveMestra), { data: [evento] });
  if (res.ok) {
    await marcar('enviado', null, ', enviado_em = now()');
    return 'enviado';
  }
  if (res.definitivo || x.tentativas >= MAX_TENTATIVAS) {
    await marcar('falha', res.erro);
    return 'falha';
  }
  // Tenta de novo: 1, 2, 4, 8, 16 min.
  await c.query(
    `UPDATE entrega_conversao SET estado = 'pendente', erro = $2, atualizado_em = now(),
            proxima_em = now() + make_interval(mins => $3) WHERE id = $1`,
    [id, res.erro, 2 ** Math.max(0, x.tentativas - 1)]);
  return 'adiado';
}

/** Um ciclo do worker. Exportado para os testes. */
export async function despacharConversoes(chaveMestra: Buffer, cfg: ConfigMeta = META_PADRAO, lote = 20): Promise<Record<string, number>> {
  const cont: Record<string, number> = { enviado: 0, falha: 0, adiado: 0, ignorado: 0 };
  const linhas = await semTenant((c) =>
    c.query<{ id: string; empresa_id: string }>('SELECT id, empresa_id FROM conversao_reivindicar($1)', [lote]));
  for (const l of linhas.rows) {
    const d = await comTenant({ empresaId: l.empresa_id, usuarioId: null }, (c) => processar(c, l.id, chaveMestra, cfg))
      .catch(async (e) => {
        log.error('conversão Meta: falha inesperada', { erro: (e as Error).message });
        await comTenant({ empresaId: l.empresa_id, usuarioId: null }, (c) => c.query(
          `UPDATE entrega_conversao SET estado = 'falha', erro = 'Erro interno ao enviar.', atualizado_em = now()
            WHERE id = $1 AND estado = 'processando'`, [l.id])).catch(() => {});
        return 'falha' as const;
      });
    cont[d] = (cont[d] ?? 0) + 1;
  }
  return cont;
}

let timer: ReturnType<typeof setTimeout> | null = null;

export function iniciarWorkerConversoes(chaveMestra: Buffer, cfg: ConfigMeta = META_PADRAO, intervaloMs = 10_000): void {
  const ciclo = async () => {
    try { await despacharConversoes(chaveMestra, cfg); } catch (e) {
      log.error('worker de conversões Meta', { erro: (e as Error).message });
    }
    timer = setTimeout(() => void ciclo(), intervaloMs);
  };
  timer = setTimeout(() => void ciclo(), intervaloMs);
  log.info('worker de conversões Meta iniciado', { intervaloMs });
}

export function pararWorkerConversoes(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

// ─────────────────────────── Regras: evento por etapa / ganho / perdido ───────────────────────────

export interface DadosRegra {
  nomeEvento: string;
  gatilho: 'etapa' | 'ganho' | 'perdido';
  etapaId: string | null;
  valorModo: 'nenhum' | 'fixo' | 'oportunidade';
  valorCents: number | null;
  ativa: boolean;
}

function paraRegra(r: Record<string, unknown>): RegraEventoMetaDTO {
  return {
    id: String(r['id']), nomeEvento: String(r['nome_evento']), gatilho: r['gatilho'] as DadosRegra['gatilho'],
    etapaId: (r['etapa_id'] as string | null) ?? null, etapaNome: (r['etapa_nome'] as string | null) ?? null,
    funilNome: (r['funil_nome'] as string | null) ?? null,
    valorModo: r['valor_modo'] as DadosRegra['valorModo'], valorCents: r['valor_cents'] == null ? null : Number(r['valor_cents']),
    ativa: Boolean(r['ativa']), disparos: Number(r['disparos'] ?? 0),
  };
}

const SELECT_REGRA = `
  SELECT g.*, e.nome AS etapa_nome, p.nome AS funil_nome,
         (SELECT count(*)::int FROM evento_conversao ev WHERE ev.regra_id = g.id) AS disparos
    FROM regra_evento_meta g
    LEFT JOIN etapa e ON e.id = g.etapa_id
    LEFT JOIN pipeline p ON p.id = e.pipeline_id`;

export async function listarRegrasMeta(c: Cliente): Promise<RegraEventoMetaDTO[]> {
  const r = await c.query(`${SELECT_REGRA} WHERE g.excluida_em IS NULL ORDER BY g.criada_em`);
  return r.rows.map(paraRegra);
}

async function validarRegra(c: Cliente, d: DadosRegra, ignorarId: string | null): Promise<void> {
  if (d.nomeEvento.toLowerCase() === 'purchase') {
    throw new ErroHttp(422, 'nome_reservado', 'A venda ganha já vai ao Meta como "Purchase" automaticamente. Escolha outro nome.');
  }
  if (d.gatilho === 'etapa') {
    const e = await c.query('SELECT 1 FROM etapa WHERE id = $1 AND excluida_em IS NULL', [d.etapaId]);
    if (!e.rows[0]) throw new ErroHttp(422, 'etapa_invalida', 'Escolha uma etapa do funil.');
  }
  if (d.valorModo === 'fixo' && d.valorCents == null) throw new ErroHttp(422, 'valor_obrigatorio', 'Informe o valor do evento.');
  const dup = await c.query(
    `SELECT 1 FROM regra_evento_meta WHERE excluida_em IS NULL AND lower(nome_evento) = lower($1)
        AND gatilho = $2 AND etapa_id IS NOT DISTINCT FROM $3 AND id IS DISTINCT FROM $4`,
    [d.nomeEvento, d.gatilho, d.etapaId, ignorarId]);
  if (dup.rows[0]) throw new ErroHttp(409, 'regra_duplicada', 'Já existe uma regra igual.');
}

export async function criarRegraMeta(c: Cliente, d: DadosRegra): Promise<RegraEventoMetaDTO> {
  await validarRegra(c, d, null);
  const r = await c.query<{ id: string }>(
    `INSERT INTO regra_evento_meta (empresa_id, nome_evento, gatilho, etapa_id, valor_modo, valor_cents, ativa)
     VALUES (tenant_atual(), $1, $2, $3, $4, $5, $6) RETURNING id`,
    [d.nomeEvento, d.gatilho, d.gatilho === 'etapa' ? d.etapaId : null, d.valorModo, d.valorModo === 'fixo' ? d.valorCents : null, d.ativa]);
  return paraRegra((await c.query(`${SELECT_REGRA} WHERE g.id = $1`, [r.rows[0]!.id])).rows[0]!);
}

export async function atualizarRegraMeta(c: Cliente, id: string, d: DadosRegra): Promise<RegraEventoMetaDTO> {
  await validarRegra(c, d, id);
  const r = await c.query(
    `UPDATE regra_evento_meta SET nome_evento = $2, gatilho = $3, etapa_id = $4, valor_modo = $5, valor_cents = $6, ativa = $7
      WHERE id = $1 AND excluida_em IS NULL RETURNING id`,
    [id, d.nomeEvento, d.gatilho, d.gatilho === 'etapa' ? d.etapaId : null, d.valorModo, d.valorModo === 'fixo' ? d.valorCents : null, d.ativa]);
  if (!r.rows[0]) throw naoEncontrado('Regra não encontrada.');
  return paraRegra((await c.query(`${SELECT_REGRA} WHERE g.id = $1`, [id])).rows[0]!);
}

/** Fica no banco (excluida_em): os eventos já disparados apontam para ela. */
export async function excluirRegraMeta(c: Cliente, id: string): Promise<void> {
  const r = await c.query('UPDATE regra_evento_meta SET excluida_em = now(), ativa = false WHERE id = $1 AND excluida_em IS NULL RETURNING id', [id]);
  if (!r.rows[0]) throw naoEncontrado('Regra não encontrada.');
}
