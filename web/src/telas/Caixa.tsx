import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  ContatoDTO, ConversaDetalheDTO, ConversaResumoDTO, EventoConversaDTO, MensagemDTO, OportunidadeDTO, TipoMidia,
} from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dinheiro, horaMensagem, nomeOuTelefone, tamanhoArquivo, telefone, tempoRelativo } from '../lib/formato.ts';
import { definirParametro, useLocal } from '../lib/navegacao.ts';
import {
  Avatar, Campo, CampoDinheiro, Carregando, EstadoSalvar, Falha, Modal, SeloSimulado, SeloStatus, useAviso, Vazio,
} from '../componentes/base.tsx';
import { useApoio } from '../componentes/contexto.tsx';
import {
  GavetaOportunidade, Resultado, SeletorEtapa, SeletorResponsavel, TrilhoEtapas, useSalvarOportunidade,
} from '../componentes/oportunidade.tsx';
import { ModalNovaOportunidade } from '../componentes/modais.tsx';
import { ProximaAcao } from '../componentes/atividades.tsx';
import { useMenuRespostas } from '../componentes/respostas.tsx';
import { CamposContato, EditorEtiquetas, ListaEtiquetas } from '../componentes/etiquetas.tsx';
import { OrigemContato } from '../componentes/origem.tsx';
import { AgendadasConversa, ModalAgendar } from '../componentes/programados.tsx';
import { aplicarVariaveis } from '../../../server/compartilhado/variaveis.ts';

type Aba = 'nao_respondidas' | 'minhas' | 'todas';
const ABAS: { id: Aba; nome: string }[] = [
  { id: 'nao_respondidas', nome: 'Não respondidas' },
  { id: 'minhas', nome: 'Minhas' },
  { id: 'todas', nome: 'Todas' },
];

export function Caixa() {
  const { busca: params } = useLocal();
  const { versao } = useApoio();
  const aba = (params.get('aba') as Aba | null) ?? 'todas';
  const conversaId = params.get('c');
  const [termo, setTermo] = useState(params.get('busca') ?? '');
  const [termoAtivo, setTermoAtivo] = useState(termo);
  const [painelAberto, setPainelAberto] = useState(false);
  const [novaConversa, setNovaConversa] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setTermoAtivo(termo), 250);
    return () => clearTimeout(t);
  }, [termo]);

  const lista = useCarga(
    () => api.get<{ conversas: ConversaResumoDTO[]; contadores: Record<Aba, number> }>(
      `/api/conversas?aba=${aba}&busca=${encodeURIComponent(termoAtivo)}`),
    [aba, termoAtivo, versao],
    5000,
  );

  return (
    <div className={`caixa${conversaId ? ' com-conversa' : ''}${painelAberto ? ' com-painel' : ''}`}>
      <section className="lista-conversas" aria-label="Conversas">
        <div className="abas" role="tablist">
          {ABAS.map((a) => (
            <button key={a.id} role="tab" aria-selected={aba === a.id} onClick={() => definirParametro('aba', a.id === 'todas' ? null : a.id, { substituir: true })}>
              {a.nome}
              {lista.dados && <span className="n num">{lista.dados.contadores[a.id]}</span>}
            </button>
          ))}
        </div>
        <div className="busca">
          <input className="entrada" type="search" placeholder="Buscar por nome ou telefone" aria-label="Buscar conversa"
            value={termo} onChange={(e) => setTermo(e.target.value)} />
          <button type="button" className="btn btn-pequeno btn-nova-conversa" title="Mandar mensagem para um número" onClick={() => setNovaConversa(true)}>
            + Nova
          </button>
        </div>
        {novaConversa && <ModalNovaConversa fechar={() => setNovaConversa(false)}
          aoAbrir={(id) => { setNovaConversa(false); definirParametro('c', id); void lista.recarregar({ silencioso: true }); }} />}
        <div className="itens">
          {lista.carregando && !lista.dados && <Carregando linhas={6} />}
          {lista.erro && !lista.dados && <Falha erro={lista.erro} tentar={() => lista.recarregar()} />}
          {lista.dados?.conversas.length === 0 && (
            <Vazio
              titulo={termoAtivo ? 'Nada encontrado' : aba === 'nao_respondidas' ? 'Ninguém esperando resposta' : 'Nenhuma conversa'}
              texto={termoAtivo ? 'Tente outro nome ou telefone.' : aba === 'nao_respondidas' ? 'Toda conversa com mensagem nova do lead aparece aqui.' : 'Crie um lead ou simule uma mensagem recebida para começar.'}
            />
          )}
          {lista.dados?.conversas.map((cv) => (
            <button key={cv.id} className={`item-conversa${cv.aguardandoResposta ? ' aguardando' : ''}`}
              aria-current={cv.id === conversaId} onClick={() => { definirParametro('c', cv.id); setPainelAberto(false); }}>
              <Avatar nome={cv.contatoNome} contatoId={cv.canalConectado ? cv.contatoId : undefined} />
              <span className="nome">{nomeOuTelefone(cv.contatoNome, cv.contatoTelefone)}</span>
              <span className="quando">{tempoRelativo(cv.ultimaMensagemEm)}</span>
              <span className="previa">{cv.previa ?? 'Sem mensagens ainda'}</span>
              <span className="meta">
                <ListaEtiquetas lista={cv.etiquetas} max={2} />
                {cv.aguardandoResposta && <span className="selo selo-aguardando">Aguardando resposta</span>}
                <SeloResultado cv={cv} />
                {cv.canalSimulado && <SeloSimulado texto="Canal simulado" />}
                {cv.responsavelNome && <span className="mudo" style={{ fontSize: 12 }}>{cv.responsavelNome}</span>}
              </span>
            </button>
          ))}
        </div>
      </section>

      {conversaId
        ? <Thread key={conversaId} conversaId={conversaId} aoMudar={() => lista.recarregar({ silencioso: true })}
            painelAberto={painelAberto} alternarPainel={() => setPainelAberto((v) => !v)} />
        : <section className="thread"><Vazio titulo="Escolha uma conversa" texto="As conversas com mensagem nova do lead aparecem em Não respondidas." /></section>}
    </div>
  );
}

