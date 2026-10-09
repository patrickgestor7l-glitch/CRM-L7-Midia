/**
 * Postgres embutido para desenvolvimento local.
 *
 * É um PostgreSQL 17 real (binários oficiais distribuídos via npm), não um
 * simulador. Os dados ficam em .data/postgres e persistem entre execuções.
 * Serve para rodar o CRM sem instalar Postgres nem Docker.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

export interface PostgresEmbutido {
  parar: () => Promise<void>;
  adminUrl: string;
}

export async function iniciarPostgresEmbutido(o: {
  pasta: string;
  porta: number;
  senhaAdmin: string;
  log?: (m: string) => void;
}): Promise<PostgresEmbutido> {
  const pasta = resolve(o.pasta);
  const jaInicializado = existsSync(`${pasta}/PG_VERSION`);
  mkdirSync(resolve(pasta, '..'), { recursive: true });

  const pg = new EmbeddedPostgres({
    databaseDir: pasta,
    user: 'postgres',
    password: o.senhaAdmin,
    port: o.porta,
    persistent: true,
    // Sem isto, no Windows o cluster nasce em WIN1252 e rejeita acentos e símbolos.
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    // Postgres recusa rodar como root. Em contêineres que rodam como root,
    // a biblioteca cria e usa um usuário de sistema 'postgres'.
    createPostgresUser: typeof process.getuid === 'function' && process.getuid() === 0,
    onLog: () => {},
    onError: () => {},
  });

  if (!jaInicializado) {
    o.log?.('inicializando o Postgres embutido (primeira execução)...');
    await pg.initialise();
  }
  await pg.start();
  o.log?.(`Postgres embutido no ar na porta ${o.porta}`);

  return {
    adminUrl: `postgres://postgres:${encodeURIComponent(o.senhaAdmin)}@localhost:${o.porta}/postgres`,
    parar: async () => {
      await pg.stop();
    },
  };
}
