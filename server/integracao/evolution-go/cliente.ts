/**
 * Cliente HTTP da Evolution Go (https://github.com/evolution-foundation/evolution-go).
 *
 * Escrito a partir do CÓDIGO-FONTE do projeto (handlers e serviços), não só da
 * documentação — onde os dois divergem, vale o código. Pontos que importam:
 *   - Duas chaves: a GLOBAL (criar/apagar/consultar instância) e o TOKEN da
 *     instância (conectar, status, enviar). Ambas vão no header `apikey`.
 *   - Quem define o token da instância somos nós, na criação.
 *   - Respostas de sucesso: { message: "success", data: ... }.
 *   - `/instance/status` devolve `Connected`/`LoggedIn` com inicial maiúscula
 *     (a struct Go não tem tags json); aceitamos as duas grafias.
 *
 * Stateless e só no backend: o frontend nunca fala com a Evolution Go, e
 * nenhum token aparece em log ou mensagem de erro.
 */
import { log } from '../../lib/logger.ts';

export interface ConfigEvolutionGo {
  serverUrl: string;   // ex.: https://evogo.agencial7midia.com.br
  apiKey: string;      // GLOBAL_API_KEY do servidor Evolution Go
}

export class ErroEvolutionGo extends Error {
  readonly statusCode: number;
  readonly endpoint: string;
  constructor(statusCode: number, endpoint: string, mensagem: string) {
    super(`EvolutionGo ${endpoint}: ${statusCode} — ${mensagem}`);
    this.name = 'ErroEvolutionGo';
    this.statusCode = statusCode;
    this.endpoint = endpoint;
  }
}

/** Eventos assinados no connect: mensagens, recibos de leitura/entrega e conexão. */
export const EVENTOS_ASSINADOS = ['MESSAGE', 'READ_RECEIPT', 'CONNECTION'] as const;

type Dados = Record<string, unknown>;

async function chamar(
  cfg: ConfigEvolutionGo,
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
    throw new ErroEvolutionGo(0, caminho, `Erro de rede: ${(e as Error).message}`);
  }
  const texto = await resp.text().catch(() => '');
  if (!resp.ok) {
    log.warn('evolution-go: chamada falhou', { endpoint: caminho, status: resp.status });
    throw new ErroEvolutionGo(resp.status, caminho, texto.slice(0, 300));
  }
  if (!texto) return {};
  try {
    const json = JSON.parse(texto) as unknown;
    return json && typeof json === 'object' ? (json as Dados) : {};
  } catch {
    throw new ErroEvolutionGo(resp.status, caminho, 'resposta não é JSON');
  }
}

/** O conteúdo útil vem em `data`; se a resposta vier "pelada", usa o objeto todo. */
function dados(r: Dados): Dados {
  const d = r['data'];
  return d && typeof d === 'object' && !Array.isArray(d) ? (d as Dados) : r;
}

const texto = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** Cria a instância (chave GLOBAL). `name` é único no servidor inteiro. */
export async function criarInstanciaEvolutionGo(
  cfg: ConfigEvolutionGo,
  p: { instanceId: string; name: string; token: string },
): Promise<{ instanceId: string }> {
  const r = await chamar(cfg, '/instance/create', 'POST', cfg.apiKey, {
    instanceId: p.instanceId, name: p.name, token: p.token,
  });
  return { instanceId: texto(dados(r)['id']) ?? p.instanceId };
}

/** Inicia a sessão e registra o webhook desta instância (token da instância). */
export async function conectarEvolutionGo(
  cfg: ConfigEvolutionGo,
  token: string,
  webhookUrl: string,
): Promise<void> {
  await chamar(cfg, '/instance/connect', 'POST', token, {
    webhookUrl,
    subscribe: [...EVENTOS_ASSINADOS],
  });
}

/**
 * Lê o QR code. A Evolution Go o gera de forma assíncrona após o connect; a
 * própria rota espera alguns segundos e pode responder erro "no QR code
 * available". Tentamos poucas vezes e devolvemos null se ainda não saiu — a
 * tela oferece "Gerar novo QR".
 */
export async function obterQrEvolutionGo(
  cfg: ConfigEvolutionGo,
  token: string,
  tentativas = 3,
  pausaMs = 1500,
): Promise<string | null> {
  for (let i = 0; i < tentativas; i++) {
    try {
      const d = dados(await chamar(cfg, '/instance/qr', 'GET', token));
      // O código-fonte devolve a imagem (data URI) em `qrcode` e o texto cru em
      // `code`; a documentação diz o contrário. Pegamos o que for imagem.
      for (const c of [d['qrcode'], d['code']]) {
        if (typeof c === 'string' && c.startsWith('data:image')) return c;
      }
    } catch (e) {
      if (!(e instanceof ErroEvolutionGo) || e.statusCode === 401) throw e;
    }
    if (i < tentativas - 1) await new Promise((r) => setTimeout(r, pausaMs));
  }
  return null;
}

export interface StatusEvolutionGo {
  conectado: boolean;
  logado: boolean;
}

export async function statusEvolutionGo(cfg: ConfigEvolutionGo, token: string): Promise<StatusEvolutionGo> {
  const d = dados(await chamar(cfg, '/instance/status', 'GET', token));
  return {
    conectado: (d['Connected'] ?? d['connected']) === true,
    logado: (d['LoggedIn'] ?? d['loggedIn']) === true,
  };
}

/** Número (só dígitos) do WhatsApp pareado, via rota administrativa. */
export async function numeroEvolutionGo(cfg: ConfigEvolutionGo, instanceId: string): Promise<string | null> {
  const d = dados(await chamar(cfg, `/instance/info/${encodeURIComponent(instanceId)}`, 'GET', cfg.apiKey));
  const jid = texto(d['jid']);
  if (!jid) return null;
  const digitos = (jid.split('@')[0] ?? '').split(':')[0] ?? '';
  return /^\d{8,15}$/.test(digitos) ? digitos : null;
}

/** Desvincula o aparelho (logout) e apaga a instância no servidor. */
export async function removerEvolutionGo(cfg: ConfigEvolutionGo, token: string, instanceId: string): Promise<void> {
  try {
    await chamar(cfg, '/instance/logout', 'DELETE', token);
  } catch (e) {
    log.warn('evolution-go: logout falhou (seguindo para apagar)', { erro: (e as Error).message.slice(0, 120) });
  }
  await chamar(cfg, `/instance/delete/${encodeURIComponent(instanceId)}`, 'DELETE', cfg.apiKey);
}

export interface RespostaEnvioEvolutionGo {
  messageid?: string;
}

/** Envia texto pela instância (token da instância). `numero` = só dígitos E.164. */
export async function enviarTextoEvolutionGo(
  cfg: ConfigEvolutionGo,
  token: string,
  p: { numero: string; texto: string },
): Promise<RespostaEnvioEvolutionGo> {
  const d = dados(await chamar(cfg, '/send/text', 'POST', token, { number: p.numero, text: p.texto }));
  const info = d['Info'];
  const id = info && typeof info === 'object' ? texto((info as Dados)['ID']) : null;
  return { messageid: id ?? undefined };
}
