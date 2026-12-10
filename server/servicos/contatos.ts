import type { Cliente } from '../db/conexao.ts';
import type { ContatoDetalheDTO, ContatoDTO, ContatoResumoDTO, TipoCampo } from '../compartilhado/tipos.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import { gerarCsv, lerCsv } from '../lib/csv.ts';
import { normalizarTelefoneDigitado } from '../lib/phone.ts';
import { historicoContato } from './historico.ts';
import { mostrarValor } from '../compartilhado/campos.ts';
import { CAMPOS_SQL, ETIQUETAS_SQL, paraContato, paraOportunidade, SELECT_CONTATO, SELECT_OPORTUNIDADE } from './mapeadores.ts';
import { etapaAtiva } from './funil.ts';
import { criarOportunidade } from './oportunidades.ts';

export interface DadosContato {
  nome?: string | null;
  telefone?: string;
  email?: string | null;
  observacoes?: string | null;
  origem?: string | null;
  fonte?: string | null;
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

export async function listarContatos(
  c: Cliente, busca?: string, limite: number | null = 200, etiquetaId?: string | null,
): Promise<ContatoResumoDTO[]> {
  const termo = (busca ?? '').trim();
  const digitos = termo.replace(/\D/g, '');
  const params: unknown[] = [];
  const conds: string[] = [];
  if (termo) {
    params.push(`%${escaparLike(termo.toLowerCase())}%`);
    let b = `lower(coalesce(ct.nome, '')) LIKE $${params.length} OR lower(coalesce(ct.email, '')) LIKE $${params.length}`;
    if (digitos.length >= 3) {
      params.push(`%${digitos}%`);
      b += ` OR ct.telefone_e164 LIKE $${params.length}`;
    }
    conds.push(`(${b})`);
  }
  if (etiquetaId) {
    params.push(etiquetaId);
    conds.push(`EXISTS (SELECT 1 FROM contato_etiqueta ce WHERE ce.contato_id = ct.id AND ce.etiqueta_id = $${params.length})`);
  }
  const filtro = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const r = await c.query(
    `SELECT ct.*, origem_do_lead(ct.id) AS origem_lead, ${ETIQUETAS_SQL('ct')} AS etiquetas,
            (SELECT count(*)::int FROM oportunidade o WHERE o.contato_id = ct.id AND o.status_comercial = 'em_aberto') AS abertas,
            (SELECT cv.id FROM conversa cv WHERE cv.contato_id = ct.id ORDER BY cv.ultima_mensagem_em DESC NULLS LAST LIMIT 1) AS conversa_id
       FROM contato ct
       ${filtro}
      ORDER BY ct.atualizado_em DESC
      ${limite == null ? '' : `LIMIT ${Math.trunc(limite)}`}`,
    params,
  );
  return r.rows.map((l) => ({
    ...paraContato(l),
    oportunidadesAbertas: Number(l['abertas']),
    conversaId: (l['conversa_id'] as string | null) ?? null,
  }));
}

export async function obterContato(c: Cliente, id: string): Promise<ContatoDetalheDTO> {
  const r = await c.query(`${SELECT_CONTATO} WHERE ct.id = $1`, [id]);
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
    `INSERT INTO contato (empresa_id, nome, telefone_e164, email, observacoes, origem, fonte)
     VALUES (tenant_atual(), $1, $2, $3, $4, $5, $6) RETURNING id`,
    [d.nome?.trim() || null, telefone, d.email?.trim() || null, d.observacoes?.trim() || null, d.origem ?? 'cadastro_manual',
     d.fonte?.trim() || null],
  );
  return contatoCompleto(c, (r.rows[0] as { id: string }).id);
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
  if (d.fonte !== undefined) set('fonte', d.fonte?.trim() || null);
  if (d.telefone !== undefined) {
    const tel = exigirTelefone(d.telefone);
    const dono = await c.query<{ id: string }>('SELECT id FROM contato WHERE telefone_e164 = $1 AND id <> $2', [tel, id]);
    if (dono.rows[0]) {
      throw new ErroHttp(409, 'contato_existente', 'Outro contato já usa este telefone.', { contatoId: dono.rows[0].id });
    }
    set('telefone_e164', tel);
  }
  if (sets.length) {
    params.push(id);
    const r = await c.query(`UPDATE contato SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING id`, params);
    if (!r.rows[0]) throw naoEncontrado('Contato não encontrado.');
  }
  return contatoCompleto(c, id);
}

/** Contato com etiquetas e campos personalizados. */
export async function contatoCompleto(c: Cliente, id: string): Promise<ContatoDTO> {
  const r = await c.query(`${SELECT_CONTATO} WHERE ct.id = $1`, [id]);
  if (!r.rows[0]) throw naoEncontrado('Contato não encontrado.');
  return paraContato(r.rows[0]);
}

// ───────────────────────── Ações em massa ─────────────────────────

/**
 * Apaga contatos de vez, com tudo o que é deles: conversas, mensagens e
 * oportunidades (o histórico de etapa vai junto, em cascata). Não há volta.
 * Fica no log de auditoria só o registro de que o contato foi excluído e por
 * quem — sem nome, telefone ou qualquer dado pessoal.
 */
