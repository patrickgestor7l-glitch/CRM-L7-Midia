/** Normalização E.164 — convergência do nono dígito brasileiro. */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { normalizarE164, ehGrupo, ehLid } from '../../server/lib/phone.ts';

describe('normalização de telefone', () => {
  test('celular BR sem o nono dígito recebe o 9', () => {
    assert.equal(normalizarE164('5511988887777@s.whatsapp.net').e164, '+5511988887777');
    assert.equal(normalizarE164('551188887777').e164, '+5511988887777');
  });

  test('variações do mesmo número convergem para um único E.164', () => {
    const variacoes = [
      '551188887777',
      '5511988887777',
      '+55 11 98888-7777',
      '5511988887777@s.whatsapp.net',
      '5511988887777:12@s.whatsapp.net',
    ];
    const normalizados = new Set(variacoes.map((v) => normalizarE164(v).e164));
    assert.equal(normalizados.size, 1, `deveria convergir, veio: ${[...normalizados].join(', ')}`);
    assert.equal([...normalizados][0], '+5511988887777');
  });

  test('fixo BR de 8 dígitos NÃO recebe o nono dígito', () => {
    assert.equal(normalizarE164('551133334444').e164, '+551133334444');
  });

  test('JID de grupo não vira contato', () => {
    const r = normalizarE164('120363000000000000@g.us');
    assert.equal(r.e164, null);
    assert.equal(r.motivo, 'jid_de_grupo');
    assert.equal(ehGrupo('120363000000000000@g.us'), true);
  });

  test('JID @lid é recusado — não contém telefone utilizável', () => {
    const r = normalizarE164('99887766554433@lid');
    assert.equal(r.e164, null);
    assert.equal(r.motivo, 'jid_lid_sem_telefone');
    assert.equal(ehLid('99887766554433@lid'), true);
  });

  test('newsletter é recusada', () => {
    assert.equal(normalizarE164('123@newsletter').e164, null);
  });

  test('número internacional preserva dígitos em vez de inventar regra', () => {
    assert.equal(normalizarE164('351912345678').e164, '+351912345678');
  });

  test('entradas degeneradas não explodem', () => {
    assert.equal(normalizarE164('').e164, null);
    assert.equal(normalizarE164('abc').e164, null);
    assert.equal(normalizarE164('1'.repeat(30)).e164, null);
  });
});

describe('telefone digitado em formulário (sem código do país)', async () => {
  const { normalizarTelefoneDigitado } = await import('../../server/lib/phone.ts');
  test('"(11) 91234-5678" vira +5511912345678, não um número dos EUA', () => {
    // Defeito real encontrado na revisão visual: virava +11912345678.
    assert.equal(normalizarTelefoneDigitado('(11) 91234-5678').e164, '+5511912345678');
  });
  test('formatos comuns de quem digita convergem', () => {
    const variantes = ['11912345678', '(11) 91234-5678', '11 91234 5678', '011 91234-5678', '+55 11 91234-5678', '5511912345678'];
    const r = new Set(variantes.map((v) => normalizarTelefoneDigitado(v).e164));
    assert.deepEqual([...r], ['+5511912345678']);
  });
  test('celular antigo sem o nono dígito recebe o 9', () => {
    assert.equal(normalizarTelefoneDigitado('(11) 8888-7777').e164, '+5511988887777');
  });
  test('fixo com DDD é preservado', () => {
    assert.equal(normalizarTelefoneDigitado('(11) 3333-4444').e164, '+551133334444');
  });
  test('número estrangeiro com + é respeitado', () => {
    assert.equal(normalizarTelefoneDigitado('+351 912 345 678').e164, '+351912345678');
  });
  test('DDD inexistente é recusado', () => {
    assert.equal(normalizarTelefoneDigitado('(01) 91234-5678').e164, null);
  });
  test('vazio e lixo são recusados', () => {
    assert.equal(normalizarTelefoneDigitado('').e164, null);
    assert.equal(normalizarTelefoneDigitado('abc').e164, null);
  });
});
