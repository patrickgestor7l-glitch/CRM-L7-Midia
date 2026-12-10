/**
 * Etiquetas e campos personalizados do contato: exibição, edição e o cadastro
 * em Configurações.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CampoPersonalizadoDTO, ContatoDTO, EtiquetaDTO, TipoCampo } from '../../../server/compartilhado/tipos.ts';
import { mostrarValor, ROTULO_TIPO_CAMPO } from '../../../server/compartilhado/campos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { dinheiroEditavel, lerDinheiro } from '../lib/formato.ts';
import { Campo, Modal, useAviso } from './base.tsx';
import { useApoio } from './contexto.tsx';

// ─────────────────────────── Listas compartilhadas ───────────────────────────

type EtiquetaComUso = EtiquetaDTO & { contatos: number };

function criarCache<T>(url: string) {
  let p: Promise<T[]> | null = null;
  const ouvintes = new Set<(l: T[]) => void>();
  const buscar = (forcar = false) => {
    if (!p || forcar) {
      p = api.get<T[]>(url).catch(() => { p = null; return []; });
      void p.then((l) => ouvintes.forEach((f) => f(l)));
    }
    return p;
  };
  function usar(): T[] {
    const [lista, setLista] = useState<T[]>([]);
    useEffect(() => {
      ouvintes.add(setLista);
      void buscar().then(setLista);
      return () => { ouvintes.delete(setLista); };
    }, []);
    return lista;
  }
  return { buscar, usar };
}

const cacheEtiquetas = criarCache<EtiquetaComUso>('/api/etiquetas');
const cacheCampos = criarCache<CampoPersonalizadoDTO>('/api/campos');
export const useEtiquetas = cacheEtiquetas.usar;
export const useCampos = cacheCampos.usar;
export const recarregarEtiquetas = () => cacheEtiquetas.buscar(true);

// ─────────────────────────── Exibição ───────────────────────────

/** Texto legível sobre a cor da etiqueta. */
function corTexto(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.62 ? '#1f2937' : '#fff';
}

export function ChipEtiqueta({ e, remover }: { e: EtiquetaDTO; remover?: () => void }) {
  return (
    <span className="chip-etiqueta" style={{ background: e.cor, color: corTexto(e.cor) }}>
      {e.nome}
      {remover && <button type="button" aria-label={`Tirar etiqueta ${e.nome}`} onClick={remover}>×</button>}
    </span>
  );
}

export function ListaEtiquetas({ lista, max }: { lista: EtiquetaDTO[]; max?: number }) {
  if (!lista.length) return null;
  const vis = max ? lista.slice(0, max) : lista;
  return (
    <span className="lista-etiquetas">
      {vis.map((e) => <ChipEtiqueta key={e.id} e={e} />)}
      {max && lista.length > max && <span className="chip-mais">+{lista.length - max}</span>}
    </span>
  );
}

// ─────────────────────────── Editor de etiquetas do contato ───────────────────────────

