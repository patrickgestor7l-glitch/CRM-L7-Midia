/**
 * Painel de resultados: leads, vendas, de onde vieram e como a equipe atendeu.
 * Só administração/supervisão (tem valores financeiros — F-05).
 */
import type { ResultadosDTO } from '../../../server/compartilhado/tipos.ts';
import { api } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dinheiro } from '../lib/formato.ts';
import { definirParametro, useLocal } from '../lib/navegacao.ts';
import { Carregando, Falha } from '../componentes/base.tsx';
import { useApoio } from '../componentes/contexto.tsx';

export type Preset = '7' | '30' | 'mes' | 'mes_passado' | 'personalizado';

const iso = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
export function intervalo(p: Preset): [string, string] {
  const hoje = new Date(`${iso(new Date())}T12:00:00`);
  const menos = (n: number) => { const d = new Date(hoje); d.setDate(d.getDate() - n); return iso(d); };
  if (p === '7') return [menos(6), iso(hoje)];
  if (p === 'mes') return [iso(new Date(hoje.getFullYear(), hoje.getMonth(), 1, 12)), iso(hoje)];
  if (p === 'mes_passado') {
    return [iso(new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1, 12)), iso(new Date(hoje.getFullYear(), hoje.getMonth(), 0, 12))];
  }
  return [menos(29), iso(hoje)];
}

export const PRESETS: { valor: Preset; rotulo: string }[] = [
  { valor: '7', rotulo: '7 dias' }, { valor: '30', rotulo: '30 dias' }, { valor: 'mes', rotulo: 'Este mês' },
  { valor: 'mes_passado', rotulo: 'Mês passado' }, { valor: 'personalizado', rotulo: 'Escolher datas' },
];

function tempo(min: number | null): string {
  if (min == null) return '—';
  if (min < 60) return `${min} min`;
  if (min < 60 * 24) return `${Math.floor(min / 60)} h ${min % 60 ? `${min % 60} min` : ''}`.trim();
  return `${Math.round(min / 60 / 24)} dia(s)`;
}
export const dataCurta = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

