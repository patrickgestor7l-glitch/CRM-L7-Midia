/**
 * Cópia TEMPORÁRIA de arquivos buscados no provedor de WhatsApp (mídia de
 * mensagem, foto de perfil).
 *
 * Decisão do produto: o CRM não acumula arquivos no servidor. Cada cópia vale
 * por um prazo curto (padrão 24 h) e é apagada sozinha; além disso o total tem
 * um teto (padrão 512 MB) — passando dele, as mais antigas saem primeiro. Se o
 * container reiniciar, a pasta pode sumir inteira sem prejuízo: o arquivo é
 * buscado de novo no provedor quando alguém pedir.
 *
 * Quem chama SEMPRE confere a permissão (RLS) antes de ler daqui: a chave é o
 * id (uuid) da mensagem/contato, que só é obtido de dentro do tenant certo.
 */
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { log } from './logger.ts';

export interface MetaArquivo {
  mime: string;
  nome: string | null;
}

export interface ConfigCache {
  pasta: string;
  validadeMs: number;
  maxBytes: number;
}

let cfg: ConfigCache = {
  pasta: process.env['MIDIA_CACHE_DIR'] || join(tmpdir(), 'crm-l7-midia'),
  validadeMs: 24 * 60 * 60 * 1000,
  maxBytes: 512 * 1024 * 1024,
};

export function configurarCache(c: Partial<ConfigCache>): void {
  cfg = { ...cfg, ...c };
}

const CHAVE_VALIDA = /^[a-z]-[0-9a-f-]{36}$/;

function caminhos(chave: string) {
  if (!CHAVE_VALIDA.test(chave)) throw new Error('chave de cache inválida');
  return { dados: join(cfg.pasta, `${chave}.bin`), meta: join(cfg.pasta, `${chave}.json`) };
}

export async function lerCache(chave: string): Promise<{ dados: Buffer; meta: MetaArquivo } | null> {
  const p = caminhos(chave);
  try {
    const s = await stat(p.dados);
    if (Date.now() - s.mtimeMs > cfg.validadeMs) {
      await apagar(chave);
      return null;
    }
    const [dados, meta] = await Promise.all([readFile(p.dados), readFile(p.meta, 'utf8')]);
    return { dados, meta: JSON.parse(meta) as MetaArquivo };
  } catch {
    return null;
  }
}

export async function gravarCache(chave: string, dados: Buffer, meta: MetaArquivo): Promise<void> {
  // Arquivo maior que um quarto do teto não vale a cópia: é servido direto.
  if (dados.length > cfg.maxBytes / 4) return;
  const p = caminhos(chave);
  try {
    await mkdir(cfg.pasta, { recursive: true });
    await writeFile(p.meta, JSON.stringify(meta));
    await writeFile(p.dados, dados);
  } catch (e) {
    log.warn('cache temporário: falha ao gravar', { erro: (e as Error).message });
  }
}

async function apagar(chave: string): Promise<void> {
  const p = caminhos(chave);
  await Promise.all([rm(p.dados, { force: true }), rm(p.meta, { force: true })]);
}

/** Apaga o que venceu e, se o total passar do teto, as cópias mais antigas. */
export async function limparCache(): Promise<{ apagados: number }> {
  let nomes: string[];
  try {
    nomes = await readdir(cfg.pasta);
  } catch {
    return { apagados: 0 };
  }
  const itens: { chave: string; bytes: number; mtime: number }[] = [];
  for (const n of nomes) {
    if (!n.endsWith('.bin')) continue;
    const chave = n.slice(0, -4);
    if (!CHAVE_VALIDA.test(chave)) continue;
    try {
      const s = await stat(join(cfg.pasta, n));
      itens.push({ chave, bytes: s.size, mtime: s.mtimeMs });
    } catch { /* sumiu no meio — ok */ }
  }
  let apagados = 0;
  const agora = Date.now();
  const vivos = [];
  for (const i of itens) {
    if (agora - i.mtime > cfg.validadeMs) { await apagar(i.chave); apagados++; } else vivos.push(i);
  }
  vivos.sort((a, b) => a.mtime - b.mtime);
  let total = vivos.reduce((s, i) => s + i.bytes, 0);
  for (const i of vivos) {
    if (total <= cfg.maxBytes) break;
    await apagar(i.chave);
    total -= i.bytes;
    apagados++;
  }
  return { apagados };
}

let faxina: ReturnType<typeof setInterval> | null = null;

/** Limpeza periódica (a cada hora). Não segura o processo vivo. */
export function iniciarLimpezaCache(intervaloMs = 60 * 60 * 1000): void {
  if (faxina) return;
  void limparCache();
  faxina = setInterval(() => void limparCache(), intervaloMs);
  faxina.unref();
}
