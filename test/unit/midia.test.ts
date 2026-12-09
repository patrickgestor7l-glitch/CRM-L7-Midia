import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, utimesSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bytesDe, traduzirEventoEvolutionApi } from '../../server/integracao/evolution-api/traduzir.ts';
import { normalizarMensagem, sanitizarPayload, tipoMidiaDe } from '../../server/integracao/uazapi/normalize.ts';
import { configurarCache, gravarCache, lerCache, limparCache } from '../../server/lib/cache-temporario.ts';
import { exibivel, mimeBase } from '../../server/servicos/midia.ts';

const up = (message: Record<string, unknown>) => ({
  event: 'messages.upsert',
  data: { key: { remoteJid: '5511@s.whatsapp.net', fromMe: false, id: 'M1' }, message, messageTimestamp: 1796900000 },
});
const msg = (r: ReturnType<typeof traduzirEventoEvolutionApi>) => (r as any).payload.message;

describe('mídia no tradutor da Evolution API', () => {
  test('imagem: tipo, metadados, miniatura e referência sem a miniatura', () => {
    const m = msg(traduzirEventoEvolutionApi(up({
      imageMessage: { url: 'u', mimetype: 'image/jpeg', fileLength: '1234', mediaKey: 'k', jpegThumbnail: Buffer.from('mini').toString('base64'), caption: 'oi' },
    })));
    assert.equal(m.messageType, 'imagem');
    assert.equal(m.text, 'oi');
    assert.equal(m.midia.tipo, 'imagem');
    assert.equal(m.midia.bytes, 1234);
    assert.equal(Buffer.from(m.midia.miniatura, 'base64').toString(), 'mini');
    assert.equal(m.midia.ref.key.id, 'M1');
    assert.equal(m.midia.ref.message.imageMessage.mediaKey, 'k');
    assert.equal(m.midia.ref.message.imageMessage.jpegThumbnail, undefined);
  });

  test('áudio com duração; documento embrulhado com legenda', () => {
    const a = msg(traduzirEventoEvolutionApi(up({ audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 12 } })));
    assert.equal(a.midia.tipo, 'audio');
    assert.equal(a.midia.duracaoS, 12);
    const d = msg(traduzirEventoEvolutionApi(up({
      documentWithCaptionMessage: { message: { documentMessage: { fileName: 'proposta.pdf', mimetype: 'application/pdf', caption: 'segue' } } },
    })));
    assert.equal(d.midia.tipo, 'documento');
    assert.equal(d.midia.nome, 'proposta.pdf');
    assert.equal(d.text, 'segue');
  });

  test('texto simples não tem mídia', () => {
    assert.equal(msg(traduzirEventoEvolutionApi(up({ conversation: 'oi' }))).midia, undefined);
  });

  test('bytesDe aceita base64, Buffer serializado e Uint8Array serializado', () => {
    assert.equal(bytesDe('YWJj')?.toString(), 'abc');
    assert.equal(bytesDe({ type: 'Buffer', data: [97, 98, 99] })?.toString(), 'abc');
    assert.equal(bytesDe({ 0: 97, 1: 98, 2: 99 })?.toString(), 'abc');
    assert.equal(bytesDe(null), null);
  });
});

describe('normalização e diagnóstico', () => {
  test('tipoMidiaDe entende os vocabulários dos provedores', () => {
    assert.equal(tipoMidiaDe('ImageMessage'), 'imagem');
    assert.equal(tipoMidiaDe('audioMessage'), 'audio');
    assert.equal(tipoMidiaDe('ptt'), 'audio');
    assert.equal(tipoMidiaDe('documento'), 'documento');
    assert.equal(tipoMidiaDe('Conversation'), null);
    assert.equal(tipoMidiaDe('text'), null);
  });

  test('mídia de provedor sem referência fica "indisponível" (ref null)', () => {
    const r = normalizarMensagem({ id: 'x', chatid: 'c', messageType: 'ImageMessage' } as any);
    assert.ok(r.ok);
    if (r.ok) {
      assert.equal(r.mensagem.midia?.tipo, 'imagem');
      assert.equal(r.mensagem.midia?.ref, null);
    }
  });

  test('o diagnóstico (webhook_payload) não guarda chave de download nem miniatura', () => {
    const s = JSON.stringify(sanitizarPayload({ message: { midia: { ref: { k: 'segredo' } }, x: { mediaKey: 'segredo', jpegThumbnail: 'mini' } } }));
    assert.ok(!s.includes('segredo'));
    assert.ok(!s.includes('mini'));
  });

  test('só tipos seguros são exibidos no navegador', () => {
    assert.equal(mimeBase('audio/ogg; codecs=opus'), 'audio/ogg');
    assert.equal(mimeBase('text/html\r\nX: y'), null);
    assert.equal(exibivel('image/jpeg'), true);
    assert.equal(exibivel('text/html'), false);
    assert.equal(exibivel('image/svg+xml'), false);
    assert.equal(exibivel('application/pdf'), false);
  });
});

describe('cópia temporária', () => {
  const pasta = mkdtempSync(join(tmpdir(), 'crm-cache-unit-'));
  const id = '11111111-2222-3333-4444-555555555555';

  test('grava, lê e expira sozinha', async () => {
    configurarCache({ pasta, validadeMs: 60_000, maxBytes: 1024 * 1024 });
    await gravarCache(`m-${id}`, Buffer.from('abc'), { mime: 'image/jpeg', nome: null });
    assert.equal((await lerCache(`m-${id}`))?.dados.toString(), 'abc');
    const velho = new Date(Date.now() - 120_000);
    utimesSync(join(pasta, `m-${id}.bin`), velho, velho);
    assert.equal(await lerCache(`m-${id}`), null);
    assert.ok(!readdirSync(pasta).some((n) => n.startsWith(`m-${id}`)), 'vencida é apagada');
  });

  test('teto de tamanho apaga as mais antigas', async () => {
    configurarCache({ pasta, validadeMs: 60_000, maxBytes: 4000 });
    const ids = ['a', 'b', 'c'].map((l) => `f-${l.repeat(8)}-2222-3333-4444-555555555555`);
    for (const [i, k] of ids.entries()) {
      await gravarCache(k, Buffer.alloc(900, i), { mime: 'image/jpeg', nome: null });
      const t = new Date(Date.now() - (3 - i) * 1000);
      utimesSync(join(pasta, `${k}.bin`), t, t);
    }
    await gravarCache(`f-dddddddd-2222-3333-4444-555555555555`, Buffer.alloc(900), { mime: 'image/jpeg', nome: null });
    await gravarCache(`f-eeeeeeee-2222-3333-4444-555555555555`, Buffer.alloc(900), { mime: 'image/jpeg', nome: null });
    await limparCache();
    assert.equal(await lerCache(ids[0]!), null, 'a mais antiga saiu');
    assert.ok(await lerCache(`f-eeeeeeee-2222-3333-4444-555555555555`));
  });

  test('chave fora do formato é recusada (sem caminho arbitrário)', async () => {
    await assert.rejects(gravarCache('../../etc/passwd', Buffer.from('x'), { mime: 'x/y', nome: null }));
  });
});
