import type { Cliente } from '../db/conexao.ts';
import type { CampoPersonalizadoDTO, ContatoDTO, EtiquetaDTO, TipoCampo } from '../compartilhado/tipos.ts';
import { normalizarValor } from '../compartilhado/campos.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import { contatoCompleto } from './contatos.ts';

/** Etiquetas e campos personalizados do contato (C-06). Isolamento por RLS. */

const CORES = ['#2563EB', '#16A34A', '#D97706', '#DC2626', '#7C3AED', '#0891B2', '#DB2777', '#64748B'];

function nomeRepetido(e: unknown, o_que: string): never {
  if ((e as { code?: string }).code === '23505') throw new ErroHttp(409, 'nome_existente', `Já existe ${o_que} com esse nome.`);
  throw e;
}

// ─────────────────────────── Etiquetas ───────────────────────────

export interface EtiquetaComUso extends EtiquetaDTO { contatos: number }

export async function listarEtiquetas(c: Cliente): Promise<EtiquetaComUso[]> {
  const r = await c.query<{ id: string; nome: string; cor: string; contatos: number }>(
    `SELECT e.id, e.nome, e.cor, (SELECT count(*)::int FROM contato_etiqueta ce WHERE ce.etiqueta_id = e.id) AS contatos
       FROM etiqueta e ORDER BY lower(e.nome)`,
  );
  return r.rows;
}

export async function criarEtiqueta(c: Cliente, d: { nome: string; cor?: string }): Promise<EtiquetaDTO> {
  let cor = d.cor;
  if (!cor) {
    const n = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM etiqueta');
    cor = CORES[(n.rows[0]?.n ?? 0) % CORES.length]!;
  }
  const r = await c.query<EtiquetaDTO>(
    'INSERT INTO etiqueta (empresa_id, nome, cor) VALUES (tenant_atual(), $1, $2) RETURNING id, nome, cor',
    [d.nome.trim(), cor],
  ).catch((e) => nomeRepetido(e, 'uma etiqueta'));
  return r.rows[0]!;
}

export async function atualizarEtiqueta(c: Cliente, id: string, d: { nome?: string; cor?: string }): Promise<EtiquetaDTO> {
  const r = await c.query<EtiquetaDTO>(
    `UPDATE etiqueta SET nome = coalesce($2, nome), cor = coalesce($3, cor) WHERE id = $1 RETURNING id, nome, cor`,
    [id, d.nome?.trim() ?? null, d.cor ?? null],
  ).catch((e) => nomeRepetido(e, 'uma etiqueta'));
  if (!r.rows[0]) throw naoEncontrado('Etiqueta não encontrada.');
  return r.rows[0];
}

/** Apaga a etiqueta (sai de todos os contatos; os contatos ficam). */
export async function excluirEtiqueta(c: Cliente, id: string): Promise<void> {
  const r = await c.query('DELETE FROM etiqueta WHERE id = $1', [id]);
  if (!r.rowCount) throw naoEncontrado('Etiqueta não encontrada.');
}

async function exigirEtiquetas(c: Cliente, ids: string[]) {
  if (!ids.length) return;
  const r = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM etiqueta WHERE id = ANY($1::uuid[])', [ids]);
  if (r.rows[0]!.n !== new Set(ids).size) throw new ErroHttp(422, 'etiqueta_invalida', 'Etiqueta não encontrada.');
}

