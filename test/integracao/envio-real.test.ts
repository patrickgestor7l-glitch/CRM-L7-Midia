/**
 * Testes de integração do ENVIO REAL de mensagens.
 *
 * Um mock HTTP simula a Uazapi (/send/text). Inserimos uma instância uazapi já
 * 'conectada' direto no banco (com token cifrado) e uma conversa ligada a ela;
 * então exercitamos o caminho real: a rota de mensagens enfileira na outbox
 * (simulada=false, envio_estado='pendente') e o worker despacha.
 *
 * Confirma, de ponta a ponta contra Postgres real:
 *   - envio real enfileira e o worker marca 'enviado' + grava provedor_message_id;
 *   - falha HTTP reagenda (não perde a mensagem, não marca enviado);
 *   - conversa em canal NÃO conectado continua gerando resposta simulada.
 *
 * Mocks confirmam a LÓGICA do pipeline — não a conexão real com a Uazapi.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { cifrarCredencial, hashSegredo } from '../../server/lib/crypto.ts';
import { despacharPendentes } from '../../server/servicos/envio.ts';
import { criarBancoTeste, subirApi, CHAVE_MESTRA_TESTE, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

let b: BancoTeste;
let api: ApiTeste;
let aurora: Cliente;
let mock: ReturnType<typeof createServer>;
let mockUrl: string;

let falharProximoEnvio = false;
let chamadasSendText = 0;

function responder(res: ServerResponse, status: number, corpo: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(corpo));
}

/** Insere uma instância uazapi 'conectada' e uma conversa ligada a ela. Devolve ids. */
async function prepararCanalConectado(conectado: boolean): Promise<{ conversaId: string; instanciaId: string }> {
  const tokenCifrado = cifrarCredencial('tok-instancia-teste', CHAVE_MESTRA_TESTE);
  const inst = await b.admin.query<{ id: string }>(
    `INSERT INTO instancia_whatsapp
       (empresa_id, provedor, provedor_instancia_id, nome, estado, status_conexao,
        token_hash, webhook_segredo_hash, token_cifrado)
     VALUES ($1, 'uazapi', $2, 'Canal Teste', 'ativa', $3, $4, $5, $6)
     RETURNING id`,
    [b.ids.aurora, `env-${Math.random().toString(36).slice(2)}`, conectado ? 'conectado' : 'desconectado',
     hashSegredo('tok'), hashSegredo('seg'), tokenCifrado],
  );
  const instanciaId = inst.rows[0]!.id;
  // Telefone único por chamada: a tabela contato tem UNIQUE (empresa_id, telefone_e164).
  const sufixo = String(Math.floor(1000000 + Math.random() * 8999999));
  const telefone = `+55119${sufixo}`;
  const contato = await b.admin.query<{ id: string }>(
    `INSERT INTO contato (empresa_id, nome, telefone_e164, origem)
     VALUES ($1, 'Cliente Real', $2, 'whatsapp') RETURNING id`,
    [b.ids.aurora, telefone],
  );
  const conv = await b.admin.query<{ id: string }>(
    `INSERT INTO conversa (empresa_id, contato_id, instancia_id, provedor_chat_id)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [b.ids.aurora, contato.rows[0]!.id, instanciaId, `${telefone.replace(/^\+/, '')}@s.whatsapp.net`],
  );
  return { conversaId: conv.rows[0]!.id, instanciaId };
}

before(async () => {
  mock = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/send/text') {
      chamadasSendText++;
      if (falharProximoEnvio) return responder(res, 500, { error: 'simulated_failure' });
      return responder(res, 200, { id: `uaz-${chamadasSendText}`, messageid: `MSG_${chamadasSendText}`, status: 'Sent' });
    }
    responder(res, 404, { error: 'not_found' });
  });
  await new Promise<void>((r) => mock.listen(0, r));
  mockUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;

  b = await criarBancoTeste('envio_real');
  api = await subirApi(b);
  // Injeta Uazapi + chave em runtime (opcoes é capturado por referência).
  api.opcoes.uazapi = { serverUrl: mockUrl, adminToken: 'mock-admin' };
  api.opcoes.chaveMestra = CHAVE_MESTRA_TESTE;
  aurora = await api.entrar('patricia@aurora.demo');
});

after(async () => {
  api.opcoes.uazapi = undefined;
  api.opcoes.chaveMestra = undefined;
  await api.fechar();
  await b.fechar();
  mock.closeAllConnections();
  await new Promise<void>((r) => mock.close(() => r()));
});

describe('envio real — canal conectado', () => {
  test('mensagem enfileira (simulada=false, Queued) e o worker despacha', async () => {
    falharProximoEnvio = false;
    const { conversaId } = await prepararCanalConectado(true);

    const r = await aurora.post(`/api/conversas/${conversaId}/mensagens`, { texto: 'Olá de verdade', notaInterna: false });
    assert.equal(r.status, 201);
    assert.equal(r.corpo.simulada, false, 'mensagem real não é simulada');
    assert.equal(r.corpo.status, 'Queued', 'nasce na fila como Queued');

    const antes = await chamadasSendText;
    const res = await despacharPendentes({ uazapi: api.opcoes.uazapi! }, CHAVE_MESTRA_TESTE);
    assert.equal(res.enviados, 1, `esperava 1 enviado: ${JSON.stringify(res)}`);
    assert.equal(chamadasSendText, antes + 1, 'Uazapi /send/text chamado uma vez');

    const row = await b.admin.query<{ envio_estado: string; provedor_message_id: string | null; status: string; simulada: boolean }>(
      `SELECT envio_estado, provedor_message_id, status, simulada FROM mensagem WHERE conversa_id = $1 ORDER BY criado_em DESC LIMIT 1`,
      [conversaId],
    );
    assert.equal(row.rows[0]!.envio_estado, 'enviado');
    assert.ok(row.rows[0]!.provedor_message_id, 'grava provedor_message_id para correlacionar recibos');
    assert.equal(row.rows[0]!.status, 'Sent');
    assert.equal(row.rows[0]!.simulada, false);
  });

  test('falha HTTP reagenda sem perder a mensagem nem marcar enviado', async () => {
    falharProximoEnvio = true;
    const { conversaId } = await prepararCanalConectado(true);

    const r = await aurora.post(`/api/conversas/${conversaId}/mensagens`, { texto: 'Vai falhar', notaInterna: false });
    assert.equal(r.status, 201);

    const res = await despacharPendentes({ uazapi: api.opcoes.uazapi! }, CHAVE_MESTRA_TESTE);
    assert.equal(res.enviados, 0);
    assert.equal(res.reagendados, 1, `esperava 1 reagendado: ${JSON.stringify(res)}`);

    const row = await b.admin.query<{ envio_estado: string; envio_tentativas: number; provedor_message_id: string | null }>(
      `SELECT envio_estado, envio_tentativas, provedor_message_id FROM mensagem WHERE conversa_id = $1 ORDER BY criado_em DESC LIMIT 1`,
      [conversaId],
    );
    assert.equal(row.rows[0]!.envio_estado, 'pendente', 'volta para a fila');
    assert.equal(row.rows[0]!.envio_tentativas, 1);
    assert.equal(row.rows[0]!.provedor_message_id, null, 'não inventa id de mensagem enviada');

    // Religa o mock e confirma que a retentativa (forçada) entrega de fato.
    falharProximoEnvio = false;
    await b.admin.query(`UPDATE mensagem SET envio_proxima_em = now() WHERE conversa_id = $1`, [conversaId]);
    const res2 = await despacharPendentes({ uazapi: api.opcoes.uazapi! }, CHAVE_MESTRA_TESTE);
    assert.equal(res2.enviados, 1, 'retentativa entrega');
  });
});

describe('envio simulado — canal NÃO conectado', () => {
  test('mesma rota gera resposta simulada quando a instância não está conectada', async () => {
    falharProximoEnvio = false;
    const { conversaId } = await prepararCanalConectado(false);

    const r = await aurora.post(`/api/conversas/${conversaId}/mensagens`, { texto: 'Simulada', notaInterna: false });
    assert.equal(r.status, 201);
    assert.equal(r.corpo.simulada, true, 'canal desconectado → resposta simulada');

    const antes = chamadasSendText;
    const res = await despacharPendentes({ uazapi: api.opcoes.uazapi! }, CHAVE_MESTRA_TESTE);
    assert.equal(res.enviados, 0, 'nada a despachar: não entrou na outbox');
    assert.equal(chamadasSendText, antes, 'Uazapi não é chamada para simulada');

    const row = await b.admin.query<{ envio_estado: string | null; simulada: boolean }>(
      `SELECT envio_estado, simulada FROM mensagem WHERE conversa_id = $1 ORDER BY criado_em DESC LIMIT 1`,
      [conversaId],
    );
    assert.equal(row.rows[0]!.envio_estado, null);
    assert.equal(row.rows[0]!.simulada, true);
  });
});
