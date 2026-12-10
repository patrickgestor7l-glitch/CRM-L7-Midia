/**
 * Distribuição automática de leads: rodízio entre quem está marcado para
 * receber (decisão do Patrick: entre todos, com o CRM aberto ou não).
 *
 * Só age em lead novo que chega pelo WhatsApp e só se a conversa ainda não
 * tem responsável — quem já atende o contato continua atendendo.
 */
import type { Cliente } from '../db/conexao.ts';
import type { DistribuicaoDTO } from '../compartilhado/tipos.ts';
import { naoEncontrado } from '../http/roteador.ts';

interface Fila { id: string; nome: string }

async function fila(c: Cliente): Promise<Fila[]> {
  return (await c.query<Fila>(
    'SELECT id, nome FROM usuario WHERE ativo AND recebe_leads AND NOT suporte ORDER BY lower(nome), id')).rows;
}

function seguinte(lista: Fila[], ultimo: string | null): Fila | null {
  if (!lista.length) return null;
  const i = lista.findIndex((u) => u.id === ultimo);
  return lista[(i + 1) % lista.length]!;
}

async function config(c: Cliente, travar: boolean): Promise<{ ativa: boolean; ultimo: string | null }> {
  await c.query('INSERT INTO distribuicao_leads (empresa_id) VALUES (tenant_atual()) ON CONFLICT DO NOTHING');
  const r = await c.query<{ ativa: boolean; ultimo_usuario_id: string | null }>(
    `SELECT ativa, ultimo_usuario_id FROM distribuicao_leads${travar ? ' FOR UPDATE' : ''}`);
  return { ativa: r.rows[0]!.ativa, ultimo: r.rows[0]!.ultimo_usuario_id };
}

/** Dá um responsável ao lead novo, se a distribuição estiver ligada. Devolve quem recebeu. */
export async function distribuirLead(c: Cliente, conversaId: string, oportunidadeId: string): Promise<string | null> {
  const cv = await c.query<{ responsavel_id: string | null }>('SELECT responsavel_id FROM conversa WHERE id = $1', [conversaId]);
  const atual = cv.rows[0]?.responsavel_id ?? null;
  if (atual) {
    // Contato que já tem atendente: a nova oportunidade fica com ele.
    await c.query('UPDATE oportunidade SET responsavel_id = $1 WHERE id = $2 AND responsavel_id IS NULL', [atual, oportunidadeId]);
    return null;
  }
  // FOR UPDATE: dois leads ao mesmo tempo não caem na mesma pessoa.
  const cfg = await config(c, true);
  if (!cfg.ativa) return null;
  const quem = seguinte(await fila(c), cfg.ultimo);
  if (!quem) return null;
  await c.query('UPDATE conversa SET responsavel_id = $1 WHERE id = $2', [quem.id, conversaId]);
  await c.query('UPDATE oportunidade SET responsavel_id = $1 WHERE id = $2', [quem.id, oportunidadeId]);
  await c.query('UPDATE distribuicao_leads SET ultimo_usuario_id = $1, atualizado_em = now()', [quem.id]);
  return quem.id;
}

export async function obterDistribuicao(c: Cliente): Promise<DistribuicaoDTO> {
  const cfg = await config(c, false);
  const usuarios = await c.query<{ id: string; nome: string; papel: DistribuicaoDTO['usuarios'][number]['papel']; recebe_leads: boolean }>(
    'SELECT id, nome, papel, recebe_leads FROM usuario WHERE ativo AND NOT suporte ORDER BY lower(nome), id');
  const proximo = seguinte(await fila(c), cfg.ultimo);
  return {
    ativa: cfg.ativa,
    proximo: proximo ? { id: proximo.id, nome: proximo.nome } : null,
    usuarios: usuarios.rows.map((u) => ({ id: u.id, nome: u.nome, papel: u.papel, recebeLeads: u.recebe_leads })),
  };
}

export async function ligarDistribuicao(c: Cliente, ativa: boolean): Promise<DistribuicaoDTO> {
  await config(c, true);
  await c.query('UPDATE distribuicao_leads SET ativa = $1, atualizado_em = now()', [ativa]);
  return obterDistribuicao(c);
}

export async function definirRecebeLeads(c: Cliente, usuarioId: string, recebe: boolean): Promise<DistribuicaoDTO> {
  const r = await c.query('UPDATE usuario SET recebe_leads = $1 WHERE id = $2 AND ativo RETURNING id', [recebe, usuarioId]);
  if (!r.rows[0]) throw naoEncontrado('Usuário não encontrado.');
  return obterDistribuicao(c);
}
