import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mostrarValor, normalizarValor } from '../../server/compartilhado/campos.ts';

const ok = (v: string | null) => ({ ok: true, valor: v });

test('número aceita formato brasileiro e com ponto', () => {
  assert.deepEqual(normalizarValor('numero', '1.234,5'), ok('1234.5'));
  assert.deepEqual(normalizarValor('numero', '12'), ok('12'));
  assert.deepEqual(normalizarValor('numero', '3.5'), ok('3.5'));
  assert.equal(normalizarValor('numero', 'doze').ok, false);
});

test('moeda em centavos, data real, sim/não e seleção da lista', () => {
  assert.deepEqual(normalizarValor('moeda', '120000'), ok('120000'));
  assert.equal(normalizarValor('moeda', '12,50').ok, false);
  assert.deepEqual(normalizarValor('data', '2026-12-31'), ok('2026-12-31'));
  assert.equal(normalizarValor('data', '2026-02-30').ok, false, '30 de fevereiro não existe');
  assert.deepEqual(normalizarValor('sim_nao', true), ok('true'));
  assert.equal(normalizarValor('sim_nao', 'talvez').ok, false);
  assert.deepEqual(normalizarValor('selecao', 'Botox', ['Botox', 'Preenchimento']), ok('Botox'));
  assert.equal(normalizarValor('selecao', 'Outro', ['Botox']).ok, false);
});

test('vazio apaga; texto longo demais é recusado', () => {
  assert.deepEqual(normalizarValor('texto', '   '), ok(null));
  assert.deepEqual(normalizarValor('data', null), ok(null));
  assert.equal(normalizarValor('texto', 'x'.repeat(501)).ok, false);
});

test('mostrar valor para a tela', () => {
  assert.equal(mostrarValor('moeda', '120000').replace(/\s/g, ' '), 'R$ 1.200,00');
  assert.equal(mostrarValor('data', '2026-12-31'), '31/12/2026');
  assert.equal(mostrarValor('sim_nao', 'false'), 'Não');
  assert.equal(mostrarValor('numero', '1234.5'), '1.234,5');
});
