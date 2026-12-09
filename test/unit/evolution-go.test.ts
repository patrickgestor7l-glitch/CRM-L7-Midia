import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenDoCorpoEvolutionGo, traduzirEventoEvolutionGo } from '../../server/integracao/evolution-go/traduzir.ts';
import { provedorParaNovasConexoes } from '../../server/servicos/provedores.ts';

const msg = (info: Record<string, unknown>, message: Record<string, unknown>) => ({
  event: 'Message', instanceToken: 'tok',
  data: { Info: { ID: 'A1', Chat: '5511@s.whatsapp.net', Sender: '5511@s.whatsapp.net', IsFromMe: false, IsGroup: false, Timestamp: '2026-12-10T12:00:00Z', ...info }, Message: message },
});

describe('traduzir evolution go', () => {
  test('texto simples vira evento messages com timestamp em ms', () => {
    const r = traduzirEventoEvolutionGo(msg({ PushName: 'Ana' }, { conversation: 'oi' }));
    assert.equal(r.tipo, 'payload');
    if (r.tipo !== 'payload') return;
    const m = r.payload['message'] as Record<string, unknown>;
    assert.equal(r.payload['EventType'], 'messages');
    assert.equal(m['id'], 'A1');
    assert.equal(m['text'], 'oi');
    assert.equal(m['messageType'], 'text');
    assert.equal(m['senderName'], 'Ana');
    assert.equal(m['messageTimestamp'], Date.parse('2026-12-10T12:00:00Z'));
    assert.ok(!JSON.stringify(r.payload).includes('instanceToken'));
  });

  test('texto estendido e legenda de imagem', () => {
    const a = traduzirEventoEvolutionGo(msg({}, { extendedTextMessage: { text: 'link' } }));
    const b = traduzirEventoEvolutionGo(msg({}, { imageMessage: { caption: 'foto' } }));
    assert.equal(((a as any).payload.message).text, 'link');
    assert.equal(((b as any).payload.message).messageType, 'image');
    assert.equal(((b as any).payload.message).text, 'foto');
  });

  test('chat @lid usa o número real de SenderAlt', () => {
    const r = traduzirEventoEvolutionGo(msg({ Chat: '999@lid', SenderAlt: '5511777@s.whatsapp.net' }, { conversation: 'x' }));
    assert.equal(((r as any).payload.message).chatid, '5511777@s.whatsapp.net');
  });

  test('recibo Read/Delivered vira messages_update; ReadSelf é ignorado', () => {
    const base = { event: 'Receipt', data: { Chat: 'c', MessageIDs: ['A', 'B'], IsGroup: false } };
    const r = traduzirEventoEvolutionGo({ ...base, state: 'Read' });
    assert.equal((r as any).payload.EventType, 'messages_update');
    assert.deepEqual((r as any).payload.event.MessageIDs, ['A', 'B']);
    assert.equal(traduzirEventoEvolutionGo({ ...base, state: 'ReadSelf' }).tipo, 'ignorado');
  });

  test('eventos de conexão', () => {
    const c = (e: string) => (traduzirEventoEvolutionGo({ event: e, data: {} }) as any).payload.instance.status;
    assert.equal(c('Connected'), 'connected');
    assert.equal(c('Disconnected'), 'disconnected');
    assert.equal(c('LoggedOut'), 'disconnected');
    assert.equal(c('QRCode'), 'connecting');
    assert.equal(traduzirEventoEvolutionGo({ event: 'Presence', data: {} }).tipo, 'ignorado');
  });

  test('token do corpo é o instanceToken', () => {
    assert.equal(tokenDoCorpoEvolutionGo({ instanceToken: 'abc' }), 'abc');
    assert.equal(tokenDoCorpoEvolutionGo({ token: 'abc' }), null);
  });
});

describe('escolha do provedor das novas conexões', () => {
  const u = { serverUrl: 'u', adminToken: 'a' };
  const e = { serverUrl: 'e', apiKey: 'k' };
  test('só um configurado: usa o que existe', () => {
    assert.equal(provedorParaNovasConexoes({ uazapi: u }), 'uazapi');
    assert.equal(provedorParaNovasConexoes({ evolutionGo: e }), 'evolution_go');
    assert.equal(provedorParaNovasConexoes({}), null);
  });
  test('os dois: a escolha explícita vence; sem escolha, Uazapi', () => {
    assert.equal(provedorParaNovasConexoes({ uazapi: u, evolutionGo: e, padrao: 'evolution_go' }), 'evolution_go');
    assert.equal(provedorParaNovasConexoes({ uazapi: u, evolutionGo: e }), 'uazapi');
  });
  test('escolha de um provedor não configurado não cai silenciosamente no outro', () => {
    assert.equal(provedorParaNovasConexoes({ uazapi: u, padrao: 'evolution_go' }), null);
  });
});
