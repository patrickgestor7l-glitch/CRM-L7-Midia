import type { Cliente } from '../db/conexao.ts';
import type { ContatoDetalheDTO, ContatoDTO, ContatoResumoDTO } from '../compartilhado/tipos.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import { normalizarTelefoneDigitado } from '../lib/phone.ts';
import { historicoContato } from './historico.ts';
import { paraContato, paraOportunidade, SELECT_OPORTUNIDADE } from './mapeadores.ts';

export interface DadosContato {
  nome?: string | null;
  telefone?: string;
  email?: string | null;
  observacoes?: string | null;
  origem?: string | null;
}

/** Escapa curingas do ILIKE para que "%" digitado na busca seja literal. */
function escaparLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

export function exigirTelefone(bruto: string): string {
  const r = normalizarTelefoneDigitado(bruto);
  if (!r.e164) {
    throw new ErroHttp(422, 'telefone_invalido', 'Telefone inválido. Use DDD e número, por exemplo (11) 98888-7777.', {
      motivo: r.motivo,
    });
  }
  return r.e164;
}

export async function listarContatos(c: Cliente, busca?: string): Promise<ContatoResumoDTO[]> {
  const termo = (busca ?? '').trim();
  const digitos = termo.replace(/\D/g, '');
  const params: unknown[] = [];
  let filtro = '';
  if (termo) {
    params.push(`%${escaparLike(termo.toLowerCase())}%`);
    filtro = `WHERE lower(coalesce(ct.nome, '')) LIKE $1 OR lower(coalesce(ct.email, '')) LIKE $1`;
    if (digitos.length >= 3) {
      params.push(`%${digitos}%`);
      filtro += ` OR ct.telefone_e164 LIKE $2`;
    }
  }
  const r = await c.query(
    `SELECT ct.*,
            (SELECT count(*)::int FROM oportunidade o WHERE o.contato_id = ct.id AND o.status_comercial = 'em_aberto') AS abertas,
            (SELECT cv.id FROM conversa cv WHERE cv.contato_id = ct.id ORDER BY cv.ultima_mensagem_em DESC NULLS LAST LIMIT 1) AS conversa_id
       FROM contato ct
       ${filtro}
      ORDER BY ct.atualizado_em DESC
      LIMIT 200`,
    params,
  );
  return r.rows.map((l) => ({
    ...paraContato(l),
    oportunidadesAbertas: Number(l['abertas']),
    conversaId: (l['conversa_id'] as string | null) ?? null,
  }));
}

export async function obterContato(c: Cliente, id: string): Promise<ContatoDetalheDTO> {
  const r = await c.query('SELECT * FROM contato WHERE id = $1', [id]);
  const l = r.rows[0];
  if (!l) throw naoEncontrado('Contato não encontrado.');
  const ops = await c.query(`${SELECT_OPORTUNIDADE} WHERE o.contato_id = $1 ORDER BY o.criada_em DESC`, [id]);
  const cv = await c.query<{ id: string }>(
    'SELECT id FROM conversa WHERE contato_id = $1 ORDER BY ultima_mensagem_em DESC NULLS LAST LIMIT 1',
    [id],
  );
  return {
    ...paraContato(l),
    oportunidades: ops.rows.map(paraOportunidade),
    conversaId: cv.rows[0]?.id ?? null,
    historico: await historicoContato(c, id),
  };
}

export async function criarContato(c: Cliente, d: DadosContato & { telefone: string }): Promise<ContatoDTO> {
  const telefone = exigirTelefone(d.telefone);
  const existente = await c.query<{ id: string }>('SELECT id FROM contato WHERE telefone_e164 = $1', [telefone]);
  if (existente.rows[0]) {
    throw new ErroHttp(409, 'contato_existente', 'Já existe um contato com este telefone.', {
      contatoId: existente.rows[0].id,
    });
  }
  const r = await c.query(
    `INSERT INTO contato (empresa_id, nome, telefone_e164, email, observacoes, origem)
     VALUES (tenant_atual(), $1, $2, $3, $4, $5) RETURNING *`,
    [d.nome?.trim() || null, telefone, d.email?.trim() || null, d.observacoes?.trim() || null, d.origem ?? 'cadastro_manual'],
  );
  return paraContato(r.rows[0]!);
}

export async function atualizarContato(c: Cliente, id: string, d: DadosContato): Promise<ContatoDTO> {
  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (coluna: string, valor: unknown) => {
    params.push(valor);
    sets.push(`${coluna} = $${params.length}`);
  };
  if (d.nome !== undefined) set('nome', d.nome?.trim() || null);
  if (d.email !== undefined) set('email', d.email?.trim() || null);
  if (d.observacoes !== undefined) set('observacoes', d.observacoes?.trim() || null);
  if (d.telefone !== undefined) {
    const tel = exigirTelefone(d.telefone);
    const dono = await c.query<{ id: string }>('SELECT id FROM contato WHERE telefone_e164 = $1 AND id <> $2', [tel, id]);
    if (dono.rows[0]) {
      throw new ErroHttp(409, 'contato_existente', 'Outro contato já usa este telefone.', { contatoId: dono.rows[0].id });
    }
    set('telefone_e164', tel);
  }
  if (sets.length === 0) {
    const atual = await c.query('SELECT * FROM contato WHERE id = $1', [id]);
    if (!atual.rows[0]) throw naoEncontrado('Contato não encontrado.');
    return paraContato(atual.rows[0]);
  }
  params.push(id);
  const r = await c.query(`UPDATE contato SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`, params);
  if (!r.rows[0]) throw naoEncontrado('Contato não encontrado.');
  return paraContato(r.rows[0]);
}
