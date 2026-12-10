/**
 * Motor das automações de mensagem (migração 0019).
 *
 * Três momentos, sempre dentro do tenant:
 *   1. DISPARO — o ciclo do worker (lembrete, follow-up, pós-venda) ou a
 *      chegada de uma mensagem (fora do horário, boas-vindas, resposta ao
 *      lembrete) cria uma execução com chave única e agenda as mensagens.
 *   2. VARREDURA — a cada ciclo, execuções cuja condição de parada já valeu
 *      são paradas e as mensagens pendentes canceladas (com o motivo).
 *   3. ENVIO — antes de cada mensagem sair, a mesma conferência roda de novo
 *      (conferirAntesDeEnviar). É a garantia final: mesmo que o ciclo atrase,
 *      nada sai depois que o lead respondeu, a consulta mudou etc.
 * As mensagens saem pela fila de envios programados (mesma porta de tudo).
 */
import { z } from 'zod';
import { comTenant, semTenant, type Cliente } from '../db/conexao.ts';
import {
  ajustarJanela, dentroDoExpediente, normalizarResposta,
  type AutomacaoDTO, type ConfigAutomacao, type ConfigBoasVindas, type ConfigFollowUp, type ConfigForaHorario,
  type ConfigLembrete, type ConfigPosVenda, type ExecucaoAutomacaoDTO, type Passo, type TipoAutomacao,
} from '../compartilhado/automacoes.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import { log } from '../lib/logger.ts';
import { registrarMensagem } from './conversas.ts';

// ─────────────────────────── Validação ───────────────────────────

const hora = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário inválido (use HH:MM).');
const uuid = z.string().uuid();
const janela = z.object({ dias: z.array(z.number().int().min(0).max(6)).max(7), inicio: hora, fim: hora })
  .refine((j) => j.inicio < j.fim, 'O horário final da janela precisa ser depois do inicial.')
  .refine((j) => j.dias.length > 0, 'Escolha pelo menos um dia da janela de envio.')
  .nullable();
const palavras = z.array(z.string().trim().min(1).max(40)).max(20)
  .transform((l) => [...new Set(l.map(normalizarResposta).filter(Boolean))]);
const textoOpcional = z.string().trim().max(2000).nullable().transform((v) => v || null);

const CONFIG: Record<TipoAutomacao, z.ZodType<ConfigAutomacao>> = {
  lembrete_agendamento: z.object({
    tiposAtividade: z.array(z.enum(['consulta', 'reuniao', 'visita', 'retorno', 'ligacao', 'proposta', 'tarefa'])).min(1, 'Escolha pelo menos um tipo de agendamento.'),
    respostas: z.object({ ativo: z.boolean(), confirmar: palavras, remarcar: palavras, textoConfirmado: textoOpcional, textoRemarcar: textoOpcional }),
    janela,
  }) as z.ZodType<ConfigLembrete>,
  follow_up: z.object({
    etapaIds: z.array(uuid).max(100), comEtiquetaIds: z.array(uuid).max(100), semEtiquetaIds: z.array(uuid).max(100),
    pararSeMudarEtapa: z.boolean(), janela,
  }) as z.ZodType<ConfigFollowUp>,
  fora_horario: z.object({
    expediente: z.array(z.object({ inicio: hora, fim: hora }).refine((d) => d.inicio < d.fim, 'Em cada dia, o fim precisa ser depois do início.').nullable()).length(7),
    intervaloHoras: z.number().int().min(0).max(168),
  }) as z.ZodType<ConfigForaHorario>,
  boas_vindas: z.object({ pularSeForaHorario: z.boolean() }) as z.ZodType<ConfigBoasVindas>,
  pos_venda: z.object({
    gatilho: z.enum(['ganho', 'etapa']), etapaId: uuid.nullable(),
    linkAvaliacao: z.string().trim().max(500).url('Link de avaliação inválido (comece com https://).').nullable().or(z.literal('').transform(() => null)),
    janela,
  }).refine((c) => c.gatilho !== 'etapa' || c.etapaId, 'Escolha a etapa que dispara o pós-venda.') as z.ZodType<ConfigPosVenda>,
};

const passoBase = z.object({ minutos: z.number().int().min(0).max(525600), texto: z.string().trim().min(1, 'Escreva a mensagem.').max(4000) });

export const corpoAutomacao = z.object({
  tipo: z.enum(['lembrete_agendamento', 'follow_up', 'fora_horario', 'boas_vindas', 'pos_venda']),
  nome: z.string().trim().min(1).max(80),
  config: z.unknown(),
  passos: z.array(passoBase).min(1).max(10),
});

