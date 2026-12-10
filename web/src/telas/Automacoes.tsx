/**
 * Automações de mensagem: o cliente liga só as que quer e configura tudo —
 * mensagens, tempos, gatilhos, horários e quando parar. Nada nasce ligado.
 * Só administração/supervisão.
 */
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  descreverMinutos, modeloInicial, TIPOS_AUTOMACAO, VARIAVEIS_AUTOMACAO,
  type AutomacaoDTO, type ConfigBoasVindas, type ConfigFollowUp, type ConfigForaHorario, type ConfigLembrete,
  type ConfigPosVenda, type ExecucaoAutomacaoDTO, type Janela, type Passo, type TipoAtividadeAuto, type TipoAutomacao,
} from '../../../server/compartilhado/automacoes.ts';
import { aplicarVariaveis, VARIAVEIS } from '../../../server/compartilhado/variaveis.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dataHora } from '../lib/formato.ts';
import { navegar } from '../lib/navegacao.ts';
import { Campo, Carregando, Falha, Modal, useAviso } from '../componentes/base.tsx';
import { useApoio } from '../componentes/contexto.tsx';
import { useEtiquetas } from '../componentes/etiquetas.tsx';

const infoTipo = (t: TipoAutomacao) => TIPOS_AUTOMACAO.find((x) => x.tipo === t)!;
const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const DIAS_LONGOS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

function resumoPassos(a: Pick<AutomacaoDTO, 'tipo' | 'passos'>): string {
  const sentido = infoTipo(a.tipo).unidadeTempo;
  if (a.tipo === 'fora_horario' || a.tipo === 'boas_vindas') {
    return a.passos[0]!.minutos ? `1 mensagem, ${descreverMinutos(a.passos[0]!.minutos)} depois` : '1 mensagem, na hora';
  }
  const tempos = a.passos.map((p) => descreverMinutos(p.minutos)).join(', ');
  return `${a.passos.length} mensage${a.passos.length > 1 ? 'ns' : 'm'}: ${tempos} ${sentido}`;
}

