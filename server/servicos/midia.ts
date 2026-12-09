/**
 * Mídia das conversas (imagem, áudio, vídeo, documento) e foto de perfil.
 *
 * Decisão do produto: o CRM NÃO guarda os arquivos. Guarda a referência da
 * mensagem no provedor e busca o arquivo na hora em que alguém abre a conversa,
 * com uma cópia temporária (lib/cache-temporario.ts) que se apaga sozinha.
 *
 * Cada operação tem duas fases: (1) dentro do tenant, confere a permissão (RLS)
 * e lê a referência + credencial; (2) FORA da transação, fala com o provedor —
 * uma transferência lenta não pode segurar uma conexão do banco.
 */
import { comTenant, type ContextoTenant } from '../db/conexao.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import { decifrarCredencial } from '../lib/crypto.ts';
import { gravarCache, lerCache } from '../lib/cache-temporario.ts';
import { log } from '../lib/logger.ts';
import {
  baixarMidiaProvedor, ehProvedorReal, fotoPerfilProvedor, provedorConfigurado,
  type ConfigProvedores, type Provedor,
} from './provedores.ts';

/** Teto de um arquivo enviado pelo CRM (o WhatsApp aceita ~16 MB em mídia). */
export const LIMITE_ENVIO_BYTES = 16 * 1024 * 1024;
/** Teto de um arquivo aberto pelo CRM; acima disso, abra no celular. */
export const LIMITE_ABRIR_BYTES = 64 * 1024 * 1024;
/** Foto de perfil: o endereço do WhatsApp é reconferido depois deste prazo. */
const VALIDADE_FOTO_MS = 24 * 60 * 60 * 1000;

export interface Arquivo {
  dados: Buffer;
  mime: string;
  nome: string | null;
}

const MIME_VALIDO = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i;

/** Só o tipo base, validado (sem parâmetros como `; codecs=opus`). */
export function mimeBase(mime: string | null | undefined): string | null {
  const b = (mime ?? '').split(';')[0]!.trim().toLowerCase();
  return MIME_VALIDO.test(b) ? b : null;
}

/** Tipos que o navegador pode exibir com segurança dentro do CRM. O resto vira download. */
const EXIBIVEIS = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif',
  'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/webm', 'audio/wav', 'audio/x-wav', 'audio/amr',
  'video/mp4', 'video/webm', 'video/3gpp', 'video/quicktime',
]);

export function exibivel(mime: string): boolean {
  return EXIBIVEIS.has(mime);
}

interface Credencial {
  provedor: Provedor;
  token: string;
  provedorInstanciaId: string;
}

function credencial(
  l: { provedor: string; token_cifrado: string | null; provedor_instancia_id: string },
  cfgs: ConfigProvedores,
  chaveMestra: Buffer | undefined,
): Credencial | null {
  if (!ehProvedorReal(l.provedor) || !provedorConfigurado(cfgs, l.provedor) || !l.token_cifrado || !chaveMestra) return null;
  return { provedor: l.provedor, token: decifrarCredencial(l.token_cifrado, chaveMestra), provedorInstanciaId: l.provedor_instancia_id };
}

const indisponivel = () =>
  new ErroHttp(410, 'midia_indisponivel', 'Este arquivo não está mais disponível no WhatsApp. Ele continua no celular conectado.');

// ───────────────────────── Mídia de mensagem ─────────────────────────

export async function arquivoDaMensagem(
  ctx: ContextoTenant, mensagemId: string, cfgs: ConfigProvedores, chaveMestra: Buffer | undefined,
): Promise<Arquivo> {
  // Fase 1 — permissão (RLS) e referência.
  const info = await comTenant(ctx, async (db) => {
    const r = await db.query<{
      midia_tipo: string | null; midia_mime: string | null; midia_nome: string | null; midia_bytes: string | null;
      midia_ref: Record<string, unknown> | null; provedor: string; token_cifrado: string | null;
      provedor_instancia_id: string; anexo: Buffer | null;
    }>(
      `SELECT m.midia_tipo, m.midia_mime, m.midia_nome, m.midia_bytes, m.midia_ref,
              i.provedor, i.token_cifrado, i.provedor_instancia_id, a.conteudo AS anexo
         FROM mensagem m
         JOIN conversa cv ON cv.id = m.conversa_id
         JOIN instancia_whatsapp i ON i.id = cv.instancia_id
         LEFT JOIN mensagem_anexo_envio a ON a.mensagem_id = m.id
        WHERE m.id = $1`,
      [mensagemId],
    );
    return r.rows[0] ?? null;
  });
  if (!info || !info.midia_tipo) throw naoEncontrado('Arquivo não encontrado.');

  const nome = info.midia_nome;
  // Ainda na fila de envio: o arquivo está aqui mesmo, até sair.
  if (info.anexo) return { dados: info.anexo, mime: mimeBase(info.midia_mime) ?? 'application/octet-stream', nome };

  const chave = `m-${mensagemId}`;
  const copia = await lerCache(chave);
  if (copia) return { dados: copia.dados, mime: copia.meta.mime, nome: copia.meta.nome };

  if (!info.midia_ref) throw indisponivel();
  if (info.midia_bytes && Number(info.midia_bytes) > LIMITE_ABRIR_BYTES) {
    throw new ErroHttp(413, 'midia_grande', 'Arquivo grande demais para abrir pelo CRM. Abra pelo celular.');
  }
  const cred = credencial(info, cfgs, chaveMestra);
  if (!cred) throw indisponivel();

  // Fase 2 — busca no provedor, fora da transação.
  let baixado;
  try {
    baixado = await baixarMidiaProvedor(cred.provedor, cfgs, cred, info.midia_ref);
  } catch (e) {
    log.warn('mídia: não foi possível buscar no provedor', { erro: (e as Error).name });
    throw indisponivel();
  }
  if (baixado.dados.length > LIMITE_ABRIR_BYTES) {
    throw new ErroHttp(413, 'midia_grande', 'Arquivo grande demais para abrir pelo CRM. Abra pelo celular.');
  }
  const arquivo: Arquivo = {
    dados: baixado.dados,
    mime: mimeBase(info.midia_mime) ?? mimeBase(baixado.mime) ?? 'application/octet-stream',
    nome: nome ?? baixado.nome,
  };
  await gravarCache(chave, arquivo.dados, { mime: arquivo.mime, nome: arquivo.nome });
  return arquivo;
}

