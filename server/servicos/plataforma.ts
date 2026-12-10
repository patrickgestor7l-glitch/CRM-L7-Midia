/**
 * Painel da agência: clientes (empresas) da plataforma. Tudo passa por funções
 * SECURITY DEFINER (migração 0017) que conferem, no banco, se quem pede é
 * operador da plataforma — a aplicação não decide isso sozinha.
 */
import { semTenant } from '../db/conexao.ts';
import { gerarHashSenha } from '../auth/senha.ts';
import { ErroHttp } from '../http/roteador.ts';
import type { ClienteAgenciaDTO } from '../compartilhado/tipos.ts';

function emailJaUsado(e: unknown): never {
  if ((e as { code?: string })?.code === '23505') {
    throw new ErroHttp(409, 'email_em_uso', 'Esse e-mail já tem login no CRM. Use outro e-mail.');
  }
  throw e;
}

export async function listarClientes(operadorId: string): Promise<ClienteAgenciaDTO[]> {
  const r = await semTenant((c) => c.query<{
    id: string; nome: string; bloqueada_em: Date | null; criado_em: Date; modo_demo: boolean; da_agencia: boolean;
    usuarios: number; contatos: number; ultimo_acesso: Date | null;
  }>('SELECT * FROM plataforma_listar_empresas($1)', [operadorId]));
  return r.rows.map((l) => ({
    id: l.id,
    nome: l.nome,
    bloqueado: l.bloqueada_em !== null,
    bloqueadoEm: l.bloqueada_em?.toISOString() ?? null,
    criadoEm: l.criado_em.toISOString(),
    demonstracao: l.modo_demo,
    daAgencia: l.da_agencia,
    usuarios: l.usuarios,
    contatos: l.contatos,
    ultimoAcesso: l.ultimo_acesso?.toISOString() ?? null,
  }));
}

export async function criarCliente(
  operadorId: string,
  d: { empresa: string; adminNome: string; adminEmail: string; senha: string },
): Promise<{ id: string }> {
  const hash = await gerarHashSenha(d.senha);
  try {
    const r = await semTenant((c) => c.query<{ id: string }>(
      'SELECT plataforma_criar_empresa($1, $2, $3, $4, $5) AS id',
      [operadorId, d.empresa, d.adminNome, d.adminEmail, hash]));
    return { id: r.rows[0]!.id };
  } catch (e) {
    return emailJaUsado(e);
  }
}

export async function bloquearCliente(operadorId: string, empresaId: string, bloquear: boolean): Promise<void> {
  await semTenant((c) => c.query('SELECT plataforma_bloquear_empresa($1, $2, $3)', [operadorId, empresaId, bloquear]));
}

export { emailJaUsado };

/**
 * Apaga um cliente e todos os dados dele (decisão do Patrick, 10/12/2026).
 * O banco exige que o cliente esteja bloqueado e que o nome digitado confira.
 */
export async function excluirCliente(operadorId: string, empresaId: string, confirmacao: string): Promise<void> {
  await semTenant((c) => c.query('SELECT plataforma_excluir_empresa($1, $2, $3)', [operadorId, empresaId, confirmacao]));
}