export function Automacoes() {
  const avisar = useAviso();
  const carga = useCarga(() => api.get<AutomacaoDTO[]>('/api/automacoes'), [], 30000);
  const [escolhendo, setEscolhendo] = useState(false);
  const [editando, setEditando] = useState<AutomacaoDTO | { novo: TipoAutomacao } | null>(null);
  const [historico, setHistorico] = useState<AutomacaoDTO | null>(null);

  async function ligar(a: AutomacaoDTO) {
    if (!a.ativa && !window.confirm(`Ligar “${a.nome}”? A partir de agora as mensagens passam a sair sozinhas pelo WhatsApp (só para o que acontecer daqui em diante).`)) return;
    if (a.ativa && a.resumo.aguardando > 0 && !window.confirm(`Desligar “${a.nome}”? ${a.resumo.aguardando} mensagem(ns) que estavam esperando a hora de sair serão canceladas.`)) return;
    try {
      await api.post(`/api/automacoes/${a.id}/ligar`, { ativa: !a.ativa });
      await carga.recarregar({ silencioso: true });
      avisar(a.ativa ? 'Automação desligada' : 'Automação ligada');
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível salvar.', { erro: true });
    }
  }
  async function apagar(a: AutomacaoDTO) {
    if (!window.confirm(`Apagar “${a.nome}”? Mensagens que ainda iam sair são canceladas.`)) return;
    try {
      await api.post(`/api/automacoes/${a.id}/excluir`, {});
      await carga.recarregar({ silencioso: true });
      avisar('Automação apagada');
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível apagar.', { erro: true });
    }
  }

  if (carga.erro && !carga.dados) return <Falha erro={carga.erro} tentar={() => void carga.recarregar()} />;
  if (!carga.dados) return <Carregando />;
  const lista = carga.dados;

  return (
    <div className="pagina automacoes">
      <div className="barra-automacoes">
        <p className="mudo">
          Mensagens que saem sozinhas pelo WhatsApp. Cada uma é opcional e você decide o texto, quando sai e quando para.
          Ao ligar, vale só para o que acontecer <strong>dali em diante</strong>.
        </p>
        <button className="btn btn-primario" onClick={() => setEscolhendo(true)}>+ Nova automação</button>
      </div>

      {lista.length === 0 ? (
        <div className="cartao-secao vazio-automacoes">
          <h2>Nenhuma automação ainda</h2>
          <p className="mudo">Comece por um lembrete de consulta ou um follow-up de lead sem resposta.</p>
          <button className="btn btn-primario" onClick={() => setEscolhendo(true)}>Criar a primeira</button>
        </div>
      ) : (
        <div className="lista-automacoes">
          {lista.map((a) => (
            <article key={a.id} className={`cartao-automacao${a.ativa ? ' ligada' : ''}`}>
              <label className="interruptor" title={a.ativa ? 'Desligar' : 'Ligar'}>
                <input type="checkbox" role="switch" checked={a.ativa} onChange={() => void ligar(a)} aria-label={`${a.ativa ? 'Desligar' : 'Ligar'} ${a.nome}`} />
                <span aria-hidden="true" />
              </label>
              <div className="info-automacao">
                <span className="tipo-automacao">{infoTipo(a.tipo).titulo}</span>
                <h3>{a.nome}</h3>
                <p className="mudo">{resumoPassos(a)}</p>
              </div>
              <dl className="numeros-automacao">
                <div><dt>Disparos (30 dias)</dt><dd className="num">{a.resumo.disparos30d}</dd></div>
                <div><dt>Mensagens enviadas</dt><dd className="num">{a.resumo.enviadas30d}</dd></div>
                <div><dt>Esperando a hora</dt><dd className="num">{a.resumo.aguardando}</dd></div>
              </dl>
              <div className="acoes-automacao">
                <button className="btn btn-pequeno" onClick={() => setEditando(a)}>Editar</button>
                <button className="btn btn-pequeno btn-fantasma" onClick={() => setHistorico(a)}>Histórico</button>
                <button className="btn btn-pequeno btn-fantasma texto-perigo" onClick={() => void apagar(a)}>Apagar</button>
              </div>
            </article>
          ))}
        </div>
      )}

      {escolhendo && (
        <Modal titulo="Nova automação" fechar={() => setEscolhendo(false)} descricao="Escolha o tipo. Na próxima tela você ajusta tudo.">
          <div className="tipos-automacao">
            {TIPOS_AUTOMACAO.map((t) => (
              <button key={t.tipo} className="opcao-tipo" onClick={() => { setEscolhendo(false); setEditando({ novo: t.tipo }); }}>
                <strong>{t.titulo}</strong>
                <span className="mudo">{t.descricao}</span>
              </button>
            ))}
          </div>
        </Modal>
      )}
      {editando && (
        <Editor inicial={editando} fechar={() => setEditando(null)}
          salvo={() => { setEditando(null); void carga.recarregar({ silencioso: true }); }} />
      )}
      {historico && <Historico automacao={historico} fechar={() => setHistorico(null)} />}
    </div>
  );
}

// ─────────────────────────── Editor ───────────────────────────

