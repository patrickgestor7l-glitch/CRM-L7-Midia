/**
 * Painel de anúncios do Meta, em duas visões:
 *
 *  - CLIENTE (padrão): relatório limpo e direto — quanto foi investido, quanto
 *    entregou (alcance, cliques, conversas/leads, seguidores) e quanto custou
 *    cada resultado, mais os melhores criativos com o vídeo para assistir.
 *    Sem comparações em vermelho nem "diagnóstico": isso é trabalho da agência.
 *  - AGÊNCIA (acesso de suporte ou operador): tudo do cliente + a análise —
 *    variação contra o período anterior, leituras automáticas, caminho do
 *    anúncio à venda, público, plataformas e selos por campanha. O servidor
 *    decide a visão; a agência pode alternar para "ver como o cliente vê".
 *
 * Só administração/supervisão (valores financeiros — F-05).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AnunciosMetaDTO, CriativoAnuncioDTO, GrupoWhatsAppDTO, MetricasAnuncioDTO, RelatorioAnunciosDTO } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { definirParametro, navegar, useLocal } from '../lib/navegacao.ts';
import { tempoRelativo } from '../lib/formato.ts';
import { Carregando, Falha, Modal, useAviso } from '../componentes/base.tsx';
import { useApoio } from '../componentes/contexto.tsx';
import { PRESETS, dataCurta, intervalo, type Preset } from './Resultados.tsx';

type Moeda = (cents: number | null | undefined, curto?: boolean) => string;
const inteiro = (n: number) => Math.round(n).toLocaleString('pt-BR');
const compacto = (n: number) => (n >= 10_000 ? new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 }).format(n) : inteiro(n));
const pct = (v: number | null, casas = 1) => (v == null ? '—' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: casas })}%`);
const div = (a: number, b: number) => (b ? a / b : null);

/** Resultado principal do anúncio: conversa no WhatsApp; se a conta não usa, lead; senão compra. */
function resultado(m: MetricasAnuncioDTO): number {
  return m.conversas || m.leadsMeta || m.comprasMeta;
}
function nomeDoResultado(m: MetricasAnuncioDTO): { um: string; varios: string } {
  if (m.conversas || (!m.leadsMeta && !m.comprasMeta)) return { um: 'conversa', varios: 'conversas' };
  return m.leadsMeta ? { um: 'lead', varios: 'leads' } : { um: 'compra', varios: 'compras' };
}
function variacao(atual: number | null, anterior: number | null): number | null {
  if (atual == null || anterior == null || anterior === 0) return null;
  return Math.round(((atual - anterior) / anterior) * 1000) / 10;
}

export function Anuncios() {
  const { busca } = useLocal();
  const { sessao } = useApoio();
  const preset = (PRESETS.some((p) => p.valor === busca.get('p')) ? busca.get('p') : '30') as Preset;
  const [padraoDe, padraoAte] = intervalo(preset === 'personalizado' ? '30' : preset);
  const de = preset === 'personalizado' ? busca.get('de') ?? padraoDe : padraoDe;
  const ate = preset === 'personalizado' ? busca.get('ate') ?? padraoAte : padraoAte;
  const comoCliente = busca.get('como') === 'cliente';
  const carga = useCarga(() => api.get<AnunciosMetaDTO>(`/api/anuncios?de=${de}&ate=${ate}${comoCliente ? '&como=cliente' : ''}`), [de, ate, comoCliente]);
  const ehAgencia = Boolean(sessao.suporte || sessao.operador);
  const naoConectado = carga.erro instanceof ErroApi && carga.erro.status === 409;
  const [relatorio, setRelatorio] = useState(false);

  return (
    <div className="pagina anuncios-v2">
      <div className="barra-anuncios">
        <div className="abas" role="tablist" aria-label="Período">
          {PRESETS.map((p) => (
            <button key={p.valor} role="tab" aria-selected={p.valor === preset}
              onClick={() => { definirParametro('p', p.valor === '30' ? null : p.valor); if (p.valor === 'personalizado') { definirParametro('de', de); definirParametro('ate', ate); } }}>
              {p.rotulo}
            </button>
          ))}
        </div>
        {preset === 'personalizado' && (
          <span className="datas">
            <input type="date" className="entrada" aria-label="De" value={de} max={ate} onChange={(e) => e.target.value && definirParametro('de', e.target.value)} />
            <span className="mudo">até</span>
            <input type="date" className="entrada" aria-label="Até" value={ate} min={de} onChange={(e) => e.target.value && definirParametro('ate', e.target.value)} />
          </span>
        )}
        {ehAgencia && !naoConectado && (
          <button type="button" className="btn btn-primario btn-relatorio" onClick={() => setRelatorio(true)}>Relatório semanal</button>
        )}
        {ehAgencia && (
          <div className="segmentado alterna-visao" role="radiogroup" aria-label="Visão do painel">
            <button type="button" role="radio" aria-checked={!comoCliente} onClick={() => definirParametro('como', null)}>Análise da agência</button>
            <button type="button" role="radio" aria-checked={comoCliente} onClick={() => definirParametro('como', 'cliente')}>Como o cliente vê</button>
          </div>
        )}
      </div>

      {naoConectado ? (
        <div className="cartao-secao vazio-anuncios">
          <h2>Conecte a conta de anúncios</h2>
          <p className="mudo">Para ver o resultado dos anúncios do Facebook e do Instagram, ligue a conta de anúncios do Meta.
            Leva 2 minutos e o CRM só <strong>lê</strong> os números.</p>
          <button className="btn btn-primario" onClick={() => navegar('/configuracoes#anuncios')}>Conectar em Configurações</button>
        </div>
      ) : carga.erro && !carga.dados ? <Falha erro={carga.erro} tentar={() => void carga.recarregar()} />
        : !carga.dados ? <Carregando linhas={6} />
          : <Painel p={carga.dados} />}
      {relatorio && <RelatorioSemanal fechar={() => setRelatorio(false)} />}
    </div>
  );
}

// ─────────────────────────── Relatório semanal (agência) ───────────────────────────

