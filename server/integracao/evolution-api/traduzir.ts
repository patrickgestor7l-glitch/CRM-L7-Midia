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
// documentWithCaptionMessage é tratado à parte (o documento vem embrulhado).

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

/** Tipos de mídia que o CRM mostra no painel (vocabulário do banco). */
const MIDIA: Record<string, string> = {
  imageMessage: 'imagem',
  videoMessage: 'video',
  audioMessage: 'audio',
  documentMessage: 'documento',
  stickerMessage: 'figurinha',
  ptvMessage: 'video',
};

/**
 * Bytes de um campo binário do proto, venha como base64, como
 * `{type:'Buffer',data:[...]}` ou como `{"0":12,"1":34,...}` (Uint8Array serializado).
 */
export function bytesDe(v: unknown): Buffer | null {
  if (typeof v === 'string' && v.length > 0) {
    const b = Buffer.from(v, 'base64');
    return b.length > 0 ? b : null;
  }
  const o = obj(v);
  if (!o) return null;
  if (Array.isArray(o['data'])) return Buffer.from(o['data'] as number[]);
  const chaves = Object.keys(o);
  if (chaves.length > 0 && chaves.every((k) => /^\d+$/.test(k))) {
    return Buffer.from(chaves.map((k) => Number(o[k])));
  }
  return null;
}

const numero = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : obj(v) && typeof (v as Obj)['low'] === 'number' ? (v as Obj)['low'] as number : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};

/**
 * Metadados da mídia + a REFERÊNCIA para buscar o arquivo depois. Nunca o
 * arquivo: só a miniatura que o WhatsApp já manda (poucos KB).
 */
function midiaDe(key: Obj, m: Obj | null): Obj | undefined {
  if (!m) return undefined;
  for (const [campo, tipo] of Object.entries(MIDIA)) {
    const bloco = obj(m[campo]);
    if (!bloco) continue;
    const mini = bytesDe(bloco['jpegThumbnail']);
    const { jpegThumbnail: _j, thumbnail: _t, ...semMini } = bloco;
    return {
      tipo,
      mime: str(bloco['mimetype']) ?? undefined,
      nome: str(bloco['fileName']) ?? str(bloco['title']) ?? undefined,
      bytes: numero(bloco['fileLength']) ?? undefined,
      duracaoS: numero(bloco['seconds']) ?? undefined,
      miniatura: mini && mini.length <= 65536 ? mini.toString('base64') : undefined,
      ref: {
        key: { id: str(key['id']), remoteJid: str(key['remoteJid']) ?? undefined, fromMe: key['fromMe'] === true },
        message: { [campo]: semMini },
      },
    };
  }
  return undefined;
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
      const blocoMsg = obj(data['message']);
      const { tipo, texto } = tipoETexto(blocoMsg);
      // Documento com legenda chega embrulhado em documentWithCaptionMessage.message.
      const embrulhado = obj(obj(blocoMsg?.['documentWithCaptionMessage'])?.['message']);
      const midia = midiaDe(key, embrulhado ?? blocoMsg);
      const textoFinal = texto ?? str(obj(embrulhado?.['documentMessage'])?.['caption']);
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
        messageType: midia ? String(midia['tipo']) : (tipo ?? str(data['messageType']) ?? undefined),
        text: textoFinal ?? undefined,
        // Metadados + referência da mídia (o arquivo é buscado na hora, quando alguém abre).
        midia,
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
