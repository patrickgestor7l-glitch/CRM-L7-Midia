/**
 * Autenticação do receptor de webhook — RN-ARQ-31, quatro camadas.
 *
 * Contexto que justifica cada camada (docs Uazapi v2.6.0, 08/10/2026):
 *   - O provedor NÃO assina a requisição (sem HMAC).
 *   - Ele envia o `token` da instância NO CORPO do payload.
 *   - Não há retry: um receptor que responde erro perde o evento.
 *
 * Consequência: a URL é o único segredo em trânsito, e URL vaza — em log, em
 * print de suporte, em histórico de proxy. Por isso a camada 4 compara o token
 * do corpo contra o token armazenado da instância, em tempo constante. É a
 * defesa mais óbvia disponível e estava ausente na v1.0 da arquitetura.
 *
 * Ordem importa: as camadas baratas vêm primeiro. Rejeitar um corpo grande
 * antes de lê-lo custa quase nada; desserializar antes de limitar é um vetor
 * de negação de serviço.
 */

import { comparaSegredo } from '../../lib/crypto.ts';
/** O mínimo que a autenticação precisa da instância, resolvida no banco (RN-ARQ-08). */
export interface Instancia {
  id: string;
  empresaId: string;
  provedor: string;
  tokenHash: string;
  webhookSegredoHash: string;
}

export type MotivoRejeicao =
  | 'corpo_grande_demais'
  | 'rate_limit'
  | 'instancia_desconhecida'
  | 'segredo_invalido'
  | 'json_invalido'
  | 'token_ausente'
  | 'token_invalido';

export interface ResultadoAuth {
  ok: boolean;
  status: number;
  motivo?: MotivoRejeicao;
  instancia?: Instancia;
  payload?: Record<string, unknown>;
}

// ───────────── Camada 2: rate limit por instância ─────────────

interface Janela {
  inicio: number;
  contagem: number;
}

export class RateLimiter {
  private janelas = new Map<string, Janela>();
  private readonly limitePorMinuto: number;
  private readonly janelaMs: number;

  // Nota: campos declarados explicitamente em vez de parameter properties —
  // o modo strip-only do Node (--experimental-strip-types) não as suporta.
  constructor(limitePorMinuto: number, janelaMs = 60_000) {
    this.limitePorMinuto = limitePorMinuto;
    this.janelaMs = janelaMs;
  }

  permitir(chave: string, agora = Date.now()): boolean {
    const j = this.janelas.get(chave);
    if (!j || agora - j.inicio >= this.janelaMs) {
      this.janelas.set(chave, { inicio: agora, contagem: 1 });
      return true;
    }
    j.contagem++;
    return j.contagem <= this.limitePorMinuto;
  }

  /** Evita crescimento indefinido do mapa em processo longo. */
  limpar(agora = Date.now()): void {
    for (const [k, j] of this.janelas) {
      if (agora - j.inicio >= this.janelaMs * 2) this.janelas.delete(k);
    }
  }
}

// ───────────── Pipeline ─────────────

export interface EntradaAuth {
  instanciaId: string;
  segredo: string;
  corpoBytes: number;
  corpoTexto: string;
  /** Como extrair o token do corpo. Padrão: campo `token` (Uazapi). */
  extrairToken?: (payload: Record<string, unknown>, headers: Record<string, string | string[] | undefined>) => string | null;
  /** Cabeçalhos da requisição (para provedores que autenticam por cabeçalho). */
  cabecalhos?: Record<string, string | string[] | undefined>;
  buscarInstancia: (id: string) => Instancia | null;
}

export interface OpcoesAuth {
  maxBodyBytes: number;
  rateLimiter: RateLimiter;
  agora?: number;
}

export function autenticarWebhook(e: EntradaAuth, o: OpcoesAuth): ResultadoAuth {
  // Camada 1 — tamanho do corpo. Antes de qualquer parse.
  if (e.corpoBytes > o.maxBodyBytes) {
    return { ok: false, status: 413, motivo: 'corpo_grande_demais' };
  }

  // Camada 2 — rate limit por instância. Antes de tocar o banco.
  if (!o.rateLimiter.permitir(e.instanciaId, o.agora)) {
    return { ok: false, status: 429, motivo: 'rate_limit' };
  }

  // Camada 3 — segredo da URL, conferido contra o hash daquela instância.
  const instancia = e.buscarInstancia(e.instanciaId);
  if (!instancia) {
    // 404 genérico: não confirmar a existência de uma instância a quem não
    // provou nada ainda.
    return { ok: false, status: 404, motivo: 'instancia_desconhecida' };
  }
  if (!comparaSegredo(e.segredo, instancia.webhookSegredoHash)) {
    return { ok: false, status: 403, motivo: 'segredo_invalido' };
  }

  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(e.corpoTexto);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, motivo: 'json_invalido' };
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, status: 400, motivo: 'json_invalido' };
  }

  // Camada 4 — token do corpo, em tempo constante.
  const bruto = e.extrairToken ? e.extrairToken(payload, e.cabecalhos ?? {}) : payload['token'];
  const tokenCorpo = bruto;
  if (typeof tokenCorpo !== 'string' || tokenCorpo.length === 0) {
    return { ok: false, status: 403, motivo: 'token_ausente' };
  }
  if (!comparaSegredo(tokenCorpo, instancia.tokenHash)) {
    return { ok: false, status: 403, motivo: 'token_invalido' };
  }

  return { ok: true, status: 200, instancia, payload };
}
