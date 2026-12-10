/**
 * Testes de integração — automações de mensagem (lembrete, follow-up, fora do
 * horário, boas-vindas, pós-venda). Empresa de demonstração: as mensagens saem
 * pelo canal simulado; aqui se prova a LÓGICA de disparo e de parada.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { despacharProgramados } from '../../server/servicos/programados.ts';
import { rodarAutomacoes } from '../../server/servicos/automacoes.ts';
import { ajustarJanela, dentroDoExpediente, modeloInicial, normalizarResposta } from '../../server/compartilhado/automacoes.ts';
import { criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

let b: BancoTeste;
let api: ApiTeste;
let admin: Cliente;
let atendente: Cliente;
let horizonte: Cliente;

before(async () => {
  b = await criarBancoTeste('automacoes');
  api = await subirApi(b);
  admin = await api.entrar('patricia@aurora.demo');
  atendente = await api.entrar('bruno@aurora.demo');
  horizonte = await api.entrar('diego@horizonte.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
});

let seq = 0;
const novoTel = () => { seq++; return `(31) 97${String(seq).padStart(3, '0')}-${String(1000 + seq)}`; };
async function conversa(nome: string): Promise<{ conversaId: string; contatoId: string; tel: string }> {
  const tel = novoTel();
  const r = await admin.post('/api/conversas/nova', { telefone: tel, nome });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  return { ...r.corpo, tel };
}
async function leadManda(tel: string, texto: string, nome?: string) {
  const r = await admin.post('/api/simulador/mensagem-recebida', { telefone: tel, texto, ...(nome ? { nome } : {}) });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  return r.corpo as { conversaId: string; contatoId: string; oportunidadeId: string | null };
}
const equipeManda = async (conversaId: string, texto: string) =>
  assert.equal((await admin.post(`/api/conversas/${conversaId}/mensagens`, { texto, notaInterna: false })).status, 201);
async function criar(tipo: string, mudar: (m: any) => void = () => {}) {
  const m = modeloInicial(tipo as never) as any;
  mudar(m);
  const r = await admin.post('/api/automacoes', { tipo, ...m });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  assert.equal(r.corpo.ativa, false, 'nasce desligada');
  const l = await admin.post(`/api/automacoes/${r.corpo.id}/ligar`, { ativa: true });
  assert.equal(l.status, 200);
  return r.corpo.id as string;
}
const desligar = (id: string) => admin.post(`/api/automacoes/${id}/ligar`, { ativa: false });
const vencer = () => b.admin.query(`UPDATE envio_programado SET enviar_em = now() - interval '1 second' WHERE estado = 'pendente'`);
const envios = (contatoId: string) => b.admin.query<{ estado: string; texto: string; erro: string | null; passo: number; enviar_em: Date }>(
  `SELECT p.estado, p.texto, p.erro, p.passo, p.enviar_em FROM envio_programado p WHERE p.contato_id = $1 AND p.automacao_execucao_id IS NOT NULL ORDER BY p.enviar_em, p.passo`,
  [contatoId]).then((r) => r.rows);
const execucoes = (automacaoId: string) => b.admin.query<{ estado: string; motivo_parada: string | null; contato_id: string }>(
  'SELECT estado, motivo_parada, contato_id FROM automacao_execucao WHERE automacao_id = $1 ORDER BY iniciada_em', [automacaoId]).then((r) => r.rows);

describe('contas de horário', () => {
  const fuso = 'America/Sao_Paulo';
  test('janela de envio empurra para o próximo horário permitido', () => {
    const janela = { dias: [1, 2, 3, 4, 5], inicio: '09:00', fim: '18:00' };
    // Sábado 13/12/2026 15:00 em SP (18:00Z) → segunda 15/12 09:00 (12:00Z).
    assert.equal(ajustarJanela(new Date('2026-12-12T18:00:00Z'), janela, fuso).toISOString(), '2026-12-14T12:00:00.000Z');
    // Quinta 07:00 → mesma quinta 09:00.
    assert.equal(ajustarJanela(new Date('2026-12-10T10:00:00Z'), janela, fuso).toISOString(), '2026-12-10T12:00:00.000Z');
    // Dentro da janela: não mexe.
    assert.equal(ajustarJanela(new Date('2026-12-10T15:00:00Z'), janela, fuso).toISOString(), '2026-12-10T15:00:00.000Z');
    // Sexta 19:00 → segunda 09:00.
    assert.equal(ajustarJanela(new Date('2026-12-11T22:00:00Z'), janela, fuso).toISOString(), '2026-12-14T12:00:00.000Z');
  });
  test('expediente e resposta normalizada', () => {
    const exp = [null, { inicio: '08:00', fim: '18:00' }, null, null, null, null, null];
    assert.equal(dentroDoExpediente(new Date('2026-12-14T12:00:00Z'), exp, fuso), true); // segunda 09:00
    assert.equal(dentroDoExpediente(new Date('2026-12-14T22:00:00Z'), exp, fuso), false); // segunda 19:00
    assert.equal(normalizarResposta('  Sim!! ✅ '), 'sim');
    assert.equal(normalizarResposta('Não posso'), 'nao posso');
  });
});

describe('cadastro de automações', () => {
  test('só admin/supervisor; validação de passos e configuração; outra empresa não vê', async () => {
    const m = modeloInicial('follow_up');
    assert.equal((await atendente.post('/api/automacoes', { tipo: 'follow_up', ...m })).status, 403);
    assert.equal((await atendente.get('/api/automacoes')).status, 403);
    const fora = await admin.post('/api/automacoes', { tipo: 'follow_up', ...m, passos: [{ minutos: 600, texto: 'a' }, { minutos: 60, texto: 'b' }] });
    assert.equal(fora.status, 422);
    assert.match(fora.corpo.mensagem, /depois da anterior/);
    const janelaRuim = await admin.post('/api/automacoes', { tipo: 'follow_up', ...m, config: { ...m.config, janela: { dias: [1], inicio: '18:00', fim: '08:00' } } });
    assert.equal(janelaRuim.status, 422);
    const pos = modeloInicial('pos_venda');
    assert.equal((await admin.post('/api/automacoes', { tipo: 'pos_venda', ...pos, config: { ...pos.config, gatilho: 'etapa', etapaId: null } })).status, 422);
    const ok = await admin.post('/api/automacoes', { tipo: 'follow_up', ...m });
    assert.equal(ok.status, 201);
    assert.equal((await horizonte.get(`/api/automacoes/${ok.corpo.id}/execucoes`)).status, 404);
    assert.ok(!(await horizonte.get('/api/automacoes')).corpo.some((a: { id: string }) => a.id === ok.corpo.id));
    assert.equal((await admin.post(`/api/automacoes/${ok.corpo.id}/excluir`, {})).status, 204);
  });
});

describe('follow-up', () => {
  test('sequência sai enquanto o lead não responde; para quando ele responde; recomeça da nova mensagem da equipe', async () => {
    const id = await criar('follow_up', (m) => {
      m.config.janela = null;
      m.passos = [{ minutos: 10, texto: 'Oi {{primeiro_nome}}, viu minha mensagem?' }, { minutos: 30, texto: 'Segunda tentativa' }];
    });
    const { conversaId, contatoId, tel } = await conversa('Carla Silva');
    // Lead com oportunidade em aberto (follow-up só vale para lead em negociação).
    await leadManda(tel, 'Quanto custa?');
    await equipeManda(conversaId, 'Custa R$ 500. Quer agendar?');
    await rodarAutomacoes();
    let e = await envios(contatoId);
    assert.equal(e.length, 2);
    assert.ok(e.every((x) => x.estado === 'pendente'));
    assert.ok(e[0]!.enviar_em.getTime() > Date.now() + 8 * 60_000, 'primeira mensagem só daqui a ~10 min');
    await rodarAutomacoes();
    assert.equal((await envios(contatoId)).length, 2, 'o mesmo gatilho não dispara duas vezes');

    // Vence a primeira: sai, marcada como da automação.
    await b.admin.query(`UPDATE envio_programado SET enviar_em = now() - interval '1 second' WHERE contato_id = $1 AND passo = 0`, [contatoId]);
    assert.equal((await despacharProgramados(false)).enviado, 1);
    const m = (await b.admin.query(
      `SELECT texto, autor_id, automacao_id FROM mensagem WHERE conversa_id = $1 AND automacao_id IS NOT NULL`, [conversaId])).rows;
    assert.equal(m.length, 1);
    assert.equal(m[0].texto, 'Oi Carla, viu minha mensagem?');
    assert.equal(m[0].autor_id, null);
    const thread = await admin.get(`/api/conversas/${conversaId}`);
    assert.ok(JSON.stringify(thread.corpo).includes('Automação · '), 'a conversa mostra que veio da automação');
    // A mensagem da automação não vira novo gatilho.
    await rodarAutomacoes();
    assert.equal((await execucoes(id)).length, 1);

    // O lead responde: a segunda não sai, nem se o ciclo atrasar.
    await leadManda(tel, 'Vi sim, deixa eu pensar');
    await vencer();
    await despacharProgramados(false);
    e = await envios(contatoId);
    assert.equal(e[1]!.estado, 'cancelado');
    assert.equal(e[1]!.erro, 'O lead respondeu.');
    assert.equal((await execucoes(id))[0]!.estado, 'parada');

    // Equipe responde de novo: nova sequência a partir dessa mensagem.
    await equipeManda(conversaId, 'Fico no aguardo!');
    await rodarAutomacoes();
    assert.equal((await execucoes(id)).length, 2);
    await desligar(id);
    e = await envios(contatoId);
    assert.ok(e.filter((x) => x.estado === 'pendente').length === 0, 'desligar cancela o que estava esperando');
  });

  test('filtros: etiqueta que impede, ganha ou perdida para, e não age sobre conversas anteriores à ativação', async () => {
    const antes = await conversa('Diana Antiga');
    await leadManda(antes.tel, 'oi');
    await equipeManda(antes.conversaId, 'mensagem antes de ligar');
    const etq = (await admin.post('/api/etiquetas', { nome: 'Não incomodar', cor: '#B42318' })).corpo;
    const id = await criar('follow_up', (m) => { m.config.janela = null; m.config.semEtiquetaIds = [etq.id]; m.passos = [{ minutos: 10, texto: 'x' }, { minutos: 20, texto: 'y' }]; });
    await rodarAutomacoes();
    assert.equal((await envios(antes.contatoId)).length, 0, 'ligar não dispara para o passado');

    const lead = await conversa('Elisa Venda');
    const chegada = await leadManda(lead.tel, 'quero comprar');
    await equipeManda(lead.conversaId, 'ótimo!');
    await rodarAutomacoes();
    assert.equal((await envios(lead.contatoId)).length, 2);
    // Ganhou a venda → para.
    const hoje = new Date().toISOString().slice(0, 10);
    assert.equal((await admin.patch(`/api/oportunidades/${chegada.oportunidadeId}`, { statusComercial: 'ganho', valorFechadoCents: 10000, dataVenda: hoje })).status, 200);
    await rodarAutomacoes();
    assert.ok((await envios(lead.contatoId)).every((x) => x.estado === 'cancelado'));
    assert.match((await execucoes(id)).find((x) => x.contato_id === lead.contatoId)!.motivo_parada!, /ganha ou perdida/);

    const bloqueado = await conversa('Fábio Etiqueta');
    await leadManda(bloqueado.tel, 'oi');
    assert.equal((await admin.post(`/api/contatos/${bloqueado.contatoId}/etiquetas`, { etiquetas: [etq.id] })).status, 200);
    await equipeManda(bloqueado.conversaId, 'olá');
    await rodarAutomacoes();
    assert.equal((await envios(bloqueado.contatoId)).length, 0, 'contato com etiqueta proibida não entra');
    await desligar(id);
  });
});

describe('lembrete de agendamento', () => {
  test('agenda antes da consulta; remarcar refaz; resposta "sim" confirma e responde', async () => {
    const id = await criar('lembrete_agendamento', (m) => {
      m.passos = [{ minutos: 1440, texto: 'Amanhã: {{agendamento}} {{data}} às {{hora}}. 1 confirma, 2 remarca.' }, { minutos: 60, texto: 'Daqui a pouco, {{hora}}!' }];
    });
    const { contatoId, tel } = await conversa('Gabi Consulta');
    const vence = new Date(Date.now() + 3 * 3600_000);
    const at = (await admin.post('/api/atividades', { contatoId, tipo: 'consulta', venceEm: vence.toISOString() })).corpo;
    await rodarAutomacoes();
    let e = await envios(contatoId);
    assert.equal(e.length, 1, 'o de 24 h antes já passou: só o de 1 h antes');
    assert.ok(Math.abs(e[0]!.enviar_em.getTime() - (vence.getTime() - 3600_000)) < 1000);

    // Mudou o horário: o lembrete antigo para e um novo é agendado.
    const nova = new Date(Date.now() + 30 * 3600_000);
    assert.equal((await admin.patch(`/api/atividades/${at.id}`, { venceEm: nova.toISOString() })).status, 200);
    await rodarAutomacoes();
    e = await envios(contatoId);
    assert.equal(e.filter((x) => x.estado === 'cancelado').length, 1);
    assert.equal(e.filter((x) => x.estado === 'pendente').length, 2);
    const hora = nova.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
    assert.ok(e.some((x) => x.texto.includes(`consulta`) && x.texto.includes(hora)), 'variáveis do agendamento trocadas');

    await b.admin.query(`UPDATE envio_programado SET enviar_em = now() - interval '1 second' WHERE contato_id = $1 AND passo = 0 AND estado = 'pendente'`, [contatoId]);
    assert.equal((await despacharProgramados(false)).enviado, 1);
    // Lead responde "Sim!" → confirmado, nota para a equipe e resposta automática.
    await leadManda(tel, 'Sim!');
    const atv = (await b.admin.query('SELECT situacao FROM atividade WHERE id = $1', [at.id])).rows[0];
    assert.equal(atv.situacao, 'confirmado');
    const nota = (await b.admin.query(
      `SELECT texto FROM mensagem m JOIN conversa cv ON cv.id = m.conversa_id WHERE cv.contato_id = $1 AND m.nota_interna`, [contatoId])).rows;
    assert.ok(nota.some((n) => n.texto.includes('confirmou')));
    e = await envios(contatoId);
    assert.ok(e.some((x) => x.passo === -1 && x.estado === 'pendente' && x.texto.includes('confirmada')));
    // O lembrete de 1 h antes continua valendo (consulta confirmada segue de pé).
    assert.ok(e.some((x) => x.passo === 1 && x.estado === 'pendente'));

    // Consulta cancelada: nada mais sai.
    await admin.patch(`/api/atividades/${at.id}`, { estado: 'cancelada' });
    await vencer();
    await despacharProgramados(false);
    assert.ok((await envios(contatoId)).filter((x) => x.passo === 1).every((x) => x.estado === 'cancelado'));
    await desligar(id);
  });

  test('"2" pede remarcação: nota para a equipe, consulta não é confirmada', async () => {
    const id = await criar('lembrete_agendamento', (m) => { m.passos = [{ minutos: 20, texto: 'Lembrete!' }]; });
    const { contatoId, tel } = await conversa('Helena Remarca');
    const at = (await admin.post('/api/atividades', { contatoId, tipo: 'consulta', venceEm: new Date(Date.now() + 30 * 60_000).toISOString() })).corpo;
    await rodarAutomacoes();
    await vencer();
    assert.equal((await despacharProgramados(false)).enviado, 1);
    await leadManda(tel, '2');
    assert.equal((await b.admin.query('SELECT situacao FROM atividade WHERE id = $1', [at.id])).rows[0].situacao, null);
    const nota = (await b.admin.query(
      `SELECT texto FROM mensagem m JOIN conversa cv ON cv.id = m.conversa_id WHERE cv.contato_id = $1 AND m.nota_interna`, [contatoId])).rows;
    assert.ok(nota.some((n) => n.texto.includes('REMARCAR')));
    await desligar(id);
  });
});

describe('fora do horário e boas-vindas', () => {
  test('fora do horário responde uma vez por intervalo; dentro do horário não responde', async () => {
    const fechado = await criar('fora_horario', (m) => { m.config.expediente = [null, null, null, null, null, null, null]; m.config.intervaloHoras = 12; });
    const tel = novoTel();
    const r = await leadManda(tel, 'Oi, tem horário?', 'Iara Noite');
    await leadManda(tel, 'Alguém?');
    const e = await envios(r.contatoId);
    assert.equal(e.length, 1, 'uma resposta só, mesmo com duas mensagens');
    await desligar(fechado);

    const aberto = await criar('fora_horario', (m) => {
      m.config.expediente = Array.from({ length: 7 }, () => ({ inicio: '00:00', fim: '23:59' }));
    });
    const r2 = await leadManda(novoTel(), 'Bom dia');
    assert.equal((await envios(r2.contatoId)).length, 0);
    await desligar(aberto);
  });

  test('boas-vindas só na primeira mensagem; não sai se a equipe responder antes', async () => {
    const id = await criar('boas_vindas', (m) => { m.passos = [{ minutos: 5, texto: '{{saudacao}}! Bem-vindo(a) à {{empresa}}.' }]; });
    const tel = novoTel();
    const r = await leadManda(tel, 'Olá', 'João Novo');
    await leadManda(tel, 'Tudo bem?');
    assert.equal((await envios(r.contatoId)).length, 1);
    await equipeManda(r.conversaId, 'Oi João, sou a Patrícia!');
    await vencer();
    await despacharProgramados(false);
    const e = await envios(r.contatoId);
    assert.equal(e[0]!.estado, 'cancelado');
    assert.equal(e[0]!.erro, 'A equipe já respondeu.');

    // Outro lead novo, sem resposta da equipe: sai.
    const r2 = await leadManda(novoTel(), 'Oi', 'Karina');
    await vencer();
    assert.equal((await despacharProgramados(false)).enviado, 1);
    const txt = (await b.admin.query(`SELECT texto FROM mensagem WHERE conversa_id = $1 AND automacao_id IS NOT NULL`, [r2.conversaId])).rows[0].texto;
    assert.match(txt, /^(Bom dia|Boa tarde|Boa noite)! Bem-vindo\(a\) à Clínica Aurora Estética\.$/i);
    await desligar(id);
  });
});

describe('pós-venda', () => {
  test('venda ganha agenda o pedido de avaliação com o link; reabrir a venda para', async () => {
    const id = await criar('pos_venda', (m) => {
      m.config.janela = null;
      m.config.linkAvaliacao = 'https://g.page/r/aurora/review';
      m.passos = [{ minutos: 60, texto: 'Avalie: {{link_avaliacao}}' }, { minutos: 1440 * 120, texto: 'Hora do retorno!' }];
    });
    const r = await leadManda(novoTel(), 'Quero fechar', 'Lara Cliente');
    const hoje = new Date().toISOString().slice(0, 10);
    await admin.patch(`/api/oportunidades/${r.oportunidadeId}`, { statusComercial: 'ganho', valorFechadoCents: 50000, dataVenda: hoje });
    await rodarAutomacoes();
    let e = await envios(r.contatoId);
    assert.equal(e.length, 2);
    assert.equal(e[0]!.texto, 'Avalie: https://g.page/r/aurora/review');
    // Editar a automação refaz o que ainda não tinha saído, com o texto novo.
    const atual = (await admin.get('/api/automacoes')).corpo.find((a: { id: string }) => a.id === id);
    const ed = await admin.patch(`/api/automacoes/${id}`, { tipo: 'pos_venda', nome: atual.nome, config: atual.config, passos: [{ minutos: 60, texto: 'Nova: {{link_avaliacao}}' }] });
    assert.equal(ed.status, 200, JSON.stringify(ed.corpo));
    await rodarAutomacoes();
    e = await envios(r.contatoId);
    assert.equal(e.length, 1);
    assert.equal(e[0]!.texto, 'Nova: https://g.page/r/aurora/review');

    await admin.patch(`/api/oportunidades/${r.oportunidadeId}`, { statusComercial: 'em_aberto' });
    await rodarAutomacoes();
    assert.equal((await envios(r.contatoId))[0]!.estado, 'cancelado');
    const lista = await admin.get(`/api/automacoes/${id}/execucoes`);
    assert.equal(lista.status, 200);
    assert.match(lista.corpo[0].motivoParada, /reaberta/);
    await desligar(id);
  });
});
