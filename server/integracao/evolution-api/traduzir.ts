/**
 * Tradutor de webhooks da Evolution API v2 para o formato interno do CRM.
 *
 * Mesma estratégia da Evolution Go: traduzimos na borda para o "dialeto" que o
 * pipeline de ingestão já entende, em vez de duplicar a regra de negócio.
 *
 * Formato de entrada (confirmado no código-fonte da Evolution API):
 *   { event: "messages.upsert" | "messages.update" | "connection.update" | ...,
 *     instance: <nome>, data: {...}, apikey: <token|null>, ... }
 *   - messages.upsert: data = { key:{remoteJid,fromMe,id,remoteJidAlt?}, pushName,
 *     message:{conversation | extendedTextMessage:{text} | imageMessage:{caption}...},
 *     messageType, messageTimestamp (SEGUNDOS), contextInfo }
 *   - messages.update: data = { keyId, remoteJid, fromMe, status }, com status
 *     PENDING | SERVER_ACK | DELIVERY_ACK | READ | PLAYED | ERROR
 *   - connection.update: data = { instance, state: open|connecting|close|refused }
 *
 * O resultado traduzido não leva `apikey` nem o texto cru do evento original —
 * é o que vai para `webhook_payload`.
 */

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** Aceita "MESSAGES_UPSERT" e "messages.upsert" como o mesmo evento. */
function nomeDoEvento(v: unknown): string | null {
  const s = str(v);
  return s ? s.toLowerCase().replace(/[_-]/g, '.') : null;
}

const TIPOS: Record<string, string> = {
  conversation: 'text',
  extendedTextMessage: 'text',
  imageMessage: 'image',
  videoMessage: 'video',
  audioMessage: 'audio',
  documentMessage: 'document',
  stickerMessage: 'sticker',
  contactMessage: 'contact',
  locationMessage: 'location',
};
const IGNORAR_NO_TIPO = new Set(['messageContextInfo', 'senderKeyDistributionMessage', 'base64']);

function tipoETexto(m: Obj | null): { tipo: string | null; texto: string | null } {
  if (!m) return { tipo: null, texto: null };
  const conv = str(m['conversation']);
  if (conv) return { tipo: 'text', texto: conv };
  const ext = obj(m['extendedTextMessage']);
  if (ext) return { tipo: 'text', texto: str(ext['text']) };
  for (const [campo, valor] of Object.entries(m)) {
    if (IGNORAR_NO_TIPO.has(campo) || valor === null || typeof valor !== 'object') continue;
    return { tipo: TIPOS[campo] ?? campo, texto: str((valor as Obj)['caption']) };
  }
  return { tipo: null, texto: null };
}

/** Vocabulário de status da Evolution API → o do CRM (monotônico, ver status.ts). */
const ESTADOS: Record<string, string> = {
  SERVER_ACK: 'Sent',
  DELIVERY_ACK: 'Delivered',
  READ: 'Read',
  PLAYED: 'Played',
  ERROR: 'Failed',
};

export type EventoTraduzido =
  | { tipo: 'payload'; payload: Obj }
  | { tipo: 'ignorado'; motivo: string };

export function traduzirEventoEvolutionApi(bruto: Obj): EventoTraduzido {
  const evento = nomeDoEvento(bruto['event']);
  const data = obj(bruto['data']) ?? {};
  if (!evento) return { tipo: 'ignorado', motivo: 'sem_event' };

  switch (evento) {
    case 'messages.upsert': {
      const key = obj(data['key']);
      const id = str(key?.['id']);
      let chat = str(key?.['remoteJid']);
      if (!key || !id || !chat) return { tipo: 'ignorado', motivo: 'sem_id_ou_chat' };
      if (chat === 'status@broadcast' || chat.endsWith('@broadcast')) return { tipo: 'ignorado', motivo: 'broadcast' };
      const fromMe = key['fromMe'] === true;
      // Contato @lid: se o aparelho informou o número real, usa esse.
      const alt = str(key['remoteJidAlt']);
      if (chat.endsWith('@lid') && alt && alt.endsWith('@s.whatsapp.net')) chat = alt;
      const { tipo, texto } = tipoETexto(obj(data['message']));
      const ts = data['messageTimestamp'];
      const message: Obj = {
        id,
        messageid: id,
        chatid: chat,
        sender: str(key['participant']) ?? chat,
        // Em mensagem nossa a Evolution API preenche pushName com "Você" — não é nome de contato.
        senderName: fromMe ? undefined : (str(data['pushName']) ?? undefined),
        fromMe,
        isGroup: chat.endsWith('@g.us'),
        messageType: tipo ?? str(data['messageType']) ?? undefined,
        text: texto ?? undefined,
        // A Evolution API entrega segundos; o formato interno usa milissegundos.
        messageTimestamp: typeof ts === 'number' && ts > 0 ? (ts < 1e12 ? ts * 1000 : ts) : undefined,
        // Anúncio Click-to-WhatsApp: contextInfo (se houver) segue para a extração de atribuição.
        content: obj(data['contextInfo']) ? { contextInfo: data['contextInfo'] } : undefined,
      };
      return { tipo: 'payload', payload: { EventType: 'messages', message } };
    }

    case 'messages.update': {
      const keyId = str(data['keyId']);
      const estado = ESTADOS[str(data['status']) ?? ''];
      if (!keyId) return { tipo: 'ignorado', motivo: 'update_sem_id' };
      if (!estado) return { tipo: 'ignorado', motivo: `status_ignorado:${str(data['status']) ?? 'sem_status'}` };
      return {
        tipo: 'payload',
        payload: {
          EventType: 'messages_update',
          state: estado,
          event: { Chat: str(data['remoteJid']) ?? undefined, MessageIDs: [keyId], IsGroup: (str(data['remoteJid']) ?? '').endsWith('@g.us') },
        },
      };
    }

    case 'connection.update': {
      const estado = str(data['state']);
      const status = estado === 'open' ? 'connected' : estado === 'connecting' ? 'connecting' : 'disconnected';
      return { tipo: 'payload', payload: { EventType: 'connection', instance: { status } } };
    }

    default:
      return { tipo: 'ignorado', motivo: `evento_nao_tratado:${evento}` };
  }
}
