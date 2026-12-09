/**
 * Testes de integração do provedor Evolution Go (alternativa à Uazapi).
 *
 * Um mock HTTP simula a API da Evolution Go no formato confirmado no código-fonte
 * do projeto (envelope { message, data }, status com `Connected`/`LoggedIn`,
 * webhook com `event`/`data`/`instanceToken`). Confirma, contra Postgres real:
 *   - conectar cria a instância com provedor 'evolution_go' e devolve o QR;
 *   - o webhook de mensagem é autenticado pelo `instanceToken`, ingerido pelo
 *     mesmo pipeline e NÃO grava o token em webhook_payload;
 *   - o envio real usa /send/text com o token da instância e o recibo "Read"
 *     correlaciona pelo ID devolvido;
 *   - desconectar apaga a instância no servidor.
 *
 * ATENÇÃO: mock confirma a LÓGICA do CRM — não a conexão com uma Evolution Go real.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { despacharPendentes } from '../../server/servicos/envio.ts';
import { criarBancoTeste, subirApi, CHAVE_MESTRA_TESTE, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

const CHAVE_GLOBAL = 'mock-global-key';
const QR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let b: BancoTeste;
let api: ApiTeste;
let aurora: Cliente;
let mock: ReturnType<typeof createServer>;
let mockUrl: string;

// Estado do mock
let tokenInstancia = '';
let nomeCriado = '';
let webhookUrl = '';
let subscribe: unknown = null;
let conectado = false;
let envios: Array<{ apikey: string; number: string; text: string }> = [];
let removidas: string[] = [];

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
  mock = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const m = req.method ?? 'GET';
    const apikey = String(req.headers['apikey'] ?? '');
    const corpo = await lerCorpo(req);
    const json = corpo ? JSON.parse(corpo) as Record<string, any> : {};

    if (m === 'POST' && url.pathname === '/instance/create') {
      if (apikey !== CHAVE_GLOBAL) return responder(res, 401, { error: 'not authorized' });
      tokenInstancia = json['token']; nomeCriado = json['name'];
      return responder(res, 200, { message: 'success', data: { id: json['instanceId'], name: json['name'], token: json['token'] } });
    }
    // Rotas da instância: autenticadas pelo token dela.
    if (url.pathname.startsWith('/instance/info/') || url.pathname.startsWith('/instance/delete/')) {
      if (apikey !== CHAVE_GLOBAL) return responder(res, 401, { error: 'not authorized' });
    } else if (apikey !== tokenInstancia) {
      return responder(res, 401, { error: 'not authorized' });
    }
    if (m === 'POST' && url.pathname === '/instance/connect') {
      webhookUrl = json['webhookUrl']; subscribe = json['subscribe'];
      return responder(res, 200, { message: 'success', data: { jid: '', webhookUrl } });
    }
    if (m === 'GET' && url.pathname === '/instance/qr') {
      // O código-fonte devolve a imagem em `qrcode` (a doc diz o contrário).
      return responder(res, 200, { message: 'success', data: { qrcode: QR, code: '2@abc' } });
    }
    if (m === 'GET' && url.pathname === '/instance/status') {
      return responder(res, 200, { message: 'success', data: { Connected: conectado, LoggedIn: conectado, Name: 'Aurora' } });
    }
    if (m === 'GET' && url.pathname.startsWith('/instance/info/')) {
      return responder(res, 200, { message: 'success', data: { jid: '5511999887766:12@s.whatsapp.net', connected: conectado } });
    }
    if (m === 'POST' && url.pathname === '/send/text') {
      envios.push({ apikey, number: json['number'], text: json['text'] });
      return responder(res, 200, { message: 'success', data: { Info: { ID: `3EBMOCK${envios.length}` }, Message: {} } });
    }
    if (m === 'DELETE' && url.pathname === '/instance/logout') { removidas.push('logout'); return responder(res, 200, { message: 'success' }); }
    if (m === 'DELETE' && url.pathname.startsWith('/instance/delete/')) { removidas.push('delete'); return responder(res, 200, { message: 'success' }); }
    responder(res, 404, { error: 'not_found' });
  });
  await new Promise<void>((r) => mock.listen(0, r));
  mockUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;

  b = await criarBancoTeste('evolution_go');
  api = await subirApi(b);
  api.opcoes.evolutionGo = { serverUrl: mockUrl, apiKey: CHAVE_GLOBAL };
  aurora = await api.entrar('patricia@aurora.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
  mock.closeAllConnections();
  await new Promise<void>((r) => mock.close(() => r()));
});

async function esperar<T>(fn: () => Promise<T | null | undefined>, ms = 3000): Promise<T> {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timeout esperando condição');
}

function postWebhook(corpo: unknown) {
  const caminho = new URL(webhookUrl).pathname;
  return fetch(`${api.base}${caminho}`, { method: 'POST', body: JSON.stringify(corpo) });
}

const mensagem = (id: string, texto: string, extra: Record<string, unknown> = {}) => ({
  event: 'Message',
  instanceToken: tokenInstancia,
  instanceId: 'x', instanceName: 'y',
  data: {
    Info: { ID: id, Chat: '5511988776655@s.whatsapp.net', Sender: '5511988776655@s.whatsapp.net',
            IsFromMe: false, IsGroup: false, PushName: 'Cliente Evo', Timestamp: '2026-12-10T12:00:00Z', ...extra },
    Message: { conversation: texto },
  },
});

describe('provedor Evolution Go', () => {
  let instanciaId = '';
  let conversaId = '';

  test('conectar cria a instância na Evolution Go e devolve o QR', async () => {
    const r = await aurora.post('/api/whatsapp/conectar', { nome: 'Clínica Aurora' });
    assert.equal(r.status, 201);
    assert.equal(r.corpo.provedor, 'evolution_go');
    assert.equal(r.corpo.qrcode, QR);
    assert.equal(r.corpo.statusConexao, 'conectando');
    instanciaId = r.corpo.id;
    assert.match(nomeCriado, /^crm-clinica-aurora-[0-9a-f]{6}$/, 'nome único no servidor, sem acentos');
    assert.ok(tokenInstancia.length >= 24, 'o token da instância é gerado pelo CRM');
    assert.deepEqual(subscribe, ['MESSAGE', 'READ_RECEIPT', 'CONNECTION']);
    assert.match(webhookUrl, new RegExp(`/webhooks/whatsapp/${instanciaId}/`));
    // A resposta ao frontend nunca carrega o token.
    assert.ok(!JSON.stringify(r.corpo).includes(tokenInstancia));
  });

  test('status lê Connected/LoggedIn e o número via /instance/info', async () => {
    let r = await aurora.get('/api/whatsapp/status');
    assert.equal(r.corpo.statusConexao, 'desconectado');
    conectado = true;
    r = await aurora.get('/api/whatsapp/status');
    assert.equal(r.corpo.statusConexao, 'conectado');
    assert.equal(r.corpo.numero, '5511999887766');
  });

  test('webhook com instanceToken errado é rejeitado (403)', async () => {
    const corpo = mensagem('3EBX', 'oi');
    corpo.instanceToken = 'token-errado';
    const r = await postWebhook(corpo);
    assert.equal(r.status, 403);
  });

  test('mensagem recebida é ingerida e o token não é gravado', async () => {
    const r = await postWebhook(mensagem('3EBIN1', 'Quero agendar uma limpeza de pele'));
    assert.equal(r.status, 200);
    const msg = await esperar(async () => (await b.admin.query(
      `SELECT m.texto, m.direcao, m.conversa_id, ct.telefone_e164, ct.nome
         FROM mensagem m JOIN conversa cv ON cv.id = m.conversa_id JOIN contato ct ON ct.id = cv.contato_id
        WHERE m.provedor_id = '3EBIN1'`)).rows[0]);
    assert.equal(msg.texto, 'Quero agendar uma limpeza de pele');
    assert.equal(msg.direcao, 'entrada');
    assert.equal(msg.telefone_e164, '+5511988776655');
    assert.equal(msg.nome, 'Cliente Evo');
    conversaId = msg.conversa_id;

    const payloads = await b.admin.query(`SELECT payload_sanitizado::text AS p FROM webhook_payload WHERE instancia_id = $1`, [instanciaId]);
    assert.ok(payloads.rows.length > 0);
    for (const l of payloads.rows) {
      assert.ok(!l.p.includes(tokenInstancia), 'token da instância nunca vai para webhook_payload');
      assert.ok(!l.p.includes('Quero agendar'), 'texto da mensagem não vai para webhook_payload');
    }
  });

  test('mensagem duplicada (retry do webhook) não duplica', async () => {
    await postWebhook(mensagem('3EBIN1', 'Quero agendar uma limpeza de pele'));
    await new Promise((r) => setTimeout(r, 200));
    const n = await b.admin.query(`SELECT count(*)::int AS n FROM mensagem WHERE provedor_id = '3EBIN1'`);
    assert.equal(n.rows[0].n, 1);
  });

  test('mensagem de grupo é ignorada', async () => {
    await postWebhook(mensagem('3EBGRP', 'spam', { Chat: '120363000@g.us', IsGroup: true }));
    await new Promise((r) => setTimeout(r, 200));
    const n = await b.admin.query(`SELECT count(*)::int AS n FROM mensagem WHERE provedor_id = '3EBGRP'`);
    assert.equal(n.rows[0].n, 0);
  });

  test('resposta do atendente sai pela Evolution Go e o recibo Read atualiza o status', async () => {
    const r = await aurora.post(`/api/conversas/${conversaId}/mensagens`, { texto: 'Claro! Qual dia fica bom?', notaInterna: false });
    assert.equal(r.status, 201);
    const res = await despacharPendentes({ evolutionGo: api.opcoes.evolutionGo }, CHAVE_MESTRA_TESTE);
    assert.equal(res.enviados, 1);
    assert.equal(envios.length, 1);
    assert.equal(envios[0]!.apikey, tokenInstancia, 'envia com o token da instância, não com a chave global');
    assert.equal(envios[0]!.number, '5511988776655');
    assert.equal(envios[0]!.text, 'Claro! Qual dia fica bom?');

    const gravada = await b.admin.query(`SELECT envio_estado, provedor_message_id, status FROM mensagem WHERE direcao = 'saida' AND conversa_id = $1`, [conversaId]);
    assert.equal(gravada.rows[0].envio_estado, 'enviado');
    assert.equal(gravada.rows[0].provedor_message_id, '3EBMOCK1');

    await postWebhook({
      event: 'Receipt', state: 'Read', instanceToken: tokenInstancia,
      data: { Chat: '5511988776655@s.whatsapp.net', MessageIDs: ['3EBMOCK1'], IsGroup: false, Type: 'read' },
    });
    const lida = await esperar(async () => {
      const q = await b.admin.query(`SELECT status FROM mensagem WHERE provedor_message_id = '3EBMOCK1'`);
      return q.rows[0]?.status === 'Read' ? q.rows[0] : null;
    });
    assert.equal(lida.status, 'Read');
  });

  test('evento Disconnected marca a instância como desconectada', async () => {
    await postWebhook({ event: 'Disconnected', instanceToken: tokenInstancia, data: {} });
    const l = await esperar(async () => {
      const q = await b.admin.query(`SELECT status_conexao FROM instancia_whatsapp WHERE id = $1`, [instanciaId]);
      return q.rows[0]?.status_conexao === 'desconectado' ? q.rows[0] : null;
    });
    assert.equal(l.status_conexao, 'desconectado');
  });

  test('desconectar faz logout, apaga a instância no servidor e desativa localmente', async () => {
    const r = await aurora.post('/api/whatsapp/desconectar');
    assert.equal(r.status, 204);
    assert.deepEqual(removidas, ['logout', 'delete']);
    const q = await b.admin.query(`SELECT estado FROM instancia_whatsapp WHERE id = $1`, [instanciaId]);
    assert.equal(q.rows[0].estado, 'desativada');
  });
});
