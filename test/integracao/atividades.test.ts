/**
 * Testes de integração — atividades e próxima ação (C-08 a C-10).
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

let b: BancoTeste;
let api: ApiTeste;
let admin: Cliente;      // Patrícia (admin, Aurora)
let atendente: Cliente;  // Bruno (atendente, Aurora)
let horizonte: Cliente;  // Diego (outra empresa)
let brunoId: string;
let patriciaId: string;

before(async () => {
  b = await criarBancoTeste('atividades');
  api = await subirApi(b);
  admin = await api.entrar('patricia@aurora.demo');
  atendente = await api.entrar('bruno@aurora.demo');
  horizonte = await api.entrar('diego@horizonte.demo');
  brunoId = (await atendente.get('/api/sessao')).corpo.usuario.id;
  patriciaId = (await admin.get('/api/sessao')).corpo.usuario.id;
});

after(async () => {
  await api.fechar();
  await b.fechar();
});

const emHoras = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

/** Uma oportunidade em aberto da Aurora (e o contato dela). */
async function opAberta(): Promise<{ id: string; contatoId: string }> {
  const k = await admin.get('/api/kanban');
  const op = k.corpo.colunas.flatMap((c: { oportunidades: { id: string; contatoId: string }[] }) => c.oportunidades)[0];
  return { id: op.id, contatoId: op.contatoId };
}

describe('atividades', () => {
  test('cria atividade e a liga sozinha à oportunidade em aberto do contato', async () => {
    const op = await opAberta();
    const r = await admin.post('/api/atividades', { contatoId: op.contatoId, tipo: 'retorno', titulo: 'Mandar orçamento', venceEm: emHoras(2) });
    assert.equal(r.status, 201, JSON.stringify(r.corpo));
    assert.equal(r.corpo.oportunidadeId, op.id);
    assert.equal(r.corpo.responsavelId, patriciaId, 'sem responsável informado: quem criou');
    assert.equal(r.corpo.estado, 'pendente');
    assert.equal(r.corpo.atrasada, false);

    const o = await admin.get(`/api/oportunidades/${op.id}`);
    assert.ok(o.corpo.proximaAtividadeEm, 'a oportunidade passa a ter próxima ação');
    assert.equal(o.corpo.atividadeAtrasada, false);
  });

  test('vencida aparece como atrasada (calculado, não gravado) e conta no resumo', async () => {
    const op = await opAberta();
    const r = await admin.post('/api/atividades', { contatoId: op.contatoId, tipo: 'ligacao', venceEm: emHoras(-3) });
    assert.equal(r.corpo.atrasada, true);
    const atrasadas = await admin.get('/api/atividades?periodo=atrasadas&responsavel=eu');
    assert.ok(atrasadas.corpo.some((a: { id: string }) => a.id === r.corpo.id));
    const resumo = await admin.get('/api/atividades/resumo');
    assert.ok(resumo.corpo.atrasadas >= 1);
    assert.equal((await admin.get(`/api/oportunidades/${op.id}`)).corpo.atividadeAtrasada, true);
    const gravado = await b.admin.query('SELECT estado FROM atividade WHERE id = $1', [r.corpo.id]);
    assert.equal(gravado.rows[0].estado, 'pendente');
  });

  test('concluir registra quando e quem; reabrir limpa', async () => {
    const op = await opAberta();
    const a = (await admin.post('/api/atividades', { contatoId: op.contatoId, tipo: 'tarefa', venceEm: emHoras(1) })).corpo;
    const c = await admin.patch(`/api/atividades/${a.id}`, { estado: 'concluida' });
    assert.equal(c.status, 200);
    assert.equal(c.corpo.estado, 'concluida');
    assert.ok(c.corpo.concluidaEm);
    const quem = await b.admin.query('SELECT concluida_por_id FROM atividade WHERE id = $1', [a.id]);
    assert.equal(quem.rows[0].concluida_por_id, patriciaId);
    const de_novo = await admin.patch(`/api/atividades/${a.id}`, { estado: 'pendente' });
    assert.equal(de_novo.corpo.concluidaEm, null);
  });

  test('consulta: "não compareceu" é situação própria e encerra a atividade', async () => {
    const op = await opAberta();
    const a = (await admin.post('/api/atividades', { contatoId: op.contatoId, tipo: 'consulta', venceEm: emHoras(-1), duracaoMin: 60 })).corpo;
    assert.equal(a.duracaoMin, 60);
    const r = await admin.patch(`/api/atividades/${a.id}`, { situacao: 'nao_compareceu' });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.situacao, 'nao_compareceu');
    assert.equal(r.corpo.estado, 'concluida');
    const cancel = (await admin.post('/api/atividades', { contatoId: op.contatoId, tipo: 'consulta', venceEm: emHoras(5) })).corpo;
    const rc = await admin.patch(`/api/atividades/${cancel.id}`, { situacao: 'cancelado' });
    assert.equal(rc.corpo.estado, 'cancelada');
  });

  test('situação de agendamento em tarefa comum é recusada', async () => {
    const op = await opAberta();
    const a = (await admin.post('/api/atividades', { contatoId: op.contatoId, tipo: 'tarefa', venceEm: emHoras(1) })).corpo;
    const r = await admin.patch(`/api/atividades/${a.id}`, { situacao: 'realizado' });
    assert.equal(r.status, 422);
  });

  test('lista por contato e agenda "hoje" não mistura atrasadas', async () => {
    const op = await opAberta();
    const lista = await admin.get(`/api/atividades?contato=${op.contatoId}&periodo=pendentes`);
    assert.equal(lista.status, 200);
    assert.ok(lista.corpo.every((a: { contatoId: string; estado: string }) => a.contatoId === op.contatoId && a.estado === 'pendente'));
    const hoje = await admin.get('/api/atividades?periodo=hoje&responsavel=todos');
    assert.ok(hoje.corpo.every((a: { atrasada: boolean }) => !a.atrasada));
  });

  test('oportunidade sem nenhuma atividade pendente fica sem próxima ação', async () => {
    const ct = await admin.post('/api/contatos', { nome: 'Sem ação', telefone: '(31) 96000-0001' });
    const op = await admin.post('/api/oportunidades', { contatoId: ct.corpo.id, titulo: 'X' });
    assert.equal(op.corpo.proximaAtividadeEm, null);
    assert.equal(op.corpo.atividadeAtrasada, false);
  });

  test('apagar o contato apaga as atividades dele', async () => {
    const ct = await admin.post('/api/contatos', { nome: 'Vai sumir', telefone: '(31) 96000-0002' });
    const a = await admin.post('/api/atividades', { contatoId: ct.corpo.id, tipo: 'retorno', venceEm: emHoras(1) });
    assert.equal(a.status, 201);
    assert.equal((await admin.post('/api/contatos/excluir', { ids: [ct.corpo.id] })).status, 200);
    const resto = await b.admin.query('SELECT 1 FROM atividade WHERE id = $1', [a.corpo.id]);
    assert.equal(resto.rows.length, 0);
  });
});