/** Define exatamente quais etiquetas o contato tem. */
export async function definirEtiquetasContato(c: Cliente, contatoId: string, ids: string[]): Promise<ContatoDTO> {
  const ct = await c.query('SELECT 1 FROM contato WHERE id = $1', [contatoId]);
  if (!ct.rows[0]) throw naoEncontrado('Contato não encontrado.');
  const unicos = [...new Set(ids)];
  await exigirEtiquetas(c, unicos);
  await c.query('DELETE FROM contato_etiqueta WHERE contato_id = $1 AND NOT (etiqueta_id = ANY($2::uuid[]))', [contatoId, unicos]);
  await c.query(
    `INSERT INTO contato_etiqueta (empresa_id, contato_id, etiqueta_id)
     SELECT tenant_atual(), $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
    [contatoId, unicos],
  );
  return contatoCompleto(c, contatoId);
}

/** Põe ou tira uma etiqueta de vários contatos de uma vez. */
export async function etiquetarEmMassa(c: Cliente, etiquetaId: string, contatoIds: string[], remover: boolean): Promise<number> {
  await exigirEtiquetas(c, [etiquetaId]);
  if (remover) {
    const r = await c.query('DELETE FROM contato_etiqueta WHERE etiqueta_id = $1 AND contato_id = ANY($2::uuid[])', [etiquetaId, contatoIds]);
    return r.rowCount ?? 0;
  }
  const r = await c.query(
    `INSERT INTO contato_etiqueta (empresa_id, contato_id, etiqueta_id)
     SELECT tenant_atual(), ct.id, $1 FROM contato ct WHERE ct.id = ANY($2::uuid[])
     ON CONFLICT DO NOTHING`,
    [etiquetaId, contatoIds],
  );
  return r.rowCount ?? 0;
}

// ─────────────────────────── Campos personalizados ───────────────────────────

const paraCampo = (r: Record<string, unknown>): CampoPersonalizadoDTO => ({
  id: String(r['id']),
  nome: String(r['nome']),
  tipo: r['tipo'] as TipoCampo,
  opcoes: (r['opcoes'] as string[]) ?? [],
  ordem: Number(r['ordem']),
});

function limparOpcoes(tipo: TipoCampo, opcoes: string[] | undefined): string[] {
  if (tipo !== 'selecao') return [];
  const lista = [...new Set((opcoes ?? []).map((o) => o.trim()).filter(Boolean))];
  if (!lista.length) throw new ErroHttp(422, 'opcoes_obrigatorias', 'Informe ao menos uma opção da lista.');
  if (lista.length > 50) throw new ErroHttp(422, 'opcoes_demais', 'No máximo 50 opções.');
  return lista;
}

export async function listarCampos(c: Cliente): Promise<CampoPersonalizadoDTO[]> {
  const r = await c.query('SELECT * FROM campo_personalizado ORDER BY ordem, lower(nome)');
  return r.rows.map(paraCampo);
}

export async function criarCampo(c: Cliente, d: { nome: string; tipo: TipoCampo; opcoes?: string[] }): Promise<CampoPersonalizadoDTO> {
  const opcoes = limparOpcoes(d.tipo, d.opcoes);
  const r = await c.query(
    `INSERT INTO campo_personalizado (empresa_id, nome, tipo, opcoes, ordem)
     VALUES (tenant_atual(), $1, $2, $3, (SELECT coalesce(max(ordem), 0) + 1 FROM campo_personalizado))
     RETURNING *`,
    [d.nome.trim(), d.tipo, opcoes],
  ).catch((e) => nomeRepetido(e, 'um campo'));
  return paraCampo(r.rows[0]!);
}

/**
 * Renomeia, muda as opções ou a ordem. O tipo não muda (os valores já
 * gravados seriam reinterpretados). Opção removida da lista: quem a tinha
 * fica sem valor nesse campo.
 */
export async function atualizarCampo(c: Cliente, id: string, d: { nome?: string; opcoes?: string[]; ordem?: number }): Promise<CampoPersonalizadoDTO> {
  const atual = await c.query('SELECT * FROM campo_personalizado WHERE id = $1 FOR UPDATE', [id]);
  if (!atual.rows[0]) throw naoEncontrado('Campo não encontrado.');
  const campo = paraCampo(atual.rows[0]);
  const opcoes = d.opcoes !== undefined ? limparOpcoes(campo.tipo, d.opcoes) : null;
  const r = await c.query(
    `UPDATE campo_personalizado SET nome = coalesce($2, nome), opcoes = coalesce($3, opcoes), ordem = coalesce($4, ordem)
      WHERE id = $1 RETURNING *`,
    [id, d.nome?.trim() ?? null, opcoes, d.ordem ?? null],
  ).catch((e) => nomeRepetido(e, 'um campo'));
  if (opcoes) {
    await c.query('DELETE FROM contato_campo_valor WHERE campo_id = $1 AND NOT (valor = ANY($2::text[]))', [id, opcoes]);
  }
  return paraCampo(r.rows[0]!);
}

/** Apaga o campo e os valores preenchidos nele. */
export async function excluirCampo(c: Cliente, id: string): Promise<void> {
  const r = await c.query('DELETE FROM campo_personalizado WHERE id = $1', [id]);
  if (!r.rowCount) throw naoEncontrado('Campo não encontrado.');
}

/** Grava valores de campos de um contato. Vazio/null apaga o valor. */
export async function salvarCamposContato(c: Cliente, contatoId: string, valores: Record<string, unknown>): Promise<ContatoDTO> {
  const ct = await c.query('SELECT 1 FROM contato WHERE id = $1 FOR UPDATE', [contatoId]);
  if (!ct.rows[0]) throw naoEncontrado('Contato não encontrado.');
  const ids = Object.keys(valores);
  if (!ids.length) return contatoCompleto(c, contatoId);
  const campos = await c.query('SELECT * FROM campo_personalizado WHERE id = ANY($1::uuid[])', [ids]);
  const porId = new Map(campos.rows.map((r) => [String(r['id']), paraCampo(r)]));
  for (const id of ids) {
    const campo = porId.get(id);
    if (!campo) throw new ErroHttp(422, 'campo_invalido', 'Campo personalizado não encontrado.');
    const n = normalizarValor(campo.tipo, valores[id], campo.opcoes);
    if (!n.ok) throw new ErroHttp(422, 'valor_invalido', `${campo.nome}: ${n.erro}`, { campoId: id });
    if (n.valor === null) {
      await c.query('DELETE FROM contato_campo_valor WHERE contato_id = $1 AND campo_id = $2', [contatoId, id]);
    } else {
      await c.query(
        `INSERT INTO contato_campo_valor (empresa_id, contato_id, campo_id, valor) VALUES (tenant_atual(), $1, $2, $3)
         ON CONFLICT (contato_id, campo_id) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now()`,
        [contatoId, id, n.valor],
      );
    }
  }
  return contatoCompleto(c, contatoId);
}
