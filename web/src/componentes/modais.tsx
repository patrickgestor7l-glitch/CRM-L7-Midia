import { useEffect, useState, type FormEvent } from 'react';
import type {
  ContatoDTO, ContatoResumoDTO, ConversaDetalheDTO, OportunidadeDTO,
} from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { navegar } from '../lib/navegacao.ts';
import { nomeOuTelefone, telefone } from '../lib/formato.ts';
import { Campo, CampoDinheiro, Modal, useAviso } from './base.tsx';
import { useApoio } from './contexto.tsx';

function useEnvio() {
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<ErroApi | null>(null);
  async function enviar<T>(fn: () => Promise<T>): Promise<T | null> {
    setEnviando(true);
    setErro(null);
    try {
      return await fn();
    } catch (e) {
      setErro(e instanceof ErroApi ? e : new ErroApi(0, { mensagem: String(e) }));
      return null;
    } finally {
      setEnviando(false);
    }
  }
  return { enviando, erro, enviar, campos: erro?.campos() ?? {} };
}

/** 409 de contato existente: oferece ir ao contato em vez de só reclamar. */
function ErroComAtalho({ erro, fechar }: { erro: ErroApi | null; fechar: () => void }) {
  if (!erro) return null;
  const existente = erro.codigo === 'contato_existente' ? (erro.detalhes as { contatoId?: string } | undefined)?.contatoId : undefined;
  return (
    <div className="alerta alerta-erro" role="alert">
      {erro.message}{' '}
      {existente && (
        <button type="button" className="btn btn-fantasma btn-pequeno" onClick={() => { fechar(); navegar(`/contatos/${existente}`); }}>
          Abrir contato existente
        </button>
      )}
    </div>
  );
}

/** Com mais de um funil, deixa escolher em qual a oportunidade nasce (na 1ª etapa dele). */
function CampoFunil({ id, valor, aoMudar }: { id: string; valor: string; aoMudar: (v: string) => void }) {
  const { funis } = useApoio();
  if (funis.length < 2) return null;
  return (
    <Campo id={id} rotulo="Funil" dica="Entra na primeira etapa dele.">
      <select id={id} className="entrada" value={valor} onChange={(e) => aoMudar(e.target.value)}>
        {funis.map((f) => <option key={f.id} value={f.id}>{f.nome}{f.principal ? ' (principal)' : ''}</option>)}
      </select>
    </Campo>
  );
}

function usePrimeiraEtapa(funilInicial?: string) {
  const { funis, funil } = useApoio();
  const [funilId, setFunilId] = useState(funilInicial && funis.some((f) => f.id === funilInicial) ? funilInicial : funil.id);
  const etapaId = funis.find((f) => f.id === funilId)?.etapas[0]?.id ?? null;
  return { funilId, setFunilId, etapaId };
}

