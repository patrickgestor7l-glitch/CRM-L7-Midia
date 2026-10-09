/**
 * Persistência após reinicialização: o servidor roda como PROCESSO separado,
 * é morto com SIGKILL (sem chance de "salvar ao sair") e sobe de novo.
 * O que foi gravado precisa estar lá.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { criarBancoTeste, type BancoTeste } from './ambiente.ts';

let b: BancoTeste;
before(async () => { b = await criarBancoTeste('persistencia'); });
after(async () => { await b.fechar(); });

async function portaLivre(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
  });
}

async function subirProcesso(porta: number): Promise<ChildProcess> {
  const p = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', 'server/main.ts'], {
    env: { ...process.env, DATABASE_URL: b.appUrl, PORT: String(porta), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('servidor não subiu em 15s')), 15000);
    p.stdout!.on('data', (d: Buffer) => { if (d.toString().includes('CRM no ar')) { clearTimeout(t); resolve(); } });
    p.on('exit', (c) => reject(new Error(`servidor saiu com código ${c}`)));
  });
  return p;
}

async function entrar(base: string) {
  const r = await fetch(`${base}/api/sessao`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'bruno@aurora.demo', senha: 'demo1234' }),
  });
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  return (metodo: string, c: string, corpo?: unknown) => fetch(`${base}${c}`, {
    method: metodo,
    headers: { cookie, ...(corpo ? { 'Content-Type': 'application/json' } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  }).then(async (x) => ({ status: x.status, corpo: (await x.json().catch(() => null)) as any }));
}

test('dados gravados sobrevivem a um SIGKILL do servidor', async () => {
  const porta = await portaLivre();
  const base = `http://127.0.0.1:${porta}`;

  let servidor = await subirProcesso(porta);
  let chamar = await entrar(base);
  const lead = await chamar('POST', '/api/leads', { nome: 'Persistência Teste', telefone: '(41) 95555-4444', valorEstimadoCents: 99900 });
  assert.equal(lead.status, 201);
  const funil = (await chamar('GET', '/api/funil')).corpo;
  await chamar('PATCH', `/api/oportunidades/${lead.corpo.oportunidade.id}`, { etapaId: funil.etapas[3].id });
  await chamar('POST', `/api/conversas/${lead.corpo.conversaId}/mensagens`, { texto: 'Registro antes do reinício', notaInterna: true });

  servidor.kill('SIGKILL');
  await new Promise((r) => servidor.on('exit', r));

  servidor = await subirProcesso(porta);
  try {
    chamar = await entrar(base);
    const op = await chamar('GET', `/api/oportunidades/${lead.corpo.oportunidade.id}`);
    assert.equal(op.status, 200);
    assert.equal(op.corpo.etapaNome, 'Proposta', 'a mudança de etapa persistiu');
    assert.equal(op.corpo.valorEstimadoCents, 99900);
    const cv = await chamar('GET', `/api/conversas/${lead.corpo.conversaId}`);
    assert.ok(cv.corpo.mensagens.some((m: any) => m.texto === 'Registro antes do reinício' && m.notaInterna));
    const busca = await chamar('GET', '/api/contatos?busca=persist');
    assert.equal(busca.corpo.length, 1);
  } finally {
    servidor.kill('SIGTERM');
  }
});

test('o servidor recusa subir conectado como superusuário', async () => {
  const p = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', 'server/main.ts'], {
    env: { ...process.env, DATABASE_URL: b.adminUrl, PORT: String(await portaLivre()) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let erro = '';
  p.stderr!.on('data', (d: Buffer) => { erro += d.toString(); });
  const codigo = await new Promise((r) => p.on('exit', r));
  assert.notEqual(codigo, 0);
  assert.match(erro, /crm_app/);
});
