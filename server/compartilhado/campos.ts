/**
 * Validação e formato dos valores de campos personalizados. Sem dependências:
 * usado no servidor (antes de gravar) e na tela (para mostrar).
 *
 * Valor guardado (sempre texto):
 *   texto   → o texto, sem espaços nas pontas (até 500)
 *   numero  → "1234.5" (ponto decimal)
 *   moeda   → centavos inteiros, "120000"
 *   data    → "2026-12-31"
 *   selecao → uma das opções do campo, exatamente
 *   sim_nao → "true" ou "false"
 */
import type { TipoCampo } from './tipos.ts';

export type Normalizado = { ok: true; valor: string | null } | { ok: false; erro: string };

export function normalizarValor(tipo: TipoCampo, entrada: unknown, opcoes: string[] = []): Normalizado {
  if (entrada === null || entrada === undefined) return { ok: true, valor: null };
  const bruto = typeof entrada === 'boolean' || typeof entrada === 'number' ? String(entrada) : entrada;
  if (typeof bruto !== 'string') return { ok: false, erro: 'Valor inválido.' };
  const t = bruto.trim();
  if (!t) return { ok: true, valor: null };
  switch (tipo) {
    case 'texto':
      return t.length > 500 ? { ok: false, erro: 'Texto longo demais (máximo 500 caracteres).' } : { ok: true, valor: t };
    case 'numero': {
      const limpo = t.replace(/\s/g, '');
      const ingles = limpo.includes(',') ? limpo.replace(/\./g, '').replace(',', '.') : limpo;
      const n = Number(ingles);
      return /^-?\d+(\.\d+)?$/.test(ingles) && Number.isFinite(n) ? { ok: true, valor: String(n) } : { ok: false, erro: 'Use só números (ex.: 12 ou 3,5).' };
    }
    case 'moeda':
      return /^\d{1,13}$/.test(t) ? { ok: true, valor: String(Number(t)) } : { ok: false, erro: 'Valor em reais inválido.' };
    case 'data': {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
      const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
      const valida = d && d.getUTCFullYear() === Number(m![1]) && d.getUTCMonth() === Number(m![2]) - 1 && d.getUTCDate() === Number(m![3]);
      return valida ? { ok: true, valor: t } : { ok: false, erro: 'Data inválida.' };
    }
    case 'selecao':
      return opcoes.includes(t) ? { ok: true, valor: t } : { ok: false, erro: 'Escolha uma das opções da lista.' };
    case 'sim_nao':
      return t === 'true' || t === 'false' ? { ok: true, valor: t } : { ok: false, erro: 'Use sim ou não.' };
  }
}

/** Valor guardado → texto para mostrar (ex.: "R$ 1.200,00", "31/12/2026", "Sim"). */
export function mostrarValor(tipo: TipoCampo, valor: string | null | undefined): string {
  if (valor == null || valor === '') return '';
  switch (tipo) {
    case 'numero': return Number(valor).toLocaleString('pt-BR', { maximumFractionDigits: 6 });
    case 'moeda': return (Number(valor) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    case 'data': { const [a, m, d] = valor.split('-'); return `${d}/${m}/${a}`; }
    case 'sim_nao': return valor === 'true' ? 'Sim' : 'Não';
    default: return valor;
  }
}

export const ROTULO_TIPO_CAMPO: Record<TipoCampo, string> = {
  texto: 'Texto',
  numero: 'Número',
  moeda: 'Valor em reais',
  data: 'Data',
  selecao: 'Lista de opções',
  sim_nao: 'Sim / não',
};
