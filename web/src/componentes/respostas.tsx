/**
 * Respostas rápidas: o menu que abre ao digitar "/" na caixa de mensagem e a
 * seção de cadastro em Configurações.
 */
import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { RespostaRapidaDTO } from '../../../server/compartilhado/tipos.ts';
import { VARIAVEIS } from '../../../server/compartilhado/variaveis.ts';
import { api, ErroApi } from '../lib/api.ts';
import { Campo, Modal, useAviso } from './base.tsx';

// A lista muda pouco: uma busca por sessão de tela, compartilhada.
let cache: Promise<RespostaRapidaDTO[]> | null = null;
const buscar = (forcar = false) => {
  if (!cache || forcar) cache = api.get<RespostaRapidaDTO[]>('/api/respostas-rapidas').catch(() => { cache = null; return []; });
  return cache;
};

export function useRespostasRapidas(): RespostaRapidaDTO[] {
  const [lista, setLista] = useState<RespostaRapidaDTO[]>([]);
  useEffect(() => { let vivo = true; void buscar().then((l) => vivo && setLista(l)); return () => { vivo = false; }; }, []);
  return lista;
}

const sem = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Controla o menu "/" de uma caixa de texto. O texto precisa ser só "/algo"
 * (sem espaço) para o menu abrir — assim uma barra no meio da frase não atrapalha.
 */
export function useMenuRespostas(texto: string, escolher: (r: RespostaRapidaDTO) => void) {
  const lista = useRespostasRapidas();
  const [ativa, setAtiva] = useState(0);
  const [fechado, setFechado] = useState(false);
  const consulta = /^\/(\S*)$/.exec(texto)?.[1];
  useEffect(() => { setAtiva(0); setFechado(false); }, [consulta]);

  const q = sem(consulta ?? '');
  const itens = consulta === undefined || fechado ? []
    : lista.filter((r) => r.atalho.includes(q) || sem(r.titulo).includes(q)).slice(0, 8);
  const aberto = consulta !== undefined && !fechado;

  /** Devolve true se a tecla foi do menu (e não deve seguir para a caixa). */
  function teclar(e: KeyboardEvent): boolean {
    if (!aberto) return false;
    if (e.key === 'Escape') { setFechado(true); e.preventDefault(); return true; }
    if (!itens.length) return false;
    if (e.key === 'ArrowDown') { setAtiva((a) => (a + 1) % itens.length); e.preventDefault(); return true; }
    if (e.key === 'ArrowUp') { setAtiva((a) => (a - 1 + itens.length) % itens.length); e.preventDefault(); return true; }
    if (e.key === 'Enter' || e.key === 'Tab') { escolher(itens[Math.min(ativa, itens.length - 1)]!); e.preventDefault(); return true; }
    return false;
  }

  const menu = aberto ? (
    <div className="menu-respostas" role="listbox" aria-label="Respostas rápidas">
      {itens.length === 0 ? (
        <div className="menu-respostas-vazio">
          {lista.length === 0 ? 'Nenhuma resposta rápida cadastrada. Quem administra cadastra em Configurações.' : 'Nenhuma resposta com esse atalho.'}
        </div>
      ) : itens.map((r, i) => (
        <button type="button" role="option" key={r.id} aria-selected={i === ativa}
          onMouseEnter={() => setAtiva(i)} onMouseDown={(e) => { e.preventDefault(); escolher(r); }}>
          <span className="atalho">/{r.atalho}</span>
          <span className="titulo-resposta">{r.titulo}</span>
          <span className="previa">{r.texto}</span>
        </button>
      ))}
      <div className="menu-respostas-dica">↑ ↓ para escolher · Enter para usar · Esc para fechar</div>
    </div>
  ) : null;

  return { menu, teclar, aberto };
}

// ─────────────────────────── Cadastro (Configurações) ───────────────────────────

