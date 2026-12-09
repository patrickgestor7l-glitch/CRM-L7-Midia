import { useEffect, useState, type FormEvent } from 'react';
import type { EtapaDTO, PipelineDTO } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { Campo, Modal, useAviso } from './base.tsx';
import { useApoio } from './contexto.tsx';

const ETAPAS_SUGERIDAS = 'Novo lead\nEm atendimento\nProposta\nFechamento';

function mensagem(err: unknown, padrao: string): string {
  return err instanceof ErroApi ? err.message : padrao;
}

export function ModalNovoFunil({ fechar, aoCriar }: { fechar: () => void; aoCriar: (f: PipelineDTO) => void }) {
  const { recarregarFunis } = useApoio();
  const avisar = useAviso();
  const [nome, setNome] = useState('');
  const [etapas, setEtapas] = useState(ETAPAS_SUGERIDAS);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function submeter(e: FormEvent) {
    e.preventDefault();
    const lista = etapas.split('\n').map((x) => x.trim()).filter(Boolean);
    if (!nome.trim()) { setErro('Dê um nome ao funil.'); return; }
    if (lista.length === 0) { setErro('Escreva pelo menos uma etapa.'); return; }
    setEnviando(true);
    setErro(null);
    try {
      const f = await api.post<PipelineDTO>('/api/funis', { nome, etapas: lista });
      await recarregarFunis();
      avisar(`Funil “${f.nome}” criado`);
      aoCriar(f);
      fechar();
    } catch (err) {
      setErro(mensagem(err, 'Não foi possível criar o funil.'));
      setEnviando(false);
    }
  }

  return (
    <Modal titulo="Novo funil" descricao="Cada funil tem as próprias etapas. Dá para mudar tudo depois." fechar={fechar}>
      <form onSubmit={submeter} noValidate>
        <Campo id="nf-nome" rotulo="Nome do funil">
          <input id="nf-nome" className="entrada" value={nome} maxLength={80} placeholder="Ex.: Harmonização facial"
            onChange={(e) => setNome(e.target.value)} autoFocus />
        </Campo>
        <Campo id="nf-etapas" rotulo="Etapas" dica="Uma por linha, na ordem do funil.">
          <textarea id="nf-etapas" className="entrada" rows={6} value={etapas} onChange={(e) => setEtapas(e.target.value)} />
        </Campo>
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn btn-fantasma" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={enviando}>{enviando ? 'Criando…' : 'Criar funil'}</button>
        </div>
      </form>
    </Modal>
  );
}

type Exclusao = { tipo: 'etapa'; etapa: EtapaDTO } | { tipo: 'funil' };

