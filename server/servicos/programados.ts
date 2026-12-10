/**
 * Mensagem agendada (numa conversa) e envio em massa (campanha).
 *
 * No horário, cada envio_programado vira uma mensagem comum via
 * registrarMensagem — a mesma porta da caixa de entrada: envio real só pela
 * outbox, simulado só no canal simulado, e as travas de honestidade valem.
 * O ritmo da campanha (máx. 10/min, intervalo aleatório) é decisão do Patrick
 * e fica garantido também no banco (programado_reivindicar).
 */
import { comTenant, semTenant, type Cliente } from '../db/conexao.ts';
import type { CampanhaDTO, EnvioProgramadoDTO } from '../compartilhado/tipos.ts';
import { aplicarVariaveis } from '../compartilhado/variaveis.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import { log } from '../lib/logger.ts';
import { abrirConversaDoContato, registrarMensagem } from './conversas.ts';
import { cutucarEnvio } from './envio.ts';
import { aposEnviar, conferirAntesDeEnviar } from './automacoes.ts';

export const MAX_DESTINATARIOS = 1000;
/** Intervalo aleatório entre mensagens da campanha: 4 a 8 s (média 6 s = 10 por minuto). */
const INTERVALO_MIN_S = 4;
const INTERVALO_MAX_S = 8;
const ESPERA_SEM_CANAL_MIN = 5;

const iso = (v: unknown) => (v == null ? null : (v as Date).toISOString());

function paraProgramado(r: Record<string, unknown>): EnvioProgramadoDTO {
  return {
    id: String(r['id']),
    conversaId: (r['conversa_id'] as string | null) ?? null,
    texto: String(r['texto']),
    enviarEm: iso(r['enviar_em'])!,
    estado: r['estado'] as EnvioProgramadoDTO['estado'],
    autorId: String(r['autor_id']),
    autorNome: (r['autor_nome'] as string | null) ?? null,
    erro: (r['erro'] as string | null) ?? null,
  };
}

