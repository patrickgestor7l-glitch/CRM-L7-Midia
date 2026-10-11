import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { PipelineDTO, SessaoDTO, UsuarioDTO } from '../../server/compartilhado/tipos.ts';
import { api, ErroApi, quandoSessaoExpirar } from './lib/api.ts';
import { navegar, useLocal } from './lib/navegacao.ts';
import { Carregando, Falha, ProvedorAvisos } from './componentes/base.tsx';
import { ProvedorApoio, useApoio, type Apoio } from './componentes/contexto.tsx';
import { ModalNovoLead, ModalSimulador } from './componentes/modais.tsx';
import { Caixa } from './telas/Caixa.tsx';
import { Funil } from './telas/Funil.tsx';
import { ContatoDetalhe, Contatos } from './telas/Contatos.tsx';
import { Login } from './telas/Login.tsx';
import { Configuracoes } from './telas/Configuracoes.tsx';

type Estado =
  | { tipo: 'carregando' }
  | { tipo: 'fora' }
  | { tipo: 'erro'; erro: ErroApi }
  | { tipo: 'dentro'; sessao: SessaoDTO; usuarios: UsuarioDTO[]; funil: PipelineDTO };

export function App() {
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' });
  const [versao, setVersao] = useState(0);

  const carregar = useCallback(async () => {
    try {
      const [sessao, usuarios, funil] = await Promise.all([
        api.get<SessaoDTO>('/api/sessao'),
        api.get<UsuarioDTO[]>('/api/usuarios'),
        api.get<PipelineDTO>('/api/funil'),
      ]);
      setEstado({ tipo: 'dentro', sessao, usuarios, funil });
      if (location.pathname === '/' || location.pathname === '/entrar') navegar('/caixa', { substituir: true });
    } catch (e) {
      if (e instanceof ErroApi && e.status === 401) setEstado({ tipo: 'fora' });
      else setEstado({ tipo: 'erro', erro: e instanceof ErroApi ? e : new ErroApi(0, { mensagem: String(e) }) });
    }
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
          sessao: estado.sessao, usuarios: estado.usuarios, funil: estado.funil, versao,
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
  const [modal, setModal] = useState<'lead' | 'simulador' | null>(null);
  const [pendentes, setPendentes] = useState<number | null>(null);
  const [busca, setBusca] = useState('');

  useEffect(() => {
    const ler = () => api.get<{ contadores: { nao_respondidas: number } }>('/api/conversas?aba=nao_respondidas')
      .then((r) => setPendentes(r.contadores.nao_respondidas)).catch(() => {});
    void ler();
    const t = setInterval(ler, 10000);
    return () => clearInterval(t);
  }, [versao]);

  const contato = /^\/contatos\/([0-9a-f-]{36})$/.exec(caminho);
  let titulo = 'Caixa de entrada';
  let tela: ReactNode = <Caixa />;
  if (caminho.startsWith('/funil')) { titulo = 'Funil de vendas'; tela = <Funil />; }
  else if (contato) { titulo = 'Contato'; tela = <ContatoDetalhe key={contato[1]} id={contato[1]!} />; }
  else if (caminho.startsWith('/contatos')) { titulo = 'Contatos'; tela = <Contatos />; }
  else if (caminho.startsWith('/configuracoes')) { titulo = 'Configurações'; tela = <Configuracoes />; }

  const link = (para: string, rotulo: ReactNode, extra?: ReactNode) => (
    <a href={para} aria-current={caminho.startsWith(para) ? 'page' : undefined}
      onClick={(e) => { e.preventDefault(); navegar(para); }}>
      <span>{rotulo}</span>{extra}
    </a>
  );

  return (
    <div className="app">
      <aside className="lateral">
        <div className="marca">
          <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#0E4F52" /><path d="M9 8v16h8" stroke="#F2F4F1" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" /><path d="M17 8h7l-5 16" stroke="#7FB8B0" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
          CRM L7
        </div>
        <nav className="nav" aria-label="Principal">
          {link('/caixa', <>Caixa<span className="nav-resto"> de entrada</span></>, pendentes ? <span className="contador num" aria-label={`${pendentes} não respondidas`}>{pendentes}</span> : null)}
          {link('/funil', 'Funil')}
          {link('/contatos', 'Contatos')}
          {sessao.permissoes.gerenciarConfig && link('/configuracoes', <>Config<span className="nav-resto">urações</span></>)}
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
            {sessao.simuladorDisponivel && (
              <button className="btn btn-simulado" onClick={() => setModal('simulador')}>
                Simular<span className="rotulo-longo">mensagem</span>
              </button>
            )}
            <button className="btn btn-primario" onClick={() => setModal('lead')}>Novo lead</button>
          </div>
        </header>
        {sessao.empresa.modoDemo && (
          <div className="faixa-demo">
            <strong>Ambiente de demonstração.</strong> Dados fictícios. Nenhuma mensagem é enviada ou recebida pelo WhatsApp.
          </div>
        )}
        <main className="conteudo">{tela}</main>
      </div>
      {modal === 'lead' && <ModalNovoLead fechar={() => setModal(null)} />}
      {modal === 'simulador' && <ModalSimulador fechar={() => setModal(null)} />}
    </div>
  );
}
