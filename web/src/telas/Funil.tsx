import { useState, type DragEvent } from 'react';
import type { KanbanDTO, OportunidadeDTO } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dinheiro, dinheiroCurto, nomeOuTelefone, tempoRelativo } from '../lib/formato.ts';
import { definirParametro, useLocal } from '../lib/navegacao.ts';
import { Avatar, Carregando, Falha, SeloStatus, useAviso, Vazio } from '../componentes/base.tsx';
import { useApoio } from '../componentes/contexto.tsx';
import { GavetaOportunidade } from '../componentes/oportunidade.tsx';
import { ModalEditarFunil, ModalNovoFunil } from '../componentes/funis.tsx';
import { quando } from '../componentes/atividades.tsx';
import { ListaEtiquetas, useEtiquetas } from '../componentes/etiquetas.tsx';

export function Funil() {
  const avisar = useAviso();
  const { versao, sinalizarMudanca, sessao, funis, funil: principal } = useApoio();
  const perm = sessao.permissoes;
  const { busca } = useLocal();
  const aberta = busca.get('op');
  // Funil na tela: o da URL (?f=), se ainda existir; senão, o principal.
  const pedido = busca.get('f');
  const funilId = funis.some((f) => f.id === pedido) ? pedido! : principal.id;
  const etiquetaFiltro = busca.get('etiqueta') ?? '';
  const etiquetas = useEtiquetas();
  const carga = useCarga(
    () => api.get<KanbanDTO>(`/api/kanban?funil=${funilId}${etiquetaFiltro ? `&etiqueta=${etiquetaFiltro}` : ''}`),
    [versao, funilId, etiquetaFiltro], 15000);
  const [criando, setCriando] = useState(false);
  const [editando, setEditando] = useState(false);
  const [arrastando, setArrastando] = useState<string | null>(null);
  const [alvo, setAlvo] = useState<string | null>(null);
  const [movendo, setMovendo] = useState<string | null>(null);

  /** Move de forma otimista; se o servidor recusar, o cartão volta. */
  async function mover(opId: string, etapaId: string) {
    const k = carga.dados;
    if (!k) return;
    const op = k.colunas.flatMap((c) => c.oportunidades).find((o) => o.id === opId);
    if (!op || op.etapaId === etapaId) return;
    const antes = k;
    const etapaNome = k.pipeline.etapas.find((e) => e.id === etapaId)?.nome ?? '';
    carga.definir((atual) => atual && reposicionar(atual, opId, etapaId, etapaNome));
    setMovendo(opId);
    try {
      await api.patch(`/api/oportunidades/${opId}`, { etapaId });
      avisar(`${nomeOuTelefone(op.contatoNome, op.contatoTelefone)} movido para ${etapaNome}`);
      sinalizarMudanca();
    } catch (e) {
      carga.definir(() => antes);
      avisar(e instanceof ErroApi ? `Não foi possível mover: ${e.message}` : 'Não foi possível mover o cartão.', { erro: true });
    } finally {
      setMovendo(null);
    }
  }

  const seletor = (
    <div className="barra-funis">
      <div className="abas-funis" role="tablist" aria-label="Funis">
        {funis.map((f) => (
          <button key={f.id} type="button" role="tab" aria-selected={f.id === funilId}
            onClick={() => definirParametro('f', f.principal ? null : f.id)}>
            {f.nome}{f.principal && <span className="estrela" title="Funil principal: lead novo do WhatsApp entra aqui" aria-label="(principal)"> ★</span>}
          </button>
        ))}
      </div>
      <div className="barra-acoes">
        {etiquetas.length > 0 && (
          <select className="entrada seletor-compacto" aria-label="Filtrar por etiqueta" value={etiquetaFiltro}
            onChange={(e) => definirParametro('etiqueta', e.target.value || null)}>
            <option value="">Todas as etiquetas</option>
            {etiquetas.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
          </select>
        )}
        {perm.gerenciarConfig && (
          <>
            <button type="button" className="btn btn-pequeno" onClick={() => setEditando(true)}>Editar funil</button>
            <button type="button" className="btn btn-pequeno" onClick={() => setCriando(true)}>Novo funil</button>
          </>
        )}
      </div>
      {criando && <ModalNovoFunil fechar={() => setCriando(false)} aoCriar={(f) => definirParametro('f', f.id)} />}
      {editando && <ModalEditarFunil funilId={funilId} fechar={() => setEditando(false)} aoApagar={() => definirParametro('f', null)} />}
    </div>
  );

  if (carga.erro && !carga.dados) return <div className="funil">{seletor}<Falha erro={carga.erro} tentar={() => carga.recarregar()} /></div>;
  // Ao trocar de funil, não mostra as colunas do funil anterior enquanto carrega.
  if (!carga.dados || carga.dados.pipeline.id !== funilId) return <div className="funil">{seletor}<Carregando /></div>;
  const k = carga.dados;

  return (
    <div className="funil">
      {seletor}
      <div className="totais">
        <div className="total">
          <span className="rotulo">Pipeline aberto</span>
          <strong>{dinheiro(k.totais.pipelineAbertoCents)}</strong>
          <small>{k.totais.quantidadeAbertas} oportunidades em aberto · valor estimado</small>
        </div>
        <div className="total">
          <span className="rotulo">Vendas fechadas</span>
          <strong>{dinheiro(k.totais.vendasFechadasCents)}</strong>
          <small>{k.totais.quantidadeGanhas} ganhas · valor fechado</small>
        </div>
        <div className="total">
          <span className="rotulo">Recebido</span>
          <strong>{dinheiro(k.totais.recebidoCents)}</strong>
          <small>Falta receber {dinheiro(Math.max(k.totais.vendasFechadasCents - k.totais.recebidoCents, 0))}</small>
        </div>
      </div>

      {k.totais.quantidadeAbertas === 0 && (
        <Vazio titulo="O funil está vazio" texto="Crie um lead ou simule uma mensagem recebida: a oportunidade aparece na primeira etapa." />
      )}

      <div className="colunas">
        {k.colunas.map((col) => (
          <section key={col.etapa.id} aria-label={col.etapa.nome}
            className={`coluna${alvo === col.etapa.id ? ' alvo' : ''}`}
            style={{ ['--cor-etapa' as string]: col.etapa.cor }}
            onDragOver={(e: DragEvent) => { if (arrastando) { e.preventDefault(); setAlvo(col.etapa.id); } }}
            onDragLeave={(e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setAlvo(null); }}
            onDrop={(e: DragEvent) => {
              e.preventDefault();
              const id = e.dataTransfer.getData('text/plain');
              setAlvo(null);
              setArrastando(null);
              if (id) void mover(id, col.etapa.id);
            }}>
            <div className="coluna-topo">
              <h2>{col.etapa.nome}<span className="qtd num">{col.quantidade}</span></h2>
              <div className="soma">{dinheiroCurto(col.somaEstimadaCents)}</div>
            </div>
            <div className="cartoes">
              {col.oportunidades.length === 0 && <div className="coluna-vazia">Arraste um cartão para cá</div>}
              {col.oportunidades.map((op) => {
                const podeMover = perm.editarTodasOportunidades || op.responsavelId === sessao.usuario.id;
                return (
                  <Cartao key={op.id} op={op} movendo={movendo === op.id} arrastando={arrastando === op.id}
                    podeMover={podeMover}
                    aoIniciar={() => setArrastando(op.id)} aoTerminar={() => { setArrastando(null); setAlvo(null); }}
                    abrir={() => definirParametro('op', op.id)} />
                );
              })}
            </div>
          </section>
        ))}
      </div>

      {aberta && (
        <GavetaOportunidade id={aberta} fechar={() => definirParametro('op', null)}
          aoMudar={() => void carga.recarregar({ silencioso: true })} />
      )}
    </div>
  );
}

function Cartao({ op, movendo, arrastando, podeMover, aoIniciar, aoTerminar, abrir }: {
  op: OportunidadeDTO; movendo: boolean; arrastando: boolean; podeMover: boolean; aoIniciar: () => void; aoTerminar: () => void; abrir: () => void;
}) {
  return (
    // div com role=button, não <button>: o Firefox não arrasta elementos <button>.
    <div
      role="button"
      tabIndex={0}
      className={`cartao${movendo ? ' movendo' : ''}${arrastando ? ' arrastando' : ''}`}
      draggable={podeMover}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrir(); } }}
      onDragStart={(e) => { if (!podeMover) return; e.dataTransfer.setData('text/plain', op.id); e.dataTransfer.effectAllowed = 'move'; aoIniciar(); }}
      onDragEnd={aoTerminar}
      onClick={abrir}
      aria-label={`${nomeOuTelefone(op.contatoNome, op.contatoTelefone)}, ${op.titulo}. Abrir detalhes`}
      data-oportunidade={op.id}
    >
      <span className="selos-cartao">
        <SeloStatus status={op.statusComercial} />
        {op.statusComercial === 'em_aberto' && (
          op.atividadeAtrasada ? <span className="selo selo-perdido" title="Tem atividade atrasada">Atrasada</span>
            : op.proximaAtividadeEm ? <span className="selo selo-agenda" title="Próxima ação">{quando(op.proximaAtividadeEm)}</span>
              : <span className="selo selo-aguardando" title="Nenhuma atividade agendada">Sem próxima ação</span>
        )}
      </span>
      <span className="nome">{nomeOuTelefone(op.contatoNome, op.contatoTelefone)}</span>
      <span className="titulo">{op.titulo}</span>
      <ListaEtiquetas lista={op.contatoEtiquetas} max={3} />
      <span className="base">
        <span className="valor">{op.valorEstimadoCents != null ? dinheiro(op.valorEstimadoCents) : 'Sem valor'}</span>
        <span>{tempoRelativo(op.ultimaInteracaoEm)}</span>
      </span>
      <span className="base">
        <span className="resp"><Avatar nome={op.responsavelNome} /><span>{op.responsavelNome ?? 'Sem responsável'}</span></span>
      </span>
    </div>
  );
}

function reposicionar(k: KanbanDTO, opId: string, etapaId: string, etapaNome: string): KanbanDTO {
  const op = k.colunas.flatMap((c) => c.oportunidades).find((o) => o.id === opId);
  if (!op) return k;
  const movida = { ...op, etapaId, etapaNome, ultimaInteracaoEm: op.ultimaInteracaoEm };
  return {
    ...k,
    colunas: k.colunas.map((c) => {
      let ops = c.oportunidades.filter((o) => o.id !== opId);
      if (c.etapa.id === etapaId) ops = [movida, ...ops];
      return { ...c, oportunidades: ops, quantidade: ops.length, somaEstimadaCents: ops.reduce((s, o) => s + (o.valorEstimadoCents ?? 0), 0) };
    }),
  };
}