/** Confere config e passos conforme o tipo. Exportado para os testes. */
export function validarAutomacao(d: z.infer<typeof corpoAutomacao>): { config: ConfigAutomacao; passos: Passo[] } {
  const r = CONFIG[d.tipo].safeParse(d.config);
  if (!r.success) throw new ErroHttp(422, 'config_invalida', r.error.issues[0]?.message ?? 'Configuração inválida.');
  const passos = d.passos;
  const erro = (m: string) => { throw new ErroHttp(422, 'passos_invalidos', m); };
  if (d.tipo === 'fora_horario' || d.tipo === 'boas_vindas') {
    if (passos.length !== 1) erro('Esta automação tem uma mensagem só.');
    if (passos[0]!.minutos > 1440) erro('O atraso máximo é de 24 horas.');
  } else if (d.tipo === 'lembrete_agendamento') {
    if (passos.some((p) => p.minutos < 5 || p.minutos > 43200)) erro('Cada lembrete precisa ser entre 5 minutos e 30 dias antes.');
    if (new Set(passos.map((p) => p.minutos)).size !== passos.length) erro('Dois lembretes com o mesmo tempo.');
  } else {
    const min = d.tipo === 'follow_up' ? 10 : 0;
    if (passos.some((p) => p.minutos < min)) erro(`Cada mensagem precisa ser pelo menos ${min} minutos depois.`);
    for (let i = 1; i < passos.length; i++) {
      if (passos[i]!.minutos <= passos[i - 1]!.minutos) erro('Cada mensagem da sequência precisa ser depois da anterior.');
    }
  }
  return { config: r.data, passos };
}

// ─────────────────────────── Cadastro ───────────────────────────

const iso = (v: unknown) => (v == null ? null : (v as Date).toISOString());

const SELECT_AUTOMACAO = `
  SELECT a.*,
         (SELECT count(*) FROM automacao_execucao x WHERE x.automacao_id = a.id AND x.iniciada_em > now() - interval '30 days')::int AS disparos,
         (SELECT count(*) FROM envio_programado p JOIN automacao_execucao x ON x.id = p.automacao_execucao_id
           WHERE x.automacao_id = a.id AND p.estado = 'enviado' AND p.tentado_em > now() - interval '30 days')::int AS enviadas,
         (SELECT count(*) FROM automacao_execucao x WHERE x.automacao_id = a.id AND x.estado = 'parada'
           AND x.iniciada_em > now() - interval '30 days')::int AS paradas,
         (SELECT count(*) FROM envio_programado p JOIN automacao_execucao x ON x.id = p.automacao_execucao_id
           WHERE x.automacao_id = a.id AND p.estado IN ('pendente', 'processando'))::int AS aguardando
    FROM automacao a`;

function paraDTO(r: Record<string, unknown>): AutomacaoDTO {
  return {
    id: String(r['id']), tipo: r['tipo'] as TipoAutomacao, nome: String(r['nome']), ativa: Boolean(r['ativa']),
    ativadaEm: iso(r['ativada_em']), config: r['config'] as ConfigAutomacao, passos: r['passos'] as Passo[],
    atualizadaEm: iso(r['atualizada_em'])!,
    resumo: { disparos30d: Number(r['disparos']), enviadas30d: Number(r['enviadas']), paradas30d: Number(r['paradas']), aguardando: Number(r['aguardando']) },
  };
}

export async function listarAutomacoes(c: Cliente): Promise<AutomacaoDTO[]> {
  const r = await c.query(`${SELECT_AUTOMACAO} WHERE a.excluida_em IS NULL ORDER BY a.criada_em`);
  return r.rows.map(paraDTO);
}

async function obter(c: Cliente, id: string): Promise<AutomacaoDTO> {
  const r = await c.query(`${SELECT_AUTOMACAO} WHERE a.id = $1 AND a.excluida_em IS NULL`, [id]);
  if (!r.rows[0]) throw naoEncontrado('Automação não encontrada.');
  return paraDTO(r.rows[0]);
}

export async function criarAutomacao(c: Cliente, d: z.infer<typeof corpoAutomacao>, usuarioId: string): Promise<AutomacaoDTO> {
  const v = validarAutomacao(d);
  const r = await c.query<{ id: string }>(
    `INSERT INTO automacao (empresa_id, tipo, nome, config, passos, criada_por)
     VALUES (tenant_atual(), $1, $2, $3, $4, $5) RETURNING id`,
    [d.tipo, d.nome, JSON.stringify(v.config), JSON.stringify(v.passos), usuarioId]);
  return obter(c, r.rows[0]!.id);
}

/** Encerra o que está em andamento. `refazer`: o que ainda não mandou nada some e é recriado no próximo ciclo. */
async function encerrarExecucoes(c: Cliente, automacaoId: string, motivo: string, refazer: boolean): Promise<void> {
  if (refazer) {
    await c.query(
      `DELETE FROM automacao_execucao x WHERE x.automacao_id = $1 AND x.estado = 'ativa'
          AND NOT EXISTS (SELECT 1 FROM envio_programado p WHERE p.automacao_execucao_id = x.id AND p.estado IN ('enviado', 'processando'))`,
      [automacaoId]);
  }
  await c.query(
    `UPDATE envio_programado p SET estado = 'cancelado', erro = $2
       FROM automacao_execucao x
      WHERE x.id = p.automacao_execucao_id AND x.automacao_id = $1 AND p.estado = 'pendente'`, [automacaoId, motivo]);
  await c.query(
    `UPDATE automacao_execucao SET estado = 'parada', motivo_parada = $2, encerrada_em = now()
      WHERE automacao_id = $1 AND estado = 'ativa'`, [automacaoId, motivo]);
}

