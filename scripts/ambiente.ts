/**
 * Resolve o banco a usar e prepara o ambiente local.
 *
 * - Com DATABASE_ADMIN_URL e DATABASE_URL definidos: usa esse Postgres.
 * - Sem eles: sobe o Postgres embutido em .data/postgres.
 *
 * Na primeira execução sem .env, gera um .env com senhas aleatórias. Nenhuma
 * senha fica no repositório; o .env está no .gitignore.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { carregarDotEnv, env, envInt, nomeDoBanco } from '../server/config.ts';
import { iniciarPostgresEmbutido, type PostgresEmbutido } from '../server/db/embutido.ts';

export const log = (m: string) => process.stdout.write(`  · ${m}\n`);

function gerarDotEnvSeAusente(): void {
  if (existsSync('.env')) return;
  const modelo = readFileSync('.env.example', 'utf8');
  const preenchido = modelo
    .replace(/^CRM_APP_PASSWORD=.*$/m, `CRM_APP_PASSWORD=${randomBytes(18).toString('hex')}`)
    .concat(`\n# Gerado automaticamente para o Postgres embutido\nEMBEDDED_PG_ADMIN_PASSWORD=${randomBytes(18).toString('hex')}\n`);
  writeFileSync('.env', preenchido, { mode: 0o600 });
  log('.env criado com senhas aleatórias (fica só na sua máquina)');
}

export interface Banco {
  adminUrl: string;       // banco de manutenção (postgres)
  adminUrlNoBanco: string;
  appUrl: string;
  nomeBanco: string;
  senhaApp: string;
  embutido: PostgresEmbutido | null;
}

export async function prepararBanco(): Promise<Banco> {
  const externo = Boolean(process.env['DATABASE_ADMIN_URL'] || existsSync('.env') && /^DATABASE_ADMIN_URL=.+$/m.test(readFileSync('.env', 'utf8')));
  if (!externo) gerarDotEnvSeAusente();
  carregarDotEnv();

  const senhaApp = env('CRM_APP_PASSWORD');
  if (!senhaApp) throw new Error('CRM_APP_PASSWORD ausente no .env. Gere com: openssl rand -hex 24');

  let embutido: PostgresEmbutido | null = null;
  let adminUrl = env('DATABASE_ADMIN_URL');
  let appUrl = env('DATABASE_URL');

  if (!adminUrl) {
    const porta = envInt('EMBEDDED_PG_PORT', 54329);
    const senhaAdmin = env('EMBEDDED_PG_ADMIN_PASSWORD');
    if (!senhaAdmin) throw new Error('EMBEDDED_PG_ADMIN_PASSWORD ausente no .env. Apague o .env para regenerá-lo.');
    embutido = await iniciarPostgresEmbutido({ pasta: '.data/postgres', porta, senhaAdmin, log });
    adminUrl = embutido.adminUrl;
    appUrl = `postgres://crm_app:${encodeURIComponent(senhaApp)}@localhost:${porta}/crm`;
  }
  if (!appUrl) throw new Error('DATABASE_URL ausente.');

  const nomeBanco = nomeDoBanco(appUrl);
  const u = new URL(adminUrl);
  u.pathname = `/${nomeBanco}`;
  return { adminUrl, adminUrlNoBanco: u.toString(), appUrl, nomeBanco, senhaApp, embutido };
}
