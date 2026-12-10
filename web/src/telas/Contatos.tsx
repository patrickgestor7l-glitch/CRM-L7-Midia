import { useEffect, useState, type FormEvent } from 'react';
import type { ContatoDetalheDTO, ContatoDTO, ContatoResumoDTO } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dinheiro, telefone, tempoRelativo } from '../lib/formato.ts';
import { definirParametro, navegar, useLocal } from '../lib/navegacao.ts';
import { Campo, Carregando, Falha, Modal, SeloStatus, useAviso, Vazio } from '../componentes/base.tsx';
import { useApoio } from '../componentes/contexto.tsx';
import { ModalNovaOportunidade, ModalNovoContato } from '../componentes/modais.tsx';
import { ProximaAcao } from '../componentes/atividades.tsx';
import { CamposContato, EditorEtiquetas, ListaEtiquetas, recarregarEtiquetas, useEtiquetas } from '../componentes/etiquetas.tsx';
import { OrigemContato } from '../componentes/origem.tsx';
import { ModalCampanha } from '../componentes/programados.tsx';
import { GavetaOportunidade, Historico, OpcoesEtapas } from '../componentes/oportunidade.tsx';

export function Contatos() {
  const { busca } = useLocal();
  const { versao, sessao, funis, sinalizarMudanca } = useApoio();
  const podeGerenciar = sessao.permissoes.editarContatos;
  const avisar = useAviso();
  const [termo, setTermo] = useState(busca.get('busca') ?? '');
  const [ativo, setAtivo] = useState(termo);
  const [novo, setNovo] = useState(false);
  const [importar, setImportar] = useState(false);
  const [confirmarExclusao, setConfirmarExclusao] = useState(false);
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const [ocupado, setOcupado] = useState(false);
  const [enviarMassa, setEnviarMassa] = useState(false);
  useEffect(() => setTermo(busca.get('busca') ?? ''), [busca.get('busca')]);
  useEffect(() => {
    const t = setTimeout(() => {
      setAtivo(termo);
      if ((busca.get('busca') ?? '') !== termo) definirParametro('busca', termo || null, { substituir: true });
    }, 250);
    return () => clearTimeout(t);
  }, [termo]);
  const etiquetaFiltro = busca.get('etiqueta') ?? '';
  const etiquetas = useEtiquetas();
  const carga = useCarga(
    () => api.get<ContatoResumoDTO[]>(`/api/contatos?busca=${encodeURIComponent(ativo)}${etiquetaFiltro ? `&etiqueta=${etiquetaFiltro}` : ''}`),
    [ativo, versao, etiquetaFiltro]);
  // A seleção vale só para o que está na tela: some quem saiu da lista (busca, exclusão).
  useEffect(() => {
    const visiveis = new Set((carga.dados ?? []).map((c) => c.id));
    setSelecionados((s) => new Set([...s].filter((id) => visiveis.has(id))));
  }, [carga.dados]);

  const lista = carga.dados ?? [];
  const todos = lista.length > 0 && lista.every((c) => selecionados.has(c.id));
  const qtd = selecionados.size;
  const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

  function alternar(id: string) {
    setSelecionados((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  }

  async function exportar(soSelecionados: boolean) {
    setOcupado(true);
    try {
      await api.baixar('/api/contatos/exportar', soSelecionados ? { ids: [...selecionados] }
        : { ...(ativo ? { busca: ativo } : {}), ...(etiquetaFiltro ? { etiquetaId: etiquetaFiltro } : {}) }, 'contatos.csv');
    } catch (err) {
      avisar(err instanceof ErroApi ? err.message : 'Não foi possível exportar.', { erro: true });
    } finally {
      setOcupado(false);
    }
  }

  async function moverPara(etapaId: string) {
    if (!etapaId) return;
    const f = funis.find((x) => x.etapas.some((e) => e.id === etapaId));
    const nomeEtapa = f?.etapas.find((e) => e.id === etapaId)?.nome ?? 'a etapa';
    const etapa = f && funis.length > 1 ? `${f.nome} › ${nomeEtapa}` : nomeEtapa;
    setOcupado(true);
    try {
      const r = await api.post<{ movidas: number; criadas: number }>('/api/contatos/mover-etapa', { ids: [...selecionados], etapaId });
      const partes = [r.movidas && `${plural(r.movidas, 'oportunidade movida', 'oportunidades movidas')}`,
        r.criadas && `${plural(r.criadas, 'nova oportunidade criada', 'novas oportunidades criadas')}`].filter(Boolean);
      avisar(partes.length ? `${etapa}: ${partes.join(' e ')}` : `Todos já estavam em ${etapa}`);
      setSelecionados(new Set());
      sinalizarMudanca();
      await carga.recarregar({ silencioso: true });
    } catch (err) {
      avisar(err instanceof ErroApi ? err.message : 'Não foi possível mover.', { erro: true });
    } finally {
      setOcupado(false);
    }
  }

  async function etiquetar(valor: string) {
    if (!valor) return;
    const remover = valor.startsWith('-');
    const etiquetaId = valor.replace(/^[-+]/, '');
    const nome = etiquetas.find((e) => e.id === etiquetaId)?.nome ?? 'etiqueta';
    setOcupado(true);
    try {
      const r = await api.post<{ alterados: number }>('/api/contatos/etiquetar', { ids: [...selecionados], etiquetaId, remover });
      avisar(remover ? `“${nome}” tirada de ${plural(r.alterados, 'contato', 'contatos')}` : `“${nome}” posta em ${plural(r.alterados, 'contato', 'contatos')}`);
      void recarregarEtiquetas();
      await carga.recarregar({ silencioso: true });
    } catch (err) {
      avisar(err instanceof ErroApi ? err.message : 'Não foi possível etiquetar.', { erro: true });
    } finally {
      setOcupado(false);
    }
  }

  async function excluir() {
    const r = await api.post<{ excluidos: number }>('/api/contatos/excluir', { ids: [...selecionados] });
    avisar(`${plural(r.excluidos, 'contato apagado', 'contatos apagados')}`);
    setConfirmarExclusao(false);
    setSelecionados(new Set());
    sinalizarMudanca();
    await carga.recarregar({ silencioso: true });
  }

  return (
    <div className="pagina">
      <div className="barra">
        <input className="entrada" type="search" placeholder="Buscar por nome, telefone ou e-mail" aria-label="Buscar contatos"
          value={termo} onChange={(e) => setTermo(e.target.value)} />
        {etiquetas.length > 0 && (
          <select className="entrada seletor-compacto" aria-label="Filtrar por etiqueta" value={etiquetaFiltro}
            onChange={(e) => definirParametro('etiqueta', e.target.value || null)}>
            <option value="">Todas as etiquetas</option>
            {etiquetas.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
          </select>
        )}
        <span className="mudo">{carga.dados ? plural(carga.dados.length, 'contato', 'contatos') : ''}</span>
        <div className="barra-acoes">
          {podeGerenciar && <button className="btn" onClick={() => setImportar(true)}>Importar</button>}
          {podeGerenciar && (
            <button className="btn" disabled={ocupado || !lista.length} onClick={() => void exportar(false)}
              title={ativo ? 'Exporta os contatos desta busca' : 'Exporta todos os contatos'}>
              Exportar
            </button>
          )}
          <button className="btn btn-primario" onClick={() => setNovo(true)}>Novo contato</button>
        </div>
      </div>
      {podeGerenciar && qtd > 0 && (
        <div className="barra-massa" role="region" aria-label="Ações com os contatos selecionados">
          <strong>{plural(qtd, 'selecionado', 'selecionados')}</strong>
          <label className="sr" htmlFor="massa-etapa">Mover para a etapa</label>
          <select id="massa-etapa" className="entrada seletor-compacto" value="" disabled={ocupado}
            onChange={(e) => void moverPara(e.target.value)}>
            <option value="">Mover para etapa…</option>
            <OpcoesEtapas />
          </select>
          {etiquetas.length > 0 && (
            <select className="entrada seletor-compacto" aria-label="Etiquetar selecionados" value="" disabled={ocupado}
              onChange={(e) => void etiquetar(e.target.value)}>
              <option value="">Etiqueta…</option>
              <optgroup label="Pôr etiqueta">{etiquetas.map((e) => <option key={e.id} value={`+${e.id}`}>{e.nome}</option>)}</optgroup>
              <optgroup label="Tirar etiqueta">{etiquetas.map((e) => <option key={e.id} value={`-${e.id}`}>{e.nome}</option>)}</optgroup>
            </select>
          )}
          <button className="btn btn-pequeno" disabled={ocupado} onClick={() => setEnviarMassa(true)}>Enviar mensagem</button>
          <button className="btn btn-pequeno" disabled={ocupado} onClick={() => void exportar(true)}>Exportar selecionados</button>
          <button className="btn btn-pequeno btn-perigo" disabled={ocupado} onClick={() => setConfirmarExclusao(true)}>Apagar</button>
          <button className="btn btn-pequeno btn-fantasma" onClick={() => setSelecionados(new Set())}>Limpar seleção</button>
        </div>
      )}
      {carga.carregando && !carga.dados && <Carregando />}
      {carga.erro && !carga.dados && <Falha erro={carga.erro} tentar={() => carga.recarregar()} />}
      {carga.dados?.length === 0 && (
        <Vazio titulo={ativo ? `Nenhum contato para “${ativo}”` : 'Nenhum contato ainda'}
          texto={ativo ? 'Confira a grafia ou busque pelos últimos dígitos do telefone.' : 'Cadastre um contato, importe uma planilha ou crie um lead.'}
          acao={<button className="btn" onClick={() => setNovo(true)}>Novo contato</button>} />
      )}
      {!!carga.dados?.length && (
        <table className="tabela">
          <thead>
            <tr>
              {podeGerenciar && (
                <th className="col-marcar">
                  <input type="checkbox" aria-label="Selecionar todos" checked={todos}
                    ref={(el) => { if (el) el.indeterminate = qtd > 0 && !todos; }}
                    onChange={() => setSelecionados(todos ? new Set() : new Set(lista.map((c) => c.id)))} />
                </th>
              )}
              <th>Nome</th><th>Telefone</th><th className="col-opcional">E-mail</th><th className="col-opcional">Origem</th><th>Em aberto</th><th className="col-opcional">Atualizado</th>
            </tr>
          </thead>
          <tbody>
            {carga.dados.map((c) => (
              <tr key={c.id} tabIndex={0} aria-selected={podeGerenciar ? selecionados.has(c.id) : undefined}
                onClick={() => navegar(`/contatos/${c.id}`)}
                onKeyDown={(e) => e.key === 'Enter' && navegar(`/contatos/${c.id}`)}>
                {podeGerenciar && (
                  <td className="col-marcar" onClick={(e) => { e.stopPropagation(); alternar(c.id); }}>
                    <input type="checkbox" aria-label={`Selecionar ${c.nome ?? telefone(c.telefone)}`} checked={selecionados.has(c.id)}
                      onClick={(e) => e.stopPropagation()} onChange={() => alternar(c.id)} />
                  </td>
                )}
                <td><strong>{c.nome ?? 'Sem nome'}</strong> <ListaEtiquetas lista={c.etiquetas} max={3} /></td>
                <td className="num">{telefone(c.telefone)}</td>
                <td className="col-opcional">{c.email ?? <span className="mudo">—</span>}</td>
                <td className="col-opcional mudo">{c.origemLead}</td>
                <td className="num">{c.oportunidadesAbertas}</td>
                <td className="col-opcional mudo">{tempoRelativo(c.atualizadoEm)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {novo && <ModalNovoContato fechar={() => setNovo(false)} />}
      {enviarMassa && <ModalCampanha contatos={[...selecionados]} fechar={() => setEnviarMassa(false)}
        aoCriar={() => { setEnviarMassa(false); setSelecionados(new Set()); }} />}
      {importar && <ModalImportarContatos fechar={() => setImportar(false)} aoImportar={() => { sinalizarMudanca(); void carga.recarregar({ silencioso: true }); }} />}
      {confirmarExclusao && (
        <ModalApagarContatos qtd={qtd} fechar={() => setConfirmarExclusao(false)} confirmar={excluir} />
      )}
    </div>
  );
}

/** Confirmação de exclusão: deixa claro que leva conversas e oportunidades junto e não tem volta. */
function ModalApagarContatos({ qtd, fechar, confirmar }: { qtd: number; fechar: () => void; confirmar: () => Promise<void> }) {
  const [apagando, setApagando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const um = qtd === 1;
  async function submeter(e: FormEvent) {
    e.preventDefault();
    setApagando(true);
    setErro(null);
    try {
      await confirmar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível apagar.');
      setApagando(false);
    }
  }
  return (
    <Modal titulo={um ? 'Apagar este contato?' : `Apagar ${qtd} contatos?`} fechar={fechar}>
      <form onSubmit={submeter}>
        <p style={{ margin: 0 }}>
          {um ? 'Vão junto as conversas, as mensagens e as oportunidades dele.' : 'Vão junto as conversas, as mensagens e as oportunidades de cada um.'}{' '}
          <strong>Não dá para desfazer.</strong>
        </p>
        <p className="mudo" style={{ margin: 0 }}>
          Nada é apagado do WhatsApp do celular. Se a pessoa mandar mensagem de novo, ela volta como um contato novo.
        </p>
        {erro && <p className="erro-campo" role="alert" style={{ margin: 0 }}>{erro}</p>}
        <div className="rodape-modal">
          <button type="button" className="btn btn-fantasma" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-perigo" disabled={apagando} autoFocus>
            {apagando ? 'Apagando…' : um ? 'Apagar contato' : `Apagar ${qtd} contatos`}
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface ResultadoImportacao { criados: number; jaExistiam: number; invalidos: { linha: number; motivo: string }[]; totalInvalidos: number }

function ModalImportarContatos({ fechar, aoImportar }: { fechar: () => void; aoImportar: () => void }) {
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [resultado, setResultado] = useState<ResultadoImportacao | null>(null);

  async function submeter(e: FormEvent) {
    e.preventDefault();
    if (!arquivo) { setErro('Escolha o arquivo da planilha.'); return; }
    if (arquivo.size > 6 * 1024 * 1024) { setErro('Arquivo grande demais (máximo 6 MB). Divida a planilha em partes.'); return; }
    setEnviando(true);
    setErro(null);
    try {
      const r = await api.post<ResultadoImportacao>('/api/contatos/importar', { csv: await lerTexto(arquivo) });
      setResultado(r);
      aoImportar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível importar.');
    } finally {
      setEnviando(false);
    }
  }

  if (resultado) {
    const r = resultado;
    return (
      <Modal titulo="Importação concluída" fechar={fechar}>
        <form onSubmit={(e) => { e.preventDefault(); fechar(); }}>
          <ul className="resumo-importacao">
            <li><strong>{r.criados}</strong> {r.criados === 1 ? 'contato novo' : 'contatos novos'}</li>
            <li><strong>{r.jaExistiam}</strong> já {r.jaExistiam === 1 ? 'existia' : 'existiam'} (não {r.jaExistiam === 1 ? 'foi alterado' : 'foram alterados'})</li>
            {r.totalInvalidos > 0 && <li><strong>{r.totalInvalidos}</strong> {r.totalInvalidos === 1 ? 'linha ficou' : 'linhas ficaram'} de fora</li>}
          </ul>
          {r.invalidos.length > 0 && (
            <div className="linhas-invalidas">
              <p className="mudo" style={{ margin: '0 0 6px' }}>Corrija na planilha e importe de novo (o que já entrou não duplica):</p>
              <ul>{r.invalidos.map((i) => <li key={i.linha}>Linha {i.linha}: {i.motivo}</li>)}</ul>
              {r.totalInvalidos > r.invalidos.length && <p className="mudo" style={{ margin: '6px 0 0' }}>…e mais {r.totalInvalidos - r.invalidos.length}.</p>}
            </div>
          )}
          <div className="rodape-modal">
            <button type="submit" className="btn btn-primario" autoFocus>Fechar</button>
          </div>
        </form>
      </Modal>
    );
  }

  return (
    <Modal titulo="Importar contatos" descricao="Envie uma planilha salva como CSV (no Excel: Arquivo › Salvar como › CSV)." fechar={fechar}>
      <form onSubmit={submeter} noValidate>
        <div className="dica-importacao">
          A primeira linha precisa ter os títulos das colunas. Só <strong>Telefone</strong> é obrigatório (com DDD);
          <strong> Nome</strong>, <strong>E-mail</strong> e <strong>Observações</strong> são opcionais.
          <code>Nome;Telefone;E-mail{'\n'}Ana Souza;(31) 99999-0001;ana@email.com</code>
          Telefone que já está no CRM não é alterado nem duplicado.
        </div>
        <Campo id="imp-arquivo" rotulo="Arquivo da planilha" erro={erro ?? undefined}>
          <input id="imp-arquivo" className="entrada" type="file" accept=".csv,text/csv"
            onChange={(e) => { setArquivo(e.target.files?.[0] ?? null); setErro(null); }} />
        </Campo>
        <div className="rodape-modal">
          <button type="button" className="btn btn-fantasma" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={enviando || !arquivo}>{enviando ? 'Importando…' : 'Importar'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Lê o arquivo como UTF-8; se vier com caracteres inválidos (Excel antigo salva em Windows-1252), relê nessa codificação. */
async function lerTexto(f: File): Promise<string> {
  const bytes = await f.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export function ContatoDetalhe({ id }: { id: string }) {
  const avisar = useAviso();
  const { sinalizarMudanca, sessao, funis } = useApoio();
  const perm = sessao.permissoes;
  const carga = useCarga(() => api.get<ContatoDetalheDTO>(`/api/contatos/${id}`), [id]);
  const [form, setForm] = useState({ nome: '', telefone: '', email: '', observacoes: '' });
  const [erros, setErros] = useState<Record<string, string>>({});
  const [salvando, setSalvando] = useState(false);
  const [opAberta, setOpAberta] = useState<string | null>(null);
  const [novaOp, setNovaOp] = useState(false);
  const [apagar, setApagar] = useState(false);
  const c = carga.dados;

  useEffect(() => {
    if (c) setForm({ nome: c.nome ?? '', telefone: telefone(c.telefone), email: c.email ?? '', observacoes: c.observacoes ?? '' });
  }, [c?.id, c?.atualizadoEm]);

  if (carga.erro && !c) return <div className="pagina"><Falha erro={carga.erro} tentar={() => carga.recarregar()} /></div>;
  if (!c) return <div className="pagina"><Carregando /></div>;

  const alterado = form.nome !== (c.nome ?? '') || form.telefone !== telefone(c.telefone) || form.email !== (c.email ?? '') || form.observacoes !== (c.observacoes ?? '');

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setSalvando(true);
    setErros({});
    try {
      await api.patch<ContatoDTO>(`/api/contatos/${id}`, {
        nome: form.nome || null, email: form.email || null, observacoes: form.observacoes || null,
        ...(form.telefone !== telefone(c!.telefone) ? { telefone: form.telefone } : {}),
      });
      avisar('Alterações salvas');
      sinalizarMudanca();
      await carga.recarregar({ silencioso: true });
    } catch (err) {
      if (err instanceof ErroApi) {
        setErros(err.codigo === 'telefone_invalido' || err.codigo === 'contato_existente' ? { telefone: err.message } : err.campos());
        if (!Object.keys(err.campos()).length && err.codigo !== 'telefone_invalido' && err.codigo !== 'contato_existente') avisar(err.message, { erro: true });
      }
    } finally {
      setSalvando(false);
    }
  }

  async function abrirConversa() {
    try {
      const r = await api.post<{ conversaId: string }>(`/api/contatos/${id}/conversa`);
      navegar(`/caixa?c=${r.conversaId}`);
    } catch (err) {
      avisar(err instanceof ErroApi ? err.message : 'Não foi possível abrir a conversa.', { erro: true });
    }
  }

  return (
    <div className="pagina">
      <div className="barra">
        <button className="btn btn-fantasma btn-pequeno" onClick={() => navegar('/contatos')}>Todos os contatos</button>
        <h2 style={{ margin: 0, fontSize: 20 }}>{c.nome ?? telefone(c.telefone)}</h2>
        <div className="barra-acoes">
          {perm.editarContatos && <button className="btn btn-perigo" onClick={() => setApagar(true)}>Apagar contato</button>}
          <button className="btn" onClick={abrirConversa}>{c.conversaId ? 'Abrir conversa' : 'Iniciar conversa'}</button>
        </div>
      </div>
      <div className="detalhe">
        <div style={{ display: 'grid', gap: 20 }}>
          <section className="cartao-secao">
            <header><h2>Dados do contato</h2></header>
            <form className="corpo" onSubmit={salvar} noValidate>
              <Campo id="cd-nome" rotulo="Nome" erro={erros['nome']}>
                <input id="cd-nome" className="entrada" value={form.nome} disabled={!perm.editarContatos}
                  onChange={(e) => setForm({ ...form, nome: e.target.value })} />
              </Campo>
              <div className="grade-2">
                <Campo id="cd-tel" rotulo="Telefone" erro={erros['telefone']}>
                  <input id="cd-tel" className="entrada num" inputMode="tel" value={form.telefone} disabled={!perm.editarContatos}
                    aria-invalid={erros['telefone'] ? true : undefined}
                    onChange={(e) => setForm({ ...form, telefone: e.target.value })} />
                </Campo>
                <Campo id="cd-email" rotulo="E-mail" erro={erros['email']}>
                  <input id="cd-email" className="entrada" type="email" value={form.email} disabled={!perm.editarContatos}
                    onChange={(e) => setForm({ ...form, email: e.target.value })} />
                </Campo>
              </div>
              <Campo id="cd-obs" rotulo="Observações">
                <textarea id="cd-obs" className="entrada" value={form.observacoes} disabled={!perm.editarContatos}
                  onChange={(e) => setForm({ ...form, observacoes: e.target.value })} />
              </Campo>
              <OrigemContato contato={c} aoMudar={() => void carga.recarregar({ silencioso: true })} />
              <div className="campo">
                <span className="rotulo">Etiquetas</span>
                <EditorEtiquetas contato={c} aoMudar={() => void carga.recarregar({ silencioso: true })} />
              </div>
              <CamposContato contato={c} aoMudar={() => void carga.recarregar({ silencioso: true })} />
              {perm.editarContatos && (
                <div className="linha-acoes">
                  <button type="submit" className="btn btn-primario" disabled={!alterado || salvando}>{salvando ? 'Salvando…' : 'Salvar alterações'}</button>
                  {alterado && <button type="button" className="btn btn-fantasma" onClick={() => setForm({ nome: c.nome ?? '', telefone: telefone(c.telefone), email: c.email ?? '', observacoes: c.observacoes ?? '' })}>Descartar</button>}
                </div>
              )}
            </form>
          </section>

          <section className="cartao-secao">
            <header>
              <h2>Oportunidades</h2>
              <button className="btn btn-pequeno" onClick={() => setNovaOp(true)}>Nova oportunidade</button>
            </header>
            {c.oportunidades.length === 0
              ? <div className="corpo"><p className="mudo" style={{ margin: 0 }}>Nenhuma oportunidade para este contato.</p></div>
              : (
                <div className="lista-ops">
                  {c.oportunidades.map((o) => (
                    <button key={o.id} onClick={() => setOpAberta(o.id)}>
                      <strong>{o.titulo}</strong>
                      <SeloStatus status={o.statusComercial} />
                      <span className="mudo">{funis.length > 1 ? `${o.pipelineNome} › ` : ''}{o.etapaNome} · {o.responsavelNome ?? 'sem responsável'}</span>
                      <span className="num">{dinheiro(o.statusComercial === 'ganho' ? o.valorFechadoCents : o.valorEstimadoCents)}</span>
                    </button>
                  ))}
                </div>
              )}
          </section>
        </div>

        <section className="cartao-secao secao-agenda-contato">
          <ProximaAcao contatoId={c.id} emAberto={c.oportunidades.some((o) => o.statusComercial === 'em_aberto')}
            aoMudar={() => void carga.recarregar({ silencioso: true })} />
        </section>

        <section className="cartao-secao">
          <header><h2>Histórico do contato</h2></header>
          <div className="corpo"><Historico eventos={c.historico} /></div>
        </section>
      </div>

      {opAberta && <GavetaOportunidade id={opAberta} fechar={() => setOpAberta(null)} aoMudar={() => void carga.recarregar({ silencioso: true })} />}
      {apagar && (
        <ModalApagarContatos qtd={1} fechar={() => setApagar(false)} confirmar={async () => {
          await api.post('/api/contatos/excluir', { ids: [id] });
          avisar('Contato apagado');
          sinalizarMudanca();
          navegar('/contatos');
        }} />
      )}
      {novaOp && <ModalNovaOportunidade contato={c} fechar={() => setNovaOp(false)} aoCriar={(o) => { void carga.recarregar({ silencioso: true }); setOpAberta(o.id); sinalizarMudanca(); }} />}
    </div>
  );
}