export function SecaoRespostasRapidas() {
  const avisar = useAviso();
  const [lista, setLista] = useState<RespostaRapidaDTO[] | null>(null);
  const [editando, setEditando] = useState<RespostaRapidaDTO | 'nova' | null>(null);

  const recarregar = () => void buscar(true).then(setLista);
  useEffect(recarregar, []);

  async function apagar(r: RespostaRapidaDTO) {
    if (!window.confirm(`Apagar a resposta “/${r.atalho}”?`)) return;
    try {
      await api.post(`/api/respostas-rapidas/${r.id}/excluir`, {});
      avisar('Resposta apagada');
      recarregar();
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível apagar.', { erro: true });
    }
  }

  return (
    <div className="cartao-secao" style={{ marginTop: 20 }}>
      <header>
        <h2>Respostas rápidas</h2>
        <button className="btn btn-primario btn-pequeno" onClick={() => setEditando('nova')}>Nova resposta</button>
      </header>
      <div className="corpo">
        <p className="mudo" style={{ margin: 0 }}>
          Mensagens prontas que a equipe usa na caixa de entrada digitando <strong>/</strong> e o atalho (ex.: <code>/preco</code>).
        </p>
        {lista === null ? <p className="mudo">Carregando…</p>
          : lista.length === 0 ? <p className="mudo" style={{ margin: 0 }}>Nenhuma cadastrada ainda. Comece pelas perguntas que mais chegam: preço, endereço, horário, como agendar.</p>
            : (
              <ul className="lista-respostas">
                {lista.map((r) => (
                  <li key={r.id}>
                    <div>
                      <span className="atalho">/{r.atalho}</span> <strong>{r.titulo}</strong>
                      <p className="previa">{r.texto}</p>
                    </div>
                    <div className="acoes-resposta">
                      <button className="btn btn-pequeno" onClick={() => setEditando(r)}>Editar</button>
                      <button className="btn btn-pequeno btn-fantasma texto-perigo" onClick={() => void apagar(r)}>Apagar</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
      </div>
      {editando && (
        <ModalResposta inicial={editando === 'nova' ? null : editando} fechar={() => setEditando(null)}
          aoSalvar={() => { setEditando(null); recarregar(); }} />
      )}
    </div>
  );
}

function ModalResposta({ inicial, fechar, aoSalvar }: { inicial: RespostaRapidaDTO | null; fechar: () => void; aoSalvar: () => void }) {
  const avisar = useAviso();
  const [atalho, setAtalho] = useState(inicial?.atalho ?? '');
  const [titulo, setTitulo] = useState(inicial?.titulo ?? '');
  const [texto, setTexto] = useState(inicial?.texto ?? '');
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setEnviando(true);
    setErro(null);
    try {
      const corpo = { atalho, titulo, texto };
      if (inicial) await api.patch(`/api/respostas-rapidas/${inicial.id}`, corpo);
      else await api.post('/api/respostas-rapidas', corpo);
      avisar(inicial ? 'Resposta atualizada' : 'Resposta criada');
      aoSalvar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível salvar.');
      setEnviando(false);
    }
  }

  const inserir = (chave: string) => setTexto((t) => `${t}{{${chave}}}`);

  return (
    <Modal titulo={inicial ? 'Editar resposta rápida' : 'Nova resposta rápida'} fechar={fechar}>
      <form onSubmit={salvar}>
        <Campo id="rr-atalho" rotulo="Atalho" dica="O que se digita depois da barra. Ex.: preco → /preco">
          <input id="rr-atalho" className="entrada" required maxLength={40} placeholder="preco" value={atalho}
            onChange={(e) => setAtalho(e.target.value)} />
        </Campo>
        <Campo id="rr-titulo" rotulo="Título">
          <input id="rr-titulo" className="entrada" required maxLength={80} placeholder="Preço do botox" value={titulo}
            onChange={(e) => setTitulo(e.target.value)} />
        </Campo>
        <Campo id="rr-texto" rotulo="Mensagem">
          <textarea id="rr-texto" className="entrada" required rows={6} maxLength={4000} value={texto}
            placeholder="Oi {{primeiro_nome}}! O botox sai por..." onChange={(e) => setTexto(e.target.value)} />
        </Campo>
        <div className="variaveis">
          <span className="mudo">Inserir:</span>
          {VARIAVEIS.map((v) => (
            <button type="button" key={v.chave} className="btn btn-pequeno" title={v.descricao} onClick={() => inserir(v.chave)}>{`{{${v.chave}}}`}</button>
          ))}
        </div>
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={enviando}>{enviando ? 'Salvando…' : 'Salvar'}</button>
        </div>
      </form>
    </Modal>
  );
}
