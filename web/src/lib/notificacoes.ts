/**
 * Notificações do CRM: som e aviso do sistema (computador ou celular) quando
 * chega mensagem nova ou vence uma atividade.
 *
 * A preferência é de cada pessoa em cada aparelho (fica no navegador). O aviso
 * do sistema só aparece depois que a pessoa autoriza no navegador; o som não
 * precisa de autorização.
 */

export interface PrefsNotificacao {
  som: boolean;
  aviso: boolean;
}

const CHAVE = 'crm.notificacoes';

export function lerPrefs(): PrefsNotificacao {
  try {
    const p = JSON.parse(localStorage.getItem(CHAVE) ?? '{}') as Partial<PrefsNotificacao>;
    return { som: p.som ?? true, aviso: p.aviso ?? false };
  } catch {
    return { som: true, aviso: false };
  }
}

export function salvarPrefs(p: PrefsNotificacao) {
  localStorage.setItem(CHAVE, JSON.stringify(p));
  window.dispatchEvent(new Event('crm:prefs-notificacao'));
}

export const suportaAviso = () => typeof window !== 'undefined' && 'Notification' in window;
export const permissaoAviso = (): NotificationPermission | 'sem_suporte' =>
  suportaAviso() ? Notification.permission : 'sem_suporte';

/** Pede autorização ao navegador. Devolve se ficou autorizado. */
export async function pedirPermissao(): Promise<boolean> {
  if (!suportaAviso()) return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  return (await Notification.requestPermission()) === 'granted';
}

// Som curto de dois tons, gerado na hora (sem arquivo de áudio).
let ctx: AudioContext | null = null;
export function tocarSom() {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const agora = ctx.currentTime;
    for (const [i, freq] of [880, 1320].entries()) {
      const osc = ctx.createOscillator();
      const vol = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const t = agora + i * 0.13;
      vol.gain.setValueAtTime(0.0001, t);
      vol.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      vol.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      osc.connect(vol).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.24);
    }
  } catch {
    // Navegador sem áudio ou bloqueado até a primeira interação: segue sem som.
  }
}

/**
 * Mostra o aviso do sistema. No celular (Android) só funciona pelo service
 * worker; no computador também dá direto. `tag` evita empilhar avisos da
 * mesma conversa.
 */
export async function mostrarAviso(titulo: string, corpo: string, url: string, tag: string) {
  if (!suportaAviso() || Notification.permission !== 'granted') return;
  const opcoes: NotificationOptions = { body: corpo, icon: '/icone-192.png', badge: '/icone-192.png', tag, data: { url } };
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    if (reg) { await reg.showNotification(titulo, opcoes); return; }
    const n = new Notification(titulo, opcoes);
    n.onclick = () => { window.focus(); window.dispatchEvent(new CustomEvent('crm:abrir', { detail: url })); n.close(); };
  } catch {
    // Sem suporte neste aparelho: o som e o contador continuam avisando.
  }
}

/** Registra o service worker (instalar como app + avisos no celular). */
export function registrarServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
  // Clique num aviso com o CRM já aberto: o service worker pede para abrir a conversa.
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as { tipo?: string; url?: string } | null;
    if (d?.tipo === 'abrir' && d.url) window.dispatchEvent(new CustomEvent('crm:abrir', { detail: d.url }));
  });
}
