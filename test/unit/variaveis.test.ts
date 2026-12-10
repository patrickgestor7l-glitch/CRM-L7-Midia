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

test('saudação no fuso da empresa, não no relógio do servidor (que pode estar em UTC)', () => {
  // 11:30 UTC = 08:30 em Brasília.
  const agora = new Date(Date.UTC(2026, 11, 9, 11, 30));
  assert.equal(saudacao(agora, 'America/Sao_Paulo'), 'bom dia');
  // 21:30 UTC = 18:30 em Brasília.
  assert.equal(saudacao(new Date(Date.UTC(2026, 11, 9, 21, 30)), 'America/Sao_Paulo'), 'boa noite');
  assert.equal(saudacao(new Date(Date.UTC(2026, 11, 9, 16, 0)), 'America/Sao_Paulo'), 'boa tarde');
});
