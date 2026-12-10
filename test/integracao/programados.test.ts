/**
 * Testes de integração — mensagem agendada e envio em massa (ritmo de 10/min).
 * A empresa de demonstração usa o canal simulado: aqui se prova a LÓGICA
 * (horário, ritmo, permissões, opt-out), não o envio por um WhatsApp real.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { despacharProgramados } from '../../server/servicos/programados.ts';
import { criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

let b: BancoTeste;
let api: ApiTeste;
let admin: Cliente;
let atendente: Cliente;
let horizonte: Cliente;

before(async () => {
  b = await criarBancoTeste('programados');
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
async function conversa(nome: string): Promise<string> {
  seq++;
  const r = await admin.post('/api/conversas/nova', { telefone: `(31) 96${String(seq).padStart(3, '0')}-1111`, nome });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  return r.corpo.conversaId;
}
const daquiA = (s: number) => new Date(Date.now() + s * 1000).toISOString();
const venceTudo = () => b.admin.query(`UPDATE envio_programado SET enviar_em = now() - interval '1 second' WHERE estado = 'pendente'`);

describe('mensagem agendada', () => {
  test('agenda, aparece na conversa e sai no horário (com as variáveis trocadas)', async () => {
    const cv = await conversa('Ana Agenda');
    const r = await atendente.post(`/api/conversas/${cv}/agendar`, { texto: 'Oi {{primeiro_nome}}, lembrete da consulta!', enviarEm: daquiA(3600) });
    assert.equal(r.status, 201, JSON.stringify(r.corpo));
    const lista = await atendente.get(`/api/conversas/${cv}/agendadas`);
    assert.equal(lista.corpo.length, 1);
    assert.equal((await despacharProgramados(false)).enviado, 0, 'antes da hora não sai');
    await venceTudo();
    assert.equal((await despacharProgramados(false)).enviado, 1);
    const m = (await b.admin.query(
      `SELECT texto, simulada, autor_id FROM mensagem WHERE conversa_id = $1 AND direcao = 'saida' AND NOT nota_interna`, [cv])).rows;
    assert.equal(m.length, 1);
    assert.equal(m[0].texto, 'Oi Ana, lembrete da consulta!');
    assert.equal(m[0].simulada, true, 'empresa de demonstração sem WhatsApp: simulada, e marcada como tal');
    assert.equal((await atendente.get(`/api/conversas/${cv}/agendadas`)).corpo.length, 0);
  });

  test('cancelar: atendente só as próprias; já enviada não cancela; horário passado é recusado', async () => {
    const cv = await conversa('Bia Cancela');
    const minha = (await admin.post(`/api/conversas/${cv}/agendar`, { texto: 'da Patrícia', enviarEm: daquiA(600) })).corpo;
    assert.equal((await atendente.post(`/api/agendadas/${minha.id}/cancelar`, {})).status, 403);
    assert.equal((await admin.post(`/api/agendadas/${minha.id}/cancelar`, {})).status, 204);
    await venceTudo();
    assert.equal((await despacharProgramados(false)).enviado, 0, 'cancelada não sai');
    assert.equal((await admin.post(`/api/conversas/${cv}/agendar`, { texto: 'x', enviarEm: daquiA(-3600) })).status, 422);
    assert.equal((await horizonte.post(`/api/conversas/${cv}/agendar`, { texto: 'x', enviarEm: daquiA(60) })).status, 404);
  });
});

describe('envio em massa', () => {
  test('ritmo: 1 a cada 4 s no mínimo e nunca mais de 10 por minuto', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      seq++;
      ids.push((await admin.post('/api/contatos', { nome: `Massa ${i}`, telefone: `(31) 95${String(seq).padStart(3, '0')}-2222` })).corpo.id);
    }
    const r = await admin.post('/api/campanhas', { nome: 'Black Friday', texto: 'Oi {{nome}}! Promoção hoje.', contatos: ids });
    assert.equal(r.status, 201, JSON.stringify(r.corpo));
    assert.equal(r.corpo.destinatarios, 12);
    // Horários já nascem espaçados: 11 intervalos de 4 a 8 s.
    const dur = (Date.parse(r.corpo.terminaPrevistoEm) - Date.now()) / 1000;
    assert.ok(dur >= 11 * 4 - 2 && dur <= 11 * 8 + 2, `duração prevista ${dur}s`);
    const gaps = (await b.admin.query(
      `SELECT extract(epoch FROM enviar_em - lag(enviar_em) OVER (ORDER BY enviar_em)) AS g FROM envio_programado WHERE campanha_id = $1`,
      [r.corpo.campanhaId])).rows.slice(1).map((x) => Number(x.g));
    assert.ok(gaps.every((g) => g >= 3.99 && g <= 8.01), `intervalos ${gaps}`);

    // Mesmo com tudo atrasado (servidor parado), o banco segura o ritmo.
    await venceTudo();
    assert.equal((await despacharProgramados(false)).enviado, 1);
    assert.equal((await despacharProgramados(false)).enviado, 0, 'menos de 4 s depois: nada');
    // Simula 10 envios nos últimos 60 s.
    await b.admin.query(
      `UPDATE envio_programado SET estado = 'enviado', tentado_em = now() - interval '20 seconds'
        WHERE id IN (SELECT id FROM envio_programado WHERE campanha_id = $1 AND estado = 'pendente' ORDER BY enviar_em LIMIT 9)`,
      [r.corpo.campanhaId]);
    await b.admin.query(`UPDATE envio_programado SET tentado_em = now() - interval '20 seconds' WHERE campanha_id = $1 AND estado = 'enviado'`, [r.corpo.campanhaId]);
    assert.equal((await despacharProgramados(false)).enviado, 0, '10 no último minuto: espera');
    await b.admin.query(`UPDATE envio_programado SET tentado_em = now() - interval '61 seconds' WHERE campanha_id = $1 AND estado = 'enviado'`, [r.corpo.campanhaId]);
    assert.equal((await despacharProgramados(false)).enviado, 1, 'passou o minuto: volta a sair');

    const lista = (await admin.get('/api/campanhas')).corpo;
    const camp = lista.find((x: { id: string }) => x.id === r.corpo.campanhaId);
    assert.equal(camp.total, 12);
    assert.equal(camp.enviados, 11);
    assert.equal(camp.pendentes, 1);
    assert.equal((await admin.post(`/api/campanhas/${r.corpo.campanhaId}/cancelar`, {})).status, 204);
    const depois = (await admin.get('/api/campanhas')).corpo.find((x: { id: string }) => x.id === r.corpo.campanhaId);
    assert.equal(depois.pendentes, 0);
    assert.equal(depois.cancelados, 1);
    assert.ok(depois.canceladaEm);
    // A mensagem saiu com o nome de cada contato.
    const t = (await b.admin.query(
      `SELECT m.texto FROM envio_programado p JOIN mensagem m ON m.id = p.mensagem_id WHERE p.campanha_id = $1 LIMIT 1`, [r.corpo.campanhaId])).rows[0];
    assert.match(t.texto, /^Oi Massa \d+! Promoção hoje\.$/);
  });

  test('quem pediu para não receber fica de fora', async () => {
    seq++;
    const a = (await admin.post('/api/contatos', { nome: 'Quer', telefone: `(31) 94${String(seq).padStart(3, '0')}-3333` })).corpo.id;
    seq++;
    const bb = (await admin.post('/api/contatos', { nome: 'Não quer', telefone: `(31) 94${String(seq).padStart(3, '0')}-3333` })).corpo.id;
    await b.admin.query('UPDATE contato SET opt_out = true WHERE id = $1', [bb]);
    const r = await admin.post('/api/campanhas', { nome: 'Teste opt-out', texto: 'Oi', contatos: [a, bb] });
    assert.equal(r.corpo.destinatarios, 1);
    assert.equal(r.corpo.ignorados, 1);
  });

  test('atendente não faz envio em massa; empresa sem WhatsApp conectado é avisada', async () => {
    assert.equal((await atendente.get('/api/campanhas')).status, 403);
    assert.equal((await atendente.post('/api/campanhas', { nome: 'x', texto: 'x', contatos: [] })).status, 403);
    // Horizonte não é empresa de demonstração e não tem WhatsApp conectado.
    await b.admin.query(`UPDATE empresa SET modo_demo = false WHERE nome ILIKE '%Horizonte%'`);
    const ct = (await horizonte.post('/api/contatos', { nome: 'H', telefone: '(11) 98888-1212' })).corpo.id;
    const r = await horizonte.post('/api/campanhas', { nome: 'x', texto: 'x', contatos: [ct] });
    assert.equal(r.status, 409);
    assert.equal(r.corpo.erro, 'whatsapp_desconectado');
    // Contato de outra empresa não entra.
    const outra = await admin.post('/api/campanhas', { nome: 'x', texto: 'x', contatos: [ct] });
    assert.equal(outra.status, 422);
  });
});
