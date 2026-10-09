/**
 * Hash de senha com scrypt (node:crypto), sem dependência externa.
 * Formato: scrypt$N$r$p$salt_b64$hash_b64 — os parâmetros viajam com o hash,
 * então endurecê-los no futuro não invalida senhas existentes.
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';

const N = 16384;
const R = 8;
const P = 1;
const TAMANHO = 64;

function scrypt(senha: string, salt: Buffer, tamanho: number, opcoes: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(senha, salt, tamanho, opcoes, (err, chave) => (err ? reject(err) : resolve(chave)));
  });
}

export async function gerarHashSenha(senha: string): Promise<string> {
  if (senha.length < 8) throw new Error('Senha deve ter ao menos 8 caracteres');
  const salt = randomBytes(16);
  const hash = await scrypt(senha, salt, TAMANHO, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verificarSenha(senha: string, armazenado: string): Promise<boolean> {
  const partes = armazenado.split('$');
  if (partes.length !== 6 || partes[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = partes as [string, string, string, string, string, string];
  const esperado = Buffer.from(hashB64, 'base64');
  const obtido = await scrypt(senha, Buffer.from(saltB64, 'base64'), esperado.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return obtido.length === esperado.length && timingSafeEqual(obtido, esperado);
}

/**
 * Hash fixo usado quando o e-mail não existe, para que o tempo de resposta do
 * login não revele quais e-mails estão cadastrados.
 */
let hashFantasma: string | null = null;
export async function verificarContraFantasma(senha: string): Promise<void> {
  hashFantasma ??= await gerarHashSenha('senha-fantasma-que-nunca-confere');
  await verificarSenha(senha, hashFantasma);
}
