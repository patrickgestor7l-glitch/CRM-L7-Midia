/**
 * Painel de anúncios do Meta: busca na Marketing API (Graph API, /insights)
 * o que a conta de anúncios gastou e entregou, e cruza com o que o CRM sabe
 * (leads que vieram de anúncio e vendas deles).
 *
 * Nada do Meta é guardado no banco: os números são pedidos na hora e ficam
 * alguns minutos em memória, para não estourar o limite de chamadas do Meta.
 * Token só no backend, cifrado; nunca em log nem em mensagem de erro.
 */
import type { Cliente } from '../db/conexao.ts';
import type { AnunciosMetaDTO, CriativoAnuncioDTO, IntegracaoAnunciosDTO, MetricasAnuncioDTO } from '../compartilhado/tipos.ts';
import { cifrarCredencial, decifrarCredencial } from '../lib/crypto.ts';
import { ErroHttp } from '../http/roteador.ts';
import { log } from '../lib/logger.ts';
import type { ConfigMeta } from './conversoes-meta.ts';

const FUSO = 'America/Sao_Paulo';
const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { em: number; dados: AnunciosMetaDTO }>();

/** "123", "act_123" ou o link do Gerenciador (…act=123…) → "act_123". */
export function normalizarConta(entrada: string): string | null {
  const t = entrada.trim();
  const m = /(?:^act_|[?&]act=|^)(\d{5,25})(?:$|&|\b)/.exec(t);
  return m ? `act_${m[1]}` : null;
}

// ─────────────────────────── Configuração ───────────────────────────

export async function obterIntegracaoAnuncios(c: Cliente, chaveDisponivel: boolean): Promise<IntegracaoAnunciosDTO> {
  const r = await c.query<{ conta_id: string; token_cifrado: string | null; atualizado_em: Date }>(
    'SELECT conta_id, token_cifrado, atualizado_em FROM integracao_meta_anuncios WHERE empresa_id = tenant_atual()');
  const vendas = await c.query('SELECT 1 FROM integracao_meta WHERE empresa_id = tenant_atual()');
  const l = r.rows[0];
  return {
    configurada: Boolean(l),
    contaId: l?.conta_id ?? null,
    tokenDaIntegracaoVendas: Boolean(l) && l!.token_cifrado == null,
    podeUsarTokenVendas: Boolean(vendas.rows[0]),
    chaveDisponivel,
    atualizadoEm: l ? l.atualizado_em.toISOString() : null,
  };
}

export async function salvarIntegracaoAnuncios(
  c: Cliente, d: { conta: string; token: string | null; usarTokenVendas: boolean }, usuarioId: string, chaveMestra: Buffer,
): Promise<void> {
  const conta = normalizarConta(d.conta);
  if (!conta) throw new ErroHttp(422, 'conta_invalida', 'Informe o número da conta de anúncios (só números, como aparece no Gerenciador de Anúncios).');
  const atual = (await c.query<{ token_cifrado: string | null }>(
    'SELECT token_cifrado FROM integracao_meta_anuncios WHERE empresa_id = tenant_atual()')).rows[0];
  let token: string | null;
  if (d.usarTokenVendas) {
    const v = await c.query('SELECT 1 FROM integracao_meta WHERE empresa_id = tenant_atual()');
    if (!v.rows[0]) throw new ErroHttp(422, 'sem_token_vendas', 'Não há token salvo em "Avisar vendas ao Meta". Cole um token aqui.');
    token = null;
  } else if (d.token) {
    token = cifrarCredencial(d.token, chaveMestra);
  } else if (atual?.token_cifrado) {
    token = atual.token_cifrado;
  } else {
    throw new ErroHttp(422, 'token_obrigatorio', 'Cole o token de acesso do Meta.');
  }
  await c.query(
    `INSERT INTO integracao_meta_anuncios (empresa_id, conta_id, token_cifrado, atualizado_por)
     VALUES (tenant_atual(), $1, $2, $3)
     ON CONFLICT (empresa_id) DO UPDATE SET conta_id = EXCLUDED.conta_id, token_cifrado = EXCLUDED.token_cifrado,
       atualizado_por = EXCLUDED.atualizado_por, atualizado_em = now()`,
    [conta, token, usuarioId]);
  limparCache(c);
}

