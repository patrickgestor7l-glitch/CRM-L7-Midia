/**
 * Máquina de estados monotônica (RN-MSG-02 / RN-ARQ-13).
 *
 * O provedor documenta: "Eventos podem chegar repetidos ou fora de ordem.
 * Atualize o estado de forma idempotente e não faça uma mensagem regredir de
 * Read para Sent, por exemplo."
 *
 * Regras:
 *   - Progressivos têm ordem: Queued < Sent < Delivered < Read < Played.
 *   - Terminais (Failed/Expired/Canceled/Deleted) não têm ordem entre si e
 *     sempre vencem um progressivo — descrevem o desfecho, não o progresso.
 *   - Uma vez terminal, só Deleted pode substituir outro terminal: apagar é um
 *     fato posterior que pode acontecer depois de qualquer desfecho.
 */

import {
  ESTADOS_PROGRESSIVOS,
  ESTADOS_TERMINAIS,
  type EstadoMensagem,
  type EstadoProgressivo,
  type EstadoTerminal,
} from './tipos.ts';

const ORDEM = new Map<EstadoProgressivo, number>(
  ESTADOS_PROGRESSIVOS.map((e, i) => [e, i] as const),
);
const TERMINAIS = new Set<string>(ESTADOS_TERMINAIS);

export function ehEstadoConhecido(v: string): v is EstadoMensagem {
  return ORDEM.has(v as EstadoProgressivo) || TERMINAIS.has(v);
}

export function ehTerminal(e: EstadoMensagem): e is EstadoTerminal {
  return TERMINAIS.has(e);
}

/**
 * Decide se `novo` deve substituir `atual`.
 * Retorna o estado a persistir e se houve mudança.
 */
export function transicionar(
  atual: EstadoMensagem | null,
  novo: EstadoMensagem,
): { estado: EstadoMensagem; mudou: boolean; motivo: string } {
  if (atual === null) return { estado: novo, mudou: true, motivo: 'primeiro_estado' };
  if (atual === novo) return { estado: atual, mudou: false, motivo: 'repetido' };

  const atualTerminal = ehTerminal(atual);
  const novoTerminal = ehTerminal(novo);

  if (atualTerminal) {
    if (novo === 'Deleted') {
      return { estado: novo, mudou: true, motivo: 'apagada_apos_desfecho' };
    }
    return { estado: atual, mudou: false, motivo: 'ja_terminal' };
  }

  if (novoTerminal) {
    return { estado: novo, mudou: true, motivo: 'desfecho_vence_progresso' };
  }

  const ordemAtual = ORDEM.get(atual as EstadoProgressivo)!;
  const ordemNovo = ORDEM.get(novo as EstadoProgressivo)!;
  if (ordemNovo > ordemAtual) {
    return { estado: novo, mudou: true, motivo: 'avanco' };
  }
  return { estado: atual, mudou: false, motivo: 'regressao_descartada' };
}