/** Selo discreto do resultado: venda ganha, perdida, ou contato que já comprou antes. */
function SeloResultado({ cv }: { cv: ConversaResumoDTO }) {
  if (cv.statusOportunidade === 'ganho') return <span className="selo selo-ganho" title="Venda ganha">✓ Ganho</span>;
  if (cv.statusOportunidade === 'perdido') return <span className="selo selo-perdido" title="Venda perdida">Perdido</span>;
  if (cv.jaCliente) return <span className="selo selo-ganho" title="Já comprou antes">Já é cliente</span>;
  return null;
}

/** Mensagens e eventos do funil, intercalados por horário. */
type ItemLinha = { tipo: 'msg'; m: MensagemDTO; quando: string } | { tipo: 'evento'; e: EventoConversaDTO; quando: string };

function linhaDoTempo(msgs: MensagemDTO[], eventos: EventoConversaDTO[]): ItemLinha[] {
  // Só eventos a partir da primeira mensagem carregada (a conversa mostra as 500 últimas).
  const inicio = msgs[0]?.criadoEm ?? '';
  const itens: ItemLinha[] = [
    ...msgs.map((m) => ({ tipo: 'msg' as const, m, quando: m.criadoEm })),
    ...eventos.filter((e) => e.ocorridoEm >= inicio || msgs.length < 500).map((e) => ({ tipo: 'evento' as const, e, quando: e.ocorridoEm })),
  ];
  return itens.sort((a, b) => a.quando.localeCompare(b.quando));
}

function separarPorDia(itens: ItemLinha[]) {
  const grupos: { dia: string; itens: ItemLinha[] }[] = [];
  for (const it of itens) {
    const d = new Date(it.quando);
    const hoje = new Date();
    const ontem = new Date(Date.now() - 86_400_000);
    const dia = d.toDateString() === hoje.toDateString() ? 'Hoje'
      : d.toDateString() === ontem.toDateString() ? 'Ontem'
      : d.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });
    const ultimo = grupos.at(-1);
    if (ultimo?.dia === dia) ultimo.itens.push(it);
    else grupos.push({ dia, itens: [it] });
  }
  return grupos;
}

function LinhaEvento({ e }: { e: EventoConversaDTO }) {
  return (
    <div className={`evento-linha evento-${e.tipo}`}>
      <span className="evento-texto">{e.texto}</span>
      <span className="num">{horaMensagem(e.ocorridoEm)}</span>
      {e.usuarioNome && <span>· {e.usuarioNome}</span>}
    </div>
  );
}

/**
 * Status de entrega no padrão do WhatsApp: relógio (enviando), um tique
 * (enviada), dois tiques encaixados (entregue) e dois tiques azuis (lida).
 */
function StatusEntrega({ status }: { status: string | null }) {
  if (status === 'Failed' || status === 'Expired' || status === 'Canceled') {
    return <span className="status-entrega falha">falha ao enviar</span>;
  }
  const rotulo = status === 'Queued' ? 'Enviando' : status === 'Sent' ? 'Enviada' : status === 'Delivered' ? 'Entregue'
    : status === 'Read' || status === 'Played' ? 'Lida' : null;
  if (!rotulo) return null;
  const lida = rotulo === 'Lida';
  return (
    <span className={`tiques${lida ? ' lida' : ''}`} title={rotulo} role="img" aria-label={rotulo}>
      {status === 'Queued' ? (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3"><circle cx="6" cy="6" r="4.6" /><path d="M6 3.4V6l1.8 1.2" strokeLinecap="round" /></svg>
      ) : status === 'Sent' ? (
        <svg width="16" height="11" viewBox="0 0 16 11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5.8l2.6 2.6L11.6 2" /></svg>
      ) : (
        <svg width="18" height="11" viewBox="0 0 18 11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M1.5 5.8l2.6 2.6L10.1 2" /><path d="M7.2 8.2l.2.2L13.4 2" /></svg>
      )}
    </span>
  );
}

