import type { Cliente } from '../db/conexao.ts';
import type { EtapaDTO, PipelineDTO, UsuarioDTO } from '../compartilhado/tipos.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';

/**
 * Funis (pipelines) e etapas. Uma empresa pode ter vários funis; o "principal"
 * é onde entra o lead novo que chega pelo WhatsApp. Funil e etapa apagados
 * ficam no banco com a data da exclusão (ver migração 0007) e somem das telas.
 */

const ETAPAS_INICIAIS = ['Novo lead', 'Em atendimento', 'Proposta', 'Fechamento'];
const CORES = ['#2563eb', '#0e9384', '#7a5af8', '#dc6803', '#c11574', '#0e4f52', '#4e5ba6', '#b42318'];

async function montar(c: Cliente, linhas: { id: string; nome: string; padrao: boolean }[], contagens: boolean): Promise<PipelineDTO[]> {
  if (linhas.length === 0) return [];
  const ids = linhas.map((l) => l.id);
  const etapas = await c.query<EtapaDTO & { pipeline_id: string; abertas: number }>(
    `SELECT e.id, e.nome, e.ordem, e.cor, e.pipeline_id,
            ${contagens ? `(SELECT count(*)::int FROM oportunidade o WHERE o.etapa_id = e.id AND o.status_comercial = 'em_aberto')` : '0'} AS abertas
       FROM etapa e
      WHERE e.pipeline_id = ANY($1::uuid[]) AND e.excluida_em IS NULL
      ORDER BY e.ordem`,
    [ids],
  );
  const totais = contagens
    ? await c.query<{ pipeline_id: string; n: number }>(
      `SELECT pipeline_id, count(*)::int AS n FROM oportunidade WHERE pipeline_id = ANY($1::uuid[]) GROUP BY pipeline_id`, [ids])
    : { rows: [] as { pipeline_id: string; n: number }[] };
  const motivos = await c.query<{ id: string; nome: string }>(
    'SELECT id, nome FROM motivo_perda WHERE ativo ORDER BY ordem, nome',
  );
  return linhas.map((p) => ({
    id: p.id,
    nome: p.nome,
    principal: p.padrao,
    etapas: etapas.rows.filter((e) => e.pipeline_id === p.id).map((e) => ({
      id: e.id, nome: e.nome, ordem: e.ordem, cor: e.cor, ...(contagens ? { abertas: e.abertas } : {}),
    })),
    motivosPerda: motivos.rows,
    ...(contagens ? { totalOportunidades: totais.rows.find((t) => t.pipeline_id === p.id)?.n ?? 0 } : {}),
  }));
}

/** O funil principal: onde entra o lead novo do WhatsApp e o lead criado sem funil escolhido. */
export async function pipelinePadrao(c: Cliente): Promise<PipelineDTO> {
  const p = await c.query<{ id: string; nome: string; padrao: boolean }>(
    'SELECT id, nome, padrao FROM pipeline WHERE padrao AND excluido_em IS NULL ORDER BY criado_em LIMIT 1',
  );
  if (!p.rows[0]) throw new ErroHttp(409, 'sem_pipeline', 'Esta empresa ainda não tem um funil configurado.');
  return (await montar(c, p.rows, false))[0]!;
}

/** Um funil que existe (não excluído). */
export async function obterFunil(c: Cliente, id: string): Promise<PipelineDTO> {
  const p = await c.query<{ id: string; nome: string; padrao: boolean }>(
    'SELECT id, nome, padrao FROM pipeline WHERE id = $1 AND excluido_em IS NULL', [id]);
  if (!p.rows[0]) throw naoEncontrado('Funil não encontrado.');
  return (await montar(c, p.rows, false))[0]!;
}

/** Todos os funis da empresa, o principal primeiro, com a contagem de oportunidades por etapa. */
export async function listarFunis(c: Cliente): Promise<PipelineDTO[]> {
  const p = await c.query<{ id: string; nome: string; padrao: boolean }>(
    'SELECT id, nome, padrao FROM pipeline WHERE excluido_em IS NULL ORDER BY padrao DESC, ordem, criado_em',
  );
  return montar(c, p.rows, true);
}

function nomeValido(nome: string, oque: string): string {
  const n = nome.trim();
  if (!n) throw new ErroHttp(422, 'nome_vazio', `Dê um nome ${oque}.`);
  return n.slice(0, 80);
}

async function exigirNomeLivre(c: Cliente, nome: string, excetoId: string | null): Promise<void> {
  const r = await c.query('SELECT 1 FROM pipeline WHERE lower(nome) = lower($1) AND excluido_em IS NULL AND id IS DISTINCT FROM $2',
    [nome, excetoId]);
  if (r.rows[0]) throw new ErroHttp(409, 'funil_existente', `Já existe um funil chamado “${nome}”.`);
}

