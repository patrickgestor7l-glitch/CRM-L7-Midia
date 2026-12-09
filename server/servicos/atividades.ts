import type { Cliente } from '../db/conexao.ts';
import type {
  AtividadeDTO, EstadoAtividade, ResumoAgendaDTO, SituacaoAgendamento, TipoAtividade,
} from '../compartilhado/tipos.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import { iso, isoObrig } from './mapeadores.ts';

/**
 * Atividades: a "próxima ação" de cada lead (PRD §8). "Atrasada" é calculada
 * na consulta (RN-ATIV-03); o dia de "hoje" é o do horário de Brasília.
 */

const FUSO = 'America/Sao_Paulo';
export const AGENDAMENTOS: TipoAtividade[] = ['consulta', 'reuniao', 'visita'];

const SELECT_ATIVIDADE = `
  SELECT a.*, c.nome AS contato_nome, c.telefone_e164 AS contato_telefone,
         o.titulo AS oportunidade_titulo, u.nome AS responsavel_nome,
         (SELECT cv.id FROM conversa cv WHERE cv.contato_id = a.contato_id
           ORDER BY cv.ultima_mensagem_em DESC NULLS LAST LIMIT 1) AS conversa_id
    FROM atividade a
    JOIN contato c ON c.id = a.contato_id
    LEFT JOIN oportunidade o ON o.id = a.oportunidade_id
    LEFT JOIN usuario u ON u.id = a.responsavel_id`;

function paraAtividade(r: Record<string, unknown>): AtividadeDTO {
  const estado = r['estado'] as EstadoAtividade;
  const vence = r['vence_em'] as Date;
  return {
    id: String(r['id']),
    contatoId: String(r['contato_id']),
    contatoNome: (r['contato_nome'] as string | null) ?? null,
    contatoTelefone: String(r['contato_telefone']),
    conversaId: (r['conversa_id'] as string | null) ?? null,
    oportunidadeId: (r['oportunidade_id'] as string | null) ?? null,
    oportunidadeTitulo: (r['oportunidade_titulo'] as string | null) ?? null,
    tipo: r['tipo'] as TipoAtividade,
    titulo: (r['titulo'] as string | null) ?? null,
    observacoes: (r['observacoes'] as string | null) ?? null,
    responsavelId: (r['responsavel_id'] as string | null) ?? null,
    responsavelNome: (r['responsavel_nome'] as string | null) ?? null,
    venceEm: isoObrig(vence),
    duracaoMin: (r['duracao_min'] as number | null) ?? null,
    estado,
    situacao: (r['situacao'] as SituacaoAgendamento | null) ?? null,
    atrasada: estado === 'pendente' && vence.getTime() < Date.now(),
    concluidaEm: iso(r['concluida_em']),
    criadoEm: isoObrig(r['criado_em']),
  };
}

export type PeriodoAgenda = 'atrasadas' | 'hoje' | 'proximas' | 'pendentes' | 'concluidas';

export interface FiltroAtividades {
  contatoId?: string;
  oportunidadeId?: string;
  responsavelId?: string;
  periodo?: PeriodoAgenda;
}

export async function listarAtividades(c: Cliente, f: FiltroAtividades): Promise<AtividadeDTO[]> {
  const onde: string[] = [];
  const params: unknown[] = [];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (f.contatoId) onde.push(`a.contato_id = ${p(f.contatoId)}`);
  if (f.oportunidadeId) onde.push(`a.oportunidade_id = ${p(f.oportunidadeId)}`);
  if (f.responsavelId) onde.push(`a.responsavel_id = ${p(f.responsavelId)}`);
  const hoje = `(now() AT TIME ZONE '${FUSO}')::date`;
  const dia = `(a.vence_em AT TIME ZONE '${FUSO}')::date`;
  let ordem = 'a.vence_em';
  switch (f.periodo ?? 'pendentes') {
    case 'atrasadas': onde.push(`a.estado = 'pendente' AND a.vence_em < now()`); break;
    case 'hoje': onde.push(`a.estado = 'pendente' AND ${dia} = ${hoje} AND a.vence_em >= now()`); break;
    case 'proximas': onde.push(`a.estado = 'pendente' AND ${dia} > ${hoje}`); break;
    case 'pendentes': onde.push(`a.estado = 'pendente'`); break;
    case 'concluidas': onde.push(`a.estado <> 'pendente'`); ordem = 'coalesce(a.concluida_em, a.atualizado_em) DESC'; break;
  }
  const r = await c.query(
    `${SELECT_ATIVIDADE} WHERE ${onde.join(' AND ')} ORDER BY ${ordem} LIMIT 300`, params);
  return r.rows.map(paraAtividade);
}

/** Contadores para o menu: atrasadas e para hoje (de um responsável, ou de todos). */
export async function resumoAgenda(c: Cliente, responsavelId: string | null): Promise<ResumoAgendaDTO> {
  const r = await c.query<{ atrasadas: number; hoje: number }>(
    `SELECT count(*) FILTER (WHERE vence_em < now())::int AS atrasadas,
            count(*) FILTER (WHERE vence_em >= now()
                               AND (vence_em AT TIME ZONE '${FUSO}')::date = (now() AT TIME ZONE '${FUSO}')::date)::int AS hoje
       FROM atividade
      WHERE estado = 'pendente' AND ($1::uuid IS NULL OR responsavel_id = $1)`,
    [responsavelId],
  );
  return r.rows[0]!;
}