export async function atualizarAutomacao(c: Cliente, id: string, d: z.infer<typeof corpoAutomacao>): Promise<AutomacaoDTO> {
  const atual = await obter(c, id);
  if (atual.tipo !== d.tipo) throw new ErroHttp(422, 'tipo_fixo', 'O tipo da automação não muda depois de criada.');
  const v = validarAutomacao(d);
  await c.query(
    `UPDATE automacao SET nome = $2, config = $3, passos = $4, atualizada_em = now() WHERE id = $1`,
    [id, d.nome, JSON.stringify(v.config), JSON.stringify(v.passos)]);
  // Mensagens já agendadas seguiam a versão antiga: recomeçam com a nova.
  await encerrarExecucoes(c, id, 'A automação foi editada.', true);
  return obter(c, id);
}

export async function ligarAutomacao(c: Cliente, id: string, ativa: boolean): Promise<AutomacaoDTO> {
  const atual = await obter(c, id);
  if (atual.ativa === ativa) return atual;
  await c.query(
    `UPDATE automacao SET ativa = $2, ativada_em = CASE WHEN $2 THEN now() ELSE ativada_em END, atualizada_em = now() WHERE id = $1`,
    [id, ativa]);
  if (!ativa) await encerrarExecucoes(c, id, 'A automação foi desligada.', false);
  return obter(c, id);
}

export async function excluirAutomacao(c: Cliente, id: string): Promise<void> {
  await obter(c, id);
  await encerrarExecucoes(c, id, 'A automação foi apagada.', false);
  await c.query('UPDATE automacao SET excluida_em = now(), ativa = false WHERE id = $1', [id]);
}

export async function listarExecucoes(c: Cliente, automacaoId: string): Promise<ExecucaoAutomacaoDTO[]> {
  await obter(c, automacaoId);
  const r = await c.query(
    `SELECT x.id, x.contato_id, coalesce(ct.nome, ct.telefone_e164) AS contato, x.conversa_id, x.estado, x.motivo_parada, x.iniciada_em,
            count(p.*) FILTER (WHERE p.estado = 'enviado')::int AS enviadas,
            count(p.*) FILTER (WHERE p.estado IN ('pendente', 'processando'))::int AS pendentes,
            min(p.enviar_em) FILTER (WHERE p.estado = 'pendente') AS proxima
       FROM automacao_execucao x
       JOIN contato ct ON ct.id = x.contato_id
       LEFT JOIN envio_programado p ON p.automacao_execucao_id = x.id
      WHERE x.automacao_id = $1
      GROUP BY x.id, ct.nome, ct.telefone_e164
      ORDER BY x.iniciada_em DESC LIMIT 100`, [automacaoId]);
  return r.rows.map((x) => ({
    id: String(x['id']), contatoId: String(x['contato_id']), contato: String(x['contato']),
    conversaId: (x['conversa_id'] as string | null) ?? null, estado: x['estado'] as ExecucaoAutomacaoDTO['estado'],
    motivoParada: (x['motivo_parada'] as string | null) ?? null, iniciadaEm: iso(x['iniciada_em'])!,
    enviadas: Number(x['enviadas']), pendentes: Number(x['pendentes']), proximaEm: iso(x['proxima']),
  }));
}

// ─────────────────────────── Execuções e agendamento ───────────────────────────

interface Automacao { id: string; tipo: TipoAutomacao; config: ConfigAutomacao; passos: Passo[]; ativada_em: Date }

const NOMES_ATIVIDADE: Record<string, string> = {
  consulta: 'consulta', reuniao: 'reunião', visita: 'visita', retorno: 'retorno', ligacao: 'ligação', proposta: 'proposta', tarefa: 'tarefa',
};

/** Troca só as variáveis próprias da automação ({{data}}, {{link_avaliacao}}…); as do lead são trocadas na hora do envio. */
export function aplicarExtras(texto: string, extras: Record<string, string>): string {
  return texto.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (todo, chave: string) => {
    const k = chave.toLowerCase();
    return k in extras ? extras[k]! : todo;
  }).replace(/[ \t]+([,.!?])/g, '$1').replace(/[ \t]{2,}/g, ' ');
}

function extrasDeHorario(t: Date, fuso: string, tipo: string): Record<string, string> {
  return {
    data: t.toLocaleDateString('pt-BR', { timeZone: fuso, day: '2-digit', month: '2-digit' }),
    hora: t.toLocaleTimeString('pt-BR', { timeZone: fuso, hour: '2-digit', minute: '2-digit' }),
    dia_semana: t.toLocaleDateString('pt-BR', { timeZone: fuso, weekday: 'long' }),
    agendamento: NOMES_ATIVIDADE[tipo] ?? tipo,
  };
}

/**
 * Cria a execução (se a chave ainda não existe) e agenda as mensagens.
 * Mensagem cujo horário já passou é pulada. Sem nenhuma mensagem pela frente,
 * nada é criado. Devolve o id da execução ou null.
 */
