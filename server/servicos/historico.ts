/**
 * Histórico legível das alterações relevantes.
 * As linhas brutas vêm de gatilhos do banco (oportunidade_etapa_historico e
 * log_auditoria) — aqui só são traduzidas para frases.
 */
import type { Cliente } from '../db/conexao.ts';
import type { EventoHistoricoDTO } from '../compartilhado/tipos.ts';
import { formatarCentavos, isoObrig } from './mapeadores.ts';

const ROTULOS: Record<string, string> = {
  titulo: 'Título',
  responsavel_id: 'Responsável',
  status_comercial: 'Status',
  motivo_perda_id: 'Motivo da perda',
  valor_estimado_cents: 'Valor estimado',
  valor_proposta_cents: 'Valor da proposta',
  valor_fechado_cents: 'Valor fechado',
  valor_recebido_cents: 'Valor recebido',
  data_prevista_fechamento: 'Previsão de fechamento',
  data_venda: 'Data da venda',
  nome: 'Nome',
  telefone_e164: 'Telefone',
  email: 'E-mail',
  observacoes: 'Observações',
  opt_out: 'Não quer receber contato',
  fonte: 'De onde veio',
};

const STATUS: Record<string, string> = { em_aberto: 'Em aberto', ganho: 'Ganho', perdido: 'Perdido' };

function formatarData(v: unknown): string {
  if (typeof v !== 'string') return '—';
  const [a, m, d] = v.split('-');
  return a && m && d ? `${d}/${m}/${a}` : v;
}

async function mapasDeNomes(c: Cliente) {
  const [u, mp, e] = await Promise.all([
    c.query<{ id: string; nome: string }>('SELECT id, nome FROM usuario'),
    c.query<{ id: string; nome: string }>('SELECT id, nome FROM motivo_perda'),
    c.query<{ id: string; nome: string }>('SELECT id, nome FROM etapa'),
  ]);
  const m = (rows: { id: string; nome: string }[]) => new Map(rows.map((r) => [r.id, r.nome]));
  return { usuarios: m(u.rows), motivos: m(mp.rows), etapas: m(e.rows) };
}

function formatarValor(campo: string, v: unknown, nomes: Awaited<ReturnType<typeof mapasDeNomes>>): string {
  if (v == null || v === '') return '—';
  if (campo.endsWith('_cents')) return formatarCentavos(v);
  if (campo === 'responsavel_id') return nomes.usuarios.get(String(v)) ?? 'usuário removido';
  if (campo === 'motivo_perda_id') return nomes.motivos.get(String(v)) ?? '—';
  if (campo === 'status_comercial') return STATUS[String(v)] ?? String(v);
  if (campo.startsWith('data_')) return formatarData(v);
  if (typeof v === 'boolean') return v ? 'Sim' : 'Não';
  return String(v);
}

function linhasDeAlteracao(antes: Record<string, unknown>, depois: Record<string, unknown>, nomes: Awaited<ReturnType<typeof mapasDeNomes>>): string[] {
  return Object.keys(depois).map(
    (campo) => `${ROTULOS[campo] ?? campo}: ${formatarValor(campo, antes[campo], nomes)} → ${formatarValor(campo, depois[campo], nomes)}`,
  );
}

export async function historicoOportunidade(c: Cliente, oportunidadeId: string): Promise<EventoHistoricoDTO[]> {
  const nomes = await mapasDeNomes(c);
  const eventos: EventoHistoricoDTO[] = [];

  const etapas = await c.query<{ id: string; etapa_anterior_id: string | null; etapa_nova_id: string; alterado_por_id: string | null; alterado_em: Date }>(
    'SELECT * FROM oportunidade_etapa_historico WHERE oportunidade_id = $1',
    [oportunidadeId],
  );
  let etapaInicial: string | null = null;
  for (const r of etapas.rows) {
    if (r.etapa_anterior_id === null) {
      etapaInicial = nomes.etapas.get(r.etapa_nova_id) ?? null;
      continue;
    }
    eventos.push({
      id: r.id,
      tipo: 'etapa',
      ocorridoEm: isoObrig(r.alterado_em),
      usuarioNome: r.alterado_por_id ? (nomes.usuarios.get(r.alterado_por_id) ?? null) : null,
      linhas: [`Etapa: ${nomes.etapas.get(r.etapa_anterior_id) ?? '—'} → ${nomes.etapas.get(r.etapa_nova_id) ?? '—'}`],
    });
  }

  const aud = await c.query<{ id: string; acao: string; usuario_id: string | null; valor_anterior: Record<string, unknown> | null; valor_novo: Record<string, unknown> | null; ocorrido_em: Date }>(
    `SELECT * FROM log_auditoria WHERE entidade = 'oportunidade' AND entidade_id = $1`,
    [oportunidadeId],
  );
  for (const r of aud.rows) {
    const usuarioNome = r.usuario_id ? (nomes.usuarios.get(r.usuario_id) ?? null) : null;
    if (r.acao === 'criada') {
      eventos.push({
        id: r.id,
        tipo: 'criacao',
        ocorridoEm: isoObrig(r.ocorrido_em),
        usuarioNome,
        linhas: [etapaInicial ? `Oportunidade criada em ${etapaInicial}` : 'Oportunidade criada'],
      });
    } else {
      eventos.push({
        id: r.id,
        tipo: 'alteracao',
        ocorridoEm: isoObrig(r.ocorrido_em),
        usuarioNome,
        linhas: linhasDeAlteracao(r.valor_anterior ?? {}, r.valor_novo ?? {}, nomes),
      });
    }
  }
  return eventos.sort((a, b) => b.ocorridoEm.localeCompare(a.ocorridoEm));
}

export async function historicoContato(c: Cliente, contatoId: string): Promise<EventoHistoricoDTO[]> {
  const nomes = await mapasDeNomes(c);
  const aud = await c.query<{ id: string; usuario_id: string | null; valor_anterior: Record<string, unknown> | null; valor_novo: Record<string, unknown> | null; ocorrido_em: Date }>(
    `SELECT * FROM log_auditoria WHERE entidade = 'contato' AND entidade_id = $1 ORDER BY ocorrido_em DESC`,
    [contatoId],
  );
  return aud.rows.map((r) => ({
    id: r.id,
    tipo: 'alteracao' as const,
    ocorridoEm: isoObrig(r.ocorrido_em),
    usuarioNome: r.usuario_id ? (nomes.usuarios.get(r.usuario_id) ?? null) : null,
    linhas: linhasDeAlteracao(r.valor_anterior ?? {}, r.valor_novo ?? {}, nomes),
  }));
}