function Editor({ inicial, fechar, salvo }: { inicial: AutomacaoDTO | { novo: TipoAutomacao }; fechar: () => void; salvo: () => void }) {
  const avisar = useAviso();
  const novo = 'novo' in inicial;
  const tipo = novo ? inicial.novo : inicial.tipo;
  const base = useMemo(() => (novo ? modeloInicial(tipo) : { nome: inicial.nome, config: inicial.config, passos: inicial.passos }), []);
  const [nome, setNome] = useState(base.nome);
  const [config, setConfig] = useState<any>(structuredClone(base.config));
  const [passos, setPassos] = useState<Passo[]>(structuredClone(base.passos));
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const info = infoTipo(tipo);
  const unica = tipo === 'fora_horario' || tipo === 'boas_vindas';
  const mudar = (parcial: Record<string, unknown>) => setConfig((c: any) => ({ ...c, ...parcial }));

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setErro(null);
    setOcupado(true);
    try {
      const corpo = { tipo, nome, config, passos };
      if (novo) await api.post('/api/automacoes', corpo);
      else await api.patch(`/api/automacoes/${inicial.id}`, corpo);
      avisar(novo ? 'Automação criada. Ligue quando estiver pronta.' : 'Automação salva');
      salvo();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível salvar.');
      setOcupado(false);
    }
  }

  return (
    <Modal titulo={novo ? `Nova: ${info.titulo}` : `Editar: ${nome}`} fechar={fechar} descricao={info.descricao}>
      <form onSubmit={salvar} className="editor-automacao">
        <Campo id="aut-nome" rotulo="Nome (só para a equipe)">
          <input id="aut-nome" className="entrada" required maxLength={80} value={nome} onChange={(e) => setNome(e.target.value)} />
        </Campo>

        <Secao titulo={tipo === 'fora_horario' ? 'Horário de atendimento' : 'Quando dispara'}>
          {tipo === 'lembrete_agendamento' && <GatilhoLembrete c={config as ConfigLembrete} mudar={mudar} />}
          {tipo === 'follow_up' && <GatilhoFollowUp c={config as ConfigFollowUp} mudar={mudar} />}
          {tipo === 'fora_horario' && <GatilhoForaHorario c={config as ConfigForaHorario} mudar={mudar} />}
          {tipo === 'boas_vindas' && (
            <>
              <p className="mudo">Quando um contato manda mensagem pela <strong>primeira vez</strong>.</p>
              <Caixa marcado={(config as ConfigBoasVindas).pularSeForaHorario} mudar={(v) => mudar({ pularSeForaHorario: v })}>
                Não mandar se a mensagem de fora do horário já tiver respondido
              </Caixa>
            </>
          )}
          {tipo === 'pos_venda' && <GatilhoPosVenda c={config as ConfigPosVenda} mudar={mudar} />}
        </Secao>

        <Secao titulo={unica ? 'Mensagem' : 'Mensagens'}>
          <EditorPassos tipo={tipo} passos={passos} setPassos={setPassos} unica={unica} />
        </Secao>

        {(tipo === 'follow_up' || tipo === 'pos_venda' || tipo === 'lembrete_agendamento') && (
          <Secao titulo="Horário permitido para enviar">
            <EditorJanela janela={config.janela as Janela | null} mudar={(j) => mudar({ janela: j })}
              nota={tipo === 'lembrete_agendamento' ? 'Um lembrete nunca é empurrado para depois do agendamento.' : undefined} />
          </Secao>
        )}

        <Secao titulo="Quando para (automático)">
          <ul className="lista-paradas">
            {tipo === 'follow_up' && <li>O lead responde qualquer coisa.</li>}
            {tipo === 'follow_up' && <li>A equipe manda uma nova mensagem (a contagem recomeça dela).</li>}
            {tipo === 'follow_up' && <li>A oportunidade é marcada como ganha ou perdida.</li>}
            {tipo === 'lembrete_agendamento' && <li>O agendamento é concluído, cancelado, apagado ou muda de horário (aí um novo lembrete é agendado).</li>}
            {(tipo === 'fora_horario' || tipo === 'boas_vindas') && <li>Alguém da equipe responde antes de a mensagem sair.</li>}
            {tipo === 'pos_venda' && <li>{(config as ConfigPosVenda).gatilho === 'ganho' ? 'A venda é reaberta ou marcada como perdida.' : 'A oportunidade é perdida.'}</li>}
            <li>O contato está marcado como “não quer receber mensagens”.</li>
            <li>A automação é desligada ou editada.</li>
          </ul>
          {tipo === 'follow_up' && (
            <Caixa marcado={(config as ConfigFollowUp).pararSeMudarEtapa} mudar={(v) => mudar({ pararSeMudarEtapa: v })}>
              Parar também se a oportunidade mudar de etapa
            </Caixa>
          )}
        </Secao>

        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={ocupado}>{novo ? 'Criar (desligada)' : 'Salvar'}</button>
        </div>
      </form>
    </Modal>
  );
}

function Secao({ titulo, children }: { titulo: string; children: ReactNode }) {
  return <fieldset className="secao-editor"><legend>{titulo}</legend>{children}</fieldset>;
}

