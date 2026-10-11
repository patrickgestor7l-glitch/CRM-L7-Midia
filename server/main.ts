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
import { carregarChaveMestra } from './lib/crypto.ts';
import { iniciarWorkerEnvio } from './servicos/envio.ts';
import { log } from './lib/logger.ts';

export async function iniciarServidor(o: { porta?: number; databaseUrl?: string } = {}) {
  carregarDotEnv();
  const url = o.databaseUrl ?? envObrigatorio('DATABASE_URL');
  if (new URL(url).username !== 'crm_app') {
    throw new Error('DATABASE_URL deve usar a role crm_app. A aplicação nunca conecta como dona do banco.');
  }
  iniciarPool(url);
  const pastaWeb = resolve('web/dist');
  // Chave mestra: obrigatória apenas quando o operador cadastrar instâncias reais.
  // Em dev sem instâncias reais, a ausência é tolerada (o cadastro retorna 500).
  const chaveMestraB64 = env('MASTER_KEY_BASE64');
  const chaveMestra = chaveMestraB64 ? carregarChaveMestra(chaveMestraB64) : undefined;
  const baseUrl = env('BASE_URL');

  // Uazapi: configuração opcional. Se ausente, o fluxo self-service retorna 500
  // com mensagem clara — a API legada de cadastro manual continua funcionando.
  const uazapiServerUrl = env('UAZAPI_SERVER_URL');
  const uazapiAdminToken = env('UAZAPI_ADMIN_TOKEN');
  const uazapi = uazapiServerUrl && uazapiAdminToken
    ? { serverUrl: uazapiServerUrl, adminToken: uazapiAdminToken }
    : undefined;

  const app = criarApp({
    pastaWeb: existsSync(pastaWeb) ? pastaWeb : null,
    cookieSeguro: env('COOKIE_SECURE') === 'true',
    simuladorPermitido: !ehProducao(),
    chaveMestra,
    baseUrl,
    uazapi,
  });
  // Worker de envio real: só liga quando há Uazapi + chave mestra configuradas.
  // Sem isso, o CRM continua funcionando em modo simulado (nada sai pelo WhatsApp).
  if (uazapi && chaveMestra) {
    iniciarWorkerEnvio(uazapi, chaveMestra);
  }

  const porta = o.porta ?? envInt('PORT', 3000);
  await new Promise<void>((r) => app.listen(porta, r));
  log.info('CRM no ar', { porta, frontend: existsSync(pastaWeb), simulador: !ehProducao(), envioReal: Boolean(uazapi && chaveMestra) });
  return app;
}

// pathToFileURL: comparação correta também no Windows (C:\... → file:///C:/...).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  iniciarServidor().catch((e) => {
    process.stderr.write(`Falha ao iniciar: ${(e as Error).message}\n`);
    process.exit(1);
  });
}
