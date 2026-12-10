import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { PipelineDTO, SessaoDTO, UsuarioDTO } from '../../server/compartilhado/tipos.ts';
import { api, ErroApi, quandoSessaoExpirar } from './lib/api.ts';
import { navegar, useLocal } from './lib/navegacao.ts';
import { Carregando, Falha, ProvedorAvisos } from './componentes/base.tsx';
import { ProvedorApoio, useApoio, type Apoio } from './componentes/contexto.tsx';
import { ModalNovoLead, ModalSimulador } from './componentes/modais.tsx';
import { Caixa } from './telas/Caixa.tsx';
import { Funil } from './telas/Funil.tsx';
import { Agenda } from './telas/Agenda.tsx';
import { Resultados } from './telas/Resultados.tsx';
import { ModalNotificacoes, useVigiaNovidades } from './componentes/notificacoes.tsx';
import { ContatoDetalhe, Contatos } from './telas/Contatos.tsx';
import { Login } from './telas/Login.tsx';
import { Configuracoes } from './telas/Configuracoes.tsx';
import { Clientes } from './telas/Clientes.tsx';
import { Anuncios } from './telas/Anuncios.tsx';
import { Automacoes } from './telas/Automacoes.tsx';
import { aplicarCorMarca, BotaoTema, EVENTO_MARCA } from './componentes/aparencia.tsx';
import type { MarcaDTO } from '../../server/compartilhado/tipos.ts';

type Estado =
  | { tipo: 'carregando' }
  | { tipo: 'fora' }
  | { tipo: 'erro'; erro: ErroApi }
  | { tipo: 'dentro'; sessao: SessaoDTO; usuarios: UsuarioDTO[]; funis: PipelineDTO[] };

export function App() {
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' });
  const [versao, setVersao] = useState(0);

  const carregar = useCallback(async () => {
    try {
      const [sessao, usuarios, funis] = await Promise.all([
        api.get<SessaoDTO>('/api/sessao'),
        api.get<UsuarioDTO[]>('/api/usuarios'),
        api.get<PipelineDTO[]>('/api/funis'),
      ]);
      setEstado({ tipo: 'dentro', sessao, usuarios, funis });
      if (location.pathname === '/' || location.pathname === '/entrar') navegar('/caixa', { substituir: true });
    } catch (e) {
      if (e instanceof ErroApi && e.status === 401) setEstado({ tipo: 'fora' });
      else setEstado({ tipo: 'erro', erro: e instanceof ErroApi ? e : new ErroApi(0, { mensagem: String(e) }) });
    }
  }, []);

  const recarregarFunis = useCallback(async () => {
    const funis = await api.get<PipelineDTO[]>('/api/funis');
    setEstado((e) => (e.tipo === 'dentro' ? { ...e, funis } : e));
    setVersao((v) => v + 1);
  }, []);

  useEffect(() => {
    quandoSessaoExpirar(() => setEstado({ tipo: 'fora' }));
    void carregar();
  }, [carregar]);

  return (
    <ProvedorAvisos>
      {estado.tipo === 'carregando' && <Carregando />}
      {estado.tipo === 'erro' && <Falha erro={estado.erro} tentar={() => void carregar()} />}
      {estado.tipo === 'fora' && <Login aoEntrar={() => void carregar()} />}
      {estado.tipo === 'dentro' && (
        <ProvedorApoio valor={{
          sessao: estado.sessao, usuarios: estado.usuarios, versao, recarregarFunis,
          funis: estado.funis, funil: estado.funis.find((f) => f.principal) ?? estado.funis[0]!,
          sinalizarMudanca: () => setVersao((v) => v + 1),
          sair: async () => { await api.post('/api/sessao/encerrar'); setEstado({ tipo: 'fora' }); navegar('/', { substituir: true }); },
        } satisfies Apoio}>
          <Casca />
        </ProvedorApoio>
      )}
    </ProvedorAvisos>
  );
}