async function iniciarExecucao(c: Cliente, a: Automacao, d: {
  chave: string; contatoId: string; conversaId: string | null; oportunidadeId?: string | null; atividadeId?: string | null;
  baseEm: Date; horarios: Date[]; extras?: Record<string, string>; jitter?: boolean;
}): Promise<string | null> {
  const agora = Date.now();
  const futuros = a.passos.map((p, i) => ({ i, texto: p.texto, quando: d.horarios[i]! }))
    .filter((p) => p.quando.getTime() >= agora - 2 * 60_000);
  if (!futuros.length) return null;
  const x = await c.query<{ id: string }>(
    `INSERT INTO automacao_execucao (empresa_id, automacao_id, contato_id, conversa_id, oportunidade_id, atividade_id, chave, base_em)
     VALUES (tenant_atual(), $1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (automacao_id, chave) DO NOTHING RETURNING id`,
    [a.id, d.contatoId, d.conversaId, d.oportunidadeId ?? null, d.atividadeId ?? null, d.chave, d.baseEm]);
  const id = x.rows[0]?.id;
  if (!id) return null;
  for (const p of futuros) {
    // Pequeno espalhamento para muitos disparos no mesmo minuto não saírem juntos.
    const quando = new Date(Math.max(agora, p.quando.getTime()) + (d.jitter ? Math.floor(Math.random() * 45_000) : 0));
    await c.query(
      `INSERT INTO envio_programado (empresa_id, contato_id, conversa_id, texto, enviar_em, autor_id, automacao_execucao_id, passo)
       VALUES (tenant_atual(), $1, $2, $3, $4, NULL, $5, $6)`,
      [d.contatoId, d.conversaId, aplicarExtras(p.texto, d.extras ?? {}), quando, id, p.i]);
  }
  return id;
}

async function pararExecucao(c: Cliente, id: string, motivo: string): Promise<void> {
  await c.query(`UPDATE envio_programado SET estado = 'cancelado', erro = $2 WHERE automacao_execucao_id = $1 AND estado = 'pendente'`, [id, motivo]);
  await c.query(`UPDATE automacao_execucao SET estado = 'parada', motivo_parada = $2, encerrada_em = now() WHERE id = $1 AND estado = 'ativa'`, [id, motivo]);
}

/**
 * Mensagem da equipe (ou do telefone) depois da base? Nota interna e automação
 * não contam, nem a própria mensagem que disparou o follow-up (a chave é o id
 * dela — comparar só pelo horário falharia por arredondamento de milissegundo).
 */
const SQL_EQUIPE_RESPONDEU = `EXISTS (SELECT 1 FROM mensagem m JOIN conversa cv ON cv.id = m.conversa_id
   WHERE cv.contato_id = x.contato_id AND m.direcao = 'saida' AND NOT m.nota_interna AND m.automacao_id IS NULL
     AND m.id::text <> x.chave AND m.criado_em >= x.base_em)`;
const SQL_LEAD_RESPONDEU = `EXISTS (SELECT 1 FROM mensagem m JOIN conversa cv ON cv.id = m.conversa_id
   WHERE cv.contato_id = x.contato_id AND m.direcao = 'entrada' AND m.criado_em > x.base_em)`;

/**
 * Motivo para a execução parar agora (ou null = pode seguir). A MESMA regra
 * vale na varredura e na hora do envio.
 */
async function motivoParada(c: Cliente, execId: string): Promise<string | null> {
  const r = await c.query<{
    tipo: TipoAutomacao; config: ConfigAutomacao; ativa: boolean; excluida: boolean; opt_out: boolean;
    lead_respondeu: boolean; equipe_respondeu: boolean;
    at_estado: string | null; at_situacao: string | null; at_vence: Date | null; base_em: Date;
    op_status: string | null; mudou_etapa: boolean; etiqueta_proibida: string | null; tem_atividade: boolean; tem_op: boolean;
  }>(
    `SELECT a.tipo, a.config, a.ativa, a.excluida_em IS NOT NULL AS excluida, ct.opt_out, x.base_em,
            ${SQL_LEAD_RESPONDEU} AS lead_respondeu, ${SQL_EQUIPE_RESPONDEU} AS equipe_respondeu,
            x.atividade_id IS NOT NULL AS tem_atividade, at.estado AS at_estado, at.situacao AS at_situacao, at.vence_em AS at_vence,
            x.oportunidade_id IS NOT NULL AS tem_op, o.status_comercial AS op_status,
            EXISTS (SELECT 1 FROM oportunidade_etapa_historico h WHERE h.oportunidade_id = x.oportunidade_id AND h.alterado_em > x.base_em) AS mudou_etapa,
            (SELECT e.nome FROM contato_etiqueta ce JOIN etiqueta e ON e.id = ce.etiqueta_id
              WHERE ce.contato_id = x.contato_id
                AND ce.etiqueta_id::text IN (SELECT jsonb_array_elements_text(coalesce(a.config->'semEtiquetaIds', '[]'::jsonb)))
              LIMIT 1) AS etiqueta_proibida
       FROM automacao_execucao x
       JOIN automacao a ON a.id = x.automacao_id
       JOIN contato ct ON ct.id = x.contato_id
       LEFT JOIN atividade at ON at.id = x.atividade_id
       LEFT JOIN oportunidade o ON o.id = x.oportunidade_id
      WHERE x.id = $1`, [execId]);
  const e = r.rows[0];
  if (!e) return 'Execução não encontrada.';
  if (!e.ativa || e.excluida) return 'A automação foi desligada.';
  if (e.opt_out) return 'O contato pediu para não receber mensagens.';
  switch (e.tipo) {
    case 'lembrete_agendamento':
      if (!e.tem_atividade || e.at_estado == null) return 'O agendamento foi apagado.';
      if (e.at_estado !== 'pendente' || (e.at_situacao && e.at_situacao !== 'confirmado')) return 'O agendamento foi concluído ou cancelado.';
      if (e.at_vence!.getTime() !== e.base_em.getTime()) return 'O agendamento mudou de horário.';
      if (e.at_vence!.getTime() < Date.now()) return 'O horário do agendamento já passou.';
      return null;
    case 'follow_up': {
      const cfg = e.config as ConfigFollowUp;
      if (e.lead_respondeu) return 'O lead respondeu.';
      if (e.equipe_respondeu) return 'A equipe mandou uma nova mensagem (a contagem recomeça dela).';
      if (e.tem_op && e.op_status !== 'em_aberto') return 'A oportunidade foi ganha ou perdida.';
      if (cfg.pararSeMudarEtapa && e.mudou_etapa) return 'A oportunidade mudou de etapa.';
      if (e.etiqueta_proibida) return `O contato recebeu a etiqueta “${e.etiqueta_proibida}”.`;
      return null;
    }
    case 'fora_horario':
    case 'boas_vindas':
      if (e.equipe_respondeu) return 'A equipe já respondeu.';
      return null;
    case 'pos_venda': {
      const cfg = e.config as ConfigPosVenda;
      if (cfg.gatilho === 'ganho' && e.op_status !== 'ganho') return 'A venda foi reaberta ou marcada como perdida.';
      if (cfg.gatilho === 'etapa' && e.op_status === 'perdido') return 'A oportunidade foi perdida.';
      return null;
    }
  }
}

