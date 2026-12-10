import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aplicarVariaveis, saudacao } from '../../server/compartilhado/variaveis.ts';

const d = { nomeContato: 'Mariana Souza', atendente: 'Patrícia Lima', empresa: 'Clínica Aurora' };

test('troca nome, primeiro nome, atendente e empresa', () => {
  assert.equal(
    aplicarVariaveis('Oi {{primeiro_nome}}! Aqui é a {{atendente}}, da {{empresa}}. Falo com {{nome}}?', d),
    'Oi Mariana! Aqui é a Patrícia, da Clínica Aurora. Falo com Mariana Souza?',
  );
});

test('sem nome do lead não sobra espaço nem vírgula solta', () => {
  assert.equal(aplicarVariaveis('Olá {{nome}}, tudo bem?', { ...d, nomeContato: null }), 'Olá, tudo bem?');
  assert.equal(aplicarVariaveis('Oi {{ primeiro_nome }} !', { ...d, nomeContato: '' }), 'Oi!');
});

test('saudação pelo horário e variável desconhecida preservada', () => {
  assert.equal(saudacao(new Date(2026, 0, 1, 9)), 'bom dia');
  assert.equal(saudacao(new Date(2026, 0, 1, 14)), 'boa tarde');
  assert.equal(saudacao(new Date(2026, 0, 1, 20)), 'boa noite');
  assert.equal(aplicarVariaveis('{{Saudacao}}, {{cupom}}', d, new Date(2026, 0, 1, 9)), 'bom dia, {{cupom}}');
});