/**
 * Relatório dos últimos 7 dias no formato que a L7 manda aos clientes. O texto
 * é editável; dá para copiar ou mandar direto no grupo do cliente (sai do
 * número de WhatsApp da agência). Só a agência vê.
 */
function RelatorioSemanal({ fechar }: { fechar: () => void }) {
  const avisar = useAviso();
  const carga = useCarga(() => api.get<RelatorioAnunciosDTO>('/api/anuncios/relatorio'), []);
  const [texto, setTexto] = useState<string | null>(null);
  const [escolhendo, setEscolhendo] = useState(false);
  const [confirmar, setConfirmar] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const r = carga.dados;
  useEffect(() => { if (r && texto == null) setTexto(r.texto); }, [r]);
  useEffect(() => setConfirmar(false), [texto]);

  async function copiar() {
    if (!texto) return;
    try {
      await navigator.clipboard.writeText(texto);
    } catch {
      // Navegador sem permissão de área de transferência: seleciona para Ctrl+C.
      const t = document.getElementById('texto-relatorio') as HTMLTextAreaElement | null;
      t?.select();
      document.execCommand('copy');
    }
    avisar('Relatório copiado');
  }

  async function enviar() {
    if (!texto?.trim() || !r?.grupo) return;
    if (!confirmar) { setConfirmar(true); return; }
    setEnviando(true); setErro(null);
    try {
      await api.post('/api/anuncios/relatorio/enviar', { texto });
      avisar(`Relatório enviado no grupo ${r.grupo.nome ?? ''}`.trim());
      fechar();
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Não foi possível enviar.');
      setConfirmar(false);
    } finally { setEnviando(false); }
  }

  return (
    <Modal titulo="Relatório semanal" fechar={fechar}
      descricao={r ? <>Últimos 7 dias: {dataCurta(r.de)} a {dataCurta(r.ate)}. Edite à vontade antes de copiar ou enviar.</> : 'Buscando os números no Meta…'}>
      <div className="relatorio-semanal">
        {carga.erro && !r ? <Falha erro={carga.erro} tentar={() => void carga.recarregar()} />
          : !r || texto == null ? <Carregando linhas={8} />
            : (
              <>
                <textarea id="texto-relatorio" className="entrada texto-relatorio" value={texto} onChange={(e) => setTexto(e.target.value)}
                  rows={18} maxLength={4000} spellCheck aria-label="Texto do relatório" />
                <div className="linha-relatorio mudo">
                  <span>{texto.length.toLocaleString('pt-BR')} / 4.000</span>
                  {texto !== r.texto && <button type="button" className="btn btn-fantasma btn-pequeno" onClick={() => setTexto(r.texto)}>Desfazer edições</button>}
                </div>

                <div className="grupo-relatorio">
                  <div>
                    <span className="rotulo-grupo">Grupo do cliente</span>
                    {r.grupo
                      ? <strong>{r.grupo.nome ?? r.grupo.jid}</strong>
                      : <span className="mudo">Nenhum grupo escolhido ainda</span>}
                    {r.ultimoEnvioEm && <small className="mudo"> · último envio {tempoRelativo(r.ultimoEnvioEm)}</small>}
                  </div>
                  <button type="button" className="btn btn-pequeno" onClick={() => setEscolhendo(true)}>{r.grupo ? 'Trocar grupo' : 'Escolher grupo'}</button>
                </div>
                {!r.envioDisponivel && r.motivoSemEnvio && <p className="aviso-relatorio">{r.motivoSemEnvio}</p>}
                {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}

                <div className="rodape-modal">
                  <button type="button" className="btn" onClick={fechar}>Fechar</button>
                  <button type="button" className="btn" onClick={() => void copiar()} disabled={!texto.trim()}>Copiar</button>
                  <button type="button" className={confirmar ? 'btn btn-sucesso' : 'btn btn-primario'} onClick={() => void enviar()}
                    disabled={enviando || !texto.trim() || !r.grupo || !r.envioDisponivel}
                    title={!r.grupo ? 'Escolha o grupo do cliente primeiro' : undefined}>
                    {enviando ? 'Enviando…' : confirmar ? `Confirmar envio em "${r.grupo?.nome ?? 'grupo'}"` : 'Enviar no grupo'}
                  </button>
                </div>
              </>
            )}
      </div>
      {escolhendo && r && (
        <EscolherGrupo atual={r.grupo?.jid ?? null} fechar={() => setEscolhendo(false)}
          aoSalvar={() => { setEscolhendo(false); void carga.recarregar(); }} />
      )}
    </Modal>
  );
}

function EscolherGrupo({ atual, fechar, aoSalvar }: { atual: string | null; fechar: () => void; aoSalvar: () => void }) {
  const avisar = useAviso();
  const grupos = useCarga(() => api.get<GrupoWhatsAppDTO[]>('/api/anuncios/relatorio/grupos'), []);
  const [busca, setBusca] = useState('');
  const [manual, setManual] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const termo = busca.trim().toLowerCase();
  const lista = (grupos.dados ?? []).filter((g) => !termo || g.nome.toLowerCase().includes(termo));

  async function salvar(jid: string | null, nome: string | null) {
    setSalvando(true); setErro(null);
    try {
      await api.post('/api/anuncios/relatorio/grupo', { jid, nome });
      avisar(jid ? 'Grupo do cliente salvo' : 'Grupo removido');
      aoSalvar();
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Não foi possível salvar.');
    } finally { setSalvando(false); }
  }

  return (
    <Modal titulo="Grupo do cliente" fechar={fechar}
      descricao="Grupos de que o número da agência participa. O relatório deste cliente vai sempre para o grupo escolhido.">
      <div className="escolher-grupo">
        {grupos.erro ? <p className="aviso-relatorio">{grupos.erro.message}</p>
          : !grupos.dados ? <Carregando linhas={4} />
            : (
              <>
                <input className="entrada" type="search" placeholder="Buscar grupo pelo nome" value={busca} onChange={(e) => setBusca(e.target.value)} autoFocus />
                <ul className="lista-grupos">
                  {lista.map((g) => (
                    <li key={g.id}>
                      <button type="button" disabled={salvando} aria-current={g.id === atual} onClick={() => void salvar(g.id, g.nome)}>
                        <span>{g.nome}</span>
                        {g.membros != null && <small className="mudo">{g.membros} participantes</small>}
                        {g.id === atual && <small className="selo-grupo">atual</small>}
                      </button>
                    </li>
                  ))}
                  {!lista.length && <li className="mudo vazio-grupos">Nenhum grupo encontrado.</li>}
                </ul>
              </>
            )}
        <details className="grupo-manual" open={Boolean(grupos.erro)}>
          <summary>Colar o identificador do grupo</summary>
          <form onSubmit={(e) => { e.preventDefault(); void salvar(manual.trim(), null); }}>
            <input className="entrada" placeholder="120363000000000000@g.us" value={manual} onChange={(e) => setManual(e.target.value)} />
            <button className="btn btn-pequeno" disabled={salvando || !manual.trim()}>Salvar</button>
          </form>
        </details>
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          {atual && <button type="button" className="btn btn-fantasma" disabled={salvando} onClick={() => void salvar(null, null)}>Remover grupo</button>}
          <button type="button" className="btn" onClick={fechar}>Fechar</button>
        </div>
      </div>
    </Modal>
  );
}