/** Etiquetas do contato com "+ Etiqueta". Qualquer pessoa põe e tira; criar nova só admin/supervisor. */
export function EditorEtiquetas({ contato, aoMudar }: { contato: ContatoDTO; aoMudar: (c: ContatoDTO) => void }) {
  const { sessao } = useApoio();
  const avisar = useAviso();
  const todas = useEtiquetas();
  const [aberto, setAberto] = useState(false);
  const [nova, setNova] = useState('');
  const caixa = useRef<HTMLDivElement>(null);
  const podeCriar = sessao.permissoes.gerenciarConfig;
  const ids = contato.etiquetas.map((e) => e.id);

  useEffect(() => {
    if (!aberto) return;
    const fora = (e: MouseEvent) => { if (!caixa.current?.contains(e.target as Node)) setAberto(false); };
    document.addEventListener('mousedown', fora);
    return () => document.removeEventListener('mousedown', fora);
  }, [aberto]);

  async function definir(novos: string[]) {
    try {
      aoMudar(await api.post<ContatoDTO>(`/api/contatos/${contato.id}/etiquetas`, { etiquetas: novos }));
      void recarregarEtiquetas();
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível salvar a etiqueta.', { erro: true });
    }
  }

  async function criar(e: FormEvent) {
    e.preventDefault();
    if (!nova.trim()) return;
    try {
      const et = await api.post<EtiquetaDTO>('/api/etiquetas', { nome: nova.trim() });
      setNova('');
      await definir([...ids, et.id]);
    } catch (err) {
      avisar(err instanceof ErroApi ? err.message : 'Não foi possível criar.', { erro: true });
    }
  }

  return (
    <div className="editor-etiquetas" ref={caixa}>
      {contato.etiquetas.map((e) => <ChipEtiqueta key={e.id} e={e} remover={() => void definir(ids.filter((x) => x !== e.id))} />)}
      <button type="button" className="btn-etiqueta" aria-expanded={aberto} onClick={() => setAberto((a) => !a)}>+ Etiqueta</button>
      {aberto && (
        <div className="menu-etiquetas" role="dialog" aria-label="Escolher etiquetas">
          {todas.length === 0 && <p className="mudo">Nenhuma etiqueta criada ainda.</p>}
          {todas.map((e) => (
            <label key={e.id} className="item-etiqueta">
              <input type="checkbox" checked={ids.includes(e.id)}
                onChange={(ev) => void definir(ev.target.checked ? [...ids, e.id] : ids.filter((x) => x !== e.id))} />
              <ChipEtiqueta e={e} />
            </label>
          ))}
          {podeCriar && (
            <form className="nova-etiqueta" onSubmit={criar}>
              <input className="entrada" placeholder="Nova etiqueta" maxLength={40} value={nova} onChange={(e) => setNova(e.target.value)} aria-label="Nome da nova etiqueta" />
              <button type="submit" className="btn btn-pequeno" disabled={!nova.trim()}>Criar</button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────── Campos personalizados do contato ───────────────────────────

function EntradaCampo({ campo, valor, desabilitado, salvar }: {
  campo: CampoPersonalizadoDTO; valor: string | undefined; desabilitado: boolean; salvar: (v: string | null) => void;
}) {
  const idCampo = `cp-${campo.id}`;
  const inicial = campo.tipo === 'moeda' ? dinheiroEditavel(valor != null ? Number(valor) : null)
    : campo.tipo === 'numero' && valor ? Number(valor).toLocaleString('pt-BR', { maximumFractionDigits: 6, useGrouping: false }) : (valor ?? '');
  const [texto, setTexto] = useState(inicial);
  useEffect(() => setTexto(inicial), [valor]);

  const sair = () => {
    if (texto === inicial) return;
    if (campo.tipo === 'moeda') {
      const c = lerDinheiro(texto);
      if (Number.isNaN(c)) { setTexto(inicial); return; }
      salvar(c == null ? null : String(c));
    } else salvar(texto.trim() || null);
  };

  let entrada;
  switch (campo.tipo) {
    case 'selecao':
      entrada = (
        <select id={idCampo} className="entrada" value={valor ?? ''} disabled={desabilitado} onChange={(e) => salvar(e.target.value || null)}>
          <option value="">—</option>
          {campo.opcoes.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      );
      break;
    case 'sim_nao':
      entrada = (
        <select id={idCampo} className="entrada" value={valor ?? ''} disabled={desabilitado} onChange={(e) => salvar(e.target.value || null)}>
          <option value="">—</option><option value="true">Sim</option><option value="false">Não</option>
        </select>
      );
      break;
    case 'data':
      entrada = <input id={idCampo} className="entrada" type="date" value={valor ?? ''} disabled={desabilitado} onChange={(e) => salvar(e.target.value || null)} />;
      break;
    default:
      entrada = (
        <input id={idCampo} className={`entrada${campo.tipo === 'texto' ? '' : ' num'}`} value={texto} disabled={desabilitado}
          inputMode={campo.tipo === 'texto' ? undefined : 'decimal'} placeholder={campo.tipo === 'moeda' ? '0,00' : undefined}
          onChange={(e) => setTexto(e.target.value)} onBlur={sair} />
      );
  }
  return <Campo id={idCampo} rotulo={campo.nome}>{entrada}</Campo>;
}

/** Os campos personalizados do contato. Quem não edita contato só vê. */
export function CamposContato({ contato, aoMudar }: { contato: ContatoDTO; aoMudar: (c: ContatoDTO) => void }) {
  const { sessao } = useApoio();
  const avisar = useAviso();
  const campos = useCampos();
  const pode = sessao.permissoes.editarContatos;
  if (!campos.length) return null;

  async function salvar(campoId: string, valor: string | null) {
    try {
      aoMudar(await api.post<ContatoDTO>(`/api/contatos/${contato.id}/campos`, { valores: { [campoId]: valor } }));
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível salvar.', { erro: true });
    }
  }

  if (!pode) {
    const preenchidos = campos.filter((k) => contato.campos[k.id]);
    if (!preenchidos.length) return null;
    return (
      <dl className="campos-leitura">
        {preenchidos.map((k) => (
          <div key={k.id}><dt>{k.nome}</dt><dd>{mostrarValor(k.tipo, contato.campos[k.id])}</dd></div>
        ))}
      </dl>
    );
  }
  return (
    <div className="campos-contato">
      {campos.map((k) => <EntradaCampo key={k.id} campo={k} valor={contato.campos[k.id]} desabilitado={false} salvar={(v) => void salvar(k.id, v)} />)}
    </div>
  );
}

// ─────────────────────────── Configurações ───────────────────────────

const CORES = ['#2563EB', '#16A34A', '#D97706', '#DC2626', '#7C3AED', '#0891B2', '#DB2777', '#64748B', '#FACC15', '#0F172A'];

export function SecaoEtiquetas() {
  const avisar = useAviso();
  const lista = useEtiquetas();
  const [nome, setNome] = useState('');
  const [editando, setEditando] = useState<string | null>(null);

  async function chamar(fn: () => Promise<unknown>, ok: string) {
    try { await fn(); avisar(ok); await recarregarEtiquetas(); } catch (e) { avisar(e instanceof ErroApi ? e.message : 'Não foi possível salvar.', { erro: true }); }
  }

  return (
    <div className="cartao-secao" style={{ marginTop: 20 }}>
      <header><h2>Etiquetas</h2></header>
      <div className="corpo">
        <p className="mudo" style={{ margin: 0 }}>Marcas para organizar contatos (ex.: VIP, Indicação, Não incomodar). A equipe põe e tira nas conversas; dá para filtrar em Contatos e no Funil.</p>
        <form className="linha-form" onSubmit={(e) => { e.preventDefault(); if (nome.trim()) void chamar(() => api.post('/api/etiquetas', { nome: nome.trim() }), 'Etiqueta criada').then(() => setNome('')); }}>
          <input className="entrada" placeholder="Nome da etiqueta" maxLength={40} value={nome} onChange={(e) => setNome(e.target.value)} aria-label="Nome da etiqueta" />
          <button className="btn btn-primario" disabled={!nome.trim()}>Criar etiqueta</button>
        </form>
        {lista.length > 0 && (
          <ul className="lista-config">
            {lista.map((e) => (
              <li key={e.id}>
                <ChipEtiqueta e={e} />
                <span className="mudo">{e.contatos === 1 ? '1 contato' : `${e.contatos} contatos`}</span>
                <span className="acoes-resposta">
                  {editando === e.id ? (
                    <span className="paleta" role="group" aria-label="Cor">
                      {CORES.map((c) => (
                        <button key={c} type="button" className="cor-opcao" style={{ background: c }} aria-label={`Cor ${c}`} aria-pressed={c === e.cor}
                          onClick={() => void chamar(() => api.patch(`/api/etiquetas/${e.id}`, { cor: c }), 'Cor alterada').then(() => setEditando(null))} />
                      ))}
                    </span>
                  ) : (
                    <>
                      <button className="btn btn-pequeno" onClick={() => {
                        const n = window.prompt('Novo nome da etiqueta', e.nome);
                        if (n && n.trim() && n.trim() !== e.nome) void chamar(() => api.patch(`/api/etiquetas/${e.id}`, { nome: n.trim() }), 'Etiqueta renomeada');
                      }}>Renomear</button>
                      <button className="btn btn-pequeno" onClick={() => setEditando(e.id)}>Cor</button>
                      <button className="btn btn-pequeno btn-fantasma texto-perigo" onClick={() => {
                        if (window.confirm(`Apagar a etiqueta “${e.nome}”? Ela sai de ${e.contatos} contato(s); os contatos continuam.`)) {
                          void chamar(() => api.post(`/api/etiquetas/${e.id}/excluir`, {}), 'Etiqueta apagada');
                        }
                      }}>Apagar</button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function SecaoCampos() {
  const avisar = useAviso();
  const campos = useCampos();
  const [modal, setModal] = useState<CampoPersonalizadoDTO | 'novo' | null>(null);

  async function apagar(k: CampoPersonalizadoDTO) {
    if (!window.confirm(`Apagar o campo “${k.nome}”? O que foi preenchido nele em todos os contatos será perdido.`)) return;
    try { await api.post(`/api/campos/${k.id}/excluir`, {}); avisar('Campo apagado'); await cacheCampos.buscar(true); }
    catch (e) { avisar(e instanceof ErroApi ? e.message : 'Não foi possível apagar.', { erro: true }); }
  }

  async function mover(i: number, d: -1 | 1) {
    const nova = [...campos];
    [nova[i], nova[i + d]] = [nova[i + d]!, nova[i]!];
    try {
      // Regrava a ordem de todos (0, 1, 2...) para não sobrar empate.
      for (const [j, k] of nova.entries()) {
        if (k.ordem !== j) await api.patch(`/api/campos/${k.id}`, { ordem: j });
      }
      await cacheCampos.buscar(true);
    } catch (e) { avisar(e instanceof ErroApi ? e.message : 'Não foi possível reordenar.', { erro: true }); }
  }

  return (
    <div className="cartao-secao" style={{ marginTop: 20 }}>
      <header>
        <h2>Campos personalizados</h2>
        <button className="btn btn-primario btn-pequeno" onClick={() => setModal('novo')}>Novo campo</button>
      </header>
      <div className="corpo">
        <p className="mudo" style={{ margin: 0 }}>Informações próprias do seu negócio em cada contato (ex.: procedimento de interesse, convênio, data de nascimento). Aparecem na conversa e na página do contato, e saem na planilha exportada.</p>
        {campos.length > 0 && (
          <ul className="lista-config">
            {campos.map((k, i) => (
              <li key={k.id}>
                <strong>{k.nome}</strong>
                <span className="mudo">{ROTULO_TIPO_CAMPO[k.tipo]}{k.tipo === 'selecao' ? `: ${k.opcoes.join(', ')}` : ''}</span>
                <span className="acoes-resposta">
                  <button className="btn btn-pequeno btn-fantasma" disabled={i === 0} aria-label={`Subir ${k.nome}`} onClick={() => void mover(i, -1)}>↑</button>
                  <button className="btn btn-pequeno btn-fantasma" disabled={i === campos.length - 1} aria-label={`Descer ${k.nome}`} onClick={() => void mover(i, 1)}>↓</button>
                  <button className="btn btn-pequeno" onClick={() => setModal(k)}>Editar</button>
                  <button className="btn btn-pequeno btn-fantasma texto-perigo" onClick={() => void apagar(k)}>Apagar</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {modal && <ModalCampo inicial={modal === 'novo' ? null : modal} fechar={() => setModal(null)} aoSalvar={() => { setModal(null); void cacheCampos.buscar(true); }} />}
    </div>
  );
}

function ModalCampo({ inicial, fechar, aoSalvar }: { inicial: CampoPersonalizadoDTO | null; fechar: () => void; aoSalvar: () => void }) {
  const avisar = useAviso();
  const [nome, setNome] = useState(inicial?.nome ?? '');
  const [tipo, setTipo] = useState<TipoCampo>(inicial?.tipo ?? 'texto');
  const [opcoes, setOpcoes] = useState((inicial?.opcoes ?? []).join('\n'));
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setEnviando(true);
    setErro(null);
    const lista = opcoes.split('\n').map((o) => o.trim()).filter(Boolean);
    try {
      if (inicial) await api.patch(`/api/campos/${inicial.id}`, { nome, ...(tipo === 'selecao' ? { opcoes: lista } : {}) });
      else await api.post('/api/campos', { nome, tipo, ...(tipo === 'selecao' ? { opcoes: lista } : {}) });
      avisar(inicial ? 'Campo atualizado' : 'Campo criado');
      aoSalvar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível salvar.');
      setEnviando(false);
    }
  }

  return (
    <Modal titulo={inicial ? 'Editar campo' : 'Novo campo'} fechar={fechar}>
      <form onSubmit={salvar}>
        <Campo id="cp-nome" rotulo="Nome do campo">
          <input id="cp-nome" className="entrada" required maxLength={60} placeholder="Procedimento de interesse" value={nome} onChange={(e) => setNome(e.target.value)} />
        </Campo>
        <Campo id="cp-tipo" rotulo="Tipo" dica={inicial ? 'O tipo não muda depois de criado.' : undefined}>
          <select id="cp-tipo" className="entrada" value={tipo} disabled={!!inicial} onChange={(e) => setTipo(e.target.value as TipoCampo)}>
            {(Object.keys(ROTULO_TIPO_CAMPO) as TipoCampo[]).map((t) => <option key={t} value={t}>{ROTULO_TIPO_CAMPO[t]}</option>)}
          </select>
        </Campo>
        {tipo === 'selecao' && (
          <Campo id="cp-opcoes" rotulo="Opções (uma por linha)" dica={inicial ? 'Quem tinha uma opção que você tirar fica sem valor neste campo.' : undefined}>
            <textarea id="cp-opcoes" className="entrada" rows={5} value={opcoes} placeholder={'Botox\nPreenchimento\nLimpeza de pele'} onChange={(e) => setOpcoes(e.target.value)} />
          </Campo>
        )}
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={enviando}>{enviando ? 'Salvando…' : 'Salvar'}</button>
        </div>
      </form>
    </Modal>
  );
}