function Casca() {
  const { caminho } = useLocal();
  const { sessao, sair, versao } = useApoio();
  const [modal, setModal] = useState<'lead' | 'simulador' | 'notificacoes' | null>(null);
  useVigiaNovidades(sessao);
  const [pendentes, setPendentes] = useState<number | null>(null);
  const [agenda, setAgenda] = useState<{ atrasadas: number; hoje: number } | null>(null);
  const [busca, setBusca] = useState('');
  const [marca, setMarca] = useState<MarcaDTO>(sessao.marca);

  useEffect(() => {
    aplicarCorMarca(marca.cor);
    document.title = marca.nome ? `${marca.nome} · CRM` : 'CRM L7';
  }, [marca]);
  useEffect(() => {
    const ouvir = (e: Event) => setMarca((e as CustomEvent<MarcaDTO>).detail);
    window.addEventListener(EVENTO_MARCA, ouvir);
    return () => { window.removeEventListener(EVENTO_MARCA, ouvir); aplicarCorMarca(null); };
  }, []);

  useEffect(() => {
    const ler = () => api.get<{ contadores: { nao_respondidas: number } }>('/api/conversas?aba=nao_respondidas')
      .then((r) => setPendentes(r.contadores.nao_respondidas)).catch(() => {});
    const lerAgenda = () => api.get<{ atrasadas: number; hoje: number }>('/api/atividades/resumo').then(setAgenda).catch(() => {});
    void ler();
    void lerAgenda();
    const ta = setInterval(lerAgenda, 60000);
    window.addEventListener('crm:agenda', lerAgenda);
    const t = setInterval(ler, 10000);
    return () => { clearInterval(t); clearInterval(ta); window.removeEventListener('crm:agenda', lerAgenda); };
  }, [versao]);

  const contato = /^\/contatos\/([0-9a-f-]{36})$/.exec(caminho);
  let titulo = 'Caixa de entrada';
  let tela: ReactNode = <Caixa />;
  if (caminho.startsWith('/funil')) { titulo = 'Funil de vendas'; tela = <Funil />; }
  else if (caminho.startsWith('/agenda')) { titulo = 'Agenda'; tela = <Agenda />; }
  else if (caminho.startsWith('/resultados') && sessao.permissoes.gerenciarConfig) { titulo = 'Resultados'; tela = <Resultados />; }
  else if (caminho.startsWith('/automacoes') && sessao.permissoes.gerenciarConfig) { titulo = 'Automações'; tela = <Automacoes />; }
  else if (caminho.startsWith('/anuncios') && sessao.permissoes.gerenciarConfig) { titulo = 'Anúncios do Meta'; tela = <Anuncios />; }
  else if (contato) { titulo = 'Contato'; tela = <ContatoDetalhe key={contato[1]} id={contato[1]!} />; }
  else if (caminho.startsWith('/contatos')) { titulo = 'Contatos'; tela = <Contatos />; }
  else if (caminho.startsWith('/configuracoes')) { titulo = 'Configurações'; tela = <Configuracoes />; }
  else if (caminho.startsWith('/clientes') && sessao.operador) { titulo = 'Clientes da agência'; tela = <Clientes />; }

  async function voltarAoPainel() {
    try { await api.post('/api/plataforma/voltar'); } finally { location.href = '/clientes'; }
  }

  const link = (para: string, icone: ReactNode, rotulo: ReactNode, extra?: ReactNode) => (
    <a href={para} aria-current={caminho.startsWith(para) ? 'page' : undefined}
      onClick={(e) => { e.preventDefault(); navegar(para); }}>
      {icone}<span>{rotulo}</span>{extra}
    </a>
  );

  return (
    <div className="app">
      <aside className="lateral">
        <div className="marca">
          {marca.logoVersao ? (
            <img className="logo-marca" src={`/api/marca/logo?v=${marca.logoVersao}`} alt="" />
          ) : marca.nome ? (
            <span className="logo-letra">{marca.nome.slice(0, 1).toUpperCase()}</span>
          ) : (
            <svg width="34" height="34" viewBox="0 0 32 32" aria-hidden="true">
              <defs>
                <linearGradient id="marca-l7" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#2563EB" />
                  <stop offset="1" stopColor="#6938EF" />
                </linearGradient>
              </defs>
              <rect width="32" height="32" rx="9" fill="url(#marca-l7)" />
              <path d="M10 9v14h6" stroke="#fff" strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M17 9h6l-4 14" stroke="#BFD4FF" strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
          <span className="marca-nome">{marca.nome ?? (marca.logoVersao ? sessao.empresa.nome : 'CRM L7')}<small>{marca.subtitulo ?? (marca.nome || marca.logoVersao ? 'CRM' : 'Mídia e Performance')}</small></span>
        </div>
        <nav className="nav" aria-label="Principal">
          {link('/caixa', <IconeCaixa />, <>Caixa<span className="nav-resto"> de entrada</span></>, pendentes ? <span className="contador num" aria-label={`${pendentes} não respondidas`}>{pendentes}</span> : null)}
          {link('/funil', <IconeFunil />, 'Funil')}
          {link('/agenda', <IconeAgenda />, 'Agenda', agenda && agenda.atrasadas + agenda.hoje > 0
            ? <span className={`contador num${agenda.atrasadas ? '' : ' contador-calmo'}`}
                aria-label={`${agenda.atrasadas} atrasadas, ${agenda.hoje} para hoje`}>{agenda.atrasadas + agenda.hoje}</span>
            : null)}
          {link('/contatos', <IconeContatos />, 'Contatos')}
          {sessao.permissoes.gerenciarConfig && link('/resultados', <IconeResultados />, 'Resultados')}
          {sessao.permissoes.gerenciarConfig && link('/automacoes', <IconeAutomacoes />, 'Automações')}
          {sessao.permissoes.gerenciarConfig && link('/anuncios', <IconeAnuncios />, 'Anúncios')}
          {sessao.permissoes.gerenciarConfig && link('/configuracoes', <IconeConfig />, <>Config<span className="nav-resto">urações</span></>)}
          {sessao.operador && link('/clientes', <IconeClientes />, 'Clientes')}
        </nav>
        <div className="lateral-rodape">
          <span className="empresa">{sessao.empresa.nome}</span>
          <span className="usuario">{sessao.usuario.nome} · {sessao.usuario.papel === 'admin' ? 'Administração' : sessao.usuario.papel === 'supervisor' ? 'Supervisão' : 'Atendimento'}</span>
          <button onClick={() => void sair()}>Sair</button>
        </div>
      </aside>
      <div className="principal">
        <header className="topo">
          <h1>{titulo}</h1>
          <form className="busca-global" role="search" onSubmit={(e) => { e.preventDefault(); navegar(`/contatos?busca=${encodeURIComponent(busca)}`); }}>
            <input className="entrada" type="search" placeholder="Buscar contato" aria-label="Buscar contato" value={busca} onChange={(e) => setBusca(e.target.value)} />
          </form>
          <div className="acoes">
            <BotaoTema />
            <button className="btn btn-icone btn-sino" title="Notificações e aplicativo" aria-label="Notificações e aplicativo" onClick={() => setModal('notificacoes')}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
            </button>
            {sessao.simuladorDisponivel && (
              <button className="btn btn-simulado" onClick={() => setModal('simulador')}>
                Simular<span className="rotulo-longo">mensagem</span>
              </button>
            )}
            <button className="btn btn-primario" onClick={() => setModal('lead')}>Novo lead</button>
          </div>
        </header>
        {sessao.suporte && (
          <div className="faixa-suporte" role="status">
            <span><strong>Você está no CRM de {sessao.empresa.nome}</strong> como suporte da agência. O cliente vê que você está acessando.</span>
            <button className="btn btn-pequeno" onClick={() => void voltarAoPainel()}>Voltar ao painel da agência</button>
          </div>
        )}
        {!sessao.suporte && sessao.acessoAgencia && (
          <div className="faixa-suporte" role="status">
            <span><strong>A agência está acessando o seu CRM agora</strong> para dar suporte ({sessao.acessoAgencia.nome}).</span>
          </div>
        )}
        {sessao.empresa.modoDemo && (
          <div className="faixa-demo">
            <strong>Ambiente de demonstração.</strong> Dados fictícios. Nenhuma mensagem é enviada ou recebida pelo WhatsApp.
          </div>
        )}
        <main className="conteudo">{tela}</main>
      </div>
      {modal === 'lead' && <ModalNovoLead fechar={() => setModal(null)} />}
      {modal === 'simulador' && <ModalSimulador fechar={() => setModal(null)} />}
      {modal === 'notificacoes' && <ModalNotificacoes fechar={() => setModal(null)} sair={() => void sair()} />}
    </div>
  );
}

// ─────────────────────────── Ícones da navegação ───────────────────────────
// Traço de 1.8, 18px: o mesmo peso em todos, para a lateral ficar uniforme.

function Traco({ children }: { children: ReactNode }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

const IconeCaixa = () => (
  <Traco><path d="M3 12h4l2 3h6l2-3h4" /><path d="M5.5 5h13L21 12v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6z" /></Traco>
);
const IconeFunil = () => (
  <Traco><rect x="3" y="4" width="5" height="16" rx="1.5" /><rect x="10" y="4" width="5" height="11" rx="1.5" /><rect x="17" y="4" width="4" height="7" rx="1.5" /></Traco>
);
const IconeAgenda = () => (
  <Traco><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /><path d="m9 15 2 2 4-4" /></Traco>
);
const IconeResultados = () => (
  <Traco><path d="M4 20h16" /><path d="M7 16v-4M12 16V7M17 16v-6" /></Traco>
);
const IconeAnuncios = () => (
  <Traco><path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18.5 5.5a9 9 0 0 1 0 13" /></Traco>
);
const IconeAutomacoes = () => (
  <Traco><path d="M13 2.5 4.5 13.5H12l-1 8 8.5-11H12z" /></Traco>
);
const IconeContatos = () => (
  <Traco><path d="M17 19v-1.2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4V19" /><circle cx="10" cy="7" r="3.4" /><path d="M17.5 13.2a3.6 3.6 0 0 1 3.5 3.6V19" /></Traco>
);
const IconeClientes = () => (
  <Traco><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /><path d="M3 13h18" /></Traco>
);
const IconeConfig = () => (
  <Traco><circle cx="12" cy="12" r="3.2" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.2 5.2l2.1 2.1M16.7 16.7l2.1 2.1M18.8 5.2l-2.1 2.1M7.3 16.7l-2.1 2.1" /></Traco>
);