function Painel({ p }: { p: AnunciosMetaDTO }) {
  const fmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: p.conta.moeda });
  const fmtCurto = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: p.conta.moeda, maximumFractionDigits: 0 });
  const moeda: Moeda = (c, curto) => (c == null ? '—' : (curto ? fmtCurto : fmt).format(c / 100));
  const a = p.atual;
  const agencia = p.visao === 'agencia';
  const ant = agencia ? p.anterior : null;
  const res = resultado(a);
  const nome = nomeDoResultado(a);
  const custoRes = div(a.investimentoCents, res);
  const semGasto = a.investimentoCents === 0 && a.impressoes === 0;
  const dias = p.porDia.length;
  const delta = (x: number | null, y: number | null) => (ant ? variacao(x, y) : null);

  if (semGasto) {
    return (
      <>
        <Hero p={p} moeda={moeda} nome={nome} />
        <div className="cartao-secao vazio-anuncios"><p className="mudo">Nenhum anúncio rodou de {dataCurta(p.de)} a {dataCurta(p.ate)} nesta conta.</p></div>
      </>
    );
  }

  const serie = (f: (d: AnunciosMetaDTO['porDia'][number]) => number) => p.porDia.map(f);
  const tiles: TileProps[] = [
    { icone: 'resultado', rotulo: nome.varios[0]!.toUpperCase() + nome.varios.slice(1), valor: inteiro(res), serie: serie((d) => d.resultados),
      nota: 'iniciadas a partir dos anúncios', delta: delta(res, ant && resultado(ant)), destaque: true },
    { icone: 'custo', rotulo: `Custo por ${nome.um}`, valor: moeda(custoRes), nota: 'investimento ÷ resultados',
      delta: delta(custoRes, ant && div(ant.investimentoCents, resultado(ant))), menorMelhor: true, destaque: true },
    { icone: 'clique', rotulo: 'Cliques no link', valor: compacto(a.cliquesLink), serie: serie((d) => d.cliquesLink),
      nota: `${compacto(a.cliques)} cliques no total`, delta: delta(a.cliquesLink, ant?.cliquesLink ?? null) },
    { icone: 'ctr', rotulo: 'CTR', valor: pct(a.ctrPct, 2), nota: 'de quem viu, quantos clicaram', delta: delta(a.ctrPct, ant?.ctrPct ?? null) },
    { icone: 'olho', rotulo: 'Alcance', valor: compacto(a.alcance), nota: `${compacto(a.impressoes)} visualizações`, serie: serie((d) => d.impressoes),
      delta: delta(a.alcance, ant?.alcance ?? null) },
    { icone: 'cpm', rotulo: 'CPM', valor: moeda(a.cpmCents), nota: 'custo para aparecer 1.000 vezes', delta: delta(a.cpmCents, ant?.cpmCents ?? null), menorMelhor: true },
    { icone: 'moeda', rotulo: 'Custo por clique', valor: moeda(a.cpcCents), nota: 'por clique no link', delta: delta(a.cpcCents, ant?.cpcCents ?? null), menorMelhor: true },
  ];
  if (a.seguidores != null) tiles.push({ icone: 'seguidor', rotulo: 'Novos seguidores', valor: inteiro(a.seguidores), nota: 'no Instagram, vindos dos anúncios', delta: delta(a.seguidores, ant?.seguidores ?? null) });
  if (a.visitasPerfil != null) tiles.push({ icone: 'perfil', rotulo: 'Visitas ao perfil', valor: inteiro(a.visitasPerfil), nota: 'pessoas que abriram o perfil', delta: delta(a.visitasPerfil, ant?.visitasPerfil ?? null) });
  if (a.reproducoesVideo > 0) tiles.push({ icone: 'play', rotulo: 'Vídeos reproduzidos', valor: compacto(a.reproducoesVideo), nota: 'vezes que o vídeo começou', delta: delta(a.reproducoesVideo, ant?.reproducoesVideo ?? null) });
  if (agencia) tiles.push({ icone: 'freq', rotulo: 'Frequência', valor: a.frequencia == null ? '—' : a.frequencia.toLocaleString('pt-BR'), nota: 'vezes que cada pessoa viu', delta: delta(a.frequencia, ant?.frequencia ?? null), menorMelhor: true });

  return (
    <>
      <Hero p={p} moeda={moeda} nome={nome} />

      <div className="tiles-anuncios">
        {tiles.map((t) => <Tile key={t.rotulo} {...t} mostrarDelta={agencia} />)}
      </div>

      <Bloco titulo="Evolução no período" nota={`${dias} dias · passe o mouse para ver cada dia`}>
        <GraficoEvolucao p={p} moeda={moeda} nome={nome} />
      </Bloco>

      <Criativos p={p} moeda={moeda} nome={nome} />

      <Bloco titulo="Campanhas" nota="Ordenadas pelo investimento">
        <TabelaCampanhas p={p} moeda={moeda} custoMedio={custoRes} agencia={agencia} />
      </Bloco>

      {(agencia || p.crm.leadsAnuncio > 0) && <DoAnuncioAoCrm p={p} moeda={moeda} nome={nome} agencia={agencia} />}

      {agencia && ant && (
        <section className="analise-agencia" aria-label="Análise da agência">
          <header>
            <h2>Análise da agência</h2>
            <span className="selo-so-agencia">Só a agência vê esta parte</span>
          </header>
          <Leituras p={p} moeda={moeda} nome={nome} />
          <div className="grade-anuncios">
            <Bloco titulo="Quem responde aos anúncios" nota="Investimento por idade e gênero; à direita, custo por resultado">
              <Publico p={p} moeda={moeda} />
            </Bloco>
            <Bloco titulo="Onde os anúncios rodaram">
              <Plataformas p={p} moeda={moeda} />
            </Bloco>
          </div>
          <p className="nota-rodape">Variações (▲▼) contra os {dias} dias anteriores. No relatório do cliente elas não aparecem.</p>
        </section>
      )}

      <p className="nota-rodape">
        Números do Meta, como no Gerenciador de Anúncios (janela de atribuição padrão da conta).
        {p.crm.leadsAnuncio > 0 || agencia ? ' “Leads no CRM” conta só quem chegou com a identificação do anúncio no WhatsApp — o número real pode ser maior.' : ''}
      </p>
    </>
  );
}

