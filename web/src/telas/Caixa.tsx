import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  ContatoDTO, ConversaDetalheDTO, ConversaResumoDTO, MensagemDTO, OportunidadeDTO,
} from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dinheiro, horaMensagem, nomeOuTelefone, telefone, tempoRelativo } from '../lib/formato.ts';
import { definirParametro, useLocal } from '../lib/navegacao.ts';
import {
  Avatar, Campo, CampoDinheiro, Carregando, EstadoSalvar, Falha, SeloSimulado, SeloStatus, useAviso, Vazio,
} from '../componentes/base.tsx';
import { useApoio } from '../componentes/contexto.tsx';
import {
  GavetaOportunidade, Resultado, SeletorEtapa, SeletorResponsavel, TrilhoEtapas, useSalvarOportunidade,
} from '../componentes/oportunidade.tsx';
import { ModalNovaOportunidade } from '../componentes/modais.tsx';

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
        </div>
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
              <span className="nome">{nomeOuTelefone(cv.contatoNome, cv.contatoTelefone)}</span>
              <span className="quando">{tempoRelativo(cv.ultimaMensagemEm)}</span>
              <span className="previa">{cv.previa ?? 'Sem mensagens ainda'}</span>
              <span className="meta">
                {cv.aguardandoResposta && <span className="selo selo-aguardando">Aguardando resposta</span>}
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

function separarPorDia(msgs: MensagemDTO[]) {
  const grupos: { dia: string; msgs: MensagemDTO[] }[] = [];
  for (const m of msgs) {
    const d = new Date(m.criadoEm);
    const hoje = new Date();
    const ontem = new Date(Date.now() - 86_400_000);
    const dia = d.toDateString() === hoje.toDateString() ? 'Hoje'
      : d.toDateString() === ontem.toDateString() ? 'Ontem'
      : d.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });
    const ultimo = grupos.at(-1);
    if (ultimo?.dia === dia) ultimo.msgs.push(m);
    else grupos.push({ dia, msgs: [m] });
  }
  return grupos;
}

/** Status de entrega de mensagem enviada de verdade pelo WhatsApp. */
function statusEnvio(status: string | null): { texto: string; falha: boolean } | null {
  switch (status) {
    case 'Queued': return { texto: 'enviando…', falha: false };
    case 'Sent': return { texto: 'enviada ✓', falha: false };
    case 'Delivered': return { texto: 'entregue ✓✓', falha: false };
    case 'Read':
    case 'Played': return { texto: 'lida ✓✓', falha: false };
    case 'Failed':
    case 'Expired':
    case 'Canceled': return { texto: 'falha ao enviar', falha: true };
    default: return null;
  }
}

function Balao({ m }: { m: MensagemDTO }) {
  const classe = m.notaInterna ? 'balao nota' : `balao ${m.direcao}${m.simulada ? ' simulado' : ''}`;
  // Saída real pela interface: mostra o status de entrega em vez de selo de simulação.
  const real = m.direcao === 'saida' && !m.simulada && !m.notaInterna && m.origem === 'interface';
  const entrega = real ? statusEnvio(m.status) : null;
  return (
    <div className={classe}>
      {m.notaInterna && <div className="rotulo" style={{ marginBottom: 2 }}>Nota interna — só a equipe vê</div>}
      {m.texto}
      <div className="rodape">
        {m.simulada && <SeloSimulado texto={m.direcao === 'entrada' ? 'Recebida no simulador' : 'Resposta simulada — não enviada'} />}
        {entrega && <span className={entrega.falha ? 'status-entrega falha' : 'status-entrega'}>{entrega.texto}</span>}
        {m.autorNome && <span>{m.autorNome}</span>}
        <span className="num">{horaMensagem(m.criadoEm)}</span>
      </div>
    </div>
  );
}