const NOME_MIDIA: Record<TipoMidia, string> = { imagem: 'Foto', audio: 'Áudio', video: 'Vídeo', documento: 'Documento', figurinha: 'Figurinha' };

/** Anexo da mensagem. O arquivo é buscado na hora pelo servidor (nada fica guardado). */
function Midia({ m, abrir }: { m: MensagemDTO; abrir?: (id: string) => void }) {
  const md = m.midia!;
  const [falhou, setFalhou] = useState(false);
  const src = `/api/mensagens/${m.id}/midia`;
  const mini = md.temMiniatura ? `/api/mensagens/${m.id}/miniatura` : undefined;
  if (!md.disponivel || falhou) {
    return (
      <div className="midia-indisponivel">
        {mini && <img src={mini} alt="" className="midia-mini" />}
        <span>
          <strong>{NOME_MIDIA[md.tipo]}</strong>{' — '}
          {md.disponivel ? 'não está mais disponível no WhatsApp. Continua no celular conectado.' : 'abra no celular para ver.'}
        </span>
      </div>
    );
  }
  switch (md.tipo) {
    case 'imagem':
    case 'figurinha':
      return (
        <a className={`midia-imagem${md.tipo === 'figurinha' ? ' figurinha' : ''}`} href={src} target="_blank" rel="noopener" title="Abrir"
          onClick={(e) => {
            if (!abrir || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            abrir(m.id);
          }}>
          <img src={src} alt={NOME_MIDIA[md.tipo]} loading="lazy" onError={() => setFalhou(true)}
            style={mini ? { backgroundImage: `url(${mini})` } : undefined} />
        </a>
      );
    case 'audio':
      return <audio className="midia-audio" controls preload="none" src={src} onError={() => setFalhou(true)} />;
    case 'video':
      return <video className="midia-video" controls preload="none" poster={mini} src={src} onError={() => setFalhou(true)} />;
    default:
      return (
        <a className="midia-doc" href={`${src}?baixar=1`}>
          <span className="midia-doc-icone" aria-hidden="true">📄</span>
          <span className="midia-doc-nome">{md.nome ?? 'Documento'}</span>
          <span className="mudo">{tamanhoArquivo(md.bytes)}</span>
        </a>
      );
  }
}

/** Visualizador de fotos no estilo do WhatsApp Web: topo com quem enviou, setas e miniaturas embaixo. */
function Visualizador({ cv, inicial, fechar }: { cv: ConversaDetalheDTO; inicial: string; fechar: () => void }) {
  const fotos = cv.mensagens.filter((m) => m.midia?.disponivel && m.midia.tipo === 'imagem');
  const [atual, setAtual] = useState(inicial);
  const i = Math.max(0, fotos.findIndex((m) => m.id === atual));
  const m = fotos[i];
  const ir = (d: number) => { const n = fotos[i + d]; if (n) setAtual(n.id); };
  const faixa = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function tecla(e: KeyboardEvent) {
      if (e.key === 'Escape') fechar();
      else if (e.key === 'ArrowLeft') ir(-1);
      else if (e.key === 'ArrowRight') ir(1);
    }
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  });
  useEffect(() => {
    faixa.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [atual]);
  if (!m) return null;
  const doContato = m.direcao === 'entrada';
  const quem = doContato ? nomeOuTelefone(cv.contatoNome, cv.contatoTelefone) : (m.autorNome ?? 'Você');
  const quando = new Date(m.criadoEm);
  const hoje = quando.toDateString() === new Date().toDateString();
  const hora = quando.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const data = hoje ? `Hoje às ${hora}` : `${quando.toLocaleDateString('pt-BR')} às ${hora}`;
  const src = `/api/mensagens/${m.id}/midia`;
  return (
    <div className="visualizador" role="dialog" aria-modal="true" aria-label="Foto da conversa">
      <header className="visualizador-topo">
        <Avatar nome={doContato ? cv.contatoNome : quem} contatoId={doContato && cv.canalConectado ? cv.contatoId : undefined} grande />
        <div className="visualizador-quem">
          <strong>{quem}</strong>
          <span>{data}</span>
        </div>
        <a className="visualizador-acao" href={`${src}?baixar=1`} title="Baixar" aria-label="Baixar">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M12 15.6 7.4 11l1.4-1.4 2.2 2.2V4h2v7.8l2.2-2.2 1.4 1.4L12 15.6zM5 18h14v2H5z" /></svg>
        </a>
        <button type="button" className="visualizador-acao" onClick={fechar} title="Fechar (Esc)" aria-label="Fechar">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z" /></svg>
        </button>
      </header>
      <div className="visualizador-palco" onClick={(e) => { if (e.target === e.currentTarget) fechar(); }}>
        <button type="button" className="visualizador-seta" onClick={() => ir(-1)} disabled={i === 0} aria-label="Foto anterior">‹</button>
        <img key={m.id} src={src} alt={m.texto ?? 'Foto'}
          style={m.midia?.temMiniatura ? { backgroundImage: `url(/api/mensagens/${m.id}/miniatura)` } : undefined} />
        <button type="button" className="visualizador-seta" onClick={() => ir(1)} disabled={i === fotos.length - 1} aria-label="Próxima foto">›</button>
      </div>
      {m.texto && <p className="visualizador-legenda">{m.texto}</p>}
      {fotos.length > 1 && (
        <div className="visualizador-faixa" ref={faixa}>
          {fotos.map((f) => (
            <button type="button" key={f.id} aria-current={f.id === m.id} onClick={() => setAtual(f.id)} aria-label="Ver esta foto">
              <img src={f.midia!.temMiniatura ? `/api/mensagens/${f.id}/miniatura` : `/api/mensagens/${f.id}/midia`} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Balao({ m, abrir }: { m: MensagemDTO; abrir?: (id: string) => void }) {
  const classe = m.notaInterna ? 'balao nota' : `balao ${m.direcao}${m.simulada ? ' simulado' : ''}`;
  // Saída real pela interface: mostra o status de entrega em vez de selo de simulação.
  const real = m.direcao === 'saida' && !m.simulada && !m.notaInterna && m.origem === 'interface';
  return (
    <div className={`${classe}${m.midia ? ' com-midia' : ''}`}>
      {m.notaInterna && <div className="rotulo" style={{ marginBottom: 2 }}>Nota interna — só a equipe vê</div>}
      {m.midia && <Midia m={m} abrir={abrir} />}
      {m.texto && <div className="texto">{m.texto}</div>}
      <div className="rodape">
        {m.simulada && <SeloSimulado texto={m.direcao === 'entrada' ? 'Recebida no simulador' : 'Resposta simulada — não enviada'} />}
        {m.midia?.disponivel && <a className="baixar" href={`/api/mensagens/${m.id}/midia?baixar=1`}>Baixar</a>}
        {m.autorNome && <span>{m.autorNome}</span>}
        <span className="num">{horaMensagem(m.criadoEm)}</span>
        {real && <StatusEntrega status={m.status} />}
      </div>
    </div>
  );
}

const LIMITE_ARQUIVO = 16 * 1024 * 1024;

function paraBase64(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(new Error('Não foi possível ler o arquivo.'));
    r.readAsDataURL(b);
  });
}

function formatarDuracao(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Gravação de áudio pelo microfone do navegador (vai como mensagem de voz). */
function useGravador(aoConcluir: (blob: Blob, segundos: number) => Promise<void>, aoErro: (msg: string) => void) {
  const [gravando, setGravando] = useState(false);
  const [segundos, setSegundos] = useState(0);
  const rec = useRef<{ mr: MediaRecorder; partes: Blob[]; inicio: number; timer: ReturnType<typeof setInterval>; enviar: boolean } | null>(null);

  function parar(enviar: boolean) {
    const r = rec.current;
    if (!r) return;
    r.enviar = enviar;
    clearInterval(r.timer);
    if (r.mr.state !== 'inactive') r.mr.stop();
  }
  useEffect(() => () => parar(false), []);

  async function iniciar() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      aoErro('Este navegador não grava áudio.');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      aoErro('Sem acesso ao microfone. Permita o microfone para este site no navegador.');
      return;
    }
    const mr = new MediaRecorder(stream);
    const atual = { mr, partes: [] as Blob[], inicio: Date.now(), enviar: false, timer: setInterval(() => setSegundos(Math.round((Date.now() - atual.inicio) / 1000)), 500) };
    rec.current = atual;
    mr.ondataavailable = (e) => { if (e.data.size > 0) atual.partes.push(e.data); };
    mr.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      setGravando(false);
      rec.current = null;
      const dur = Math.max(1, Math.round((Date.now() - atual.inicio) / 1000));
      if (atual.enviar && atual.partes.length) void aoConcluir(new Blob(atual.partes, { type: mr.mimeType || 'audio/webm' }), dur);
    };
    mr.start();
    setSegundos(0);
    setGravando(true);
  }

  return { gravando, segundos, iniciar, cancelar: () => parar(false), concluir: async () => parar(true) };
}

function Thread({ conversaId, aoMudar, painelAberto, alternarPainel }: {
  conversaId: string; aoMudar: () => void; painelAberto: boolean; alternarPainel: () => void;
}) {
  const avisar = useAviso();
  const { sinalizarMudanca, versao, sessao } = useApoio();
  const carga = useCarga(() => api.get<ConversaDetalheDTO>(`/api/conversas/${conversaId}`), [conversaId, versao], 5000);
  const cv = carga.dados;
  const [modo, setModo] = useState<'simulada' | 'nota'>('simulada');
  const [texto, setTexto] = useState('');
  const [agendando, setAgendando] = useState(false);
  const [versaoAgendadas, setVersaoAgendadas] = useState(0);
  const caixaTexto = useRef<HTMLTextAreaElement>(null);
  const respostas = useMenuRespostas(texto, (r) => {
    setTexto(aplicarVariaveis(r.texto, { nomeContato: cv?.contato.nome ?? null, atendente: sessao.usuario.nome, empresa: sessao.empresa.nome }));
    requestAnimationFrame(() => caixaTexto.current?.focus());
  });
  const [enviando, setEnviando] = useState(false);
  const fim = useRef<HTMLDivElement>(null);
  const seletorArquivo = useRef<HTMLInputElement>(null);
  const qtd = cv?.mensagens.length ?? 0;

  async function postarArquivo(corpo: { base64: string; mime: string; nome: string | null; legenda?: string | null; voz?: boolean; duracaoS?: number }) {
    setEnviando(true);
    try {
      await api.post(`/api/conversas/${conversaId}/midia`, corpo);
      await carga.recarregar({ silencioso: true });
      aoMudar();
      sinalizarMudanca();
      return true;
    } catch (err) {
      avisar(err instanceof ErroApi ? err.message : 'Não foi possível enviar o arquivo.', { erro: true });
      return false;
    } finally {
      setEnviando(false);
    }
  }

  async function enviarArquivo(f: File) {
    if (f.size > LIMITE_ARQUIVO) {
      avisar('Arquivo grande demais (máximo 16 MB).', { erro: true });
      return;
    }
    // O texto digitado vira a legenda da foto/vídeo/documento.
    const ok = await postarArquivo({ base64: await paraBase64(f), mime: f.type || 'application/octet-stream', nome: f.name, legenda: texto.trim() || null });
    if (ok) setTexto('');
  }

  const gravacao = useGravador(async (blob, segundos) => {
    await postarArquivo({ base64: await paraBase64(blob), mime: blob.type || 'audio/webm', nome: null, voz: true, duracaoS: segundos });
  }, (msg) => avisar(msg, { erro: true }));
  useEffect(() => { fim.current?.scrollIntoView({ block: 'end' }); }, [qtd]);
  const [vendo, setVendo] = useState<string | null>(null);
  useEffect(() => setVendo(null), [conversaId]);

  async function registrar(e?: FormEvent) {
    e?.preventDefault();
    if (!texto.trim() || enviando) return;
    setEnviando(true);
    try {
      await api.post(`/api/conversas/${conversaId}/mensagens`, { texto, notaInterna: modo === 'nota' });
      setTexto('');
      await carga.recarregar({ silencioso: true });
      aoMudar();
      sinalizarMudanca();
    } catch (err) {
      avisar(err instanceof ErroApi ? err.message : 'Não foi possível registrar.', { erro: true });
    } finally {
      setEnviando(false);
    }
  }

  async function atualizarConversa(patch: { responsavelId?: string | null; status?: 'aberta' | 'fechada'; lida?: boolean }) {
    try {
      const novo = await api.patch<ConversaDetalheDTO>(`/api/conversas/${conversaId}`, patch);
      carga.definir(() => novo);
      aoMudar();
    } catch (err) {
      avisar(err instanceof ErroApi ? err.message : 'Não foi possível salvar.', { erro: true });
    }
  }

  if (carga.erro && !cv) return <section className="thread"><Falha erro={carga.erro} tentar={() => carga.recarregar()} /></section>;
  if (!cv) return <section className="thread"><Carregando linhas={5} /></section>;

  return (
    <>
      <section className="thread" aria-label={`Conversa com ${nomeOuTelefone(cv.contatoNome, cv.contatoTelefone)}`}>
        <div className="thread-topo">
          <button className="btn btn-fantasma btn-pequeno voltar" onClick={() => definirParametro('c', null)}>Voltar</button>
          <Avatar nome={cv.contatoNome} contatoId={cv.canalConectado ? cv.contatoId : undefined} grande />
          <div className="quem">
            <strong>{nomeOuTelefone(cv.contatoNome, cv.contatoTelefone)} <SeloResultado cv={cv} /></strong>
            <span className="num">{telefone(cv.contatoTelefone)} · {cv.canalNome}</span>
          </div>
          <div className="controles">
            <label className="sr" htmlFor="cv-resp">Responsável pelo atendimento</label>
            <SeletorResponsavelConversa valor={cv.responsavelId} aoMudar={(v) => void atualizarConversa({ responsavelId: v })} />
            {cv.aguardandoResposta && (
              <button className="btn btn-pequeno" title="Tira de “Aguardando resposta” sem responder"
                onClick={() => void atualizarConversa({ lida: true })}>
                Marcar como lida
              </button>
            )}
            <button className="btn btn-pequeno" onClick={() => void atualizarConversa({ status: cv.status === 'aberta' ? 'fechada' : 'aberta' })}>
              {cv.status === 'aberta' ? 'Fechar conversa' : 'Reabrir conversa'}
            </button>
            <button className="btn btn-pequeno botao-painel" aria-expanded={painelAberto} onClick={alternarPainel}>Lead</button>
          </div>
        </div>

        <div className="mensagens">
          {cv.mensagens.length === 0 && <Vazio titulo="Conversa sem mensagens" texto="Registre uma resposta simulada ou use o simulador para receber uma mensagem." />}
          {separarPorDia(linhaDoTempo(cv.mensagens, cv.eventos)).map((g) => (
            <div key={g.dia} style={{ display: 'contents' }}>
              <div className="dia">{g.dia}</div>
              {g.itens.map((it) => it.tipo === 'msg'
                ? <Balao key={it.m.id} m={it.m} abrir={setVendo} />
                : <LinhaEvento key={it.e.id} e={it.e} />)}
            </div>
          ))}
          <div ref={fim} />
        </div>
        {vendo && <Visualizador cv={cv} inicial={vendo} fechar={() => setVendo(null)} />}

        {/* A hachura marca só o que é SIMULADO: com o WhatsApp conectado a mensagem sai de verdade. */}
        <AgendadasConversa conversaId={conversaId} versao={versaoAgendadas} />
        {agendando && <ModalAgendar conversaId={conversaId} textoInicial={texto} real={cv.canalConectado} fechar={() => setAgendando(false)}
          aoAgendar={() => { setAgendando(false); setTexto(''); setVersaoAgendadas((v) => v + 1); }} />}
        <form className={`compositor ${modo === 'nota' ? 'modo-nota' : cv.canalConectado ? '' : 'modo-simulado'}`} onSubmit={registrar}>
          <div className="modos" role="group" aria-label="Tipo de registro">
            <button type="button" aria-pressed={modo === 'simulada'} onClick={() => setModo('simulada')}>
              {cv.canalConectado ? 'Mensagem' : 'Resposta simulada'}
            </button>
            <button type="button" className="nota" aria-pressed={modo === 'nota'} onClick={() => setModo('nota')}>Nota interna</button>
          </div>
          {gravacao.gravando && modo !== 'nota' ? (
            <div className="linha gravando">
              <span className="ponto-gravando" aria-hidden="true" />
              <span className="num">Gravando áudio… {formatarDuracao(gravacao.segundos)}</span>
              <button type="button" className="btn" onClick={gravacao.cancelar}>Cancelar</button>
              <button type="button" className="btn btn-primario" onClick={() => void gravacao.concluir()}>Enviar áudio</button>
            </div>
          ) : (
          <div className="linha">
            {cv.aceitaMidia && modo !== 'nota' && (
              <>
                <input ref={seletorArquivo} type="file" hidden onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void enviarArquivo(f);
                }} />
                <button type="button" className="btn btn-icone" title="Anexar foto, vídeo ou documento" aria-label="Anexar arquivo"
                  disabled={enviando} onClick={() => seletorArquivo.current?.click()}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" /></svg>
                </button>
              </>
            )}
            <label className="sr" htmlFor="compor">{modo === 'nota' ? 'Escrever nota interna' : 'Escrever mensagem'}</label>
            <div className="caixa-com-menu">
              {respostas.menu}
              <textarea id="compor" ref={caixaTexto} className="entrada" value={texto} onChange={(e) => setTexto(e.target.value)}
                placeholder={modo === 'nota' ? 'Anotação para a equipe…' : cv.canalConectado ? 'Escreva a mensagem… (/ para respostas rápidas)' : 'Escreva a resposta… (/ para respostas rápidas)'}
                aria-expanded={respostas.aberto} aria-autocomplete="list"
                onKeyDown={(e) => {
                  if (respostas.teclar(e)) return;
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void registrar();
                }} />
            </div>
            <button type="button" className="btn btn-icone" title="Respostas rápidas (/)" aria-label="Respostas rápidas"
              onClick={() => { setTexto('/'); caixaTexto.current?.focus(); }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7z" /></svg>
            </button>
            {modo !== 'nota' && (
              <button type="button" className="btn btn-icone" title="Agendar mensagem" aria-label="Agendar mensagem" onClick={() => setAgendando(true)}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2.5M9 2h6" /></svg>
              </button>
            )}
            {cv.aceitaMidia && modo !== 'nota' && !texto.trim() ? (
              <button type="button" className="btn btn-primario btn-icone" title="Gravar áudio" aria-label="Gravar áudio"
                disabled={enviando} onClick={() => void gravacao.iniciar()}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v4" /></svg>
              </button>
            ) : (
              <button type="submit" className={`btn ${modo === 'nota' ? '' : 'btn-primario'}`} disabled={enviando || !texto.trim()}>
                {modo === 'nota' ? 'Salvar nota' : cv.canalConectado ? 'Enviar' : 'Registrar resposta'}
              </button>
            )}
          </div>
          )}
          {modo === 'nota' && <div className="aviso">A nota fica só no CRM e não conta como resposta ao lead.</div>}
          {modo !== 'nota' && !cv.canalConectado && (
            <div className="aviso">Fica registrada no CRM como simulada. Nada é enviado pelo WhatsApp. Ctrl+Enter registra.</div>
          )}
        </form>
      </section>

      <aside className="painel" aria-label="Lead">
        {painelAberto && <div className="secao"><button className="btn btn-pequeno" onClick={alternarPainel}>Fechar painel</button></div>}
        <PainelLead cv={cv} aoMudar={() => { void carga.recarregar({ silencioso: true }); aoMudar(); }} />
      </aside>
    </>
  );
}

/** Atendente só pode assumir para si ou remover responsável. Admin/supervisor escolhe qualquer um. */
function SeletorResponsavelConversa({ valor, aoMudar }: { valor: string | null; aoMudar: (v: string | null) => void }) {
  const { usuarios, sessao } = useApoio();
  const perm = sessao.permissoes;
  const opcoes = perm.atribuirConversas ? usuarios : usuarios.filter((u) => u.id === sessao.usuario.id);
  return (
    <select id="cv-resp" className="entrada seletor-compacto" title="Responsável pelo atendimento" value={valor ?? ''}
      onChange={(e) => aoMudar(e.target.value || null)}>
      <option value="">Sem responsável</option>
      {opcoes.map((u) => <option key={u.id} value={u.id}>{u.nome}</option>)}
    </select>
  );
}

/** Edição com salvamento automático ao sair do campo. */
function useCampoContato(contato: ContatoDTO, aoSalvar: (c: ContatoDTO) => void) {
  const avisar = useAviso();
  const [estado, setEstado] = useState<'ocioso' | 'salvando' | 'salvo' | 'erro'>('ocioso');
  async function salvar(patch: Partial<Pick<ContatoDTO, 'nome' | 'email' | 'observacoes'> & { telefone: string }>) {
    setEstado('salvando');
    try {
      aoSalvar(await api.patch<ContatoDTO>(`/api/contatos/${contato.id}`, patch));
      setEstado('salvo');
      return true;
    } catch (e) {
      setEstado('erro');
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível salvar.', { erro: true });
      return false;
    }
  }
  return { salvar, estado };
}

function PainelLead({ cv, aoMudar }: { cv: ConversaDetalheDTO; aoMudar: () => void }) {
  const { sessao } = useApoio();
  const perm = sessao.permissoes;
  const [contato, setContato] = useState(cv.contato);
  const [op, setOp] = useState<OportunidadeDTO | null>(cv.oportunidade);
  const [gaveta, setGaveta] = useState(false);
  const [novaOp, setNovaOp] = useState(false);
  useEffect(() => setContato(cv.contato), [cv.contato.atualizadoEm, cv.contato.id]);
  useEffect(() => setOp(cv.oportunidade), [cv.oportunidade?.atualizadoEm, cv.oportunidade?.id]);

  const { salvar: salvarContato, estado: estadoContato } = useCampoContato(contato, (c) => { setContato(c); aoMudar(); });
  const { salvar: salvarOp, estado: estadoOp } = useSalvarOportunidade((o) => { setOp(o); aoMudar(); });
  const podeEditarOp = op ? (perm.editarTodasOportunidades || op.responsavelId === sessao.usuario.id) : false;

  const [nome, setNome] = useState(contato.nome ?? '');
  const [email, setEmail] = useState(contato.email ?? '');
  const [tel, setTel] = useState(telefone(contato.telefone));
  const [obs, setObs] = useState(contato.observacoes ?? '');
  useEffect(() => {
    setNome(contato.nome ?? ''); setEmail(contato.email ?? ''); setTel(telefone(contato.telefone)); setObs(contato.observacoes ?? '');
  }, [contato.id, contato.atualizadoEm]);

  return (
    <>
      <div className="secao">
        <div className="secao-titulo"><h3>Contato</h3><EstadoSalvar estado={estadoContato} /></div>
        <Campo id="pl-nome" rotulo="Nome">
          <input id="pl-nome" className="entrada" value={nome} disabled={!perm.editarContatos}
            onChange={(e) => setNome(e.target.value)}
            onBlur={() => nome !== (contato.nome ?? '') && void salvarContato({ nome: nome || null })} />
        </Campo>
        <Campo id="pl-tel" rotulo="Telefone">
          <input id="pl-tel" className="entrada num" inputMode="tel" value={tel} disabled={!perm.editarContatos}
            onChange={(e) => setTel(e.target.value)}
            onBlur={async () => {
              if (tel === telefone(contato.telefone)) return;
              if (!(await salvarContato({ telefone: tel }))) setTel(telefone(contato.telefone));
            }} />
        </Campo>
        <Campo id="pl-email" rotulo="E-mail">
          <input id="pl-email" className="entrada" type="email" value={email} disabled={!perm.editarContatos}
            onChange={(e) => setEmail(e.target.value)}
            onBlur={() => email !== (contato.email ?? '') && void salvarContato({ email: email || null })} />
        </Campo>
        <Campo id="pl-obs" rotulo="Observações">
          <textarea id="pl-obs" className="entrada" value={obs} disabled={!perm.editarContatos}
            onChange={(e) => setObs(e.target.value)}
            onBlur={() => obs !== (contato.observacoes ?? '') && void salvarContato({ observacoes: obs || null })} />
        </Campo>
        <OrigemContato contato={contato} aoMudar={(c) => setContato(c)} />
        <div className="campo">
          <span className="rotulo">Etiquetas</span>
          <EditorEtiquetas contato={contato} aoMudar={(c) => { setContato(c); aoMudar(); }} />
        </div>
        <CamposContato contato={contato} aoMudar={(c) => setContato(c)} />
      </div>

      <ProximaAcao contatoId={contato.id} oportunidadeId={op?.statusComercial === 'em_aberto' ? op.id : null}
        emAberto={op?.statusComercial === 'em_aberto'} />

      {op ? (
        <>
          <div className="secao">
            <div className="secao-titulo"><h3>{op.titulo}</h3><EstadoSalvar estado={estadoOp} /></div>
            <TrilhoEtapas etapaId={op.etapaId} />
            <Campo id="pl-etapa" rotulo="Etapa do funil">
              <SeletorEtapa id="pl-etapa" valor={op.etapaId} nomeAtual={op.etapaNome} desabilitado={!podeEditarOp} aoMudar={(v) => void salvarOp(op.id, { etapaId: v })} />
            </Campo>
            <Campo id="pl-resp" rotulo="Responsável pela oportunidade">
              <SeletorResponsavel id="pl-resp" valor={op.responsavelId} aoMudar={(v) => void salvarOp(op.id, { responsavelId: v })} />
            </Campo>
            {perm.editarFinanceiro && (
              <CampoDinheiro id="pl-valor" rotulo="Valor estimado" valor={op.valorEstimadoCents}
                aoSair={(v) => v !== op.valorEstimadoCents && void salvarOp(op.id, { valorEstimadoCents: v })} />
            )}
            <button className="btn btn-pequeno" onClick={() => setGaveta(true)}>Ver detalhes e histórico</button>
          </div>
          {perm.editarFinanceiro && <Resultado op={op} salvar={(p) => salvarOp(op.id, p)} />}
          {!perm.editarFinanceiro && op.statusComercial !== 'em_aberto' && (
            <div className="secao"><div className="secao-titulo"><h3>Resultado</h3><SeloStatus status={op.statusComercial} /></div></div>
          )}
          {op.statusComercial !== 'em_aberto' && (
            <div className="secao">
              <p className="mudo" style={{ margin: 0 }}>
                {op.statusComercial === 'ganho' ? `Venda de ${dinheiro(op.valorFechadoCents)} registrada.` : 'Oportunidade perdida.'} Se o lead voltar com outro interesse, abra uma nova oportunidade.
              </p>
              <button className="btn btn-pequeno" onClick={() => setNovaOp(true)}>Nova oportunidade</button>
            </div>
          )}
        </>
      ) : (
        <div className="secao">
          <div className="secao-titulo"><h3>Oportunidade</h3></div>
          <p className="mudo" style={{ margin: 0 }}>Este contato ainda não tem oportunidade no funil.</p>
          <button className="btn btn-primario btn-pequeno" onClick={() => setNovaOp(true)}>Criar oportunidade</button>
        </div>
      )}

      {gaveta && op && <GavetaOportunidade id={op.id} fechar={() => setGaveta(false)} aoMudar={(o) => { setOp(o); aoMudar(); }} />}
      {novaOp && <ModalNovaOportunidade contato={contato} fechar={() => setNovaOp(false)} aoCriar={(o) => { setOp(o); aoMudar(); }} />}
    </>
  );
}

/** Conversa com qualquer número — inclusive quem nunca mandou mensagem. */
function ModalNovaConversa({ fechar, aoAbrir }: { fechar: () => void; aoAbrir: (conversaId: string) => void }) {
  const [tel, setTel] = useState('');
  const [nome, setNome] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function abrir(e: FormEvent) {
    e.preventDefault();
    setEnviando(true);
    setErro(null);
    try {
      const r = await api.post<{ conversaId: string }>('/api/conversas/nova', { telefone: tel, ...(nome.trim() ? { nome: nome.trim() } : {}) });
      aoAbrir(r.conversaId);
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível abrir a conversa.');
      setEnviando(false);
    }
  }

  return (
    <Modal titulo="Nova conversa" fechar={fechar}>
      <form onSubmit={abrir}>
        <Campo id="nc-tel" rotulo="Telefone (com DDD)">
          <input id="nc-tel" className="entrada num" inputMode="tel" required autoFocus placeholder="(31) 98888-7777"
            value={tel} onChange={(e) => setTel(e.target.value)} />
        </Campo>
        <Campo id="nc-nome" rotulo="Nome (opcional)" dica="Se o número já é um contato, abre a conversa dele.">
          <input id="nc-nome" className="entrada" maxLength={200} value={nome} onChange={(e) => setNome(e.target.value)} />
        </Campo>
        <p className="mudo" style={{ fontSize: 13, margin: '0 0 12px' }}>
          Com o WhatsApp conectado, a mensagem sai de verdade pelo seu número. Para não arriscar um bloqueio do WhatsApp,
          prefira falar com quem conhece a empresa ou pediu contato.
        </p>
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={enviando || !tel.trim()}>{enviando ? 'Abrindo…' : 'Abrir conversa'}</button>
        </div>
      </form>
    </Modal>
  );
}
