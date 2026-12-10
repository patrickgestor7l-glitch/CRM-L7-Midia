/**
 * Marca do cliente: nome exibido, subtítulo, cor principal e logotipo.
 * O logo (até ~300 KB) fica no banco da própria empresa — é a "cara" do CRM,
 * não mídia de conversa (a decisão de não guardar mídia vale para o WhatsApp).
 */
import { createHash } from 'node:crypto';
import type { Cliente } from '../db/conexao.ts';
import type { MarcaDTO } from '../compartilhado/tipos.ts';
import { ErroHttp } from '../http/roteador.ts';

export const MIMES_LOGO = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'] as const;
export const LIMITE_LOGO = 300_000;

export async function obterMarca(c: Cliente): Promise<MarcaDTO> {
  const r = await c.query<{ nome_exibicao: string | null; subtitulo: string | null; cor: string | null; versao: string | null }>(
    `SELECT nome_exibicao, subtitulo, cor,
            CASE WHEN logo IS NULL THEN NULL ELSE md5(logo) END AS versao
       FROM empresa_marca WHERE empresa_id = tenant_atual()`);
  const l = r.rows[0];
  return { nome: l?.nome_exibicao ?? null, subtitulo: l?.subtitulo ?? null, cor: l?.cor ?? null, logoVersao: l?.versao?.slice(0, 12) ?? null };
}

/** Confere se os bytes são mesmo do tipo declarado (não confia no navegador). */
function conferirLogo(dados: Buffer, mime: string): void {
  const ok =
    (mime === 'image/png' && dados.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
    (mime === 'image/jpeg' && dados[0] === 0xff && dados[1] === 0xd8) ||
    (mime === 'image/webp' && dados.subarray(0, 4).toString() === 'RIFF' && dados.subarray(8, 12).toString() === 'WEBP') ||
    (mime === 'image/svg+xml' && /<svg[\s>]/i.test(dados.subarray(0, 2000).toString('utf8')));
  if (!ok) throw new ErroHttp(422, 'logo_invalido', 'O arquivo não parece ser uma imagem PNG, JPG, WEBP ou SVG.');
  if (mime === 'image/svg+xml' && /<script|on\w+\s*=|javascript:/i.test(dados.toString('utf8'))) {
    throw new ErroHttp(422, 'logo_invalido', 'Esse SVG tem código embutido. Exporte o logo como PNG.');
  }
}

export async function salvarMarca(c: Cliente, d: {
  nome: string | null; subtitulo: string | null; cor: string | null;
  /** undefined = mantém; null = remove. */
  logo?: { base64: string; mime: string } | null;
}): Promise<MarcaDTO> {
  let logo: Buffer | null | undefined;
  if (d.logo) {
    logo = Buffer.from(d.logo.base64, 'base64');
    if (logo.length > LIMITE_LOGO) throw new ErroHttp(413, 'logo_grande', 'Logo grande demais (máximo 300 KB). Reduza a imagem.');
    conferirLogo(logo, d.logo.mime);
  } else if (d.logo === null) {
    logo = null;
  }
  await c.query(
    `INSERT INTO empresa_marca (empresa_id, nome_exibicao, subtitulo, cor, logo, logo_mime)
     VALUES (tenant_atual(), $1, $2, $3, $4, $5)
     ON CONFLICT (empresa_id) DO UPDATE SET nome_exibicao = EXCLUDED.nome_exibicao, subtitulo = EXCLUDED.subtitulo,
       cor = EXCLUDED.cor, atualizado_em = now(),
       logo = CASE WHEN $6 THEN empresa_marca.logo ELSE EXCLUDED.logo END,
       logo_mime = CASE WHEN $6 THEN empresa_marca.logo_mime ELSE EXCLUDED.logo_mime END`,
    [d.nome, d.subtitulo, d.cor, logo ?? null, logo ? d.logo!.mime : null, logo === undefined]);
  return obterMarca(c);
}

export async function logoDaEmpresa(c: Cliente): Promise<{ dados: Buffer; mime: string } | null> {
  const r = await c.query<{ logo: Buffer; logo_mime: string }>(
    'SELECT logo, logo_mime FROM empresa_marca WHERE empresa_id = tenant_atual() AND logo IS NOT NULL');
  return r.rows[0] ? { dados: r.rows[0].logo, mime: r.rows[0].logo_mime } : null;
}

export const etagLogo = (dados: Buffer) => `"${createHash('sha256').update(dados).digest('hex').slice(0, 16)}"`;