export async function criarFunil(c: Cliente, d: { nome: string; etapas?: string[] }): Promise<PipelineDTO> {
  const nome = nomeValido(d.nome, 'ao funil');
  await exigirNomeLivre(c, nome, null);
  const etapas = (d.etapas ?? ETAPAS_INICIAIS).map((e) => e.trim()).filter(Boolean).map((e) => e.slice(0, 60));
  if (etapas.length === 0) throw new ErroHttp(422, 'funil_sem_etapas', 'O funil precisa de pelo menos uma etapa.');
  if (etapas.length > 30) throw new ErroHttp(422, 'etapas_demais', 'Use no máximo 30 etapas por funil.');
  const r = await c.query<{ id: string }>(
    `INSERT INTO pipeline (empresa_id, nome, padrao, ordem)
     VALUES (tenant_atual(), $1, false, (SELECT coalesce(max(ordem), 0) + 1 FROM pipeline)) RETURNING id`,
    [nome],
  );
  const id = r.rows[0]!.id;
  for (const [i, e] of etapas.entries()) {
    await c.query(
      `INSERT INTO etapa (empresa_id, pipeline_id, nome, ordem, cor) VALUES (tenant_atual(), $1, $2, $3, $4)`,
      [id, e, i + 1, CORES[i % CORES.length]],
    );
  }
  return obterFunil(c, id);
}

export async function atualizarFunil(c: Cliente, id: string, d: { nome?: string; principal?: boolean }): Promise<PipelineDTO> {
  await obterFunil(c, id);
  if (d.nome !== undefined) {
    const nome = nomeValido(d.nome, 'ao funil');
    await exigirNomeLivre(c, nome, id);
    await c.query('UPDATE pipeline SET nome = $1 WHERE id = $2', [nome, id]);
  }
  if (d.principal === true) {
    // Dois passos: o índice de "um principal por empresa" é checado linha a linha.
    await c.query('UPDATE pipeline SET padrao = false WHERE padrao AND id <> $1', [id]);
    await c.query('UPDATE pipeline SET padrao = true WHERE id = $1', [id]);
  } else if (d.principal === false) {
    throw new ErroHttp(422, 'principal_obrigatorio', 'Sempre há um funil principal. Para trocar, marque outro funil como principal.');
  }
  return obterFunil(c, id);
}

/** Etapa que existe, com o funil dela. */
async function etapaAtiva(c: Cliente, id: string): Promise<{ id: string; pipeline_id: string }> {
  const r = await c.query<{ id: string; pipeline_id: string }>(
    `SELECT e.id, e.pipeline_id FROM etapa e JOIN pipeline p ON p.id = e.pipeline_id
      WHERE e.id = $1 AND e.excluida_em IS NULL AND p.excluido_em IS NULL`, [id]);
  if (!r.rows[0]) throw new ErroHttp(422, 'etapa_invalida', 'Etapa não encontrada.');
  return r.rows[0];
}
export { etapaAtiva };

/**
 * Apaga um funil. Se ele tem oportunidades (abertas ou já fechadas), todas vão
 * para a etapa de destino escolhida — o histórico de etapa registra a mudança
 * e os números de vendas continuam contando no funil de destino.
 */
export async function excluirFunil(c: Cliente, id: string, destinoEtapaId: string | null): Promise<{ movidas: number }> {
  const f = await obterFunil(c, id);
  if (f.principal) {
    throw new ErroHttp(409, 'funil_principal', 'Este é o funil principal. Marque outro funil como principal antes de apagar este.');
  }
  const qtd = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM oportunidade WHERE pipeline_id = $1', [id]);
  let movidas = 0;
  if (qtd.rows[0]!.n > 0) {
    if (!destinoEtapaId) {
      throw new ErroHttp(422, 'destino_obrigatorio', 'Este funil tem oportunidades. Escolha para qual etapa elas vão.', { quantidade: qtd.rows[0]!.n });
    }
    const destino = await etapaAtiva(c, destinoEtapaId);
    if (destino.pipeline_id === id) throw new ErroHttp(422, 'destino_invalido', 'Escolha uma etapa de outro funil.');
    const r = await c.query('UPDATE oportunidade SET pipeline_id = $1, etapa_id = $2 WHERE pipeline_id = $3',
      [destino.pipeline_id, destino.id, id]);
    movidas = r.rowCount ?? 0;
  }
  await c.query('UPDATE etapa SET excluida_em = now() WHERE pipeline_id = $1 AND excluida_em IS NULL', [id]);
  await c.query('UPDATE pipeline SET excluido_em = now() WHERE id = $1', [id]);
  return { movidas };
}