export async function obterAtividade(c: Cliente, id: string): Promise<AtividadeDTO> {
  const r = await c.query(`${SELECT_ATIVIDADE} WHERE a.id = $1`, [id]);
  if (!r.rows[0]) throw naoEncontrado('Atividade não encontrada.');
  return paraAtividade(r.rows[0]);
}

export interface DadosAtividade {
  contatoId: string;
  oportunidadeId?: string | null;
  tipo: TipoAtividade;
  titulo?: string | null;
  observacoes?: string | null;
  responsavelId?: string | null;
  venceEm: string;
  duracaoMin?: number | null;
}

export async function criarAtividade(c: Cliente, d: DadosAtividade): Promise<AtividadeDTO> {
  const ct = await c.query('SELECT 1 FROM contato WHERE id = $1', [d.contatoId]);
  if (!ct.rows[0]) throw naoEncontrado('Contato não encontrado.');
  let op = d.oportunidadeId ?? null;
  if (op) {
    const o = await c.query('SELECT 1 FROM oportunidade WHERE id = $1 AND contato_id = $2', [op, d.contatoId]);
    if (!o.rows[0]) throw new ErroHttp(422, 'oportunidade_invalida', 'A oportunidade não é deste contato.');
  } else {
    // Sem oportunidade informada: liga à oportunidade em aberto mais recente do contato, se houver.
    const o = await c.query<{ id: string }>(
      `SELECT id FROM oportunidade WHERE contato_id = $1 AND status_comercial = 'em_aberto' ORDER BY criada_em DESC LIMIT 1`,
      [d.contatoId]);
    op = o.rows[0]?.id ?? null;
  }
  const r = await c.query<{ id: string }>(
    `INSERT INTO atividade (empresa_id, contato_id, oportunidade_id, tipo, titulo, observacoes, responsavel_id,
                            vence_em, duracao_min, criado_por_id)
     VALUES (tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, usuario_atual()) RETURNING id`,
    [d.contatoId, op, d.tipo, d.titulo?.trim() || null, d.observacoes?.trim() || null, d.responsavelId ?? null,
      d.venceEm, AGENDAMENTOS.includes(d.tipo) ? (d.duracaoMin ?? null) : null],
  );
  return obterAtividade(c, r.rows[0]!.id);
}

export interface PatchAtividade {
  tipo?: TipoAtividade;
  titulo?: string | null;
  observacoes?: string | null;
  responsavelId?: string | null;
  venceEm?: string;
  duracaoMin?: number | null;
  estado?: EstadoAtividade;
  situacao?: SituacaoAgendamento | null;
}

export async function atualizarAtividade(c: Cliente, id: string, p: PatchAtividade): Promise<AtividadeDTO> {
  const atual = await c.query('SELECT * FROM atividade WHERE id = $1 FOR UPDATE', [id]);
  const linha = atual.rows[0];
  if (!linha) throw naoEncontrado('Atividade não encontrada.');
  const tipo = p.tipo ?? (linha['tipo'] as TipoAtividade);
  const patch: PatchAtividade = { ...p };

  // Situação do agendamento decide o estado: realizado / não compareceu encerram, cancelado cancela.
  if (patch.situacao !== undefined && patch.situacao !== null) {
    if (!AGENDAMENTOS.includes(tipo)) {
      throw new ErroHttp(422, 'situacao_invalida', 'Situação só vale para consulta, reunião ou visita.');
    }
    if (patch.estado === undefined) {
      patch.estado = patch.situacao === 'cancelado' ? 'cancelada'
        : patch.situacao === 'confirmado' ? 'pendente' : 'concluida';
    }
  }
  if (patch.tipo !== undefined && !AGENDAMENTOS.includes(tipo)) {
    patch.situacao = null;
    patch.duracaoMin = null;
  }

  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (col: string, v: unknown) => { params.push(v); sets.push(`${col} = $${params.length}`); };
  if (patch.tipo !== undefined) set('tipo', patch.tipo);
  if (patch.titulo !== undefined) set('titulo', patch.titulo?.trim() || null);
  if (patch.observacoes !== undefined) set('observacoes', patch.observacoes?.trim() || null);
  if (patch.responsavelId !== undefined) set('responsavel_id', patch.responsavelId);
  if (patch.venceEm !== undefined) set('vence_em', patch.venceEm);
  if (patch.duracaoMin !== undefined) set('duracao_min', patch.duracaoMin);
  if (patch.situacao !== undefined) set('situacao', patch.situacao);
  if (patch.estado !== undefined && patch.estado !== linha['estado']) {
    set('estado', patch.estado);
    if (patch.estado === 'concluida') { sets.push('concluida_em = now()', 'concluida_por_id = usuario_atual()'); }
    else { sets.push('concluida_em = NULL', 'concluida_por_id = NULL'); }
  }
  if (sets.length) {
    params.push(id);
    await c.query(`UPDATE atividade SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
  }
  return obterAtividade(c, id);
}

export async function excluirAtividade(c: Cliente, id: string): Promise<void> {
  const r = await c.query('DELETE FROM atividade WHERE id = $1', [id]);
  if (!r.rowCount) throw naoEncontrado('Atividade não encontrada.');
}

/** Responsável atual de uma atividade (para a regra do atendente). */
export async function responsavelDaAtividade(c: Cliente, id: string): Promise<string | null> {
  const r = await c.query<{ responsavel_id: string | null }>('SELECT responsavel_id FROM atividade WHERE id = $1', [id]);
  if (!r.rows[0]) throw naoEncontrado('Atividade não encontrada.');
  return r.rows[0].responsavel_id;
}
