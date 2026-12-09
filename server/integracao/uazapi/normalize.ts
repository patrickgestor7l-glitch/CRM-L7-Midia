/**
 * Normalização do payload do provedor para o modelo do CRM.
 *
 * Princípio: o payload é DADO, não contrato. Todo campo é validado antes de
 * usar; nenhum é assumido presente. A documentação é explícita: "Campos
 * condicionais podem estar ausentes ou nulos conforme o evento; não use a
 * tabela como obrigação de presença de todos os campos."
 */

import type { UazapiMessage, UazapiReceiptEvent } from './tipos.ts';
import { ehEstadoConhecido } from './status.ts';
import type { EstadoMensagem } from './tipos.ts';

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}
function bool(v: unknown): boolean {
  return v === true;
}

/**
 * Sanitiza o payload antes de gravar (DEC-15 / RN-ARQ-02).
 *
 * Remove o corpo textual da mensagem — ele já vive em `Mensagem.texto` e
 * respeita a retenção de lá. Preserva metadados e os blocos de contexto, que
 * são exatamente o que permite reprocessar o histórico se um campo novo for
 * descoberto (RN-ARQ-09).
 *
 * Também remove o `token` da instância: o provedor o envia no corpo, e ele não
 * tem por que ser persistido numa tabela de diagnóstico.
 */
// `midia` leva a referência do arquivo no provedor (chaves de download): vive em
// mensagem.midia_ref, não no payload de diagnóstico.
const CHAVES_A_REMOVER = new Set(['token', 'instancetoken', 'apikey', 'text', 'caption', 'body', 'transcription', 'midia', 'mediakey', 'jpegthumbnail']);

export function sanitizarPayload(payload: unknown, profundidade = 0): unknown {
  if (profundidade > 12) return '[DEPTH]';
  if (payload === null || typeof payload !== 'object') return payload;
  if (Array.isArray(payload)) {
    return payload.slice(0, 50).map((v) => sanitizarPayload(v, profundidade + 1));
  }
  const saida: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
    if (CHAVES_A_REMOVER.has(k.toLowerCase())) {
      saida[k] = '[REMOVIDO_NA_INGESTAO]';
      continue;
    }
    saida[k] = sanitizarPayload(v, profundidade + 1);
  }
  return saida;
}

export interface MensagemNormalizada {
  provedorId: string;
  provedorMessageId: string | null;
  chatId: string;
  senderJid: string | null;
  senderName: string | null;
  fromMe: boolean;
  wasSentByApi: boolean;
  isGroup: boolean;
  tipo: string | null;
  texto: string | null;
  status: EstadoMensagem | null;
  /** ISO 8601. O provedor entrega ms Unix; convertido aqui (DEC-18: UTC). */
  timestampProvedor: string | null;
  midia: MidiaNormalizada | null;
}

export type TipoMidia = 'imagem' | 'audio' | 'video' | 'documento' | 'figurinha';

export interface MidiaNormalizada {
  tipo: TipoMidia;
  mime: string | null;
  nome: string | null;
  bytes: number | null;
  duracaoS: number | null;
  /** Miniatura JPEG (bytes), só se veio do provedor e é pequena. */
  miniatura: Buffer | null;
  /** Referência para buscar o arquivo no provedor; null = o provedor não permite. */
  ref: Record<string, unknown> | null;
}

const TIPOS_MIDIA = new Set<TipoMidia>(['imagem', 'audio', 'video', 'documento', 'figurinha']);

/** Tipo de mensagem do provedor (vários vocabulários) → tipo de mídia do CRM. */
export function tipoMidiaDe(tipo: string | null): TipoMidia | null {
  if (!tipo) return null;
  const t = tipo.toLowerCase().replace(/message$/, '');
  if (TIPOS_MIDIA.has(t as TipoMidia)) return t as TipoMidia;
  return ({ image: 'imagem', audio: 'audio', ptt: 'audio', voice: 'audio', video: 'video', ptv: 'video',
    document: 'documento', sticker: 'figurinha' } as Record<string, TipoMidia>)[t] ?? null;
}

