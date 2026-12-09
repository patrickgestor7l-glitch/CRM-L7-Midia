/**
 * CSV para exportar e importar contatos.
 *
 * Exporta com ";" e BOM UTF-8, que é o que o Excel em português abre direto
 * (acentos certos, uma coluna por campo). Importa ";", "," ou tab — detecta
 * pelo cabeçalho — e aceita aspas no padrão RFC 4180.
 */

/**
 * Uma célula que começa com = + - @ vira fórmula no Excel/Sheets (injeção de
 * fórmula). Prefixa com apóstrofo para que apareça como texto.
 */
function celula(v: string | number | null | undefined): string {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function gerarCsv(cabecalho: string[], linhas: (string | number | null | undefined)[][]): string {
  const corpo = [cabecalho, ...linhas].map((l) => l.map(celula).join(';')).join('\r\n');
  return `﻿${corpo}\r\n`;
}

function separadorDe(primeiraLinha: string): string {
  const conta = (ch: string) => primeiraLinha.split(ch).length - 1;
  const opcoes = [';', ',', '\t'];
  return opcoes.reduce((melhor, s) => (conta(s) > conta(melhor) ? s : melhor), ';');
}

/** Lê o CSV inteiro em linhas de células. Linhas totalmente vazias são descartadas. */
export function lerCsv(texto: string): string[][] {
  const t = texto.replace(/^﻿/, '');
  const fimPrimeira = t.search(/\r?\n/);
  const sep = separadorDe(fimPrimeira === -1 ? t : t.slice(0, fimPrimeira));
  const linhas: string[][] = [];
  let linha: string[] = [];
  let campo = '';
  let aspas = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (aspas) {
      if (ch === '"') {
        if (t[i + 1] === '"') { campo += '"'; i++; } else aspas = false;
      } else campo += ch;
      continue;
    }
    if (ch === '"' && campo === '') aspas = true;
    else if (ch === sep) { linha.push(campo); campo = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      linha.push(campo); campo = '';
      linhas.push(linha); linha = [];
    } else campo += ch;
  }
  if (campo !== '' || linha.length) { linha.push(campo); linhas.push(linha); }
  return linhas.filter((l) => l.some((c) => c.trim() !== ''));
}
