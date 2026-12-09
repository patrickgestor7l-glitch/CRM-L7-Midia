/**
 * Cliente da API. A sessão vive num cookie HttpOnly — o frontend nunca vê,
 * guarda nem envia token algum (nem de sessão, nem de integração).
 */
import type { ErroApiDTO } from '../../../server/compartilhado/tipos.ts';

export class ErroApi extends Error {
  readonly status: number;
  readonly codigo: string;
  readonly detalhes: unknown;
  constructor(status: number, corpo: Partial<ErroApiDTO>) {
    super(corpo.mensagem ?? `Erro ${status}`);
    this.status = status;
    this.codigo = corpo.erro ?? 'desconhecido';
    this.detalhes = corpo.detalhes;
  }
  /** Mensagens de validação por campo, quando o servidor as enviou. */
  campos(): Record<string, string> {
    const out: Record<string, string> = {};
    if (Array.isArray(this.detalhes)) {
      for (const d of this.detalhes as { campo?: string; mensagem?: string }[]) {
        if (d.campo && d.mensagem) out[d.campo] = d.mensagem;
      }
    }
    return out;
  }
}

let aoPerderSessao: (() => void) | null = null;
export function quandoSessaoExpirar(fn: () => void) {
  aoPerderSessao = fn;
}

async function chamar<T>(metodo: string, caminho: string, corpo?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(caminho, {
      method: metodo,
      credentials: 'same-origin',
      headers: corpo !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
    });
  } catch {
    throw new ErroApi(0, { erro: 'sem_conexao', mensagem: 'Sem conexão com o servidor. Verifique se o CRM está rodando.' });
  }
  if (r.status === 204) return undefined as T;
  const texto = await r.text();
  const json = texto ? (JSON.parse(texto) as unknown) : undefined;
  if (!r.ok) {
    if (r.status === 401 && caminho !== '/api/sessao') aoPerderSessao?.();
    throw new ErroApi(r.status, (json ?? {}) as Partial<ErroApiDTO>);
  }
  return json as T;
}

/** POST que devolve um arquivo (ex.: exportação): dispara o download no navegador. */
async function baixar(caminho: string, corpo: unknown, nomePadrao: string): Promise<void> {
  let r: Response;
  try {
    r = await fetch(caminho, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
    });
  } catch {
    throw new ErroApi(0, { erro: 'sem_conexao', mensagem: 'Sem conexão com o servidor. Verifique se o CRM está rodando.' });
  }
  if (!r.ok) {
    if (r.status === 401) aoPerderSessao?.();
    const t = await r.text();
    throw new ErroApi(r.status, (t ? JSON.parse(t) : {}) as Partial<ErroApiDTO>);
  }
  const nome = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? nomePadrao;
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const api = {
  baixar,
  get: <T>(c: string) => chamar<T>('GET', c),
  post: <T>(c: string, corpo: unknown = {}) => chamar<T>('POST', c, corpo),
  patch: <T>(c: string, corpo: unknown) => chamar<T>('PATCH', c, corpo),
};
