/**
 * Testes de integração — etiquetas e campos personalizados do contato (C-06).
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
  b = await criarBancoTeste('etiquetas_campos');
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
async function novoContato(nome: string): Promise<string> {
  seq++;
  const r = await admin.post('/api/contatos', { nome, telefone: `(31) 95${String(seq).padStart(3, '0')}-0000` });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  return r.corpo.id;
}

describe('etiquetas', () => {
  test('admin cria (com cor automática); nome repetido dá 409', async () => {
    const r = await admin.post('/api/etiquetas', { nome: 'VIP' });
    assert.equal(r.status, 201);
    assert.match(r.corpo.cor, /^#[0-9A-F]{6}$/i);
    assert.equal((await admin.post('/api/etiquetas', { nome: 'vip' })).status, 409);
    assert.equal((await atendente.post('/api/etiquetas', { nome: 'Minha' })).status, 403);
  });

  test('atendente põe e tira etiqueta; contato, conversa e lista mostram', async () => {
    const vip = (await admin.post('/api/etiquetas', { nome: 'Retorno' })).corpo;
    const ct = await novoContato('Ana Etiqueta');
    const r = await atendente.post(`/api/contatos/${ct}/etiquetas`, { etiquetas: [vip.id] });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.deepEqual(r.corpo.etiquetas.map((e: { nome: string }) => e.nome), ['Retorno']);
    assert.deepEqual((await admin.get(`/api/contatos/${ct}`)).corpo.etiquetas.map((e: { id: string }) => e.id), [vip.id]);
    const filtrados = await admin.get(`/api/contatos?etiqueta=${vip.id}`);
    assert.deepEqual(filtrados.corpo.map((c: { id: string }) => c.id), [ct]);
    const vazio = await atendente.post(`/api/contatos/${ct}/etiquetas`, { etiquetas: [] });
    assert.deepEqual(vazio.corpo.etiquetas, []);
  });

  test('editar o contato não apaga as etiquetas da resposta', async () => {
    const e = (await admin.post('/api/etiquetas', { nome: 'Indicação' })).corpo;
    const ct = await novoContato('Bia Edita');
    await admin.post(`/api/contatos/${ct}/etiquetas`, { etiquetas: [e.id] });
    const r = await admin.patch(`/api/contatos/${ct}`, { nome: 'Bia Editada' });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.etiquetas.length, 1);
  });

  test('em massa: põe e tira de vários; só admin', async () => {
    const e = (await admin.post('/api/etiquetas', { nome: 'Black Friday' })).corpo;
    const ids = [await novoContato('Massa 1'), await novoContato('Massa 2')];
    assert.equal((await atendente.post('/api/contatos/etiquetar', { ids, etiquetaId: e.id })).status, 403);
    const r = await admin.post('/api/contatos/etiquetar', { ids, etiquetaId: e.id });
    assert.equal(r.corpo.alterados, 2);
    assert.equal((await admin.post('/api/contatos/etiquetar', { ids, etiquetaId: e.id })).corpo.alterados, 0, 'repetir não duplica');
    assert.equal((await admin.post('/api/contatos/etiquetar', { ids, etiquetaId: e.id, remover: true })).corpo.alterados, 2);
  });

  test('funil filtra por etiqueta e o cartão mostra as etiquetas', async () => {
    const e = (await admin.post('/api/etiquetas', { nome: 'Quente' })).corpo;
    const k = await admin.get('/api/kanban');
    const op = k.corpo.colunas.flatMap((c: { oportunidades: { id: string; contatoId: string }[] }) => c.oportunidades)[0];
    await admin.post(`/api/contatos/${op.contatoId}/etiquetas`, { etiquetas: [e.id] });
    const f = await admin.get(`/api/kanban?etiqueta=${e.id}`);
    const ops = f.corpo.colunas.flatMap((c: { oportunidades: { id: string; contatoEtiquetas: { nome: string }[] }[] }) => c.oportunidades);
    assert.deepEqual(ops.map((o: { id: string }) => o.id), [op.id]);
    assert.deepEqual(ops[0].contatoEtiquetas.map((x: { nome: string }) => x.nome), ['Quente']);
  });

  test('apagar etiqueta tira de todos os contatos, que continuam existindo', async () => {
    const e = (await admin.post('/api/etiquetas', { nome: 'Temporária' })).corpo;
    const ct = await novoContato('Fica');
    await admin.post(`/api/contatos/${ct}/etiquetas`, { etiquetas: [e.id] });
    assert.equal((await admin.post(`/api/etiquetas/${e.id}/excluir`, {})).status, 204);
    const c = await admin.get(`/api/contatos/${ct}`);
    assert.equal(c.status, 200);
    assert.deepEqual(c.corpo.etiquetas, []);
  });
});

describe('campos personalizados', () => {
  test('admin cria campos; lista exige opções', async () => {
    assert.equal((await admin.post('/api/campos', { nome: 'Procedimento', tipo: 'selecao', opcoes: [] })).status, 422);
    const r = await admin.post('/api/campos', { nome: 'Procedimento', tipo: 'selecao', opcoes: ['Botox', 'Preenchimento', 'Botox'] });
    assert.equal(r.status, 201);
    assert.deepEqual(r.corpo.opcoes, ['Botox', 'Preenchimento'], 'opção repetida some');
    assert.equal((await atendente.post('/api/campos', { nome: 'X', tipo: 'texto' })).status, 403);
  });

  test('preencher, validar por tipo e apagar valor', async () => {
    const nasc = (await admin.post('/api/campos', { nome: 'Nascimento', tipo: 'data' })).corpo;
    const orc = (await admin.post('/api/campos', { nome: 'Orçamento', tipo: 'moeda' })).corpo;
    const ct = await novoContato('Carla Campos');
    const r = await admin.post(`/api/contatos/${ct}/campos`, { valores: { [nasc.id]: '1990-05-20', [orc.id]: '150000' } });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.campos[nasc.id], '1990-05-20');
    assert.equal(r.corpo.campos[orc.id], '150000');
    const ruim = await admin.post(`/api/contatos/${ct}/campos`, { valores: { [nasc.id]: '1990-02-31' } });
    assert.equal(ruim.status, 422);
    assert.match(ruim.corpo.mensagem, /Nascimento/);
    const limpo = await admin.post(`/api/contatos/${ct}/campos`, { valores: { [orc.id]: null } });
    assert.equal(limpo.corpo.campos[orc.id], undefined);
    assert.equal(limpo.corpo.campos[nasc.id], '1990-05-20');
  });

  test('atendente não preenche campo (não edita contato) mas vê os valores', async () => {
    const c = (await admin.post('/api/campos', { nome: 'Convênio', tipo: 'texto' })).corpo;
    const ct = await novoContato('Dani Leitura');
    await admin.post(`/api/contatos/${ct}/campos`, { valores: { [c.id]: 'Unimed' } });
    assert.equal((await atendente.post(`/api/contatos/${ct}/campos`, { valores: { [c.id]: 'Outro' } })).status, 403);
    assert.equal((await atendente.get(`/api/contatos/${ct}`)).corpo.campos[c.id], 'Unimed');
  });

  test('tirar opção da lista limpa quem a tinha; apagar campo apaga os valores', async () => {
    const c = (await admin.post('/api/campos', { nome: 'Turno', tipo: 'selecao', opcoes: ['Manhã', 'Tarde'] })).corpo;
    const ct = await novoContato('Eva Turno');
    await admin.post(`/api/contatos/${ct}/campos`, { valores: { [c.id]: 'Tarde' } });
    const e = await admin.patch(`/api/campos/${c.id}`, { opcoes: ['Manhã', 'Noite'] });
    assert.deepEqual(e.corpo.opcoes, ['Manhã', 'Noite']);
    assert.equal((await admin.get(`/api/contatos/${ct}`)).corpo.campos[c.id], undefined);
    await admin.post(`/api/contatos/${ct}/campos`, { valores: { [c.id]: 'Noite' } });
    assert.equal((await admin.post(`/api/campos/${c.id}/excluir`, {})).status, 204);
    const resto = await b.admin.query('SELECT 1 FROM contato_campo_valor WHERE campo_id = $1', [c.id]);
    assert.equal(resto.rows.length, 0);
  });

  test('exportação traz etiquetas e campos como colunas', async () => {
    const c = (await admin.post('/api/campos', { nome: 'Indicado por', tipo: 'texto' })).corpo;
    const e = (await admin.post('/api/etiquetas', { nome: 'Exportável' })).corpo;
    const ct = await novoContato('Fabi Export');
    await admin.post(`/api/contatos/${ct}/campos`, { valores: { [c.id]: 'Mariana' } });
    await admin.post(`/api/contatos/${ct}/etiquetas`, { etiquetas: [e.id] });
    const r = await admin.postArquivo('/api/contatos/exportar', { ids: [ct] });
    const texto = r.dados.toString('utf8');
    const [cab, linha] = texto.replace(/^﻿/, '').trim().split(/\r?\n/);
    assert.ok(cab!.includes('Etiquetas') && cab!.includes('Indicado por'), cab);
    assert.ok(linha!.includes('Exportável') && linha!.includes('Mariana'), linha);
  });

  test('outra empresa não vê nem usa etiquetas e campos da Aurora', async () => {
    const e = (await admin.post('/api/etiquetas', { nome: 'Secreta' })).corpo;
    const c = (await admin.post('/api/campos', { nome: 'Secreto', tipo: 'texto' })).corpo;
    assert.ok(!(await horizonte.get('/api/etiquetas')).corpo.some((x: { id: string }) => x.id === e.id));
    assert.ok(!(await horizonte.get('/api/campos')).corpo.some((x: { id: string }) => x.id === c.id));
    const ctH = (await horizonte.post('/api/contatos', { nome: 'Do Diego', telefone: '(41) 99111-2222' })).corpo.id;
    assert.equal((await horizonte.post(`/api/contatos/${ctH}/etiquetas`, { etiquetas: [e.id] })).status, 422);
    assert.equal((await horizonte.post(`/api/contatos/${ctH}/campos`, { valores: { [c.id]: 'x' } })).status, 422);
    assert.equal((await horizonte.patch(`/api/etiquetas/${e.id}`, { nome: 'Invadida' })).status, 404);
  });
});
