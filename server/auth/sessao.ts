/**
 * Sessões opacas: um token aleatório vai no cookie; no banco fica só o sha256.
 * Credencial e sessão são acessíveis exclusivamente pelas funções auth_*
 * (SECURITY DEFINER) — a role da aplicação não tem privilégio nas tabelas.
 */
import { createHash, randomBytes } from 'node:crypto';
import { semTenant } from '../db/conexao.ts';
import { verificarContraFantasma, verificarSenha } from './senha.ts';

export const COOKIE_SESSAO = 'crm_sessao';
export const DURACAO_SESSAO_MS = 12 * 60 * 60 * 1000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function autenticar(email: string, senha: string): Promise<{ token: string; usuarioId: string; empresaId: string } | null> {
  const r = await semTenant((c) =>
    c.query<{ usuario_id: string; empresa_id: string; senha_hash: string }>(
      'SELECT * FROM auth_buscar_credencial($1)',
      [email],
    ),
  );
  const linha = r.rows[0];
  if (!linha) {
    await verificarContraFantasma(senha); // tempo constante entre e-mail existente e inexistente
    return null;
  }
  if (!(await verificarSenha(senha, linha.senha_hash))) return null;

  const token = randomBytes(32).toString('base64url');
  await semTenant((c) =>
    c.query('SELECT auth_criar_sessao($1, $2, $3)', [
      hashToken(token),
      linha.usuario_id,
      new Date(Date.now() + DURACAO_SESSAO_MS),
    ]),
  );
  return { token, usuarioId: linha.usuario_id, empresaId: linha.empresa_id };
}

export async function validarSessao(token: string | undefined): Promise<{ usuarioId: string; empresaId: string; tokenHash: string } | null> {
  if (!token || token.length > 200) return null;
  const tokenHash = hashToken(token);
  const r = await semTenant((c) =>
    c.query<{ usuario_id: string; empresa_id: string }>('SELECT * FROM auth_validar_sessao($1)', [tokenHash]),
  );
  const l = r.rows[0];
  return l ? { usuarioId: l.usuario_id, empresaId: l.empresa_id, tokenHash } : null;
}

export async function encerrarSessao(tokenHash: string): Promise<void> {
  await semTenant((c) => c.query('SELECT auth_encerrar_sessao($1)', [tokenHash]));
}

export function cookieSessao(token: string, seguro: boolean): string {
  return [
    `${COOKIE_SESSAO}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(DURACAO_SESSAO_MS / 1000)}`,
    ...(seguro ? ['Secure'] : []),
  ].join('; ');
}

export function cookieExpirado(seguro: boolean): string {
  return [`${COOKIE_SESSAO}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0', ...(seguro ? ['Secure'] : [])].join('; ');
}
