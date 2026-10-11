import { useEffect, useState, type FormEvent } from 'react';
import type { ContatoDetalheDTO, ContatoDTO, ContatoResumoDTO } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dinheiro, telefone, tempoRelativo } from '../lib/formato.ts';
import { definirParametro, navegar, useLocal } from '../lib/navegacao.ts';
import { Campo, Carregando, Falha, SeloStatus, useAviso, Vazio } from '../componentes/base.tsx';
import { useApoio } from '../componentes/contexto.tsx';
import { ModalNovaOportunidade, ModalNovoContato } from '../componentes/modais.tsx';
import { GavetaOportunidade, Historico } from '../componentes/oportunidade.tsx';

export function Contatos() {
  const { busca } = useLocal();
  const { versao } = useApoio();
  const [termo, setTermo] = useState(busca.get('busca') ?? '');
  const [ativo, setAtivo] = useState(termo);
  const [novo, setNovo] = useState(false);
  useEffect(() => setTermo(busca.get('busca') ?? ''), [busca.get('busca')]);
  useEffect(() => {
    const t = setTimeout(() => {
      setAtivo(termo);
      if ((busca.get('busca') ?? '') !== termo) definirParametro('busca', termo || null, { substituir: true });
    }, 250);
    return () => clearTimeout(t);
  }, [termo]);
  const carga = useCarga(() => api.get<ContatoResumoDTO[]>(`/api/contatos?busca=${encodeURIComponent(ativo)}`), [ativo, versao]);

  return (
    <div className="pagina">
      <div className="barra">
        <input className="entrada" type="search" placeholder="Buscar por nome, telefone ou e-mail" aria-label="Buscar contatos"
          value={termo} onChange={(e) => setTermo(e.target.value)} />
        <span className="mudo">{carga.dados ? `${carga.dados.length} contato${carga.dados.length === 1 ? '' : 's'}` : ''}</span>
        <button className="btn btn-primario" style={{ marginLeft: 'auto' }} onClick={() => setNovo(true)}>Novo contato</button>
      </div>
      {carga.carregando && !carga.dados && <Carregando />}
      {carga.erro && !carga.dados && <Falha erro={carga.erro} tentar={() => carga.recarregar()} />}
      {carga.dados?.length === 0 && (
        <Vazio titulo={ativo ? `Nenhum contato para “${ativo}”` : 'Nenhum contato ainda'}
          texto={ativo ? 'Confira a grafia ou busque pelos últimos dígitos do telefone.' : 'Cadastre um contato ou crie um lead.'}
          acao={<button className="btn" onClick={() => setNovo(true)}>Novo contato</button>} />
      )}
      {!!carga.dados?.length && (
        <table className="tabela">
          <thead>
            <tr><th>Nome</th><th>Telefone</th><th className="col-opcional">E-mail</th><th>Em aberto</th><th className="col-opcional">Atualizado</th></tr>
          </thead>
          <tbody>
            {carga.dados.map((c) => (
              <tr key={c.id} tabIndex={0} onClick={() => navegar(`/contatos/${c.id}`)}
                onKeyDown={(e) => e.key === 'Enter' && navegar(`/contatos/${c.id}`)}>
                <td><strong>{c.nome ?? 'Sem nome'}</strong></td>
                <td className="num">{telefone(c.telefone)}</td>
                <td className="col-opcional">{c.email ?? <span className="mudo">—</span>}</td>
                <td className="num">{c.oportunidadesAbertas}</td>
                <td className="col-opcional mudo">{tempoRelativo(c.atualizadoEm)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {novo && <ModalNovoContato fechar={() => setNovo(false)} />}
    </div>
  );
}

export function ContatoDetalhe({ id }: { id: string }) {
  const avisar = useAviso();
  const { sinalizarMudanca, sessao } = useApoio();
  const perm = sessao.permissoes;
  const carga = useCarga(() => api.get<ContatoDetalheDTO>(`/api/contatos/${id}`), [id]);
  const [form, setForm] = useState({ nome: '', telefone: '', email: '', observacoes: '' });
  const [erros, setErros] = useState<Record<string, string>>({});
  const [salvando, setSalvando] = useState(false);
  const [opAberta, setOpAberta] = useState<string | null>(null);
  const [novaOp, setNovaOp] = useState(false);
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
        <button className="btn" style={{ marginLeft: 'auto' }} onClick={abrirConversa}>{c.conversaId ? 'Abrir conversa' : 'Iniciar conversa'}</button>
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
                      <span className="mudo">{o.etapaNome} · {o.responsavelNome ?? 'sem responsável'}</span>
                      <span className="num">{dinheiro(o.statusComercial === 'ganho' ? o.valorFechadoCents : o.valorEstimadoCents)}</span>
                    </button>
                  ))}
                </div>
              )}
          </section>
        </div>

        <section className="cartao-secao">
          <header><h2>Histórico do contato</h2></header>
          <div className="corpo"><Historico eventos={c.historico} /></div>
        </section>
      </div>

      {opAberta && <GavetaOportunidade id={opAberta} fechar={() => setOpAberta(null)} aoMudar={() => void carga.recarregar({ silencioso: true })} />}
      {novaOp && <ModalNovaOportunidade contato={c} fechar={() => setNovaOp(false)} aoCriar={(o) => { void carga.recarregar({ silencioso: true }); setOpAberta(o.id); sinalizarMudanca(); }} />}
    </div>
  );
}
