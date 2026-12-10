/**
 * npm run demo        → sobe banco, aplica migrações, popula a demonstração
 *                       (se vazia) e inicia o CRM em http://localhost:3000
 * npm run demo:reset  → o mesmo, apagando antes TODOS os dados do banco local
 */
import pg from 'pg';
import { provisionarTudo } from '../server/db/provisionamento.ts';
import { iniciarServidor } from '../server/main.ts';
import { encerrarPool } from '../server/db/conexao.ts';
import { ehProducao, envInt } from '../server/config.ts';
import { popularDemo, SENHA_DEMO, USUARIOS_DEMO } from '../seed/demo.ts';
import { log, prepararBanco } from './ambiente.ts';

if (ehProducao()) {
  process.stderr.write('npm run demo é só para desenvolvimento (NODE_ENV=production detectado).\n');
  process.exit(1);
}

process.stdout.write('\nCRM L7 — ambiente de demonstração\n\n');
const banco = await prepararBanco();

if (process.argv.includes('--reset')) {
  const admin = new pg.Client({ connectionString: banco.adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(banco.nomeBanco)} WITH (FORCE)`);
  await admin.end();
  log(`banco ${banco.nomeBanco} apagado (reset)`);
}

await provisionarTudo({
  adminUrl: banco.adminUrl,
  nomeBanco: banco.nomeBanco,
  senhaApp: banco.senhaApp,
  pastaMigracoes: 'db/migrations',
  log,
});
await popularDemo(banco.adminUrlNoBanco, log);

const porta = envInt('PORT', 3000);
const servidor = await iniciarServidor({ porta, databaseUrl: banco.appUrl });

process.stdout.write(`
  Pronto. Abra http://localhost:${porta}

  Logins de demonstração (senha: ${SENHA_DEMO})
    ${USUARIOS_DEMO.aurora.map((u) => `${u.email.padEnd(24)} ${u.nome} — Clínica Aurora`).join('\n    ')}
    ${USUARIOS_DEMO.horizonte.map((u) => `${u.email.padEnd(24)} ${u.nome} — Loja Horizonte`).join('\n    ')}
    ${USUARIOS_DEMO.agencia.map((u) => `${u.email.padEnd(24)} ${u.nome} — a agência (painel Clientes)`).join('\n    ')}

  Ctrl+C para encerrar. Os dados ficam salvos em .data/postgres.

`);

let encerrando = false;
async function encerrar() {
  if (encerrando) return;
  encerrando = true;
  process.stdout.write('\n  encerrando...\n');
  servidor.close();
  await encerrarPool();
  if (banco.embutido) await banco.embutido.parar();
  process.exit(0);
}
process.on('SIGINT', encerrar);
process.on('SIGTERM', encerrar);
