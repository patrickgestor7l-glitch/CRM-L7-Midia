/**
 * Provisionamento de roles, banco e migrações.
 *
 * Roda com a conexão ADMINISTRATIVA (superusuário). É o único código que usa
 * essa credencial — o servidor da aplicação nunca a recebe.
 *
 * Roles (ARQUITETURA.md §3.1):
 *   crm_owner  NOLOGIN, BYPASSRLS. Dono do schema e das tabelas. Não faz login:
 *              ninguém conecta como ele. Só é assumido via SET ROLE nas
 *              migrações, e pelas funções SECURITY DEFINER de autenticação.
 *   crm_app    LOGIN, NOBYPASSRLS, NOSUPERUSER. A aplicação. Não é dona de
 *              nada e não é membro de crm_owner.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

export interface OpcoesProvisionamento {
  adminUrl: string;       // conexão administrativa ao banco de manutenção (ex.: /postgres)
  nomeBanco: string;      // banco da aplicação
  senhaApp: string;       // senha da role crm_app
  pastaMigracoes: string;
  log?: (msg: string) => void;
}

function urlComBanco(adminUrl: string, banco: string): string {
  const u = new URL(adminUrl);
  u.pathname = `/${banco}`;
  return u.toString();
}

export async function provisionarRolesEBanco(o: OpcoesProvisionamento): Promise<void> {
  const log = o.log ?? (() => {});
  const admin = new pg.Client({ connectionString: o.adminUrl });
  await admin.connect();
  try {
    const existe = async (role: string) =>
      (await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount === 1;

    if (!(await existe('crm_owner'))) {
      await admin.query('CREATE ROLE crm_owner NOLOGIN BYPASSRLS');
      log('role crm_owner criada');
    }
    const senha = admin.escapeLiteral(o.senhaApp);
    if (!(await existe('crm_app'))) {
      await admin.query(
        `CREATE ROLE crm_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD ${senha}`,
      );
      log('role crm_app criada');
    } else {
      // Reafirma os atributos a cada execução: se alguém tiver concedido
      // BYPASSRLS manualmente, o provisionamento desfaz.
      await admin.query(
        `ALTER ROLE crm_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD ${senha}`,
      );
    }
    // crm_app nunca pode herdar os poderes do dono.
    await admin.query('REVOKE crm_owner FROM crm_app').catch(() => {});

    const banco = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [o.nomeBanco]);
    if (banco.rowCount === 0) {
      await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(o.nomeBanco)} OWNER crm_owner TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
      log(`banco ${o.nomeBanco} criado`);
    }
    const id = admin.escapeIdentifier(o.nomeBanco);
    const cod = await admin.query('SELECT pg_encoding_to_char(encoding) AS e FROM pg_database WHERE datname = $1', [o.nomeBanco]);
    if (cod.rows[0]?.e !== 'UTF8') {
      throw new Error(`O banco ${o.nomeBanco} foi criado em ${cod.rows[0]?.e}, mas o CRM exige UTF8. Rode "npm run demo:reset" para recriá-lo.`);
    }
    await admin.query(`REVOKE ALL ON DATABASE ${id} FROM PUBLIC`);
    await admin.query(`GRANT CONNECT, TEMPORARY ON DATABASE ${id} TO crm_app`);
  } finally {
    await admin.end();
  }

  const noBanco = new pg.Client({ connectionString: urlComBanco(o.adminUrl, o.nomeBanco) });
  await noBanco.connect();
  try {
    await noBanco.query('ALTER SCHEMA public OWNER TO crm_owner');
    await noBanco.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
    await noBanco.query('GRANT USAGE ON SCHEMA public TO crm_app');
  } finally {
    await noBanco.end();
  }
}

export interface Migracao {
  versao: string;
  nome: string;
  sql: string;
  checksum: string;
}

export function lerMigracoes(pasta: string): Migracao[] {
  return readdirSync(pasta)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((f) => {
      const sql = readFileSync(join(pasta, f), 'utf8');
      return {
        versao: f.slice(0, 4),
        nome: f,
        sql,
        checksum: createHash('sha256').update(sql).digest('hex'),
      };
    });
}

/**
 * Aplica migrações pendentes, cada uma na própria transação, como crm_owner.
 *
 * Migração já aplicada cujo arquivo mudou (checksum diferente) ABORTA tudo:
 * editar uma migração aplicada faz bancos diferentes divergirem em silêncio.
 * A correção é sempre uma migração nova.
 */
export async function aplicarMigracoes(o: OpcoesProvisionamento): Promise<string[]> {
  const log = o.log ?? (() => {});
  const c = new pg.Client({ connectionString: urlComBanco(o.adminUrl, o.nomeBanco) });
  await c.connect();
  const aplicadas: string[] = [];
  try {
    await c.query('SET ROLE crm_owner');
    await c.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        versao     text PRIMARY KEY,
        nome       text NOT NULL,
        checksum   text NOT NULL,
        aplicada_em timestamptz NOT NULL DEFAULT now()
      )`);
    await c.query('REVOKE ALL ON schema_migrations FROM PUBLIC');

    const jaAplicadas = new Map(
      (await c.query<{ versao: string; checksum: string }>('SELECT versao, checksum FROM schema_migrations'))
        .rows.map((r) => [r.versao, r.checksum]),
    );

    for (const m of lerMigracoes(o.pastaMigracoes)) {
      const anterior = jaAplicadas.get(m.versao);
      if (anterior) {
        if (anterior !== m.checksum) {
          throw new Error(
            `Migração ${m.nome} já aplicada foi ALTERADA (checksum diferente). ` +
              'Não edite migrações aplicadas; crie uma nova.',
          );
        }
        continue;
      }
      await c.query('BEGIN');
      try {
        await c.query(m.sql);
        await c.query('INSERT INTO schema_migrations (versao, nome, checksum) VALUES ($1, $2, $3)', [
          m.versao,
          m.nome,
          m.checksum,
        ]);
        await c.query('COMMIT');
        aplicadas.push(m.nome);
        log(`migração aplicada: ${m.nome}`);
      } catch (e) {
        await c.query('ROLLBACK');
        throw new Error(`Falha na migração ${m.nome}: ${(e as Error).message}`);
      }
    }
  } finally {
    await c.end();
  }
  return aplicadas;
}

export async function provisionarTudo(o: OpcoesProvisionamento): Promise<string[]> {
  await provisionarRolesEBanco(o);
  return aplicarMigracoes(o);
}
