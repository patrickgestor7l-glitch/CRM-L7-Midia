import { useEffect, useState } from 'react';
import type { OportunidadeDetalheDTO, OportunidadeDTO } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dataHora, dinheiro, hojeISO, nomeOuTelefone, telefone } from '../lib/formato.ts';
import { navegar } from '../lib/navegacao.ts';
import { Campo, CampoDinheiro, Carregando, EstadoSalvar, Falha, Gaveta, SeloStatus, useAviso } from './base.tsx';
import { useApoio } from './contexto.tsx';

type Patch = Partial<{
  titulo: string; etapaId: string; responsavelId: string | null; statusComercial: 'em_aberto' | 'ganho' | 'perdido';
  motivoPerdaId: string | null; valorEstimadoCents: number | null; valorPropostaCents: number | null;
  valorFechadoCents: number | null; valorRecebidoCents: number | null; dataPrevistaFechamento: string | null; dataVenda: string | null;
}>;

/** Salva um patch e devolve a oportunidade atualizada; erros viram aviso. */
export function useSalvarOportunidade(aoSalvar: (op: OportunidadeDetalheDTO) => void) {
  const avisar = useAviso();
  const { sinalizarMudanca } = useApoio();
  const [estado, setEstado] = useState<'ocioso' | 'salvando' | 'salvo' | 'erro'>('ocioso');
  async function salvar(id: string, patch: Patch): Promise<boolean> {
    setEstado('salvando');
    try {
      const op = await api.patch<OportunidadeDetalheDTO>(`/api/oportunidades/${id}`, patch);
      aoSalvar(op);
      setEstado('salvo');
      sinalizarMudanca();
      return true;
    } catch (e) {
      setEstado('erro');
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível salvar.', { erro: true });
      return false;
    }
  }
  return { salvar, estado };
}

export function TrilhoEtapas({ etapaId }: { etapaId: string }) {
  const { funis } = useApoio();
  const funil = funis.find((f) => f.etapas.some((e) => e.id === etapaId));
  if (!funil) return null;
  const indice = funil.etapas.findIndex((e) => e.id === etapaId);
  return (
    <div className="trilho-etapas" aria-label={`${funil.nome}: etapa ${indice + 1} de ${funil.etapas.length}`}>
      {funil.etapas.map((e, i) => <span key={e.id} className={i <= indice ? 'feita' : undefined} title={e.nome} />)}
    </div>
  );
}

