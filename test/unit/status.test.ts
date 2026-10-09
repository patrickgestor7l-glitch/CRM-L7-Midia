/** RN-MSG-02 / RN-ARQ-13 — máquina de estados monotônica. */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { transicionar, ehTerminal, ehEstadoConhecido } from '../../server/integracao/uazapi/status.ts';

describe('máquina de estados de mensagem', () => {
  test('primeiro estado é sempre aceito', () => {
    const t = transicionar(null, 'Sent');
    assert.equal(t.estado, 'Sent');
    assert.equal(t.mudou, true);
  });

  test('avança na ordem documentada', () => {
    assert.equal(transicionar('Queued', 'Sent').estado, 'Sent');
    assert.equal(transicionar('Sent', 'Delivered').estado, 'Delivered');
    assert.equal(transicionar('Delivered', 'Read').estado, 'Read');
    assert.equal(transicionar('Read', 'Played').estado, 'Played');
  });

  test('NÃO regride de Read para Sent — o caso citado na documentação', () => {
    const t = transicionar('Read', 'Sent');
    assert.equal(t.estado, 'Read');
    assert.equal(t.mudou, false);
    assert.equal(t.motivo, 'regressao_descartada');
  });

  test('evento repetido é idempotente', () => {
    const t = transicionar('Delivered', 'Delivered');
    assert.equal(t.mudou, false);
    assert.equal(t.motivo, 'repetido');
  });

  test('fora de ordem: Delivered chegando depois de Read não desfaz Read', () => {
    let estado = transicionar(null, 'Sent').estado;
    estado = transicionar(estado, 'Read').estado;
    estado = transicionar(estado, 'Delivered').estado; // chegou atrasado
    assert.equal(estado, 'Read');
  });

  test('estado terminal vence progresso', () => {
    const t = transicionar('Sent', 'Failed');
    assert.equal(t.estado, 'Failed');
    assert.equal(t.mudou, true);
  });

  test('uma vez terminal, progresso não reverte', () => {
    const t = transicionar('Failed', 'Delivered');
    assert.equal(t.estado, 'Failed');
    assert.equal(t.mudou, false);
    assert.equal(t.motivo, 'ja_terminal');
  });

  test('Deleted pode suceder outro terminal — apagar é fato posterior', () => {
    const t = transicionar('Failed', 'Deleted');
    assert.equal(t.estado, 'Deleted');
    assert.equal(t.mudou, true);
  });

  test('todos os estados documentados são reconhecidos', () => {
    for (const e of ['Queued','Sent','Delivered','Read','Played','Failed','Expired','Canceled','Deleted']) {
      assert.equal(ehEstadoConhecido(e), true, `${e} deveria ser conhecido`);
    }
    assert.equal(ehEstadoConhecido('EstadoInventado'), false);
  });

  test('classificação terminal x progressivo', () => {
    assert.equal(ehTerminal('Failed'), true);
    assert.equal(ehTerminal('Read'), false);
  });

  test('sequência embaralhada converge para o estado mais avançado', () => {
    const eventos = ['Sent','Queued','Delivered','Sent','Read','Delivered','Read'] as const;
    let estado: any = null;
    for (const e of eventos) estado = transicionar(estado, e).estado;
    assert.equal(estado, 'Read');
  });
});
