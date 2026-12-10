/**
 * Painel de anúncios do Meta. Pergunta-guia: "o dinheiro dos anúncios está
 * virando conversa e venda?". Por isso o topo mostra só 4 números (quanto
 * entrou, quanto custou cada conversa, cada lead e quanto voltou em venda),
 * depois o caminho do anúncio até a venda e, por fim, onde mexer
 * (campanhas, público, plataformas). Métricas de mídia (CPM, CTR, frequência)
 * ficam em segundo plano, como diagnóstico.
 * Só administração/supervisão (valores financeiros — F-05).
 */
import type { ReactNode } from 'react';
import type { AnunciosMetaDTO, MetricasAnuncioDTO } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { definirParametro, navegar, useLocal } from '../lib/navegacao.ts';
import { tempoRelativo } from '../lib/formato.ts';
import { Carregando, Falha } from '../componentes/base.tsx';
import { PRESETS, dataCurta, intervalo, type Preset } from './Resultados.tsx';

type Moeda = (cents: number | null | undefined, curto?: boolean) => string;
const inteiro = (n: number) => Math.round(n).toLocaleString('pt-BR');
const pct = (v: number | null, casas = 1) => (v == null ? '—' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: casas })}%`);
const div = (a: number, b: number) => (b ? a / b : null);

/** Resultado principal do anúncio: conversa no WhatsApp; se a conta não usa, lead; senão compra. */
function resultado(m: MetricasAnuncioDTO): number {
  return m.conversas || m.leadsMeta || m.comprasMeta;
}

function variacao(atual: number | null, anterior: number | null): number | null {
  if (atual == null || anterior == null || anterior === 0) return null;
  return Math.round(((atual - anterior) / anterior) * 1000) / 10;
}

export function Anuncios() {
  const { busca } = useLocal();
  const preset = (PRESETS.some((p) => p.valor === busca.get('p')) ? busca.get('p') : '30') as Preset;
  const [padraoDe, padraoAte] = intervalo(preset === 'personalizado' ? '30' : preset);
  const de = preset === 'personalizado' ? busca.get('de') ?? padraoDe : padraoDe;
  const ate = preset === 'personalizado' ? busca.get('ate') ?? padraoAte : padraoAte;
  const carga = useCarga(() => api.get<AnunciosMetaDTO>(`/api/anuncios?de=${de}&ate=${ate}`), [de, ate]);

  const naoConectado = carga.erro instanceof ErroApi && carga.erro.status === 409;

  return (
    <div className="pagina resultados anuncios">
      <div className="barra-resultados">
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
        {carga.dados && (
          <span className="conta-anuncios mudo">
            {carga.dados.conta.nome} · atualizado {tempoRelativo(carga.dados.atualizadoEm)}
          </span>
        )}
      </div>

      {naoConectado ? (
        <div className="cartao-secao vazio-anuncios">
          <h2>Conecte a conta de anúncios</h2>
          <p className="mudo">Para ver quanto os anúncios do Facebook e do Instagram estão gerando de conversa e de venda, ligue a conta de anúncios do Meta.
            Leva 2 minutos e o CRM só <strong>lê</strong> os números.</p>
          <button className="btn btn-primario" onClick={() => navegar('/configuracoes#anuncios')}>Conectar em Configurações</button>
        </div>
      ) : carga.erro && !carga.dados ? <Falha erro={carga.erro} tentar={() => void carga.recarregar()} />
        : !carga.dados ? <Carregando />
          : <Painel p={carga.dados} />}
    </div>
  );
}

function Painel({ p }: { p: AnunciosMetaDTO }) {
  const fmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: p.conta.moeda });
  const fmtCurto = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: p.conta.moeda, maximumFractionDigits: 0 });
  const moeda: Moeda = (c, curto) => (c == null ? '—' : (curto ? fmtCurto : fmt).format(c / 100));
  const a = p.atual;
  const ant = p.anterior;
  const res = resultado(a);
  const resAnt = resultado(ant);
  const nomeResultado = a.conversas || !a.leadsMeta ? (a.conversas || !a.comprasMeta ? 'conversa' : 'compra') : 'lead';
  const custoRes = div(a.investimentoCents, res);
  const custoResAnt = div(ant.investimentoCents, resAnt);
  const custoLeadCrm = div(a.investimentoCents, p.crm.leadsAnuncio);
  const roas = div(p.crm.receitaAnuncioCents, a.investimentoCents);
  const semGasto = a.investimentoCents === 0 && a.impressoes === 0;

  return (
    <>
      <div className="kpis-anuncios">
        <Kpi rotulo="Investido" valor={moeda(a.investimentoCents)} delta={variacao(a.investimentoCents, ant.investimentoCents)} neutro
          nota={`${inteiro(a.alcance)} pessoas alcançadas`} />
        <Kpi rotulo={`Custo por ${nomeResultado}`} valor={moeda(custoRes)} delta={variacao(custoRes, custoResAnt)} menorMelhor
          nota={`${inteiro(res)} ${nomeResultado}s pelo Meta`} />
        <Kpi rotulo="Custo por lead no CRM" valor={moeda(custoLeadCrm)}
          nota={p.crm.leadsAnuncio ? `${inteiro(p.crm.leadsAnuncio)} leads identificados como de anúncio` : 'nenhum lead identificado como de anúncio'} />
        <Kpi rotulo="Retorno em vendas" destaque valor={roas == null ? '—' : `${roas.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}x`}
          nota={p.crm.vendasAnuncio ? `${moeda(p.crm.receitaAnuncioCents, true)} em ${p.crm.vendasAnuncio} venda(s) de anúncio` : 'nenhuma venda de anúncio no período'} />
      </div>

      {semGasto ? (
        <div className="cartao-secao vazio-anuncios"><p className="mudo">Nenhum anúncio rodou de {dataCurta(p.de)} a {dataCurta(p.ate)} nesta conta.</p></div>
      ) : (
        <>
          <Leituras p={p} moeda={moeda} custoRes={custoRes} custoResAnt={custoResAnt} nomeResultado={nomeResultado} />

          <div className="grade-anuncios">
            <Bloco titulo="Do anúncio à venda" nota="Cada etapa mostra quantos passaram para a seguinte.">
              <Caminho etapas={[
                { nome: 'Viram o anúncio', valor: a.impressoes, extra: `${inteiro(a.alcance)} pessoas` },
                { nome: 'Clicaram', valor: a.cliquesLink },
                { nome: `${nomeResultado[0]!.toUpperCase()}${nomeResultado.slice(1)}s (Meta)`, valor: res },
                { nome: 'Leads no CRM', valor: p.crm.leadsAnuncio, extra: 'identificados como de anúncio' },
                { nome: 'Vendas', valor: p.crm.vendasAnuncio },
              ]} />
            </Bloco>

            <Bloco titulo="Investimento e resultado por dia">
              <GraficoDias p={p} moeda={moeda} />
            </Bloco>
          </div>

          <Bloco titulo="Campanhas" nota="Ordenadas pelo investimento. O selo aponta onde vale olhar primeiro.">
            <TabelaCampanhas p={p} moeda={moeda} custoMedio={custoRes} />
          </Bloco>

          <div className="grade-anuncios">
            <Bloco titulo="Quem responde aos anúncios" nota="Investimento por idade e gênero, e quanto custou cada resultado.">
              <Publico p={p} moeda={moeda} />
            </Bloco>
            <Bloco titulo="Onde os anúncios rodaram">
              <Plataformas p={p} moeda={moeda} />
              <div className="metricas-midia">
                <Mini rotulo="CPM" valor={moeda(a.cpmCents)} dica="custo para aparecer 1.000 vezes" />
                <Mini rotulo="CTR" valor={pct(a.ctrPct, 2)} dica="de quem viu, quantos clicaram" />
                <Mini rotulo="CPC" valor={moeda(a.cpcCents)} dica="custo por clique no link" />
                <Mini rotulo="Frequência" valor={a.frequencia == null ? '—' : a.frequencia.toLocaleString('pt-BR')} dica="vezes que cada pessoa viu" />
              </div>
            </Bloco>
          </div>

          <p className="nota-rodape">
            Números do Meta: como no Gerenciador de Anúncios, com a janela de atribuição padrão da conta. “Leads no CRM” e “vendas” só contam quem chegou
            com a identificação do anúncio no WhatsApp — o número real pode ser maior. Comparações são com os {Math.round((Date.parse(p.ate) - Date.parse(p.de)) / 86400000) + 1} dias anteriores.
          </p>
        </>
      )}
    </>
  );
}

function Kpi({ rotulo, valor, nota, delta, menorMelhor, neutro, destaque }: {
  rotulo: string; valor: string; nota: string; delta?: number | null; menorMelhor?: boolean; neutro?: boolean; destaque?: boolean;
}) {
  const bom = delta == null || neutro ? null : menorMelhor ? delta < 0 : delta > 0;
  return (
    <div className={`kpi-anuncio${destaque ? ' kpi-destaque' : ''}`}>
      <span className="rotulo">{rotulo}</span>
      <strong className="num">{valor}</strong>
      <span className="kpi-rodape">
        {delta != null && (
          <span className={`delta num${bom == null ? '' : bom ? ' delta-bom' : ' delta-ruim'}`} title="em relação ao período anterior">
            {delta > 0 ? '▲' : delta < 0 ? '▼' : '='} {Math.abs(delta).toLocaleString('pt-BR')}%
          </span>
        )}
        <small>{nota}</small>
      </span>
    </div>
  );
}

function Bloco({ titulo, nota, children }: { titulo: string; nota?: string; children: ReactNode }) {
  return (
    <section className="cartao-secao bloco-resultado bloco-anuncio">
      <header><h2>{titulo}</h2>{nota && <span className="mudo">{nota}</span>}</header>
      <div className="corpo">{children}</div>
    </section>
  );
}

function Mini({ rotulo, valor, dica }: { rotulo: string; valor: string; dica: string }) {
  return <div className="mini" title={dica}><span>{rotulo}</span><strong className="num">{valor}</strong><small>{dica}</small></div>;
}

/** Até 3 leituras automáticas: o que mudou e onde mexer. */
function Leituras({ p, moeda, custoRes, custoResAnt, nomeResultado }: {
  p: AnunciosMetaDTO; moeda: Moeda; custoRes: number | null; custoResAnt: number | null; nomeResultado: string;
}) {
  const itens: { tom: 'bom' | 'alerta' | 'info'; texto: ReactNode }[] = [];
  const v = variacao(custoRes, custoResAnt);
  if (v != null && Math.abs(v) >= 15) {
    itens.push(v < 0
      ? { tom: 'bom', texto: <>O custo por {nomeResultado} <strong>caiu {Math.abs(v).toLocaleString('pt-BR')}%</strong> em relação ao período anterior.</> }
      : { tom: 'alerta', texto: <>O custo por {nomeResultado} <strong>subiu {v.toLocaleString('pt-BR')}%</strong> em relação ao período anterior.</> });
  }
  if ((p.atual.frequencia ?? 0) >= 3) {
    itens.push({ tom: 'alerta', texto: <>Cada pessoa viu os anúncios <strong>{p.atual.frequencia!.toLocaleString('pt-BR')} vezes</strong> em média: o público pode estar cansando. Vale renovar os criativos ou ampliar o público.</> });
  }
  const comResultado = p.campanhas.filter((c) => resultado(c) > 0 && c.investimentoCents > 0);
  if (comResultado.length >= 2) {
    const melhor = [...comResultado].sort((x, y) => x.investimentoCents / resultado(x) - y.investimentoCents / resultado(y))[0]!;
    itens.push({ tom: 'bom', texto: <>Menor custo por {nomeResultado}: <strong>{melhor.nome}</strong> ({moeda(Math.round(melhor.investimentoCents / resultado(melhor)))}). Candidata a receber mais verba.</> });
  }
  const parada = p.campanhas.find((c) => c.investimentoCents >= Math.max(2000, p.atual.investimentoCents * 0.1) && resultado(c) === 0);
  if (parada) {
    itens.push({ tom: 'alerta', texto: <><strong>{parada.nome}</strong> gastou {moeda(parada.investimentoCents)} sem nenhum resultado.</> });
  }
  if (p.crm.leadsAnuncio === 0 && resultado(p.atual) > 0) {
    itens.push({ tom: 'info', texto: <>O Meta registrou {nomeResultado}s, mas nenhum lead chegou ao CRM com a identificação do anúncio. Confira se os anúncios levam para o WhatsApp conectado.</> });
  }
  if (!itens.length) return null;
  return (
    <ul className="leituras" aria-label="Leituras do período">
      {itens.slice(0, 3).map((i, n) => <li key={n} className={`leitura leitura-${i.tom}`}>{i.texto}</li>)}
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

function GraficoDias({ p, moeda }: { p: AnunciosMetaDTO; moeda: Moeda }) {
  const L = 640, A = 180, base = A - 22;
  const n = p.porDia.length;
  const maxInv = Math.max(1, ...p.porDia.map((d) => d.investimentoCents));
  const maxRes = Math.max(1, ...p.porDia.map((d) => d.conversas));
  const passo = L / n;
  const larg = Math.max(2, passo * 0.62);
  const pontos = p.porDia.map((d, i) => `${i * passo + passo / 2},${base - (d.conversas / maxRes) * (base - 14)}`).join(' ');
  const temConversa = p.porDia.some((d) => d.conversas > 0);
  return (
    <>
      <svg className="grafico-anuncios" viewBox={`0 0 ${L} ${A}`} preserveAspectRatio="none" role="img"
        aria-label={`Investimento por dia de ${dataCurta(p.de)} a ${dataCurta(p.ate)}`}>
        <line x1="0" x2={L} y1={base} y2={base} className="eixo" />
        {p.porDia.map((d, i) => {
          const h = (d.investimentoCents / maxInv) * (base - 14);
          return (
            <rect key={d.dia} x={i * passo + (passo - larg) / 2} y={base - h} width={larg} height={h} rx="2" className="barra-inv">
              <title>{`${dataCurta(d.dia)}: ${moeda(d.investimentoCents)} · ${d.conversas} conversa(s) · ${d.cliquesLink} clique(s)`}</title>
            </rect>
          );
        })}
        {temConversa && <polyline points={pontos} className="linha-res" fill="none" vectorEffect="non-scaling-stroke" />}
        <text x="0" y={A - 4} className="rotulo-eixo">{dataCurta(p.de)}</text>
        <text x={L} y={A - 4} className="rotulo-eixo" textAnchor="end">{dataCurta(p.ate)}</text>
      </svg>
      <div className="legenda-grafico">
        <span><i className="cor-inv" /> Investimento (maior dia: {moeda(maxInv, true)})</span>
        {temConversa && <span><i className="cor-res" /> Conversas (maior dia: {maxRes})</span>}
      </div>
    </>
  );
}

const STATUS: Record<string, [string, string]> = {
  ACTIVE: ['Ativa', 'ativa'], PAUSED: ['Pausada', 'pausada'], CAMPAIGN_PAUSED: ['Pausada', 'pausada'],
  ARCHIVED: ['Arquivada', 'pausada'], DELETED: ['Apagada', 'pausada'], WITH_ISSUES: ['Com problema', 'problema'],
  IN_PROCESS: ['Em análise', 'pausada'], DISAPPROVED: ['Reprovada', 'problema'],
};

function TabelaCampanhas({ p, moeda, custoMedio }: { p: AnunciosMetaDTO; moeda: Moeda; custoMedio: number | null }) {
  if (!p.campanhas.length) return <p className="mudo">Nenhuma campanha com entrega neste período.</p>;
  const maxInv = Math.max(1, ...p.campanhas.map((c) => c.investimentoCents));
  return (
    <div className="rolagem-tabela">
      <table className="tabela tabela-resultado tabela-campanhas">
        <thead>
          <tr><th>Campanha</th><th className="num">Investido</th><th className="num">Resultados</th><th className="num">Custo/resultado</th>
            <th className="num">CTR</th><th className="num">CPM</th><th className="num">Frequência</th><th>Leitura</th></tr>
        </thead>
        <tbody>
          {p.campanhas.map((c) => {
            const r = resultado(c);
            const custo = r ? Math.round(c.investimentoCents / r) : null;
            const st = c.status ? STATUS[c.status] : undefined;
            let selo: [string, string] | null = null;
            if (!r && c.investimentoCents > 0) selo = ['Sem resultado', 'ruim'];
            else if (custo != null && custoMedio != null && custo <= custoMedio * 0.8) selo = ['Custo abaixo da média', 'bom'];
            else if (custo != null && custoMedio != null && custo >= custoMedio * 1.3) selo = ['Custo acima da média', 'ruim'];
            else if ((c.frequencia ?? 0) >= 3) selo = ['Público cansando', 'ruim'];
            else if (c.ctrPct != null && c.ctrPct < 0.7 && c.impressoes > 2000) selo = ['Poucos cliques', 'ruim'];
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
                <td className="num">{pct(c.ctrPct, 2)}</td>
                <td className="num">{moeda(c.cpmCents)}</td>
                <td className="num">{c.frequencia == null ? '—' : c.frequencia.toLocaleString('pt-BR')}</td>
                <td>{selo && <span className={`selo-leitura selo-leitura-${selo[1]}`}>{selo[0]}</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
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
      <p className="nota-rodape">À direita: custo por resultado em cada faixa — quanto menor, melhor a faixa responde.</p>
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
