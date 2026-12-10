/**
 * Iniciar conversa com um número que nunca mandou mensagem.
 *
 * ATENÇÃO: a Evolution API aqui é um mock — confirma a LÓGICA do CRM, não a
 * conexão com uma Evolution API real.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { despacharPendentes } from '../../server/servicos/envio.ts';
import { criarBancoTeste, subirApi, CHAVE_MESTRA_TESTE, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

const CHAVE_GLOBAL = 'mock-global-key';

let b: BancoTeste;
let api: ApiTeste;
let admin: Cliente;
let atendente: Cliente;
let mock: ReturnType<typeof createServer>;
let nome = '';
let token = '';
let criacao: Record<string, any> = {};
let estado = 'connecting';
const textos: Array<{ number: string; text: string }> = [];

function lerCorpo(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const partes: Buffer[] = [];
    req.on('data', (c: Buffer) => partes.push(c));
    req.on('end', () => resolve(Buffer.concat(partes).toString()));
  });
}
function responder(res: ServerResponse, status: number, corpo: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(corpo));
}

before(async () => {
  mock = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const p = url.pathname.split('/');
    const apikey = String(req.headers['apikey'] ?? '');
    const corpo = await lerCorpo(req);
    const json = corpo ? JSON.parse(corpo) as Record<string, any> : {};
    const global = apikey === CHAVE_GLOBAL;
    if (req.method === 'POST' && url.pathname === '/instance/create') {
      nome = json['instanceName']; token = json['token']; criacao = json;
      return responder(res, 201, { instance: { instanceName: nome } });
    }
    if (url.pathname === '/instance/fetchInstances') return responder(res, 200, [{ name: nome, ownerJid: '5511999887766@s.whatsapp.net' }]);
    if (!(global || apikey === token) || p[3] !== nome) return responder(res, 401, {});
    if (url.pathname.startsWith('/instance/connect/')) return responder(res, 200, { base64: 'data:image/png;base64,QR' });
    if (url.pathname.startsWith('/instance/connectionState/')) return responder(res, 200, { instance: { state: estado } });
    if (url.pathname.startsWith('/chat/fetchProfilePictureUrl/')) return responder(res, 200, { profilePictureUrl: null });
    if (url.pathname.startsWith('/message/sendText/')) {
      textos.push({ number: json['number'], text: json['text'] });
      return responder(res, 201, { key: { id: `EVTXT${textos.length}`, fromMe: true } });
    }
    responder(res, 404, {});
  });
  await new Promise<void>((r) => mock.listen(0, r));
  b = await criarBancoTeste('conversa_nova');
  api = await subirApi(b);
  admin = await api.entrar('patricia@aurora.demo');
  atendente = await api.entrar('bruno@aurora.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
  mock.closeAllConnections();
  await new Promise<void>((r) => mock.close(() => r()));
});

async function esperar<T>(fn: () => Promise<T | null | undefined>, ms = 4000): Promise<T> {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('timeout esperando condição');
}

describe('nova conversa sem WhatsApp conectado', () => {
  test('cria contato e conversa no canal simulado; a mensagem é simulada', async () => {
    const r = await atendente.post('/api/conversas/nova', { telefone: '(31) 98111-0001', nome: 'Sem Canal' });
    assert.equal(r.status, 201, JSON.stringify(r.corpo));
    assert.equal(r.corpo.contatoNovo, true);
    const dono = (await b.admin.query(
      'SELECT u.nome FROM conversa cv JOIN usuario u ON u.id = cv.responsavel_id WHERE cv.id = $1', [r.corpo.conversaId])).rows[0];
    assert.equal(dono?.nome, 'Bruno Costa', 'quem inicia vira o responsável');
    const m = await atendente.post(`/api/conversas/${r.corpo.conversaId}/mensagens`, { texto: 'Olá!', notaInterna: false });
    assert.equal(m.status, 201, JSON.stringify(m.corpo));
    const sim = (await b.admin.query('SELECT simulada FROM mensagem WHERE conversa_id = $1', [r.corpo.conversaId])).rows;
    assert.deepEqual(sim.map((x) => x.simulada), [true]);
    // Mesmo telefone de novo: reaproveita contato e conversa.
    const de_novo = await atendente.post('/api/conversas/nova', { telefone: '31981110001' });
    assert.equal(de_novo.corpo.conversaId, r.corpo.conversaId);
    assert.equal(de_novo.corpo.contatoNovo, false);
  });

  test('telefone inválido é recusado', async () => {
    const r = await admin.post('/api/conversas/nova', { telefone: '123' });
    assert.ok(r.status >= 400 && r.status < 500);
  });
});

describe('nova conversa com WhatsApp conectado (mock da Evolution API)', () => {
  let conversaId = '';

  test('conecta o número', async () => {
    api.opcoes.evolutionApi = { serverUrl: `http://127.0.0.1:${(mock.address() as AddressInfo).port}`, apiKey: CHAVE_GLOBAL };
    assert.equal((await admin.post('/api/whatsapp/conectar', { nome: 'Clínica Aurora' })).status, 201);
    estado = 'open';
    assert.equal((await admin.get('/api/whatsapp/status')).corpo.statusConexao, 'conectado');
  });

  test('número que nunca falou com a empresa: conversa no número real e a mensagem SAI de verdade', async () => {
    const r = await admin.post('/api/conversas/nova', { telefone: '(31) 98877-6655', nome: 'Primeiro Contato' });
    assert.equal(r.status, 201, JSON.stringify(r.corpo));
    conversaId = r.corpo.conversaId;
    const inst = (await b.admin.query(
      `SELECT i.provedor FROM conversa cv JOIN instancia_whatsapp i ON i.id = cv.instancia_id WHERE cv.id = $1`, [conversaId])).rows[0];
    assert.equal(inst.provedor, 'evolution_api');
    const m = await admin.post(`/api/conversas/${conversaId}/mensagens`, { texto: 'Oi! Aqui é da Clínica Aurora.', notaInterna: false });
    assert.equal(m.status, 201, JSON.stringify(m.corpo));
    const d = await despacharPendentes({ evolutionApi: api.opcoes.evolutionApi }, CHAVE_MESTRA_TESTE);
    assert.equal(d.enviados, 1);
    const enviado = await esperar(async () => textos.find((t) => t.text === 'Oi! Aqui é da Clínica Aurora.'));
    assert.equal(enviado.number, '5531988776655');
  });

  test('a resposta chega sem o nono dígito e cai na MESMA conversa', async () => {
    const caminho = new URL(criacao['webhook'].url).pathname;
    const r = await fetch(`${api.base}${caminho}`, {
      method: 'POST', headers: { 'x-crm-token': token },
      body: JSON.stringify({
        event: 'messages.upsert', instance: nome,
        data: {
          key: { remoteJid: '553188776655@s.whatsapp.net', fromMe: false, id: 'EVRESP1' },
          pushName: 'Primeiro Contato', message: { conversation: 'Oi, tudo bem?' }, messageTimestamp: Math.floor(Date.now() / 1000),
        },
      }),
    });
    assert.equal(r.status, 200);
    const m = await esperar(async () => (await b.admin.query(`SELECT conversa_id FROM mensagem WHERE provedor_id = 'EVRESP1'`)).rows[0]);
    assert.equal(m.conversa_id, conversaId);
    const qtd = (await b.admin.query(
      `SELECT count(*)::int AS n FROM conversa cv JOIN contato c ON c.id = cv.contato_id WHERE c.telefone_e164 = '+5531988776655'`)).rows[0].n;
    assert.equal(qtd, 1);
  });

  test('conversa antiga do simulador passa para o número real (mensagens antigas seguem simuladas)', async () => {
    const r = await atendente.post('/api/conversas/nova', { telefone: '(31) 98111-0001' });
    const linha = (await b.admin.query(
      `SELECT i.provedor FROM conversa cv JOIN instancia_whatsapp i ON i.id = cv.instancia_id WHERE cv.id = $1`, [r.corpo.conversaId])).rows[0];
    assert.equal(linha.provedor, 'evolution_api');
    const antigas = (await b.admin.query(
      `SELECT bool_and(simulada) AS todas FROM mensagem WHERE conversa_id = $1 AND NOT nota_interna`, [r.corpo.conversaId])).rows[0];
    assert.equal(antigas.todas, true);
  });
});