export async function excluirIntegracaoAnuncios(c: Cliente): Promise<void> {
  await c.query('DELETE FROM integracao_meta_anuncios WHERE empresa_id = tenant_atual()');
  limparCache(c);
}

function limparCache(_c: Cliente): void {
  cache.clear();
}

// ─────────────────────────── Leitura do Meta ───────────────────────────

type Acao = { action_type: string; value: string };
type LinhaInsight = Record<string, unknown> & { actions?: Acao[]; action_values?: Acao[] };

class ErroMeta extends Error {}

async function graphBruto(cfg: ConfigMeta, caminho: string, params: Record<string, string>, token: string): Promise<Record<string, unknown>> {
  const url = new URL(`${cfg.graphUrl}/${cfg.versao}/${caminho}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let resp: Response;
  try {
    resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new ErroMeta('O Meta não respondeu. Tente de novo em instantes.');
  }
  let j: { error?: { code?: number; message?: string; error_user_msg?: string } } & Record<string, unknown>;
  try { j = await resp.json() as typeof j; } catch { throw new ErroMeta(`Resposta inesperada do Meta (HTTP ${resp.status}).`); }
  if (!resp.ok || j.error) {
    const code = j.error?.code;
    if (code === 190) throw new ErroMeta('O token do Meta expirou ou foi revogado. Gere um novo e salve em Configurações → Anúncios do Meta.');
    if (code === 10 || code === 200 || (code ?? 0) >= 200 && (code ?? 0) < 300) {
      throw new ErroMeta('O token não tem permissão para ler esta conta de anúncios (precisa de "ads_read" e acesso à conta).');
    }
    if (code === 4 || code === 17 || code === 613 || code === 80004) throw new ErroMeta('O Meta pediu para esperar (limite de consultas). Tente de novo em alguns minutos.');
    const m = (j.error?.error_user_msg || j.error?.message || `HTTP ${resp.status}`).replace(/EAA[A-Za-z0-9]+/g, '[token]').slice(0, 300);
    throw new ErroMeta(`O Meta recusou: ${m}`);
  }
  return j;
}

async function graph(cfg: ConfigMeta, caminho: string, params: Record<string, string>, token: string): Promise<LinhaInsight[]> {
  const j = await graphBruto(cfg, caminho, params, token);
  return (j['data'] as LinhaInsight[] | undefined) ?? [j as LinhaInsight];
}

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const cents = (v: unknown) => Math.round(num(v) * 100);

/** Primeiro tipo de ação presente (a ordem diz qual é o mais confiável). */
function acao(lista: Acao[] | undefined, tipos: string[]): number {
  if (!lista) return 0;
  for (const t of tipos) {
    const a = lista.find((x) => x.action_type === t);
    if (a) return num(a.value);
  }
  return 0;
}
/**
 * Ação cujo nome casa com o padrão, ou null se o Meta não mandou nenhuma.
 * Usado para seguidores e visitas ao perfil, cujos nomes no /insights ainda
 * não foram vistos numa conta real (confirmar na conta do Patrick). Entre
 * variações do mesmo número (ex.: "_v2"), fica o maior — nunca soma.
 */
function acaoPorPadrao(lista: Acao[] | undefined, padrao: RegExp, exceto?: RegExp): number | null {
  const achadas = (lista ?? []).filter((x) => padrao.test(x.action_type) && !(exceto && exceto.test(x.action_type)));
  return achadas.length ? Math.max(...achadas.map((x) => num(x.value))) : null;
}
const CONVERSA = ['onsite_conversion.messaging_conversation_started_7d'];
const LEAD = ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'];
const COMPRA = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];
const VIDEO = ['video_view'];

/** Métricas de uma linha do /insights. Exportado para os testes. */
export function metricas(l: LinhaInsight | undefined): MetricasAnuncioDTO {
  const inv = cents(l?.['spend']);
  const imp = num(l?.['impressions']);
  const cliques = num(l?.['inline_link_clicks']);
  const plays = l?.['video_play_actions'] as Acao[] | undefined;
  return {
    investimentoCents: inv,
    impressoes: imp,
    alcance: num(l?.['reach']),
    frequencia: l?.['frequency'] != null ? Math.round(num(l['frequency']) * 100) / 100 : null,
    cliquesLink: cliques,
    ctrPct: imp ? Math.round((cliques / imp) * 10000) / 100 : null,
    cpcCents: cliques ? Math.round(inv / cliques) : null,
    cpmCents: imp ? Math.round((inv / imp) * 1000) : null,
    conversas: acao(l?.actions, CONVERSA),
    leadsMeta: acao(l?.actions, LEAD),
    comprasMeta: acao(l?.actions, COMPRA),
    valorComprasMetaCents: Math.round(acao(l?.action_values, COMPRA) * 100),
    cliques: num(l?.['clicks']) || cliques,
    visitasPerfil: acaoPorPadrao(l?.actions, /profile_visit/i),
    seguidores: acaoPorPadrao(l?.actions, /follow/i, /unfollow/i),
    reproducoesVideo: plays ? acao(plays, VIDEO) || num(plays[0]?.value) : acao(l?.actions, VIDEO),
  };
}

const resultadosDe = (l: LinhaInsight) => acao(l.actions, CONVERSA) + acao(l.actions, LEAD) + acao(l.actions, COMPRA);
/** Resultado principal: conversa; se a conta não usa, lead; senão compra. */
const resultadoPrincipal = (m: MetricasAnuncioDTO) => m.conversas || m.leadsMeta || m.comprasMeta;

function diaMenos(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/** Só aceita endereço https do CDN do Meta/Instagram (a página do CRM só carrega mídia de lá). */
function urlMidia(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && /(^|\.)(fbcdn\.net|cdninstagram\.com|fbsbx\.com|facebook\.com)$/.test(u.hostname) ? u.toString() : null;
  } catch { return null; }
}
function urlPublicacao(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && /(^|\.)(instagram\.com|facebook\.com|fb\.watch)$/.test(u.hostname) ? u.toString() : null;
  } catch { return null; }
}
/**
 * Endereço do iframe de prévia que o Meta devolve em /{anúncio}/previews
 * (`<iframe src="https://www.facebook.com/ads/api/preview_iframe.php?...">`).
 * Só passa esse endereço exato do Facebook — a página só deixa abrir iframe dele.
 */
export function urlPrevia(resposta: unknown): string | null {
  const dados = (resposta as { data?: { body?: unknown }[] } | undefined)?.data;
  const corpo = Array.isArray(dados) ? dados[0]?.body : undefined;
  if (typeof corpo !== 'string') return null;
  const m = /src=["']([^"']+)["']/i.exec(corpo);
  if (!m) return null;
  try {
    const u = new URL(m[1]!.replace(/&amp;/g, '&'));
    return u.protocol === 'https:' && u.hostname === 'www.facebook.com' && u.pathname.startsWith('/ads/api/preview_iframe.php') ? u.toString() : null;
  } catch { return null; }
}
const textoCurto = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/**
 * Os melhores anúncios do período, com a mídia. Ordem: menor custo por
 * resultado (entre os que tiveram resultado e gasto relevante); sem
 * resultados, maior CTR; sem cliques, maior investimento. Falha aqui não
 * derruba o painel: a área de criativos só fica vazia.
 */
async function buscarCriativos(cfg: ConfigMeta, conta: string, intervalo: string, token: string): Promise<{ lista: CriativoAnuncioDTO[]; criterio: AnunciosMetaDTO['criterioCriativos'] }> {
  const linhas = await graph(cfg, `${conta}/insights`, {
    level: 'ad', time_range: intervalo, limit: '60', sort: 'spend_descending',
    fields: 'ad_id,ad_name,campaign_name,spend,impressions,reach,frequency,clicks,inline_link_clicks,actions,video_play_actions',
  }, token);
  const anuncios = linhas.map((l) => ({ id: String(l['ad_id']), nome: String(l['ad_name'] ?? ''), campanha: String(l['campaign_name'] ?? ''), m: metricas(l) }))
    .filter((a) => a.id && a.id !== 'undefined' && a.m.investimentoCents > 0);
  if (!anuncios.length) return { lista: [], criterio: 'custo_resultado' };
  const total = anuncios.reduce((s, a) => s + a.m.investimentoCents, 0);
  const comResultado = anuncios.filter((a) => resultadoPrincipal(a.m) > 0 && a.m.investimentoCents >= total * 0.02);
  let criterio: AnunciosMetaDTO['criterioCriativos'];
  let ordem: typeof anuncios;
  if (comResultado.length) {
    criterio = 'custo_resultado';
    ordem = comResultado.sort((x, y) => x.m.investimentoCents / resultadoPrincipal(x.m) - y.m.investimentoCents / resultadoPrincipal(y.m));
  } else if (anuncios.some((a) => a.m.cliquesLink > 0)) {
    criterio = 'ctr';
    ordem = anuncios.filter((a) => a.m.impressoes >= 300).sort((x, y) => (y.m.ctrPct ?? 0) - (x.m.ctrPct ?? 0));
  } else {
    criterio = 'investimento';
    ordem = anuncios;
  }
  const topo = ordem.slice(0, 8);
  if (!topo.length) return { lista: [], criterio };

  // 1) Anúncio → id do criativo. 2) Criativo → mídia (com plano B de campos
  // mínimos). 3) Vídeo → arquivo. Cada passo que falha é registrado no log
  // (sem token) e não derruba o resto: o anúncio só fica sem prévia.
  const falhou = (passo: string) => (e: unknown) => {
    log.warn('anuncios: falha ao buscar criativos', { passo, erro: e instanceof Error ? e.message.slice(0, 200) : 'desconhecido' });
    return {} as Record<string, unknown>;
  };
  // O Meta não aceita mais "ids=" (vários objetos numa chamada): um pedido por
  // objeto, em paralelo (no máximo 8 anúncios, 8 criativos e 8 vídeos).
  const porIdCaminho = async (ids: string[], caminho: (id: string) => string, params: Record<string, string>, passo: string, plano?: Record<string, string>) => {
    const pares = await Promise.all(ids.map(async (id) => {
      const obj = await graphBruto(cfg, caminho(id), params, token).catch(async (e: unknown) => {
        falhou(passo)(e);
        return plano ? graphBruto(cfg, caminho(id), plano, token).catch(falhou(`${passo}-minimo`)) : {};
      });
      return [id, obj] as const;
    }));
    return Object.fromEntries(pares) as Record<string, unknown>;
  };
  const porId = (ids: string[], params: Record<string, string>, passo: string, plano?: Record<string, string>) =>
    porIdCaminho(ids, (id) => id, params, passo, plano);
  const det = await porId(topo.map((a) => a.id), { fields: 'effective_status,creative{id}' }, 'anuncio');
  const idCriativo = (adId: string) => String(((det[adId] as Record<string, unknown> | undefined)?.['creative'] as Record<string, unknown> | undefined)?.['id'] ?? '') || null;
  const idsCriativos = [...new Set(topo.map((a) => idCriativo(a.id)).filter((v): v is string => Boolean(v)))];
  const miniatura = { thumbnail_width: '720', thumbnail_height: '720' };
  const cri = await porId(idsCriativos,
    { ...miniatura, fields: 'object_type,thumbnail_url,image_url,video_id,title,body,instagram_permalink_url,effective_object_story_id,object_story_spec,asset_feed_spec' },
    'criativo', { ...miniatura, fields: 'object_type,thumbnail_url,image_url,video_id' });
  type Criativo = Record<string, unknown> & {
    object_story_spec?: { video_data?: { video_id?: string; image_url?: string }; link_data?: { picture?: string; child_attachments?: { picture?: string }[] }; photo_data?: { url?: string } };
    asset_feed_spec?: { videos?: { video_id?: string; thumbnail_url?: string }[]; images?: { url?: string }[]; bodies?: { text?: string }[]; titles?: { text?: string }[] };
  };
  const criativo = (adId: string) => { const id = idCriativo(adId); return ((id ? cri[id] : undefined) ?? {}) as Criativo; };
  const videoDe = (c: Criativo) =>
    String(c['video_id'] ?? c.object_story_spec?.video_data?.video_id ?? c.asset_feed_spec?.videos?.[0]?.video_id ?? '') || null;

  const videos = [...new Set(topo.map((a) => videoDe(criativo(a.id))).filter((v): v is string => Boolean(v)))];
  const vd = videos.length
    ? await porId(videos, { fields: 'source,picture,permalink_url' }, 'video')
    : {};
  // Prévia oficial do anúncio (iframe do Meta): toca o vídeo mesmo quando o
  // arquivo não é liberado. Só para anúncios de vídeo. Formato do Instagram;
  // se o anúncio não roda lá, o do feed do Facebook.
  const idsVideo = topo.filter((a) => videoDe(criativo(a.id)) || String(criativo(a.id)['object_type'] ?? '').toUpperCase() === 'VIDEO').map((a) => a.id);
  const pv = idsVideo.length
    ? await porIdCaminho(idsVideo, (id) => `${id}/previews`, { ad_format: 'INSTAGRAM_STANDARD' }, 'previa', { ad_format: 'MOBILE_FEED_STANDARD' })
    : {};

  const lista = topo.map((a): CriativoAnuncioDTO => {
    const c = criativo(a.id);
    const video = videoDe(c);
    const v = (video ? vd[video] : undefined) as Record<string, unknown> | undefined;
    const tipoObj = String(c['object_type'] ?? '').toUpperCase();
    const carrossel = Array.isArray(c.object_story_spec?.link_data?.child_attachments);
    const story = typeof c['effective_object_story_id'] === 'string' ? `https://www.facebook.com/${c['effective_object_story_id']}` : null;
    return {
      id: a.id, nome: a.nome, campanha: a.campanha,
      status: typeof (det[a.id] as Record<string, unknown> | undefined)?.['effective_status'] === 'string' ? String((det[a.id] as Record<string, unknown>)['effective_status']) : null,
      tipo: video || tipoObj === 'VIDEO' ? 'video' : carrossel ? 'carrossel' : tipoObj === 'PHOTO' || c['image_url'] || c['thumbnail_url'] ? 'imagem' : 'outro',
      imagemUrl: urlMidia(c['image_url']) ?? urlMidia(c.object_story_spec?.video_data?.image_url) ?? urlMidia(c.object_story_spec?.link_data?.picture)
        ?? urlMidia(c.object_story_spec?.photo_data?.url) ?? urlMidia(c.object_story_spec?.link_data?.child_attachments?.[0]?.picture)
        ?? urlMidia(c.asset_feed_spec?.images?.[0]?.url) ?? urlMidia(c.asset_feed_spec?.videos?.[0]?.thumbnail_url)
        ?? urlMidia(v?.['picture']) ?? urlMidia(c['thumbnail_url']),
      videoUrl: urlMidia(v?.['source']),
      previaUrl: urlPrevia(pv[a.id]),
      linkPublicacao: urlPublicacao(c['instagram_permalink_url']) ?? urlPublicacao(v?.['permalink_url'] ? `https://www.facebook.com${String(v['permalink_url'])}` : null) ?? urlPublicacao(story),
      titulo: textoCurto(c['title'] ?? c.asset_feed_spec?.titles?.[0]?.text, 200), texto: textoCurto(c['body'] ?? c.asset_feed_spec?.bodies?.[0]?.text, 600),
      metricas: a.m,
    };
  });
  return { lista, criterio };
}

