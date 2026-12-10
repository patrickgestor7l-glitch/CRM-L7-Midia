/**
 * Extração de identificadores de atribuição.
 *
 * ⚠️ FATO, não suposição: a documentação da Uazapi v2.6.0 (/webhook/messages,
 * consultada em 08/10/2026) NÃO documenta nenhum campo de referral, ctwa_clid,
 * source_id, source_type ou source_url. Os campos documentados do objeto
 * `message` são: id, messageid, chatid, sender, senderName, fromMe,
 * wasSentByApi, isGroup, messageType, text, messageTimestamp, content, status,
 * ai_metadata.
 *
 * O campo `content` é descrito como "conteúdo específico do tipo de mensagem;
 * não possui um formato único" — é o único lugar onde o contextInfo bruto do
 * WhatsApp poderia trafegar.
 *
 * Por isso este módulo NÃO assume caminho. Ele faz uma varredura defensiva por
 * nomes de chave conhecidos do ecossistema (os nomes oficiais da Meta e as
 * grafias usadas por bibliotecas multi-device) e **registra onde encontrou**.
 *
 * O caminho descoberto aqui é EVIDÊNCIA PARA O SPIKE S-01, não um contrato.
 * Enquanto S-01 não rodar contra um anúncio real, a cobertura esperada é
 * desconhecida e o produto não promete CTWA (DEC-12, camadas 1 e 3).
 *
 * RN-TRACK-02: nenhum identificador é fabricado, inferido ou preenchido por
 * aproximação. Ausente é ausente, e a ausência é registrada.
 */

export const CHAVES_CTWA = [
  'ctwa_clid',
  'ctwaClid',
  'ctwa',
] as const;

export const CHAVES_CONTEXTO_ANUNCIO = [
  'source_id',
  'sourceId',
  'source_type',
  'sourceType',
  'source_url',
  'sourceUrl',
  'headline',
  'conversionSource',
  'conversionData',
  'externalAdReply',
] as const;

export interface AchadoAtribuicao {
  chave: string;
  /** Caminho em notação de ponto, ex.: `message.content.contextInfo.externalAdReply.ctwa_clid` */
  caminho: string;
  valor: string;
}

export interface ResultadoAtribuicao {
  ctwaClid: string | null;
  sourceId: string | null;
  sourceType: string | null;
  sourceUrl: string | null;
  headline: string | null;
  /** Todos os achados, com caminho. Alimenta o relatório do spike S-01. */
  achados: AchadoAtribuicao[];
  /** O que foi procurado e não encontrado (RN-ARQ-03). */
  identificadoresAusentes: string[];
}

const PROFUNDIDADE_MAX = 12;

/**
 * Varredura em profundidade por chaves de interesse.
 * Limitada em profundidade e em nós visitados: um payload hostil ou
 * inesperadamente grande não pode virar consumo ilimitado de CPU.
 */
function varrer(
  raiz: unknown,
  chavesDeInteresse: Set<string>,
  prefixo: string,
): AchadoAtribuicao[] {
  const achados: AchadoAtribuicao[] = [];
  const vistos = new WeakSet<object>();
  let nosVisitados = 0;
  const LIMITE_NOS = 5000;

  function andar(no: unknown, caminho: string, profundidade: number): void {
    if (profundidade > PROFUNDIDADE_MAX) return;
    if (nosVisitados++ > LIMITE_NOS) return;
    if (no === null || typeof no !== 'object') return;
    if (vistos.has(no as object)) return;
    vistos.add(no as object);

    if (Array.isArray(no)) {
      for (let i = 0; i < Math.min(no.length, 50); i++) {
        andar(no[i], `${caminho}[${i}]`, profundidade + 1);
      }
      return;
    }

    for (const [k, v] of Object.entries(no as Record<string, unknown>)) {
      const caminhoFilho = caminho ? `${caminho}.${k}` : k;
      if (chavesDeInteresse.has(k) && typeof v === 'string' && v.length > 0) {
        achados.push({ chave: k, caminho: caminhoFilho, valor: v });
      }
      andar(v, caminhoFilho, profundidade + 1);
    }
  }

  andar(raiz, prefixo, 0);
  return achados;
}

function primeiroValor(achados: AchadoAtribuicao[], nomes: readonly string[]): string | null {
  const set = new Set<string>(nomes);
  for (const a of achados) {
    if (set.has(a.chave)) return a.valor;
  }
  return null;
}

export function extrairAtribuicao(payload: unknown): ResultadoAtribuicao {
  const chaves = new Set<string>([...CHAVES_CTWA, ...CHAVES_CONTEXTO_ANUNCIO, 'title']);
  // `title` é genérico demais: só conta dentro do cartão do anúncio
  // (contextInfo.externalAdReply), onde o WhatsApp põe o título do anúncio.
  const achados = varrer(payload, chaves, '')
    .filter((a) => a.chave !== 'title' || /(^|\.)externalAdReply\.title$/.test(a.caminho));

  const ctwaClid = primeiroValor(achados, CHAVES_CTWA);
  const sourceId = primeiroValor(achados, ['source_id', 'sourceId']);
  const sourceType = primeiroValor(achados, ['source_type', 'sourceType']);
  const sourceUrl = primeiroValor(achados, ['source_url', 'sourceUrl']);
  const headline = primeiroValor(achados, ['headline']) ?? primeiroValor(achados, ['title']);

  const ausentes: string[] = [];
  if (!ctwaClid) ausentes.push('ctwa_clid');
  if (!sourceId) ausentes.push('source_id');
  if (!sourceType) ausentes.push('source_type');
  if (!sourceUrl) ausentes.push('source_url');
  if (!headline) ausentes.push('headline');

  return {
    ctwaClid,
    sourceId,
    sourceType,
    sourceUrl,
    headline,
    achados,
    identificadoresAusentes: ausentes,
  };
}

/** Há algum sinal de que esta mensagem veio de anúncio? Usado só em diagnóstico. */
export function temSinalDeAnuncio(r: ResultadoAtribuicao): boolean {
  return r.achados.length > 0;
}
