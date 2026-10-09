/**
 * Tipos da integração Uazapi, portados da prova técnica (poc-uazapi/src/types.ts).
 * Refletem APENAS o documentado em docs.uazapi.com v2.6.0 (08/10/2026).
 * Campos não documentados são `unknown` e nunca assumidos presentes.
 */

export const ESTADOS_PROGRESSIVOS = [
  'Queued',
  'Sent',
  'Delivered',
  'Read',
  'Played',
] as const;

/** Estados terminais: não progridem e não são comparáveis por ordem. */
export const ESTADOS_TERMINAIS = [
  'Failed',
  'Expired',
  'Canceled',
  'Deleted',
] as const;

export type EstadoProgressivo = (typeof ESTADOS_PROGRESSIVOS)[number];
export type EstadoTerminal = (typeof ESTADOS_TERMINAIS)[number];
export type EstadoMensagem = EstadoProgressivo | EstadoTerminal;

// ─────────────────────── Provedor (documentado) ───────────────────────

/** Envelope comum, conforme guia "Webhooks" → "Envelope comum". */
export interface UazapiEnvelope {
  EventType?: unknown;
  owner?: unknown;
  token?: unknown;
  BaseUrl?: unknown;
  instanceName?: unknown;
  [k: string]: unknown;
}

/** Objeto `message` do evento `messages`, conforme /webhook/messages. */
export interface UazapiMessage {
  id?: unknown;
  messageid?: unknown;
  chatid?: unknown;
  sender?: unknown;
  senderName?: unknown;
  fromMe?: unknown;
  wasSentByApi?: unknown;
  isGroup?: unknown;
  messageType?: unknown;
  text?: unknown;
  messageTimestamp?: unknown;
  /** "Conteúdo específico do tipo de mensagem; não possui um formato único." */
  content?: unknown;
  status?: unknown;
  ai_metadata?: unknown;
  [k: string]: unknown;
}

/** Objeto `event` do evento `messages_update`, conforme /webhook/messages_update. */
export interface UazapiReceiptEvent {
  Chat?: unknown;
  chatid?: unknown;
  MessageIDs?: unknown;
  Timestamp?: unknown;
  Type?: unknown;
  IsFromMe?: unknown;
  IsGroup?: unknown;
  Receipts?: unknown;
  [k: string]: unknown;
}

/** Resposta de POST /send/text (schema Message + objeto response). */
export interface UazapiSendResponse {
  id?: unknown;
  messageid?: unknown;
  chatid?: unknown;
  status?: unknown;
  track_id?: unknown;
  track_source?: unknown;
  error?: unknown;
  response?: { status?: unknown; message?: unknown };
  [k: string]: unknown;
}

