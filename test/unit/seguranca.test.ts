/** Cifragem de credenciais (DEC-20) e redação de logs (RN-SEC-02). */
import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cifrarCredencial, decifrarCredencial, comparaSegredo, hashSegredo, carregarChaveMestra } from '../../server/lib/crypto.ts';
import { log, redigir, silenciarLogs, registrosDeTeste, limparRegistrosDeTeste, mascararTelefone, truncarIdentificador } from '../../server/lib/logger.ts';
import { sanitizarPayload } from '../../server/integracao/uazapi/normalize.ts';
import { fixture } from './fixtures.ts';

before(() => silenciarLogs(true));
beforeEach(() => limparRegistrosDeTeste());

describe('envelope encryption (DEC-20)', () => {
  test('cifra e decifra preservando o valor', () => {
    const mestra = randomBytes(32);
    const token = 'TOKEN_DA_INSTANCIA_REAL_123';
    const cifrado = cifrarCredencial(token, mestra);
    assert.notEqual(cifrado, token);
    assert.ok(!cifrado.includes(token));
    assert.equal(decifrarCredencial(cifrado, mestra), token);
  });

  test('o texto puro não aparece no material cifrado', () => {
    const mestra = randomBytes(32);
    const cifrado = cifrarCredencial('SEGREDO_LITERAL', mestra);
    const decodificado = Buffer.from(cifrado, 'base64').toString('utf8');
    assert.ok(!decodificado.includes('SEGREDO_LITERAL'));
  });

  test('duas cifragens do mesmo valor produzem resultados diferentes', () => {
    const mestra = randomBytes(32);
    assert.notEqual(cifrarCredencial('x', mestra), cifrarCredencial('x', mestra));
  });

  test('chave mestra errada não decifra', () => {
    const cifrado = cifrarCredencial('x', randomBytes(32));
    assert.throws(() => decifrarCredencial(cifrado, randomBytes(32)));
  });

  test('payload adulterado é rejeitado pelo GCM', () => {
    const mestra = randomBytes(32);
    const cifrado = cifrarCredencial('valor', mestra);
    const env = JSON.parse(Buffer.from(cifrado, 'base64').toString('utf8'));
    env.ct = Buffer.from('outracoisa').toString('base64');
    const adulterado = Buffer.from(JSON.stringify(env)).toString('base64');
    assert.throws(() => decifrarCredencial(adulterado, mestra));
  });

  test('chave mestra de tamanho errado é recusada', () => {
    assert.throws(() => carregarChaveMestra(Buffer.from('curta').toString('base64')), /32 bytes/);
    assert.throws(() => carregarChaveMestra(undefined), /ausente/);
  });

  test('comparação de segredo aceita o correto e recusa o errado', () => {
    const h = hashSegredo('meu-segredo');
    assert.equal(comparaSegredo('meu-segredo', h), true);
    assert.equal(comparaSegredo('outro-segredo', h), false);
    assert.equal(comparaSegredo('', h), false);
  });
});

describe('redação de logs (RN-SEC-02)', () => {
  test('token nunca aparece no log', () => {
    log.info('teste', { token: 'TOKEN_SECRETO_XYZ', admintoken: 'ADMIN_XYZ' } as any);
    const tudo = registrosDeTeste().join('\n');
    assert.ok(!tudo.includes('TOKEN_SECRETO_XYZ'));
    assert.ok(!tudo.includes('ADMIN_XYZ'));
    assert.ok(tudo.includes('REDACTED'));
  });

  test('conteúdo de mensagem nunca aparece no log', () => {
    log.info('msg', { text: 'quero marcar botox na sexta', content: { x: 1 } } as any);
    const tudo = registrosDeTeste().join('\n');
    assert.ok(!tudo.includes('botox'), 'conteúdo de mensagem é dado pessoal — e para clínica, de saúde');
  });

  test('redação funciona em profundidade', () => {
    const r = redigir({ a: { b: { c: { token: 'SECRETO' } } } }) as any;
    assert.equal(r.a.b.c.token, '[REDACTED]');
  });

  test('identificadores de atribuição são truncados, não expostos', () => {
    const r = redigir({ ctwa_clid: 'ARAkLkA8rmlFeiCktEJQabcdefghijk' }) as any;
    assert.ok(!r.ctwa_clid.includes('abcdefghijk'));
    assert.ok(r.ctwa_clid.includes('…'));
  });

  test('telefone é mascarado para suporte conseguir correlacionar', () => {
    assert.equal(mascararTelefone('+5511988887777'), '****7777');
  });

  test('truncamento preserva prefixo e comprimento', () => {
    const t = truncarIdentificador('ABCDEFGHIJKLMNOP');
    assert.ok(t.startsWith('ABCDEF'));
    assert.ok(t.includes('16'));
  });

  test('recursão profunda não trava o logger', () => {
    let o: any = { fim: 1 };
    for (let i = 0; i < 30; i++) o = { n: o };
    assert.doesNotThrow(() => redigir(o));
  });
});

describe('sanitização do payload persistido (DEC-15)', () => {
  test('remove token e corpo, preserva metadados', () => {
    const s = JSON.stringify(sanitizarPayload(fixture('messages-texto-recebida.json')));
    assert.ok(!s.includes('TOKEN_DA_INSTANCIA_FICTICIO'));
    assert.ok(!s.includes('Olá, preciso de ajuda'));
    assert.ok(s.includes('MSG_EXEMPLO'));
    assert.ok(s.includes('REMOVIDO_NA_INGESTAO'));
  });

  test('preserva o bloco de contexto — é dele que sai a evidência do S-01', () => {
    const s = JSON.stringify(sanitizarPayload(fixture('messages-com-ctwa-hipotetico.json')));
    assert.ok(s.includes('contextInfo'));
    assert.ok(s.includes('externalAdReply'));
    assert.ok(s.includes('ctwa_clid'), 'o identificador precisa sobreviver para reprocessamento (RN-ARQ-09)');
    // Mas o corpo da mensagem, não.
    assert.ok(!s.includes('Vi o anuncio, quero saber os valores'));
  });
});
