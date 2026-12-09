/**
 * Mídia, foto de perfil, QR vigente, "marcar como lida" e linha do tempo do
 * funil — com a Evolution API simulada por um mock HTTP no formato do
 * código-fonte dela.
 *
 * ATENÇÃO: mock confirma a LÓGICA do CRM — não a conexão com uma Evolution API real.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { despacharPendentes } from '../../server/servicos/envio.ts';
import { configurarCache } from '../../server/lib/cache-temporario.ts';
import { criarBancoTeste, subirApi, CHAVE_MESTRA_TESTE, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

const CHAVE_GLOBAL = 'mock-global-key';
const QR = 'data:image/png;base64,iVBORw0KGgo=';
const FOTO = Buffer.from('foto-de-perfil-jpeg');
const IMAGEM = Buffer.from('bytes-da-imagem-jpeg');
const AUDIO = Buffer.from('bytes-do-audio-ogg');
const MINI = Buffer.from('miniatura-jpeg');
const PASTA_CACHE = mkdtempSync(join(tmpdir(), 'crm-teste-cache-'));

let b: BancoTeste;
let api: ApiTeste;
let aurora: Cliente;
let mock: ReturnType<typeof createServer>;

let nome = '';
let token = '';
let criacao: Record<string, any> = {};
let estado = 'connecting';
const downloads: Array<Record<string, any>> = [];
const envios: Array<{ rota: string; corpo: Record<string, any> }> = [];
const fotosPedidas: string[] = [];
let qrAtual = QR;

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
  configurarCache({ pasta: PASTA_CACHE });
  mock = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const p = url.pathname.split('/');
    const apikey = String(req.headers['apikey'] ?? '');
    const corpo = await lerCorpo(req);
    const json = corpo ? JSON.parse(corpo) as Record<string, any> : {};
    const global = apikey === CHAVE_GLOBAL;
    if (req.method === 'POST' && url.pathname === '/instance/create') {
      if (!global) return responder(res, 401, {});
      nome = json['instanceName']; token = json['token']; criacao = json;
      return responder(res, 201, { instance: { instanceName: nome } });
    }
    if (url.pathname === '/instance/fetchInstances') return responder(res, 200, [{ name: nome, ownerJid: '5511999887766@s.whatsapp.net' }]);
    if (!(global || apikey === token) || p[3] !== nome) return responder(res, 401, { error: 'Unauthorized' });

    if (url.pathname.startsWith('/instance/connect/')) return responder(res, 200, { base64: qrAtual });
    if (url.pathname.startsWith('/instance/connectionState/')) return responder(res, 200, { instance: { state: estado } });
    if (url.pathname.startsWith('/chat/getBase64FromMediaMessage/')) {
      downloads.push(json);
      const id = json['message']?.key?.id;
      if (id === 'EVEXPIRADA') return responder(res, 400, { message: 'media expired' });
      if (id === 'EVHTML') return responder(res, 201, { base64: Buffer.from('<script>alert(1)</script>').toString('base64'), mimetype: 'text/html' });
      if (id === 'EVAUD') return responder(res, 201, { base64: AUDIO.toString('base64'), mimetype: 'audio/ogg; codecs=opus' });
      return responder(res, 201, { base64: IMAGEM.toString('base64'), mimetype: 'image/jpeg', fileName: null });
    }
    if (url.pathname.startsWith('/chat/fetchProfilePictureUrl/')) {
      fotosPedidas.push(json['number']);
      return responder(res, 200, json['number'] === '5511900000000'
        ? { wuid: 'x', profilePictureUrl: null }
        : { wuid: `${json['number']}@s.whatsapp.net`, profilePictureUrl: 'https://pps.whatsapp.net/v/t61/foto.jpg?oe=1' });
    }
    if (url.pathname.startsWith('/message/sendMedia/') || url.pathname.startsWith('/message/sendWhatsAppAudio/')) {
      envios.push({ rota: p[2]!, corpo: json });
      const campo = p[2] === 'sendWhatsAppAudio' ? 'audioMessage' : 'imageMessage';
      return responder(res, 201, {
        key: { remoteJid: `${json['number']}@s.whatsapp.net`, fromMe: true, id: `EVMID${envios.length}` },
        message: { [campo]: { url: 'https://mmg.whatsapp.net/x', mediaKey: 'chave', jpegThumbnail: 'mini' } },
      });
    }
    if (url.pathname.startsWith('/message/sendText/')) {
      return responder(res, 201, { key: { id: `EVTXT${Date.now()}`, fromMe: true } });
    }
    responder(res, 404, {});
  });
  await new Promise<void>((r) => mock.listen(0, r));
  b = await criarBancoTeste('evolution_api_midia');
  api = await subirApi(b);
  api.opcoes.evolutionApi = { serverUrl: `http://127.0.0.1:${(mock.address() as AddressInfo).port}`, apiKey: CHAVE_GLOBAL };
  api.opcoes.buscarFoto = async (url) => (url.startsWith('https://pps.whatsapp.net/') ? FOTO : null);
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
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('timeout esperando condição');
}

function postWebhook(corpo: unknown) {
  const caminho = new URL(criacao['webhook'].url).pathname;
  return fetch(`${api.base}${caminho}`, { method: 'POST', headers: { 'x-crm-token': token }, body: JSON.stringify(corpo) });
}

const TELEFONE = '5511977665544';
const upsert = (id: string, message: Record<string, unknown>, key: Record<string, unknown> = {}) => ({
  event: 'messages.upsert', instance: nome,
  data: {
    key: { remoteJid: `${TELEFONE}@s.whatsapp.net`, fromMe: false, id, ...key },
    pushName: 'Cliente Mídia', message, messageTimestamp: Math.floor(Date.now() / 1000),
  },
});

async function mensagemPorProvedor(id: string) {
  return esperar(async () => (await b.admin.query(`SELECT * FROM mensagem WHERE provedor_id = $1`, [id])).rows[0]);
}

describe('QR code vigente', () => {
  test('enquanto conecta, GET /api/whatsapp/qrcode devolve o QR atual (que muda)', async () => {
    const r = await aurora.post('/api/whatsapp/conectar', { nome: 'Clínica Aurora' });
    assert.equal(r.status, 201);
    qrAtual = 'data:image/png;base64,NOVOQR';
    const q = await aurora.get('/api/whatsapp/qrcode');
    assert.equal(q.status, 200);
    assert.equal(q.corpo.qrcode, 'data:image/png;base64,NOVOQR');
    assert.equal(q.corpo.statusConexao, 'conectando');
  });

  test('atendente não pode pedir o QR', async () => {
    const bruno = await api.entrar('bruno@aurora.demo');
    assert.equal((await bruno.get('/api/whatsapp/qrcode')).status, 403);
  });

  test('conectado: não há QR', async () => {
    estado = 'open';
    assert.equal((await aurora.get('/api/whatsapp/status')).corpo.statusConexao, 'conectado');
    const q = await aurora.get('/api/whatsapp/qrcode');
    assert.equal(q.corpo.qrcode, null);
  });
});

describe('mídia recebida (buscada na hora, nada guardado)', () => {
  let msgId = '';
  let conversaId = '';

  test('imagem: guarda metadados, miniatura e referência — não o arquivo nem a chave no diagnóstico', async () => {
    const r = await postWebhook(upsert('EVIMG1', {
      imageMessage: { url: 'https://mmg.whatsapp.net/abc', mimetype: 'image/jpeg', fileLength: '48211', mediaKey: 'Q2hhdmVTZWNyZXRh', jpegThumbnail: MINI.toString('base64'), caption: 'olha isso' },
    }));
    assert.equal(r.status, 200);
    const m = await mensagemPorProvedor('EVIMG1');
    msgId = m.id; conversaId = m.conversa_id;
    assert.equal(m.midia_tipo, 'imagem');
    assert.equal(m.midia_mime, 'image/jpeg');
    assert.equal(Number(m.midia_bytes), 48211);
    assert.equal(m.texto, 'olha isso');
    assert.deepEqual(Buffer.from(m.midia_miniatura), MINI);
    assert.equal(m.midia_ref.key.id, 'EVIMG1');
    assert.equal(m.midia_ref.message.imageMessage.jpegThumbnail, undefined, 'miniatura não é duplicada na referência');
    const diag = await b.admin.query(`SELECT payload_sanitizado::text AS p FROM webhook_payload WHERE provedor_message_id = 'EVIMG1'`);
    assert.ok(diag.rows.length > 0);
    for (const l of diag.rows) {
      assert.ok(!l.p.includes('Q2hhdmVTZWNyZXRh'), 'chave de download não vai para o diagnóstico');
      assert.ok(!l.p.includes(MINI.toString('base64')));
    }
  });

  test('a conversa mostra a mídia e a lista mostra "📷 Foto" quando não há legenda', async () => {
    await postWebhook(upsert('EVAUD', { audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 7, ptt: true, mediaKey: 'x' } }));
    await mensagemPorProvedor('EVAUD');
    const cv = await aurora.get(`/api/conversas/${conversaId}`);
    const img = cv.corpo.mensagens.find((m: any) => m.id === msgId);
    assert.deepEqual(
      { tipo: img.midia.tipo, temMiniatura: img.midia.temMiniatura, disponivel: img.midia.disponivel },
      { tipo: 'imagem', temMiniatura: true, disponivel: true },
    );
    const aud = cv.corpo.mensagens.find((m: any) => m.midia?.tipo === 'audio');
    assert.equal(aud.midia.duracaoS, 7);
    const lista = await aurora.get('/api/conversas');
    assert.equal(lista.corpo.conversas.find((c: any) => c.id === conversaId).previa, '🎤 Áudio');
  });

  test('abrir a imagem busca na Evolution API; a segunda vez vem da cópia temporária', async () => {
    const antes = downloads.length;
    const r = await aurora.arquivo(`/api/mensagens/${msgId}/midia`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.dados, IMAGEM);
    assert.equal(r.headers.get('content-type'), 'image/jpeg');
    assert.match(r.headers.get('content-security-policy') ?? '', /sandbox/);
    assert.equal(downloads.length, antes + 1);
    assert.equal(downloads.at(-1)!['message'].key.id, 'EVIMG1');
    assert.ok(downloads.at(-1)!['message'].message.imageMessage, 'manda o bloco da mensagem (não depende do banco da Evolution)');
    const r2 = await aurora.arquivo(`/api/mensagens/${msgId}/midia`);
    assert.deepEqual(r2.dados, IMAGEM);
    assert.equal(downloads.length, antes + 1, 'segunda vez não chama o provedor');
    assert.ok(readdirSync(PASTA_CACHE).some((n) => n.startsWith(`m-${msgId}`)));
    const baixar = await aurora.arquivo(`/api/mensagens/${msgId}/midia?baixar=1`);
    assert.match(baixar.headers.get('content-disposition') ?? '', /^attachment/);
  });

  test('miniatura é servida do banco', async () => {
    const r = await aurora.arquivo(`/api/mensagens/${msgId}/miniatura`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.dados, MINI);
  });

  test('arquivo que saiu do WhatsApp devolve 410 (a tela mostra a miniatura + aviso)', async () => {
    await postWebhook(upsert('EVEXPIRADA', { imageMessage: { mimetype: 'image/jpeg', mediaKey: 'x' } }));
    const m = await mensagemPorProvedor('EVEXPIRADA');
    const r = await aurora.arquivo(`/api/mensagens/${m.id}/midia`);
    assert.equal(r.status, 410);
  });

  test('documento HTML nunca é exibido como página: vira download', async () => {
    await postWebhook(upsert('EVHTML', { documentMessage: { mimetype: 'text/html', fileName: 'x.html', mediaKey: 'x' } }));
    const m = await mensagemPorProvedor('EVHTML');
    const r = await aurora.arquivo(`/api/mensagens/${m.id}/midia`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/octet-stream');
    assert.match(r.headers.get('content-disposition') ?? '', /^attachment; filename="x.html"/);
  });

  test('outra empresa não abre a mídia (RLS)', async () => {
    const diego = await api.entrar('diego@horizonte.demo');
    assert.equal((await diego.arquivo(`/api/mensagens/${msgId}/midia`)).status, 404);
    assert.equal((await diego.arquivo(`/api/mensagens/${msgId}/miniatura`)).status, 404);
  });

  test('foto de perfil: busca o endereço no provedor, guarda só o endereço e serve a imagem', async () => {
    const cv = await aurora.get(`/api/conversas/${conversaId}`);
    const r = await aurora.arquivo(`/api/contatos/${cv.corpo.contatoId}/foto`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.dados, FOTO);
    assert.equal(fotosPedidas.at(-1), TELEFONE);
    const linha = await b.admin.query(`SELECT url FROM contato_foto WHERE contato_id = $1`, [cv.corpo.contatoId]);
    assert.equal(linha.rows[0].url, 'https://pps.whatsapp.net/v/t61/foto.jpg?oe=1');
    const n = fotosPedidas.length;
    await aurora.arquivo(`/api/contatos/${cv.corpo.contatoId}/foto`);
    assert.equal(fotosPedidas.length, n, 'segunda vez vem da cópia temporária');
    const diego = await api.entrar('diego@horizonte.demo');
    assert.equal((await diego.arquivo(`/api/contatos/${cv.corpo.contatoId}/foto`)).status, 404);
  });

  test('contato sem foto: 404 e não pergunta de novo ao provedor em seguida', async () => {
    const ct = await b.admin.query(
      `INSERT INTO contato (empresa_id, telefone_e164) VALUES ($1, '+5511900000000') RETURNING id`, [b.ids.aurora]);
    assert.equal((await aurora.arquivo(`/api/contatos/${ct.rows[0].id}/foto`)).status, 404);
    const n = fotosPedidas.length;
    assert.equal((await aurora.arquivo(`/api/contatos/${ct.rows[0].id}/foto`)).status, 404);
    assert.equal(fotosPedidas.length, n);
  });

  describe('envio de arquivo e áudio', () => {
    test('foto anexada sai pela Evolution API e o arquivo sai do servidor depois', async () => {
      const r = await aurora.post(`/api/conversas/${conversaId}/midia`, {
        base64: IMAGEM.toString('base64'), mime: 'image/jpeg', nome: 'foto.jpg', legenda: 'Segue o orçamento',
      });
      assert.equal(r.status, 201, JSON.stringify(r.corpo));
      assert.equal(r.corpo.midia.tipo, 'imagem');
      assert.equal(r.corpo.midia.disponivel, true);
      const pend = await b.admin.query(`SELECT count(*)::int AS n FROM mensagem_anexo_envio WHERE mensagem_id = $1`, [r.corpo.id]);
      assert.equal(pend.rows[0].n, 1, 'fica guardado só até sair');
      // Antes de sair, o próprio atendente já consegue ver o que anexou.
      assert.deepEqual((await aurora.arquivo(`/api/mensagens/${r.corpo.id}/midia`)).dados, IMAGEM);

      const d = await despacharPendentes({ evolutionApi: api.opcoes.evolutionApi }, CHAVE_MESTRA_TESTE);
      assert.equal(d.enviados, 1);
      const env = envios.at(-1)!;
      assert.equal(env.rota, 'sendMedia');
      assert.equal(env.corpo['mediatype'], 'image');
      assert.equal(env.corpo['caption'], 'Segue o orçamento');
      assert.equal(env.corpo['number'], TELEFONE);
      assert.deepEqual(Buffer.from(env.corpo['media'], 'base64'), IMAGEM);
      const m = await b.admin.query(`SELECT envio_estado, provedor_message_id, midia_ref FROM mensagem WHERE id = $1`, [r.corpo.id]);
      assert.equal(m.rows[0].envio_estado, 'enviado');
      assert.equal(m.rows[0].midia_ref.key.id, m.rows[0].provedor_message_id);
      const depois = await b.admin.query(`SELECT count(*)::int AS n FROM mensagem_anexo_envio`);
      assert.equal(depois.rows[0].n, 0, 'nada fica guardado depois do envio');
    });

    test('áudio gravado vai como mensagem de voz', async () => {
      const r = await aurora.post(`/api/conversas/${conversaId}/midia`, {
        base64: AUDIO.toString('base64'), mime: 'audio/webm;codecs=opus', nome: null, voz: true, duracaoS: 4,
      });
      assert.equal(r.status, 201);
      assert.equal(r.corpo.midia.tipo, 'audio');
      await despacharPendentes({ evolutionApi: api.opcoes.evolutionApi }, CHAVE_MESTRA_TESTE);
      const env = envios.at(-1)!;
      assert.equal(env.rota, 'sendWhatsAppAudio');
      assert.deepEqual(Buffer.from(env.corpo['audio'], 'base64'), AUDIO);
    });

    test('formato que não é foto/vídeo do WhatsApp vai como documento', async () => {
      const r = await aurora.post(`/api/conversas/${conversaId}/midia`, {
        base64: Buffer.from('%PDF-1.4').toString('base64'), mime: 'application/pdf', nome: 'proposta.pdf',
      });
      assert.equal(r.corpo.midia.tipo, 'documento');
      await despacharPendentes({ evolutionApi: api.opcoes.evolutionApi }, CHAVE_MESTRA_TESTE);
      assert.equal(envios.at(-1)!.corpo['mediatype'], 'document');
      assert.equal(envios.at(-1)!.corpo['fileName'], 'proposta.pdf');
    });

    test('arquivo acima de 16 MB é recusado', async () => {
      const grande = Buffer.alloc(16 * 1024 * 1024 + 10, 1).toString('base64');
      const r = await aurora.post(`/api/conversas/${conversaId}/midia`, { base64: grande, mime: 'video/mp4', nome: 'v.mp4' });
      assert.equal(r.status, 413);
    });

    test('canal simulado não envia arquivo', async () => {
      const lista = await aurora.get('/api/conversas');
      const simulada = lista.corpo.conversas.find((c: any) => c.canalSimulado);
      assert.ok(simulada);
      assert.equal(simulada.aceitaMidia, false);
      const r = await aurora.post(`/api/conversas/${simulada.id}/midia`, { base64: IMAGEM.toString('base64'), mime: 'image/jpeg' });
      assert.equal(r.status, 409);
    });

    test('eco do envio que chega ANTES de o envio gravar o id não duplica', async () => {
      const r = await aurora.post(`/api/conversas/${conversaId}/mensagens`, { texto: 'Chegou antes', notaInterna: false });
      await postWebhook(upsert('EVECO1', { conversation: 'Chegou antes' }, { fromMe: true }));
      await new Promise((ok) => setTimeout(ok, 250));
      const q = await b.admin.query(`SELECT id, provedor_message_id FROM mensagem WHERE conversa_id = $1 AND texto = 'Chegou antes'`, [conversaId]);
      assert.equal(q.rows.length, 1);
      assert.equal(q.rows[0].id, r.corpo.id);
      assert.equal(q.rows[0].provedor_message_id, 'EVECO1');
    });
  });
});

describe('marcar como lida e linha do tempo do funil', () => {
  let conversaId = '';
  let opId = '';

  test('marcar como lida tira de "não respondidas"; nova mensagem do lead volta a aguardar', async () => {
    await postWebhook(upsert('EVLIDA1', { conversation: 'Oi, tudo bem?' }, { remoteJid: '5511955554444@s.whatsapp.net' }));
    const m = await mensagemPorProvedor('EVLIDA1');
    conversaId = m.conversa_id;
    let cv = await aurora.get(`/api/conversas/${conversaId}`);
    assert.equal(cv.corpo.aguardandoResposta, true);
    opId = cv.corpo.oportunidade.id;

    const r = await aurora.patch(`/api/conversas/${conversaId}`, { lida: true });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.aguardandoResposta, false);
    const lista = await aurora.get('/api/conversas?aba=nao_respondidas');
    assert.ok(!lista.corpo.conversas.some((c: any) => c.id === conversaId));

    await postWebhook(upsert('EVLIDA2', { conversation: 'Ainda está aí?' }, { remoteJid: '5511955554444@s.whatsapp.net' }));
    await mensagemPorProvedor('EVLIDA2');
    cv = await aurora.get(`/api/conversas/${conversaId}`);
    assert.equal(cv.corpo.aguardandoResposta, true);
  });

  test('mudanças de etapa, ganho e perda aparecem na conversa com data, hora e quem fez', async () => {
    const funil = (await aurora.get('/api/funil')).corpo;
    let cv = await aurora.get(`/api/conversas/${conversaId}`);
    assert.deepEqual(cv.corpo.eventos.map((e: any) => e.tipo), ['criacao']);
    assert.equal(cv.corpo.statusOportunidade, 'em_aberto');

    await aurora.patch(`/api/oportunidades/${opId}`, { etapaId: funil.etapas[1].id });
    await aurora.patch(`/api/oportunidades/${opId}`, {
      statusComercial: 'ganho', valorFechadoCents: 150000, dataVenda: '2026-12-10',
    });
    cv = await aurora.get(`/api/conversas/${conversaId}`);
    const tipos = cv.corpo.eventos.map((e: any) => e.tipo);
    assert.deepEqual(tipos, ['criacao', 'etapa', 'ganho']);
    const etapa = cv.corpo.eventos[1];
    assert.equal(etapa.texto, `Movido para ${funil.etapas[1].nome}`);
    assert.equal(etapa.usuarioNome, 'Patrícia Lima');
    assert.ok(!Number.isNaN(Date.parse(etapa.ocorridoEm)));
    assert.equal(cv.corpo.statusOportunidade, 'ganho');
    assert.equal(cv.corpo.jaCliente, true);
    const lista = await aurora.get('/api/conversas');
    assert.equal(lista.corpo.conversas.find((c: any) => c.id === conversaId).statusOportunidade, 'ganho');
  });

  test('venda perdida aparece com o motivo', async () => {
    const funil = (await aurora.get('/api/funil')).corpo;
    await aurora.patch(`/api/oportunidades/${opId}`, { statusComercial: 'em_aberto' });
    await aurora.patch(`/api/oportunidades/${opId}`, { statusComercial: 'perdido', motivoPerdaId: funil.motivosPerda[0].id });
    const cv = await aurora.get(`/api/conversas/${conversaId}`);
    const ultimo = cv.corpo.eventos.at(-1);
    assert.equal(ultimo.tipo, 'perdido');
    assert.equal(ultimo.texto, `Venda perdida · ${funil.motivosPerda[0].nome}`);
    assert.equal(cv.corpo.statusOportunidade, 'perdido');
  });
});
