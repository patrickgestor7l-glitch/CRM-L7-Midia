import type { Cliente } from '../db/conexao.ts';
import type { KanbanDTO, OportunidadeDetalheDTO, OportunidadeDTO, StatusComercial } from '../compartilhado/tipos.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import { etapaAtiva, obterFunil, pipelinePadrao } from './funil.ts';
import { historicoOportunidade } from './historico.ts';
import { paraOportunidade, SELECT_OPORTUNIDADE } from './mapeadores.ts';

export async function obterOportunidadeSimples(c: Cliente, id: string): Promise<OportunidadeDTO> {
  const r = await c.query(`${SELECT_OPORTUNIDADE} WHERE o.id = $1`, [id]);
  if (!r.rows[0]) throw naoEncontrado('Oportunidade não encontrada.');
  return paraOportunidade(r.rows[0]);
}

export async function obterOportunidade(c: Cliente, id: string): Promise<OportunidadeDetalheDTO> {
  const op = await obterOportunidadeSimples(c, id);
  return { ...op, historico: await historicoOportunidade(c, id) };
}

export interface NovaOportunidade {
  contatoId: string;
  titulo: string;
  etapaId?: string | null;
  responsavelId?: string | null;
  valorEstimadoCents?: number | null;
  conversaId?: string | null;
}

export async function criarOportunidade(c: Cliente, d: NovaOportunidade): Promise<OportunidadeDTO> {
  // Com etapa escolhida, a oportunidade nasce no funil dessa etapa; sem, na 1ª etapa do funil principal.
  let pipelineId: string;
  let etapaId: string;
  if (d.etapaId) {
    const e = await etapaAtiva(c, d.etapaId);
    pipelineId = e.pipeline_id;
    etapaId = e.id;
  } else {
    const pipeline = await pipelinePadrao(c);
    const primeira = pipeline.etapas[0]?.id;
    if (!primeira) throw new ErroHttp(409, 'funil_sem_etapas', 'O funil não tem etapas configuradas.');
    pipelineId = pipeline.id;
    etapaId = primeira;
  }

  const contato = await c.query('SELECT id FROM contato WHERE id = $1', [d.contatoId]);
  if (!contato.rows[0]) throw naoEncontrado('Contato não encontrado.');

  // Se não veio conversa, liga à conversa mais recente do contato, se houver.
  let conversaId = d.conversaId ?? null;
  if (!conversaId) {
    const cv = await c.query<{ id: string }>(
      'SELECT id FROM conversa WHERE contato_id = $1 ORDER BY ultima_mensagem_em DESC NULLS LAST LIMIT 1',
      [d.contatoId],
    );
    conversaId = cv.rows[0]?.id ?? null;
  }

  const r = await c.query<{ id: string }>(
    `INSERT INTO oportunidade (empresa_id, contato_id, conversa_id, pipeline_id, etapa_id, titulo,
                               responsavel_id, valor_estimado_cents, ultima_interacao_em)
     VALUES (tenant_atual(), $1, $2, $3, $4, $5, $6, $7, now()) RETURNING id`,
    [d.contatoId, conversaId, pipelineId, etapaId, d.titulo.trim(), d.responsavelId ?? null, d.valorEstimadoCents ?? null],
  );
  return obterOportunidadeSimples(c, r.rows[0]!.id);
}

export interface PatchOportunidade {
  titulo?: string;
  etapaId?: string;
  responsavelId?: string | null;
  statusComercial?: StatusComercial;
  motivoPerdaId?: string | null;
  valorEstimadoCents?: number | null;
  valorPropostaCents?: number | null;
  valorFechadoCents?: number | null;
  valorRecebidoCents?: number | null;
  dataPrevistaFechamento?: string | null;
  dataVenda?: string | null;
}

const COLUNAS: Record<keyof PatchOportunidade, string> = {
  titulo: 'titulo',
  etapaId: 'etapa_id',
  responsavelId: 'responsavel_id',
  statusComercial: 'status_comercial',
  motivoPerdaId: 'motivo_perda_id',
  valorEstimadoCents: 'valor_estimado_cents',
  valorPropostaCents: 'valor_proposta_cents',
  valorFechadoCents: 'valor_fechado_cents',
  valorRecebidoCents: 'valor_recebido_cents',
  dataPrevistaFechamento: 'data_prevista_fechamento',
  dataVenda: 'data_venda',
};

