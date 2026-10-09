/**
 * Logger com redação obrigatória.
 *
 * RN-SEC-02 / "Observabilidade mínima" do provedor: nunca registrar token,
 * admintoken, conteúdo de mensagem nem a query completa do SSE.
 *
 * A redação é aplicada no logger, não no ponto de chamada. Confiar em quem
 * chama lembrar de redigir é como confiar na interface para controle de
 * acesso — funciona até alguém esquecer uma vez.
 */

/** Chaves cujo valor nunca é logado, em qualquer profundidade. */
const CHAVES_SENSIVEIS = new Set([
  'token',
  'admintoken',
  'apikey',
  'api_key',
  'authorization',
  'senha',
  'password',
  'secret',
  'webhook_secret',
  'masterkey',
  'master_key',
  'tokencifrado',
  'token_cifrado',
  // Conteúdo de mensagem: dado pessoal, e para clínica é dado de saúde.
  'text',
  'texto',
  'body',
  'caption',
  'content',
  'sendpayload',
  'transcription',
]);

/** Identificadores de atribuição: logados truncados, nunca por inteiro. */
const CHAVES_TRUNCAR = new Set(['ctwa_clid', 'ctwaclid', 'gclid', 'fbclid', 'fbc', 'fbp']);

const REDACTED = '[REDACTED]';
const MAX_PROFUNDIDADE = 6;

export function redigir(valor: unknown, profundidade = 0): unknown {
  if (profundidade > MAX_PROFUNDIDADE) return '[DEPTH]';
  if (valor === null || valor === undefined) return valor;
  if (Array.isArray(valor)) {
    return valor.slice(0, 20).map((v) => redigir(v, profundidade + 1));
  }
  if (typeof valor === 'object') {
    const saida: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(valor as Record<string, unknown>)) {
      const chave = k.toLowerCase();
      if (CHAVES_SENSIVEIS.has(chave)) {
        saida[k] = REDACTED;
      } else if (CHAVES_TRUNCAR.has(chave)) {
        saida[k] = typeof v === 'string' ? truncarIdentificador(v) : REDACTED;
      } else {
        saida[k] = redigir(v, profundidade + 1);
      }
    }
    return saida;
  }
  return valor;
}

/** Mostra o bastante para correlacionar em log, pouco demais para reusar. */
export function truncarIdentificador(v: string): string {
  if (v.length <= 8) return `${v.slice(0, 2)}…`;
  return `${v.slice(0, 6)}…(${v.length})`;
}

/** Telefone em log: só o sufixo, para suporte conseguir casar sem expor a base. */
export function mascararTelefone(e164: string): string {
  if (e164.length <= 4) return '****';
  return `****${e164.slice(-4)}`;
}

type Nivel = 'debug' | 'info' | 'warn' | 'error';

export interface ContextoLog {
  correlationId?: string;
  empresaId?: string;
  instanciaId?: string;
  [k: string]: unknown;
}

let silencioso = false;
/** Usado nos testes para não poluir a saída. */
export function silenciarLogs(v: boolean): void {
  silencioso = v;
}

const registros: string[] = [];
/** Buffer de inspeção para os testes de redação. */
export function registrosDeTeste(): readonly string[] {
  return registros;
}
export function limparRegistrosDeTeste(): void {
  registros.length = 0;
}

function emitir(nivel: Nivel, msg: string, ctx?: ContextoLog): void {
  const linha = JSON.stringify({
    ts: new Date().toISOString(),
    nivel,
    msg,
    ...(redigir(ctx ?? {}) as Record<string, unknown>),
  });
  registros.push(linha);
  if (registros.length > 500) registros.shift();
  if (!silencioso) process.stdout.write(linha + '\n');
}

export const log = {
  debug: (m: string, c?: ContextoLog) => emitir('debug', m, c),
  info: (m: string, c?: ContextoLog) => emitir('info', m, c),
  warn: (m: string, c?: ContextoLog) => emitir('warn', m, c),
  error: (m: string, c?: ContextoLog) => emitir('error', m, c),
};