/** Editar um funil: nome, principal, etapas (criar, renomear, reordenar, apagar) e apagar o funil. */
export function ModalEditarFunil({ funilId, fechar, aoApagar }: { funilId: string; fechar: () => void; aoApagar: () => void }) {
  const { funis, recarregarFunis } = useApoio();
  const avisar = useAviso();
  const f = funis.find((x) => x.id === funilId);
  const [nome, setNome] = useState(f?.nome ?? '');
  const [nomes, setNomes] = useState<Record<string, string>>({});
  const [nova, setNova] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [excluindo, setExcluindo] = useState<Exclusao | null>(null);
  // As contagens de leads por etapa mudam o tempo todo (cartões movidos, leads novos): atualiza ao abrir.
  useEffect(() => { void recarregarFunis().catch(() => undefined); }, []);

  if (!f) return null;
  const funil = f;

  async function acao(fn: () => Promise<unknown>, ok?: string): Promise<boolean> {
    setOcupado(true);
    setErro(null);
    try {
      await fn();
      await recarregarFunis();
      if (ok) avisar(ok);
      return true;
    } catch (err) {
      setErro(mensagem(err, 'Não foi possível salvar.'));
      return false;
    } finally {
      setOcupado(false);
    }
  }

  function salvarNome() {
    const n = nome.trim();
    if (!n || n === funil.nome) { setNome(funil.nome); return; }
    void acao(() => api.patch(`/api/funis/${funil.id}`, { nome: n }), 'Nome do funil salvo');
  }

  function salvarEtapa(e: EtapaDTO) {
    const n = (nomes[e.id] ?? e.nome).trim();
    if (!n || n === e.nome) { setNomes((x) => ({ ...x, [e.id]: e.nome })); return; }
    void acao(() => api.patch(`/api/etapas/${e.id}`, { nome: n }));
  }

  function mover(i: number, d: -1 | 1) {
    const ids = funil.etapas.map((e) => e.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void acao(() => api.post(`/api/funis/${funil.id}/ordem`, { etapaIds: ids }));
  }

  async function adicionar(e: FormEvent) {
    e.preventDefault();
    if (!nova.trim()) return;
    if (await acao(() => api.post(`/api/funis/${funil.id}/etapas`, { nome: nova }))) setNova('');
  }

  if (excluindo) {
    return (
      <ConfirmarExclusao funil={funil} alvo={excluindo} voltar={() => setExcluindo(null)}
        feito={async (msg) => {
          await recarregarFunis();
          avisar(msg);
          if (excluindo.tipo === 'funil') { aoApagar(); fechar(); } else setExcluindo(null);
        }} />
    );
  }

  return (
    <Modal titulo="Editar funil" fechar={fechar}>
      <div className="editar-funil">
        <Campo id="ef-nome" rotulo="Nome do funil">
          <input id="ef-nome" className="entrada" value={nome} maxLength={80} disabled={ocupado}
            onChange={(e) => setNome(e.target.value)} onBlur={salvarNome}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); } }} />
        </Campo>

        {funil.principal
          ? <p className="nota-principal">★ Funil principal: o lead novo que chega pelo WhatsApp entra na primeira etapa dele.</p>
          : (
            <p className="nota-principal">
              Lead novo do WhatsApp entra no funil principal.{' '}
              <button type="button" className="btn btn-pequeno" disabled={ocupado}
                onClick={() => void acao(() => api.patch(`/api/funis/${funil.id}`, { principal: true }), `“${funil.nome}” agora é o funil principal`)}>
                Tornar este o principal
              </button>
            </p>
          )}

        <div>
          <div className="rotulo" style={{ marginBottom: 6 }}>Etapas</div>
          <ol className="lista-etapas">
            {funil.etapas.map((e, i) => (
              <li key={e.id}>
                <span className="cor-etapa" style={{ background: e.cor }} aria-hidden="true" />
                <label className="sr" htmlFor={`ef-etapa-${e.id}`}>Nome da etapa {i + 1}</label>
                <input id={`ef-etapa-${e.id}`} className="entrada" value={nomes[e.id] ?? e.nome} maxLength={60} disabled={ocupado}
                  onChange={(ev) => setNomes((x) => ({ ...x, [e.id]: ev.target.value }))} onBlur={() => salvarEtapa(e)}
                  onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.preventDefault(); (ev.target as HTMLInputElement).blur(); } }} />
                <span className="mudo num qtd-etapa" title="Oportunidades em aberto nesta etapa">{e.abertas ?? 0}</span>
                <button type="button" className="btn btn-pequeno btn-fantasma" disabled={ocupado || i === 0}
                  onClick={() => mover(i, -1)} aria-label={`Subir ${e.nome}`} title="Subir">↑</button>
                <button type="button" className="btn btn-pequeno btn-fantasma" disabled={ocupado || i === funil.etapas.length - 1}
                  onClick={() => mover(i, 1)} aria-label={`Descer ${e.nome}`} title="Descer">↓</button>
                <button type="button" className="btn btn-pequeno btn-fantasma texto-perigo" disabled={ocupado || funil.etapas.length === 1}
                  onClick={() => setExcluindo({ tipo: 'etapa', etapa: e })} aria-label={`Apagar ${e.nome}`}
                  title={funil.etapas.length === 1 ? 'O funil precisa de pelo menos uma etapa' : 'Apagar etapa'}>✕</button>
              </li>
            ))}
          </ol>
          <form className="nova-etapa" onSubmit={adicionar}>
            <label className="sr" htmlFor="ef-nova">Nova etapa</label>
            <input id="ef-nova" className="entrada" placeholder="Nova etapa" value={nova} maxLength={60} disabled={ocupado}
              onChange={(e) => setNova(e.target.value)} />
            <button type="submit" className="btn" disabled={ocupado || !nova.trim()}>Adicionar etapa</button>
          </form>
        </div>

        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}

        <div className="rodape-modal rodape-separado">
          <button type="button" className="btn btn-perigo" disabled={ocupado || funil.principal}
            title={funil.principal ? 'Marque outro funil como principal antes de apagar este' : undefined}
            onClick={() => setExcluindo({ tipo: 'funil' })}>
            Apagar funil
          </button>
          <button type="button" className="btn btn-primario" onClick={fechar}>Pronto</button>
        </div>
      </div>
    </Modal>
  );
}

