import type { Cliente } from '../db/conexao.ts';
import type { RespostaRapidaDTO } from '../compartilhado/tipos.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import { isoObrig } from './mapeadores.ts';

/** Respostas rápidas da empresa (I-09). Isolamento por RLS. */

const para = (r: Record<string, unknown>): RespostaRapidaDTO => ({
  id: String(r['id']),
  atalho: String(r['atalho']),
  titulo: String(r['titulo']),
  texto: String(r['texto']),
  atualizadoEm: isoObrig(r['atualizado_em']),
});

/** "Preço do Botox!" → "preco-do-botox" */
export function normalizarAtalho(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/^\/+/, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

export async function listarRespostas(c: Cliente): Promise<RespostaRapidaDTO[]> {
  const r = await c.query('SELECT * FROM resposta_rapida ORDER BY atalho LIMIT 500');
  return r.rows.map(para);
}

function conflito(e: unknown): never {
  if ((e as { code?: string }).code === '23505') {
    throw new ErroHttp(409, 'atalho_existente', 'Já existe uma resposta com esse atalho.');
  }
  throw e;
}

function validarAtalho(atalho: string): string {
  const a = normalizarAtalho(atalho);
  if (!a) throw new ErroHttp(422, 'atalho_invalido', 'Escolha um atalho com letras ou números (ex.: preco).');
  return a;
}

export async function criarResposta(c: Cliente, d: { atalho: string; titulo: string; texto: string }): Promise<RespostaRapidaDTO> {
  const atalho = validarAtalho(d.atalho);
  const r = await c.query(
    `INSERT INTO resposta_rapida (empresa_id, atalho, titulo, texto, criado_por_id)
     VALUES (tenant_atual(), $1, $2, $3, usuario_atual()) RETURNING *`,
    [atalho, d.titulo.trim(), d.texto.trim()],
  ).catch(conflito);
  return para(r.rows[0]!);
}

export async function atualizarResposta(c: Cliente, id: string, d: { atalho?: string; titulo?: string; texto?: string }): Promise<RespostaRapidaDTO> {
  const sets: string[] = [];
  const p: unknown[] = [];
  const set = (col: string, v: unknown) => { p.push(v); sets.push(`${col} = $${p.length}`); };
  if (d.atalho !== undefined) set('atalho', validarAtalho(d.atalho));
  if (d.titulo !== undefined) set('titulo', d.titulo.trim());
  if (d.texto !== undefined) set('texto', d.texto.trim());
  p.push(id);
  const r = sets.length
    ? await c.query(`UPDATE resposta_rapida SET ${sets.join(', ')} WHERE id = $${p.length} RETURNING *`, p).catch(conflito)
    : await c.query('SELECT * FROM resposta_rapida WHERE id = $1', [id]);
  if (!r.rows[0]) throw naoEncontrado('Resposta rápida não encontrada.');
  return para(r.rows[0]);
}

export async function excluirResposta(c: Cliente, id: string): Promise<void> {
  const r = await c.query('DELETE FROM resposta_rapida WHERE id = $1', [id]);
  if (!r.rowCount) throw naoEncontrado('Resposta rápida não encontrada.');
}