export async function miniaturaDaMensagem(ctx: ContextoTenant, mensagemId: string): Promise<Buffer> {
  const r = await comTenant(ctx, (db) =>
    db.query<{ midia_miniatura: Buffer | null }>('SELECT midia_miniatura FROM mensagem WHERE id = $1', [mensagemId]));
  const mini = r.rows[0]?.midia_miniatura;
  if (!mini) throw naoEncontrado('Sem miniatura.');
  return mini;
}

// ───────────────────────── Foto de perfil ─────────────────────────

/** Só baixa foto de servidores do próprio WhatsApp (o endereço vem do provedor). */
function hostDeFotoPermitido(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname.endsWith('.whatsapp.net') || u.hostname.endsWith('.fbcdn.net'));
  } catch {
    return false;
  }
}

async function baixarFoto(url: string): Promise<Buffer | null> {
  if (!hostDeFotoPermitido(url)) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
    if (!r.ok) return null;
    const dados = Buffer.from(await r.arrayBuffer());
    return dados.length > 0 && dados.length <= 2 * 1024 * 1024 ? dados : null;
  } catch {
    return null;
  }
}

/**
 * Foto de perfil do contato. Guarda só o ENDEREÇO informado pelo provedor (e
 * quando foi conferido); a imagem fica apenas na cópia temporária. Contato que
 * esconde a foto devolve 404 — a tela mostra as iniciais.
 */
export async function fotoDoContato(
  ctx: ContextoTenant, contatoId: string, cfgs: ConfigProvedores, chaveMestra: Buffer | undefined,
  o: { buscarFoto?: (url: string) => Promise<Buffer | null> } = {},
): Promise<Arquivo> {
  const semFoto = () => naoEncontrado('Contato sem foto de perfil.');
  const chave = `f-${contatoId}`;

  const info = await comTenant(ctx, async (db) => {
    const ct = await db.query<{ telefone_e164: string; url: string | null; verificado_em: Date | null }>(
      `SELECT c.telefone_e164, f.url, f.verificado_em
         FROM contato c LEFT JOIN contato_foto f ON f.contato_id = c.id
        WHERE c.id = $1`,
      [contatoId],
    );
    const inst = await db.query<{ provedor: string; token_cifrado: string | null; provedor_instancia_id: string }>(
      `SELECT provedor, token_cifrado, provedor_instancia_id FROM instancia_whatsapp
        WHERE provedor IN ('uazapi', 'evolution_go', 'evolution_api') AND estado = 'ativa' AND status_conexao = 'conectado'
        ORDER BY criado_em DESC LIMIT 1`,
    );
    return ct.rows[0] ? { ...ct.rows[0], inst: inst.rows[0] ?? null } : null;
  });
  if (!info) throw naoEncontrado('Contato não encontrado.');

  const copia = await lerCache(chave);
  if (copia) return { dados: copia.dados, mime: copia.meta.mime, nome: null };

  const recente = info.verificado_em && Date.now() - info.verificado_em.getTime() < VALIDADE_FOTO_MS;
  if (recente && !info.url) throw semFoto();

  const baixar = o.buscarFoto ?? baixarFoto;
  let dados = recente && info.url ? await baixar(info.url) : null;

  if (!dados) {
    // Endereço vencido ou nunca conferido: pergunta ao provedor.
    const cred = info.inst ? credencial(info.inst, cfgs, chaveMestra) : null;
    if (!cred) throw semFoto();
    let url: string | null = null;
    try {
      url = await fotoPerfilProvedor(cred.provedor, cfgs, cred, info.telefone_e164.replace(/^\+/, ''));
    } catch {
      throw semFoto(); // provedor fora do ar: tenta de novo numa próxima vez
    }
    await comTenant(ctx, (db) =>
      db.query(
        `INSERT INTO contato_foto (empresa_id, contato_id, url, verificado_em)
         VALUES (tenant_atual(), $1, $2, now())
         ON CONFLICT (contato_id) DO UPDATE SET url = EXCLUDED.url, verificado_em = now()`,
        [contatoId, url],
      ));
    dados = url ? await baixar(url) : null;
  }
  if (!dados) throw semFoto();
  await gravarCache(chave, dados, { mime: 'image/jpeg', nome: null });
  return { dados, mime: 'image/jpeg', nome: null };
}