export async function painelAnuncios(
  c: Cliente, de: string, ate: string, chaveMestra: Buffer | null, cfg: ConfigMeta, empresaId: string, visao: 'agencia' | 'cliente' = 'cliente',
): Promise<AnunciosMetaDTO> {
  if (ate < de) throw new ErroHttp(422, 'periodo_invalido', 'A data final vem antes da inicial.');
  const dias = Math.round((Date.parse(ate) - Date.parse(de)) / 86400000) + 1;
  if (dias > 366) throw new ErroHttp(422, 'periodo_longo', 'Escolha um período de até 1 ano.');

  const r = await c.query<{ conta_id: string; token_cifrado: string | null; token_vendas: string | null }>(
    `SELECT a.conta_id, a.token_cifrado,
            (SELECT m.token_cifrado FROM integracao_meta m WHERE m.empresa_id = tenant_atual()) AS token_vendas
       FROM integracao_meta_anuncios a WHERE a.empresa_id = tenant_atual()`);
  const conf = r.rows[0];
  if (!conf) throw new ErroHttp(409, 'nao_configurada', 'Conecte a conta de anúncios em Configurações → Anúncios do Meta.');
  const cifrado = conf.token_cifrado ?? conf.token_vendas;
  if (!cifrado) throw new ErroHttp(409, 'sem_token', 'O token do Meta foi removido. Cole um novo em Configurações → Anúncios do Meta.');

  const chave = `${empresaId}|${conf.conta_id}|${de}|${ate}`;
  const guardado = cache.get(chave);
  let base: AnunciosMetaDTO;
  if (guardado && Date.now() - guardado.em < CACHE_MS) {
    base = guardado.dados;
  } else {
    if (!chaveMestra) throw new ErroHttp(503, 'sem_chave', 'O servidor está sem a chave de criptografia (MASTER_KEY_BASE64). Fale com o suporte.');
    const token = decifrarCredencial(cifrado, chaveMestra);
    const ant = { since: diaMenos(de, dias), until: diaMenos(de, 1) };
    const intervalo = JSON.stringify({ since: de, until: ate });
    const campos = 'spend,impressions,reach,frequency,clicks,inline_link_clicks,actions,action_values,video_play_actions';
    try {
      const [conta, atual, anterior, porDia, campanhas, estados, publico, plataformas, criativos] = await Promise.all([
        graph(cfg, conf.conta_id, { fields: 'name,currency' }, token),
        graph(cfg, `${conf.conta_id}/insights`, { fields: campos, time_range: intervalo }, token),
        graph(cfg, `${conf.conta_id}/insights`, { fields: campos, time_range: JSON.stringify(ant) }, token),
        graph(cfg, `${conf.conta_id}/insights`, { fields: 'spend,impressions,inline_link_clicks,actions', time_range: intervalo, time_increment: '1', limit: '400' }, token),
        graph(cfg, `${conf.conta_id}/insights`, { fields: `campaign_id,campaign_name,${campos}`, level: 'campaign', time_range: intervalo, limit: '200' }, token),
        graph(cfg, `${conf.conta_id}/campaigns`, { fields: 'id,effective_status', limit: '500' }, token).catch(() => [] as LinhaInsight[]),
        graph(cfg, `${conf.conta_id}/insights`, { fields: 'spend,actions', breakdowns: 'age,gender', time_range: intervalo, limit: '200' }, token),
        graph(cfg, `${conf.conta_id}/insights`, { fields: 'spend,actions', breakdowns: 'publisher_platform', time_range: intervalo, limit: '50' }, token),
        buscarCriativos(cfg, conf.conta_id, intervalo, token).catch(() => ({ lista: [] as CriativoAnuncioDTO[], criterio: 'custo_resultado' as const })),
      ]);
      const status = new Map(estados.map((e) => [String(e['id']), String(e['effective_status'] ?? '')]));
      const mapaDia = new Map(porDia.map((l) => [String(l['date_start']), l]));
      const serie: AnunciosMetaDTO['porDia'] = [];
      for (let i = 0; i < dias; i++) {
        const d = diaMenos(ate, dias - 1 - i);
        const l = mapaDia.get(d);
        serie.push({
          dia: d, investimentoCents: cents(l?.['spend']), conversas: l ? acao(l.actions, CONVERSA) : 0,
          cliquesLink: num(l?.['inline_link_clicks']), impressoes: num(l?.['impressions']), resultados: l ? resultadosDe(l) : 0,
        });
      }
      base = {
        visao: 'agencia',
        de, ate,
        conta: { id: conf.conta_id, nome: String(conta[0]?.['name'] ?? conf.conta_id), moeda: String(conta[0]?.['currency'] ?? 'BRL') },
        atual: metricas(atual[0]),
        anterior: metricas(anterior[0]),
        criativos: criativos.lista,
        criterioCriativos: criativos.criterio,
        crm: { leadsAnuncio: 0, leadsTotal: 0, vendasAnuncio: 0, receitaAnuncioCents: 0 },
        porDia: serie,
        campanhas: campanhas
          .map((l) => ({ id: String(l['campaign_id']), nome: String(l['campaign_name'] ?? ''), status: status.get(String(l['campaign_id'])) || null, ...metricas(l) }))
          .sort((a, b) => b.investimentoCents - a.investimentoCents),
        publico: publico.map((l) => ({
          idade: String(l['age'] ?? '?'),
          genero: l['gender'] === 'male' ? 'masculino' as const : l['gender'] === 'female' ? 'feminino' as const : 'outro' as const,
          investimentoCents: cents(l['spend']),
          resultados: resultadosDe(l),
        })),
        plataformas: plataformas.map((l) => ({
          plataforma: String(l['publisher_platform'] ?? 'outro'), investimentoCents: cents(l['spend']), resultados: resultadosDe(l),
        })).sort((a, b) => b.investimentoCents - a.investimentoCents),
        atualizadoEm: new Date().toISOString(),
      };
      cache.set(chave, { em: Date.now(), dados: base });
    } catch (e) {
      if (e instanceof ErroMeta) throw new ErroHttp(502, 'meta_recusou', e.message);
      throw e;
    }
  }

  // Lado do CRM: sempre fresco (é o banco local).
  const INI = `(($1::date)::timestamp AT TIME ZONE '${FUSO}')`;
  const FIM = `((($2::date) + 1)::timestamp AT TIME ZONE '${FUSO}')`;
  const crm = (await c.query(
    `SELECT count(*) FILTER (WHERE criada) AS leads_total,
            count(*) FILTER (WHERE criada AND anuncio) AS leads_anuncio,
            count(*) FILTER (WHERE vendida AND anuncio) AS vendas_anuncio,
            sum(valor_fechado_cents) FILTER (WHERE vendida AND anuncio) AS receita
       FROM (SELECT o.valor_fechado_cents,
                    o.criada_em >= ${INI} AND o.criada_em < ${FIM} AS criada,
                    o.status_comercial = 'ganho' AND o.data_venda BETWEEN $1::date AND $2::date AS vendida,
                    origem_do_lead(o.contato_id) LIKE 'Anúncio:%' AS anuncio
               FROM oportunidade o) x
      WHERE criada OR vendida`, [de, ate])).rows[0]!;
  const completo: AnunciosMetaDTO = {
    ...base,
    crm: {
      leadsTotal: num(crm['leads_total']),
      leadsAnuncio: num(crm['leads_anuncio']),
      vendasAnuncio: num(crm['vendas_anuncio']),
      receitaAnuncioCents: num(crm['receita']),
    },
  };
  if (visao === 'agencia') return completo;
  // Relatório do cliente: o que é só da análise da agência nem sai do servidor.
  return { ...completo, visao: 'cliente', anterior: null, publico: [], plataformas: [] };
}
