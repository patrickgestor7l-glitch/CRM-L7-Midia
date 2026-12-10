/**
 * Apoio dos testes de integração. Cada arquivo de teste ganha um BANCO
 * próprio no servidor descartável, provisionado pelo mesmo código de produção
 * (roles, migrações, RLS) e populado pelo mesmo seed da demonstração.
 */
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { provisionarTudo } from '../../server/db/provisionamento.ts';
import { encerrarPool, iniciarPool } from '../../server/db/conexao.ts';
import { criarApp } from '../../server/app.ts';
import { popularDemo, SENHA_DEMO } from '../../seed/demo.ts';
import { silenciarLogs } from '../../server/lib/logger.ts';

export interface BancoTeste {
  adminUrl: string;       // superusuário, banco do teste
  appUrl: string;         // crm_app, banco do teste
  admin: pg.Client;       // conexão administrativa aberta (para conferências)
  ids: { aurora: string; horizonte: string };
  fechar: () => Promise<void>;
}

export async function criarBancoTeste(nome: string): Promise<BancoTeste> {
  silenciarLogs(process.env.DEBUG_TESTES !== "1");
  const base = process.env['TEST_ADMIN_URL'];
  const senha = process.env['TEST_APP_PASSWORD'];
  if (!base || !senha) throw new Error('Rode via `npm run test:integracao` (TEST_ADMIN_URL ausente).');
  const banco = `teste_${nome}`;

  const manut = new pg.Client({ connectionString: base });
  await manut.connect();
  await manut.query(`DROP DATABASE IF EXISTS ${banco} WITH (FORCE)`);
  await manut.end();

  await provisionarTudo({ adminUrl: base, nomeBanco: banco, senhaApp: senha, pastaMigracoes: 'db/migrations' });
  const u = new URL(base);
  u.pathname = `/${banco}`;
  const adminUrl = u.toString();
  await popularDemo(adminUrl);

  const appUrlObj = new URL(base);
  appUrlObj.username = 'crm_app';
  appUrlObj.password = senha;
  appUrlObj.pathname = `/${banco}`;

  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const e = await admin.query<{ id: string; nome: string }>('SELECT id, nome FROM empresa');
  const id = (prefixo: string) => e.rows.find((r) => r.nome.startsWith(prefixo))!.id;

  return {
    adminUrl,
    appUrl: appUrlObj.toString(),
    admin,
    ids: { aurora: id('Clínica Aurora'), horizonte: id('Loja Horizonte') },
    fechar: async () => { await admin.end(); },
  };
}

export interface ApiTeste {
  base: string;
  entrar: (email: string) => Promise<Cliente>;
  fechar: () => Promise<void>;
  /** Opções capturadas por referência — mutar injecta config em runtime. */
  opcoes: {
    uazapi?: { serverUrl: string; adminToken: string };
    evolutionGo?: { serverUrl: string; apiKey: string };
    evolutionApi?: { serverUrl: string; apiKey: string };
    provedorPadrao?: 'uazapi' | 'evolution_go' | 'evolution_api';
    buscarFoto?: (url: string) => Promise<Buffer | null>;
    meta?: { graphUrl: string; versao: string };
    google?: import('../../server/servicos/google-agenda.ts').ConfigGoogle | null;
    chaveMestra?: Buffer;
    baseUrl: string;
  };
}

export interface Cliente {
  get: (c: string) => Promise<{ status: number; corpo: any }>;
  post: (c: string, corpo?: unknown) => Promise<{ status: number; corpo: any }>;
  patch: (c: string, corpo: unknown) => Promise<{ status: number; corpo: any }>;
  /** GET de arquivo (resposta binária). */
  arquivo: (c: string) => Promise<{ status: number; headers: Headers; dados: Buffer }>;
  /** POST que responde arquivo (ex.: exportação CSV). */
  postArquivo: (c: string, corpo: unknown) => Promise<{ status: number; headers: Headers; dados: Buffer }>;
}

/** Chave mestra de teste (32 bytes aleatórios, gerada por execução). */
export const CHAVE_MESTRA_TESTE = randomBytes(32);

/** Sobe o servidor HTTP real, conectado como crm_app ao banco do teste. */
export async function subirApi(b: BancoTeste): Promise<ApiTeste> {
  iniciarPool(b.appUrl, 5);
  // baseUrl será o endereço real do servidor — usado apenas para montar a URL
  // do webhook na resposta de cadastro de instância. Precisamos da porta real.
  // Usamos um truque: criamos com porta 0, pegamos a porta, e a baseUrl é
  // construída a partir dela. A baseUrl é usada apenas em cadastrarInstancia,
  // que é chamada pelo handler — nesse ponto a porta já está definida.
  const opcoes = {
    pastaWeb: null as string | null,
    cookieSeguro: false,
    simuladorPermitido: true,
    chaveMestra: CHAVE_MESTRA_TESTE,
    baseUrl: '', // será preenchido logo após listen
    uazapi: undefined as { serverUrl: string; adminToken: string } | undefined,
    evolutionGo: undefined as { serverUrl: string; apiKey: string } | undefined,
    evolutionApi: undefined as { serverUrl: string; apiKey: string } | undefined,
    provedorPadrao: undefined as 'uazapi' | 'evolution_go' | 'evolution_api' | undefined,
    buscarFoto: undefined as ((url: string) => Promise<Buffer | null>) | undefined,
    meta: undefined as { graphUrl: string; versao: string } | undefined,
    google: null as import('../../server/servicos/google-agenda.ts').ConfigGoogle | null,
  };
  const app = criarApp(opcoes);
  await new Promise<void>((r) => app.listen(0, r));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  // Agora que sabemos a porta, ajustamos a baseUrl. Como OpcoesRotas é passado
  // por referência para registrarRotas, que captura o objeto, a mutação
  // propaga. Verificamos se isso funciona pelo teste de cadastro de instância.
  opcoes.baseUrl = base;

  async function entrar(email: string): Promise<Cliente> {
    const r = await fetch(`${base}/api/sessao`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, senha: SENHA_DEMO }),
    });
    if (r.status !== 204) throw new Error(`login falhou para ${email}: ${r.status}`);
    const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
    const chamar = async (metodo: string, c: string, corpo?: unknown) => {
      const resp = await fetch(`${base}${c}`, {
        method: metodo,
        headers: { cookie, ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
      });
      const t = await resp.text();
      return { status: resp.status, corpo: t ? JSON.parse(t) : null };
    };
    return {
      get: (c) => chamar('GET', c),
      post: (c, corpo = {}) => chamar('POST', c, corpo),
      patch: (c, corpo) => chamar('PATCH', c, corpo),
      arquivo: async (c) => {
        const resp = await fetch(`${base}${c}`, { headers: { cookie } });
        return { status: resp.status, headers: resp.headers, dados: Buffer.from(await resp.arrayBuffer()) };
      },
      postArquivo: async (c, corpo) => {
        const resp = await fetch(`${base}${c}`, {
          method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
        });
        return { status: resp.status, headers: resp.headers, dados: Buffer.from(await resp.arrayBuffer()) };
      },
    };
  }

  return {
    base,
    entrar,
    opcoes,
    fechar: async () => {
      app.closeAllConnections();
      await new Promise<void>((r) => app.close(() => r()));
      await encerrarPool();
    },
  };
}