export async function excluirContatos(c: Cliente, ids: string[]): Promise<{ excluidos: number }> {
  if (ids.length === 0) return { excluidos: 0 };
  const ops = `SELECT id FROM oportunidade WHERE contato_id = ANY($1::uuid[])`;
  const cvs = `SELECT id FROM conversa WHERE contato_id = ANY($1::uuid[])`;
  await c.query(`DELETE FROM atribuicao WHERE contato_id = ANY($1::uuid[]) OR conversa_id IN (${cvs}) OR oportunidade_id IN (${ops})`, [ids]);
  await c.query(`DELETE FROM mensagem WHERE conversa_id IN (${cvs}) OR oportunidade_id IN (${ops})`, [ids]);
  // Oportunidade de outro contato que apontava para uma destas como "anterior" perde só o vínculo.
  await c.query(`UPDATE oportunidade SET anterior_id = NULL WHERE anterior_id IN (${ops}) AND contato_id <> ALL($1::uuid[])`, [ids]);
  await c.query(`DELETE FROM oportunidade WHERE contato_id = ANY($1::uuid[])`, [ids]);
  await c.query(`DELETE FROM conversa WHERE contato_id = ANY($1::uuid[])`, [ids]);
  const r = await c.query<{ id: string; empresa_id: string }>(
    `DELETE FROM contato WHERE id = ANY($1::uuid[]) RETURNING id, empresa_id`, [ids]);
  if (r.rows.length) {
    await c.query(
      `INSERT INTO log_auditoria (empresa_id, usuario_id, entidade, entidade_id, acao)
       SELECT tenant_atual(), usuario_atual(), 'contato', x, 'excluido' FROM unnest($1::uuid[]) AS x`,
      [r.rows.map((l) => l.id)],
    );
  }
  return { excluidos: r.rows.length };
}

/**
 * Move os contatos para uma etapa: as oportunidades em aberto deles NO FUNIL
 * dessa etapa mudam de etapa (o histórico registra cada mudança); quem não tem
 * oportunidade em aberto nesse funil ganha uma nova já nessa etapa. O que o
 * contato tem em outros funis não muda.
 */
export async function moverContatosParaEtapa(
  c: Cliente, ids: string[], etapaId: string, responsavelId: string | null,
): Promise<{ movidas: number; criadas: number }> {
  const etapa = await etapaAtiva(c, etapaId);
  const movidas = await c.query(
    `UPDATE oportunidade SET etapa_id = $2
      WHERE contato_id = ANY($1::uuid[]) AND pipeline_id = $3 AND status_comercial = 'em_aberto' AND etapa_id <> $2
      RETURNING id`,
    [ids, etapaId, etapa.pipeline_id],
  );
  const sem = await c.query<{ id: string; nome: string | null; telefone_e164: string }>(
    `SELECT ct.id, ct.nome, ct.telefone_e164 FROM contato ct
      WHERE ct.id = ANY($1::uuid[])
        AND NOT EXISTS (SELECT 1 FROM oportunidade o
                         WHERE o.contato_id = ct.id AND o.pipeline_id = $2 AND o.status_comercial = 'em_aberto')`,
    [ids, etapa.pipeline_id],
  );
  for (const ct of sem.rows) {
    await criarOportunidade(c, { contatoId: ct.id, titulo: ct.nome?.trim() || ct.telefone_e164, etapaId, responsavelId });
  }
  return { movidas: movidas.rowCount ?? 0, criadas: sem.rows.length };
}