/** Chamado pelo worker de envios logo antes de a mensagem sair. */
export async function conferirAntesDeEnviar(c: Cliente, execId: string): Promise<string | null> {
  const motivo = await motivoParada(c, execId);
  if (motivo) await pararExecucao(c, execId, motivo);
  return motivo;
}

/** Depois que uma mensagem da execução saiu: marca de onde veio e conclui se acabou. */
export async function aposEnviar(c: Cliente, execId: string, mensagemId: string): Promise<void> {
  await c.query(
    'UPDATE mensagem SET automacao_id = (SELECT automacao_id FROM automacao_execucao WHERE id = $2) WHERE id = $1',
    [mensagemId, execId]);
  await c.query(
    `UPDATE automacao_execucao x SET estado = 'concluida', encerrada_em = now()
      WHERE x.id = $1 AND x.estado = 'ativa'
        AND NOT EXISTS (SELECT 1 FROM envio_programado p WHERE p.automacao_execucao_id = x.id AND p.estado IN ('pendente', 'processando'))`,
    [execId]);
}

// ─────────────────────────── Disparo pelo ciclo ───────────────────────────

async function carregarAtivas(c: Cliente, tipos: TipoAutomacao[]): Promise<Automacao[]> {
  const r = await c.query<Automacao>(
    `SELECT id, tipo, config, passos, ativada_em FROM automacao
      WHERE ativa AND excluida_em IS NULL AND tipo = ANY($1::text[]) ORDER BY criada_em`, [tipos]);
  return r.rows;
}

async function fusoDaEmpresa(c: Cliente): Promise<string> {
  return (await c.query<{ timezone: string }>('SELECT timezone FROM empresa WHERE id = tenant_atual()')).rows[0]?.timezone ?? 'America/Sao_Paulo';
}

async function dispararLembretes(c: Cliente, a: Automacao, fuso: string): Promise<number> {
  const cfg = a.config as ConfigLembrete;
  const maior = Math.max(...a.passos.map((p) => p.minutos));
  const r = await c.query<{ id: string; contato_id: string; oportunidade_id: string | null; tipo: string; vence_em: Date; conversa_id: string | null }>(
    `SELECT at.id, at.contato_id, at.oportunidade_id, at.tipo, at.vence_em,
            (SELECT cv.id FROM conversa cv WHERE cv.contato_id = at.contato_id ORDER BY cv.ultima_mensagem_em DESC NULLS LAST LIMIT 1) AS conversa_id
       FROM atividade at JOIN contato ct ON ct.id = at.contato_id
      WHERE at.estado = 'pendente' AND (at.situacao IS NULL OR at.situacao = 'confirmado') AND NOT ct.opt_out
        AND at.tipo = ANY($1::text[]) AND at.vence_em > now() AND at.vence_em <= now() + make_interval(mins => $2 + 1440)
        AND NOT EXISTS (SELECT 1 FROM automacao_execucao x WHERE x.automacao_id = $3
                         AND x.chave = at.id::text || '@' || extract(epoch FROM at.vence_em)::bigint::text)`,
    [cfg.tiposAtividade, maior, a.id]);
  let n = 0;
  for (const at of r.rows) {
    const horarios = a.passos.map((p) => {
      const t = new Date(at.vence_em.getTime() - p.minutos * 60_000);
      // Janela de envio: não pode empurrar o lembrete para depois do agendamento.
      const ajustado = ajustarJanela(t, cfg.janela, fuso);
      return ajustado.getTime() < at.vence_em.getTime() ? ajustado : t;
    });
    const id = await iniciarExecucao(c, a, {
      chave: `${at.id}@${Math.floor(at.vence_em.getTime() / 1000)}`, contatoId: at.contato_id, conversaId: at.conversa_id,
      oportunidadeId: at.oportunidade_id, atividadeId: at.id, baseEm: at.vence_em, horarios,
      extras: extrasDeHorario(at.vence_em, fuso, at.tipo),
    });
    if (id) n++;
  }
  return n;
}

