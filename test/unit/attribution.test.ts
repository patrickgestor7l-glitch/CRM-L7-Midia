/**
 * Atribuição — RN-TRACK-02 e RN-ARQ-03.
 *
 * O que estes testes provam: a varredura ACHA o identificador se ele estiver
 * lá, e registra a ausência quando não estiver.
 *
 * O que estes testes NÃO provam, e nenhum teste pode: que o ctwa_clid
 * realmente chega pelo provedor. A fixture com ctwa é HIPOTÉTICA. Só o spike
 * S-01, contra um anúncio real, resolve isso.
 */

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { extrairAtribuicao, temSinalDeAnuncio } from '../../server/integracao/uazapi/attribution.ts';
import { silenciarLogs } from '../../server/lib/logger.ts';
import { fixture } from './fixtures.ts';

before(() => silenciarLogs(true));

describe('extração de atribuição', () => {
  test('mensagem comum: nenhum identificador, e a AUSÊNCIA é registrada', () => {
    const r = extrairAtribuicao(fixture('messages-texto-recebida.json'));

    assert.equal(r.ctwaClid, null);
    assert.equal(r.sourceId, null);
    assert.equal(temSinalDeAnuncio(r), false);
    // RN-ARQ-03: ausente é ausente, e fica registrado.
    assert.deepEqual(r.identificadoresAusentes.sort(), [
      'ctwa_clid',
      'headline',
      'source_id',
      'source_type',
      'source_url',
    ]);
  });

  test('RN-TRACK-02: nada é fabricado quando o payload não traz nada', () => {
    const r = extrairAtribuicao({ EventType: 'messages', message: { id: 'x', chatid: 'y' } });
    assert.equal(r.ctwaClid, null);
    assert.equal(r.achados.length, 0);
  });

  test('fixture hipotética: acha o ctwa_clid e REPORTA O CAMINHO', () => {
    const r = extrairAtribuicao(fixture('messages-com-ctwa-hipotetico.json'));

    assert.equal(r.ctwaClid, 'ARAkLkA8rmlFeiCktEJQ_EXEMPLO_FICTICIO_NAO_REAL');
    assert.equal(r.sourceId, '120210000000000000');
    assert.equal(r.sourceType, 'ad');
    assert.equal(r.headline, 'Avaliacao gratuita esta semana');

    // O caminho é exatamente a evidência que o spike S-01 precisa produzir.
    const caminho = r.achados.find((a) => a.chave === 'ctwa_clid')?.caminho;
    assert.equal(caminho, 'message.content.contextInfo.externalAdReply.ctwa_clid');
    assert.deepEqual(r.identificadoresAusentes, []);
  });

  test('acha o identificador em qualquer profundidade, sem caminho fixo', () => {
    // A varredura não pode depender de um caminho codificado: a doc não
    // documenta nenhum, então qualquer suposição de formato seria chute.
    const alternativo = {
      EventType: 'messages',
      message: { id: 'a', chatid: 'c', content: { qualquer: { nivel: { ctwaClid: 'ABC123' } } } },
    };
    const r = extrairAtribuicao(alternativo);
    assert.equal(r.ctwaClid, 'ABC123');
    assert.equal(r.achados[0]!.caminho, 'message.content.qualquer.nivel.ctwaClid');
  });

  test('referência circular não trava a varredura', () => {
    const obj: Record<string, unknown> = { message: { id: 'x' } };
    obj['self'] = obj;
    const r = extrairAtribuicao(obj);
    assert.equal(r.ctwaClid, null);
  });

  test('payload profundo demais é cortado sem explodir', () => {
    let no: Record<string, unknown> = { ctwa_clid: 'MUITO_FUNDO' };
    for (let i = 0; i < 40; i++) no = { nivel: no };
    const r = extrairAtribuicao(no);
    // Além do limite de profundidade, não encontra — e isso é o correto:
    // um payload com 40 níveis não é um payload legítimo do provedor.
    assert.equal(r.ctwaClid, null);
  });

  test('valor vazio não conta como identificador presente', () => {
    const r = extrairAtribuicao({ message: { content: { ctwa_clid: '' } } });
    assert.equal(r.ctwaClid, null);
    assert.ok(r.identificadoresAusentes.includes('ctwa_clid'));
  });

  test('título do anúncio: vem de externalAdReply.title (formato HIPOTÉTICO, nunca visto em anúncio real)', () => {
    const r = extrairAtribuicao({ message: { content: { contextInfo: { externalAdReply: {
      title: 'Botox com 20% off', sourceId: '120210000000', sourceType: 'ad', sourceUrl: 'https://fb.me/x',
    } } } } });
    assert.equal(r.headline, 'Botox com 20% off');
    assert.equal(r.sourceId, '120210000000');
  });

  test('"title" fora do cartão de anúncio é ignorado', () => {
    const r = extrairAtribuicao({ message: { content: { title: 'Documento.pdf' } } });
    assert.equal(r.headline, null);
    assert.equal(r.achados.length, 0);
  });
});
