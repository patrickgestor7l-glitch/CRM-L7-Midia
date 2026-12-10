/**
 * Linhas do banco → contratos da API.
 * Toda consulta daqui roda dentro de comTenant: o RLS já filtrou o tenant.
 */
import type { ContatoDTO, EtiquetaDTO, MensagemDTO, MidiaDTO, OportunidadeDTO, StatusComercial } from '../compartilhado/tipos.ts';

type Linha = Record<string, unknown>;

export const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
export const isoObrig = (v: unknown): string => iso(v) ?? '';
const num = (v: unknown): number | null => (v == null ? null : Number(v));
const txt = (v: unknown): string | null => (v == null ? null : String(v));

/** Etiquetas de um contato, como JSON (para subconsulta). `alias` é a tabela/alias do contato. */
export const ETIQUETAS_SQL = (alias: string) => `(SELECT coalesce(json_agg(json_build_object('id', e.id, 'nome', e.nome, 'cor', e.cor) ORDER BY lower(e.nome)), '[]'::json)
     FROM contato_etiqueta ce JOIN etiqueta e ON e.id = ce.etiqueta_id WHERE ce.contato_id = ${alias}.id)`;
/** Valores dos campos personalizados de um contato, como objeto JSON. */
export const CAMPOS_SQL = (alias: string) => `(SELECT coalesce(json_object_agg(v.campo_id, v.valor), '{}'::json)
     FROM contato_campo_valor v WHERE v.contato_id = ${alias}.id)`;
/** SELECT de contato com etiquetas e campos. Use com `WHERE ct.id = ...`. */
export const SELECT_CONTATO = `SELECT ct.*, origem_do_lead(ct.id) AS origem_lead, ${ETIQUETAS_SQL('ct')} AS etiquetas, ${CAMPOS_SQL('ct')} AS campos FROM contato ct`;

export const SELECT_OPORTUNIDADE = `
  SELECT o.*, c.nome AS contato_nome, c.telefone_e164 AS contato_telefone, ${ETIQUETAS_SQL('c')} AS contato_etiquetas,
         e.nome AS etapa_nome, p.nome AS pipeline_nome, pa.proxima AS proxima_atividade, coalesce(pa.atrasada, false) AS atividade_atrasada, u.nome AS responsavel_nome, mp.nome AS motivo_nome
    FROM oportunidade o
    JOIN contato c ON c.id = o.contato_id
    JOIN etapa   e ON e.id = o.etapa_id
    JOIN pipeline p ON p.id = o.pipeline_id
    LEFT JOIN LATERAL (
      SELECT min(a.vence_em) AS proxima, bool_or(a.vence_em < now()) AS atrasada
        FROM atividade a
       WHERE a.estado = 'pendente'
         AND (a.oportunidade_id = o.id OR (a.oportunidade_id IS NULL AND a.contato_id = o.contato_id))
    ) pa ON true
    LEFT JOIN usuario      u  ON u.id  = o.responsavel_id
    LEFT JOIN motivo_perda mp ON mp.id = o.motivo_perda_id`;

export function paraOportunidade(r: Linha): OportunidadeDTO {
  const fechado = num(r['valor_fechado_cents']);
  const recebido = num(r['valor_recebido_cents']);
  const status = r['status_comercial'] as StatusComercial;
  return {
    id: String(r['id']),
    titulo: String(r['titulo']),
    contatoId: String(r['contato_id']),
    contatoNome: txt(r['contato_nome']),
    contatoEtiquetas: (r['contato_etiquetas'] as EtiquetaDTO[] | undefined) ?? [],
    contatoTelefone: String(r['contato_telefone']),
    conversaId: txt(r['conversa_id']),
    anteriorId: txt(r['anterior_id']),
    pipelineId: String(r['pipeline_id']),
    pipelineNome: String(r['pipeline_nome']),
    etapaId: String(r['etapa_id']),
    etapaNome: String(r['etapa_nome']),
    responsavelId: txt(r['responsavel_id']),
    responsavelNome: txt(r['responsavel_nome']),
    statusComercial: status,
    motivoPerdaId: txt(r['motivo_perda_id']),
    motivoPerdaNome: txt(r['motivo_nome']),
    moeda: String(r['moeda']),
    valorEstimadoCents: num(r['valor_estimado_cents']),
    valorPropostaCents: num(r['valor_proposta_cents']),
    valorFechadoCents: fechado,
    valorRecebidoCents: recebido,
    saldoEmAbertoCents: status === 'ganho' && fechado != null ? Math.max(fechado - (recebido ?? 0), 0) : null,
    proximaAtividadeEm: iso(r['proxima_atividade']),
    atividadeAtrasada: r['atividade_atrasada'] === true,
    dataPrevistaFechamento: txt(r['data_prevista_fechamento']),
    dataVenda: txt(r['data_venda']),
    ultimaInteracaoEm: iso(r['ultima_interacao_em']),
    criadaEm: isoObrig(r['criada_em']),
    atualizadoEm: isoObrig(r['atualizado_em']),
  };
}

export function paraContato(r: Linha): ContatoDTO {
  return {
    id: String(r['id']),
    nome: txt(r['nome']),
    telefone: String(r['telefone_e164']),
    email: txt(r['email']),
    observacoes: txt(r['observacoes']),
    origem: txt(r['origem']),
    fonte: txt(r['fonte']),
    origemLead: txt(r['origem_lead']) ?? 'Não informada',
    criadoEm: isoObrig(r['criado_em']),
    atualizadoEm: isoObrig(r['atualizado_em']),
    etiquetas: (r['etiquetas'] as EtiquetaDTO[] | undefined) ?? [],
    campos: (r['campos'] as Record<string, string> | undefined) ?? {},
  };
}

export function paraMensagem(r: Linha): MensagemDTO {
  return {
    id: String(r['id']),
    direcao: r['direcao'] as 'entrada' | 'saida',
    texto: txt(r['texto']),
    origem: r['origem'] as MensagemDTO['origem'],
    simulada: r['simulada'] === true,
    notaInterna: r['nota_interna'] === true,
    status: txt(r['status']),
    autorNome: txt(r['autor_nome']),
    criadoEm: isoObrig(r['criado_em']),
    midia: r['midia_tipo'] ? {
      tipo: r['midia_tipo'] as MidiaDTO['tipo'],
      mime: txt(r['midia_mime']),
      nome: txt(r['midia_nome']),
      bytes: num(r['midia_bytes']),
      duracaoS: num(r['midia_duracao_s']),
      temMiniatura: r['tem_miniatura'] === true || r['midia_miniatura'] != null,
      // Disponível se o provedor deu a referência, ou se ainda está na fila de envio.
      disponivel: r['midia_ref'] != null || r['envio_estado'] === 'pendente' || r['envio_estado'] === 'enviando',
    } : null,
  };
}

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const formatarCentavos = (v: unknown): string => (v == null ? '—' : BRL.format(Number(v) / 100));
