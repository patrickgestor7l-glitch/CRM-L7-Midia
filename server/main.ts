/**
 * Entrypoint do servidor. Conecta SOMENTE com a role da aplicação (crm_app);
 * a credencial administrativa nunca chega a este processo.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { carregarDotEnv, ehProducao, env, envInt, envObrigatorio } from './config.ts';
import { iniciarPool } from './db/conexao.ts';
import { criarApp } from './app.ts';
import { log } from './lib/logger.ts';

export async function iniciarServidor(o: { porta?: number; databaseUrl?: string } = {}) {
  carregarDotEnv();
  const url = o.databaseUrl ?? envObrigatorio('DATABASE_URL');
  if (new URL(url).username !== 'crm_app') {
    throw new Error('DATABASE_URL deve usar a role crm_app. A aplicação nunca conecta como dona do banco.');
  }
  iniciarPool(url);
  const pastaWeb = resolve('web/dist');
  const app = criarApp({
    pastaWeb: existsSync(pastaWeb) ? pastaWeb : null,
    cookieSeguro: env('COOKIE_SECURE') === 'true',
    simuladorPermitido: !ehProducao(),
  });
  const porta = o.porta ?? envInt('PORT', 3000);
  await new Promise<void>((r) => app.listen(porta, r));
  log.info('CRM no ar', { porta, frontend: existsSync(pastaWeb), simulador: !ehProducao() });
  return app;
}

// pathToFileURL: comparação correta também no Windows (C:\... → file:///C:/...).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  iniciarServidor().catch((e) => {
    process.stderr.write(`Falha ao iniciar: ${(e as Error).message}\n`);
    process.exit(1);
  });
}