/** Confirma a exclusão; se houver leads, pede para onde vão. */
function ConfirmarExclusao({ funil, alvo, voltar, feito }: {
  funil: PipelineDTO; alvo: Exclusao; voltar: () => void; feito: (msg: string) => Promise<void>;
}) {
  const { funis } = useApoio();
  const ehFunil = alvo.tipo === 'funil';
  const etapaAtual = alvo.tipo === 'etapa' ? funil.etapas.find((e) => e.id === alvo.etapa.id) ?? alvo.etapa : null;
  const contagem = ehFunil ? (funil.totalOportunidades ?? 0) : (etapaAtual?.abertas ?? 0);
  // Se a contagem na tela estiver desatualizada, o servidor avisa e a escolha de destino aparece.
  const [contagemServidor, setContagemServidor] = useState<number | null>(null);
  const leads = contagemServidor ?? contagem;
  // Destinos: para etapa, qualquer outra etapa; para funil, só etapas de outros funis.
  const opcoes = funis
    .filter((f) => !ehFunil || f.id !== funil.id)
    .map((f) => ({ ...f, etapas: f.etapas.filter((e) => ehFunil || e.id !== (alvo as { etapa: EtapaDTO }).etapa.id) }))
    .filter((f) => f.etapas.length > 0);
  const [destino, setDestino] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const nome = ehFunil ? funil.nome : alvo.etapa.nome;

  async function submeter(e: FormEvent) {
    e.preventDefault();
    if (leads > 0 && !destino) { setErro('Escolha para onde os leads vão.'); return; }
    setEnviando(true);
    setErro(null);
    try {
      const url = ehFunil ? `/api/funis/${funil.id}/excluir` : `/api/etapas/${alvo.etapa.id}/excluir`;
      const r = await api.post<{ movidas: number }>(url, { destinoEtapaId: destino || null });
      await feito(`${ehFunil ? 'Funil' : 'Etapa'} “${nome}” apagad${ehFunil ? 'o' : 'a'}${r.movidas ? ` · ${r.movidas} lead${r.movidas === 1 ? '' : 's'} movido${r.movidas === 1 ? '' : 's'}` : ''}`);
    } catch (err) {
      if (err instanceof ErroApi && err.codigo === 'destino_obrigatorio') {
        const q = (err.detalhes as { quantidade?: number } | undefined)?.quantidade;
        setContagemServidor(q && q > 0 ? q : 1);
      }
      setErro(mensagem(err, 'Não foi possível apagar.'));
      setEnviando(false);
    }
  }

  return (
    <Modal titulo={ehFunil ? `Apagar o funil “${nome}”?` : `Apagar a etapa “${nome}”?`} fechar={voltar}>
      <form onSubmit={submeter} noValidate>
        {leads > 0 ? (
          <>
            <p style={{ margin: 0 }}>
              {ehFunil
                ? <>Este funil tem <strong>{leads} oportunidade{leads === 1 ? '' : 's'}</strong> (em aberto e já fechadas). Todas vão para a etapa que você escolher:</>
                : <>Esta etapa tem <strong>{leads} lead{leads === 1 ? '' : 's'} em aberto</strong>. Eles vão para a etapa que você escolher:</>}
            </p>
            <Campo id="ex-destino" rotulo="Mover para">
              <select id="ex-destino" className="entrada" value={destino} onChange={(e) => setDestino(e.target.value)} autoFocus>
                <option value="">Escolha a etapa…</option>
                {opcoes.map((f) => (
                  <optgroup key={f.id} label={f.nome}>
                    {f.etapas.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
                  </optgroup>
                ))}
              </select>
            </Campo>
          </>
        ) : (
          <p style={{ margin: 0 }}>{ehFunil ? 'O funil está vazio.' : 'Não há leads em aberto nesta etapa.'}</p>
        )}
        <p className="mudo" style={{ margin: 0 }}>
          Nenhum lead é apagado, e o histórico de cada um continua mostrando por onde ele passou.
        </p>
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn btn-fantasma" onClick={voltar}>Voltar</button>
          <button type="submit" className="btn btn-perigo" disabled={enviando}>
            {enviando ? 'Apagando…' : ehFunil ? 'Apagar funil' : 'Apagar etapa'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
