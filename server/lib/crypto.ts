/**
 * Cifragem de credenciais e comparações seguras.
 *
 * DEC-20 (envelope encryption): cada credencial é cifrada com uma chave de
 * dados aleatória; a chave de dados é cifrada pela chave mestra. Nesta prova
 * técnica a chave mestra vem de env; em produção ela vive em secret manager
 * fora do ambiente de variáveis da aplicação. A FORMA do envelope já é a
 * definitiva — o que muda é de onde a mestra é lida.
 */

import {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHash,
  timingSafeEqual,
} from 'node:crypto';

const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;

export interface Envelope {
  v: 1;
  /** Chave de dados, cifrada pela mestra. */
  dk: string;
  dkIv: string;
  dkTag: string;
  /** Payload, cifrado pela chave de dados. */
  ct: string;
  iv: string;
  tag: string;
}

function cifrar(chave: Buffer, texto: Buffer): { ct: string; iv: string; tag: string } {
  const iv = randomBytes(IV_BYTES);
  const c = createCipheriv(ALGO, chave, iv);
  const ct = Buffer.concat([c.update(texto), c.final()]);
  return { ct: ct.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64') };
}

function decifrar(chave: Buffer, ct: string, iv: string, tag: string): Buffer {
  const d = createDecipheriv(ALGO, chave, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]);
}

export function cifrarCredencial(valor: string, chaveMestra: Buffer): string {
  if (chaveMestra.length !== 32) {
    throw new Error('Chave mestra deve ter 32 bytes (256 bits)');
  }
  const chaveDados = randomBytes(32);
  const payload = cifrar(chaveDados, Buffer.from(valor, 'utf8'));
  const dk = cifrar(chaveMestra, chaveDados);
  const env: Envelope = {
    v: 1,
    dk: dk.ct,
    dkIv: dk.iv,
    dkTag: dk.tag,
    ct: payload.ct,
    iv: payload.iv,
    tag: payload.tag,
  };
  return Buffer.from(JSON.stringify(env), 'utf8').toString('base64');
}

export function decifrarCredencial(cifrado: string, chaveMestra: Buffer): string {
  const env = JSON.parse(Buffer.from(cifrado, 'base64').toString('utf8')) as Envelope;
  if (env.v !== 1) throw new Error(`Versão de envelope não suportada: ${String(env.v)}`);
  const chaveDados = decifrar(chaveMestra, env.dk, env.dkIv, env.dkTag);
  return decifrar(chaveDados, env.ct, env.iv, env.tag).toString('utf8');
}

/** Hash para comparação de segredos. Não é armazenamento de senha de usuário. */
export function hashSegredo(v: string): string {
  return createHash('sha256').update(v, 'utf8').digest('hex');
}

/**
 * Comparação em tempo constante (RN-ARQ-31 camada 4).
 *
 * Compara os HASHES, não os valores: timingSafeEqual exige buffers de mesmo
 * tamanho, e comparar o comprimento antes já vazaria essa informação.
 */
export function comparaSegredo(fornecido: string, hashEsperado: string): boolean {
  const a = Buffer.from(hashSegredo(fornecido), 'hex');
  const b = Buffer.from(hashEsperado, 'hex');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function carregarChaveMestra(base64: string | undefined): Buffer {
  if (!base64) {
    throw new Error('MASTER_KEY_BASE64 ausente. Gere com: openssl rand -base64 32');
  }
  const b = Buffer.from(base64, 'base64');
  if (b.length !== 32) {
    throw new Error(`MASTER_KEY_BASE64 deve decodificar para 32 bytes (veio ${b.length})`);
  }
  return b;
}
