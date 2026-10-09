/**
 * Roteamento mínimo sobre a History API. Três telas não justificam uma
 * biblioteca de rotas; a URL continua sendo a fonte de verdade, então
 * recarregar a página volta exatamente ao mesmo lugar.
 */
import { useEffect, useState } from 'react';

const EVENTO = 'navegou';

export function navegar(para: string, o: { substituir?: boolean } = {}) {
  if (o.substituir) history.replaceState(null, '', para);
  else history.pushState(null, '', para);
  window.dispatchEvent(new Event(EVENTO));
}

export function useLocal(): { caminho: string; busca: URLSearchParams } {
  const ler = () => ({ caminho: location.pathname, busca: new URLSearchParams(location.search) });
  const [local, setLocal] = useState(ler);
  useEffect(() => {
    const atualizar = () => setLocal(ler());
    window.addEventListener('popstate', atualizar);
    window.addEventListener(EVENTO, atualizar);
    return () => {
      window.removeEventListener('popstate', atualizar);
      window.removeEventListener(EVENTO, atualizar);
    };
  }, []);
  return local;
}

/** Altera um parâmetro da URL atual sem trocar de tela. */
export function definirParametro(nome: string, valor: string | null, o: { substituir?: boolean } = {}) {
  const busca = new URLSearchParams(location.search);
  if (valor == null || valor === '') busca.delete(nome);
  else busca.set(nome, valor);
  const q = busca.toString();
  navegar(`${location.pathname}${q ? `?${q}` : ''}`, o);
}
