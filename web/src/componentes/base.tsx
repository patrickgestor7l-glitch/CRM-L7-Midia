import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { StatusComercial } from '../../../server/compartilhado/tipos.ts';
import { dinheiroEditavel, iniciais, lerDinheiro } from '../lib/formato.ts';
import type { ErroApi } from '../lib/api.ts';

// ─────────────────────────── Avisos (toasts) ───────────────────────────

interface Aviso { id: number; texto: string; erro: boolean }
const AvisosCtx = createContext<(texto: string, o?: { erro?: boolean }) => void>(() => {});
export const useAviso = () => useContext(AvisosCtx);

export function ProvedorAvisos({ children }: { children: ReactNode }) {
  const [avisos, setAvisos] = useState<Aviso[]>([]);
  const avisar = useCallback((texto: string, o: { erro?: boolean } = {}) => {
    const id = Date.now() + Math.random();
    setAvisos((a) => [...a.slice(-2), { id, texto, erro: o.erro ?? false }]);
    setTimeout(() => setAvisos((a) => a.filter((x) => x.id !== id)), o.erro ? 6000 : 3200);
  }, []);
  return (
    <AvisosCtx.Provider value={avisar}>
      {children}
      <div className="avisos" role="status" aria-live="polite">
        {avisos.map((a) => (
          <div key={a.id} className={`aviso-toast${a.erro ? ' erro' : ''}`}>{a.texto}</div>
        ))}
      </div>
    </AvisosCtx.Provider>
  );
}

// ─────────────────────────── Estados ───────────────────────────

export function Carregando({ linhas = 4 }: { linhas?: number }) {
  return (
    <div aria-busy="true" aria-label="Carregando" style={{ padding: 16, display: 'grid', gap: 10 }}>
      {Array.from({ length: linhas }, (_, i) => (
        <div key={i} className="esqueleto" style={{ height: 44, opacity: 1 - i * 0.15 }} />
      ))}
    </div>
  );
}

export function Vazio({ titulo, texto, acao }: { titulo: string; texto?: string; acao?: ReactNode }) {
  return (
    <div className="estado">
      <h2>{titulo}</h2>
      {texto && <p>{texto}</p>}
      {acao}
    </div>
  );
}

export function Falha({ erro, tentar }: { erro: ErroApi; tentar?: () => void }) {
  // 404: o registro não existe para esta empresa. Tentar de novo não muda
  // nada, então o botão só aparece para falhas que podem ser passageiras.
  if (erro.status === 404) {
    return (
      <div className="estado" role="alert">
        <h2>{erro.message}</h2>
        <p>O registro pode ter sido removido ou pertencer a outra empresa.</p>
      </div>
    );
  }
  return (
    <div className="estado estado-erro" role="alert">
      <h2>Não foi possível carregar</h2>
      <p>{erro.message}</p>
      {tentar && <button className="btn" onClick={tentar}>Tentar de novo</button>}
    </div>
  );
}

// ─────────────────────────── Sobreposições ───────────────────────────

function useEsc(fechar: () => void) {
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === 'Escape' && fechar();
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [fechar]);
}

export function Modal({ titulo, descricao, simulado, fechar, children }: {
  titulo: string; descricao?: ReactNode; simulado?: boolean; fechar: () => void; children: ReactNode;
}) {
  useEsc(fechar);
  const id = useId();
  return (
    <div className="fundo-modal" onMouseDown={(e) => e.target === e.currentTarget && fechar()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby={id}>
        <header className={simulado ? 'simulado' : undefined}>
          <h2 id={id}>{titulo}</h2>
          {descricao && <p>{descricao}</p>}
        </header>
        {children}
      </div>
    </div>
  );
}

export function Gaveta({ titulo, subtitulo, fechar, children }: {
  titulo: ReactNode; subtitulo?: ReactNode; fechar: () => void; children: ReactNode;
}) {
  useEsc(fechar);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <>
      <div className="gaveta-fundo" onClick={fechar} />
      <aside className="gaveta" role="dialog" aria-modal="true" tabIndex={-1} ref={ref}>
        <header>
          <div>
            <h2>{titulo}</h2>
            {subtitulo && <p>{subtitulo}</p>}
          </div>
          <button className="btn btn-fantasma btn-pequeno" onClick={fechar}>Fechar</button>
        </header>
        <div className="rolagem">{children}</div>
      </aside>
    </>
  );
}

