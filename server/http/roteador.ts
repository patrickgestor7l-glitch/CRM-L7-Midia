/**
 * Roteador HTTP mínimo sobre node:http.
 *
 * Deliberadamente pequeno: rotas declarativas, corpo JSON com limite de
 * tamanho, erros tipados e cabeçalhos de segurança em toda resposta.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ZodError } from 'zod';
import { log } from '../lib/logger.ts';

export class ErroHttp extends Error {
  readonly status: number;
  readonly codigo: string;
  readonly detalhes: unknown;
  constructor(status: number, codigo: string, mensagem: string, detalhes?: unknown) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
    this.detalhes = detalhes;
  }
}

export const naoEncontrado = (mensagem = 'Registro não encontrado.') => new ErroHttp(404, 'nao_encontrado', mensagem);

export interface Sessao {
  usuarioId: string;
  empresaId: string;
  tokenHash: string;
}

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  corpo: unknown;
  cookies: Record<string, string>;
  sessao: Sessao | null;
  correlationId: string;
}

export interface Resposta {
  status?: number;
  corpo?: unknown;
  headers?: Record<string, string | string[]>;
  /** Resposta binária (arquivo). Quando presente, `corpo` é ignorado. */
  binario?: Buffer;
}

type Handler = (ctx: Ctx) => Promise<Resposta>;

interface Rota {
  metodo: string;
  partes: string[];
  handler: Handler;
  publica: boolean;
  /** Limite de corpo desta rota (o padrão do servidor vale para as demais). */
  maxBytes?: number;
}

interface OpcoesRota { publica?: boolean; maxBytes?: number }

export class Roteador {
  private rotas: Rota[] = [];

  private add(metodo: string, caminho: string, handler: Handler, o: OpcoesRota) {
    this.rotas.push({ metodo, partes: caminho.split('/').filter(Boolean), handler, publica: o.publica ?? false, maxBytes: o.maxBytes });
  }
  get(c: string, h: Handler, o: OpcoesRota = {}) { this.add('GET', c, h, o); }
  post(c: string, h: Handler, o: OpcoesRota = {}) { this.add('POST', c, h, o); }
  patch(c: string, h: Handler, o: OpcoesRota = {}) { this.add('PATCH', c, h, o); }

  encontrar(metodo: string, caminho: string): { rota: Rota; params: Record<string, string> } | null {
    const partes = caminho.split('/').filter(Boolean);
    for (const rota of this.rotas) {
      if (rota.metodo !== metodo || rota.partes.length !== partes.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < partes.length; i++) {
        const esperado = rota.partes[i]!;
        const recebido = partes[i]!;
        if (esperado.startsWith(':')) params[esperado.slice(1)] = decodeURIComponent(recebido);
        else if (esperado !== recebido) { ok = false; break; }
      }
      if (ok) return { rota, params };
    }
    return null;
  }
}

export function lerCookies(cabecalho: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cabecalho) return out;
  for (const par of cabecalho.split(';')) {
    const i = par.indexOf('=');
    if (i === -1) continue;
    out[par.slice(0, i).trim()] = decodeURIComponent(par.slice(i + 1).trim());
  }
  return out;
}

export function lerCorpo(req: IncomingMessage, maxBytes: number): Promise<{ texto: string; excedeu: boolean }> {
  return new Promise((resolve, reject) => {
    const partes: Buffer[] = [];
    let bytes = 0;
    let excedeu = false;
    req.on('data', (c: Buffer) => {
      if (excedeu) return;
      bytes += c.length;
      if (bytes > maxBytes) {
        excedeu = true;
        partes.length = 0;
        return;
      }
      partes.push(c);
    });
    req.on('end', () => resolve({ texto: Buffer.concat(partes).toString('utf8'), excedeu }));
    req.on('error', reject);
  });
}

export const CABECALHOS_SEGURANCA: Record<string, string> = {
  'Content-Security-Policy':
    // Imagens e vídeos dos criativos vêm direto do CDN do Meta (painel de anúncios);
    // a prévia oficial do anúncio é um iframe de www.facebook.com.
    "default-src 'self'; img-src 'self' data: https://*.fbcdn.net https://*.cdninstagram.com https://*.fbsbx.com https://*.facebook.com; " +
    "media-src 'self' https://*.fbcdn.net; frame-src https://www.facebook.com; style-src 'self' 'unsafe-inline'; font-src 'self'; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
};

export function responderJson(res: ServerResponse, status: number, corpo: unknown, headers: Record<string, string | string[]> = {}) {
  const texto = corpo === undefined ? '' : JSON.stringify(corpo);
  res.writeHead(status, {
    ...CABECALHOS_SEGURANCA,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(texto),
    ...headers,
  });
  res.end(texto);
}

/** Converte qualquer erro numa resposta sem vazar detalhe interno. */
export function erroParaResposta(e: unknown, correlationId: string): { status: number; corpo: unknown } {
  if (e instanceof ErroHttp) {
    return { status: e.status, corpo: { erro: e.codigo, mensagem: e.message, detalhes: e.detalhes } };
  }
  if (e instanceof ZodError) {
    return {
      status: 400,
      corpo: {
        erro: 'dados_invalidos',
        mensagem: 'Revise os campos destacados.',
        detalhes: e.issues.map((i) => ({ campo: i.path.join('.'), mensagem: i.message })),
      },
    };
  }
  // Erros do Postgres que o usuário consegue corrigir viram 4xx com texto útil.
  const pgErr = e as { code?: string; constraint?: string };
  if (pgErr?.code === '23505') {
    return { status: 409, corpo: { erro: 'duplicado', mensagem: 'Já existe um registro com esses dados.' } };
  }
  if (pgErr?.code === '23514' && pgErr.constraint === 'ganho_exige_valor_e_data') {
    return { status: 422, corpo: { erro: 'ganho_incompleto', mensagem: 'Para marcar como ganho, informe o valor fechado e a data da venda.' } };
  }
  if (pgErr?.code === '23514' && pgErr.constraint === 'perdido_exige_motivo') {
    return { status: 422, corpo: { erro: 'perda_sem_motivo', mensagem: 'Para marcar como perdido, escolha o motivo da perda.' } };
  }
  // Regras de negócio levantadas pelas funções do banco (0017): P0403/P0404/P0422.
  const porCodigo: Record<string, [number, string]> = {
    P0403: [403, 'sem_permissao'], P0404: [404, 'nao_encontrado'], P0422: [422, 'regra_de_negocio'],
  };
  const mapeado = pgErr?.code ? porCodigo[pgErr.code] : undefined;
  if (mapeado) {
    return { status: mapeado[0], corpo: { erro: mapeado[1], mensagem: (e as Error).message } };
  }
  if (pgErr?.code === '23503') {
    return { status: 422, corpo: { erro: 'referencia_invalida', mensagem: 'Um dos registros relacionados não existe nesta empresa.' } };
  }
  log.error('erro não tratado', { correlationId, erro: (e as Error)?.message, codigoPg: pgErr?.code });
  return { status: 500, corpo: { erro: 'interno', mensagem: 'Erro interno. Tente novamente.', correlationId } };
}