export function ModalNovoLead({ fechar, funilInicial }: { fechar: () => void; funilInicial?: string }) {
  const avisar = useAviso();
  const { sinalizarMudanca } = useApoio();
  const destino = usePrimeiraEtapa(funilInicial);
  const [nome, setNome] = useState('');
  const [tel, setTel] = useState('');
  const [email, setEmail] = useState('');
  const [titulo, setTitulo] = useState('');
  const [valor, setValor] = useState<number | null>(null);
  const { enviando, erro, enviar, campos } = useEnvio();

  async function submeter(e: FormEvent) {
    e.preventDefault();
    const r = await enviar(() => api.post<{ conversaId: string; oportunidade: OportunidadeDTO }>('/api/leads', {
      nome, telefone: tel, email: email || null, titulo: titulo || undefined, valorEstimadoCents: valor, etapaId: destino.etapaId,
    }));
    if (r) {
      avisar(`Lead criado: ${nome}`);
      sinalizarMudanca();
      fechar();
      navegar(`/caixa?c=${r.conversaId}`);
    }
  }

  return (
    <Modal titulo="Novo lead" descricao="Cria o contato, a conversa e a oportunidade na primeira etapa do funil." fechar={fechar}>
      <form onSubmit={submeter} noValidate>
        <Campo id="nl-nome" rotulo="Nome" erro={campos['nome']}>
          <input id="nl-nome" className="entrada" value={nome} onChange={(e) => setNome(e.target.value)} autoFocus required />
        </Campo>
        <div className="grade-2">
          <Campo id="nl-tel" rotulo="WhatsApp" erro={campos['telefone']} dica="Com DDD">
            <input id="nl-tel" className="entrada" inputMode="tel" placeholder="(11) 98888-7777" value={tel} onChange={(e) => setTel(e.target.value)} required />
          </Campo>
          <Campo id="nl-email" rotulo="E-mail (opcional)" erro={campos['email']}>
            <input id="nl-email" className="entrada" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Campo>
        </div>
        <Campo id="nl-titulo" rotulo="Interesse" dica="Ex.: Harmonização facial. Vira o título da oportunidade.">
          <input id="nl-titulo" className="entrada" value={titulo} onChange={(e) => setTitulo(e.target.value)} />
        </Campo>
        <CampoDinheiro id="nl-valor" rotulo="Valor estimado (opcional)" valor={valor} aoMudar={setValor} />
        <CampoFunil id="nl-funil" valor={destino.funilId} aoMudar={destino.setFunilId} />
        <ErroComAtalho erro={erro} fechar={fechar} />
        <div className="rodape-modal">
          <button type="button" className="btn btn-fantasma" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={enviando}>{enviando ? 'Criando…' : 'Criar lead'}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Simula a CHEGADA de uma mensagem. O backend monta um payload no formato do
 * webhook e o passa pelo mesmo processamento de uma mensagem real; o
 * resultado fica marcado como simulado no banco.
 */
export function ModalSimulador({ fechar, telefoneInicial }: { fechar: () => void; telefoneInicial?: string }) {
  const avisar = useAviso();
  const { sinalizarMudanca } = useApoio();
  const [contatos, setContatos] = useState<ContatoResumoDTO[]>([]);
  const [escolhido, setEscolhido] = useState<string>(telefoneInicial ?? '');
  const [tel, setTel] = useState('');
  const [nome, setNome] = useState('');
  const [texto, setTexto] = useState('');
  const { enviando, erro, enviar, campos } = useEnvio();
  useEffect(() => { void api.get<ContatoResumoDTO[]>('/api/contatos').then(setContatos).catch(() => {}); }, []);
  const novo = escolhido === '';

  async function submeter(e: FormEvent) {
    e.preventDefault();
    const r = await enviar(() => api.post<{ conversaId: string; oportunidadeCriada: boolean; conversa: ConversaDetalheDTO }>(
      '/api/simulador/mensagem-recebida',
      { telefone: novo ? tel : escolhido, nome: novo ? nome || undefined : undefined, texto },
    ));
    if (r) {
      avisar(r.oportunidadeCriada ? 'Mensagem simulada recebida. Nova oportunidade criada no funil.' : 'Mensagem simulada recebida.');
      sinalizarMudanca();
      fechar();
      navegar(`/caixa?c=${r.conversaId}`);
    }
  }

  return (
    <Modal simulado titulo="Simular mensagem recebida" fechar={fechar}
      descricao="Passa pelo mesmo processamento de uma mensagem real, mas fica marcada como simulada. Nada é enviado nem recebido pelo WhatsApp.">
      <form onSubmit={submeter} noValidate>
        <Campo id="sim-quem" rotulo="Quem envia">
          <select id="sim-quem" className="entrada" value={escolhido} onChange={(e) => setEscolhido(e.target.value)}>
            <option value="">Um número novo</option>
            {contatos.map((c) => <option key={c.id} value={c.telefone}>{nomeOuTelefone(c.nome, c.telefone)} — {telefone(c.telefone)}</option>)}
          </select>
        </Campo>
        {novo && (
          <div className="grade-2">
            <Campo id="sim-tel" rotulo="Telefone" erro={campos['telefone']}>
              <input id="sim-tel" className="entrada" inputMode="tel" placeholder="(11) 98888-7777" value={tel} onChange={(e) => setTel(e.target.value)} />
            </Campo>
            <Campo id="sim-nome" rotulo="Nome no WhatsApp (opcional)">
              <input id="sim-nome" className="entrada" value={nome} onChange={(e) => setNome(e.target.value)} />
            </Campo>
          </div>
        )}
        <Campo id="sim-texto" rotulo="Mensagem" erro={campos['texto']}>
          <textarea id="sim-texto" className="entrada" value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Oi! Vi o anúncio e queria saber o valor." autoFocus />
        </Campo>
        {erro && !Object.keys(campos).length && <div className="alerta alerta-erro" role="alert">{erro.message}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn btn-fantasma" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-simulado" disabled={enviando}>{enviando ? 'Simulando…' : 'Simular chegada'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function ModalNovoContato({ fechar }: { fechar: () => void }) {
  const avisar = useAviso();
  const [nome, setNome] = useState('');
  const [tel, setTel] = useState('');
  const [email, setEmail] = useState('');
  const [obs, setObs] = useState('');
  const { enviando, erro, enviar, campos } = useEnvio();

  async function submeter(e: FormEvent) {
    e.preventDefault();
    const c = await enviar(() => api.post<ContatoDTO>('/api/contatos', { nome: nome || null, telefone: tel, email: email || null, observacoes: obs || null }));
    if (c) {
      avisar('Contato criado');
      fechar();
      navegar(`/contatos/${c.id}`);
    }
  }

  return (
    <Modal titulo="Novo contato" fechar={fechar}>
      <form onSubmit={submeter} noValidate>
        <Campo id="nc-nome" rotulo="Nome" erro={campos['nome']}>
          <input id="nc-nome" className="entrada" value={nome} onChange={(e) => setNome(e.target.value)} autoFocus />
        </Campo>
        <div className="grade-2">
          <Campo id="nc-tel" rotulo="Telefone" erro={campos['telefone']} dica="Com DDD">
            <input id="nc-tel" className="entrada" inputMode="tel" value={tel} onChange={(e) => setTel(e.target.value)} />
          </Campo>
          <Campo id="nc-email" rotulo="E-mail" erro={campos['email']}>
            <input id="nc-email" className="entrada" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Campo>
        </div>
        <Campo id="nc-obs" rotulo="Observações">
          <textarea id="nc-obs" className="entrada" value={obs} onChange={(e) => setObs(e.target.value)} />
        </Campo>
        <ErroComAtalho erro={erro} fechar={fechar} />
        <div className="rodape-modal">
          <button type="button" className="btn btn-fantasma" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={enviando}>{enviando ? 'Salvando…' : 'Criar contato'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function ModalNovaOportunidade({ contato, fechar, aoCriar }: { contato: { id: string; nome: string | null }; fechar: () => void; aoCriar: (op: OportunidadeDTO) => void }) {
  const [titulo, setTitulo] = useState('');
  const [valor, setValor] = useState<number | null>(null);
  const { enviando, erro, enviar, campos } = useEnvio();
  const destino = usePrimeiraEtapa();
  return (
    <Modal titulo="Nova oportunidade" descricao={contato.nome ? `Para ${contato.nome}` : undefined} fechar={fechar}>
      <form noValidate onSubmit={async (e) => {
        e.preventDefault();
        const op = await enviar(() => api.post<OportunidadeDTO>('/api/oportunidades', { contatoId: contato.id, titulo, valorEstimadoCents: valor, etapaId: destino.etapaId }));
        if (op) { aoCriar(op); fechar(); }
      }}>
        <Campo id="no-titulo" rotulo="O que está sendo vendido" erro={campos['titulo']}>
          <input id="no-titulo" className="entrada" value={titulo} onChange={(e) => setTitulo(e.target.value)} autoFocus />
        </Campo>
        <CampoDinheiro id="no-valor" rotulo="Valor estimado" valor={valor} aoMudar={setValor} />
        <CampoFunil id="no-funil" valor={destino.funilId} aoMudar={destino.setFunilId} />
        {erro && !Object.keys(campos).length && <div className="alerta alerta-erro">{erro.message}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn btn-fantasma" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={enviando}>Criar oportunidade</button>
        </div>
      </form>
    </Modal>
  );
}
