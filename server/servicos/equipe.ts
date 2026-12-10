/**
 * Equipe da empresa: logins (criar, mudar papel, desativar, trocar senha).
 * Só admin. E-mail e senha vão para a tabela credencial exclusivamente pela
 * função equipe_definir_credencial (SECURITY DEFINER, migração 0017).
 */
import type { Cliente, ContextoTenant } from '../db/conexao.ts';
import { gerarHashSenha } from '../auth/senha.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import type { AcessoSuporteDTO, MembroEquipeDTO, Papel } from '../compartilhado/tipos.ts';
import { emailJaUsado } from './plataforma.ts';

export async function listarEquipe(c: Cliente, ctx: ContextoTenant): Promise<MembroEquipeDTO[]> {
  const r = await c.query<{ id: string; nome: string; email: string; papel: Papel; ativo: boolean }>(
    `SELECT id, nome, email, papel, ativo FROM usuario WHERE NOT suporte ORDER BY ativo DESC, lower(nome), id`);
  return r.rows.map((u) => ({ ...u, voce: u.id === ctx.usuarioId }));
}

export async function criarMembro(
  c: Cliente, ctx: ContextoTenant, d: { nome: string; email: string; papel: Papel; senha: string },
): Promise<MembroEquipeDTO> {
  const email = d.email.trim().toLowerCase();
  const hash = await gerarHashSenha(d.senha);
  try {
    await c.query('SAVEPOINT novo_membro');
    const r = await c.query<{ id: string }>(
      `INSERT INTO usuario (empresa_id, nome, email, papel) VALUES ($1, $2, $3, $4) RETURNING id`,
      [ctx.empresaId, d.nome.trim(), email, d.papel]);
    const id = r.rows[0]!.id;
    await c.query('SELECT equipe_definir_credencial($1, $2, $3)', [id, email, hash]);
    await c.query('RELEASE SAVEPOINT novo_membro');
    return { id, nome: d.nome.trim(), email, papel: d.papel, ativo: true, voce: false };
  } catch (e) {
    return emailJaUsado(e);
  }
}

async function garantirUmAdmin(c: Cliente): Promise<void> {
  const r = await c.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM usuario WHERE papel = 'admin' AND ativo AND NOT suporte`);
  if ((r.rows[0]?.n ?? 0) < 1) {
    throw new ErroHttp(422, 'sem_admin', 'A empresa precisa de pelo menos um administrador ativo.');
  }
}

export async function atualizarMembro(
  c: Cliente, ctx: ContextoTenant, id: string,
  d: { nome?: string; email?: string; papel?: Papel; ativo?: boolean },
): Promise<MembroEquipeDTO> {
  const atual = await c.query<{ id: string }>('SELECT id FROM usuario WHERE id = $1 AND NOT suporte', [id]);
  if (!atual.rowCount) throw naoEncontrado('Usuário não encontrado.');
  if (id === ctx.usuarioId && (d.ativo === false || (d.papel && d.papel !== 'admin'))) {
    throw new ErroHttp(422, 'proprio_acesso', 'Você não pode desativar nem rebaixar o seu próprio acesso.');
  }
  const email = d.email?.trim().toLowerCase();
  try {
    const r = await c.query<{ id: string; nome: string; email: string; papel: Papel; ativo: boolean }>(
      `UPDATE usuario SET nome = coalesce($2, nome), email = coalesce($3, email), papel = coalesce($4, papel),
              ativo = coalesce($5, ativo)
        WHERE id = $1 RETURNING id, nome, email, papel, ativo`,
      [id, d.nome?.trim() ?? null, email ?? null, d.papel ?? null, d.ativo ?? null]);
    if (email) await c.query('SELECT equipe_definir_credencial($1, $2, NULL)', [id, email]);
    await garantirUmAdmin(c);
    return { ...r.rows[0]!, voce: id === ctx.usuarioId };
  } catch (e) {
    return emailJaUsado(e);
  }
}

export async function definirSenha(c: Cliente, id: string, senha: string): Promise<void> {
  const u = await c.query<{ email: string }>('SELECT email FROM usuario WHERE id = $1 AND NOT suporte', [id]);
  if (!u.rowCount) throw naoEncontrado('Usuário não encontrado.');
  await c.query('SELECT equipe_definir_credencial($1, $2, $3)', [id, u.rows[0]!.email, await gerarHashSenha(senha)]);
}

export async function listarAcessosSuporte(c: Cliente): Promise<AcessoSuporteDTO[]> {
  const r = await c.query<{ id: string; operador_nome: string; iniciado_em: Date; encerrado_em: Date | null; expira_em: Date }>(
    `SELECT id, operador_nome, iniciado_em, encerrado_em, expira_em FROM acesso_suporte
      ORDER BY iniciado_em DESC LIMIT 20`);
  return r.rows.map((a) => ({
    id: a.id, operadorNome: a.operador_nome, iniciadoEm: a.iniciado_em.toISOString(),
    encerradoEm: a.encerrado_em?.toISOString() ?? null, expiraEm: a.expira_em.toISOString(),
  }));
}
