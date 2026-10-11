/**
 * Testes de integração do fluxo self-service WhatsApp.
 *
 * Um mock HTTP server simula a Uazapi:
 *   - POST /instance/create → cria instância
 *   - POST /instance/connect → retorna QR code
 *   - GET  /instance/status  → retorna status
 *   - POST /instance/disconnect → desconecta
 *   - POST /webhook → configura webhook
 *
 * Em vez de subir dois servidores HTTP (um sem uazapi e outro com),
 * usamos um único e mutamos o campo opcoes.uazapi em runtime —
 * registrarRotas captura `o` por referência, então a mudança propaga.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { criarBancoTeste, subirApi, CHAVE_MESTRA_TESTE, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

let b: BancoTeste;
let api: ApiTeste;
let aurora: Cliente;      // admin
let atendente: Cliente;   // não-admin (Bruno)
let mockUazapi: ReturnType<typeof createServer>;
let mockUrl: string;

// Estado interno do mock
let instanciaCriada = false;
let instanciaConectada = false;
let webhookConfigurado = false;
let contadorInstancias = 0;

function lerCorpo(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let d = '';
    req.on('data', (c: Buffer) => { d += c.toString(); });
    req.on('end', () => resolve(d));
  });
}

function responder(res: ServerResponse, status: number, corpo: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(corpo));
}

before(async () => {
  // 1. Subir mock Uazapi
  mockUazapi = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const metodo = req.method ?? 'GET';
    const _corpo = await lerCorpo(req);

    // POST /instance/create
    if (metodo === 'POST' && url.pathname === '/instance/create') {
      const token = req.headers['admintoken'];
      if (token !== 'mock-admin-token') return responder(res, 401, { error: 'unauthorized' });
      instanciaCriada = true;
      contadorInstancias++;
      const instId = `mock-inst-${String(contadorInstancias).padStart(3, '0')}`;
      return responder(res, 200, {
        instance: { id: instId, name: 'teste', status: 'disconnected' },
        token: `mock-instance-token-${contadorInstancias}`,
      });
    }

    // POST /instance/connect
    if (metodo === 'POST' && url.pathname === '/instance/connect') {
      instanciaConectada = true;
      return responder(res, 200, {
        connected: false,
        loggedIn: false,
        jid: null,
        instance: {
          id: 'mock-inst-001',
          name: 'teste',
          status: 'connecting',
          qrcode: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        },
      });
    }

    // GET /instance/status
    if (metodo === 'GET' && url.pathname === '/instance/status') {
      return responder(res, 200, {
        connected: instanciaConectada,
        loggedIn: instanciaConectada,
        jid: instanciaConectada ? { user: '5511999887766', server: 's.whatsapp.net' } : null,
        instance: {
          id: 'mock-inst-001',
          name: 'teste',
          status: instanciaConectada ? 'connected' : 'disconnected',
          owner: instanciaConectada ? '5511999887766' : undefined,
        },
      });
    }

    // POST /instance/disconnect
    if (metodo === 'POST' && url.pathname === '/instance/disconnect') {
      instanciaConectada = false;
      return responder(res, 200, { ok: true });
    }

    // POST /webhook
    if (metodo === 'POST' && url.pathname === '/webhook') {
      webhookConfigurado = true;
      return responder(res, 200, { ok: true });
    }

    responder(res, 404, { error: 'not_found' });
  });
  await new Promise<void>((r) => mockUazapi.listen(0, r));
  mockUrl = `http://127.0.0.1:${(mockUazapi.address() as AddressInfo).port}`;

  // 2. Subir banco e API (sem uazapi por padrão)
  b = await criarBancoTeste('whatsapp_ss');
  api = await subirApi(b);

  aurora = await api.entrar('patricia@aurora.demo');
  atendente = await api.entrar('bruno@aurora.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
  mockUazapi.closeAllConnections();
  await new Promise<void>((r) => mockUazapi.close(() => r()));
});

describe('whatsapp self-service', () => {
  test('status sem instância retorna null', async () => {
    const r = await aurora.get('/api/whatsapp/status');
    assert.equal(r.status, 200);
    assert.equal(r.corpo, null);
  });

  test('atendente não pode conectar (403)', async () => {
    const r = await atendente.post('/api/whatsapp/conectar', { nome: 'Teste' });
    assert.equal(r.status, 403);
    assert.equal(r.corpo.erro, 'sem_permissao');
  });

  test('atendente não pode desconectar (403)', async () => {
    const r = await atendente.post('/api/whatsapp/desconectar');
    assert.equal(r.status, 403);
  });

  test('atendente não pode reconectar (403)', async () => {
    const r = await atendente.post('/api/whatsapp/reconectar');
    assert.equal(r.status, 403);
  });

  test('conectar sem config uazapi retorna 500', async () => {
    const r = await aurora.post('/api/whatsapp/conectar', { nome: 'Teste' });
    assert.equal(r.status, 500);
    assert.equal(r.corpo.erro, 'configuracao_ausente');
  });
});

describe('whatsapp self-service com mock uazapi', () => {
  before(() => {
    // Injetar configuração da Uazapi no servidor já existente.
    // opcoes é capturado por referência em registrarRotas — a mutação propaga.
    api.opcoes.uazapi = { serverUrl: mockUrl, adminToken: 'mock-admin-token' };
    api.opcoes.chaveMestra = CHAVE_MESTRA_TESTE;
  });

  after(() => {
    // Limpar para não afetar outros testes
    api.opcoes.uazapi = undefined;
    api.opcoes.chaveMestra = undefined;
  });

  test('fluxo completo: conectar → status → desconectar', async () => {
    // 1. Conectar
    const r1 = await aurora.post('/api/whatsapp/conectar', { nome: 'WhatsApp Vendas' });
    assert.equal(r1.status, 201, `esperado 201, recebeu ${r1.status}: ${JSON.stringify(r1.corpo)}`);
    assert.ok(r1.corpo.id, 'deve retornar id da instância');
    assert.equal(r1.corpo.statusConexao, 'conectando');
    assert.ok(r1.corpo.qrcode, 'deve retornar qrcode');
    assert.equal(r1.corpo.webhookConfigurado, true);

    // Mock deve ter sido chamado
    assert.ok(instanciaCriada, 'mock: instância criada');
    assert.ok(webhookConfigurado, 'mock: webhook configurado');

    // 2. Status (deve sincronizar com o mock)
    const r2 = await aurora.get('/api/whatsapp/status');
    assert.equal(r2.status, 200);
    assert.ok(r2.corpo, 'deve retornar a instância');
    assert.equal(r2.corpo.nome, 'WhatsApp Vendas');
    // O mock retorna connected porque instanciaConectada=true (do /instance/connect)
    assert.equal(r2.corpo.statusConexao, 'conectado');

    // 3. Desconectar
    const r3 = await aurora.post('/api/whatsapp/desconectar');
    assert.equal(r3.status, 204);

    // 4. Status após desconectar
    const r4 = await aurora.get('/api/whatsapp/status');
    assert.equal(r4.status, 200);
    assert.equal(r4.corpo, null, 'instância desativada = null');
  });

  test('não permite criar segunda instância ativa', async () => {
    // Resetar mock
    instanciaCriada = false;
    instanciaConectada = false;
    webhookConfigurado = false;

    // Garantir que não há instância ativa (o teste anterior desconectou)
    const statusAntes = await aurora.get('/api/whatsapp/status');
    assert.equal(statusAntes.corpo, null, `deve começar sem instância ativa, mas encontrou: ${JSON.stringify(statusAntes.corpo)}`);

    const r1 = await aurora.post('/api/whatsapp/conectar', { nome: 'Segunda' });
    assert.equal(r1.status, 201, `esperado 201, recebeu ${r1.status}: ${JSON.stringify(r1.corpo)}`);

    // Tentar criar outra
    const r2 = await aurora.post('/api/whatsapp/conectar', { nome: 'Terceira' });
    assert.equal(r2.status, 409);
    assert.equal(r2.corpo.erro, 'instancia_ja_existe');

    // Limpar
    await aurora.post('/api/whatsapp/desconectar');
  });
});
