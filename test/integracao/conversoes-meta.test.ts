/**
 * Testes de integração — avisar vendas ao Meta (Conversions API).
 * O Meta aqui é um servidor FALSO (mock) que imita o endpoint /events:
 * prova a lógica (dedupe, hash, token cifrado, novas tentativas), não que o
 * Meta real aceita — isso só o teste do Patrick no Gerenciador de Eventos prova.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import { despacharConversoes, montarEventoCompra } from '../../server/servicos/conversoes-meta.ts';
import { CHAVE_MESTRA_TESTE, criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

const TOKEN = 'EAAtesteTokenFalso1234567890abcdef';
let b: BancoTeste;
let api: ApiTeste;
let admin: Cliente;
let atendente: Cliente;
let horizonte: Cliente;
let mock: Server;
let cfgMeta: { graphUrl: string; versao: string };
const recebidos: { url: string; auth: string | undefined; corpo: any }[] = [];
let respostaStatus = 200;

before(async () => {
  mock = createServer((req, res) => {
    let s = '';
    req.on('data', (d) => (s += d));
    req.on('end', () => {
      recebidos.push({ url: req.url ?? '', auth: req.headers.authorization, corpo: JSON.parse(s || '{}') });
      res.writeHead(respostaStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify(respostaStatus === 200 ? { events_received: 1 } : { error: { message: 'Invalid OAuth access token.' } }));
    });
  });
  await new Promise<void>((r) => mock.listen(0, r));
  const porta = (mock.address() as { port: number }).port;
  cfgMeta = { graphUrl: `http://127.0.0.1:${porta}`, versao: 'v25.0' };
  b = await criarBancoTeste('conversoes_meta');
  api = await subirApi(b);
  api.opcoes.meta = cfgMeta;
  admin = await api.entrar('patricia@aurora.demo');
  atendente = await api.entrar('bruno@aurora.demo');
  horizonte = await api.entrar('diego@horizonte.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
  await new Promise<void>((r) => mock.close(() => r()));
});

const hoje = () => new Date().toISOString().slice(0, 10);
let seq = 0;
async function venda(valor: number): Promise<{ op: string; contato: string; tel: string }> {
  seq++;
  const tel = `(31) 93${String(seq).padStart(3, '0')}-4444`;
  const ct = (await admin.post('/api/contatos', { nome: `Cliente ${seq}`, telefone: tel })).corpo;
  const op = (await admin.post('/api/oportunidades', { contatoId: ct.id, titulo: 'Venda' })).corpo;
  const r = await admin.patch(`/api/oportunidades/${op.id}`, { statusComercial: 'ganho', valorFechadoCents: valor, dataVenda: hoje() });
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  return { op: op.id, contato: ct.id, tel: ct.telefone };
}

describe('registro da venda (C-12)', () => {
  test('venda ganha vira evento mesmo sem o Meta ligado; reabrir e ganhar de novo não duplica', async () => {
    const v = await venda(150000);
    await admin.patch(`/api/oportunidades/${v.op}`, { statusComercial: 'em_aberto' });
    await admin.patch(`/api/oportunidades/${v.op}`, { statusComercial: 'ganho', valorFechadoCents: 150000, dataVenda: hoje() });
    const ev = (await b.admin.query('SELECT tipo, valor_cents FROM evento_conversao WHERE oportunidade_id = $1', [v.op])).rows;
    assert.equal(ev.length, 1);
    assert.equal(Number(ev[0].valor_cents), 150000);
    const ent = (await b.admin.query(
      'SELECT count(*)::int AS n FROM entrega_conversao e JOIN evento_conversao ev ON ev.id = e.evento_id WHERE ev.oportunidade_id = $1', [v.op])).rows[0];
    assert.equal(ent.n, 0, 'sem integração ligada, nada a entregar');
  });
});

describe('integração com o Meta', () => {
  test('só admin configura; token fica cifrado e nunca volta para a tela', async () => {
    assert.equal((await atendente.get('/api/integracoes/meta')).status, 403);
    assert.equal((await atendente.post('/api/integracoes/meta', { datasetId: '123456789', token: TOKEN, ativa: true })).status, 403);
    assert.equal((await admin.post('/api/integracoes/meta', { datasetId: '12a', token: TOKEN, ativa: true })).status, 400);
    const r = await admin.post('/api/integracoes/meta', { datasetId: '123456789012', token: TOKEN, ativa: true });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.configurada, true);
    assert.ok(!JSON.stringify(r.corpo).includes(TOKEN), 'token não volta');
    const banco = (await b.admin.query('SELECT token_cifrado FROM integracao_meta')).rows[0];
    assert.ok(!banco.token_cifrado.includes(TOKEN), 'token cifrado no banco');
    // Trocar só o ID sem reenviar o token mantém o token.
    assert.equal((await admin.post('/api/integracoes/meta', { datasetId: '123456789012', ativa: true })).status, 200);
    // Outra empresa não vê nada.
    const h = (await horizonte.get('/api/integracoes/meta'));
    assert.equal(h.status, 200);
    assert.equal(h.corpo.configurada, false);
  });

  test('ao ligar, a venda dos últimos 7 dias entra na fila; ela sai com telefone em hash, sem duplicar', async () => {
    // A venda do primeiro teste (antes de ligar) entrou na fila ao salvar.
    recebidos.length = 0;
    const v = await venda(99900);
    const res = await despacharConversoes(CHAVE_MESTRA_TESTE, cfgMeta);
    // A venda do 1º teste + esta (+ vendas de demonstração recentes, se houver).
    assert.ok(res.enviado! >= 2, JSON.stringify(res));
    assert.equal(recebidos.length, res.enviado);
    const enviados = res.enviado!;
    const doV = recebidos.find((x) => x.corpo.data[0].custom_data.value === 999)!;
    assert.ok(doV, 'valor em reais (999,00)');
    assert.equal(doV.url, '/v25.0/123456789012/events');
    assert.equal(doV.auth, `Bearer ${TOKEN}`, 'token no cabeçalho, não na URL');
    const e = doV.corpo.data[0];
    assert.equal(e.event_name, 'Purchase');
    assert.equal(e.action_source, 'chat');
    assert.equal(e.custom_data.currency, 'BRL');
    assert.deepEqual(e.user_data.ph, [createHash('sha256').update(v.tel.replace(/\D/g, '')).digest('hex')]);
    assert.ok(!JSON.stringify(doV.corpo).includes(v.tel.replace(/\D/g, '')), 'telefone nunca em texto puro');
    // Rodar de novo não reenvia.
    assert.equal((await despacharConversoes(CHAVE_MESTRA_TESTE, cfgMeta)).enviado ?? 0, 0);
    assert.equal(recebidos.length, enviados);
    const tela = (await admin.get('/api/integracoes/meta')).corpo;
    assert.equal(tela.resumo.enviados, enviados);
  });

  test('token recusado pelo Meta: falha com motivo, venda intacta; reenviar usa o mesmo event_id', async () => {
    respostaStatus = 400;
    recebidos.length = 0;
    const v = await venda(5000);
    await despacharConversoes(CHAVE_MESTRA_TESTE, cfgMeta);
    const ent = (await b.admin.query(
      `SELECT e.id, e.estado, e.erro, ev.id AS evento FROM entrega_conversao e JOIN evento_conversao ev ON ev.id = e.evento_id
        WHERE ev.oportunidade_id = $1`, [v.op])).rows[0];
    assert.equal(ent.estado, 'falha');
    assert.match(ent.erro, /Invalid OAuth/);
    const op = (await b.admin.query('SELECT status_comercial FROM oportunidade WHERE id = $1', [v.op])).rows[0];
    assert.equal(op.status_comercial, 'ganho', 'RN-TRACK-01: falha no Meta não mexe na venda');
    respostaStatus = 200;
    assert.equal((await admin.post(`/api/integracoes/meta/entregas/${ent.id}/reenviar`, {})).status, 204);
    await despacharConversoes(CHAVE_MESTRA_TESTE, cfgMeta);
    assert.equal(recebidos.length, 2);
    assert.equal(recebidos[0]!.corpo.data[0].event_id, ent.evento);
    assert.equal(recebidos[1]!.corpo.data[0].event_id, ent.evento, 'mesmo event_id na nova tentativa');
  });

  test('Meta fora do ar: tenta de novo mais tarde, sem marcar falha', async () => {
    respostaStatus = 503;
    const v = await venda(1000);
    await despacharConversoes(CHAVE_MESTRA_TESTE, cfgMeta);
    const ent = (await b.admin.query(
      `SELECT e.estado, e.proxima_em > now() AS depois FROM entrega_conversao e JOIN evento_conversao ev ON ev.id = e.evento_id
        WHERE ev.oportunidade_id = $1`, [v.op])).rows[0];
    assert.equal(ent.estado, 'pendente');
    assert.equal(ent.depois, true);
    respostaStatus = 200;
  });

  test('evento de teste vai com o código de teste; desligar para a fila', async () => {
    recebidos.length = 0;
    assert.equal((await admin.post('/api/integracoes/meta/teste', { codigoTeste: 'TEST12345' })).status, 204);
    assert.equal(recebidos[0]!.corpo.test_event_code, 'TEST12345');
    await admin.post('/api/integracoes/meta', { datasetId: '123456789012', ativa: false });
    const v = await venda(2000);
    const n = (await b.admin.query(
      'SELECT count(*)::int AS n FROM entrega_conversao e JOIN evento_conversao ev ON ev.id = e.evento_id WHERE ev.oportunidade_id = $1', [v.op])).rows[0];
    assert.equal(n.n, 0);
    assert.equal((await admin.post('/api/integracoes/meta/excluir', {})).status, 204);
    assert.equal((await admin.get('/api/integracoes/meta')).corpo.configurada, false);
  });
});

test('montarEventoCompra: nome em hash e minúsculas; sem valor vira 0', () => {
  const e = montarEventoCompra({
    eventoId: 'x', ocorridoEm: new Date(1_700_000_000_000), telefoneE164: '+5531999990000', contatoId: 'c', valorCents: null, moeda: 'BRL', primeiroNome: 'Ana',
  }) as any;
  assert.equal(e.event_time, 1_700_000_000);
  assert.deepEqual(e.user_data.fn, [createHash('sha256').update('ana').digest('hex')]);
  assert.equal(e.custom_data.value, 0);
});

describe('eventos por etapa do funil (adaptado do sistema antigo)', () => {
  async function etapas(): Promise<{ id: string; nome: string; ordem: number; pipeline_id: string }[]> {
    return (await b.admin.query(
      `SELECT e.id, e.nome, e.ordem, e.pipeline_id FROM etapa e JOIN empresa em ON em.id = e.empresa_id
        WHERE em.nome ILIKE '%Aurora%' AND e.excluida_em IS NULL
          AND e.pipeline_id = (SELECT pipeline_id FROM oportunidade o JOIN empresa x ON x.id = o.empresa_id WHERE x.nome ILIKE '%Aurora%' LIMIT 1)
        ORDER BY e.ordem`)).rows;
  }
  const eventosDe = async (op: string) => (await b.admin.query(
    `SELECT ev.nome_evento, ev.valor_cents, e.estado FROM evento_conversao ev
       LEFT JOIN entrega_conversao e ON e.evento_id = ev.id WHERE ev.oportunidade_id = $1 AND ev.tipo = 'regra' ORDER BY ev.nome_evento`, [op])).rows;

  test('cadastro: só admin, nome válido, Purchase reservado, etapa obrigatória', async () => {
    const [e1] = await etapas();
    const base = { gatilho: 'etapa', etapaId: e1!.id, valorModo: 'nenhum', valorCents: null, ativa: true };
    assert.equal((await atendente.post('/api/integracoes/meta/regras', { nomeEvento: 'Agendou', ...base })).status, 403);
    assert.equal((await admin.post('/api/integracoes/meta/regras', { nomeEvento: 'com espaço', ...base })).status, 400);
    assert.equal((await admin.post('/api/integracoes/meta/regras', { nomeEvento: 'Purchase', ...base })).status, 422);
    assert.equal((await admin.post('/api/integracoes/meta/regras', { nomeEvento: 'Agendou', ...base, etapaId: null })).status, 422);
    assert.equal((await horizonte.post('/api/integracoes/meta/regras', { nomeEvento: 'Agendou', ...base })).status, 422, 'etapa de outra empresa');
  });

  test('chegar na etapa (ou pular para uma depois dela) dispara uma vez só; ganho e perdido também', async () => {
    await admin.post('/api/integracoes/meta', { datasetId: '123456789012', token: TOKEN, ativa: true });
    const es = await etapas();
    const agendado = es[1]!;
    const r1 = await admin.post('/api/integracoes/meta/regras',
      { nomeEvento: 'Schedule', gatilho: 'etapa', etapaId: agendado.id, valorModo: 'fixo', valorCents: 45000, ativa: true });
    assert.equal(r1.status, 201, JSON.stringify(r1.corpo));
    assert.equal((await admin.post('/api/integracoes/meta/regras',
      { nomeEvento: 'LeadDesqualificado', gatilho: 'perdido', etapaId: null, valorModo: 'nenhum', valorCents: null, ativa: true })).status, 201);
    assert.equal((await admin.post('/api/integracoes/meta/regras',
      { nomeEvento: 'VendaFechada', gatilho: 'ganho', etapaId: null, valorModo: 'oportunidade', valorCents: null, ativa: true })).status, 201);

    // Pula direto para a última etapa: o Schedule dispara mesmo assim (passou do agendado).
    seq++;
    const ct = (await admin.post('/api/contatos', { nome: 'Etapa Um', telefone: `(31) 92${String(seq).padStart(3, '0')}-5555` })).corpo;
    const op = (await admin.post('/api/oportunidades', { contatoId: ct.id, titulo: 'Funil' })).corpo;
    assert.equal((await eventosDe(op.id)).length, 0, 'na 1ª etapa, nada');
    assert.equal((await admin.patch(`/api/oportunidades/${op.id}`, { etapaId: es[es.length - 1]!.id })).status, 200);
    let ev = await eventosDe(op.id);
    assert.deepEqual(ev.map((x) => x.nome_evento), ['Schedule']);
    assert.equal(Number(ev[0].valor_cents), 45000);
    assert.equal(ev[0].estado, 'pendente', 'entra na fila do Meta');
    // Volta e avança de novo: não repete.
    await admin.patch(`/api/oportunidades/${op.id}`, { etapaId: es[0]!.id });
    await admin.patch(`/api/oportunidades/${op.id}`, { etapaId: agendado.id });
    assert.equal((await eventosDe(op.id)).length, 1);
    // Perdido.
    const motivo = (await b.admin.query(`SELECT m.id FROM motivo_perda m JOIN empresa e ON e.id = m.empresa_id WHERE e.nome ILIKE '%Aurora%' LIMIT 1`)).rows[0].id;
    assert.equal((await admin.patch(`/api/oportunidades/${op.id}`, { statusComercial: 'perdido', motivoPerdaId: motivo })).status, 200);
    ev = await eventosDe(op.id);
    assert.deepEqual(ev.map((x) => x.nome_evento), ['LeadDesqualificado', 'Schedule']);
    assert.equal(ev[0].valor_cents, null);
    // Reabre e ganha: VendaFechada com o valor da venda (e o Purchase automático continua).
    await admin.patch(`/api/oportunidades/${op.id}`, { statusComercial: 'ganho', valorFechadoCents: 180000, dataVenda: hoje() });
    ev = await eventosDe(op.id);
    assert.deepEqual(ev.map((x) => x.nome_evento), ['LeadDesqualificado', 'Schedule', 'VendaFechada']);
    assert.equal(Number(ev[2].valor_cents), 180000);

    // Sai para o Meta com o nome da regra; sem valor → sem custom_data de valor.
    recebidos.length = 0;
    await despacharConversoes(CHAVE_MESTRA_TESTE, cfgMeta);
    const nomes = recebidos.map((x) => x.corpo.data[0].event_name).sort();
    assert.ok(['LeadDesqualificado', 'Purchase', 'Schedule', 'VendaFechada'].every((n) => nomes.includes(n)), nomes.join(','));
    const desq = recebidos.find((x) => x.corpo.data[0].event_name === 'LeadDesqualificado')!.corpo.data[0];
    assert.deepEqual(desq.custom_data, {});
    const sched = recebidos.find((x) => x.corpo.data[0].event_name === 'Schedule')!.corpo.data[0];
    assert.deepEqual(sched.custom_data, { currency: 'BRL', value: 450 });
    const lista = (await admin.get('/api/integracoes/meta/regras')).corpo;
    assert.equal(lista.find((x: { nomeEvento: string }) => x.nomeEvento === 'Schedule').disparos, 1);
  });

  test('regra desligada ou apagada não dispara', async () => {
    const es = await etapas();
    const r = (await admin.post('/api/integracoes/meta/regras',
      { nomeEvento: 'Contato_Feito', gatilho: 'etapa', etapaId: es[1]!.id, valorModo: 'nenhum', valorCents: null, ativa: false })).corpo;
    seq++;
    const ct = (await admin.post('/api/contatos', { nome: 'Etapa Dois', telefone: `(31) 92${String(seq).padStart(3, '0')}-6666` })).corpo;
    const op = (await admin.post('/api/oportunidades', { contatoId: ct.id, titulo: 'Funil' })).corpo;
    await admin.patch(`/api/oportunidades/${op.id}`, { etapaId: es[1]!.id });
    assert.ok(!(await eventosDe(op.id)).some((x) => x.nome_evento === 'Contato_Feito'));
    assert.equal((await admin.post(`/api/integracoes/meta/regras/${r.id}/excluir`, {})).status, 204);
    assert.ok(!(await admin.get('/api/integracoes/meta/regras')).corpo.some((x: { id: string }) => x.id === r.id));
  });
});
