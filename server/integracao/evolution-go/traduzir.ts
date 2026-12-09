/**
 * Tradutor de webhooks da Evolution Go para o formato interno do CRM.
 *
 * O pipeline de ingestão (server/servicos/ingestao.ts) fala o "dialeto" da
 * Uazapi (`EventType: messages | messages_update | connection`). Em vez de
 * duplicar a regra de negócio, traduzimos o evento da Evolution Go para esse
 * dialeto na borda — a idempotência, a criação de oportunidade, a atribuição e
 * a máquina de estados continuam sendo uma só.
 *
 * Formato de entrada (confirmado no código-fonte da Evolution Go):
 *   { event: "Message" | "Receipt" | "Connected" | ..., data: {...},
 *     instanceToken, instanceId, instanceName, state? }
 *   - Message: data = evento whatsmeow { Info:{ID,Chat,Sender,IsFromMe,IsGroup,
 *     PushName,Timestamp}, Message:{conversation | extendedTextMessage:{text} ...} }
 *   - Receipt: data = { Chat, MessageIDs[], IsGroup, Type }, `state` na raiz
 *     ("Read" | "Delivered" | "ReadSelf").
 *
 * IMPORTANTE: o resultado traduzido NÃO carrega o `instanceToken` nem nada além
 * do necessário — ele é o que vai para `webhook_payload`. O texto da mensagem
 * segue a regra de sanitização já existente.
 */

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** Token da instância que a Evolution Go anexa ao corpo (camada 4 do webhook). */
export function tokenDoCorpoEvolutionGo(payload: Obj): string | null {
  return str(payload['instanceToken']);
}

/** Tipos de mensagem conhecidos → nome estável. Qualquer outro vira o nome do campo. */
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

/** Campos do protobuf que não indicam o "tipo" da mensagem. */
const IGNORAR_NO_TIPO = new Set(['messageContextInfo', 'senderKeyDistributionMessage']);

function tipoETexto(m: Obj | null): { tipo: string | null; texto: string | null } {
  if (!m) return { tipo: null, texto: null };
  const conv = str(m['conversation']);
  if (conv) return { tipo: 'text', texto: conv };
  const ext = obj(m['extendedTextMessage']);
  if (ext) return { tipo: 'text', texto: str(ext['text']) };
  for (const [campo, valor] of Object.entries(m)) {
    if (IGNORAR_NO_TIPO.has(campo) || valor === null || typeof valor !== 'object') continue;
    const legenda = str((valor as Obj)['caption']);
    return { tipo: TIPOS[campo] ?? campo, texto: legenda };
  }
  return { tipo: null, texto: null };
}

function msTimestamp(v: unknown): number | undefined {
  if (typeof v === 'string') {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  return undefined;
}

/**
 * Referral de anúncio Click-to-WhatsApp. A Evolution Go entrega em `data.referral`
 * (mapa). Repassamos em `message.content`, onde a extração de atribuição já
 * varre por chaves conhecidas — sem inventar caminho nem preencher o que falta.
 */
function conteudoComReferral(data: Obj): Obj | undefined {
  const ref = obj(data['referral']);
  return ref ? { contextInfo: { externalAdReply: ref } } : undefined;
}

export type EventoTraduzido =
  | { tipo: 'payload'; payload: Obj }
  | { tipo: 'ignorado'; motivo: string };

export function traduzirEventoEvolutionGo(bruto: Obj): EventoTraduzido {
  const evento = str(bruto['event']);
  const data = obj(bruto['data']) ?? {};
  if (!evento) return { tipo: 'ignorado', motivo: 'sem_event' };

  switch (evento) {
    case 'Message': {
      const info = obj(data['Info']);
      if (!info) return { tipo: 'ignorado', motivo: 'sem_info' };
      const id = str(info['ID']);
      let chat = str(info['Chat']);
      if (!id || !chat) return { tipo: 'ignorado', motivo: 'sem_id_ou_chat' };
      const fromMe = info['IsFromMe'] === true;
      // Contato que chega só como @lid: se o aparelho informou o número real
      // (SenderAlt), usamos esse — @lid não contém telefone utilizável.
      const alt = str(info['SenderAlt']);
      if (chat.endsWith('@lid') && alt && alt.endsWith('@s.whatsapp.net') && !fromMe) chat = alt;
      const { tipo, texto } = tipoETexto(obj(data['Message']));
      const message: Obj = {
        id,
        messageid: id,
        chatid: chat,
        sender: str(info['Sender']) ?? chat,
        senderName: str(info['PushName']) ?? undefined,
        fromMe,
        isGroup: info['IsGroup'] === true || chat.endsWith('@g.us'),
        messageType: tipo ?? undefined,
        text: texto ?? undefined,
        messageTimestamp: msTimestamp(info['Timestamp']),
        content: conteudoComReferral(data),
      };
      return { tipo: 'payload', payload: { EventType: 'messages', message } };
    }

    case 'Receipt': {
      const estado = str(bruto['state']);
      if (estado !== 'Read' && estado !== 'Delivered') {
        return { tipo: 'ignorado', motivo: `recibo_ignorado:${estado ?? 'sem_estado'}` };
      }
      const ids = Array.isArray(data['MessageIDs'])
        ? (data['MessageIDs'] as unknown[]).filter((v): v is string => typeof v === 'string' && v.length > 0)
        : [];
      if (ids.length === 0) return { tipo: 'ignorado', motivo: 'recibo_sem_ids' };
      return {
        tipo: 'payload',
        payload: {
          EventType: 'messages_update',
          state: estado,
          event: { Chat: str(data['Chat']) ?? undefined, MessageIDs: ids, IsGroup: data['IsGroup'] === true },
        },
      };
    }

    case 'Connected':
    case 'PairSuccess':
      return conexao(evento === 'Connected' ? 'connected' : 'connecting');
    case 'Disconnected':
    case 'LoggedOut':
    case 'ConnectFailure':
    case 'TemporaryBan':
      return conexao('disconnected');
    case 'QRCode':
      return conexao('connecting');

    default:
      return { tipo: 'ignorado', motivo: `evento_nao_tratado:${evento}` };
  }
}

function conexao(status: 'connected' | 'connecting' | 'disconnected'): EventoTraduzido {
  return { tipo: 'payload', payload: { EventType: 'connection', instance: { status } } };
}
