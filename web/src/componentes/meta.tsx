/**
 * Configurações → Avisar vendas ao Meta (Conversions API).
 * O token é só de ida: a tela manda, o servidor guarda cifrado e nunca devolve.
 */
import { useEffect, useState, type FormEvent } from 'react';
import type { IntegracaoMetaDTO, PipelineDTO, RegraEventoMetaDTO } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dataHora, dinheiro, dinheiroEditavel, lerDinheiro } from '../lib/formato.ts';
import { Campo, Modal, useAviso } from './base.tsx';
import { useApoio } from './contexto.tsx';

const ESTADO: Record<IntegracaoMetaDTO['recentes'][number]['estado'], string> = {
  pendente: 'Na fila', processando: 'Enviando', enviado: 'Enviada', falha: 'Falhou', ignorado: 'Não enviada',
};

export function SecaoMeta() {
  const avisar = useAviso();
  const carga = useCarga(() => api.get<IntegracaoMetaDTO>('/api/integracoes/meta'), [], 20000);
  const d = carga.dados;
  const [datasetId, setDatasetId] = useState('');
  const [token, setToken] = useState('');
  const [ativa, setAtiva] = useState(true);
  const [codigoTeste, setCodigoTeste] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (d) { setDatasetId(d.datasetId ?? ''); setAtiva(d.configurada ? d.ativa : true); }
  }, [d?.datasetId, d?.ativa, d?.configurada]);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setOcupado(true);
    setErro(null);
    try {
      const novo = await api.post<IntegracaoMetaDTO>('/api/integracoes/meta', { datasetId, token: token.trim() || null, ativa });
      carga.definir(() => novo);
      setToken('');
      avisar(ativa ? 'Integração com o Meta salva e ligada' : 'Integração com o Meta salva (desligada)');
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível salvar.');
    } finally {
      setOcupado(false);
    }
  }

  async function testar() {
    setOcupado(true);
    setErro(null);
    try {
      await api.post('/api/integracoes/meta/teste', { codigoTeste: codigoTeste.trim() });
      avisar('Evento de teste enviado. Confira em "Eventos de teste" no Gerenciador de Eventos do Meta.');
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível enviar o teste.');
    } finally {
      setOcupado(false);
    }
  }

  async function remover() {
    if (!window.confirm('Remover a integração com o Meta? O token salvo é apagado e as vendas param de ser enviadas.')) return;
    try {
      await api.post('/api/integracoes/meta/excluir', {});
      setDatasetId('');
      await carga.recarregar({ silencioso: true });
      avisar('Integração removida');
    } catch (err) {
      avisar(err instanceof ErroApi ? err.message : 'Não foi possível remover.', { erro: true });
    }
  }

  async function reenviar(id: string) {
    try {
      await api.post(`/api/integracoes/meta/entregas/${id}/reenviar`, {});
      await carga.recarregar({ silencioso: true });
      avisar('Venda colocada na fila de novo');
    } catch (err) {
      avisar(err instanceof ErroApi ? err.message : 'Não foi possível reenviar.', { erro: true });
    }
  }

  return (
    <div className="cartao-secao" style={{ marginTop: 20 }}>
      <header><h2>Avisar vendas ao Meta</h2></header>
      <div className="corpo">
        <p className="mudo" style={{ margin: 0 }}>
          Quando uma oportunidade é marcada como <strong>ganha</strong>, o CRM avisa o Meta (Facebook/Instagram) com o valor da venda e o telefone
          do cliente <strong>embaralhado</strong> (o Meta recebe só um código, nunca o número). Assim os anúncios aprendem quem realmente compra.
          O Meta liga a venda ao anúncio quando reconhece a pessoa — nem toda venda será ligada.
        </p>
        {!d ? <p className="mudo">Carregando…</p> : !d.chaveDisponivel ? (
          <div className="alerta alerta-aviso">O servidor ainda não tem a chave de segurança configurada (MASTER_KEY_BASE64). Sem ela não dá para guardar o token.</div>
        ) : (
          <>
            <form onSubmit={salvar} className="form-meta">
              <Campo id="meta-dataset" rotulo="ID do conjunto de dados (Pixel)" dica="Gerenciador de Eventos → seu conjunto de dados → Configurações. Só números.">
                <input id="meta-dataset" className="entrada" inputMode="numeric" required value={datasetId}
                  onChange={(e) => setDatasetId(e.target.value.replace(/\D/g, ''))} placeholder="123456789012345" />
              </Campo>
              <Campo id="meta-token" rotulo={d.configurada ? 'Token de acesso (deixe em branco para manter o atual)' : 'Token de acesso'}
                dica="Gerenciador de Eventos → Configurações → API de Conversões → Gerar token de acesso.">
                <input id="meta-token" className="entrada" type="password" autoComplete="off" value={token}
                  onChange={(e) => setToken(e.target.value)} placeholder={d.configurada ? '•••••••• (salvo com criptografia)' : 'Cole aqui o token'} required={!d.configurada} />
              </Campo>
              <label className="linha-interruptor">
                <input type="checkbox" checked={ativa} onChange={(e) => setAtiva(e.target.checked)} />
                <span><strong>Enviar as vendas ganhas ao Meta</strong></span>
              </label>
              {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
              <div className="linha-botoes">
                <button type="submit" className="btn btn-primario" disabled={ocupado || !datasetId}>Salvar</button>
                {d.configurada && <button type="button" className="btn btn-fantasma texto-perigo" onClick={() => void remover()}>Remover integração</button>}
              </div>
            </form>

            {d.configurada && (
              <>
                <div className="teste-meta">
                  <Campo id="meta-teste" rotulo="Testar a ligação" dica='No Gerenciador de Eventos, abra "Eventos de teste", copie o código (ex.: TEST12345) e cole aqui.'>
                    <div className="linha-botoes">
                      <input id="meta-teste" className="entrada" value={codigoTeste} onChange={(e) => setCodigoTeste(e.target.value)} placeholder="TEST12345" />
                      <button type="button" className="btn" disabled={ocupado || !codigoTeste.trim()} onClick={() => void testar()}>Enviar teste</button>
                    </div>
                  </Campo>
                </div>
                <p className="mudo resumo-meta">
                  Últimos 30 dias: <strong>{d.resumo.enviados}</strong> enviada(s)
                  {d.resumo.pendentes > 0 && <> · {d.resumo.pendentes} na fila</>}
                  {d.resumo.falhas > 0 && <> · <span className="texto-perigo">{d.resumo.falhas} com falha</span></>}
                  {d.resumo.ignorados > 0 && <> · {d.resumo.ignorados} não enviada(s)</>}
                </p>
                {d.recentes.length > 0 && (
                  <table className="tabela tabela-compacta">
                    <thead><tr><th>Lead</th><th>Evento</th><th>Valor</th><th>Situação</th><th /></tr></thead>
                    <tbody>
                      {d.recentes.map((r) => (
                        <tr key={r.id}>
                          <td>{r.contato}<div className="mudo" style={{ fontSize: 12 }}>{dataHora(r.ocorridoEm)}</div></td>
                          <td><code>{r.evento}</code></td>
                          <td className="num">{dinheiro(r.valorCents)}</td>
                          <td>
                            <span className={r.estado === 'falha' ? 'texto-perigo' : undefined}>{ESTADO[r.estado]}</span>
                            {r.erro && <div className="mudo" style={{ fontSize: 12 }}>{r.erro}</div>}
                          </td>
                          <td>{(r.estado === 'falha' || r.estado === 'ignorado') && (
                            <button className="btn btn-pequeno" onClick={() => void reenviar(r.id)}>Tentar de novo</button>
                          )}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────── Eventos por etapa do funil ───────────────────────────

const SUGESTOES = ['Schedule', 'Contact', 'LeadQualificado', 'LeadDesqualificado', 'ReuniaoRealizada', 'CompareceuConsulta'];

function descreverGatilho(r: RegraEventoMetaDTO): string {
  if (r.gatilho === 'ganho') return 'Quando a oportunidade é marcada como ganha';
  if (r.gatilho === 'perdido') return 'Quando a oportunidade é marcada como perdida';
  return `Quando chega na etapa “${r.etapaNome ?? '?'}”${r.funilNome ? ` (${r.funilNome})` : ''} ou numa mais adiante`;
}
function descreverValor(r: RegraEventoMetaDTO): string {
  if (r.valorModo === 'fixo') return `valor ${dinheiro(r.valorCents)}`;
  if (r.valorModo === 'oportunidade') return 'valor da oportunidade';
  return 'sem valor';
}

export function SecaoRegrasMeta() {
  const avisar = useAviso();
  const { funis } = useApoio();
  const carga = useCarga(() => api.get<RegraEventoMetaDTO[]>('/api/integracoes/meta/regras'), [], 30000);
  const [editando, setEditando] = useState<RegraEventoMetaDTO | 'nova' | null>(null);
  const lista = carga.dados ?? [];

  async function alternar(r: RegraEventoMetaDTO) {
    try {
      await api.patch(`/api/integracoes/meta/regras/${r.id}`, {
        nomeEvento: r.nomeEvento, gatilho: r.gatilho, etapaId: r.etapaId, valorModo: r.valorModo, valorCents: r.valorCents, ativa: !r.ativa,
      });
      await carga.recarregar({ silencioso: true });
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível salvar.', { erro: true });
    }
  }
  async function apagar(r: RegraEventoMetaDTO) {
    if (!window.confirm(`Apagar o evento “${r.nomeEvento}”? O que já foi enviado ao Meta continua lá.`)) return;
    try {
      await api.post(`/api/integracoes/meta/regras/${r.id}/excluir`, {});
      await carga.recarregar({ silencioso: true });
      avisar('Evento apagado');
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível apagar.', { erro: true });
    }
  }

  return (
    <div className="cartao-secao" style={{ marginTop: 20 }}>
      <header>
        <h2>Eventos do Meta por etapa do funil</h2>
        <button className="btn btn-pequeno btn-primario" onClick={() => setEditando('nova')}>+ Novo evento</button>
      </header>
      <div className="corpo">
        <p className="mudo" style={{ margin: 0 }}>
          Escolha o nome do evento e quando ele vai para o Meta: ao chegar numa etapa do funil, ao ganhar ou ao perder.
          Cada evento sai <strong>uma vez só</strong> por oportunidade — mesmo se o lead voltar de etapa e avançar de novo.
          Se o lead pular etapas, o evento sai também (ele passou daquele ponto). A venda ganha já vai sozinha como “Purchase”.
        </p>
        {lista.length === 0 ? <p className="mudo">Nenhum evento cadastrado ainda.</p> : (
          <ul className="lista-config">
            {lista.map((r) => (
              <li key={r.id} className="item-regra-meta">
                <label className="linha-interruptor" title={r.ativa ? 'Ligado' : 'Desligado'}>
                  <input type="checkbox" checked={r.ativa} onChange={() => void alternar(r)} aria-label={`Ligar ${r.nomeEvento}`} />
                </label>
                <div className="regra-texto">
                  <strong><code>{r.nomeEvento}</code></strong>
                  <span className="mudo">{descreverGatilho(r)} · {descreverValor(r)} · {r.disparos} disparo(s)</span>
                </div>
                <button className="btn btn-pequeno btn-fantasma" onClick={() => setEditando(r)}>Editar</button>
                <button className="btn btn-pequeno btn-fantasma texto-perigo" onClick={() => void apagar(r)}>Apagar</button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {editando && (
        <ModalRegraMeta regra={editando === 'nova' ? null : editando} funis={funis} fechar={() => setEditando(null)}
          aoSalvar={() => { setEditando(null); void carga.recarregar({ silencioso: true }); }} />
      )}
    </div>
  );
}

function ModalRegraMeta({ regra, funis, fechar, aoSalvar }: {
  regra: RegraEventoMetaDTO | null; funis: PipelineDTO[]; fechar: () => void; aoSalvar: () => void;
}) {
  const avisar = useAviso();
  const [nome, setNome] = useState(regra?.nomeEvento ?? '');
  const [gatilho, setGatilho] = useState<RegraEventoMetaDTO['gatilho']>(regra?.gatilho ?? 'etapa');
  const [etapaId, setEtapaId] = useState(regra?.etapaId ?? '');
  const [valorModo, setValorModo] = useState<RegraEventoMetaDTO['valorModo']>(regra?.valorModo ?? 'nenhum');
  const [valor, setValor] = useState(dinheiroEditavel(regra?.valorCents ?? null));
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setErro(null);
    const valorCents = valorModo === 'fixo' ? lerDinheiro(valor) : null;
    if (valorModo === 'fixo' && (valorCents == null || Number.isNaN(valorCents))) { setErro('Valor inválido.'); return; }
    setSalvando(true);
    const corpo = { nomeEvento: nome.trim(), gatilho, etapaId: gatilho === 'etapa' ? etapaId || null : null, valorModo, valorCents, ativa: regra?.ativa ?? true };
    try {
      if (regra) await api.patch(`/api/integracoes/meta/regras/${regra.id}`, corpo);
      else await api.post('/api/integracoes/meta/regras', corpo);
      avisar(regra ? 'Evento atualizado' : 'Evento criado');
      aoSalvar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível salvar.');
      setSalvando(false);
    }
  }

  return (
    <Modal titulo={regra ? 'Editar evento do Meta' : 'Novo evento do Meta'} fechar={fechar}
      descricao="O nome aparece igualzinho no Gerenciador de Eventos do Meta. Pode ser um evento padrão (ex.: Schedule) ou personalizado.">
      <form onSubmit={salvar}>
        <Campo id="rm-nome" rotulo="Nome do evento" dica="Só letras, números e _ (sem espaço nem acento). Ex.: LeadDesqualificado">
          <input id="rm-nome" className="entrada" required maxLength={40} list="rm-sugestoes" value={nome}
            onChange={(e) => setNome(e.target.value.replace(/\s/g, ''))} />
          <datalist id="rm-sugestoes">{SUGESTOES.map((s) => <option key={s} value={s} />)}</datalist>
        </Campo>
        <Campo id="rm-gatilho" rotulo="Quando enviar">
          <select id="rm-gatilho" className="entrada" value={gatilho} onChange={(e) => setGatilho(e.target.value as RegraEventoMetaDTO['gatilho'])}>
            <option value="etapa">Quando o lead chegar numa etapa do funil</option>
            <option value="ganho">Quando a oportunidade for marcada como ganha</option>
            <option value="perdido">Quando a oportunidade for marcada como perdida</option>
          </select>
        </Campo>
        {gatilho === 'etapa' && (
          <Campo id="rm-etapa" rotulo="Etapa" dica="Dispara ao chegar nesta etapa ou em qualquer uma depois dela, no mesmo funil.">
            <select id="rm-etapa" className="entrada" required value={etapaId} onChange={(e) => setEtapaId(e.target.value)}>
              <option value="">Escolha…</option>
              {funis.map((f) => (
                <optgroup key={f.id} label={f.nome}>
                  {f.etapas.map((et) => <option key={et.id} value={et.id}>{et.nome}</option>)}
                </optgroup>
              ))}
            </select>
          </Campo>
        )}
        <Campo id="rm-valor-modo" rotulo="Valor do evento" dica="Ajuda o Meta a priorizar os leads que valem mais. Pode deixar sem valor.">
          <select id="rm-valor-modo" className="entrada" value={valorModo} onChange={(e) => setValorModo(e.target.value as RegraEventoMetaDTO['valorModo'])}>
            <option value="nenhum">Sem valor</option>
            <option value="fixo">Valor fixo</option>
            <option value="oportunidade">Valor da oportunidade (fechado, proposta ou estimado)</option>
          </select>
        </Campo>
        {valorModo === 'fixo' && (
          <Campo id="rm-valor" rotulo="Valor (R$)">
            <input id="rm-valor" className="entrada" inputMode="decimal" required placeholder="450,00" value={valor} onChange={(e) => setValor(e.target.value)} />
          </Campo>
        )}
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={salvando || !nome.trim() || (gatilho === 'etapa' && !etapaId)}>Salvar</button>
        </div>
      </form>
    </Modal>
  );
}
