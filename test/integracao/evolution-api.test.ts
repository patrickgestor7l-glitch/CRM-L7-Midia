/**
 * Testes de integração do provedor Evolution API v2 (a do `evoapicloud/evolution-api`).
 *
 * Um mock HTTP simula a API no formato confirmado no código-fonte do projeto:
 * rotas com o NOME da instância no caminho, `connect` devolvendo `base64`,
 * `connectionState` com `instance.state`, `sendText` devolvendo `key.id`, e
 * webhooks `messages.upsert` / `messages.update` / `connection.update`.
 *
 * ATENÇÃO: mock confirma a LÓGICA do CRM — não a conexão com uma Evolution API real.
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
let nome = '';
let token = '';
let criacao: Record<string, any> = {};
let estado = 'close';
let qrPronto = true;
let envios: Array<{ nome: string; apikey: string; number: string; text: string }> = [];
let apagadas: string[] = [];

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
    const partes = url.pathname.split('/'); // ['', 'instance', 'connect', NOME]
    const rota = partes[1]; const alvo = partes[3];

    const global = apikey === CHAVE_GLOBAL;
    const dono = nome !== '' && apikey === token;

    if (m === 'POST' && url.pathname === '/instance/create') {
      if (!global) return responder(res, 401, { status: 401, error: 'Unauthorized' });
      nome = json['instanceName']; token = json['token']; criacao = json;
      return responder(res, 201, { instance: { instanceName: nome, instanceId: 'x', status: 'close' }, hash: token });
    }
    if (m === 'GET' && url.pathname === '/instance/fetchInstances') {
      if (!global) return responder(res, 401, { error: 'Unauthorized' });
      return responder(res, 200, [{ name: nome, ownerJid: estado === 'open' ? '5511999887766@s.whatsapp.net' : null }]);
    }
    if (m === 'DELETE' && url.pathname.startsWith('/instance/delete/')) {
      if (!global) return responder(res, 401, { error: 'Unauthorized' });
      apagadas.push(alvo!); return responder(res, 200, { status: 'SUCCESS' });
    }
    if (!(global || dono) || alvo !== nome) return responder(res, 401, { error: 'Unauthorized' });

    if (m === 'GET' && rota === 'instance' && url.pathname.startsWith('/instance/connect/')) {
      return responder(res, 200, qrPronto ? { pairingCode: null, code: '2@abc', base64: QR, count: 1 } : { count: 0 });
    }
    if (m === 'GET' && url.pathname.startsWith('/instance/connectionState/')) {
      return responder(res, 200, { instance: { instanceName: nome, state: estado } });
    }
    if (m === 'POST' && url.pathname.startsWith('/message/sendText/')) {
      envios.push({ nome: alvo!, apikey, number: json['number'], text: json['text'] });
      return responder(res, 201, { key: { remoteJid: `${json['number']}@s.whatsapp.net`, fromMe: true, id: `EVAPI${envios.length}` }, status: 'PENDING' });
    }
    responder(res, 404, { error: 'not_found' });
  });
  await new Promise<void>((r) => mock.listen(0, r));
  mockUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;

  b = await criarBancoTeste('evolution_api');
  api = await subirApi(b);
  api.opcoes.evolutionApi = { serverUrl: mockUrl, apiKey: CHAVE_GLOBAL };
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

/** Webhook como a Evolution API manda: token no cabeçalho configurado na criação. */
function postWebhook(corpo: unknown, tokenCabecalho: string | null = token) {
  const caminho = new URL(criacao['webhook'].url).pathname;
  const headers: Record<string, string> = {};
  if (tokenCabecalho !== null) headers['x-crm-token'] = tokenCabecalho;
  return fetch(`${api.base}${caminho}`, { method: 'POST', headers, body: JSON.stringify(corpo) });
}

const upsert = (id: string, texto: string, key: Record<string, unknown> = {}) => ({
  event: 'messages.upsert', instance: nome, apikey: null,
  data: {
    key: { remoteJid: '5511988776655@s.whatsapp.net', fromMe: false, id, ...key },
    pushName: 'Cliente EvoApi', message: { conversation: texto }, messageType: 'conversation',
    messageTimestamp: 1796900000,
  },
});

