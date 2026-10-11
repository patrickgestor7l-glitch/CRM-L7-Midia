/**
 * Cliente HTTP para a API da Uazapi. Todas as chamadas ao servidor externo
 * passam por aqui — o frontend NUNCA acessa a Uazapi diretamente.
 *
 * O módulo é stateless: recebe serverUrl e tokens como parâmetros para
 * facilitar testes (o mock só precisa subir um HTTP server local).
 */
import { log } from '../lib/logger.ts';

export interface ConfigUazapi {
  serverUrl: string;     // ex: https://l7tracker.uazapi.com
  adminToken: string;    // token de administração do servidor
}

export interface InstanciaUazapi {
  id: string;
  name: string;
  token: string;
  status: string;        // disconnected | connecting | connected | hibernated
  profileName?: string;
  owner?: string;
}

export interface RespostaConexao {
  connected: boolean;
  loggedIn: boolean;
  jid: Record<string, unknown> | null;
  instance: {
    id: string;
    name: string;
    status: string;
    qrcode?: string;     // base64 do QR code
    paircode?: string;
  };
  request_id?: string;
}

export interface RespostaStatus {
  connected: boolean;
  loggedIn: boolean;
  jid: Record<string, unknown> | null;
  instance: {
    id: string;
    name: string;
    status: string;
    owner?: string;
    profileName?: string;
    profilePicUrl?: string;
  };
}

export class ErroUazapi extends Error {
  readonly statusCode: number;
  readonly endpoint: string;
  constructor(statusCode: number, endpoint: string, mensagem: string) {
    super(`Uazapi ${endpoint}: ${statusCode} — ${mensagem}`);
    this.name = 'ErroUazapi';
    this.statusCode = statusCode;
    this.endpoint = endpoint;
  }
}

async function chamar<T>(
  url: string,
  metodo: string,
  headers: Record<string, string>,
  corpo?: unknown,
): Promise<T> {
  const endpoint = new URL(url).pathname;
  const opts: RequestInit = {
    method: metodo,
    headers: { ...headers, 'Content-Type': 'application/json' },
  };
  if (corpo !== undefined) opts.body = JSON.stringify(corpo);

  let resp: Response;
  try {
    resp = await fetch(url, opts);
  } catch (e) {
    throw new ErroUazapi(0, endpoint, `Erro de rede: ${(e as Error).message}`);
  }

  if (!resp.ok) {
    const texto = await resp.text().catch(() => '');
    log.warn('uazapi: chamada falhou', { endpoint, status: resp.status });
    throw new ErroUazapi(resp.status, endpoint, texto.slice(0, 500));
  }

  const texto = await resp.text();
  return texto ? JSON.parse(texto) as T : ({} as T);
}

/** Cria uma instância no servidor Uazapi. */
export async function criarInstanciaUazapi(
  cfg: ConfigUazapi,
  nome: string,
): Promise<{ instance: InstanciaUazapi; token: string }> {
  const r = await chamar<{ instance: { id: string; name: string; status: string }; token: string }>(
    `${cfg.serverUrl}/instance/create`,
    'POST',
    { admintoken: cfg.adminToken },
    { name: nome },
  );
  return {
    instance: { id: r.instance.id, name: r.instance.name, token: r.token, status: r.instance.status },
    token: r.token,
  };
}

/** Inicia a conexão (gera QR code). Sem `phone` = fluxo QR code. */
export async function conectarInstanciaUazapi(
  cfg: ConfigUazapi,
  instanceToken: string,
): Promise<RespostaConexao> {
  return chamar<RespostaConexao>(
    `${cfg.serverUrl}/instance/connect`,
    'POST',
    { token: instanceToken },
    {},
  );
}

/** Consulta o status atual da instância. */
export async function statusInstanciaUazapi(
  cfg: ConfigUazapi,
  instanceToken: string,
): Promise<RespostaStatus> {
  return chamar<RespostaStatus>(
    `${cfg.serverUrl}/instance/status`,
    'GET',
    { token: instanceToken },
  );
}

/** Desconecta a instância (requer novo QR para reconectar). */
export async function desconectarInstanciaUazapi(
  cfg: ConfigUazapi,
  instanceToken: string,
): Promise<void> {
  await chamar<unknown>(
    `${cfg.serverUrl}/instance/disconnect`,
    'POST',
    { token: instanceToken },
  );
}

/** Configura o webhook da instância para receber eventos no CRM. */
export async function configurarWebhookUazapi(
  cfg: ConfigUazapi,
  instanceToken: string,
  webhookUrl: string,
): Promise<void> {
  await chamar<unknown>(
    `${cfg.serverUrl}/webhook`,
    'POST',
    { token: instanceToken },
    {
      enabled: true,
      url: webhookUrl,
      events: ['messages', 'messages_update', 'connection'],
    },
  );
}

export interface RespostaEnvioTexto {
  /** id consolidado da mensagem no provedor. */
  id?: string;
  /** chave de correlação dos recibos (messages_update → MessageIDs). */
  messageid?: string;
  /** estado inicial reportado pelo provedor (Queued/Sent/...). */
  status?: string;
}

/**
 * Envia uma mensagem de texto por uma instância conectada.
 *
 * Usa o TOKEN DA INSTÂNCIA (não o admin token): cada empresa envia pela sua
 * própria conexão. O `numero` são apenas os dígitos em E.164 sem o '+'
 * (ex.: 5511999887766); a Uazapi resolve o JID.
 */
export async function enviarTextoUazapi(
  serverUrl: string,
  instanceToken: string,
  p: { numero: string; texto: string },
): Promise<RespostaEnvioTexto> {
  const r = await chamar<Record<string, unknown>>(
    `${serverUrl.replace(/\/$/, '')}/send/text`,
    'POST',
    { token: instanceToken },
    { number: p.numero, text: p.texto },
  );
  return {
    id: typeof r['id'] === 'string' ? r['id'] : undefined,
    messageid: typeof r['messageid'] === 'string' ? r['messageid'] : undefined,
    status: typeof r['status'] === 'string' ? r['status'] : undefined,
  };
}

/** Lista todas as instâncias do servidor (admin). */
export async function listarInstanciasUazapi(
  cfg: ConfigUazapi,
): Promise<InstanciaUazapi[]> {
  return chamar<InstanciaUazapi[]>(
    `${cfg.serverUrl}/instance/all`,
    'GET',
    { admintoken: cfg.adminToken },
  );
}
