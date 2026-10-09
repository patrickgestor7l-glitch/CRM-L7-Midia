/**
 * Normalização de telefone para E.164.
 *
 * Escopo desta prova técnica: números brasileiros. O caso que importa é o
 * nono dígito — o WhatsApp entrega JIDs de celular brasileiro **sem** o 9 para
 * muitos números antigos, e o mesmo contato chega ora com, ora sem. Sem
 * convergência, um lead vira dois contatos e o funil perde o sentido.
 *
 * Regra aplicada: para BR (+55), celular com DDD e 8 dígitos cujo primeiro
 * dígito seja 6-9 recebe o 9 na frente. Fixo (8 dígitos começando em 2-5) é
 * preservado como está.
 */

export interface ResultadoNormalizacao {
  e164: string | null;
  motivo?: string;
}

/** Extrai o número de um JID (`55...@s.whatsapp.net`, `...@lid`, `...@g.us`). */
export function numeroDeJid(jid: string): { numero: string | null; sufixo: string | null } {
  const idx = jid.indexOf('@');
  if (idx === -1) return { numero: jid, sufixo: null };
  const sufixo = jid.slice(idx + 1);
  const parte = jid.slice(0, idx);
  // Em JIDs multi-device o recurso vem após ':' — descartado.
  const semRecurso = parte.split(':')[0] ?? parte;
  return { numero: semRecurso, sufixo };
}

export function ehGrupo(jid: string): boolean {
  return jid.endsWith('@g.us');
}

export function ehNewsletter(jid: string): boolean {
  return jid.endsWith('@newsletter');
}

/**
 * JIDs `@lid` são identificadores alternativos de usuário e NÃO contêm um
 * telefone utilizável. Tratá-los como número produziria contatos fantasma.
 */
export function ehLid(jid: string): boolean {
  return jid.endsWith('@lid');
}

export function normalizarE164(entrada: string): ResultadoNormalizacao {
  if (!entrada) return { e164: null, motivo: 'vazio' };

  if (ehGrupo(entrada)) return { e164: null, motivo: 'jid_de_grupo' };
  if (ehNewsletter(entrada)) return { e164: null, motivo: 'jid_de_newsletter' };
  if (ehLid(entrada)) return { e164: null, motivo: 'jid_lid_sem_telefone' };

  const { numero } = numeroDeJid(entrada);
  if (!numero) return { e164: null, motivo: 'sem_numero' };

  const digitos = numero.replace(/\D/g, '');
  if (digitos.length < 8) return { e164: null, motivo: 'curto_demais' };
  if (digitos.length > 15) return { e164: null, motivo: 'longo_demais' };

  if (digitos.startsWith('55')) {
    const resto = digitos.slice(2);
    // DDD (2) + 8 ou 9 dígitos
    if (resto.length === 10) {
      const ddd = resto.slice(0, 2);
      const assinante = resto.slice(2);
      const primeiro = assinante[0]!;
      if (primeiro >= '6' && primeiro <= '9') {
        return { e164: `+55${ddd}9${assinante}` };
      }
      return { e164: `+55${ddd}${assinante}` };
    }
    if (resto.length === 11) return { e164: `+55${resto}` };
    return { e164: null, motivo: `br_com_${resto.length}_digitos_apos_ddi` };
  }

  // Fora do Brasil: não há regra segura sem biblioteca de planos de numeração.
  // Preserva os dígitos em vez de inventar uma transformação.
  return { e164: `+${digitos}` };
}

/**
 * Telefone DIGITADO por uma pessoa (formulário), não JID do provedor.
 *
 * Quem cadastra um contato no Brasil escreve "(11) 98888-7777", sem o 55.
 * normalizarE164() foi feita para JIDs, que sempre trazem o código do país;
 * aplicada a um número digitado, ela transformaria "11988887777" em
 * "+11988887777" — um número dos EUA. Esta função supõe o país padrão quando
 * os dígitos têm exatamente o tamanho de DDD + número (10 ou 11).
 */
export function normalizarTelefoneDigitado(entrada: string, ddiPadrao = '55'): ResultadoNormalizacao {
  const bruto = (entrada ?? '').trim();
  if (!bruto) return { e164: null, motivo: 'vazio' };
  if (bruto.includes('@')) return normalizarE164(bruto);
  const digitos = bruto.replace(/\D/g, '');
  const temMais = bruto.startsWith('+');
  // Sem "+" e com 10–11 dígitos: DDD + número local, sem código do país.
  if (!temMais && (digitos.length === 10 || digitos.length === 11) && ddiPadrao === '55') {
    const ddd = Number(digitos.slice(0, 2));
    if (ddd < 11 || ddd > 99) return { e164: null, motivo: 'ddd_invalido' };
    return normalizarE164(`55${digitos}`);
  }
  // "0" de discagem nacional antes do DDD: 0 11 98888-7777
  if (!temMais && digitos.startsWith('0') && (digitos.length === 11 || digitos.length === 12)) {
    return normalizarTelefoneDigitado(digitos.slice(1), ddiPadrao);
  }
  return normalizarE164(digitos);
}