async function dispararFollowUps(c: Cliente, a: Automacao, fuso: string): Promise<number> {
  const cfg = a.config as ConfigFollowUp;
  const maior = Math.max(...a.passos.map((p) => p.minutos));
  // Conversa cuja última mensagem (sem notas) foi da EQUIPE — não de automação —,
  // enviada depois que a automação foi ligada, com oportunidade em aberto.
  const r = await c.query<{ conversa_id: string; contato_id: string; msg_id: string; msg_em: Date; oportunidade_id: string }>(
    `SELECT cv.id AS conversa_id, cv.contato_id, m.id AS msg_id, m.criado_em AS msg_em, o.id AS oportunidade_id
       FROM conversa cv
       JOIN contato ct ON ct.id = cv.contato_id AND NOT ct.opt_out
       JOIN LATERAL (SELECT m.id, m.criado_em, m.direcao, m.automacao_id FROM mensagem m
                      WHERE m.conversa_id = cv.id AND NOT m.nota_interna ORDER BY m.criado_em DESC LIMIT 1) m ON true
       JOIN LATERAL (SELECT o.id, o.etapa_id FROM oportunidade o
                      WHERE o.contato_id = cv.contato_id AND o.status_comercial = 'em_aberto' ORDER BY o.criada_em DESC LIMIT 1) o ON true
      WHERE m.direcao = 'saida' AND m.automacao_id IS NULL
        AND m.criado_em >= $1 AND m.criado_em > now() - make_interval(mins => $2)
        AND (cardinality($3::uuid[]) = 0 OR o.etapa_id = ANY($3::uuid[]))
        AND (cardinality($4::uuid[]) = 0 OR EXISTS (SELECT 1 FROM contato_etiqueta ce WHERE ce.contato_id = cv.contato_id AND ce.etiqueta_id = ANY($4::uuid[])))
        AND NOT EXISTS (SELECT 1 FROM contato_etiqueta ce WHERE ce.contato_id = cv.contato_id AND ce.etiqueta_id = ANY($5::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM automacao_execucao x WHERE x.automacao_id = $6 AND x.chave = m.id::text)`,
    [a.ativada_em, maior, cfg.etapaIds, cfg.comEtiquetaIds, cfg.semEtiquetaIds, a.id]);
  let n = 0;
  for (const l of r.rows) {
    const horarios = a.passos.map((p) => ajustarJanela(new Date(l.msg_em.getTime() + p.minutos * 60_000), cfg.janela, fuso));
    if (await iniciarExecucao(c, a, {
      chave: l.msg_id, contatoId: l.contato_id, conversaId: l.conversa_id, oportunidadeId: l.oportunidade_id,
      baseEm: l.msg_em, horarios, jitter: true,
    })) n++;
  }
  return n;
}

async function dispararPosVenda(c: Cliente, a: Automacao, fuso: string): Promise<number> {
  const cfg = a.config as ConfigPosVenda;
  const maior = Math.max(...a.passos.map((p) => p.minutos));
  const extras = { link_avaliacao: cfg.linkAvaliacao ?? '' };
  const r = cfg.gatilho === 'ganho'
    ? await c.query<{ chave: string; oportunidade_id: string; contato_id: string; base_em: Date }>(
      `SELECT o.id::text || '@' || extract(epoch FROM o.encerrada_em)::bigint::text AS chave, o.id AS oportunidade_id, o.contato_id, o.encerrada_em AS base_em
         FROM oportunidade o JOIN contato ct ON ct.id = o.contato_id AND NOT ct.opt_out
        WHERE o.status_comercial = 'ganho' AND o.encerrada_em >= $1 AND o.encerrada_em > now() - make_interval(mins => $2)
          AND NOT EXISTS (SELECT 1 FROM automacao_execucao x WHERE x.automacao_id = $3
                           AND x.chave = o.id::text || '@' || extract(epoch FROM o.encerrada_em)::bigint::text)`,
      [a.ativada_em, maior, a.id])
    : await c.query<{ chave: string; oportunidade_id: string; contato_id: string; base_em: Date }>(
      `SELECT h.id::text AS chave, o.id AS oportunidade_id, o.contato_id, h.alterado_em AS base_em
         FROM oportunidade_etapa_historico h
         JOIN oportunidade o ON o.id = h.oportunidade_id
         JOIN contato ct ON ct.id = o.contato_id AND NOT ct.opt_out
        WHERE h.etapa_nova_id = $4 AND h.alterado_em >= $1 AND h.alterado_em > now() - make_interval(mins => $2)
          AND o.status_comercial <> 'perdido'
          AND NOT EXISTS (SELECT 1 FROM automacao_execucao x WHERE x.automacao_id = $3 AND x.chave = h.id::text)`,
      [a.ativada_em, maior, a.id, cfg.etapaId]);
  let n = 0;
  for (const l of r.rows) {
    const conversa = (await c.query<{ id: string }>(
      'SELECT id FROM conversa WHERE contato_id = $1 ORDER BY ultima_mensagem_em DESC NULLS LAST LIMIT 1', [l.contato_id])).rows[0]?.id ?? null;
    const horarios = a.passos.map((p) => ajustarJanela(new Date(l.base_em.getTime() + p.minutos * 60_000), cfg.janela, fuso));
    if (await iniciarExecucao(c, a, {
      chave: l.chave, contatoId: l.contato_id, conversaId: conversa, oportunidadeId: l.oportunidade_id,
      baseEm: l.base_em, horarios, extras, jitter: true,
    })) n++;
  }
  return n;
}