export async function criarEtapa(c: Cliente, funilId: string, nome: string): Promise<PipelineDTO> {
  const f = await obterFunil(c, funilId);
  if (f.etapas.length >= 30) throw new ErroHttp(422, 'etapas_demais', 'Use no máximo 30 etapas por funil.');
  const n = nomeValido(nome, 'à etapa').slice(0, 60);
  await c.query(
    `INSERT INTO etapa (empresa_id, pipeline_id, nome, ordem, cor)
     VALUES (tenant_atual(), $1, $2, (SELECT coalesce(max(ordem), 0) + 1 FROM etapa WHERE pipeline_id = $1 AND excluida_em IS NULL), $3)`,
    [funilId, n, CORES[f.etapas.length % CORES.length]],
  );
  return obterFunil(c, funilId);
}

export async function atualizarEtapa(c: Cliente, id: string, d: { nome?: string; cor?: string }): Promise<PipelineDTO> {
  const e = await etapaAtiva(c, id);
  if (d.nome !== undefined) await c.query('UPDATE etapa SET nome = $1 WHERE id = $2', [nomeValido(d.nome, 'à etapa').slice(0, 60), id]);
  if (d.cor !== undefined) await c.query('UPDATE etapa SET cor = $1 WHERE id = $2', [d.cor, id]);
  return obterFunil(c, e.pipeline_id);
}

/** Recebe todas as etapas do funil na nova ordem. */
export async function reordenarEtapas(c: Cliente, funilId: string, ids: string[]): Promise<PipelineDTO> {
  const f = await obterFunil(c, funilId);
  const atuais = new Set(f.etapas.map((e) => e.id));
  if (ids.length !== atuais.size || new Set(ids).size !== ids.length || ids.some((x) => !atuais.has(x))) {
    throw new ErroHttp(422, 'ordem_invalida', 'A lista de etapas mudou. Recarregue a página e tente de novo.');
  }
  // Dois passos: o índice de ordem única é checado linha a linha.
  await c.query('UPDATE etapa SET ordem = ordem + 100000 WHERE pipeline_id = $1 AND excluida_em IS NULL', [funilId]);
  await c.query(
    `UPDATE etapa SET ordem = x.pos FROM unnest($1::uuid[]) WITH ORDINALITY AS x(id, pos) WHERE etapa.id = x.id`,
    [ids],
  );
  return obterFunil(c, funilId);
}

/**
 * Apaga uma etapa. As oportunidades EM ABERTO nela vão para a etapa de destino;
 * as já ganhas ou perdidas continuam registradas na etapa em que fecharam.
 */
export async function excluirEtapa(c: Cliente, id: string, destinoEtapaId: string | null): Promise<{ movidas: number }> {
  const e = await etapaAtiva(c, id);
  const f = await obterFunil(c, e.pipeline_id);
  if (f.etapas.length <= 1) throw new ErroHttp(409, 'ultima_etapa', 'O funil precisa de pelo menos uma etapa. Para tirar tudo, apague o funil.');
  const abertas = await c.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM oportunidade WHERE etapa_id = $1 AND status_comercial = 'em_aberto'`, [id]);
  let movidas = 0;
  if (abertas.rows[0]!.n > 0) {
    if (!destinoEtapaId) {
      throw new ErroHttp(422, 'destino_obrigatorio', 'Esta etapa tem oportunidades em aberto. Escolha para qual etapa elas vão.', { quantidade: abertas.rows[0]!.n });
    }
    if (destinoEtapaId === id) throw new ErroHttp(422, 'destino_invalido', 'Escolha outra etapa.');
    const destino = await etapaAtiva(c, destinoEtapaId);
    const r = await c.query(
      `UPDATE oportunidade SET pipeline_id = $1, etapa_id = $2 WHERE etapa_id = $3 AND status_comercial = 'em_aberto'`,
      [destino.pipeline_id, destino.id, id]);
    movidas = r.rowCount ?? 0;
  }
  await c.query('UPDATE etapa SET excluida_em = now() WHERE id = $1', [id]);
  return { movidas };
}

export async function listarUsuarios(c: Cliente): Promise<UsuarioDTO[]> {
  const r = await c.query<UsuarioDTO>(
    'SELECT id, nome, email, papel FROM usuario WHERE ativo AND NOT suporte ORDER BY nome',
  );
  return r.rows;
}