function Caixa({ marcado, mudar, children }: { marcado: boolean; mudar: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="linha-interruptor">
      <input type="checkbox" checked={marcado} onChange={(e) => mudar(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

const TIPOS_ATIVIDADE: { v: TipoAtividadeAuto; r: string }[] = [
  { v: 'consulta', r: 'Consulta' }, { v: 'reuniao', r: 'Reunião' }, { v: 'visita', r: 'Visita' },
  { v: 'retorno', r: 'Retorno' }, { v: 'ligacao', r: 'Ligação' }, { v: 'proposta', r: 'Proposta' }, { v: 'tarefa', r: 'Tarefa' },
];

const lista = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

function GatilhoLembrete({ c, mudar }: { c: ConfigLembrete; mudar: (p: Record<string, unknown>) => void }) {
  const r = c.respostas;
  const mudarResp = (p: Partial<ConfigLembrete['respostas']>) => mudar({ respostas: { ...r, ...p } });
  return (
    <>
      <span className="rotulo">Para quais agendamentos da Agenda</span>
      <div className="chips-escolha">
        {TIPOS_ATIVIDADE.map((t) => (
          <button key={t.v} type="button" aria-pressed={c.tiposAtividade.includes(t.v)}
            onClick={() => mudar({ tiposAtividade: c.tiposAtividade.includes(t.v) ? c.tiposAtividade.filter((x) => x !== t.v) : [...c.tiposAtividade, t.v] })}>
            {t.r}
          </button>
        ))}
      </div>
      <Caixa marcado={r.ativo} mudar={(v) => mudarResp({ ativo: v })}>Ler a resposta do lead para confirmar ou remarcar</Caixa>
      {r.ativo && (
        <div className="grade-respostas">
          <Campo id="resp-conf" rotulo="Respostas que CONFIRMAM" dica="Separe por vírgula. Vale a mensagem inteira (ex.: “1”, “sim”).">
            <input id="resp-conf" className="entrada" defaultValue={r.confirmar.join(', ')} onBlur={(e) => mudarResp({ confirmar: lista(e.target.value) })} />
          </Campo>
          <Campo id="resp-rem" rotulo="Respostas que pedem para REMARCAR" dica="A equipe recebe um aviso na conversa.">
            <input id="resp-rem" className="entrada" defaultValue={r.remarcar.join(', ')} onBlur={(e) => mudarResp({ remarcar: lista(e.target.value) })} />
          </Campo>
          <Campo id="resp-tc" rotulo="Responder quando confirmar (opcional)">
            <textarea id="resp-tc" className="entrada" rows={2} value={r.textoConfirmado ?? ''} onChange={(e) => mudarResp({ textoConfirmado: e.target.value || null })} />
          </Campo>
          <Campo id="resp-tr" rotulo="Responder quando pedir para remarcar (opcional)">
            <textarea id="resp-tr" className="entrada" rows={2} value={r.textoRemarcar ?? ''} onChange={(e) => mudarResp({ textoRemarcar: e.target.value || null })} />
          </Campo>
        </div>
      )}
    </>
  );
}

function GatilhoFollowUp({ c, mudar }: { c: ConfigFollowUp; mudar: (p: Record<string, unknown>) => void }) {
  const { funis } = useApoio();
  const etiquetas = useEtiquetas() ?? [];
  const alternar = (campo: 'etapaIds' | 'comEtiquetaIds' | 'semEtiquetaIds', id: string) =>
    mudar({ [campo]: c[campo].includes(id) ? c[campo].filter((x) => x !== id) : [...c[campo], id] });
  return (
    <>
      <p className="mudo">Quando a <strong>última mensagem da conversa foi da equipe</strong> e o lead não respondeu. Os tempos contam a partir dessa mensagem.</p>
      <span className="rotulo">Só para leads nestas etapas <span className="mudo">(nenhuma marcada = todas)</span></span>
      {funis.map((f) => (
        <div key={f.id} className="grupo-etapas">
          {funis.length > 1 && <small className="mudo">{f.nome}</small>}
          <div className="chips-escolha">
            {f.etapas.map((e) => (
              <button key={e.id} type="button" aria-pressed={c.etapaIds.includes(e.id)} onClick={() => alternar('etapaIds', e.id)}>{e.nome}</button>
            ))}
          </div>
        </div>
      ))}
      {etiquetas.length > 0 && (
        <>
          <span className="rotulo">Só contatos com a etiqueta <span className="mudo">(nenhuma = todos)</span></span>
          <div className="chips-escolha">
            {etiquetas.map((e) => <button key={e.id} type="button" aria-pressed={c.comEtiquetaIds.includes(e.id)} onClick={() => alternar('comEtiquetaIds', e.id)}>{e.nome}</button>)}
          </div>
          <span className="rotulo">Nunca para contatos com a etiqueta <span className="mudo">(e para se o contato receber uma delas)</span></span>
          <div className="chips-escolha chips-negativos">
            {etiquetas.map((e) => <button key={e.id} type="button" aria-pressed={c.semEtiquetaIds.includes(e.id)} onClick={() => alternar('semEtiquetaIds', e.id)}>{e.nome}</button>)}
          </div>
        </>
      )}
    </>
  );
}

function GatilhoForaHorario({ c, mudar }: { c: ConfigForaHorario; mudar: (p: Record<string, unknown>) => void }) {
  const dia = (i: number, v: ConfigForaHorario['expediente'][number]) => mudar({ expediente: c.expediente.map((d, j) => (j === i ? v : d)) });
  return (
    <>
      <p className="mudo">Mensagem que chegar <strong>fora</strong> destes horários recebe a resposta automática.</p>
      <div className="expediente">
        {c.expediente.map((d, i) => (
          <div key={i} className="linha-expediente">
            <label className="linha-interruptor">
              <input type="checkbox" checked={Boolean(d)} onChange={(e) => dia(i, e.target.checked ? { inicio: '08:00', fim: '18:00' } : null)} />
              <span>{DIAS_LONGOS[i]}</span>
            </label>
            {d ? (
              <span className="horas">
                <input type="time" className="entrada" value={d.inicio} aria-label={`${DIAS_LONGOS[i]}: abre`} onChange={(e) => dia(i, { ...d, inicio: e.target.value })} />
                <span className="mudo">às</span>
                <input type="time" className="entrada" value={d.fim} aria-label={`${DIAS_LONGOS[i]}: fecha`} onChange={(e) => dia(i, { ...d, fim: e.target.value })} />
              </span>
            ) : <span className="mudo">Fechado</span>}
          </div>
        ))}
      </div>
      <Campo id="fh-int" rotulo="Não repetir para o mesmo contato antes de (horas)" dica="Evita responder várias vezes quem manda várias mensagens seguidas.">
        <input id="fh-int" className="entrada entrada-curta" type="number" min={0} max={168} value={c.intervaloHoras}
          onChange={(e) => mudar({ intervaloHoras: Math.max(0, Math.min(168, Number(e.target.value) || 0)) })} />
      </Campo>
    </>
  );
}

function GatilhoPosVenda({ c, mudar }: { c: ConfigPosVenda; mudar: (p: Record<string, unknown>) => void }) {
  const { funis } = useApoio();
  return (
    <>
      <div className="segmentado" role="radiogroup" aria-label="Gatilho do pós-venda">
        <button type="button" role="radio" aria-checked={c.gatilho === 'ganho'} onClick={() => mudar({ gatilho: 'ganho', etapaId: null })}>Venda marcada como ganha</button>
        <button type="button" role="radio" aria-checked={c.gatilho === 'etapa'} onClick={() => mudar({ gatilho: 'etapa' })}>Oportunidade chega numa etapa</button>
      </div>
      {c.gatilho === 'etapa' && (
        <Campo id="pv-etapa" rotulo="Etapa">
          <select id="pv-etapa" className="entrada" value={c.etapaId ?? ''} onChange={(e) => mudar({ etapaId: e.target.value || null })}>
            <option value="">Escolha…</option>
            {funis.map((f) => (
              <optgroup key={f.id} label={f.nome}>
                {f.etapas.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
              </optgroup>
            ))}
          </select>
        </Campo>
      )}
      <Campo id="pv-link" rotulo="Link de avaliação no Google (opcional)" dica='No Perfil da Empresa no Google: “Pedir avaliações” → copiar o link. Use {{link_avaliacao}} na mensagem.'>
        <input id="pv-link" className="entrada" type="url" placeholder="https://g.page/r/…/review" value={c.linkAvaliacao ?? ''}
          onChange={(e) => mudar({ linkAvaliacao: e.target.value || null })} />
      </Campo>
    </>
  );
}

function EditorJanela({ janela, mudar, nota }: { janela: Janela | null; mudar: (j: Janela | null) => void; nota?: string | undefined }) {
  return (
    <>
      <Caixa marcado={Boolean(janela)} mudar={(v) => mudar(v ? { dias: [1, 2, 3, 4, 5], inicio: '09:00', fim: '19:00' } : null)}>
        Só enviar em certos dias e horários
      </Caixa>
      {janela && (
        <div className="janela-envio">
          <div className="chips-escolha">
            {DIAS.map((d, i) => (
              <button key={d} type="button" aria-pressed={janela.dias.includes(i)}
                onClick={() => mudar({ ...janela, dias: janela.dias.includes(i) ? janela.dias.filter((x) => x !== i) : [...janela.dias, i].sort() })}>{d}</button>
            ))}
          </div>
          <span className="horas">
            das <input type="time" className="entrada" value={janela.inicio} aria-label="Início" onChange={(e) => mudar({ ...janela, inicio: e.target.value })} />
            às <input type="time" className="entrada" value={janela.fim} aria-label="Fim" onChange={(e) => mudar({ ...janela, fim: e.target.value })} />
          </span>
          <small className="mudo">Fora disso, a mensagem espera o próximo horário permitido.{nota ? ` ${nota}` : ''}</small>
        </div>
      )}
    </>
  );
}

// ─────────────────────────── Mensagens (passos) ───────────────────────────

type Unidade = 'min' | 'h' | 'd';
const FATOR: Record<Unidade, number> = { min: 1, h: 60, d: 1440 };
const separar = (m: number): [number, Unidade] => (m && m % 1440 === 0 ? [m / 1440, 'd'] : m && m % 60 === 0 ? [m / 60, 'h'] : [m, 'min']);

function EditorPassos({ tipo, passos, setPassos, unica }: { tipo: TipoAutomacao; passos: Passo[]; setPassos: (p: Passo[]) => void; unica: boolean }) {
  const { sessao } = useApoio();
  const refs = useRef<(HTMLTextAreaElement | null)[]>([]);
  const sentido = infoTipo(tipo).unidadeTempo;
  const variaveis = [...VARIAVEIS, ...VARIAVEIS_AUTOMACAO[tipo]];
  const mudar = (i: number, p: Partial<Passo>) => setPassos(passos.map((x, j) => (j === i ? { ...x, ...p } : x)));

  function inserir(i: number, chave: string) {
    const el = refs.current[i];
    const atual = passos[i]!.texto;
    const pos = el ? el.selectionStart : atual.length;
    mudar(i, { texto: `${atual.slice(0, pos)}{{${chave}}}${atual.slice(pos)}` });
  }

  const exemplo = (t: string) => aplicarVariaveis(
    t.replace(/\{\{\s*data\s*\}\}/g, '25/12').replace(/\{\{\s*hora\s*\}\}/g, '14:30').replace(/\{\{\s*dia_semana\s*\}\}/g, 'quinta-feira')
      .replace(/\{\{\s*agendamento\s*\}\}/g, 'consulta').replace(/\{\{\s*link_avaliacao\s*\}\}/g, 'https://g.page/r/…'),
    { nomeContato: 'Maria Silva', atendente: sessao.usuario.nome, empresa: sessao.marca.nome ?? sessao.empresa.nome });

  return (
    <div className="passos">
      {passos.map((p, i) => {
        const [valor, unidade] = separar(p.minutos);
        return (
          <div key={i} className="passo">
            <div className="passo-topo">
              {!unica && <span className="numero-passo">{i + 1}</span>}
              <span className="tempo-passo">
                <input type="number" className="entrada entrada-curta" min={0} value={valor} aria-label="Tempo"
                  onChange={(e) => mudar(i, { minutos: Math.max(0, Math.round(Number(e.target.value) || 0)) * FATOR[unidade] })} />
                <select className="entrada" value={unidade} aria-label="Unidade" onChange={(e) => mudar(i, { minutos: valor * FATOR[e.target.value as Unidade] })}>
                  <option value="min">minutos</option><option value="h">horas</option><option value="d">dias</option>
                </select>
                <span className="mudo">
                  {sentido === 'antes' ? 'antes do agendamento'
                    : tipo === 'follow_up' ? 'depois da última mensagem da equipe'
                      : tipo === 'pos_venda' ? 'depois do gatilho'
                        : 'depois da mensagem do lead (0 = na hora)'}
                </span>
              </span>
              {!unica && passos.length > 1 && (
                <button type="button" className="btn btn-pequeno btn-fantasma texto-perigo" onClick={() => setPassos(passos.filter((_, j) => j !== i))}>Tirar</button>
              )}
            </div>
            <textarea ref={(el) => { refs.current[i] = el; }} className="entrada" rows={4} maxLength={4000} required value={p.texto}
              aria-label={`Mensagem ${i + 1}`} onChange={(e) => mudar(i, { texto: e.target.value })} />
            <div className="variaveis">
              {variaveis.map((v) => (
                <button key={v.chave} type="button" className="chip-variavel" title={v.descricao} onClick={() => inserir(i, v.chave)}>{`{{${v.chave}}}`}</button>
              ))}
            </div>
            {p.texto.trim() && <div className="previa-passo"><span className="mudo">Como chega:</span><p>{exemplo(p.texto)}</p></div>}
          </div>
        );
      })}
      {!unica && passos.length < 10 && (
        <button type="button" className="btn btn-pequeno" onClick={() => {
          const ultimo = passos[passos.length - 1]!;
          setPassos([...passos, { minutos: sentido === 'antes' ? Math.max(5, Math.round(ultimo.minutos / 2)) : ultimo.minutos + 1440, texto: '' }]);
        }}>+ Adicionar mensagem</button>
      )}
    </div>
  );
}

// ─────────────────────────── Histórico ───────────────────────────

const ESTADO: Record<ExecucaoAutomacaoDTO['estado'], [string, string]> = {
  ativa: ['Em andamento', 'selo-aberto'], concluida: ['Concluída', 'selo-ganho'], parada: ['Parada', 'selo-aguardando'],
};

function Historico({ automacao, fechar }: { automacao: AutomacaoDTO; fechar: () => void }) {
  const carga = useCarga(() => api.get<ExecucaoAutomacaoDTO[]>(`/api/automacoes/${automacao.id}/execucoes`), [automacao.id]);
  return (
    <Modal titulo={`Histórico: ${automacao.nome}`} fechar={fechar} descricao="Os últimos 100 disparos: para quem foi, o que já saiu e por que parou.">
      {carga.erro ? <Falha erro={carga.erro} tentar={() => void carga.recarregar()} /> : !carga.dados ? <Carregando /> : carga.dados.length === 0 ? (
        <p className="mudo">Nenhum disparo ainda.{automacao.ativa ? '' : ' A automação está desligada.'}</p>
      ) : (
        <div className="rolagem-tabela">
          <table className="tabela tabela-compacta">
            <thead><tr><th>Contato</th><th>Início</th><th>Situação</th><th className="num">Enviadas</th><th>Próxima</th></tr></thead>
            <tbody>
              {carga.dados.map((x) => (
                <tr key={x.id}>
                  <td>{x.conversaId
                    ? <button className="link-contato" onClick={() => { fechar(); navegar(`/caixa?c=${x.conversaId}`); }}>{x.contato}</button>
                    : x.contato}</td>
                  <td>{dataHora(x.iniciadaEm)}</td>
                  <td>
                    <span className={`selo ${ESTADO[x.estado][1]}`}>{ESTADO[x.estado][0]}</span>
                    {x.motivoParada && <div className="mudo" style={{ fontSize: 12 }}>{x.motivoParada}</div>}
                  </td>
                  <td className="num">{x.enviadas}</td>
                  <td>{x.proximaEm ? dataHora(x.proximaEm) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="rodape-modal"><button className="btn" onClick={fechar}>Fechar</button></div>
    </Modal>
  );
}
