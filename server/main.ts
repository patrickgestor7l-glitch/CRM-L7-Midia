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
import { iniciarLimpezaCache } from './lib/cache-temporario.ts';
import { iniciarWorkerProgramados } from './servicos/programados.ts';
import { iniciarWorkerConversoes } from './servicos/conversoes-meta.ts';
import { iniciarWorkerAutomacoes } from './servicos/automacoes.ts';
import { configGoogleDoAmbiente, iniciarWorkerGoogleAgenda } from './servicos/google-agenda.ts';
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

  // Uazapi: configuração opcional. Se nenhum provedor estiver configurado, o fluxo
  // self-service retorna 500 com mensagem clara — a API legada de cadastro manual continua funcionando.
  const uazapiServerUrl = env('UAZAPI_SERVER_URL');
  const uazapiAdminToken = env('UAZAPI_ADMIN_TOKEN');
  const uazapi = uazapiServerUrl && uazapiAdminToken
    ? { serverUrl: uazapiServerUrl, adminToken: uazapiAdminToken }
    : undefined;

  // Evolution Go e Evolution API: alternativas opcionais à Uazapi. Quando mais de um
  // está configurado, WHATSAPP_PROVEDOR escolhe qual usar nas NOVAS conexões
  // (instâncias já criadas continuam no provedor delas).
  const evoUrl = env('EVOLUTION_GO_SERVER_URL');
  const evoKey = env('EVOLUTION_GO_API_KEY');
  const evolutionGo = evoUrl && evoKey ? { serverUrl: evoUrl, apiKey: evoKey } : undefined;
  const evoApiUrl = env('EVOLUTION_API_SERVER_URL');
  const evoApiKey = env('EVOLUTION_API_KEY');
  const evolutionApi = evoApiUrl && evoApiKey ? { serverUrl: evoApiUrl, apiKey: evoApiKey } : undefined;
  const escolhido = env('WHATSAPP_PROVEDOR');
  const configurados = { uazapi, evolution_go: evolutionGo, evolution_api: evolutionApi } as const;
  if (escolhido && !(escolhido in configurados)) {
    throw new Error('WHATSAPP_PROVEDOR deve ser "uazapi", "evolution_go" ou "evolution_api".');
  }
  if (escolhido && !configurados[escolhido as keyof typeof configurados]) {
    throw new Error(`WHATSAPP_PROVEDOR=${escolhido} exige as variáveis de conexão desse provedor (veja .env.example).`);
  }
  const provedorPadrao = escolhido as 'uazapi' | 'evolution_go' | 'evolution_api' | undefined || undefined;

  // Google Agenda: só aparece com GOOGLE_CLIENT_ID/SECRET + BASE_URL configurados.
  const google = configGoogleDoAmbiente(env, baseUrl);

  const app = criarApp({
    pastaWeb: existsSync(pastaWeb) ? pastaWeb : null,
    cookieSeguro: env('COOKIE_SECURE') === 'true',
    simuladorPermitido: !ehProducao(),
    chaveMestra,
    baseUrl,
    uazapi,
    evolutionGo,
    evolutionApi,
    provedorPadrao,
    google,
  });
  // Worker de envio real: só liga quando há algum provedor + chave mestra configurados.
  // Sem isso, o CRM continua funcionando em modo simulado (nada sai pelo WhatsApp).
  const envioReal = Boolean((uazapi || evolutionGo || evolutionApi) && chaveMestra);
  if (envioReal && chaveMestra) {
    iniciarWorkerEnvio({ uazapi, evolutionGo, evolutionApi, padrao: provedorPadrao }, chaveMestra);
  }

  // Mensagens agendadas e envio em massa: sempre ligado (no demo viram mensagens
  // simuladas; sem WhatsApp conectado numa empresa real, esperam o número voltar).
  iniciarWorkerProgramados(envioReal);
  // Automações (lembrete, follow-up, pós-venda...): só disparam para empresas que ligaram alguma.
  iniciarWorkerAutomacoes();
  // Atividades → Google Agenda de quem conectou a conta.
  if (google && chaveMestra) iniciarWorkerGoogleAgenda(google, chaveMestra, baseUrl);

  // Vendas ganhas → Meta (Conversions API), para empresas que ligaram a integração.
  if (chaveMestra) iniciarWorkerConversoes(chaveMestra);

  // Cópias temporárias de mídia/foto: apaga as vencidas a cada hora (o CRM não acumula arquivos).
  iniciarLimpezaCache();

  const porta = o.porta ?? envInt('PORT', 3000);
  await new Promise<void>((r) => app.listen(porta, r));
  log.info('CRM no ar', { porta, frontend: existsSync(pastaWeb), simulador: !ehProducao(), envioReal, provedores: Object.entries(configurados).filter(([, v]) => v).map(([k]) => k) });
  return app;
}

// pathToFileURL: comparação correta também no Windows (C:\... → file:///C:/...).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  iniciarServidor().catch((e) => {
    process.stderr.write(`Falha ao iniciar: ${(e as Error).message}\n`);
    process.exit(1);
  });
}