function Thread({ conversaId, aoMudar, painelAberto, alternarPainel }: {
  conversaId: string; aoMudar: () => void; painelAberto: boolean; alternarPainel: () => void;
}) {
  const avisar = useAviso();
  const { sinalizarMudanca, versao } = useApoio();
  const carga = useCarga(() => api.get<ConversaDetalheDTO>(`/api/conversas/${conversaId}`), [conversaId, versao], 5000);
  const cv = carga.dados;
  const [modo, setModo] = useState<'simulada' | 'nota'>('simulada');
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const fim = useRef<HTMLDivElement>(null);
  const qtd = cv?.mensagens.length ?? 0;
  useEffect(() => { fim.current?.scrollIntoView({ block: 'end' }); }, [qtd]);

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

  async function atualizarConversa(patch: { responsavelId?: string | null; status?: 'aberta' | 'fechada' }) {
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
          <Avatar nome={cv.contatoNome} />
          <div className="quem">
            <strong>{nomeOuTelefone(cv.contatoNome, cv.contatoTelefone)}</strong>
            <span className="num">{telefone(cv.contatoTelefone)} · {cv.canalNome}</span>
          </div>
          <div className="controles">
            <label className="sr" htmlFor="cv-resp">Responsável pelo atendimento</label>
            <SeletorResponsavelConversa valor={cv.responsavelId} aoMudar={(v) => void atualizarConversa({ responsavelId: v })} />
            <button className="btn btn-pequeno" onClick={() => void atualizarConversa({ status: cv.status === 'aberta' ? 'fechada' : 'aberta' })}>
              {cv.status === 'aberta' ? 'Fechar conversa' : 'Reabrir conversa'}
            </button>
            <button className="btn btn-pequeno botao-painel" aria-expanded={painelAberto} onClick={alternarPainel}>Lead</button>
          </div>
        </div>

        <div className="mensagens">
          {cv.mensagens.length === 0 && <Vazio titulo="Conversa sem mensagens" texto="Registre uma resposta simulada ou use o simulador para receber uma mensagem." />}
          {separarPorDia(cv.mensagens).map((g) => (
            <div key={g.dia} style={{ display: 'contents' }}>
              <div className="dia">{g.dia}</div>
              {g.msgs.map((m) => <Balao key={m.id} m={m} />)}
            </div>
          ))}
          <div ref={fim} />
        </div>

        <form className={`compositor ${modo === 'nota' ? 'modo-nota' : 'modo-simulado'}`} onSubmit={registrar}>
          <div className="modos" role="group" aria-label="Tipo de registro">
            <button type="button" aria-pressed={modo === 'simulada'} onClick={() => setModo('simulada')}>
              {cv.canalConectado ? 'Mensagem' : 'Resposta simulada'}
            </button>
            <button type="button" className="nota" aria-pressed={modo === 'nota'} onClick={() => setModo('nota')}>Nota interna</button>
          </div>
          <div className="linha">
            <label className="sr" htmlFor="compor">{modo === 'nota' ? 'Escrever nota interna' : 'Escrever mensagem'}</label>
            <textarea id="compor" className="entrada" value={texto} onChange={(e) => setTexto(e.target.value)}
              placeholder={modo === 'nota' ? 'Anotação para a equipe…' : cv.canalConectado ? 'Escreva a mensagem…' : 'Escreva a resposta…'}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void registrar(); }} />
            <button type="submit" className={`btn ${modo === 'nota' ? '' : 'btn-primario'}`} disabled={enviando || !texto.trim()}>
              {modo === 'nota' ? 'Salvar nota' : cv.canalConectado ? 'Enviar' : 'Registrar resposta'}
            </button>
          </div>
          <div className="aviso">
            {modo === 'nota'
              ? 'A nota fica só no CRM e não conta como resposta ao lead.'
              : cv.canalConectado
                ? 'Enviada de verdade pelo WhatsApp conectado.'
                : 'Fica registrada no CRM como simulada. Nada é enviado pelo WhatsApp.'}
            {' '}Ctrl+Enter {modo === 'nota' ? 'registra' : cv.canalConectado ? 'envia' : 'registra'}.
          </div>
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
      </div>

      {op ? (
        <>
          <div className="secao">
            <div className="secao-titulo"><h3>{op.titulo}</h3><EstadoSalvar estado={estadoOp} /></div>
            <TrilhoEtapas etapaId={op.etapaId} />
            <Campo id="pl-etapa" rotulo="Etapa do funil">
              <SeletorEtapa id="pl-etapa" valor={op.etapaId} desabilitado={!podeEditarOp} aoMudar={(v) => void salvarOp(op.id, { etapaId: v })} />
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
