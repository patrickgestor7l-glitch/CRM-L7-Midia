/**
 * Atividades: a "próxima ação" de cada lead (retorno, ligação, consulta...).
 * Usadas no painel da conversa, na página do contato e na tela Agenda.
 */
import { useEffect, useState, type FormEvent } from 'react';
import type { AtividadeDTO, SituacaoAgendamento, TipoAtividade } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { Campo, Modal, useAviso } from './base.tsx';
import { useApoio } from './contexto.tsx';

export const TIPOS: { valor: TipoAtividade; rotulo: string }[] = [
  { valor: 'retorno', rotulo: 'Retorno pelo WhatsApp' },
  { valor: 'ligacao', rotulo: 'Ligação' },
  { valor: 'consulta', rotulo: 'Consulta' },
  { valor: 'reuniao', rotulo: 'Reunião' },
  { valor: 'visita', rotulo: 'Visita' },
  { valor: 'proposta', rotulo: 'Enviar proposta' },
  { valor: 'tarefa', rotulo: 'Tarefa' },
];
/** Avisa o menu (contador da Agenda) sem recarregar a tela aberta. */
export const avisarAgenda = () => window.dispatchEvent(new Event('crm:agenda'));

export const rotuloTipo = (t: TipoAtividade) => TIPOS.find((x) => x.valor === t)?.rotulo ?? t;
export const ehAgendamento = (t: TipoAtividade) => t === 'consulta' || t === 'reuniao' || t === 'visita';

const SITUACOES: Record<SituacaoAgendamento, string> = {
  confirmado: 'Confirmado',
  realizado: 'Realizado',
  cancelado: 'Cancelado',
  nao_compareceu: 'Não compareceu',
};

const doisDig = (n: number) => String(n).padStart(2, '0');
const paraData = (d: Date) => `${d.getFullYear()}-${doisDig(d.getMonth() + 1)}-${doisDig(d.getDate())}`;
const paraHora = (d: Date) => `${doisDig(d.getHours())}:${doisDig(d.getMinutes())}`;

/** "Hoje 14:30", "Amanhã 09:00", "Seg 12/12 10:00", "Ontem 16:00". */
export function quando(iso: string): string {
  const d = new Date(iso);
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  const dia = new Date(d); dia.setHours(0, 0, 0, 0);
  const dif = Math.round((dia.getTime() - hoje.getTime()) / 86400000);
  const hora = paraHora(d);
  if (dif === 0) return `Hoje ${hora}`;
  if (dif === 1) return `Amanhã ${hora}`;
  if (dif === -1) return `Ontem ${hora}`;
  const semana = d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');
  return `${semana.charAt(0).toUpperCase()}${semana.slice(1)} ${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${hora}`;
}

function atalho(tipo: 'hora' | 'amanha' | 'tres' | 'semana'): Date {
  const d = new Date();
  if (tipo === 'hora') { d.setHours(d.getHours() + 1, 0, 0, 0); return d; }
  const dias = tipo === 'amanha' ? 1 : tipo === 'tres' ? 3 : 7;
  d.setDate(d.getDate() + dias);
  d.setHours(9, 0, 0, 0);
  return d;
}

// ─────────────────────────── Criar / editar ───────────────────────────

