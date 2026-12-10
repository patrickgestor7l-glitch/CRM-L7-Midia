/**
 * Testes de integração — origem do lead e painel de resultados.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

let b: BancoTeste;
let api: ApiTeste;
let admin: Cliente;
let atendente: Cliente;
let horizonte: Cliente;

before(async () => {
  b = await criarBancoTeste('resultados');
  api = await subirApi(b);
  admin = await api.entrar('patricia@aurora.demo');
  atendente = await api.entrar('bruno@aurora.demo');
  horizonte = await api.entrar('diego@horizonte.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
});

const hoje = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

describe('origem do lead', () => {
  test('cadastro manual, depois "De onde veio" preenchido pela equipe', async () => {
    const r = await admin.post('/api/contatos', { nome: 'Origem Um', telefone: '(31) 94000-0001' });
    assert.equal(r.status, 201, JSON.stringify(r.corpo));
    assert.equal(r.corpo.origemLead, 'Cadastro manual');
    assert.equal(r.corpo.fonte, null);
    const p = await admin.patch(`/api/contatos/${r.corpo.id}`, { fonte: 'Indicação' });
    assert.equal(p.status, 200, JSON.stringify(p.corpo));
    assert.equal(p.corpo.fonte, 'Indicação');
    assert.equal(p.corpo.origemLead, 'Indicação');
    // Atendente não edita contato (F-05).
    assert.equal((await atendente.patch(`/api/contatos/${r.corpo.id}`, { fonte: 'Google' })).status, 403);
    // A mudança fica no histórico do contato.
    const det = await admin.get(`/api/contatos/${r.corpo.id}`);
    assert.ok(JSON.stringify(det.corpo.historico).includes('De onde veio'));
  });

  test('anúncio identificado vence o que foi preenchido; sem identificador, nada é inventado', async () => {
    const sim = await admin.post('/api/simulador/mensagem-recebida', { telefone: '(31) 94000-0002', nome: 'Do Anúncio', texto: 'Oi' });
    assert.ok(sim.status < 300, JSON.stringify(sim.corpo));
    const ct = (await b.admin.query(`SELECT id, empresa_id FROM contato WHERE telefone_e164 = '+5531940000002'`)).rows[0];
    // Mensagem simulada não traz identificador de anúncio: a origem é o canal.
    assert.equal((await admin.get(`/api/contatos/${ct.id}`)).corpo.origemLead, 'Simulação');
    await admin.patch(`/api/contatos/${ct.id}`, { fonte: 'Instagram' });
    assert.equal((await admin.get(`/api/contatos/${ct.id}`)).corpo.origemLead, 'Instagram');
    const cv = (await b.admin.query('SELECT id FROM conversa WHERE contato_id = $1', [ct.id])).rows[0];
    await b.admin.query(
      `INSERT INTO atribuicao (empresa_id, contato_id, conversa_id, source_id, headline, origem_captura)
       VALUES ($1, $2, $3, '1202', 'Botox 20% off', 'teste')`, [ct.empresa_id, ct.id, cv.id]);
    const det = await admin.get(`/api/contatos/${ct.id}`);
    assert.equal(det.corpo.origemLead, 'Anúncio: Botox 20% off');
    assert.equal(det.corpo.fonte, 'Instagram', 'o preenchido continua guardado');
  });

  test('exportação usa a origem do lead', async () => {
    const r = await admin.postArquivo('/api/contatos/exportar', { busca: 'Origem Um' });
    assert.equal(r.status, 200);
    assert.ok(r.dados.toString('utf8').includes('Indicação'));
  });
});

describe('encerramento da oportunidade', () => {
  test('ganho grava a data de encerramento; reabrir limpa', async () => {
    const ct = (await admin.post('/api/contatos', { nome: 'Fecha', telefone: '(31) 94000-0003' })).corpo;
    const op = (await admin.post('/api/oportunidades', { contatoId: ct.id, titulo: 'Teste' })).corpo;
    const ganho = await admin.patch(`/api/oportunidades/${op.id}`, { statusComercial: 'ganho', valorFechadoCents: 1000, dataVenda: hoje() });
    assert.equal(ganho.status, 200, JSON.stringify(ganho.corpo));
    const lerEnc = async () => (await b.admin.query('SELECT encerrada_em FROM oportunidade WHERE id = $1', [op.id])).rows[0].encerrada_em;
    assert.ok(await lerEnc());
    await admin.patch(`/api/oportunidades/${op.id}`, { statusComercial: 'em_aberto' });
    assert.equal(await lerEnc(), null);
  });
});

describe('painel de resultados', () => {
  test('números do período num funil novo', async () => {
    const funil = (await admin.post('/api/funis', { nome: 'Painel', etapas: ['Entrada', 'Proposta'] })).corpo;
    const motivo = (await admin.get('/api/funil')).corpo.motivosPerda[0].id;
    const criar = async (nome: string, tel: string, fonte?: string) => {
      const ct = (await admin.post('/api/contatos', { nome, telefone: tel, ...(fonte ? { fonte } : {}) })).corpo;
      const op = await admin.post('/api/oportunidades', { contatoId: ct.id, titulo: nome, etapaId: funil.etapas[0].id, valorEstimadoCents: 50000 });
      assert.equal(op.status, 201, JSON.stringify(op.corpo));
      return op.corpo.id as string;
    };
    const a = await criar('P1', '(31) 94100-0001', 'Instagram');
    const bb = await criar('P2', '(31) 94100-0002', 'Instagram');
    const c = await criar('P3', '(31) 94100-0003', 'Google');
    await criar('P4', '(31) 94100-0004');
    await admin.patch(`/api/oportunidades/${a}`, { statusComercial: 'ganho', valorFechadoCents: 120000, valorRecebidoCents: 60000, dataVenda: hoje() });
    await admin.patch(`/api/oportunidades/${bb}`, { statusComercial: 'ganho', valorFechadoCents: 80000, dataVenda: hoje() });
    await admin.patch(`/api/oportunidades/${c}`, { statusComercial: 'perdido', motivoPerdaId: motivo });

    const r = await admin.get(`/api/resultados?de=${hoje()}&ate=${hoje()}&funil=${funil.id}`);
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    const t = r.corpo.totais;
    assert.equal(t.leadsNovos, 4);
    assert.equal(t.vendas, 2);
    assert.equal(t.perdas, 1);
    assert.equal(t.valorFechadoCents, 200000);
    assert.equal(t.valorRecebidoCents, 60000);
    assert.equal(t.ticketMedioCents, 100000);
    assert.equal(t.conversaoPct, 50);
    assert.equal(t.emAberto, 1);
    assert.equal(t.valorEmAbertoCents, 50000);
    assert.equal(r.corpo.funilNome, 'Painel');

    const insta = r.corpo.porOrigem.find((o: { origem: string }) => o.origem === 'Instagram');
    assert.deepEqual(insta, { origem: 'Instagram', leads: 2, vendas: 2, valorFechadoCents: 200000 });
    assert.ok(r.corpo.porOrigem.some((o: { origem: string }) => o.origem === 'Cadastro manual'));
    assert.equal(r.corpo.motivosPerda.reduce((s: number, m: { quantidade: number }) => s + m.quantidade, 0), 1);
    const patricia = r.corpo.porAtendente.find((x: { nome: string }) => x.nome.startsWith('Patrícia'));
    assert.equal(patricia.vendas, 2);
    assert.deepEqual(r.corpo.funilAtual.etapas.map((e: { etapa: string; quantidade: number }) => [e.etapa, e.quantidade]),
      [['Entrada', 1], ['Proposta', 0]]);
    assert.equal(r.corpo.porDia.length, 1);
    assert.deepEqual(r.corpo.porDia[0], { dia: hoje(), leads: 4, vendas: 2 });
  });

  test('primeira resposta: conta a conversa e o tempo; nota interna não é resposta', async () => {
    const url = `/api/resultados?de=${hoje()}&ate=${hoje()}`;
    const antes = (await admin.get(url)).corpo.totais;
    await admin.post('/api/simulador/mensagem-recebida', { telefone: '(31) 94200-0001', nome: 'Espera', texto: 'Oi' });
    const cv = (await b.admin.query(`SELECT cv.id FROM conversa cv JOIN contato c ON c.id = cv.contato_id WHERE c.telefone_e164 = '+5531942000001'`)).rows[0].id;
    await admin.post(`/api/conversas/${cv}/mensagens`, { texto: 'anotação', notaInterna: true });
    const meio = (await admin.get(url)).corpo.totais;
    assert.equal(meio.conversasNovas, antes.conversasNovas + 1);
    assert.equal(meio.semResposta, antes.semResposta + 1);
    const resp = await admin.post(`/api/conversas/${cv}/mensagens`, { texto: 'Olá!', notaInterna: false });
    assert.ok(resp.status < 300, JSON.stringify(resp.corpo));
    const depois = (await admin.get(url)).corpo.totais;
    assert.equal(depois.semResposta, antes.semResposta);
    assert.equal(typeof depois.primeiraRespostaMin, 'number');
  });

  test('atendente não vê; período inválido é recusado; cada empresa só vê a sua', async () => {
    assert.equal((await atendente.get(`/api/resultados?de=${hoje()}&ate=${hoje()}`)).status, 403);
    assert.equal((await admin.get('/api/resultados?de=2026-05-10&ate=2026-05-01')).status, 422);
    assert.equal((await admin.get('/api/resultados?de=2024-01-01&ate=2026-01-01')).status, 422);
    assert.equal((await admin.get('/api/resultados?de=ontem&ate=hoje')).status, 400);
    const h = await horizonte.get(`/api/resultados?de=${hoje()}&ate=${hoje()}`);
    assert.equal(h.status, 200);
    assert.ok(!h.corpo.porOrigem.some((o: { origem: string }) => o.origem === 'Instagram'), 'não vê os leads da Aurora');
  });
});