export function Resultados() {
  const { busca } = useLocal();
  const { funis } = useApoio();
  const preset = (PRESETS.some((p) => p.valor === busca.get('p')) ? busca.get('p') : '30') as Preset;
  const [padraoDe, padraoAte] = intervalo(preset === 'personalizado' ? '30' : preset);
  const de = preset === 'personalizado' ? busca.get('de') ?? padraoDe : padraoDe;
  const ate = preset === 'personalizado' ? busca.get('ate') ?? padraoAte : padraoAte;
  const funil = funis.some((f) => f.id === busca.get('f')) ? busca.get('f')! : '';

  const carga = useCarga(
    () => api.get<ResultadosDTO>(`/api/resultados?de=${de}&ate=${ate}${funil ? `&funil=${funil}` : ''}`),
    [de, ate, funil], 60000,
  );
  const r = carga.dados;

  return (
    <div className="pagina resultados">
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
        {funis.length > 1 && (
          <select className="entrada seletor-compacto" aria-label="Funil" value={funil} onChange={(e) => definirParametro('f', e.target.value || null)}>
            <option value="">Todos os funis</option>
            {funis.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
          </select>
        )}
      </div>

      {carga.erro && !r ? <Falha erro={carga.erro} tentar={() => void carga.recarregar()} />
        : !r ? <Carregando />
          : <Painel r={r} />}
    </div>
  );
}

function Painel({ r }: { r: ResultadosDTO }) {
  const t = r.totais;
  const maxDia = Math.max(1, ...r.porDia.map((d) => d.leads));
  const maxOrigem = Math.max(1, ...r.porOrigem.map((o) => o.leads));
  const maxEtapa = Math.max(1, ...r.funilAtual.etapas.map((e) => e.quantidade));
  const periodo = r.de === r.ate ? dataCurta(r.de) : `${dataCurta(r.de)} a ${dataCurta(r.ate)}`;

  return (
    <>
      <div className="indicadores">
        <Indicador rotulo="Leads novos" valor={String(t.leadsNovos)} nota={`chegaram de ${periodo}`} />
        <Indicador rotulo="Vendas" valor={String(t.vendas)} nota={`${dinheiro(t.valorFechadoCents)} fechados`} />
        <Indicador rotulo="Conversão" valor={t.conversaoPct == null ? '—' : `${t.conversaoPct.toLocaleString('pt-BR')}%`}
          nota="dos leads novos já compraram" />
        <Indicador rotulo="Ticket médio" valor={dinheiro(t.ticketMedioCents)} nota={`${dinheiro(t.valorRecebidoCents)} já recebidos`} />
        <Indicador rotulo="Primeira resposta" valor={tempo(t.primeiraRespostaMin)}
          nota={t.semResposta ? `${t.semResposta} de ${t.conversasNovas} conversas ainda sem resposta` : `${t.conversasNovas} conversas novas, todas respondidas`}
          alerta={t.semResposta > 0} />
        <Indicador rotulo="Perdas" valor={String(t.perdas)} nota={`${t.emAberto} em aberto · ${dinheiro(t.valorEmAbertoCents)} estimados`} />
      </div>

      <section className="cartao-secao bloco-resultado">
        <header><h2>Leads novos por dia</h2><span className="mudo">{r.funilNome ?? 'Todos os funis'}</span></header>
        <div className="corpo">
          {r.porDia.every((d) => d.leads === 0) ? <p className="mudo">Nenhum lead novo neste período.</p> : (
            <div className="grafico-dias" role="img" aria-label={`Leads novos por dia, ${periodo}`}>
              {r.porDia.map((d) => (
                <div key={d.dia} className="coluna-dia" title={`${dataCurta(d.dia)}: ${d.leads} lead(s), ${d.vendas} venda(s)`}>
                  <span className="barra" style={{ height: `${(d.leads / maxDia) * 100}%` }} />
                </div>
              ))}
            </div>
          )}
          {r.porDia.length > 1 && (
            <div className="eixo-dias mudo"><span>{dataCurta(r.de)}</span><span>maior dia: {maxDia}</span><span>{dataCurta(r.ate)}</span></div>
          )}
        </div>
      </section>

      <div className="grade-resultados">
        <section className="cartao-secao bloco-resultado">
          <header><h2>De onde vieram</h2></header>
          <div className="corpo">
            {r.porOrigem.length === 0 ? <p className="mudo">Nenhum lead ou venda neste período.</p> : (
              <table className="tabela tabela-resultado">
                <thead><tr><th>Origem</th><th className="num">Leads</th><th className="num">Vendas</th><th className="num">Valor fechado</th></tr></thead>
                <tbody>
                  {r.porOrigem.map((o) => (
                    <tr key={o.origem}>
                      <td>
                        {o.origem}
                        <span className="barra-linha" aria-hidden="true"><span style={{ width: `${(o.leads / maxOrigem) * 100}%` }} /></span>
                      </td>
                      <td className="num">{o.leads}</td><td className="num">{o.vendas}</td><td className="num">{dinheiro(o.valorFechadoCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="nota-rodape">“Anúncio” só aparece quando o WhatsApp manda a identificação do anúncio junto com a primeira mensagem. Nos outros casos vale o que a equipe preencheu em “De onde veio”, no contato.</p>
          </div>
        </section>

        <section className="cartao-secao bloco-resultado">
          <header><h2>Equipe</h2></header>
          <div className="corpo">
            {r.porAtendente.length === 0 ? <p className="mudo">Nenhum movimento neste período.</p> : (
              <table className="tabela tabela-resultado">
                <thead><tr><th>Responsável</th><th className="num">Leads</th><th className="num">Vendas</th><th className="num">Perdas</th><th className="num">Valor fechado</th><th className="num">1ª resposta</th></tr></thead>
                <tbody>
                  {r.porAtendente.map((a) => (
                    <tr key={a.usuarioId ?? 'ninguem'}>
                      <td>{a.nome}</td><td className="num">{a.leads}</td><td className="num">{a.vendas}</td><td className="num">{a.perdas}</td>
                      <td className="num">{dinheiro(a.valorFechadoCents)}</td><td className="num">{tempo(a.primeiraRespostaMin)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="nota-rodape">Leads, vendas e perdas contam pelo responsável da oportunidade; a 1ª resposta, por quem respondeu primeiro.</p>
          </div>
        </section>

        <section className="cartao-secao bloco-resultado">
          <header><h2>Funil agora</h2><span className="mudo">{r.funilAtual.nome ?? ''}</span></header>
          <div className="corpo">
            {r.funilAtual.etapas.map((e) => (
              <div key={e.etapa} className="linha-etapa">
                <span className="nome-etapa">{e.etapa}</span>
                <span className="barra-linha" aria-hidden="true"><span style={{ width: `${(e.quantidade / maxEtapa) * 100}%` }} /></span>
                <span className="num">{e.quantidade}</span>
                <span className="num mudo">{dinheiro(e.valorCents)}</span>
              </div>
            ))}
            <p className="nota-rodape">Oportunidades em aberto em cada etapa hoje (não depende do período).</p>
          </div>
        </section>

        <section className="cartao-secao bloco-resultado">
          <header><h2>Motivos de perda</h2></header>
          <div className="corpo">
            {r.motivosPerda.length === 0 ? <p className="mudo">Nenhuma perda neste período.</p> : (
              <ul className="lista-motivos">
                {r.motivosPerda.map((m) => <li key={m.motivo}><span>{m.motivo}</span><strong className="num">{m.quantidade}</strong></li>)}
              </ul>
            )}
          </div>
        </section>
      </div>
    </>
  );
}

function Indicador({ rotulo, valor, nota, alerta }: { rotulo: string; valor: string; nota: string; alerta?: boolean }) {
  return (
    <div className={`total${alerta ? ' total-alerta' : ''}`}>
      <span className="rotulo">{rotulo}</span>
      <strong>{valor}</strong>
      <small>{nota}</small>
    </div>
  );
}
