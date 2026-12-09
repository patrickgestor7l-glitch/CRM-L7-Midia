import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { traduzirEventoEvolutionApi } from '../../server/integracao/evolution-api/traduzir.ts';
import { provedorParaNovasConexoes } from '../../server/servicos/provedores.ts';

const up = (key: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  event: 'messages.upsert',
  data: { key: { remoteJid: '5511@s.whatsapp.net', fromMe: false, id: 'A1', ...key }, pushName: 'Ana', message: { conversation: 'oi' }, messageTimestamp: 1796900000, ...extra },
});
const msg = (r: ReturnType<typeof traduzirEventoEvolutionApi>) => (r as any).payload.message;

describe('traduzir evolution api', () => {
  test('texto simples: timestamp em ms, tipo, nome', () => {
    const r = traduzirEventoEvolutionApi(up({}));
    assert.equal(r.tipo, 'payload');
    assert.equal((r as any).payload.EventType, 'messages');
    assert.equal(msg(r).id, 'A1');
    assert.equal(msg(r).text, 'oi');
    assert.equal(msg(r).messageType, 'text');
    assert.equal(msg(r).senderName, 'Ana');
    assert.equal(msg(r).messageTimestamp, 1796900000 * 1000);
  });

  test('aceita o nome do evento nas duas grafias', () => {
    assert.equal(traduzirEventoEvolutionApi({ ...up({}), event: 'MESSAGES_UPSERT' }).tipo, 'payload');
  });

  test('mensagem nossa: pushName "Você" não vira nome de contato', () => {
    const r = traduzirEventoEvolutionApi(up({ fromMe: true }, { pushName: 'Você' }));
    assert.equal(msg(r).fromMe, true);
    assert.equal(msg(r).senderName, undefined);
  });

  test('texto estendido, legenda de imagem e @lid com número real', () => {
    assert.equal(msg(traduzirEventoEvolutionApi(up({}, { message: { extendedTextMessage: { text: 'link' } } }))).text, 'link');
    const img = msg(traduzirEventoEvolutionApi(up({}, { message: { imageMessage: { caption: 'foto' } } })));
    assert.equal(img.messageType, 'imagem');
    assert.equal(img.text, 'foto');
    assert.equal(msg(traduzirEventoEvolutionApi(up({ remoteJid: '9@lid', remoteJidAlt: '5511777@s.whatsapp.net' }))).chatid, '5511777@s.whatsapp.net');
  });

  test('grupo é marcado; broadcast é ignorado', () => {
    assert.equal(msg(traduzirEventoEvolutionApi(up({ remoteJid: '1@g.us' }))).isGroup, true);
    assert.equal(traduzirEventoEvolutionApi(up({ remoteJid: 'status@broadcast' })).tipo, 'ignorado');
  });

  test('messages.update mapeia status; PENDING é ignorado', () => {
    const u = (status: string) => traduzirEventoEvolutionApi({ event: 'messages.update', data: { keyId: 'K', remoteJid: 'c', status } });
    assert.equal((u('DELIVERY_ACK') as any).payload.state, 'Delivered');
    assert.equal((u('READ') as any).payload.state, 'Read');
    assert.deepEqual((u('READ') as any).payload.event.MessageIDs, ['K']);
    assert.equal((u('ERROR') as any).payload.state, 'Failed');
    assert.equal(u('PENDING').tipo, 'ignorado');
  });

  test('connection.update', () => {
    const c = (state: string) => (traduzirEventoEvolutionApi({ event: 'connection.update', data: { state } }) as any).payload.instance.status;
    assert.equal(c('open'), 'connected');
    assert.equal(c('connecting'), 'connecting');
    assert.equal(c('close'), 'disconnected');
    assert.equal(c('refused'), 'disconnected');
    assert.equal(traduzirEventoEvolutionApi({ event: 'presence.update', data: {} }).tipo, 'ignorado');
  });
});

describe('escolha entre três provedores', () => {
  const u = { serverUrl: 'u', adminToken: 'a' };
  const g = { serverUrl: 'g', apiKey: 'k' };
  const a = { serverUrl: 'a', apiKey: 'k' };
  test('sem escolha: Uazapi, depois Evolution Go, depois Evolution API', () => {
    assert.equal(provedorParaNovasConexoes({ uazapi: u, evolutionGo: g, evolutionApi: a }), 'uazapi');
    assert.equal(provedorParaNovasConexoes({ evolutionGo: g, evolutionApi: a }), 'evolution_go');
    assert.equal(provedorParaNovasConexoes({ evolutionApi: a }), 'evolution_api');
  });
  test('escolha explícita vence; escolha de provedor ausente não cai no outro', () => {
    assert.equal(provedorParaNovasConexoes({ uazapi: u, evolutionApi: a, padrao: 'evolution_api' }), 'evolution_api');
    assert.equal(provedorParaNovasConexoes({ uazapi: u, padrao: 'evolution_api' }), null);
  });
});
