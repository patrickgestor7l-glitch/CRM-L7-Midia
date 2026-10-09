/**
 * npm run test:integracao
 *
 * Sobe um Postgres REAL e descartável (diretório temporário, porta própria),
 * roda os testes de integração contra ele e apaga tudo ao final. Nunca toca o
 * banco de desenvolvimento (.data/postgres).
 *
 * Com TEST_DATABASE_ADMIN_URL definido, usa esse servidor em vez do embutido
 * (útil em CI com um Postgres de serviço).
 */
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { iniciarPostgresEmbutido } from '../server/db/embutido.ts';

async function portaLivre(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
}

const pasta = `.data/teste-${randomBytes(4).toString('hex')}`;
let adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
let parar: (() => Promise<void>) | null = null;

if (!adminUrl) {
  process.stdout.write('  · subindo Postgres descartável para os testes...\n');
  const pg = await iniciarPostgresEmbutido({ pasta, porta: await portaLivre(), senhaAdmin: randomBytes(12).toString('hex') });
  adminUrl = pg.adminUrl;
  parar = pg.parar;
}

const arquivos = process.argv.slice(2).length ? process.argv.slice(2) : ['test/integracao/*.test.ts'];
const filho = spawn(
  process.execPath,
  ['--experimental-strip-types', '--no-warnings', '--test', '--test-concurrency=1', ...arquivos],
  {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, TEST_ADMIN_URL: adminUrl, TEST_APP_PASSWORD: randomBytes(12).toString('hex'), NODE_ENV: 'test' },
  },
);
const codigo: number = await new Promise((r) => filho.on('exit', (c) => r(c ?? 1)));

if (parar) {
  await parar();
  rmSync(pasta, { recursive: true, force: true });
}
process.exit(codigo);