export function ModalAtividade({ contatoId, oportunidadeId, editar, base, fechar, aoSalvar }: {
  contatoId: string;
  oportunidadeId?: string | null;
  /** Atividade a editar. */
  editar?: AtividadeDTO;
  /** Valores de partida (ex.: a próxima depois de concluir uma). */
  base?: Partial<Pick<AtividadeDTO, 'tipo' | 'titulo' | 'responsavelId' | 'duracaoMin'>>;
  fechar: () => void;
  aoSalvar: (a: AtividadeDTO) => void;
}) {
  const { sessao, usuarios } = useApoio();
  const avisar = useAviso();
  const ehAtendente = sessao.usuario.papel === 'atendente';
  const inicio = editar ? new Date(editar.venceEm) : atalho('amanha');
  const [tipo, setTipo] = useState<TipoAtividade>(editar?.tipo ?? base?.tipo ?? 'retorno');
  const [titulo, setTitulo] = useState(editar?.titulo ?? base?.titulo ?? '');
  const [data, setData] = useState(paraData(inicio));
  const [hora, setHora] = useState(paraHora(inicio));
  const [duracao, setDuracao] = useState(String(editar?.duracaoMin ?? base?.duracaoMin ?? 60));
  const [resp, setResp] = useState(editar ? (editar.responsavelId ?? '') : (base?.responsavelId ?? sessao.usuario.id));
  const [obs, setObs] = useState(editar?.observacoes ?? '');
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const usar = (d: Date) => { setData(paraData(d)); setHora(paraHora(d)); };

  async function salvar(e: FormEvent) {
    e.preventDefault();
    const momento = new Date(`${data}T${hora || '09:00'}:00`);
    if (Number.isNaN(momento.getTime())) { setErro('Escolha a data e a hora.'); return; }
    setEnviando(true);
    setErro(null);
    const corpo = {
      tipo,
      titulo: titulo.trim() || null,
      observacoes: obs.trim() || null,
      venceEm: momento.toISOString(),
      duracaoMin: ehAgendamento(tipo) ? Number(duracao) || null : null,
      ...(ehAtendente ? {} : { responsavelId: resp || null }),
    };
    try {
      const a = editar
        ? await api.patch<AtividadeDTO>(`/api/atividades/${editar.id}`, corpo)
        : await api.post<AtividadeDTO>('/api/atividades', { ...corpo, contatoId, oportunidadeId: oportunidadeId ?? null });
      avisar(editar ? 'Atividade atualizada' : `Agendado: ${rotuloTipo(a.tipo)} · ${quando(a.venceEm)}`);
      aoSalvar(a);
      fechar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível salvar.');
      setEnviando(false);
    }
  }

  return (
    <Modal titulo={editar ? 'Editar atividade' : 'Próxima ação'} fechar={fechar}
      descricao={editar ? undefined : 'O que fazer com este lead, e quando. Ela aparece na Agenda e avisa quando atrasar.'}>
      <form className="form-atividade" onSubmit={salvar}>
        <Campo id="at-tipo" rotulo="O que fazer">
          <select id="at-tipo" className="entrada" value={tipo} onChange={(e) => setTipo(e.target.value as TipoAtividade)}>
            {TIPOS.map((t) => <option key={t.valor} value={t.valor}>{t.rotulo}</option>)}
          </select>
        </Campo>
        <Campo id="at-titulo" rotulo="Descrição (opcional)">
          <input id="at-titulo" className="entrada" maxLength={200} placeholder="Ex.: mandar orçamento do botox" value={titulo} onChange={(e) => setTitulo(e.target.value)} />
        </Campo>
        <div className="campo">
          <span className="rotulo">Quando</span>
          <div className="atalhos-data">
            <button type="button" className="btn btn-pequeno" onClick={() => usar(atalho('hora'))}>Daqui a 1 h</button>
            <button type="button" className="btn btn-pequeno" onClick={() => usar(atalho('amanha'))}>Amanhã 9h</button>
            <button type="button" className="btn btn-pequeno" onClick={() => usar(atalho('tres'))}>Em 3 dias</button>
            <button type="button" className="btn btn-pequeno" onClick={() => usar(atalho('semana'))}>Em 1 semana</button>
          </div>
          <div className="linha-data">
            <input aria-label="Data" className="entrada" type="date" required value={data} onChange={(e) => setData(e.target.value)} />
            <input aria-label="Hora" className="entrada" type="time" required value={hora} onChange={(e) => setHora(e.target.value)} />
          </div>
        </div>
        {ehAgendamento(tipo) && (
          <Campo id="at-dur" rotulo="Duração">
            <select id="at-dur" className="entrada" value={duracao} onChange={(e) => setDuracao(e.target.value)}>
              {[15, 30, 45, 60, 90, 120, 180, 240].map((m) => <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} h`.replace('.5', ',5')}</option>)}
            </select>
          </Campo>
        )}
        {!ehAtendente && (
          <Campo id="at-resp" rotulo="Responsável">
            <select id="at-resp" className="entrada" value={resp} onChange={(e) => setResp(e.target.value)}>
              <option value="">Sem responsável</option>
              {usuarios.map((u) => <option key={u.id} value={u.id}>{u.nome}</option>)}
            </select>
          </Campo>
        )}
        <Campo id="at-obs" rotulo="Observações (opcional)">
          <textarea id="at-obs" className="entrada" rows={2} maxLength={5000} value={obs} onChange={(e) => setObs(e.target.value)} />
        </Campo>
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={enviando}>{enviando ? 'Salvando…' : 'Salvar'}</button>
        </div>
      </form>
    </Modal>
  );
}

// ─────────────────────────── Um item ───────────────────────────

/**
 * Uma atividade com as ações dela. Ao concluir, oferece agendar a próxima
 * já preenchida (RN-ATIV-01): dois cliques para reagendar.
 */
export function ItemAtividade({ a, mostrarContato, aoMudar, abrirContato, aoEncerrar }: {
  a: AtividadeDTO;
  mostrarContato?: boolean;
  aoMudar: () => void;
  abrirContato?: () => void;
  /** Chamado ao concluir/cancelar: a lista oferece agendar a próxima. */
  aoEncerrar?: (a: AtividadeDTO) => void;
}) {
  const { sessao } = useApoio();
  const avisar = useAviso();
  const [editando, setEditando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const podeMexer = sessao.usuario.papel !== 'atendente' || !a.responsavelId || a.responsavelId === sessao.usuario.id;
  const pendente = a.estado === 'pendente';

  async function mudar(corpo: Record<string, unknown>, texto: string, oferecer = false) {
    setOcupado(true);
    try {
      const nova = await api.patch<AtividadeDTO>(`/api/atividades/${a.id}`, corpo);
      avisar(texto);
      if (oferecer) aoEncerrar?.(nova);
      aoMudar();
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível salvar.', { erro: true });
    } finally {
      setOcupado(false);
    }
  }

  async function apagar() {
    if (!window.confirm('Apagar esta atividade?')) return;
    try {
      await api.post(`/api/atividades/${a.id}/excluir`, {});
      avisar('Atividade apagada');
      aoMudar();
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível apagar.', { erro: true });
    }
  }

  const classe = `atividade${a.atrasada ? ' atrasada' : ''}${pendente ? '' : ' encerrada'}`;
  return (
    <li className={classe} data-atividade={a.id}>
      <div className="atividade-topo">
        {pendente && !ehAgendamento(a.tipo) && (
          <input type="checkbox" className="marca-concluir" aria-label={`Concluir: ${rotuloTipo(a.tipo)}`} disabled={!podeMexer || ocupado}
            onChange={() => void mudar({ estado: 'concluida' }, 'Atividade concluída', true)} />
        )}
        <div className="atividade-texto">
          <span className="atividade-quando">{a.atrasada && <span className="selo selo-perdido">Atrasada</span>} {quando(a.venceEm)}</span>
          <strong>{rotuloTipo(a.tipo)}{a.titulo ? ` · ${a.titulo}` : ''}</strong>
          {mostrarContato && (
            <button type="button" className="link-contato" onClick={abrirContato}>{a.contatoNome || a.contatoTelefone}{a.oportunidadeTitulo ? ` — ${a.oportunidadeTitulo}` : ''}</button>
          )}
          {a.observacoes && <span className="mudo atividade-obs">{a.observacoes}</span>}
          <span className="mudo atividade-meta">
            {a.responsavelNome ?? 'Sem responsável'}
            {a.duracaoMin ? ` · ${a.duracaoMin} min` : ''}
            {a.situacao ? ` · ${SITUACOES[a.situacao]}` : ''}
            {!pendente && !a.situacao ? (a.estado === 'concluida' ? ' · Concluída' : ' · Cancelada') : ''}
          </span>
        </div>
      </div>
      {podeMexer && (
        <div className="atividade-acoes">
          {pendente && ehAgendamento(a.tipo) && (
            <>
              {a.situacao !== 'confirmado' && <button className="btn btn-pequeno" disabled={ocupado} onClick={() => void mudar({ situacao: 'confirmado' }, 'Confirmado')}>Confirmar</button>}
              <button className="btn btn-pequeno" disabled={ocupado} onClick={() => void mudar({ situacao: 'realizado' }, 'Marcado como realizado', true)}>Realizado</button>
              <button className="btn btn-pequeno" disabled={ocupado} onClick={() => void mudar({ situacao: 'nao_compareceu' }, 'Marcado: não compareceu', true)}>Não compareceu</button>
              <button className="btn btn-pequeno btn-fantasma" disabled={ocupado} onClick={() => void mudar({ situacao: 'cancelado' }, 'Agendamento cancelado', true)}>Cancelar</button>
            </>
          )}
          {pendente && <button className="btn btn-pequeno btn-fantasma" onClick={() => setEditando(true)}>Editar</button>}
          {!pendente && <button className="btn btn-pequeno btn-fantasma" disabled={ocupado} onClick={() => void mudar({ estado: 'pendente', situacao: null }, 'Atividade reaberta')}>Reabrir</button>}
          <button className="btn btn-pequeno btn-fantasma texto-perigo" onClick={() => void apagar()}>Apagar</button>
        </div>
      )}
      {editando && <ModalAtividade contatoId={a.contatoId} editar={a} fechar={() => setEditando(false)} aoSalvar={aoMudar} />}
    </li>
  );
}

/**
 * Depois de concluir (ou de "não compareceu"), pergunta qual é a próxima ação,
 * com o modal já preenchido (RN-ATIV-01): dois cliques para reagendar.
 */
export function OfertaProxima({ de, fechar, aoSalvar }: { de: AtividadeDTO; fechar: () => void; aoSalvar: () => void }) {
  const [abrir, setAbrir] = useState(false);
  const repetir = de.situacao === 'nao_compareceu' || de.situacao === 'cancelado';
  return (
    <div className="oferta-proxima" role="status">
      <span>
        {de.situacao === 'nao_compareceu' ? `${de.contatoNome || 'O lead'} não compareceu. Reagendar?`
          : `Feito! Qual é a próxima ação com ${de.contatoNome || 'este lead'}?`}
      </span>
      <button className="btn btn-primario btn-pequeno" onClick={() => setAbrir(true)}>{repetir ? 'Reagendar' : 'Agendar próxima'}</button>
      <button className="btn btn-fantasma btn-pequeno" onClick={fechar}>Agora não</button>
      {abrir && (
        <ModalAtividade contatoId={de.contatoId} oportunidadeId={de.oportunidadeId}
          base={{ tipo: repetir ? de.tipo : 'retorno', titulo: repetir ? de.titulo : null, responsavelId: de.responsavelId, duracaoMin: de.duracaoMin }}
          fechar={() => setAbrir(false)} aoSalvar={() => { fechar(); aoSalvar(); }} />
      )}
    </div>
  );
}

// ─────────────────────────── Seção do lead ───────────────────────────

/**
 * Seção "Próxima ação" do painel da conversa e da página do contato:
 * as atividades pendentes do contato, com alerta quando não há nenhuma
 * e a oportunidade está em aberto (RN-ATIV-02).
 */
export function ProximaAcao({ contatoId, oportunidadeId, emAberto, aoMudar }: {
  contatoId: string;
  oportunidadeId?: string | null;
  /** Há oportunidade em aberto: sem atividade, mostra o alerta. */
  emAberto: boolean;
  aoMudar?: () => void;
}) {
  const [lista, setLista] = useState<AtividadeDTO[] | null>(null);
  const [verConcluidas, setVerConcluidas] = useState(false);
  const [concluidas, setConcluidas] = useState<AtividadeDTO[]>([]);
  const [novo, setNovo] = useState(false);
  const [versao, setVersao] = useState(0);
  const [encerrada, setEncerrada] = useState<AtividadeDTO | null>(null);

  useEffect(() => {
    let vivo = true;
    void api.get<AtividadeDTO[]>(`/api/atividades?contato=${contatoId}&periodo=pendentes`)
      .then((r) => vivo && setLista(r)).catch(() => vivo && setLista([]));
    if (verConcluidas) {
      void api.get<AtividadeDTO[]>(`/api/atividades?contato=${contatoId}&periodo=concluidas`)
        .then((r) => vivo && setConcluidas(r.slice(0, 10))).catch(() => undefined);
    }
    return () => { vivo = false; };
  }, [contatoId, versao, verConcluidas]);

  const recarregar = () => { setVersao((v) => v + 1); avisarAgenda(); aoMudar?.(); };

  return (
    <div className="secao secao-proxima">
      <div className="secao-titulo">
        <h3>Próxima ação</h3>
        <button className="btn btn-pequeno" onClick={() => setNovo(true)}>+ Agendar</button>
      </div>
      {lista === null ? <p className="mudo" style={{ margin: 0 }}>Carregando…</p>
        : lista.length === 0 ? (
          emAberto ? (
            <div className="alerta alerta-aviso sem-acao">
              <strong>Sem próxima ação.</strong> Lead sem data marcada é lead esquecido.{' '}
              <button className="btn btn-primario btn-pequeno" onClick={() => setNovo(true)}>Agendar agora</button>
            </div>
          ) : <p className="mudo" style={{ margin: 0 }}>Nada agendado.</p>
        ) : (
          <ul className="lista-atividades">
            {lista.map((a) => <ItemAtividade key={a.id} a={a} aoMudar={recarregar} aoEncerrar={setEncerrada} />)}
          </ul>
        )}
      {encerrada && <OfertaProxima de={encerrada} fechar={() => setEncerrada(null)} aoSalvar={recarregar} />}
      <button className="btn btn-fantasma btn-pequeno" onClick={() => setVerConcluidas((v) => !v)}>
        {verConcluidas ? 'Esconder concluídas' : 'Ver concluídas'}
      </button>
      {verConcluidas && (
        concluidas.length === 0 ? <p className="mudo" style={{ margin: 0 }}>Nenhuma concluída ainda.</p>
          : <ul className="lista-atividades">{concluidas.map((a) => <ItemAtividade key={a.id} a={a} aoMudar={recarregar} />)}</ul>
      )}
      {novo && <ModalAtividade contatoId={contatoId} oportunidadeId={oportunidadeId} fechar={() => setNovo(false)} aoSalvar={recarregar} />}
    </div>
  );
}
