import { useCallback, useEffect, useRef, useState } from 'react';
import { ErroApi } from './api.ts';

export interface Carga<T> {
  dados: T | null;
  erro: ErroApi | null;
  carregando: boolean;
  recarregar: (o?: { silencioso?: boolean }) => Promise<void>;
  definir: (fn: (atual: T | null) => T | null) => void;
}

/**
 * Carrega dados e expõe os três estados que toda tela precisa tratar:
 * carregando, erro e vazio. `intervaloMs` recarrega em segundo plano (sem
 * piscar a tela) — é como a caixa de entrada percebe mensagens novas.
 */
export function useCarga<T>(buscar: () => Promise<T>, deps: unknown[], intervaloMs?: number): Carga<T> {
  const [dados, setDados] = useState<T | null>(null);
  const [erro, setErro] = useState<ErroApi | null>(null);
  const [carregando, setCarregando] = useState(true);
  const buscarRef = useRef(buscar);
  buscarRef.current = buscar;
  const geracao = useRef(0);

  const recarregar = useCallback(async (o: { silencioso?: boolean } = {}) => {
    const minha = ++geracao.current;
    if (!o.silencioso) setCarregando(true);
    try {
      const r = await buscarRef.current();
      if (minha === geracao.current) {
        setDados(r);
        setErro(null);
      }
    } catch (e) {
      if (minha === geracao.current && !o.silencioso) {
        setErro(e instanceof ErroApi ? e : new ErroApi(0, { mensagem: String(e) }));
      }
    } finally {
      if (minha === geracao.current) setCarregando(false);
    }
  }, []);

  useEffect(() => {
    setDados(null);
    void recarregar();
    if (!intervaloMs) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void recarregar({ silencioso: true });
    }, intervaloMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { dados, erro, carregando, recarregar, definir: (fn) => setDados((a) => fn(a)) };
}
