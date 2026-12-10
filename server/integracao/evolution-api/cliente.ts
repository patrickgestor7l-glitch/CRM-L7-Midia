/**
 * Cliente HTTP da Evolution API v2 (https://github.com/EvolutionAPI/evolution-api,
 * imagem `evoapicloud/evolution-api`) — o produto "tradicional", diferente da
 * Evolution Go.
 *
 * Escrito a partir do CÓDIGO-FONTE (controllers, routers e DTOs). Pontos que importam:
 *   - Duas chaves no header `apikey`: a GLOBAL (AUTHENTICATION_API_KEY — criar,
 *     apagar, listar) e o TOKEN da instância (conectar, estado, enviar). O token é
 *     escolhido por nós na criação.
 *   - As rotas levam o NOME da instância no caminho (não um id). Por isso o nome
 *     é o que guardamos como `provedor_instancia_id`; é único no servidor todo.
 *   - O webhook é configurado já na criação. Como o corpo do webhook só traz o
 *     token da instância se EXPOSE_IN_FETCH_INSTANCES estiver ligado (config do
 *     servidor, que não controlamos), mandamos um cabeçalho próprio
 *     (`x-crm-token`) na configuração do webhook e autenticamos por ele.
 *
 * Stateless e só no backend: o frontend nunca fala com a Evolution API, e
 * nenhum token aparece em log ou mensagem de erro.
 */
import { log } from '../../lib/logger.ts';

export interface ConfigEvolutionApi {
  serverUrl: string;   // ex.: https://atendente.agencial7midia.com.br
  apiKey: string;      // AUTHENTICATION_API_KEY do servidor (chave GLOBAL)
}

/** Cabeçalho que a Evolution API repete em cada webhook, com o token da instância. */
export const CABECALHO_TOKEN_WEBHOOK = 'x-crm-token';

