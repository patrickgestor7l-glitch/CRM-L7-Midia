/**
 * Apoio dos testes unitários portados da prova técnica.
 * Substitui o antigo helpers.ts, que dependia do store em memória.
 */
import { readFileSync } from 'node:fs';
import { hashSegredo } from '../../server/lib/crypto.ts';
import type { Instancia } from '../../server/integracao/uazapi/webhook-auth.ts';

export const TOKEN_FAKE = 'TOKEN_DA_INSTANCIA_FICTICIO';
export const SEGREDO_FAKE = 'segredo-de-webhook-de-teste';

export function fixture(nome: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(`../fixtures/${nome}`, import.meta.url), 'utf8')) as Record<string, unknown>;
}

/** Duas instâncias de empresas diferentes, resolvidas por um mapa somente-leitura. */
export function cenarioDuasEmpresas() {
  const base = {
    provedor: 'uazapi',
    tokenHash: hashSegredo(TOKEN_FAKE),
    webhookSegredoHash: hashSegredo(SEGREDO_FAKE),
  };
  const instancias = new Map<string, Instancia>([
    ['inst-A', { id: 'inst-A', empresaId: 'empresa-A', ...base }],
    ['inst-B', { id: 'inst-B', empresaId: 'empresa-B', ...base }],
  ]);
  return { store: { instanciaPorId: (id: string) => instancias.get(id) ?? null } };
}