/** Varre as execuções em andamento e para as que já bateram numa condição de parada. */
async function varrer(c: Cliente): Promise<number> {
  const r = await c.query<{ id: string }>(
    `SELECT x.id FROM automacao_execucao x
      WHERE x.estado = 'ativa'
        AND EXISTS (SELECT 1 FROM envio_programado p WHERE p.automacao_execucao_id = x.id AND p.estado = 'pendente')
      ORDER BY x.iniciada_em LIMIT 500`);
  let n = 0;
  for (const { id } of r.rows) {
    const motivo = await motivoParada(c, id);
    if (motivo) { await pararExecucao(c, id, motivo); n++; }
  }
  // Execuções sem nada pendente nem em envio: concluídas.
  await c.query(
    `UPDATE automacao_execucao x SET estado = 'concluida', encerrada_em = now()
      WHERE x.estado = 'ativa'
        AND NOT EXISTS (SELECT 1 FROM envio_programado p WHERE p.automacao_execucao_id = x.id AND p.estado IN ('pendente', 'processando'))`);
  return n;
}

/** Um ciclo numa empresa. Exportado para os testes. */
export async function cicloAutomacoesEmpresa(c: Cliente): Promise<{ disparos: number; paradas: number }> {
  const fuso = await fusoDaEmpresa(c);
  const paradas = await varrer(c);
  let disparos = 0;
  for (const a of await carregarAtivas(c, ['lembrete_agendamento', 'follow_up', 'pos_venda'])) {
    if (a.tipo === 'lembrete_agendamento') disparos += await dispararLembretes(c, a, fuso);
    else if (a.tipo === 'follow_up') disparos += await dispararFollowUps(c, a, fuso);
    else disparos += await dispararPosVenda(c, a, fuso);
  }
  return { disparos, paradas };
}