describe('provedor Evolution API', () => {
  let instanciaId = '';
  let conversaId = '';

  test('conectar cria a instância já com o webhook e devolve o QR', async () => {
    const r = await aurora.post('/api/whatsapp/conectar', { nome: 'Clínica Aurora' });
    assert.equal(r.status, 201, JSON.stringify(r.corpo));
    assert.equal(r.corpo.provedor, 'evolution_api');
    assert.equal(r.corpo.qrcode, QR);
    assert.equal(r.corpo.statusConexao, 'conectando');
    instanciaId = r.corpo.id;
    assert.match(nome, /^crm-clinica-aurora-[0-9a-f]{6}$/);
    assert.equal(r.corpo.provedorInstanciaId, nome, 'o nome é o identificador nas rotas da Evolution API');
    assert.equal(criacao['integration'], 'WHATSAPP-BAILEYS');
    assert.equal(criacao['groupsIgnore'], true);
    assert.deepEqual(criacao['webhook'].events, ['MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'CONNECTION_UPDATE']);
    assert.equal(criacao['webhook'].headers['x-crm-token'], token);
    assert.match(criacao['webhook'].url, new RegExp(`/webhooks/whatsapp/${instanciaId}/`));
    assert.ok(!JSON.stringify(r.corpo).includes(token), 'a resposta ao frontend nunca carrega o token');
  });

  test('status lê connectionState e o número via fetchInstances', async () => {
    let r = await aurora.get('/api/whatsapp/status');
    assert.equal(r.corpo.statusConexao, 'desconectado');
    estado = 'open';
    r = await aurora.get('/api/whatsapp/status');
    assert.equal(r.corpo.statusConexao, 'conectado');
    assert.equal(r.corpo.numero, '5511999887766');
  });

  test('webhook sem o cabeçalho ou com cabeçalho errado é rejeitado', async () => {
    assert.equal((await postWebhook(upsert('X1', 'oi'), null)).status, 403);
    assert.equal((await postWebhook(upsert('X1', 'oi'), 'errado')).status, 403);
  });

  test('mensagem recebida é ingerida e nada sensível vai para webhook_payload', async () => {
    const r = await postWebhook(upsert('EVIN1', 'Quero agendar uma limpeza de pele'));
    assert.equal(r.status, 200);
    const msg = await esperar(async () => (await b.admin.query(
      `SELECT m.texto, m.direcao, m.conversa_id, m.timestamp_provedor, ct.telefone_e164, ct.nome
         FROM mensagem m JOIN conversa cv ON cv.id = m.conversa_id JOIN contato ct ON ct.id = cv.contato_id
        WHERE m.provedor_id = 'EVIN1'`)).rows[0]);
    assert.equal(msg.texto, 'Quero agendar uma limpeza de pele');
    assert.equal(msg.direcao, 'entrada');
    assert.equal(msg.telefone_e164, '+5511988776655');
    assert.equal(msg.nome, 'Cliente EvoApi');
    assert.equal(new Date(msg.timestamp_provedor).getTime(), 1796900000 * 1000, 'segundos viram milissegundos');
    conversaId = msg.conversa_id;

    const payloads = await b.admin.query(`SELECT payload_sanitizado::text AS p FROM webhook_payload WHERE instancia_id = $1`, [instanciaId]);
    for (const l of payloads.rows) {
      assert.ok(!l.p.includes(token));
      assert.ok(!l.p.includes('Quero agendar'));
    }
  });

  test('mensagem de grupo e status@broadcast são ignorados', async () => {
    await postWebhook(upsert('EVGRP', 'spam', { remoteJid: '120363000@g.us' }));
    await postWebhook(upsert('EVBC', 'status', { remoteJid: 'status@broadcast' }));
    await new Promise((r) => setTimeout(r, 250));
    const n = await b.admin.query(`SELECT count(*)::int AS n FROM mensagem WHERE provedor_id IN ('EVGRP', 'EVBC')`);
    assert.equal(n.rows[0].n, 0);
  });

  test('resposta sai pela Evolution API; o eco do webhook não duplica; READ atualiza o status', async () => {
    const r = await aurora.post(`/api/conversas/${conversaId}/mensagens`, { texto: 'Claro! Qual dia fica bom?', notaInterna: false });
    assert.equal(r.status, 201);
    const res = await despacharPendentes({ evolutionApi: api.opcoes.evolutionApi }, CHAVE_MESTRA_TESTE);
    assert.equal(res.enviados, 1);
    assert.equal(envios.length, 1);
    assert.equal(envios[0]!.nome, nome, 'o nome da instância vai no caminho');
    assert.equal(envios[0]!.apikey, token, 'envia com o token da instância, não com a chave global');
    assert.equal(envios[0]!.number, '5511988776655');

    // A Evolution API ecoa a mensagem enviada como messages.upsert fromMe — não pode duplicar.
    await postWebhook(upsert('EVAPI1', 'Claro! Qual dia fica bom?', { fromMe: true }));
    await new Promise((r2) => setTimeout(r2, 250));
    const saidas = await b.admin.query(`SELECT count(*)::int AS n FROM mensagem WHERE conversa_id = $1 AND direcao = 'saida'`, [conversaId]);
    assert.equal(saidas.rows[0].n, 1, 'eco da própria mensagem não vira segunda mensagem');

    await postWebhook({ event: 'messages.update', instance: nome, data: { keyId: 'EVAPI1', remoteJid: '5511988776655@s.whatsapp.net', fromMe: true, status: 'READ' } });
    const lida = await esperar(async () => {
      const q = await b.admin.query(`SELECT status FROM mensagem WHERE provedor_message_id = 'EVAPI1'`);
      return q.rows[0]?.status === 'Read' ? q.rows[0] : null;
    });
    assert.equal(lida.status, 'Read');
  });

  test('connection.update close marca a instância como desconectada', async () => {
    await postWebhook({ event: 'connection.update', instance: nome, data: { instance: nome, state: 'close', statusReason: 401 } });
    const l = await esperar(async () => {
      const q = await b.admin.query(`SELECT status_conexao FROM instancia_whatsapp WHERE id = $1`, [instanciaId]);
      return q.rows[0]?.status_conexao === 'desconectado' ? q.rows[0] : null;
    });
    assert.equal(l.status_conexao, 'desconectado');
  });

  test('reconectar pede novo QR sem criar outra instância; QR demorando devolve null', async () => {
    let r = await aurora.post('/api/whatsapp/reconectar');
    assert.equal(r.corpo.qrcode, QR);
    qrPronto = false;
    r = await aurora.post('/api/whatsapp/reconectar');
    assert.equal(r.corpo.qrcode, null);
    qrPronto = true;
  });

  test('desconectar apaga a instância no servidor e desativa localmente', async () => {
    const r = await aurora.post('/api/whatsapp/desconectar');
    assert.equal(r.status, 204);
    assert.deepEqual(apagadas, [nome]);
    const q = await b.admin.query(`SELECT estado FROM instancia_whatsapp WHERE id = $1`, [instanciaId]);
    assert.equal(q.rows[0].estado, 'desativada');
  });
});
