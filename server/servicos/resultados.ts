/**
 * Painel de resultados: o que entrou, o que fechou, de onde veio e quem atendeu.
 *
 * Definições (mostradas também na tela, para ninguém ler o número errado):
 * - Lead novo: oportunidade criada no período.
 * - Venda: oportunidade ganha com data da venda no período.
 * - Perda: oportunidade marcada como perdida no período (encerrada_em).
 * - Conversão: dos leads novos do período, quantos já viraram venda.
 * - Primeira resposta: tempo corrido entre a primeira mensagem do lead e a
 *   primeira resposta da equipe (nota interna não conta), em conversas cuja
 *   primeira mensagem chegou no período. Mediana, para um caso esquecido não
 *   distorcer a média.
 * Datas no fuso de Brasília.
 */
import type { Cliente } from '../db/conexao.ts';
import type { ResultadosDTO } from '../compartilhado/tipos.ts';
import { ErroHttp } from '../http/roteador.ts';

const FUSO = 'America/Sao_Paulo';
const n = (v: unknown) => Number(v ?? 0);
const minutos = (seg: unknown) => (seg == null ? null : Math.round(Number(seg) / 60));

export async function resultados(c: Cliente, de: string, ate: string, funilId: string | null): Promise<ResultadosDTO> {
  if (ate < de) throw new ErroHttp(422, 'periodo_invalido', 'A data final vem antes da inicial.');
  const dias = (Date.parse(ate) - Date.parse(de)) / 86400000 + 1;
  if (dias > 366) throw new ErroHttp(422, 'periodo_longo', 'Escolha um período de até 1 ano.');

  // $1 de, $2 ate, $3 funil (ou null = todos)
  const params = [de, ate, funilId];
  const INI = `(($1::date)::timestamp AT TIME ZONE '${FUSO}')`;
  const FIM = `((($2::date) + 1)::timestamp AT TIME ZONE '${FUSO}')`;
  const OPS = `SELECT o.* FROM oportunidade o WHERE ($3::uuid IS NULL OR o.pipeline_id = $3)`;
  const CRIADA = `o.criada_em >= ${INI} AND o.criada_em < ${FIM}`;
  const VENDIDA = `o.status_comercial = 'ganho' AND o.data_venda BETWEEN $1::date AND $2::date`;
  const PERDIDA = `o.status_comercial = 'perdido' AND o.encerrada_em >= ${INI} AND o.encerrada_em < ${FIM}`;

  const tot = (await c.query(
    `SELECT count(*) FILTER (WHERE ${CRIADA}) AS leads,
            count(*) FILTER (WHERE ${CRIADA} AND o.status_comercial = 'ganho') AS convertidos,
            count(*) FILTER (WHERE ${VENDIDA}) AS vendas,
            sum(o.valor_fechado_cents) FILTER (WHERE ${VENDIDA}) AS fechado,
            sum(o.valor_recebido_cents) FILTER (WHERE ${VENDIDA}) AS recebido,
            count(*) FILTER (WHERE ${PERDIDA}) AS perdas,
            count(*) FILTER (WHERE o.status_comercial = 'em_aberto') AS abertas,
            sum(o.valor_estimado_cents) FILTER (WHERE o.status_comercial = 'em_aberto') AS pipeline
       FROM (${OPS}) o`, params)).rows[0]!;

  const origens = await c.query(
    `SELECT origem_do_lead(o.contato_id) AS origem,
            count(*) FILTER (WHERE ${CRIADA}) AS leads,
            count(*) FILTER (WHERE ${VENDIDA}) AS vendas,
            sum(o.valor_fechado_cents) FILTER (WHERE ${VENDIDA}) AS fechado
       FROM (${OPS}) o
      WHERE (${CRIADA}) OR (${VENDIDA})
      GROUP BY 1
      ORDER BY 2 DESC, 4 DESC NULLS LAST, 1`, params);

  const atendentes = await c.query(
    `SELECT o.responsavel_id AS id, u.nome,
            count(*) FILTER (WHERE ${CRIADA}) AS leads,
            count(*) FILTER (WHERE ${VENDIDA}) AS vendas,
            count(*) FILTER (WHERE ${PERDIDA}) AS perdas,
            sum(o.valor_fechado_cents) FILTER (WHERE ${VENDIDA}) AS fechado
       FROM (${OPS}) o
       LEFT JOIN usuario u ON u.id = o.responsavel_id
      WHERE (${CRIADA}) OR (${VENDIDA}) OR (${PERDIDA})
      GROUP BY 1, 2
      ORDER BY 4 DESC, 3 DESC, 2 NULLS LAST`, params);

  // Primeira resposta: por conversa (independe do funil).
  const resposta = await c.query(
    `WITH chegada AS (
       SELECT cv.id, (SELECT min(coalesce(m.timestamp_provedor, m.criado_em)) FROM mensagem m
                       WHERE m.conversa_id = cv.id AND m.direcao = 'entrada') AS chegou
         FROM conversa cv
     ), par AS (
       SELECT ch.chegou, r.em, r.autor_id
         FROM chegada ch
         LEFT JOIN LATERAL (
           SELECT coalesce(m.timestamp_provedor, m.criado_em) AS em, m.autor_id
             FROM mensagem m
            WHERE m.conversa_id = ch.id AND m.direcao = 'saida' AND NOT m.nota_interna
              AND coalesce(m.timestamp_provedor, m.criado_em) >= ch.chegou
            ORDER BY 1 LIMIT 1) r ON true
        WHERE ch.chegou >= ${INI} AND ch.chegou < ${FIM}
     )
     SELECT GROUPING(autor_id) AS total, autor_id, count(*) AS conversas, count(em) AS respondidas,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM em - chegou)) AS mediana
       FROM par
      GROUP BY ROLLUP (autor_id)`, [de, ate]);
  const respGeral = resposta.rows.find((r) => n(r['total']) === 1);
  const respPorAutor = new Map(resposta.rows.filter((r) => n(r['total']) === 0 && r['autor_id'])
    .map((r) => [String(r['autor_id']), { respondidas: n(r['respondidas']), mediana: minutos(r['mediana']) }]));

  const motivos = await c.query(
    `SELECT coalesce(mp.nome, 'Sem motivo') AS motivo, count(*) AS quantidade
       FROM (${OPS}) o LEFT JOIN motivo_perda mp ON mp.id = o.motivo_perda_id
      WHERE ${PERDIDA}
      GROUP BY 1 ORDER BY 2 DESC, 1`, params);

  // Funil agora (não depende do período). Sem funil escolhido: o principal.
  const funil = (await c.query<{ id: string; nome: string }>(
    `SELECT id, nome FROM pipeline WHERE excluido_em IS NULL AND (id = $1::uuid OR ($1::uuid IS NULL AND padrao)) LIMIT 1`,
    [funilId])).rows[0];
  const etapas = funil ? (await c.query(
    `SELECT e.nome, count(o.id) AS quantidade, sum(o.valor_estimado_cents) AS valor
       FROM etapa e
       LEFT JOIN oportunidade o ON o.etapa_id = e.id AND o.status_comercial = 'em_aberto'
      WHERE e.pipeline_id = $1 AND e.excluida_em IS NULL
      GROUP BY e.id, e.nome, e.ordem ORDER BY e.ordem`, [funil.id])).rows : [];

  const serie = await c.query(
    `WITH l AS (SELECT (o.criada_em AT TIME ZONE '${FUSO}')::date AS d, count(*) AS n FROM (${OPS}) o WHERE ${CRIADA} GROUP BY 1),
          v AS (SELECT o.data_venda AS d, count(*) AS n FROM (${OPS}) o WHERE ${VENDIDA} GROUP BY 1)
     SELECT g::date AS dia, coalesce(l.n, 0) AS leads, coalesce(v.n, 0) AS vendas
       FROM generate_series($1::date, $2::date, interval '1 day') g
       LEFT JOIN l ON l.d = g::date
       LEFT JOIN v ON v.d = g::date
      ORDER BY 1`, params);

  const leads = n(tot['leads']);
  const vendas = n(tot['vendas']);
  const fechado = n(tot['fechado']);
  return {
    de, ate, funilNome: funilId ? funil?.nome ?? null : null,
    totais: {
      leadsNovos: leads,
      vendas,
      perdas: n(tot['perdas']),
      valorFechadoCents: fechado,
      valorRecebidoCents: n(tot['recebido']),
      ticketMedioCents: vendas ? Math.round(fechado / vendas) : null,
      conversaoPct: leads ? Math.round((n(tot['convertidos']) / leads) * 1000) / 10 : null,
      emAberto: n(tot['abertas']),
      valorEmAbertoCents: n(tot['pipeline']),
      conversasNovas: n(respGeral?.['conversas']),
      semResposta: n(respGeral?.['conversas']) - n(respGeral?.['respondidas']),
      primeiraRespostaMin: minutos(respGeral?.['mediana']),
    },
    porOrigem: origens.rows.map((r) => ({
      origem: String(r['origem']), leads: n(r['leads']), vendas: n(r['vendas']), valorFechadoCents: n(r['fechado']),
    })),
    porAtendente: atendentes.rows.map((r) => {
      const id = (r['id'] as string | null) ?? null;
      const resp = id ? respPorAutor.get(id) : undefined;
      return {
        usuarioId: id, nome: (r['nome'] as string | null) ?? 'Sem responsável',
        leads: n(r['leads']), vendas: n(r['vendas']), perdas: n(r['perdas']), valorFechadoCents: n(r['fechado']),
        respostas: resp?.respondidas ?? 0, primeiraRespostaMin: resp?.mediana ?? null,
      };
    }),
    motivosPerda: motivos.rows.map((r) => ({ motivo: String(r['motivo']), quantidade: n(r['quantidade']) })),
    funilAtual: { nome: funil?.nome ?? null, etapas: etapas.map((r) => ({ etapa: String(r['nome']), quantidade: n(r['quantidade']), valorCents: n(r['valor']) })) },
    porDia: serie.rows.map((r) => ({
      dia: String(r['dia']), leads: n(r['leads']), vendas: n(r['vendas']),
    })),
  };
}
