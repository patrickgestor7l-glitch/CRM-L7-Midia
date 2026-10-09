/**
 * Configuração a partir do ambiente.
 * Nenhum valor padrão para credencial: ausência é erro, não fallback silencioso.
 */
import { readFileSync } from 'node:fs';

export function carregarDotEnv(caminho = '.env'): void {
  let bruto: string;
  try {
    bruto = readFileSync(caminho, 'utf8');
  } catch {
    return;
  }
  for (const linha of bruto.split('\n')) {
    const t = linha.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i === -1) continue;
    const k = t.slice(0, i).trim();
    const v = t.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    if (!(k in process.env)) process.env[k] = v;
  }
}

export function env(nome: string): string | undefined {
  const v = process.env[nome];
  return v && v.length > 0 ? v : undefined;
}

export function envObrigatorio(nome: string): string {
  const v = env(nome);
  if (!v) throw new Error(`Variável de ambiente obrigatória ausente: ${nome}`);
  return v;
}

export function envInt(nome: string, padrao: number): number {
  const n = Number.parseInt(env(nome) ?? '', 10);
  return Number.isFinite(n) ? n : padrao;
}

export function ehProducao(): boolean {
  return env('NODE_ENV') === 'production';
}

/** Nome do banco a partir da URL de conexão. */
export function nomeDoBanco(url: string): string {
  const nome = new URL(url).pathname.replace(/^\//, '');
  if (!/^[a-z_][a-z0-9_]*$/.test(nome)) {
    throw new Error(`Nome de banco inválido na URL: "${nome}" (use minúsculas, dígitos e _)`);
  }
  return nome;
}