/** Eventos assinados: mensagens novas, recibos/estado das mensagens e conexão. */
export const EVENTOS_ASSINADOS = ['MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'CONNECTION_UPDATE'] as const;

export class ErroEvolutionApi extends Error {
  readonly statusCode: number;
  readonly endpoint: string;
  constructor(statusCode: number, endpoint: string, mensagem: string) {
    super(`EvolutionApi ${endpoint}: ${statusCode} — ${mensagem}`);
    this.name = 'ErroEvolutionApi';
    this.statusCode = statusCode;
    this.endpoint = endpoint;
  }
}

type Dados = Record<string, unknown> | unknown[];

async function chamar(
  cfg: ConfigEvolutionApi,
  caminho: string,
  metodo: 'GET' | 'POST' | 'DELETE',
  apikey: string,
  corpo?: unknown,
): Promise<Dados> {
  const url = `${cfg.serverUrl.replace(/\/$/, '')}${caminho}`;
  const opts: RequestInit = {
    method: metodo,
    headers: { apikey, 'Content-Type': 'application/json' },
  };
  if (corpo !== undefined) opts.body = JSON.stringify(corpo);

  let resp: Response;
  try {
    resp = await fetch(url, opts);
  } catch (e) {
    throw new ErroEvolutionApi(0, caminho.split('?')[0]!, `Erro de rede: ${(e as Error).message}`);
  }
  const texto = await resp.text().catch(() => '');
  const endpoint = caminho.split('?')[0]!;
  if (!resp.ok) {
    log.warn('evolution-api: chamada falhou', { endpoint, status: resp.status });
    throw new ErroEvolutionApi(resp.status, endpoint, texto.slice(0, 300));
  }
  if (!texto) return {};
  try {
    return JSON.parse(texto) as Dados;
  } catch {
    throw new ErroEvolutionApi(resp.status, endpoint, 'resposta não é JSON');
  }
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const texto = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const enc = encodeURIComponent;

/** Cria a instância (chave GLOBAL) já com o webhook do CRM configurado. */
export async function criarInstanciaEvolutionApi(
  cfg: ConfigEvolutionApi,
  p: { name: string; token: string; webhookUrl: string },
): Promise<void> {
  await chamar(cfg, '/instance/create', 'POST', cfg.apiKey, {
    instanceName: p.name,
    token: p.token,
    integration: 'WHATSAPP-BAILEYS',
    qrcode: false,
    // O CRM atende conversa individual: ignora grupos e não mexe em presença/leitura.
    groupsIgnore: true,
    rejectCall: false,
    alwaysOnline: false,
    readMessages: false,
    readStatus: false,
    syncFullHistory: false,
    webhook: {
      url: p.webhookUrl,
      byEvents: false,
      base64: false,
      headers: { [CABECALHO_TOKEN_WEBHOOK]: p.token },
      events: [...EVENTOS_ASSINADOS],
    },
  });
}

/**
 * Inicia a sessão e lê o QR code (imagem). A Evolution API gera o QR de forma
 * assíncrona (a rota espera ~2 s); tentamos poucas vezes e devolvemos null se
 * ainda não saiu — a tela oferece "Gerar novo QR".
 */
export async function obterQrEvolutionApi(
  cfg: ConfigEvolutionApi,
  name: string,
  token: string,
  tentativas = 3,
  pausaMs = 1500,
): Promise<string | null> {
  for (let i = 0; i < tentativas; i++) {
    try {
      const r = obj(await chamar(cfg, `/instance/connect/${enc(name)}`, 'GET', token));
      const base64 = texto(r?.['base64']) ?? texto(obj(r?.['qrcode'])?.['base64']);
      if (base64?.startsWith('data:image')) return base64;
    } catch (e) {
      if (!(e instanceof ErroEvolutionApi) || e.statusCode === 401 || e.statusCode === 403) throw e;
    }
    if (i < tentativas - 1) await new Promise((r) => setTimeout(r, pausaMs));
  }
  return null;
}

/** Estado da sessão: 'open' | 'connecting' | 'close' | 'refused' (ou null se desconhecido). */
export async function estadoEvolutionApi(cfg: ConfigEvolutionApi, name: string, token: string): Promise<string | null> {
  const r = obj(await chamar(cfg, `/instance/connectionState/${enc(name)}`, 'GET', token));
  return texto(obj(r?.['instance'])?.['state']);
}

/** Número (só dígitos) do WhatsApp pareado, via rota administrativa. */
export async function numeroEvolutionApi(cfg: ConfigEvolutionApi, name: string): Promise<string | null> {
  const r = await chamar(cfg, `/instance/fetchInstances?instanceName=${enc(name)}`, 'GET', cfg.apiKey);
  const item = obj(Array.isArray(r) ? r[0] : r);
  const jid = texto(item?.['ownerJid']) ?? texto(item?.['number']);
  if (!jid) return null;
  const digitos = (jid.split('@')[0] ?? '').split(':')[0] ?? '';
  return /^\d{8,15}$/.test(digitos) ? digitos : null;
}

/** Apaga a instância (a própria Evolution API faz o logout do aparelho antes). */
export async function removerEvolutionApi(cfg: ConfigEvolutionApi, name: string): Promise<void> {
  await chamar(cfg, `/instance/delete/${enc(name)}`, 'DELETE', cfg.apiKey);
}

/** Envia texto pela instância (token da instância). `numero` = só dígitos E.164. */
export async function enviarTextoEvolutionApi(
  cfg: ConfigEvolutionApi,
  name: string,
  token: string,
  p: { numero: string; texto: string },
): Promise<{ messageid?: string }> {
  const r = obj(await chamar(cfg, `/message/sendText/${enc(name)}`, 'POST', token, { number: p.numero, text: p.texto }));
  const id = texto(obj(r?.['key'])?.['id']);
  return { messageid: id ?? undefined };
}

// ───────────────────────── Mídia e foto de perfil ─────────────────────────

/** Referência guardada pelo CRM para buscar o arquivo depois (não é o arquivo). */
export interface RefMidiaEvolutionApi {
  key: { id: string; remoteJid?: string; fromMe?: boolean };
  /** Bloco da mensagem de mídia (url, mediaKey, directPath…), sem a miniatura. */
  message?: Record<string, unknown>;
}

export interface ArquivoBaixado {
  dados: Buffer;
  mime: string | null;
  nome: string | null;
}

/**
 * Baixa a mídia de uma mensagem (`/chat/getBase64FromMediaMessage`). Com o bloco
 * da mensagem em mãos a Evolution API não precisa procurar no banco dela; se ela
 * recusar, tentamos só pela chave (ela procura a mensagem que guardou). Quando o
 * arquivo já saiu do servidor do WhatsApp, a própria Evolution API pede ao
 * celular conectado para reenviá-lo.
 */
export async function baixarMidiaEvolutionApi(
  cfg: ConfigEvolutionApi, name: string, token: string, ref: RefMidiaEvolutionApi,
): Promise<ArquivoBaixado> {
  const caminho = `/chat/getBase64FromMediaMessage/${enc(name)}`;
  let r: Record<string, unknown> | null;
  try {
    r = obj(await chamar(cfg, caminho, 'POST', token, { message: ref, convertToMp4: false }));
  } catch (e) {
    if (!ref.message || (e instanceof ErroEvolutionApi && (e.statusCode === 401 || e.statusCode === 403))) throw e;
    r = obj(await chamar(cfg, caminho, 'POST', token, { message: { key: ref.key }, convertToMp4: false }));
  }
  const base64 = texto(r?.['base64']);
  if (!base64) throw new ErroEvolutionApi(502, caminho.split('/').slice(0, 3).join('/'), 'resposta sem arquivo');
  return {
    dados: Buffer.from(base64.replace(/^data:[^,]*,/, ''), 'base64'),
    mime: texto(r?.['mimetype']),
    nome: texto(r?.['fileName']),
  };
}

/** Endereço da foto de perfil de um número (null se ele esconde a foto). */
export async function fotoPerfilEvolutionApi(
  cfg: ConfigEvolutionApi, name: string, token: string, numero: string,
): Promise<string | null> {
  const r = obj(await chamar(cfg, `/chat/fetchProfilePictureUrl/${enc(name)}`, 'POST', token, { number: numero }));
  const url = texto(r?.['profilePictureUrl']);
  return url && /^https:\/\//.test(url) ? url : null;
}

/** Grupos de que o número participa (id …@g.us e nome), sem os participantes. */
export async function listarGruposEvolutionApi(
  cfg: ConfigEvolutionApi, name: string, token: string,
): Promise<{ id: string; nome: string; membros: number | null }[]> {
  const r = await chamar(cfg, `/group/fetchAllGroups/${enc(name)}?getParticipants=false`, 'GET', token);
  return (Array.isArray(r) ? r : []).flatMap((g) => {
    const o = obj(g);
    const id = texto(o?.['id']);
    if (!id || !id.endsWith('@g.us')) return [];
    const membros = Number(o?.['size']);
    return [{ id, nome: texto(o?.['subject']) ?? id, membros: Number.isFinite(membros) && membros > 0 ? membros : null }];
  });
}

export type TipoMidiaEnvio = 'imagem' | 'video' | 'audio' | 'documento';

/**
 * Envia um arquivo. Áudio vai por `/message/sendWhatsAppAudio` (chega como
 * mensagem de voz; a Evolution API converte o formato); o resto por
 * `/message/sendMedia`. Devolve o id e a referência para rever o arquivo depois.
 */
export async function enviarMidiaEvolutionApi(
  cfg: ConfigEvolutionApi, name: string, token: string,
  p: { numero: string; tipo: TipoMidiaEnvio; dados: Buffer; mime: string; nome: string | null; legenda: string | null },
): Promise<{ messageid?: string; ref: RefMidiaEvolutionApi | null }> {
  const base64 = p.dados.toString('base64');
  const r = p.tipo === 'audio'
    ? obj(await chamar(cfg, `/message/sendWhatsAppAudio/${enc(name)}`, 'POST', token, { number: p.numero, audio: base64, encoding: true }))
    : obj(await chamar(cfg, `/message/sendMedia/${enc(name)}`, 'POST', token, {
      number: p.numero,
      mediatype: p.tipo === 'imagem' ? 'image' : p.tipo === 'video' ? 'video' : 'document',
      mimetype: p.mime,
      media: base64,
      ...(p.legenda ? { caption: p.legenda } : {}),
      ...(p.nome ? { fileName: p.nome } : {}),
    }));
  const key = obj(r?.['key']);
  const id = texto(key?.['id']);
  if (!id) return { messageid: undefined, ref: null };
  const msg = obj(r?.['message']);
  return {
    messageid: id,
    ref: {
      key: { id, remoteJid: texto(key?.['remoteJid']) ?? undefined, fromMe: true },
      ...(msg ? { message: semMiniatura(msg) } : {}),
    },
  };
}

/** Tira a miniatura (já guardada à parte) e o base64 do bloco de mensagem. */
export function semMiniatura(m: Record<string, unknown>): Record<string, unknown> {
  const saida: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) {
    if (k === 'base64') continue;
    const o = obj(v);
    if (o) {
      const { jpegThumbnail: _a, thumbnail: _b, ...resto } = o;
      saida[k] = resto;
    } else {
      saida[k] = v;
    }
  }
  return saida;
}