function normalizarMidia(v: unknown, tipoMsg: string | null): MidiaNormalizada | null {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  const tipo = tipoMidiaDe(str(o?.['tipo']) ?? tipoMsg);
  if (!tipo) return null;
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : null);
  const mime = str(o?.['mime']);
  const mini = str(o?.['miniatura']);
  const buf = mini ? Buffer.from(mini, 'base64') : null;
  const ref = o?.['ref'];
  return {
    tipo,
    mime: mime && /^[\w.+-]+\/[\w.+-]+/.test(mime) ? mime.slice(0, 120) : null,
    nome: str(o?.['nome'])?.slice(0, 200) ?? null,
    bytes: n(o?.['bytes']),
    duracaoS: n(o?.['duracaoS']),
    miniatura: buf && buf.length > 0 && buf.length <= 65536 ? buf : null,
    ref: ref && typeof ref === 'object' && !Array.isArray(ref) ? (ref as Record<string, unknown>) : null,
  };
}

export type ResultadoNormalizacaoMensagem =
  | { ok: true; mensagem: MensagemNormalizada }
  | { ok: false; motivo: string };

export function normalizarMensagem(m: UazapiMessage | undefined): ResultadoNormalizacaoMensagem {
  if (!m || typeof m !== 'object') return { ok: false, motivo: 'objeto_message_ausente' };

  // `id` é o identificador consolidado da API e a nossa chave de idempotência.
  // Preservado como string — a doc manda não converter IDs em número.
  const provedorId = str(m.id);
  const provedorMessageId = str(m.messageid);
  if (!provedorId && !provedorMessageId) {
    return { ok: false, motivo: 'sem_id_nem_messageid' };
  }

  const chatId = str(m.chatid);
  if (!chatId) return { ok: false, motivo: 'sem_chatid' };

  const statusBruto = str(m.status);
  const status = statusBruto && ehEstadoConhecido(statusBruto) ? statusBruto : null;

  let timestampProvedor: string | null = null;
  const ts = m.messageTimestamp;
  if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
    // Documentado em MILISSEGUNDOS Unix.
    const d = new Date(ts);
    if (!Number.isNaN(d.getTime())) timestampProvedor = d.toISOString();
  }

  return {
    ok: true,
    mensagem: {
      // Se só veio `messageid`, ele serve de chave — mas isso é registrado.
      provedorId: provedorId ?? provedorMessageId!,
      provedorMessageId,
      chatId,
      senderJid: str(m.sender),
      senderName: str(m.senderName),
      fromMe: bool(m.fromMe),
      wasSentByApi: bool(m.wasSentByApi),
      isGroup: bool(m.isGroup),
      tipo: str(m.messageType),
      texto: str(m.text),
      status,
      timestampProvedor,
      midia: normalizarMidia((m as unknown as Record<string, unknown>)['midia'], str(m.messageType)),
    },
  };
}

export interface AtualizacaoStatus {
  messageIds: string[];
  estado: EstadoMensagem | null;
  estadoBruto: string | null;
  isGroup: boolean;
  chatId: string | null;
}

/**
 * Normaliza `messages_update`.
 *
 * Diferença importante do evento `messages`, que custa caro descobrir tarde:
 * este evento NÃO traz um objeto `message`. Ele traz `event.MessageIDs` — os
 * `messageid` do WhatsApp. A correlação do status é, portanto, por
 * `provedor_message_id`, não pelo `id` consolidado.
 *
 * O estado chega em `state` (raiz) ou `event.Type`. Em lote de grupo
 * (`GroupReceipts`), `state` é ausente e os recibos individuais ficam em
 * `event.Receipts` — e o status da mensagem NÃO muda com a confirmação de um
 * participante.
 */
export function normalizarAtualizacaoStatus(
  raiz: Record<string, unknown>,
): AtualizacaoStatus | null {
  const ev = raiz['event'] as UazapiReceiptEvent | undefined;
  if (!ev || typeof ev !== 'object') return null;

  const ids = Array.isArray(ev.MessageIDs)
    ? ev.MessageIDs.filter((v): v is string => typeof v === 'string' && v.length > 0)
    : [];
  if (ids.length === 0) return null;

  const isGroup = bool(ev.IsGroup);
  const tipoRaiz = str(raiz['type']);
  const estadoBruto = str(raiz['state']) ?? str(ev.Type);

  // GroupReceipts é um aviso agregado; não altera o status da mensagem.
  if (tipoRaiz === 'GroupReceipts' || estadoBruto === 'GroupReceipts') {
    return {
      messageIds: ids,
      estado: null,
      estadoBruto: 'GroupReceipts',
      isGroup: true,
      chatId: str(ev.chatid) ?? str(ev.Chat),
    };
  }

  const estado = estadoBruto && ehEstadoConhecido(estadoBruto) ? estadoBruto : null;
  return {
    messageIds: ids,
    estado,
    estadoBruto,
    isGroup,
    chatId: str(ev.chatid) ?? str(ev.Chat),
  };
}
