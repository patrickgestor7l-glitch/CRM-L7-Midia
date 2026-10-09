/**
 * Apoio dos testes de integração. Cada arquivo de teste ganha um BANCO
 * próprio no servidor descartável, provisionado pelo mesmo código de produção
 * (roles, migrações, RLS) e populado pelo mesmo seed da demonstração.
 */
import type { AddressInfo } from 'node:net';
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
  silenciarLogs(true);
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
}

export interface Cliente {
  get: (c: string) => Promise<{ status: number; corpo: any }>;
  post: (c: string, corpo?: unknown) => Promise<{ status: number; corpo: any }>;
  patch: (c: string, corpo: unknown) => Promise<{ status: number; corpo: any }>;
}

/** Sobe o servidor HTTP real, conectado como crm_app ao banco do teste. */
export async function subirApi(b: BancoTeste): Promise<ApiTeste> {
  iniciarPool(b.appUrl, 5);
  const app = criarApp({ pastaWeb: null, cookieSeguro: false, simuladorPermitido: true });
  await new Promise<void>((r) => app.listen(0, r));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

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
    };
  }

  return {
    base,
    entrar,
    fechar: async () => {
      app.closeAllConnections();
      await new Promise<void>((r) => app.close(() => r()));
      await encerrarPool();
    },
  };
}