// ─────────────────────────── Campos ───────────────────────────

export function Campo({ rotulo, erro, dica, children, id }: {
  rotulo: string; erro?: string | undefined; dica?: string; children: ReactNode; id: string;
}) {
  return (
    <div className="campo">
      <label htmlFor={id}>{rotulo}</label>
      {children}
      {erro ? <span className="erro-campo" id={`${id}-erro`}>{erro}</span> : dica ? <span className="dica">{dica}</span> : null}
    </div>
  );
}

/**
 * Campo de dinheiro em reais. Mostra "1.234,56" e entrega centavos inteiros.
 * Texto inválido não é engolido: aparece como erro no próprio campo.
 */
export function CampoDinheiro({ id, rotulo, valor, aoMudar, aoSair, dica }: {
  id: string; rotulo: string; valor: number | null; dica?: string;
  aoMudar?: (cents: number | null) => void; aoSair?: (cents: number | null) => void;
}) {
  const [texto, setTexto] = useState(dinheiroEditavel(valor));
  const [erro, setErro] = useState<string>();
  const focado = useRef(false);
  useEffect(() => {
    if (!focado.current) setTexto(dinheiroEditavel(valor));
  }, [valor]);
  return (
    <Campo id={id} rotulo={rotulo} erro={erro} dica={dica}>
      <input
        id={id}
        className="entrada num"
        inputMode="decimal"
        placeholder="0,00"
        value={texto}
        aria-invalid={erro ? true : undefined}
        onFocus={() => { focado.current = true; }}
        onChange={(e) => {
          setTexto(e.target.value);
          const v = lerDinheiro(e.target.value);
          setErro(Number.isNaN(v) ? 'Use o formato 1.234,56' : undefined);
          if (!Number.isNaN(v)) aoMudar?.(v);
        }}
        onBlur={() => {
          focado.current = false;
          const v = lerDinheiro(texto);
          if (Number.isNaN(v)) return;
          setTexto(dinheiroEditavel(v));
          aoSair?.(v);
        }}
      />
    </Campo>
  );
}

// ─────────────────────────── Pequenos ───────────────────────────

/**
 * Iniciais do contato; com `contatoId`, mostra por cima a foto de perfil do
 * WhatsApp (buscada na hora pelo servidor). Sem foto, ficam as iniciais.
 */
export function Avatar({ nome, contatoId, grande }: { nome: string | null; contatoId?: string; grande?: boolean }) {
  const [semFoto, setSemFoto] = useState(false);
  useEffect(() => setSemFoto(false), [contatoId]);
  const classe = `avatar${nome ? '' : ' avatar-vazio'}${grande ? ' avatar-g' : ''}`;
  const letras = nome ? iniciais(nome) : '–';
  if (!contatoId || semFoto) return <span className={classe} aria-hidden="true">{letras}</span>;
  return (
    <span className={`${classe} avatar-foto`} aria-hidden="true">
      {letras}
      <img src={`/api/contatos/${contatoId}/foto`} alt="" loading="lazy" onError={() => setSemFoto(true)} />
    </span>
  );
}

export function SeloStatus({ status }: { status: StatusComercial }) {
  const t = { em_aberto: ['Em aberto', 'selo-aberto'], ganho: ['Ganho', 'selo-ganho'], perdido: ['Perdido', 'selo-perdido'] }[status];
  return <span className={`selo ${t[1]}`}>{t[0]}</span>;
}

export function SeloSimulado({ texto = 'Simulada' }: { texto?: string }) {
  return <span className="selo selo-simulado" title="Não passou pelo WhatsApp: registrada no ambiente de teste">{texto}</span>;
}

/** Indicador de salvamento automático. */
export function EstadoSalvar({ estado }: { estado: 'ocioso' | 'salvando' | 'salvo' | 'erro' }) {
  if (estado === 'salvando') return <span className="salvando">Salvando…</span>;
  if (estado === 'salvo') return <span className="salvo">Salvo</span>;
  if (estado === 'erro') return <span className="erro-campo">Não salvou</span>;
  return null;
}