/** Opções de etapa; com mais de um funil, agrupadas por funil (escolher etapa de outro funil muda o lead de funil). */
export function OpcoesEtapas() {
  const { funis } = useApoio();
  if (funis.length === 1) return <>{funis[0]!.etapas.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}</>;
  return (
    <>
      {funis.map((f) => (
        <optgroup key={f.id} label={f.nome}>
          {f.etapas.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
        </optgroup>
      ))}
    </>
  );
}

export function SeletorEtapa({ id, valor, nomeAtual, aoMudar, desabilitado }: {
  id: string; valor: string; nomeAtual?: string; aoMudar: (v: string) => void; desabilitado?: boolean;
}) {
  const { funis } = useApoio();
  // Oportunidade fechada numa etapa que foi apagada: mostra o nome antigo, sem deixar escolher de novo.
  const existe = funis.some((f) => f.etapas.some((e) => e.id === valor));
  return (
    <select id={id} className="entrada" value={valor} disabled={desabilitado} onChange={(e) => aoMudar(e.target.value)}>
      {!existe && <option value={valor} disabled>{nomeAtual ?? 'Etapa apagada'} (apagada)</option>}
      <OpcoesEtapas />
    </select>
  );
}

export function SeletorResponsavel({ id, valor, aoMudar }: { id: string; valor: string | null; aoMudar: (v: string | null) => void }) {
  const { usuarios } = useApoio();
  return (
    <select id={id} className="entrada" value={valor ?? ''} onChange={(e) => aoMudar(e.target.value || null)}>
      <option value="">Sem responsável</option>
      {usuarios.map((u) => <option key={u.id} value={u.id}>{u.nome}</option>)}
    </select>
  );
}

/**
 * Ganho e perda exigem dados (RN-CAMPO-02): valor fechado + data para ganho,
 * motivo para perda. O banco tem as mesmas regras; aqui elas só ficam visíveis
 * antes do clique.
 */
export function Resultado({ op, salvar }: { op: OportunidadeDTO; salvar: (p: Patch) => Promise<boolean> }) {
  const { funil } = useApoio();
  const [modo, setModo] = useState<'nada' | 'ganho' | 'perda'>('nada');
  const [fechado, setFechado] = useState<number | null>(op.valorFechadoCents ?? op.valorPropostaCents ?? op.valorEstimadoCents);
  const [recebido, setRecebido] = useState<number | null>(op.valorRecebidoCents);
  const [dataVenda, setDataVenda] = useState(op.dataVenda ?? hojeISO());
  const [motivo, setMotivo] = useState(funil.motivosPerda[0]?.id ?? '');
  const [erro, setErro] = useState<string>();
  useEffect(() => setModo('nada'), [op.id, op.statusComercial]);

  if (op.statusComercial === 'ganho') {
    return (
      <div className="secao">
        <div className="secao-titulo"><h3>Venda</h3><SeloStatus status="ganho" /></div>
        <div className="grade-2">
          <div><span className="rotulo">Valor fechado</span><div className="valor-grande num">{dinheiro(op.valorFechadoCents)}</div></div>
          <div><span className="rotulo">Falta receber</span><div className="valor-grande num">{dinheiro(op.saldoEmAbertoCents)}</div></div>
        </div>
        <CampoDinheiro id={`rec-${op.id}`} rotulo="Valor recebido" valor={op.valorRecebidoCents}
          aoSair={(v) => v !== op.valorRecebidoCents && void salvar({ valorRecebidoCents: v })}
          dica={op.dataVenda ? `Venda em ${op.dataVenda.split('-').reverse().join('/')}` : undefined} />
        <div className="linha-acoes"><button className="btn btn-pequeno" onClick={() => salvar({ statusComercial: 'em_aberto' })}>Reabrir oportunidade</button></div>
      </div>
    );
  }
  if (op.statusComercial === 'perdido') {
    return (
      <div className="secao">
        <div className="secao-titulo"><h3>Resultado</h3><SeloStatus status="perdido" /></div>
        <div><span className="rotulo">Motivo</span><div>{op.motivoPerdaNome ?? '—'}</div></div>
        <div className="linha-acoes"><button className="btn btn-pequeno" onClick={() => salvar({ statusComercial: 'em_aberto' })}>Reabrir oportunidade</button></div>
      </div>
    );
  }
  return (
    <div className="secao">
      <div className="secao-titulo"><h3>Resultado</h3><SeloStatus status="em_aberto" /></div>
      {modo === 'nada' && (
        <div className="linha-acoes">
          <button className="btn btn-sucesso btn-pequeno" onClick={() => setModo('ganho')}>Marcar como ganho</button>
          <button className="btn btn-perigo btn-pequeno" onClick={() => setModo('perda')}>Marcar como perdido</button>
        </div>
      )}
      {modo === 'ganho' && (
        <form className="campo" style={{ gap: 12 }} onSubmit={async (e) => {
          e.preventDefault();
          if (fechado == null) return setErro('Informe o valor fechado.');
          setErro(undefined);
          await salvar({ statusComercial: 'ganho', valorFechadoCents: fechado, valorRecebidoCents: recebido, dataVenda });
        }}>
          <CampoDinheiro id={`fech-${op.id}`} rotulo="Valor fechado" valor={fechado} aoMudar={setFechado} />
          <div className="grade-2">
            <CampoDinheiro id={`rec0-${op.id}`} rotulo="Já recebido" valor={recebido} aoMudar={setRecebido} />
            <Campo id={`dv-${op.id}`} rotulo="Data da venda">
              <input id={`dv-${op.id}`} type="date" className="entrada" value={dataVenda} required onChange={(e) => setDataVenda(e.target.value)} />
            </Campo>
          </div>
          {erro && <div className="alerta alerta-erro">{erro}</div>}
          <div className="linha-acoes">
            <button className="btn btn-primario btn-pequeno" type="submit">Confirmar venda</button>
            <button className="btn btn-fantasma btn-pequeno" type="button" onClick={() => setModo('nada')}>Cancelar</button>
          </div>
        </form>
      )}
      {modo === 'perda' && (
        <form className="campo" style={{ gap: 12 }} onSubmit={async (e) => {
          e.preventDefault();
          await salvar({ statusComercial: 'perdido', motivoPerdaId: motivo });
        }}>
          <Campo id={`mot-${op.id}`} rotulo="Motivo da perda">
            <select id={`mot-${op.id}`} className="entrada" value={motivo} onChange={(e) => setMotivo(e.target.value)}>
              {funil.motivosPerda.map((m) => <option key={m.id} value={m.id}>{m.nome}</option>)}
            </select>
          </Campo>
          <div className="linha-acoes">
            <button className="btn btn-perigo btn-pequeno" type="submit">Confirmar perda</button>
            <button className="btn btn-fantasma btn-pequeno" type="button" onClick={() => setModo('nada')}>Cancelar</button>
          </div>
        </form>
      )}
    </div>
  );
}

export function Historico({ eventos }: { eventos: OportunidadeDetalheDTO['historico'] }) {
  if (eventos.length === 0) return <p className="mudo" style={{ margin: 0 }}>Nenhuma alteração registrada.</p>;
  return (
    <ul className="historico">
      {eventos.map((ev) => (
        <li key={ev.id}>
          <div className="quando">{dataHora(ev.ocorridoEm)} · {ev.usuarioNome ?? 'Sistema'}</div>
          {ev.linhas.map((l, i) => <div className="texto" key={i}>{l}</div>)}
        </li>
      ))}
    </ul>
  );
}

/** Detalhe completo da oportunidade, aberto por cima de qualquer tela. */
export function GavetaOportunidade({ id, fechar, aoMudar }: { id: string; fechar: () => void; aoMudar?: (op: OportunidadeDTO) => void }) {
  const { sessao } = useApoio();
  const perm = sessao.permissoes;
  const carga = useCarga(() => api.get<OportunidadeDetalheDTO>(`/api/oportunidades/${id}`), [id]);
  const { salvar, estado } = useSalvarOportunidade((op) => {
    carga.definir(() => op);
    aoMudar?.(op);
  });
  const op = carga.dados;
  const [titulo, setTitulo] = useState('');
  useEffect(() => { if (op) setTitulo(op.titulo); }, [op?.id, op?.titulo]);

  // Atendente só edita oportunidades atribuídas a ele
  const ehDono = op?.responsavelId === sessao.usuario.id;
  const podeEditar = perm.editarTodasOportunidades || ehDono;

  return (
    <Gaveta
      fechar={fechar}
      titulo={op ? op.titulo : 'Oportunidade'}
      subtitulo={op ? `${nomeOuTelefone(op.contatoNome, op.contatoTelefone)} · ${telefone(op.contatoTelefone)}` : undefined}
    >
      {carga.carregando && !op && <Carregando />}
      {carga.erro && <Falha erro={carga.erro} tentar={() => carga.recarregar()} />}
      {op && (
        <>
          <div className="secao">
            <div className="secao-titulo"><h3>Oportunidade</h3><EstadoSalvar estado={estado} /></div>
            <TrilhoEtapas etapaId={op.etapaId} />
            <Campo id="op-titulo" rotulo="Título">
              <input id="op-titulo" className="entrada" value={titulo} disabled={!podeEditar}
                onChange={(e) => setTitulo(e.target.value)}
                onBlur={() => titulo.trim() && titulo !== op.titulo && void salvar(op.id, { titulo })} />
            </Campo>
            <div className="grade-2">
              <Campo id="op-etapa" rotulo="Etapa do funil">
                <SeletorEtapa id="op-etapa" valor={op.etapaId} nomeAtual={op.etapaNome} desabilitado={!podeEditar}
                  aoMudar={(v) => void salvar(op.id, { etapaId: v })} />
              </Campo>
              <Campo id="op-resp" rotulo="Responsável">
                <SeletorResponsavel id="op-resp" valor={op.responsavelId} aoMudar={(v) => void salvar(op.id, { responsavelId: v })} />
              </Campo>
            </div>
            {perm.editarFinanceiro && (
              <>
                <div className="grade-2">
                  <CampoDinheiro id="op-est" rotulo="Valor estimado" valor={op.valorEstimadoCents}
                    aoSair={(v) => v !== op.valorEstimadoCents && void salvar(op.id, { valorEstimadoCents: v })} />
                  <CampoDinheiro id="op-prop" rotulo="Valor da proposta" valor={op.valorPropostaCents}
                    aoSair={(v) => v !== op.valorPropostaCents && void salvar(op.id, { valorPropostaCents: v })} />
                </div>
                <Campo id="op-prev" rotulo="Previsão de fechamento">
                  <input id="op-prev" type="date" className="entrada" value={op.dataPrevistaFechamento ?? ''}
                    onChange={(e) => void salvar(op.id, { dataPrevistaFechamento: e.target.value || null })} />
                </Campo>
              </>
            )}
          </div>
          {perm.editarFinanceiro && <Resultado op={op} salvar={(p) => salvar(op.id, p)} />}
          {!perm.editarFinanceiro && op.statusComercial !== 'em_aberto' && (
            <div className="secao">
              <div className="secao-titulo"><h3>Resultado</h3><SeloStatus status={op.statusComercial} /></div>
            </div>
          )}
          <div className="secao">
            <div className="linha-acoes">
              {op.conversaId && <button className="btn btn-pequeno" onClick={() => navegar(`/caixa?c=${op.conversaId}`)}>Abrir conversa</button>}
              <button className="btn btn-pequeno" onClick={() => navegar(`/contatos/${op.contatoId}`)}>Ver contato</button>
            </div>
          </div>
          <div className="secao">
            <div className="secao-titulo"><h3>Histórico</h3></div>
            <Historico eventos={op.historico} />
          </div>
        </>
      )}
    </Gaveta>
  );
}