describe('atividades — permissões e isolamento', () => {
  test('atendente cria só para si', async () => {
    const op = await opAberta();
    const propria = await atendente.post('/api/atividades', { contatoId: op.contatoId, tipo: 'retorno', venceEm: emHoras(1) });
    assert.equal(propria.status, 201);
    assert.equal(propria.corpo.responsavelId, brunoId);
    const alheia = await atendente.post('/api/atividades', { contatoId: op.contatoId, tipo: 'retorno', venceEm: emHoras(1), responsavelId: patriciaId });
    assert.equal(alheia.status, 403);
  });

  test('atendente não altera nem apaga atividade de outra pessoa', async () => {
    const op = await opAberta();
    const daPatricia = (await admin.post('/api/atividades', { contatoId: op.contatoId, tipo: 'retorno', venceEm: emHoras(1) })).corpo;
    assert.equal((await atendente.patch(`/api/atividades/${daPatricia.id}`, { estado: 'concluida' })).status, 403);
    assert.equal((await atendente.post(`/api/atividades/${daPatricia.id}/excluir`, {})).status, 403);
    const doBruno = (await atendente.post('/api/atividades', { contatoId: op.contatoId, tipo: 'retorno', venceEm: emHoras(1) })).corpo;
    assert.equal((await atendente.patch(`/api/atividades/${doBruno.id}`, { responsavelId: patriciaId })).status, 403);
    assert.equal((await atendente.patch(`/api/atividades/${doBruno.id}`, { estado: 'concluida' })).status, 200);
    assert.equal((await atendente.post(`/api/atividades/${doBruno.id}/excluir`, {})).status, 204);
  });

  test('admin passa atividade para outra pessoa', async () => {
    const op = await opAberta();
    const a = (await admin.post('/api/atividades', { contatoId: op.contatoId, tipo: 'retorno', venceEm: emHoras(1), responsavelId: brunoId })).corpo;
    assert.equal(a.responsavelId, brunoId);
    const minhas = await atendente.get('/api/atividades?responsavel=eu');
    assert.ok(minhas.corpo.some((x: { id: string }) => x.id === a.id));
  });

  test('outra empresa não vê, não altera e não cria em contato da Aurora', async () => {
    const op = await opAberta();
    const a = (await admin.post('/api/atividades', { contatoId: op.contatoId, tipo: 'retorno', venceEm: emHoras(1) })).corpo;
    const lista = await horizonte.get('/api/atividades?responsavel=todos');
    assert.ok(!lista.corpo.some((x: { id: string }) => x.id === a.id));
    assert.equal((await horizonte.patch(`/api/atividades/${a.id}`, { estado: 'concluida' })).status, 404);
    assert.equal((await horizonte.post('/api/atividades', { contatoId: op.contatoId, tipo: 'retorno', venceEm: emHoras(1) })).status, 404);
  });
});