/** Um ciclo em todas as empresas com automação ligada. Exportado para os testes. */
export async function rodarAutomacoes(): Promise<void> {
  const empresas = await semTenant((c) => c.query<{ empresa_id: string }>('SELECT empresa_id FROM automacao_empresas_ativas()'));
  for (const { empresa_id } of empresas.rows) {
    await comTenant({ empresaId: empresa_id, usuarioId: null }, cicloAutomacoesEmpresa)
      .catch((e) => log.error('automações: falha no ciclo', { erro: (e as Error).message }));
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
export function iniciarWorkerAutomacoes(intervaloMs = 30_000): void {
  const ciclo = async () => {
    try { await rodarAutomacoes(); } catch (e) { log.error('worker de automações', { erro: (e as Error).message }); }
    timer = setTimeout(() => void ciclo(), intervaloMs);
  };
  timer = setTimeout(() => void ciclo(), 5_000);
  log.info('worker de automações iniciado', { intervaloMs });
}
export function pararWorkerAutomacoes(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

// ─────────────────────────── Disparo pela mensagem recebida ───────────────────────────

/**
 * Chamado pela ingestão quando chega mensagem do lead (dentro da mesma
 * transação, protegido por SAVEPOINT: falha aqui nunca derruba a mensagem).
 */
export async function aoReceberMensagem(c: Cliente, m: {
  mensagemId: string; contatoId: string; conversaId: string; texto: string | null; recebidaEm: Date;
}): Promise<void> {
  await c.query('SAVEPOINT automacoes');
  try {
    await tratarRecebida(c, m);
    await c.query('RELEASE SAVEPOINT automacoes');
  } catch (e) {
    await c.query('ROLLBACK TO SAVEPOINT automacoes');
    log.error('automações: falha ao tratar mensagem recebida', { erro: (e as Error).message });
  }
}

async function tratarRecebida(c: Cliente, m: { mensagemId: string; contatoId: string; conversaId: string; texto: string | null; recebidaEm: Date }): Promise<void> {
  const ativas = await carregarAtivas(c, ['lembrete_agendamento', 'fora_horario', 'boas_vindas']);
  if (!ativas.length) return;
  const optOut = (await c.query<{ opt_out: boolean }>('SELECT opt_out FROM contato WHERE id = $1', [m.contatoId])).rows[0]?.opt_out;
  if (optOut) return;
  const fuso = await fusoDaEmpresa(c);

  // 1. Resposta a um lembrete (confirmar / remarcar).
  if (m.texto) {
    const resp = normalizarResposta(m.texto);
    for (const a of ativas.filter((x) => x.tipo === 'lembrete_agendamento')) {
      const cfg = a.config as ConfigLembrete;
      if (!cfg.respostas.ativo || !resp) continue;
      const confirmar = cfg.respostas.confirmar.includes(resp);
      const remarcar = !confirmar && cfg.respostas.remarcar.includes(resp);
      if (!confirmar && !remarcar) continue;
      // O lembrete mais recente que já saiu para este contato, de agendamento ainda futuro.
      const x = (await c.query<{ id: string; atividade_id: string; vence_em: Date; tipo: string }>(
        `SELECT x.id, x.atividade_id, at.vence_em, at.tipo FROM automacao_execucao x
           JOIN atividade at ON at.id = x.atividade_id
          WHERE x.automacao_id = $1 AND x.contato_id = $2 AND at.estado = 'pendente' AND at.vence_em > now()
            AND EXISTS (SELECT 1 FROM envio_programado p WHERE p.automacao_execucao_id = x.id AND p.estado = 'enviado')
          ORDER BY (SELECT max(p.tentado_em) FROM envio_programado p WHERE p.automacao_execucao_id = x.id) DESC LIMIT 1`,
        [a.id, m.contatoId])).rows[0];
      if (!x) continue;
      const quando = `${extrasDeHorario(x.vence_em, fuso, x.tipo).data} às ${extrasDeHorario(x.vence_em, fuso, x.tipo).hora}`;
      if (confirmar) {
        await c.query(`UPDATE atividade SET situacao = 'confirmado' WHERE id = $1`, [x.atividade_id]);
      }
      await registrarMensagem(c, m.conversaId, {
        texto: confirmar
          ? `✅ O lead confirmou pelo lembrete automático: ${NOMES_ATIVIDADE[x.tipo] ?? x.tipo} de ${quando}.`
          : `🔁 O lead pediu para REMARCAR pelo lembrete automático: ${NOMES_ATIVIDADE[x.tipo] ?? x.tipo} de ${quando}. Fale com ele.`,
        notaInterna: true,
      }, null);
      const texto = confirmar ? cfg.respostas.textoConfirmado : cfg.respostas.textoRemarcar;
      if (texto) {
        await c.query(
          `INSERT INTO envio_programado (empresa_id, contato_id, conversa_id, texto, enviar_em, autor_id, automacao_execucao_id, passo)
           VALUES (tenant_atual(), $1, $2, $3, now(), NULL, $4, -1)`,
          [m.contatoId, m.conversaId, aplicarExtras(texto, extrasDeHorario(x.vence_em, fuso, x.tipo)), x.id]);
        await c.query(`UPDATE automacao_execucao SET estado = 'ativa', encerrada_em = NULL, motivo_parada = NULL WHERE id = $1 AND estado = 'concluida'`, [x.id]);
      }
      return; // resposta ao lembrete não dispara boas-vindas nem fora do horário
    }
  }

  // 2. Fora do horário.
  let saiuForaHorario = false;
  for (const a of ativas.filter((x) => x.tipo === 'fora_horario')) {
    const cfg = a.config as ConfigForaHorario;
    if (dentroDoExpediente(m.recebidaEm, cfg.expediente, fuso)) continue;
    const recente = await c.query(
      `SELECT 1 FROM automacao_execucao WHERE automacao_id = $1 AND contato_id = $2
          AND iniciada_em > now() - make_interval(hours => $3) LIMIT 1`, [a.id, m.contatoId, cfg.intervaloHoras]);
    if (recente.rows[0]) { saiuForaHorario = true; continue; }
    const horarios = a.passos.map((p) => new Date(Date.now() + p.minutos * 60_000));
    if (await iniciarExecucao(c, a, { chave: m.mensagemId, contatoId: m.contatoId, conversaId: m.conversaId, baseEm: m.recebidaEm, horarios })) {
      saiuForaHorario = true;
    }
  }

  // 3. Boas-vindas: só na primeira mensagem que o contato manda.
  const boas = ativas.filter((x) => x.tipo === 'boas_vindas');
  if (boas.length) {
    const primeira = (await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM mensagem m JOIN conversa cv ON cv.id = m.conversa_id
        WHERE cv.contato_id = $1 AND m.direcao = 'entrada'`, [m.contatoId])).rows[0]!.n === 1;
    if (!primeira) return;
    for (const a of boas) {
      if ((a.config as ConfigBoasVindas).pularSeForaHorario && saiuForaHorario) continue;
      if (a.ativada_em > m.recebidaEm) continue;
      const horarios = a.passos.map((p) => new Date(Date.now() + p.minutos * 60_000));
      await iniciarExecucao(c, a, { chave: m.contatoId, contatoId: m.contatoId, conversaId: m.conversaId, baseEm: m.recebidaEm, horarios });
    }
  }
}
