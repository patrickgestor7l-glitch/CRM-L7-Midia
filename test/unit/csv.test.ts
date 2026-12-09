import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { gerarCsv, lerCsv } from '../../server/lib/csv.ts';

describe('CSV de contatos', () => {
  test('gera com BOM, ponto e vírgula e aspas onde precisa', () => {
    const csv = gerarCsv(['Nome', 'Obs'], [['Ana; Maria', 'disse "oi"\nduas linhas'], ['Bia', null]]);
    assert.equal(csv, '﻿Nome;Obs\r\n"Ana; Maria";"disse ""oi""\nduas linhas"\r\nBia;\r\n');
  });

  test('neutraliza fórmula de planilha (=, +, -, @)', () => {
    const csv = gerarCsv(['X'], [['=HYPERLINK("http://mal")'], ['+5511'], ['-1'], ['@cmd']]);
    const linhas = lerCsv(csv).slice(1).map((l) => l[0]);
    assert.deepEqual(linhas, ['\'=HYPERLINK("http://mal")', "'+5511", "'-1", "'@cmd"]);
  });

  test('lê de volta o que gera', () => {
    const dados = [['Ana; Maria', 'disse "oi"\nduas linhas'], ['Bia', '']];
    assert.deepEqual(lerCsv(gerarCsv(['Nome', 'Obs'], dados)).slice(1), dados);
  });

  test('detecta vírgula e tab como separador, e ignora linhas vazias', () => {
    assert.deepEqual(lerCsv('Nome,Telefone\n"Silva, Ana",3199\n\n'), [['Nome', 'Telefone'], ['Silva, Ana', '3199']]);
    assert.deepEqual(lerCsv('Nome\tTelefone\r\nAna\t3199'), [['Nome', 'Telefone'], ['Ana', '3199']]);
  });
});
