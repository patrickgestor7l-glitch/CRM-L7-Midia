/**
 * Testes de integração — respostas rápidas (I-09).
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
  b = await criarBancoTeste('respostas_rapidas');
  api = await subirApi(b);
  admin = await api.entrar('patricia@aurora.demo');
  atendente = await api.entrar('bruno@aurora.demo');
  horizonte = await api.entrar('diego@horizonte.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
});

describe('respostas rápidas', () => {
  test('admin cria; atalho é normalizado (sem acento, minúsculo, sem barra)', async () => {
    const r = await admin.post('/api/respostas-rapidas', { atalho: '/Preço Botox', titulo: 'Preço do botox', texto: 'Oi {{primeiro_nome}}! O botox sai por R$ 1.200.' });
    assert.equal(r.status, 201, JSON.stringify(r.corpo));
    assert.equal(r.corpo.atalho, 'preco-botox');
    const lista = await atendente.get('/api/respostas-rapidas');
    assert.equal(lista.status, 200);
    assert.ok(lista.corpo.some((x: { atalho: string }) => x.atalho === 'preco-botox'), 'atendente vê e usa');
  });

  test('atalho repetido na mesma empresa é recusado com 409', async () => {
    await admin.post('/api/respostas-rapidas', { atalho: 'endereco', titulo: 'Endereço', texto: 'Rua A, 100' });
    const r = await admin.post('/api/respostas-rapidas', { atalho: 'Endereço', titulo: 'Outro', texto: 'Rua B' });
    assert.equal(r.status, 409);
    assert.equal(r.corpo.erro, 'atalho_existente');
  });

  test('atalho só com símbolos e texto vazio são recusados', async () => {
    assert.equal((await admin.post('/api/respostas-rapidas', { atalho: '!!!', titulo: 'X', texto: 'Y' })).status, 422);
    assert.equal((await admin.post('/api/respostas-rapidas', { atalho: 'ok', titulo: 'X', texto: '   ' })).status, 400);
  });

  test('admin edita e apaga', async () => {
    const c = (await admin.post('/api/respostas-rapidas', { atalho: 'horario', titulo: 'Horário', texto: 'Seg a sex' })).corpo;
    const e = await admin.patch(`/api/respostas-rapidas/${c.id}`, { texto: 'Seg a sáb, 8h às 18h' });
    assert.equal(e.status, 200);
    assert.equal(e.corpo.texto, 'Seg a sáb, 8h às 18h');
    assert.equal((await admin.post(`/api/respostas-rapidas/${c.id}/excluir`, {})).status, 204);
    assert.equal((await admin.post(`/api/respostas-rapidas/${c.id}/excluir`, {})).status, 404);
  });

  test('atendente não cria, não edita e não apaga', async () => {
    const c = (await admin.post('/api/respostas-rapidas', { atalho: 'pix', titulo: 'Pix', texto: 'Chave pix: ...' })).corpo;
    assert.equal((await atendente.post('/api/respostas-rapidas', { atalho: 'meu', titulo: 'X', texto: 'Y' })).status, 403);
    assert.equal((await atendente.patch(`/api/respostas-rapidas/${c.id}`, { texto: 'Z' })).status, 403);
    assert.equal((await atendente.post(`/api/respostas-rapidas/${c.id}/excluir`, {})).status, 403);
  });

  test('outra empresa não vê nem altera, e pode usar o mesmo atalho', async () => {
    const c = (await admin.post('/api/respostas-rapidas', { atalho: 'agendar', titulo: 'Agendar', texto: 'Qual dia?' })).corpo;
    const lista = await horizonte.get('/api/respostas-rapidas');
    assert.ok(!lista.corpo.some((x: { id: string }) => x.id === c.id));
    assert.equal((await horizonte.patch(`/api/respostas-rapidas/${c.id}`, { texto: 'invadido' })).status, 404);
    assert.equal((await horizonte.post('/api/respostas-rapidas', { atalho: 'agendar', titulo: 'Agendar', texto: 'Outra' })).status, 201);
  });
});