/** Há um número de WhatsApp real conectado? Ou a empresa é de demonstração? */
async function podeEnviar(c: Cliente): Promise<{ real: boolean; demo: boolean }> {
  const r = await c.query<{ real: boolean; demo: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM instancia_whatsapp WHERE provedor <> 'simulador' AND estado = 'ativa' AND status_conexao = 'conectado') AS real,
            coalesce((SELECT modo_demo FROM empresa WHERE id = tenant_atual()), false) AS demo`);
  return r.rows[0]!;
}

// ─────────────────────────── Mensagem agendada ───────────────────────────

export async function agendarMensagem(
  c: Cliente, conversaId: string, texto: string, enviarEm: Date, autorId: string,
): Promise<EnvioProgramadoDTO> {
  if (enviarEm.getTime() < Date.now() - 60_000) throw new ErroHttp(422, 'horario_passado', 'Escolha um horário no futuro.');
  if (enviarEm.getTime() > Date.now() + 366 * 86400_000) throw new ErroHttp(422, 'horario_distante', 'Agende para no máximo 1 ano à frente.');
  const cv = await c.query<{ contato_id: string }>('SELECT contato_id FROM conversa WHERE id = $1', [conversaId]);
  if (!cv.rows[0]) throw naoEncontrado('Conversa não encontrada.');
  const r = await c.query(
    `INSERT INTO envio_programado (empresa_id, contato_id, conversa_id, texto, enviar_em, autor_id)
     VALUES (tenant_atual(), $1, $2, $3, $4, $5)
     RETURNING *, (SELECT nome FROM usuario WHERE id = $5) AS autor_nome`,
    [cv.rows[0].contato_id, conversaId, texto.trim(), enviarEm, autorId]);
  return paraProgramado(r.rows[0]!);
}

export async function listarAgendadas(c: Cliente, conversaId: string): Promise<EnvioProgramadoDTO[]> {
  const r = await c.query(
    `SELECT p.*, u.nome AS autor_nome FROM envio_programado p JOIN usuario u ON u.id = p.autor_id
      WHERE p.conversa_id = $1 AND p.campanha_id IS NULL AND p.estado IN ('pendente', 'processando', 'falha')
        AND (p.estado <> 'falha' OR p.tentado_em > now() - interval '7 days')
      ORDER BY p.enviar_em`, [conversaId]);
  return r.rows.map(paraProgramado);
}

/** Cancela uma mensagem agendada que ainda não saiu. Atendente só as próprias. */
export async function cancelarAgendada(c: Cliente, id: string, usuarioId: string, podeTodas: boolean): Promise<void> {
  const r = await c.query<{ autor_id: string; estado: string }>(
    'SELECT autor_id, estado FROM envio_programado WHERE id = $1 AND campanha_id IS NULL FOR UPDATE', [id]);
  const p = r.rows[0];
  if (!p) throw naoEncontrado('Mensagem agendada não encontrada.');
  if (!podeTodas && p.autor_id !== usuarioId) throw new ErroHttp(403, 'sem_permissao', 'Você só pode cancelar as mensagens que agendou.');
  if (p.estado !== 'pendente' && p.estado !== 'falha') throw new ErroHttp(409, 'ja_enviada', 'Esta mensagem já saiu ou está saindo agora.');
  await c.query(`UPDATE envio_programado SET estado = 'cancelado' WHERE id = $1`, [id]);
}

// ─────────────────────────── Envio em massa ───────────────────────────

export interface ResultadoCampanha {
  campanhaId: string;
  destinatarios: number;
  /** Contatos que pediram para não receber mensagens (opt-out): ficam de fora. */
  ignorados: number;
  terminaPrevistoEm: string;
}

export async function criarCampanha(
  c: Cliente, d: { nome: string; texto: string; contatoIds: string[]; inicioEm: Date | null }, autorId: string,
): Promise<ResultadoCampanha> {
  const canal = await podeEnviar(c);
  if (!canal.real && !canal.demo) {
    throw new ErroHttp(409, 'whatsapp_desconectado', 'Conecte o WhatsApp antes de fazer um envio em massa.');
  }
  const inicio = d.inicioEm && d.inicioEm.getTime() > Date.now() ? d.inicioEm : new Date();
  if (inicio.getTime() > Date.now() + 366 * 86400_000) throw new ErroHttp(422, 'horario_distante', 'Agende para no máximo 1 ano à frente.');

  const contatos = await c.query<{ id: string; opt_out: boolean }>(
    'SELECT id, opt_out FROM contato WHERE id = ANY($1::uuid[]) ORDER BY lower(coalesce(nome, \'\')), telefone_e164',
    [[...new Set(d.contatoIds)]]);
  const validos = contatos.rows.filter((x) => !x.opt_out);
  if (!validos.length) throw new ErroHttp(422, 'sem_destinatarios', 'Nenhum dos contatos escolhidos pode receber mensagens.');

  const camp = await c.query<{ id: string }>(
    `INSERT INTO campanha (empresa_id, nome, texto, autor_id) VALUES (tenant_atual(), $1, $2, $3) RETURNING id`,
    [d.nome.trim(), d.texto.trim(), autorId]);
  const campanhaId = camp.rows[0]!.id;

  let t = inicio.getTime();
  const horarios: Date[] = [];
  for (let i = 0; i < validos.length; i++) {
    if (i > 0) t += (INTERVALO_MIN_S + Math.random() * (INTERVALO_MAX_S - INTERVALO_MIN_S)) * 1000;
    horarios.push(new Date(t));
  }
  await c.query(
    `INSERT INTO envio_programado (empresa_id, campanha_id, contato_id, texto, enviar_em, autor_id)
     SELECT tenant_atual(), $1, x.contato, $2, x.quando, $3
       FROM unnest($4::uuid[], $5::timestamptz[]) AS x(contato, quando)`,
    [campanhaId, d.texto.trim(), autorId, validos.map((x) => x.id), horarios]);

  return {
    campanhaId,
    destinatarios: validos.length,
    ignorados: contatos.rows.length - validos.length,
    terminaPrevistoEm: new Date(t).toISOString(),
  };
}

export async function listarCampanhas(c: Cliente): Promise<CampanhaDTO[]> {
  const r = await c.query(
    `SELECT ca.id, ca.nome, ca.texto, ca.criada_em, ca.cancelada_em, u.nome AS autor_nome,
            count(p.*)::int AS total,
            count(p.*) FILTER (WHERE p.estado = 'enviado')::int AS enviados,
            count(p.*) FILTER (WHERE p.estado IN ('pendente', 'processando'))::int AS pendentes,
            count(p.*) FILTER (WHERE p.estado = 'falha')::int AS falhas,
            count(p.*) FILTER (WHERE p.estado = 'cancelado')::int AS cancelados,
            min(p.enviar_em) FILTER (WHERE p.estado = 'pendente') AS proximo_em,
            max(p.enviar_em) FILTER (WHERE p.estado = 'pendente') AS termina_em
       FROM campanha ca
       JOIN usuario u ON u.id = ca.autor_id
       LEFT JOIN envio_programado p ON p.campanha_id = ca.id
      GROUP BY ca.id, u.nome
      ORDER BY ca.criada_em DESC
      LIMIT 50`);
  return r.rows.map((x) => ({
    id: String(x['id']), nome: String(x['nome']), texto: String(x['texto']), autorNome: String(x['autor_nome']),
    criadaEm: iso(x['criada_em'])!, canceladaEm: iso(x['cancelada_em']),
    total: Number(x['total']), enviados: Number(x['enviados']), pendentes: Number(x['pendentes']),
    falhas: Number(x['falhas']), cancelados: Number(x['cancelados']),
    proximoEm: iso(x['proximo_em']), terminaEm: iso(x['termina_em']),
  }));
}

export async function cancelarCampanha(c: Cliente, id: string): Promise<void> {
  const r = await c.query('UPDATE campanha SET cancelada_em = coalesce(cancelada_em, now()) WHERE id = $1 RETURNING id', [id]);
  if (!r.rows[0]) throw naoEncontrado('Envio em massa não encontrado.');
  await c.query(`UPDATE envio_programado SET estado = 'cancelado' WHERE campanha_id = $1 AND estado = 'pendente'`, [id]);
}

// ─────────────────────────── Worker ───────────────────────────

type Desfecho = 'enviado' | 'enfileirado' | 'adiado' | 'falha' | 'ignorado';

async function processar(c: Cliente, id: string, envioRealHabilitado: boolean): Promise<Desfecho> {
  const r = await c.query<{
    contato_id: string; conversa_id: string | null; campanha_id: string | null; texto: string; autor_id: string | null;
    estado: string; opt_out: boolean; contato_nome: string | null; autor_nome: string | null; empresa_nome: string; fuso: string;
    cancelada: boolean; execucao_id: string | null;
  }>(
    `SELECT p.contato_id, p.conversa_id, p.campanha_id, p.texto, p.autor_id, p.estado, p.automacao_execucao_id AS execucao_id,
            ct.opt_out, ct.nome AS contato_nome, e.nome AS empresa_nome, e.timezone AS fuso,
            (ca.cancelada_em IS NOT NULL) AS cancelada,
            -- Automação não tem autor: {{atendente}} vira o responsável pela conversa.
            coalesce(u.nome, (SELECT ur.nome FROM conversa cv JOIN usuario ur ON ur.id = cv.responsavel_id
                               WHERE cv.contato_id = p.contato_id ORDER BY cv.ultima_mensagem_em DESC NULLS LAST LIMIT 1)) AS autor_nome
       FROM envio_programado p
       JOIN contato ct ON ct.id = p.contato_id
       LEFT JOIN usuario u ON u.id = p.autor_id
       JOIN empresa e ON e.id = p.empresa_id
       LEFT JOIN campanha ca ON ca.id = p.campanha_id
      WHERE p.id = $1 FOR UPDATE OF p`, [id]);
  const p = r.rows[0];
  if (!p || p.estado !== 'processando') return 'ignorado';
  if (p.cancelada) {
    await c.query(`UPDATE envio_programado SET estado = 'cancelado' WHERE id = $1`, [id]);
    return 'ignorado';
  }
  if (p.opt_out) {
    await c.query(`UPDATE envio_programado SET estado = 'falha', erro = 'O contato pediu para não receber mensagens.' WHERE id = $1`, [id]);
    return 'falha';
  }
  if (p.execucao_id) {
    // Automação: as condições de parada são conferidas de novo na hora H.
    const motivo = await conferirAntesDeEnviar(c, p.execucao_id);
    if (motivo) {
      await c.query(`UPDATE envio_programado SET estado = 'cancelado', erro = $2 WHERE id = $1`, [id, motivo]);
      return 'ignorado';
    }
  }
  const canal = await podeEnviar(c);
  if (!(canal.real && envioRealHabilitado) && !canal.demo) {
    // Sem WhatsApp conectado não sai nada — e nada vira "simulado" escondido.
    await c.query(
      `UPDATE envio_programado SET estado = 'pendente', enviar_em = now() + make_interval(mins => $2),
              erro = 'WhatsApp desconectado: nova tentativa em alguns minutos.' WHERE id = $1`,
      [id, ESPERA_SEM_CANAL_MIN]);
    return 'adiado';
  }
  const conversaId = p.conversa_id ?? await abrirConversaDoContato(c, p.contato_id, null);
  const texto = aplicarVariaveis(p.texto, { nomeContato: p.contato_nome, atendente: p.autor_nome, empresa: p.empresa_nome, fuso: p.fuso });
  const res = await registrarMensagem(c, conversaId, { texto, notaInterna: false }, p.autor_id, { envioRealHabilitado });
  await c.query(
    `UPDATE envio_programado SET estado = 'enviado', mensagem_id = $2, conversa_id = $3, erro = NULL WHERE id = $1`,
    [id, res.mensagem.id, conversaId]);
  if (p.execucao_id) await aposEnviar(c, p.execucao_id, res.mensagem.id);
  return res.enfileirada ? 'enfileirado' : 'enviado';
}

/** Um ciclo: pega o que venceu (respeitando o ritmo) e transforma em mensagem. Exportado para os testes. */
export async function despacharProgramados(envioRealHabilitado: boolean, lote = 10): Promise<Record<Desfecho, number>> {
  const cont: Record<Desfecho, number> = { enviado: 0, enfileirado: 0, adiado: 0, falha: 0, ignorado: 0 };
  const linhas = await semTenant((c) =>
    c.query<{ id: string; empresa_id: string }>('SELECT id, empresa_id FROM programado_reivindicar($1)', [lote]));
  for (const l of linhas.rows) {
    const d = await comTenant({ empresaId: l.empresa_id, usuarioId: null }, (c) => processar(c, l.id, envioRealHabilitado))
      .catch(async (e) => {
        log.error('envio programado: falha', { erro: (e as Error).message });
        await comTenant({ empresaId: l.empresa_id, usuarioId: null }, (c) => c.query(
          `UPDATE envio_programado SET estado = 'falha', erro = 'Não foi possível enviar.' WHERE id = $1 AND estado = 'processando'`, [l.id]))
          .catch(() => {});
        return 'falha' as const;
      });
    cont[d]++;
  }
  if (cont.enfileirado) cutucarEnvio();
  return cont;
}

let timer: ReturnType<typeof setTimeout> | null = null;

export function iniciarWorkerProgramados(envioRealHabilitado: boolean, intervaloMs = 3000): void {
  const ciclo = async () => {
    try { await despacharProgramados(envioRealHabilitado); } catch (e) {
      log.error('worker de envios programados', { erro: (e as Error).message });
    }
    timer = setTimeout(() => void ciclo(), intervaloMs);
  };
  timer = setTimeout(() => void ciclo(), intervaloMs);
  log.info('worker de envios programados iniciado', { intervaloMs });
}

export function pararWorkerProgramados(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}
