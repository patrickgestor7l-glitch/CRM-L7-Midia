/**
 * Acesso ao banco pela aplicação.
 *
 * A aplicação conecta SEMPRE como crm_app. Toda operação de domínio passa por
 * `comTenant`, que abre uma transação e define o contexto com set_config(...,
 * true) — o equivalente parametrizável de SET LOCAL (DEC-16). O contexto
 * expira no fim da transação; uma conexão devolvida ao pool não carrega o
 * tenant anterior. Isso é verificado contra o banco em
 * test/integracao/isolamento.test.ts, reutilizando a MESMA conexão física.
 */
import pg from 'pg';

// Datas puras (DATE) chegam como string 'YYYY-MM-DD', sem conversão de fuso.
pg.types.setTypeParser(1082, (v: string) => v);
// bigint (centavos) como number: o limite seguro (9e15 centavos) está muito
// acima de qualquer valor comercial plausível.
pg.types.setTypeParser(20, (v: string) => Number.parseInt(v, 10));

export type Cliente = pg.PoolClient;

export interface ContextoTenant {
  empresaId: string;
  usuarioId: string | null;
}

let pool: pg.Pool | null = null;

export function iniciarPool(url: string, max = 10): pg.Pool {
  pool = new pg.Pool({ connectionString: url, max, idleTimeoutMillis: 30_000 });
  pool.on('error', (e) => {
    process.stderr.write(`[pool] erro em conexão ociosa: ${e.message}\n`);
  });
  return pool;
}

export function obterPool(): pg.Pool {
  if (!pool) throw new Error('Pool não iniciado. Chame iniciarPool() antes.');
  return pool;
}

export async function encerrarPool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

/**
 * Executa `fn` dentro de uma transação com o contexto do tenant.
 *
 * O empresaId vem SEMPRE da sessão autenticada (ou da instância resolvida no
 * banco, no caso do webhook) — nunca de parâmetro da requisição (RN-SEC-11).
 */
export async function comTenant<T>(
  ctx: ContextoTenant,
  fn: (c: Cliente) => Promise<T>,
  p: pg.Pool = obterPool(),
): Promise<T> {
  const c = await p.connect();
  let destruir = false;
  try {
    await c.query('BEGIN');
    await c.query(
      `SELECT set_config('app.empresa_id', $1, true), set_config('app.usuario_id', $2, true)`,
      [ctx.empresaId, ctx.usuarioId ?? ''],
    );
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    try {
      await c.query('ROLLBACK');
    } catch {
      destruir = true; // conexão em estado incerto: descartada, não reaproveitada
    }
    throw e;
  } finally {
    if (!destruir) {
      try {
        await c.query('RESET ALL');
      } catch {
        destruir = true;
      }
    }
    c.release(destruir);
  }
}

/** Operações SEM tenant: só as funções auth_* e resolver_instancia. */
export async function semTenant<T>(fn: (c: Cliente) => Promise<T>, p: pg.Pool = obterPool()): Promise<T> {
  const c = await p.connect();
  try {
    return await fn(c);
  } finally {
    c.release();
  }
}
