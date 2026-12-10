/**
 * Relatório semanal de anúncios para o grupo do cliente no WhatsApp.
 *
 * O texto é montado a partir do mesmo painel de anúncios (números do Meta na
 * hora + leads do CRM), no formato que a L7 já manda aos clientes. A agência
 * pode editar antes de copiar ou enviar. O envio sai do número da AGÊNCIA
 * (decisão do Patrick) para o grupo configurado por cliente.
 *
 * Linhas sem dado (ex.: conta sem leads de formulário) não aparecem — nunca
 * "0" inventado nem custo dividido por zero.
 */
import type { Cliente } from '../db/conexao.ts';
import type { AnunciosMetaDTO } from '../compartilhado/tipos.ts';
import { ErroHttp } from '../http/roteador.ts';

/** Identificador de grupo do WhatsApp (…@g.us). */
export const JID_GRUPO = /^[0-9]{6,40}(-[0-9]{6,20})?@g\.us$/;

/** Últimos 7 dias completos (ontem e os 6 anteriores), no fuso da empresa. */
export function ultimos7Dias(fuso: string, agora = new Date()): { de: string; ate: string } {
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit' }).format(agora);
  const menos = (n: number) => { const d = new Date(`${hoje}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
  return { de: menos(7), ate: menos(1) };
}

const inteiro = (n: number) => Math.round(n).toLocaleString('pt-BR');
const decimal = (n: number) => n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const diaMes = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** Monta o texto do relatório. Puro (sem banco nem rede) — testado à parte. */
export function textoRelatorio(p: AnunciosMetaDTO, nomeCliente: string): string {
  const dinheiro = (cents: number) =>
    p.conta.moeda === 'BRL' ? `R$ ${decimal(cents / 100)}`
      : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: p.conta.moeda }).format(cents / 100).replace(/ /g, ' ');
  const a = p.atual;
  const custo = (inv: number, qtd: number) => (qtd > 0 ? dinheiro(Math.round(inv / qtd)) : null);
  const l: string[] = [];
  const item = (rotulo: string, valor: string | null) => { if (valor != null) l.push(`📌 ${rotulo}: ${valor}`); };

  item('Investimento total', dinheiro(a.investimentoCents));
  item('Alcance', inteiro(a.alcance));
  item('Impressões', inteiro(a.impressoes));
  if (a.frequencia != null && a.frequencia > 0) item('Frequência', decimal(a.frequencia));
  // Leads: os de formulário do Meta; se a conta não usa, os que chegaram ao CRM vindos de anúncio.
  const leads = a.leadsMeta > 0 ? a.leadsMeta : p.crm.leadsAnuncio;
  if (leads > 0) {
    item('Leads', inteiro(leads));
    item('Custo por lead', custo(a.investimentoCents, leads));
  }
  if (a.cpmCents != null) item('CPM médio', dinheiro(a.cpmCents));
  if (a.cliquesLink > 0) {
    item('Cliques no link', inteiro(a.cliquesLink));
    if (a.ctrPct != null) item('CTR médio', `${decimal(a.ctrPct)}%`);
    if (a.cpcCents != null) item('CPC médio', dinheiro(a.cpcCents));
  }
  if (a.conversas > 0) {
    item('Conversas iniciadas (WhatsApp)', inteiro(a.conversas));
    item('Custo por conversa', custo(a.investimentoCents, a.conversas));
  }
  // Campanha de descoberta: a que trouxe visitas ao perfil sem gerar conversa
  // nem lead. O custo por visita usa só o investimento dela (não o total).
  const descoberta = p.campanhas.filter((c) => (c.visitasPerfil ?? 0) > 0 && c.conversas === 0 && c.leadsMeta === 0);
  const visitas = a.visitasPerfil ?? 0;
  if (visitas > 0 || (a.seguidores ?? 0) > 0) {
    if (descoberta.length) l.push('📌 Campanha de Descoberta');
    if (visitas > 0) {
      item('Visitas ao perfil', inteiro(visitas));
      if (descoberta.length) {
        item('Custo por visita', custo(
          descoberta.reduce((s, c) => s + c.investimentoCents, 0),
          descoberta.reduce((s, c) => s + (c.visitasPerfil ?? 0), 0)));
      }
    }
    if ((a.seguidores ?? 0) > 0) item('Novos seguidores geral', inteiro(a.seguidores!));
  }

  return [
    'Olá pessoal, segue nosso relatório:',
    '',
    `📌 Relatório Semanal – ${nomeCliente}`,
    `📆 Período: ${diaMes(p.de)} a ${diaMes(p.ate)}`,
    '',
    ...l,
  ].join('\n');
}

// ─────────────────────────── Grupo do cliente ───────────────────────────

export async function grupoDoRelatorio(c: Cliente): Promise<{ jid: string; nome: string | null; ultimoEnvioEm: string | null } | null> {
  const r = await c.query<{ grupo_jid: string; grupo_nome: string | null; ultimo_envio_em: Date | null }>(
    'SELECT grupo_jid, grupo_nome, ultimo_envio_em FROM relatorio_anuncios_grupo WHERE empresa_id = tenant_atual()');
  const g = r.rows[0];
  return g ? { jid: g.grupo_jid, nome: g.grupo_nome, ultimoEnvioEm: g.ultimo_envio_em?.toISOString() ?? null } : null;
}

export async function salvarGrupoDoRelatorio(c: Cliente, d: { jid: string | null; nome: string | null }): Promise<void> {
  if (!d.jid) {
    await c.query('DELETE FROM relatorio_anuncios_grupo WHERE empresa_id = tenant_atual()');
    return;
  }
  const jid = d.jid.trim();
  if (!JID_GRUPO.test(jid)) {
    throw new ErroHttp(422, 'grupo_invalido', 'Isso não parece o identificador de um grupo do WhatsApp (termina em @g.us). Escolha o grupo na lista.');
  }
  await c.query(
    `INSERT INTO relatorio_anuncios_grupo (empresa_id, grupo_jid, grupo_nome) VALUES (tenant_atual(), $1, $2)
     ON CONFLICT (empresa_id) DO UPDATE SET grupo_jid = EXCLUDED.grupo_jid, grupo_nome = EXCLUDED.grupo_nome, atualizado_em = now()`,
    [jid, d.nome?.trim().slice(0, 200) || null]);
}

export async function registrarEnvioDoRelatorio(c: Cliente): Promise<void> {
  await c.query('UPDATE relatorio_anuncios_grupo SET ultimo_envio_em = now() WHERE empresa_id = tenant_atual()');
}

/** Nome do cliente no relatório: o nome exibido da marca, senão o da empresa. */
export async function nomeDoCliente(c: Cliente): Promise<string> {
  const r = await c.query<{ nome: string }>(
    `SELECT coalesce(nullif(btrim(m.nome_exibicao), ''), e.nome) AS nome
       FROM empresa e LEFT JOIN empresa_marca m ON m.empresa_id = e.id WHERE e.id = tenant_atual()`);
  return r.rows[0]?.nome ?? '';
}

export async function fusoDaEmpresa(c: Cliente): Promise<string> {
  const r = await c.query<{ timezone: string | null }>('SELECT timezone FROM empresa WHERE id = tenant_atual()');
  return r.rows[0]?.timezone || 'America/Sao_Paulo';
}