// ─────────────────────────── Topo ───────────────────────────

function Hero({ p, moeda, nome }: { p: AnunciosMetaDTO; moeda: Moeda; nome: { um: string; varios: string } }) {
  const a = p.atual;
  const L = 300, A = 70;
  const max = Math.max(1, ...p.porDia.map((d) => d.investimentoCents));
  const pts = p.porDia.map((d, i) => [p.porDia.length > 1 ? (i / (p.porDia.length - 1)) * L : L / 2, A - 4 - (d.investimentoCents / max) * (A - 12)] as const);
  const linha = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return (
    <section className="hero-anuncios">
      <div className="hero-texto">
        <span className="hero-conta">{p.conta.nome}</span>
        <span className="hero-periodo">{dataCurta(p.de)} a {dataCurta(p.ate)} · atualizado {tempoRelativo(p.atualizadoEm)}</span>
        <span className="hero-rotulo">Investimento no período</span>
        <strong className="hero-valor num">{moeda(a.investimentoCents)}</strong>
        <div className="hero-chips">
          <span><b className="num">{compacto(a.alcance)}</b> pessoas alcançadas</span>
          <span><b className="num">{compacto(a.impressoes)}</b> visualizações</span>
          <span><b className="num">{inteiro(resultado(a))}</b> {nome.varios}</span>
        </div>
      </div>
      {p.porDia.length > 1 && (
        <svg className="hero-grafico" viewBox={`0 0 ${L} ${A}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="hero-area" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#fff" stopOpacity="0.45" /><stop offset="1" stopColor="#fff" stopOpacity="0" />
            </linearGradient>
          </defs>
          <polygon points={`0,${A} ${linha} ${L},${A}`} fill="url(#hero-area)" />
          <polyline points={linha} fill="none" stroke="#fff" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </svg>
      )}
    </section>
  );
}

type IconeNome = 'resultado' | 'custo' | 'clique' | 'ctr' | 'olho' | 'cpm' | 'moeda' | 'seguidor' | 'perfil' | 'play' | 'freq';
const ICONES: Record<IconeNome, ReactNode> = {
  resultado: <path d="M4 5h16v11H8l-4 4z" />,
  custo: <><circle cx="12" cy="12" r="8.5" /><path d="M14.5 9.2c-.6-.8-1.5-1.2-2.6-1.2-1.6 0-2.6.8-2.6 1.9 0 2.6 5.4 1.4 5.4 4.2 0 1.2-1.1 2-2.8 2-1.2 0-2.2-.5-2.8-1.3M12 6.5v1.5M12 16v1.5" /></>,
  clique: <><path d="M9 9l10 4-4 1.5L13.5 19z" /><path d="M5 3.5 6.2 6M3 8.5h2.6M8.5 3v2.5" /></>,
  ctr: <><path d="M4 19 19 4" /><circle cx="6.5" cy="6.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" /></>,
  olho: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></>,
  cpm: <><rect x="3.5" y="5" width="17" height="12" rx="2" /><path d="M8 20h8M12 17v3" /></>,
  moeda: <><ellipse cx="12" cy="7" rx="7" ry="3" /><path d="M5 7v5c0 1.7 3.1 3 7 3s7-1.3 7-3V7M5 12v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5" /></>,
  seguidor: <><circle cx="10" cy="8" r="3.5" /><path d="M3.5 19.5c.6-3.3 3.2-5 6.5-5s5.9 1.7 6.5 5M18.5 8v5M16 10.5h5" /></>,
  perfil: <><rect x="3.5" y="3.5" width="17" height="17" rx="5" /><circle cx="12" cy="12" r="3.8" /><circle cx="17" cy="7" r=".8" /></>,
  play: <><circle cx="12" cy="12" r="8.5" /><path d="m10 8.5 5.5 3.5-5.5 3.5z" /></>,
  freq: <><path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3" /><path d="M18 3v4h-4M6 21v-4h4" /></>,
};

interface TileProps {
  icone: IconeNome; rotulo: string; valor: string; nota: string; serie?: number[];
  delta?: number | null; menorMelhor?: boolean; destaque?: boolean; mostrarDelta?: boolean;
}

function Tile({ icone, rotulo, valor, nota, serie, delta, menorMelhor, destaque, mostrarDelta }: TileProps) {
  const bom = delta == null ? null : menorMelhor ? delta < 0 : delta > 0;
  return (
    <div className={`tile-anuncio${destaque ? ' tile-destaque' : ''}`}>
      <div className="tile-topo">
        <span className="tile-icone" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{ICONES[icone]}</svg>
        </span>
        <span className="tile-rotulo">{rotulo}</span>
        {mostrarDelta && delta != null && (
          <span className={`tile-delta num ${bom ? 'delta-bom' : 'delta-ruim'}`} title="em relação ao período anterior">
            {delta > 0 ? '▲' : delta < 0 ? '▼' : '='} {Math.abs(delta).toLocaleString('pt-BR')}%
          </span>
        )}
      </div>
      <strong className="tile-valor num">{valor}</strong>
      <span className="tile-nota">{nota}</span>
      {serie && serie.some((v) => v > 0) && <Faisca valores={serie} />}
    </div>
  );
}

function Faisca({ valores }: { valores: number[] }) {
  const L = 120, A = 28;
  const max = Math.max(1, ...valores);
  const pts = valores.map((v, i) => `${(valores.length > 1 ? (i / (valores.length - 1)) * L : L / 2).toFixed(1)},${(A - 2 - (v / max) * (A - 4)).toFixed(1)}`).join(' ');
  return (
    <svg className="faisca" viewBox={`0 0 ${L} ${A}`} preserveAspectRatio="none" aria-hidden="true">
      <polygon points={`0,${A} ${pts} ${L},${A}`} className="faisca-area" />
      <polyline points={pts} className="faisca-linha" fill="none" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Bloco({ titulo, nota, children, className }: { titulo: string; nota?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`cartao-secao bloco-anuncio-v2${className ? ` ${className}` : ''}`}>
      <header><h2>{titulo}</h2>{nota && <span className="mudo">{nota}</span>}</header>
      <div className="corpo">{children}</div>
    </section>
  );
}

// ─────────────────────────── Gráfico ───────────────────────────

function GraficoEvolucao({ p, moeda, nome }: { p: AnunciosMetaDTO; moeda: Moeda; nome: { um: string; varios: string } }) {
  const [foco, setFoco] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement | null>(null);
  const L = 800, A = 220, topo = 16, base = A - 26;
  const n = p.porDia.length;
  const maxInv = Math.max(1, ...p.porDia.map((d) => d.investimentoCents));
  const maxRes = Math.max(1, ...p.porDia.map((d) => d.resultados));
  const x = (i: number) => (n > 1 ? (i / (n - 1)) * L : L / 2);
  const yInv = (v: number) => base - (v / maxInv) * (base - topo);
  const yRes = (v: number) => base - (v / maxRes) * (base - topo);
  const ptsInv = p.porDia.map((d, i) => `${x(i).toFixed(1)},${yInv(d.investimentoCents).toFixed(1)}`).join(' ');
  const ptsRes = p.porDia.map((d, i) => `${x(i).toFixed(1)},${yRes(d.resultados).toFixed(1)}`).join(' ');
  const temRes = p.porDia.some((d) => d.resultados > 0);
  const d = foco != null ? p.porDia[foco] : null;

  function mover(e: React.PointerEvent<SVGSVGElement>) {
    const r = ref.current?.getBoundingClientRect();
    if (!r || !n) return;
    const i = Math.round(((e.clientX - r.left) / r.width) * (n - 1));
    setFoco(Math.max(0, Math.min(n - 1, i)));
  }
  const marcas = [0, Math.floor((n - 1) / 2), n - 1].filter((v, i, l) => l.indexOf(v) === i);

  return (
    <div className="evolucao">
      <div className="legenda-grafico">
        <span><i className="cor-inv" /> Investimento</span>
        {temRes && <span><i className="cor-res" /> {nome.varios[0]!.toUpperCase() + nome.varios.slice(1)}</span>}
      </div>
      <div className="evolucao-area">
        <svg ref={ref} className="grafico-evolucao" viewBox={`0 0 ${L} ${A}`} preserveAspectRatio="none" role="img"
          aria-label={`Investimento e ${nome.varios} por dia, de ${dataCurta(p.de)} a ${dataCurta(p.ate)}`}
          onPointerMove={mover} onPointerLeave={() => setFoco(null)}>
          <defs>
            <linearGradient id="evo-inv" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="var(--azul)" stopOpacity="0.32" /><stop offset="1" stopColor="var(--azul)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75, 1].map((f) => <line key={f} x1="0" x2={L} y1={base - f * (base - topo)} y2={base - f * (base - topo)} className="grade" />)}
          <line x1="0" x2={L} y1={base} y2={base} className="eixo" />
          <polygon points={`0,${base} ${ptsInv} ${L},${base}`} fill="url(#evo-inv)" />
          <polyline points={ptsInv} className="linha-inv" fill="none" vectorEffect="non-scaling-stroke" />
          {temRes && <polyline points={ptsRes} className="linha-res" fill="none" vectorEffect="non-scaling-stroke" />}
          {foco != null && <line x1={x(foco)} x2={x(foco)} y1={topo - 6} y2={base} className="guia" vectorEffect="non-scaling-stroke" />}
          {marcas.map((i) => (
            <text key={i} x={x(i)} y={A - 6} className="rotulo-eixo" textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>{dataCurta(p.porDia[i]!.dia)}</text>
          ))}
        </svg>
        {d && foco != null && (
          <div className="dica-grafico" style={{ left: `${(x(foco) / L) * 100}%` }}>
            <strong>{dataCurta(d.dia)}</strong>
            <span><i className="cor-inv" /> {moeda(d.investimentoCents)}</span>
            {temRes && <span><i className="cor-res" /> {inteiro(d.resultados)} {d.resultados === 1 ? nome.um : nome.varios}</span>}
            <span className="mudo">{inteiro(d.cliquesLink)} cliques</span>
          </div>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────── Criativos ───────────────────────────

const CRITERIO: Record<AnunciosMetaDTO['criterioCriativos'], string> = {
  custo_resultado: 'Ordenados pelo menor custo por resultado',
  ctr: 'Ordenados pela taxa de cliques',
  investimento: 'Ordenados pelo investimento',
};

function Criativos({ p, moeda, nome }: { p: AnunciosMetaDTO; moeda: Moeda; nome: { um: string; varios: string } }) {
  const [aberto, setAberto] = useState<number | null>(null);
  if (!p.criativos.length) return null;
  return (
    <Bloco titulo="Melhores criativos" nota={`${CRITERIO[p.criterioCriativos]} · clique para ver`} className="bloco-criativos">
      <div className="galeria-criativos">
        {p.criativos.map((c, i) => {
          const r = resultado(c.metricas);
          return (
            <button key={c.id} type="button" className="cartao-criativo" onClick={() => setAberto(i)} aria-label={`Ver o criativo ${c.nome}`}>
              <span className="criativo-midia">
                {c.imagemUrl ? <img src={c.imagemUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="criativo-sem-imagem">Sem prévia</span>}
                <span className="criativo-rank">#{i + 1}</span>
                {c.tipo === 'video' && <span className="criativo-play" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22"><path d="M8 5.5v13l11-6.5z" fill="currentColor" /></svg></span>}
                {c.tipo === 'carrossel' && <span className="criativo-tipo">Carrossel</span>}
              </span>
              <span className="criativo-info">
                <span className="criativo-nome" title={c.nome}>{c.nome}</span>
                <span className="criativo-campanha mudo" title={c.campanha}>{c.campanha}</span>
                <span className="criativo-numeros">
                  <span><b className="num">{inteiro(r)}</b><small>{r === 1 ? nome.um : nome.varios}</small></span>
                  <span><b className="num">{r ? moeda(Math.round(c.metricas.investimentoCents / r)) : '—'}</b><small>por {nome.um}</small></span>
                  <span><b className="num">{pct(c.metricas.ctrPct, 2)}</b><small>CTR</small></span>
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {aberto != null && (
        <VisualizadorCriativo lista={p.criativos} indice={aberto} mudar={setAberto} fechar={() => setAberto(null)} moeda={moeda} nome={nome} />
      )}
    </Bloco>
  );
}

function VisualizadorCriativo({ lista, indice, mudar, fechar, moeda, nome }: {
  lista: CriativoAnuncioDTO[]; indice: number; mudar: (i: number) => void; fechar: () => void; moeda: Moeda; nome: { um: string; varios: string };
}) {
  const c = lista[indice]!;
  const m = c.metricas;
  const r = resultado(m);
  const [falhou, setFalhou] = useState(false);
  useEffect(() => setFalhou(false), [c.id]);
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (e.key === 'Escape') fechar();
      else if (e.key === 'ArrowRight' && indice < lista.length - 1) mudar(indice + 1);
      else if (e.key === 'ArrowLeft' && indice > 0) mudar(indice - 1);
    };
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  }, [indice, lista.length]);
  const numeros = useMemo(() => [
    ['Investido', moeda(m.investimentoCents)],
    [nome.varios[0]!.toUpperCase() + nome.varios.slice(1), inteiro(r)],
    [`Custo por ${nome.um}`, r ? moeda(Math.round(m.investimentoCents / r)) : '—'],
    ['Alcance', compacto(m.alcance)],
    ['Cliques no link', compacto(m.cliquesLink)],
    ['CTR', pct(m.ctrPct, 2)],
    ['CPM', moeda(m.cpmCents)],
    ...(m.reproducoesVideo ? [['Vídeo reproduzido', compacto(m.reproducoesVideo)]] : []),
  ], [c.id]);

  return (
    <div className="fundo-visualizador" onMouseDown={(e) => e.target === e.currentTarget && fechar()} role="dialog" aria-modal="true" aria-label={`Criativo: ${c.nome}`}>
      <div className="visualizador-criativo">
        <div className="visualizador-midia">
          {c.tipo === 'video' && c.videoUrl && !falhou ? (
            <video key={c.id} src={c.videoUrl} poster={c.imagemUrl ?? undefined} controls autoPlay playsInline onError={() => setFalhou(true)} />
          ) : c.tipo === 'video' && c.previaUrl ? (
            // Prévia oficial do Meta: toca o vídeo mesmo sem o arquivo liberado.
            <iframe key={c.id} className="previa-meta" src={c.previaUrl} title={`Prévia do anúncio ${c.nome}`}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen" referrerPolicy="no-referrer" />
          ) : c.imagemUrl ? (
            <img src={c.imagemUrl} alt={c.titulo ?? c.nome} referrerPolicy="no-referrer" />
          ) : <span className="criativo-sem-imagem">Sem prévia disponível</span>}
          {c.tipo === 'video' && (!c.videoUrl || falhou) && !c.previaUrl && (
            <div className="aviso-video">
              O Meta não liberou o arquivo do vídeo para tocar aqui.
              {c.linkPublicacao && <> <a href={c.linkPublicacao} target="_blank" rel="noopener noreferrer">Assistir na publicação ↗</a></>}
            </div>
          )}
          {indice > 0 && <button type="button" className="seta-visualizador seta-esq" onClick={() => mudar(indice - 1)} aria-label="Criativo anterior">‹</button>}
          {indice < lista.length - 1 && <button type="button" className="seta-visualizador seta-dir" onClick={() => mudar(indice + 1)} aria-label="Próximo criativo">›</button>}
        </div>
        <aside className="visualizador-lado">
          <div className="visualizador-topo">
            <span className="criativo-rank estatico">#{indice + 1}</span>
            <button type="button" className="fechar-visualizador" onClick={fechar} aria-label="Fechar">×</button>
          </div>
          <h3>{c.nome}</h3>
          <p className="mudo">{c.campanha}</p>
          <dl className="visualizador-numeros">
            {numeros.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="num">{v}</dd></div>)}
          </dl>
          {(c.titulo || c.texto) && (
            <div className="visualizador-texto">
              {c.titulo && <strong>{c.titulo}</strong>}
              {c.texto && <p>{c.texto}</p>}
            </div>
          )}
          {c.linkPublicacao && <a className="btn btn-pequeno" href={c.linkPublicacao} target="_blank" rel="noopener noreferrer">Abrir a publicação ↗</a>}
        </aside>
      </div>
    </div>
  );
}

// ─────────────────────────── Campanhas e CRM ───────────────────────────

const STATUS: Record<string, [string, string]> = {
  ACTIVE: ['Ativa', 'ativa'], PAUSED: ['Pausada', 'pausada'], CAMPAIGN_PAUSED: ['Pausada', 'pausada'],
  ARCHIVED: ['Arquivada', 'pausada'], DELETED: ['Apagada', 'pausada'], WITH_ISSUES: ['Com problema', 'problema'],
  IN_PROCESS: ['Em análise', 'pausada'], DISAPPROVED: ['Reprovada', 'problema'],
};

function TabelaCampanhas({ p, moeda, custoMedio, agencia }: { p: AnunciosMetaDTO; moeda: Moeda; custoMedio: number | null; agencia: boolean }) {
  if (!p.campanhas.length) return <p className="mudo">Nenhuma campanha com entrega neste período.</p>;
  const maxInv = Math.max(1, ...p.campanhas.map((c) => c.investimentoCents));
  return (
    <div className="rolagem-tabela">
      <table className="tabela tabela-resultado tabela-campanhas">
        <thead>
          <tr><th>Campanha</th><th className="num">Investido</th><th className="num">Resultados</th><th className="num">Custo/resultado</th>
            <th className="num">Cliques</th><th className="num">CTR</th><th className="num">CPM</th>
            {agencia && <><th className="num">Frequência</th><th>Leitura</th></>}</tr>
        </thead>
        <tbody>
          {p.campanhas.map((c) => {
            const r = resultado(c);
            const custo = r ? Math.round(c.investimentoCents / r) : null;
            const st = c.status ? STATUS[c.status] : undefined;
            let selo: [string, string] | null = null;
            if (agencia) {
              if (!r && c.investimentoCents > 0) selo = ['Sem resultado', 'ruim'];
              else if (custo != null && custoMedio != null && custo <= custoMedio * 0.8) selo = ['Custo abaixo da média', 'bom'];
              else if (custo != null && custoMedio != null && custo >= custoMedio * 1.3) selo = ['Custo acima da média', 'ruim'];
              else if ((c.frequencia ?? 0) >= 3) selo = ['Público cansando', 'ruim'];
              else if (c.ctrPct != null && c.ctrPct < 0.7 && c.impressoes > 2000) selo = ['Poucos cliques', 'ruim'];
            }
            return (
              <tr key={c.id}>
                <td>
                  <span className="nome-campanha">
                    {st && <i className={`ponto-status ponto-${st[1]}`} title={st[0]} />}
                    {c.nome}
                  </span>
                  <span className="barra-linha" aria-hidden="true"><span style={{ width: `${(c.investimentoCents / maxInv) * 100}%` }} /></span>
                </td>
                <td className="num">{moeda(c.investimentoCents)}</td>
                <td className="num">{inteiro(r)}</td>
                <td className="num"><strong>{moeda(custo)}</strong></td>
                <td className="num">{compacto(c.cliquesLink)}</td>
                <td className="num">{pct(c.ctrPct, 2)}</td>
                <td className="num">{moeda(c.cpmCents)}</td>
                {agencia && <>
                  <td className="num">{c.frequencia == null ? '—' : c.frequencia.toLocaleString('pt-BR')}</td>
                  <td>{selo && <span className={`selo-leitura selo-leitura-${selo[1]}`}>{selo[0]}</span>}</td>
                </>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DoAnuncioAoCrm({ p, moeda, nome, agencia }: { p: AnunciosMetaDTO; moeda: Moeda; nome: { um: string; varios: string }; agencia: boolean }) {
  const a = p.atual;
  const roas = div(p.crm.receitaAnuncioCents, a.investimentoCents);
  if (!agencia) {
    // Cliente: só o que é conquista (aparece quando há lead identificado).
    return (
      <Bloco titulo="Dos anúncios para o seu atendimento">
        <div className="crm-conquistas">
          <div><strong className="num">{inteiro(p.crm.leadsAnuncio)}</strong><span>leads chegaram ao CRM pelos anúncios</span></div>
          {p.crm.vendasAnuncio > 0 && <div><strong className="num">{inteiro(p.crm.vendasAnuncio)}</strong><span>vendas fechadas com eles</span></div>}
          {p.crm.receitaAnuncioCents > 0 && <div><strong className="num">{moeda(p.crm.receitaAnuncioCents, true)}</strong><span>em vendas</span></div>}
        </div>
      </Bloco>
    );
  }
  return (
    <Bloco titulo="Do anúncio à venda" nota="Cada etapa mostra quantos passaram para a seguinte">
      <div className="grade-crm">
        <Caminho etapas={[
          { nome: 'Viram o anúncio', valor: a.impressoes, extra: `${compacto(a.alcance)} pessoas` },
          { nome: 'Clicaram', valor: a.cliquesLink },
          { nome: `${nome.varios[0]!.toUpperCase()}${nome.varios.slice(1)} (Meta)`, valor: resultado(a) },
          { nome: 'Leads no CRM', valor: p.crm.leadsAnuncio, extra: 'identificados como de anúncio' },
          { nome: 'Vendas', valor: p.crm.vendasAnuncio },
        ]} />
        <div className="crm-conquistas vertical">
          <div><strong className="num">{moeda(div(a.investimentoCents, p.crm.leadsAnuncio))}</strong><span>custo por lead no CRM</span></div>
          <div><strong className="num">{roas == null ? '—' : `${roas.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}x`}</strong>
            <span>{p.crm.vendasAnuncio ? `retorno: ${moeda(p.crm.receitaAnuncioCents, true)} em ${p.crm.vendasAnuncio} venda(s)` : 'retorno em vendas (nenhuma no período)'}</span></div>
        </div>
      </div>
    </Bloco>
  );
}

// ─────────────────────────── Só da agência ───────────────────────────

/** Até 4 leituras automáticas: o que mudou e onde mexer. */
function Leituras({ p, moeda, nome }: { p: AnunciosMetaDTO; moeda: Moeda; nome: { um: string; varios: string } }) {
  const ant = p.anterior!;
  const custoRes = div(p.atual.investimentoCents, resultado(p.atual));
  const itens: { tom: 'bom' | 'alerta' | 'info'; texto: ReactNode }[] = [];
  const v = variacao(custoRes, div(ant.investimentoCents, resultado(ant)));
  if (v != null && Math.abs(v) >= 15) {
    itens.push(v < 0
      ? { tom: 'bom', texto: <>O custo por {nome.um} <strong>caiu {Math.abs(v).toLocaleString('pt-BR')}%</strong> em relação ao período anterior.</> }
      : { tom: 'alerta', texto: <>O custo por {nome.um} <strong>subiu {v.toLocaleString('pt-BR')}%</strong> em relação ao período anterior.</> });
  }
  if ((p.atual.frequencia ?? 0) >= 3) {
    itens.push({ tom: 'alerta', texto: <>Cada pessoa viu os anúncios <strong>{p.atual.frequencia!.toLocaleString('pt-BR')} vezes</strong> em média: o público pode estar cansando. Vale renovar os criativos ou ampliar o público.</> });
  }
  const comResultado = p.campanhas.filter((c) => resultado(c) > 0 && c.investimentoCents > 0);
  if (comResultado.length >= 2) {
    const melhor = [...comResultado].sort((x, y) => x.investimentoCents / resultado(x) - y.investimentoCents / resultado(y))[0]!;
    itens.push({ tom: 'bom', texto: <>Menor custo por {nome.um}: <strong>{melhor.nome}</strong> ({moeda(Math.round(melhor.investimentoCents / resultado(melhor)))}). Candidata a receber mais verba.</> });
  }
  const parada = p.campanhas.find((c) => c.investimentoCents >= Math.max(2000, p.atual.investimentoCents * 0.1) && resultado(c) === 0);
  if (parada) itens.push({ tom: 'alerta', texto: <><strong>{parada.nome}</strong> gastou {moeda(parada.investimentoCents)} sem nenhum resultado.</> });
  if (p.crm.leadsAnuncio === 0 && resultado(p.atual) > 0) {
    itens.push({ tom: 'info', texto: <>O Meta registrou {nome.varios}, mas nenhum lead chegou ao CRM com a identificação do anúncio. Confira se os anúncios levam para o WhatsApp conectado.</> });
  }
  if (!itens.length) return null;
  return (
    <ul className="leituras" aria-label="Leituras do período">
      {itens.slice(0, 4).map((i, n) => <li key={n} className={`leitura leitura-${i.tom}`}>{i.texto}</li>)}
    </ul>
  );
}

function Caminho({ etapas }: { etapas: { nome: string; valor: number; extra?: string }[] }) {
  const max = Math.max(1, etapas[0]!.valor);
  return (
    <ol className="caminho">
      {etapas.map((e, i) => {
        const prox = etapas[i + 1];
        const taxa = prox && e.valor ? (prox.valor / e.valor) * 100 : null;
        const largura = e.valor ? Math.max(2, Math.sqrt(e.valor / max) * 100) : 0;
        return (
          <li key={e.nome}>
            <div className="caminho-linha">
              <span className="caminho-nome">{e.nome}{e.extra && <small className="mudo"> · {e.extra}</small>}</span>
              <strong className="num">{inteiro(e.valor)}</strong>
            </div>
            <span className="caminho-barra" aria-hidden="true"><span style={{ width: `${largura}%`, opacity: 1 - i * 0.14 }} /></span>
            {taxa != null && <span className="caminho-taxa num">↓ {pct(taxa, taxa < 1 ? 2 : 1)}</span>}
          </li>
        );
      })}
    </ol>
  );
}

function Publico({ p, moeda }: { p: AnunciosMetaDTO; moeda: Moeda }) {
  if (!p.publico.length) return <p className="mudo">Sem dados de público neste período.</p>;
  const idades = [...new Set(p.publico.map((x) => x.idade))].sort();
  const max = Math.max(1, ...idades.map((i) => p.publico.filter((x) => x.idade === i).reduce((s, x) => s + x.investimentoCents, 0)));
  const total = p.publico.reduce((s, x) => s + x.investimentoCents, 0) || 1;
  const porGenero = (g: string) => p.publico.filter((x) => x.genero === g).reduce((s, x) => s + x.investimentoCents, 0);
  return (
    <>
      <div className="generos">
        <span><i className="cor-fem" /> Mulheres {pct((porGenero('feminino') / total) * 100, 0)}</span>
        <span><i className="cor-masc" /> Homens {pct((porGenero('masculino') / total) * 100, 0)}</span>
        {porGenero('outro') > 0 && <span><i className="cor-outro" /> Não informado {pct((porGenero('outro') / total) * 100, 0)}</span>}
      </div>
      <div className="linhas-publico">
        {idades.map((idade) => {
          const linhas = p.publico.filter((x) => x.idade === idade);
          const inv = linhas.reduce((s, x) => s + x.investimentoCents, 0);
          const res = linhas.reduce((s, x) => s + x.resultados, 0);
          return (
            <div key={idade} className="linha-publico">
              <span className="num">{idade}</span>
              <span className="barra-empilhada" aria-hidden="true">
                {(['feminino', 'masculino', 'outro'] as const).map((g) => {
                  const v = linhas.filter((x) => x.genero === g).reduce((s, x) => s + x.investimentoCents, 0);
                  return v ? <span key={g} className={`seg-${g}`} style={{ width: `${(v / max) * 100}%` }} /> : null;
                })}
              </span>
              <span className="num mudo" title="custo por resultado nessa idade">{res ? moeda(Math.round(inv / res)) : '—'}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}

const PLATAFORMA: Record<string, string> = {
  instagram: 'Instagram', facebook: 'Facebook', messenger: 'Messenger', audience_network: 'Audience Network', threads: 'Threads', whatsapp: 'WhatsApp',
};

function Plataformas({ p, moeda }: { p: AnunciosMetaDTO; moeda: Moeda }) {
  if (!p.plataformas.length) return <p className="mudo">Sem dados neste período.</p>;
  const total = p.plataformas.reduce((s, x) => s + x.investimentoCents, 0) || 1;
  return (
    <ul className="lista-plataformas">
      {p.plataformas.map((x) => (
        <li key={x.plataforma}>
          <span className="nome">{PLATAFORMA[x.plataforma] ?? x.plataforma}</span>
          <span className="barra-linha" aria-hidden="true"><span style={{ width: `${(x.investimentoCents / total) * 100}%` }} /></span>
          <span className="num">{pct((x.investimentoCents / total) * 100, 0)}</span>
          <span className="num mudo" title="custo por resultado">{x.resultados ? moeda(Math.round(x.investimentoCents / x.resultados)) : '—'}</span>
        </li>
      ))}
    </ul>
  );
}