export async function atualizarOportunidade(c: Cliente, id: string, p: PatchOportunidade): Promise<OportunidadeDetalheDTO> {
  // Trava a linha: dois atendentes movendo o mesmo cartão não se atropelam.
  const atual = await c.query('SELECT * FROM oportunidade WHERE id = $1 FOR UPDATE', [id]);
  const linha = atual.rows[0];
  if (!linha) throw naoEncontrado('Oportunidade não encontrada.');

  const patch: PatchOportunidade = { ...p };
  let novoPipeline: string | null = null;
  // Etapa de outro funil: a oportunidade muda de funil junto.
  if (patch.etapaId !== undefined && patch.etapaId !== linha['etapa_id']) {
    const e = await etapaAtiva(c, patch.etapaId);
    if (e.pipeline_id !== linha['pipeline_id']) novoPipeline = e.pipeline_id;
  }
  // Reabrir uma oportunidade cuja etapa foi apagada: volta para a 1ª etapa do funil dela.
  if (patch.statusComercial === 'em_aberto' && patch.etapaId === undefined) {
    const viva = await c.query('SELECT 1 FROM etapa WHERE id = $1 AND excluida_em IS NULL', [linha['etapa_id']]);
    if (!viva.rows[0]) {
      const primeira = (await obterFunil(c, String(linha['pipeline_id']))).etapas[0];
      if (primeira) patch.etapaId = primeira.id;
    }
  }
  const statusFinal = patch.statusComercial ?? (linha['status_comercial'] as StatusComercial);

  // Regras de estado com mensagens claras. O banco tem as mesmas regras como
  // CHECK — aqui elas só ganham texto que o usuário entende.
  if (statusFinal === 'ganho') {
    const fechado = patch.valorFechadoCents !== undefined ? patch.valorFechadoCents : linha['valor_fechado_cents'];
    const data = patch.dataVenda !== undefined ? patch.dataVenda : linha['data_venda'];
    if (fechado == null || data == null) {
      throw new ErroHttp(422, 'ganho_incompleto', 'Para marcar como ganho, informe o valor fechado e a data da venda.');
    }
  }
  if (statusFinal === 'perdido') {
    const motivo = patch.motivoPerdaId !== undefined ? patch.motivoPerdaId : linha['motivo_perda_id'];
    if (!motivo) throw new ErroHttp(422, 'perda_sem_motivo', 'Para marcar como perdido, escolha o motivo da perda.');
  }
  // Reabrir limpa o motivo da perda: a perda deixou de ser verdade.
  if (patch.statusComercial === 'em_aberto') patch.motivoPerdaId = null;
  if (patch.statusComercial === 'ganho' && linha['status_comercial'] !== 'ganho') patch.motivoPerdaId = null;

  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [chave, coluna] of Object.entries(COLUNAS) as [keyof PatchOportunidade, string][]) {
    if (patch[chave] === undefined) continue;
    const v = chave === 'titulo' ? String(patch[chave]).trim() : patch[chave];
    params.push(v);
    sets.push(`${coluna} = $${params.length}`);
  }
  if (novoPipeline) {
    params.push(novoPipeline);
    sets.push(`pipeline_id = $${params.length}`);
  }
  if (sets.length > 0) {
    params.push(id);
    await c.query(`UPDATE oportunidade SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
  }
  return obterOportunidade(c, id);
}

export async function kanban(c: Cliente, funilId?: string | null, etiquetaId?: string | null): Promise<KanbanDTO> {
  const pipeline = funilId ? await obterFunil(c, funilId) : await pipelinePadrao(c);
  const abertas = await c.query(
    `${SELECT_OPORTUNIDADE}
      WHERE o.pipeline_id = $1 AND o.status_comercial = 'em_aberto'
        AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM contato_etiqueta ce WHERE ce.contato_id = o.contato_id AND ce.etiqueta_id = $2))
      ORDER BY o.ultima_interacao_em DESC NULLS LAST, o.criada_em DESC`,
    [pipeline.id, etiquetaId ?? null],
  );
  const ops = abertas.rows.map(paraOportunidade);
  const totais = await c.query<{ aberto: string | null; fechado: string | null; recebido: string | null; n_abertas: number; n_ganhas: number }>(
    `SELECT sum(valor_estimado_cents) FILTER (WHERE status_comercial = 'em_aberto') AS aberto,
            sum(valor_fechado_cents)  FILTER (WHERE status_comercial = 'ganho')     AS fechado,
            sum(valor_recebido_cents) FILTER (WHERE status_comercial = 'ganho')     AS recebido,
            count(*) FILTER (WHERE status_comercial = 'em_aberto')::int AS n_abertas,
            count(*) FILTER (WHERE status_comercial = 'ganho')::int     AS n_ganhas
       FROM oportunidade WHERE pipeline_id = $1`,
    [pipeline.id],
  );
  const t = totais.rows[0]!;
  return {
    pipeline,
    colunas: pipeline.etapas.map((etapa) => {
      const daEtapa = ops.filter((o) => o.etapaId === etapa.id);
      return {
        etapa,
        oportunidades: daEtapa,
        quantidade: daEtapa.length,
        somaEstimadaCents: daEtapa.reduce((s, o) => s + (o.valorEstimadoCents ?? 0), 0),
      };
    }),
    totais: {
      pipelineAbertoCents: Number(t.aberto ?? 0),
      vendasFechadasCents: Number(t.fechado ?? 0),
      recebidoCents: Number(t.recebido ?? 0),
      quantidadeAbertas: t.n_abertas,
      quantidadeGanhas: t.n_ganhas,
    },
  };
}