/** "+5511987650001" → "(11) 98765-0001"; outros países ficam no formato internacional. */
function telefoneLegivel(e164: string): string {
  const m = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

/** Planilha (CSV para Excel) com os contatos escolhidos, ou todos os que batem com a busca. */
export async function exportarContatos(c: Cliente, f: { ids?: string[]; busca?: string; etiquetaId?: string }): Promise<string> {
  let lista: string[];
  if (f.ids) lista = f.ids;
  else lista = (await listarContatos(c, f.busca, null, f.etiquetaId)).map((x) => x.id);
  const campos = (await c.query('SELECT id, nome, tipo FROM campo_personalizado ORDER BY ordem, lower(nome)')).rows as
    { id: string; nome: string; tipo: TipoCampo }[];
  const r = await c.query(
    `SELECT ct.nome, ct.telefone_e164, ct.email, ct.observacoes, origem_do_lead(ct.id) AS origem, ct.criado_em,
            (SELECT string_agg(e.nome, ', ' ORDER BY lower(e.nome)) FROM contato_etiqueta ce JOIN etiqueta e ON e.id = ce.etiqueta_id
              WHERE ce.contato_id = ct.id) AS etiquetas,
            ${CAMPOS_SQL('ct')} AS campos,
            (SELECT p.nome || ' › ' || e.nome FROM oportunidade o JOIN etapa e ON e.id = o.etapa_id JOIN pipeline p ON p.id = o.pipeline_id
              WHERE o.contato_id = ct.id AND o.status_comercial = 'em_aberto'
              ORDER BY o.criada_em DESC LIMIT 1) AS etapa,
            (SELECT count(*)::int FROM oportunidade o WHERE o.contato_id = ct.id AND o.status_comercial = 'em_aberto') AS abertas
       FROM contato ct
      WHERE ct.id = ANY($1::uuid[])
      ORDER BY lower(coalesce(ct.nome, '')), ct.telefone_e164`,
    [lista],
  );
  return gerarCsv(
    ['Nome', 'Telefone', 'E-mail', 'Observações', 'Origem', 'Funil › etapa', 'Oportunidades em aberto', 'Cadastrado em', 'Etiquetas',
      ...campos.map((k) => k.nome)],
    r.rows.map((l) => {
      const valores = (l['campos'] as Record<string, string>) ?? {};
      return [
        l['nome'] as string | null, telefoneLegivel(l['telefone_e164'] as string), l['email'] as string | null,
        l['observacoes'] as string | null, l['origem'] as string | null, l['etapa'] as string | null, Number(l['abertas']),
        (l['criado_em'] as Date).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
        l['etiquetas'] as string | null,
        ...campos.map((k) => mostrarValor(k.tipo, valores[k.id]) || null),
      ];
    }),
  );
}

export interface ResultadoImportacao {
  criados: number;
  jaExistiam: number;
  invalidos: { linha: number; motivo: string }[];
  /** Total de linhas inválidas (a lista acima é limitada às primeiras 50). */
  totalInvalidos: number;
}

const LIMITE_LINHAS_IMPORTACAO = 5000;
const chaveColuna = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
const COLUNAS_IMPORTACAO: Record<'nome' | 'telefone' | 'email' | 'observacoes', string[]> = {
  nome: ['nome', 'name', 'nomecompleto', 'cliente', 'contato'],
  telefone: ['telefone', 'celular', 'whatsapp', 'fone', 'phone', 'telefonecelular', 'numero', 'tel'],
  email: ['email', 'mail'],
  observacoes: ['observacoes', 'observacao', 'obs', 'notas', 'anotacoes'],
};

/**
 * Importa contatos de uma planilha CSV. Precisa de uma coluna de telefone no
 * cabeçalho; nome, e-mail e observações são opcionais. Telefone que já existe
 * no CRM não é alterado (conta como "já existia"); telefone inválido é listado
 * com o número da linha para a pessoa corrigir.
 */
export async function importarContatos(c: Cliente, csv: string): Promise<ResultadoImportacao> {
  const linhas = lerCsv(csv);
  if (linhas.length < 2) throw new ErroHttp(422, 'planilha_vazia', 'A planilha está vazia ou só tem o cabeçalho.');
  const cab = linhas[0]!.map(chaveColuna);
  const col = (k: keyof typeof COLUNAS_IMPORTACAO) => cab.findIndex((h) => COLUNAS_IMPORTACAO[k].includes(h));
  const iTel = col('telefone');
  if (iTel === -1) {
    throw new ErroHttp(422, 'planilha_sem_telefone',
      'Não achei a coluna de telefone. A primeira linha precisa ter os títulos das colunas, por exemplo: Nome;Telefone;E-mail.');
  }
  if (linhas.length - 1 > LIMITE_LINHAS_IMPORTACAO) {
    throw new ErroHttp(422, 'planilha_grande', `A planilha tem mais de ${LIMITE_LINHAS_IMPORTACAO} contatos. Divida em arquivos menores.`);
  }
  const iNome = col('nome'), iEmail = col('email'), iObs = col('observacoes');
  const campo = (l: string[], i: number) => (i === -1 ? null : (l[i] ?? '').trim().replace(/^'/, '') || null);
  const res: ResultadoImportacao = { criados: 0, jaExistiam: 0, invalidos: [], totalInvalidos: 0 };
  const invalido = (linha: number, motivo: string) => {
    res.totalInvalidos++;
    if (res.invalidos.length < 50) res.invalidos.push({ linha, motivo });
  };
  const vistos = new Set<string>();
  for (let n = 1; n < linhas.length; n++) {
    const l = linhas[n]!;
    const linha = n + 1; // como a pessoa vê no Excel (a linha 1 é o cabeçalho)
    const bruto = campo(l, iTel);
    const tel = bruto ? normalizarTelefoneDigitado(bruto).e164 : null;
    if (!tel) { invalido(linha, bruto ? `telefone inválido (${bruto.slice(0, 30)})` : 'sem telefone'); continue; }
    if (vistos.has(tel)) { res.jaExistiam++; continue; }
    vistos.add(tel);
    const email = campo(l, iEmail);
    const r = await c.query(
      `INSERT INTO contato (empresa_id, nome, telefone_e164, email, observacoes, origem)
       VALUES (tenant_atual(), $1, $2, $3, $4, 'importacao')
       ON CONFLICT (empresa_id, telefone_e164) DO NOTHING RETURNING id`,
      [campo(l, iNome)?.slice(0, 200) ?? null, tel, email && email.includes('@') ? email.slice(0, 200) : null, campo(l, iObs)?.slice(0, 5000) ?? null],
    );
    if (r.rows[0]) res.criados++; else res.jaExistiam++;
  }
  return res;
}
