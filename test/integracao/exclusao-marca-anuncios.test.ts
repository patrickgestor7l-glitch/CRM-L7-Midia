/**
 * Testes de integração — excluir cliente da agência, marca do cliente e painel
 * de anúncios do Meta. O Meta aqui é um servidor FALSO (mock) que imita o
 * /insights da Marketing API: prova a lógica e as contas, não que o Meta real
 * responde assim — isso só o teste com a conta de anúncios do Patrick prova.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { CHAVE_MESTRA_TESTE, criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';
import { metricas, normalizarConta, urlPrevia } from '../../server/servicos/anuncios-meta.ts';
import { textoRelatorio, ultimos7Dias } from '../../server/servicos/relatorio-anuncios.ts';
import { cifrarCredencial } from '../../server/lib/crypto.ts';
import type { AnunciosMetaDTO, MetricasAnuncioDTO } from '../../server/compartilhado/tipos.ts';
import { SENHA_DEMO } from '../../seed/demo.ts';

const TOKEN = 'EAAtesteTokenAnuncios1234567890abcdef';
let b: BancoTeste;
let api: ApiTeste;
let agencia: Cliente;
let patricia: Cliente;
let bruno: Cliente;
let mock: Server;
let evo: Server;
const pedidosEvo: { caminho: string; apikey: string | undefined; corpo: Record<string, unknown> }[] = [];
const pedidos: { caminho: string; params: URLSearchParams; auth: string | undefined }[] = [];
let erroMeta: { status: number; corpo: unknown } | null = null;
let recusarCamposCompletos = false;

const acoes = (conversas: number, leads = 0) => [
  { action_type: 'onsite_conversion.messaging_conversation_started_7d', value: String(conversas) },
  ...(leads ? [{ action_type: 'lead', value: String(leads) }] : []),
];

before(async () => {
  mock = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    pedidos.push({ caminho: u.pathname, params: u.searchParams, auth: req.headers.authorization });
    const enviar = (corpo: unknown, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(corpo)); };
    if (erroMeta) return enviar(erroMeta.corpo, erroMeta.status);
    const p = u.pathname.replace('/v25.0/', '');
    const q = u.searchParams;
    if (p === 'act_123456789') return enviar({ id: 'act_123456789', name: 'Conta Aurora', currency: 'BRL' });
    // Como o Meta real hoje: "ids=" foi descontinuado.
    if (q.has('ids')) return enviar({ error: { code: 100, message: 'The ids query parameter is deprecated in v26.0+.' } }, 400);
    // Prévia oficial: o formato do Instagram é recusado (anúncio só no Facebook) → plano B.
    if (p === 'ad2/previews') {
      if (q.get('ad_format') === 'INSTAGRAM_STANDARD') return enviar({ error: { code: 100, message: 'Invalid ad format' } }, 400);
      return enviar({ data: [{ body: '<iframe src="https://www.facebook.com/ads/api/preview_iframe.php?d=AQ123&amp;t=AQ456" width="540" height="690" scrolling="yes" style="border: none;"></iframe>' }] });
    }
    if (p === 'ad1') return enviar({ effective_status: 'ACTIVE', creative: { id: 'cr1' } });
    if (p === 'ad2') return enviar({ effective_status: 'ACTIVE', creative: { id: 'cr2' } });
    if (p === 'cr1' || p === 'cr2') {
      // Como o Meta real pode fazer: recusa um campo do pedido completo.
      if (q.get('fields')?.includes('asset_feed_spec') && recusarCamposCompletos) return enviar({ error: { code: 100, message: 'Tried accessing nonexisting field' } }, 400);
      return enviar(p === 'cr1'
        ? { object_type: 'PHOTO', image_url: 'https://scontent.xx.fbcdn.net/foto.jpg', title: 'Botox', body: 'Agende já' }
        : { object_type: 'VIDEO', video_id: 'v9', thumbnail_url: 'https://evil.example.com/x.jpg', instagram_permalink_url: 'https://www.instagram.com/p/abc/' });
    }
    if (p === 'v9') return enviar({ source: 'https://video.xx.fbcdn.net/v.mp4', picture: 'https://scontent.xx.fbcdn.net/capa.jpg' });
    if (q.get('level') === 'ad') {
      return enviar({ data: [
        { ad_id: 'ad1', ad_name: 'Foto antes/depois', campaign_name: 'Botox WhatsApp', spend: '60.00', impressions: '6000', inline_link_clicks: '50', actions: acoes(4) },
        { ad_id: 'ad2', ad_name: 'Vídeo depoimento', campaign_name: 'Botox WhatsApp', spend: '40.00', impressions: '4000', inline_link_clicks: '50', actions: acoes(6),
          video_play_actions: [{ action_type: 'video_view', value: '900' }] },
      ] });
    }
    if (p === 'act_123456789/campaigns') return enviar({ data: [{ id: 'c1', effective_status: 'ACTIVE' }, { id: 'c2', effective_status: 'PAUSED' }] });
    if (p !== 'act_123456789/insights') return enviar({ error: { code: 100, message: 'Unknown path' } }, 400);
    if (q.get('time_increment') === '1') {
      return enviar({ data: [{ date_start: '2026-12-02', spend: '50.00', inline_link_clicks: '40', actions: acoes(5) }] });
    }
    if (q.get('level') === 'campaign') {
      return enviar({ data: [
        { campaign_id: 'c2', campaign_name: 'Remarketing', spend: '20.00', impressions: '2000', inline_link_clicks: '30', actions: acoes(2) },
        { campaign_id: 'c1', campaign_name: 'Botox WhatsApp', spend: '80.00', impressions: '8000', inline_link_clicks: '70', frequency: '1.8', actions: acoes(8, 1) },
      ] });
    }
    if (q.get('breakdowns') === 'age,gender') {
      return enviar({ data: [
        { age: '25-34', gender: 'female', spend: '60.00', actions: acoes(7) },
        { age: '35-44', gender: 'male', spend: '40.00', actions: acoes(3) },
      ] });
    }
    if (q.get('breakdowns') === 'publisher_platform') {
      return enviar({ data: [{ publisher_platform: 'instagram', spend: '70.00', actions: acoes(8) }, { publisher_platform: 'facebook', spend: '30.00', actions: acoes(2) }] });
    }
    const range = JSON.parse(q.get('time_range') ?? '{}') as { since: string };
    if (range.since === '2026-12-01') {
      return enviar({ data: [{ spend: '100.00', impressions: '10000', reach: '6000', frequency: '1.67', inline_link_clicks: '100', clicks: '180',
        actions: [...acoes(10, 1), { action_type: 'instagram_profile_follow', value: '12' }, { action_type: 'instagram_profile_visit', value: '75' }] }] });
    }
    return enviar({ data: [{ spend: '80.00', impressions: '9000', reach: '5000', inline_link_clicks: '60', actions: acoes(6) }] });
  });
  await new Promise<void>((r) => mock.listen(0, r));
  // Evolution API FALSA para o número da agência (grupos e envio de texto).
  evo = createServer((req, res) => {
    let dados = '';
    req.on('data', (c) => { dados += c; });
    req.on('end', () => {
      const u = new URL(req.url ?? '/', 'http://x');
      pedidosEvo.push({ caminho: u.pathname, apikey: req.headers['apikey'] as string | undefined, corpo: dados ? JSON.parse(dados) : {} });
      res.writeHead(u.pathname.startsWith('/message/') ? 201 : 200, { 'content-type': 'application/json' });
      if (u.pathname === '/group/fetchAllGroups/crm-l7-agencia') {
        return res.end(JSON.stringify([
          { id: '120363111111111111@g.us', subject: 'L7 + Clínica Aurora', size: 5 },
          { id: '120363222222222222@g.us', subject: 'Equipe L7', size: 3 },
          { id: '5511999999999@s.whatsapp.net', subject: 'não é grupo' },
        ]));
      }
      res.end(JSON.stringify({ key: { id: 'EVREL1', fromMe: true } }));
    });
  });
  await new Promise<void>((r) => evo.listen(0, r));
  b = await criarBancoTeste('exclusao_marca_anuncios');
  api = await subirApi(b);
  api.opcoes.meta = { graphUrl: `http://127.0.0.1:${(mock.address() as { port: number }).port}`, versao: 'v25.0' };
  agencia = await api.entrar('agencia@l7.demo');
  patricia = await api.entrar('patricia@aurora.demo');
  bruno = await api.entrar('bruno@aurora.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
  await new Promise<void>((r) => mock.close(() => r()));
  evo.closeAllConnections();
  await new Promise<void>((r) => evo.close(() => r()));
});

/** Navegador mínimo com pote de cookies (para o acesso de suporte da agência). */
function navegador() {
  const pote = new Map<string, string>();
  async function chamar(metodo: string, caminho: string, corpo?: unknown) {
    const resp = await fetch(`${api.base}${caminho}`, {
      method: metodo,
      headers: {
        cookie: [...pote].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
    });
    for (const c of resp.headers.getSetCookie()) {
      const [par, ...attrs] = c.split(';');
      const [k, v] = par!.split('=') as [string, string];
      if (attrs.some((a) => a.trim() === 'Max-Age=0')) pote.delete(k.trim());
      else pote.set(k.trim(), v ?? '');
    }
    const t = await resp.text();
    return { status: resp.status, corpo: t ? JSON.parse(t) : null };
  }
  return { get: (c: string) => chamar('GET', c), post: (c: string, corpo: unknown = {}) => chamar('POST', c, corpo) };
}

describe('excluir cliente da agência', () => {
  test('exige operador, cliente bloqueado e o nome digitado; apaga tudo só daquele cliente', async () => {
    const lista = (await agencia.get('/api/plataforma/clientes')).corpo as { id: string; nome: string; daAgencia: boolean }[];
    const horizonte = lista.find((c) => c.nome === 'Loja Horizonte Móveis')!;
    const propria = lista.find((c) => c.daAgencia)!;
    const contatosAurora = Number((await b.admin.query(
      "SELECT count(*) FROM contato c JOIN empresa e ON e.id = c.empresa_id WHERE e.nome = 'Clínica Aurora Estética'")).rows[0].count);
    assert.ok(Number((await b.admin.query('SELECT count(*) FROM mensagem WHERE empresa_id = $1', [horizonte.id])).rows[0].count) > 0);

    // Não-operador não apaga.
    assert.equal((await patricia.post(`/api/plataforma/clientes/${horizonte.id}/excluir`, { confirmacao: horizonte.nome })).status, 403);
    // Sem bloquear antes, não apaga.
    const semBloqueio = await agencia.post(`/api/plataforma/clientes/${horizonte.id}/excluir`, { confirmacao: horizonte.nome });
    assert.equal(semBloqueio.status, 422);
    assert.match(semBloqueio.corpo.mensagem, /Bloqueie/);
    assert.equal((await agencia.post(`/api/plataforma/clientes/${horizonte.id}/bloquear`, { bloquear: true })).status, 204);
    // Nome errado, não apaga.
    assert.equal((await agencia.post(`/api/plataforma/clientes/${horizonte.id}/excluir`, { confirmacao: 'Outra loja' })).status, 422);
    // A própria agência nunca.
    assert.equal((await agencia.post(`/api/plataforma/clientes/${propria.id}/excluir`, { confirmacao: propria.nome })).status, 422);

    const ok = await agencia.post(`/api/plataforma/clientes/${horizonte.id}/excluir`, { confirmacao: '  loja horizonte móveis ' });
    assert.equal(ok.status, 204, JSON.stringify(ok.corpo));

    // Nenhuma linha com o empresa_id dele sobrou em tabela nenhuma.
    const tabelas = (await b.admin.query(
      `SELECT c.relname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attname = 'empresa_id' AND NOT a.attisdropped
          AND c.relname <> 'empresa_excluida'`)).rows.map((r: { relname: string }) => r.relname);
    for (const t of tabelas) {
      const n = Number((await b.admin.query(`SELECT count(*) FROM ${t} WHERE empresa_id = $1`, [horizonte.id])).rows[0].count);
      assert.equal(n, 0, `sobrou dado em ${t}`);
    }
    assert.equal((await b.admin.query('SELECT 1 FROM empresa WHERE id = $1', [horizonte.id])).rowCount, 0);
    assert.equal((await b.admin.query("SELECT 1 FROM credencial WHERE email = 'diego@horizonte.demo'")).rowCount, 0);
    const registro = (await b.admin.query('SELECT nome FROM empresa_excluida WHERE empresa_id = $1', [horizonte.id])).rows[0];
    assert.equal(registro.nome, 'Loja Horizonte Móveis');

    // Os outros clientes continuam intactos.
    const depois = Number((await b.admin.query(
      "SELECT count(*) FROM contato c JOIN empresa e ON e.id = c.empresa_id WHERE e.nome = 'Clínica Aurora Estética'")).rows[0].count);
    assert.equal(depois, contatosAurora);
    assert.equal((await patricia.get('/api/contatos')).status, 200);
    const nomes = ((await agencia.get('/api/plataforma/clientes')).corpo as { nome: string }[]).map((c) => c.nome);
    assert.ok(!nomes.includes('Loja Horizonte Móveis'));
  });
});

describe('marca do cliente', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

  test('admin salva nome, cor e logo; sessão mostra; atendente não muda; outra empresa não vê', async () => {
    assert.equal((await bruno.post('/api/marca', { nome: 'Invasão' })).status, 403);
    const r = await patricia.post('/api/marca', {
      nome: 'Aurora', subtitulo: 'Estética avançada', cor: '#C2185B', logo: { base64: PNG.toString('base64'), mime: 'image/png' },
    });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    const s = (await bruno.get('/api/sessao')).corpo;
    assert.equal(s.marca.nome, 'Aurora');
    assert.equal(s.marca.cor, '#C2185B');
    assert.ok(s.marca.logoVersao);
    const logo = await bruno.arquivo('/api/marca/logo');
    assert.equal(logo.status, 200);
    assert.equal(logo.headers.get('content-type'), 'image/png');
    assert.ok(logo.dados.equals(PNG));

    // Mudar só o nome mantém o logo.
    await patricia.post('/api/marca', { nome: 'Aurora Clínica', cor: '#C2185B' });
    assert.equal((await bruno.arquivo('/api/marca/logo')).status, 200);
    // Agência não enxerga a marca do cliente na própria sessão.
    assert.equal((await agencia.get('/api/sessao')).corpo.marca.nome, null);
    assert.equal((await agencia.arquivo('/api/marca/logo')).status, 404);
    // Remover o logo.
    await patricia.post('/api/marca', { nome: 'Aurora Clínica', logo: null });
    assert.equal((await bruno.get('/api/sessao')).corpo.marca.logoVersao, null);
  });

  test('recusa arquivo que não é imagem, SVG com script e cor inválida', async () => {
    const falso = await patricia.post('/api/marca', { nome: 'x', logo: { base64: Buffer.from('não sou png').toString('base64'), mime: 'image/png' } });
    assert.equal(falso.status, 422);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    assert.equal((await patricia.post('/api/marca', { nome: 'x', logo: { base64: Buffer.from(svg).toString('base64'), mime: 'image/svg+xml' } })).status, 422);
    assert.equal((await patricia.post('/api/marca', { cor: 'vermelho' })).status, 400);
  });
});

describe('painel de anúncios do Meta', () => {
  test('conta normalizada a partir do número, act_ ou link do Gerenciador', () => {
    assert.equal(normalizarConta('123456789'), 'act_123456789');
    assert.equal(normalizarConta('act_123456789'), 'act_123456789');
    assert.equal(normalizarConta('https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=123456789&nav_entry_point=x'), 'act_123456789');
    assert.equal(normalizarConta('abc'), null);
  });

  test('métricas: CTR, CPC, CPM e conversas calculados da linha do Meta', () => {
    const m = metricas({ spend: '100.00', impressions: '10000', inline_link_clicks: '100', actions: acoes(10, 2) });
    assert.equal(m.investimentoCents, 10000);
    assert.equal(m.ctrPct, 1);
    assert.equal(m.cpcCents, 100);
    assert.equal(m.cpmCents, 1000);
    assert.equal(m.conversas, 10);
    assert.equal(m.leadsMeta, 2);
  });

  test('sem conexão: avisa; atendente não vê; token nunca volta para a tela', async () => {
    assert.equal((await patricia.get('/api/anuncios?de=2026-12-01&ate=2026-12-07')).status, 409);
    assert.equal((await bruno.get('/api/anuncios?de=2026-12-01&ate=2026-12-07')).status, 403);
    assert.equal((await bruno.post('/api/integracoes/meta-anuncios', { conta: '123456789', token: TOKEN })).status, 403);
    assert.equal((await patricia.post('/api/integracoes/meta-anuncios', { conta: 'abcdefg', token: TOKEN })).status, 422);
    const r = await patricia.post('/api/integracoes/meta-anuncios', { conta: '123456789', token: TOKEN });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.contaId, 'act_123456789');
    assert.ok(!JSON.stringify(r.corpo).includes(TOKEN));
    const banco = (await b.admin.query('SELECT token_cifrado FROM integracao_meta_anuncios')).rows[0];
    assert.ok(!String(banco.token_cifrado).includes(TOKEN));
  });

  test('painel: totais, período anterior, dias, campanhas, público e cruzamento com o CRM', async () => {
    pedidos.length = 0;
    const r = await patricia.get('/api/anuncios?de=2026-12-01&ate=2026-12-07');
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    const p = r.corpo;
    assert.ok(pedidos.every((x) => x.auth === `Bearer ${TOKEN}`));
    assert.equal(p.conta.nome, 'Conta Aurora');
    assert.equal(p.atual.investimentoCents, 10000);
    assert.equal(p.atual.conversas, 10);

    // Período anterior: os 7 dias antes de 01/12.
    const ant = pedidos.find((x) => x.params.get('time_range')?.includes('2026-11-24'));
    assert.ok(ant, 'pediu o período anterior');
    assert.equal(JSON.parse(ant!.params.get('time_range')!).until, '2026-11-30');
    assert.equal(p.porDia.length, 7);
    assert.equal(p.porDia[1].investimentoCents, 5000);
    assert.equal(p.campanhas[0].nome, 'Botox WhatsApp');
    assert.equal(p.campanhas[0].status, 'ACTIVE');
    assert.equal(typeof p.crm.leadsTotal, 'number');

    // O dono da clínica recebe o relatório do cliente: sem comparação nem análise.
    assert.equal(p.visao, 'cliente');
    assert.equal(p.anterior, null);
    assert.deepEqual(p.publico, []);
    assert.deepEqual(p.plataformas, []);
    // Métricas do relatório.
    assert.equal(p.atual.cliques, 180);
    assert.equal(p.atual.seguidores, 12);
    assert.equal(p.atual.visitasPerfil, 75);
    // Criativos: menor custo por resultado primeiro (vídeo: R$ 6,67 < foto: R$ 15).
    assert.equal(p.criterioCriativos, 'custo_resultado');
    assert.deepEqual(p.criativos.map((c: { id: string }) => c.id), ['ad2', 'ad1']);
    const [video, foto] = p.criativos;
    assert.equal(video.tipo, 'video');
    assert.equal(video.videoUrl, 'https://video.xx.fbcdn.net/v.mp4');
    // Endereço fora do CDN do Meta é descartado; fica a capa do vídeo.
    assert.equal(video.imagemUrl, 'https://scontent.xx.fbcdn.net/capa.jpg');
    assert.equal(video.linkPublicacao, 'https://www.instagram.com/p/abc/');
    assert.equal(video.metricas.reproducoesVideo, 900);
    // Prévia oficial do Meta (plano B: feed do Facebook), com &amp; desfeito.
    assert.equal(video.previaUrl, 'https://www.facebook.com/ads/api/preview_iframe.php?d=AQ123&t=AQ456');
    assert.equal(foto.previaUrl, null);
    assert.ok(!pedidos.some((x) => x.caminho.endsWith('ad1/previews')), 'foto não pede prévia de vídeo');
    assert.equal(foto.tipo, 'imagem');
    assert.equal(foto.texto, 'Agende já');
    assert.ok(!JSON.stringify(p).includes(TOKEN));

    // Segunda leitura em seguida: vem da memória, sem nova chamada ao Meta.
    const antes = pedidos.length;
    assert.equal((await patricia.get('/api/anuncios?de=2026-12-01&ate=2026-12-07')).status, 200);
    assert.equal(pedidos.length, antes);
  });

  test('criativos: se o Meta recusa o pedido completo, tenta com o mínimo e mantém a imagem', async () => {
    recusarCamposCompletos = true;
    try {
      const r = await patricia.get('/api/anuncios?de=2026-12-08&ate=2026-12-09');
      assert.equal(r.status, 200, JSON.stringify(r.corpo));
      const foto = r.corpo.criativos.find((c: { id: string }) => c.id === 'ad1');
      assert.equal(foto.imagemUrl, 'https://scontent.xx.fbcdn.net/foto.jpg');
      const video = r.corpo.criativos.find((c: { id: string }) => c.id === 'ad2');
      assert.equal(video.videoUrl, 'https://video.xx.fbcdn.net/v.mp4');
    } finally {
      recusarCamposCompletos = false;
    }
  });

  test('a agência vê a análise completa e pode ver como o cliente vê', async () => {
    const nav = navegador();
    const entrou = await nav.post('/api/sessao', { email: 'agencia@l7.demo', senha: SENHA_DEMO });
    assert.equal(entrou.status, 204, JSON.stringify(entrou.corpo));
    const lista = (await nav.get('/api/plataforma/clientes')).corpo as { id: string; nome: string }[];
    const aurora = lista.find((c) => c.nome === 'Clínica Aurora Estética')!;
    assert.equal((await nav.post(`/api/plataforma/clientes/${aurora.id}/acessar`)).status, 204);
    const r = await nav.get('/api/anuncios?de=2026-12-01&ate=2026-12-07');
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.visao, 'agencia');
    assert.equal(r.corpo.anterior.investimentoCents, 8000);
    assert.equal(r.corpo.publico.length, 2);
    assert.equal(r.corpo.publico[0].genero, 'feminino');
    assert.equal(r.corpo.plataformas[0].plataforma, 'instagram');
    const comoCliente = await nav.get('/api/anuncios?de=2026-12-01&ate=2026-12-07&como=cliente');
    assert.equal(comoCliente.corpo.visao, 'cliente');
    assert.equal(comoCliente.corpo.anterior, null);
    // O cliente não consegue pedir a análise da agência.
    const tentativa = await patricia.get('/api/anuncios?de=2026-12-01&ate=2026-12-07&como=agencia');
    assert.equal(tentativa.corpo.visao, 'cliente');
    assert.equal(tentativa.corpo.anterior, null);
  });

  test('prévia: só aceita o iframe de www.facebook.com/ads/api/preview_iframe.php', () => {
    const corpo = (src: string) => ({ data: [{ body: `<iframe src="${src}"></iframe>` }] });
    assert.equal(urlPrevia(corpo('https://www.facebook.com/ads/api/preview_iframe.php?d=1')), 'https://www.facebook.com/ads/api/preview_iframe.php?d=1');
    assert.equal(urlPrevia(corpo('https://evil.example.com/ads/api/preview_iframe.php?d=1')), null);
    assert.equal(urlPrevia(corpo('https://www.facebook.com/login.php')), null);
    assert.equal(urlPrevia(corpo('http://www.facebook.com/ads/api/preview_iframe.php')), null);
    assert.equal(urlPrevia({}), null);
  });

  test('relatório semanal: texto no formato da L7, sem linha vazia de dado', () => {
    const m = (x: Partial<MetricasAnuncioDTO>): MetricasAnuncioDTO => ({
      investimentoCents: 0, impressoes: 0, alcance: 0, frequencia: null, cliquesLink: 0, ctrPct: null, cpcCents: null, cpmCents: null,
      conversas: 0, leadsMeta: 0, comprasMeta: 0, valorComprasMetaCents: 0, cliques: 0, visitasPerfil: null, seguidores: null, reproducoesVideo: 0, ...x,
    });
    const p = {
      de: '2026-11-20', ate: '2026-11-26', conta: { id: 'act_1', nome: 'x', moeda: 'BRL' },
      atual: m({ investimentoCents: 239500, alcance: 95331, impressoes: 284563, frequencia: 2.99, leadsMeta: 22, cpmCents: 842,
        cliquesLink: 4462, ctrPct: 1.64, cpcCents: 54, conversas: 33, visitasPerfil: 4305, seguidores: 400 }),
      campanhas: [
        { id: 'c1', nome: 'Mensagens', status: 'ACTIVE', ...m({ investimentoCents: 62995, conversas: 33, leadsMeta: 22, visitasPerfil: 0 }) },
        { id: 'c2', nome: '[DESC] Perfil', status: 'ACTIVE', ...m({ investimentoCents: 176505, visitasPerfil: 4305 }) },
      ],
      crm: { leadsAnuncio: 0, leadsTotal: 0, vendasAnuncio: 0, receitaAnuncioCents: 0 },
    } as unknown as AnunciosMetaDTO;
    assert.equal(textoRelatorio(p, 'Dra. Damares'), [
      'Olá pessoal, segue nosso relatório:', '',
      '📌 Relatório Semanal – Dra. Damares', '📆 Período: 20/11 a 26/11', '',
      '📌 Investimento total: R$ 2.395,00', '📌 Alcance: 95.331', '📌 Impressões: 284.563', '📌 Frequência: 2,99',
      '📌 Leads: 22', '📌 Custo por lead: R$ 108,86', '📌 CPM médio: R$ 8,42', '📌 Cliques no link: 4.462',
      '📌 CTR médio: 1,64%', '📌 CPC médio: R$ 0,54', '📌 Conversas iniciadas (WhatsApp): 33', '📌 Custo por conversa: R$ 72,58',
      '📌 Campanha de Descoberta', '📌 Visitas ao perfil: 4.305', '📌 Custo por visita: R$ 0,41', '📌 Novos seguidores geral: 400',
    ].join('\n'));
    // Conta só de WhatsApp, sem perfil: nada de leads, visitas ou seguidores inventados.
    const so = { ...p, atual: m({ investimentoCents: 10000, alcance: 10, impressoes: 100, conversas: 4, cpmCents: 100000 }), campanhas: [] } as AnunciosMetaDTO;
    const t = textoRelatorio(so, 'X');
    assert.match(t, /Custo por conversa: R\$ 25,00/);
    assert.doesNotMatch(t, /Leads|Visitas|seguidores|Descoberta|Cliques/);
    // Últimos 7 dias completos, no fuso da empresa (às 01h UTC ainda é "ontem" em São Paulo).
    assert.deepEqual(ultimos7Dias('America/Sao_Paulo', new Date('2026-12-10T01:00:00Z')), { de: '2026-12-02', ate: '2026-12-08' });
  });

  test('relatório semanal: só a agência gera; envia do número da agência para o grupo do cliente', async () => {
    // Cliente (admin da Aurora) não gera nem envia.
    assert.equal((await patricia.get('/api/anuncios/relatorio')).status, 403);
    assert.equal((await patricia.post('/api/anuncios/relatorio/enviar', { texto: 'oi' })).status, 403);
    assert.equal((await patricia.post('/api/anuncios/relatorio/grupo', { jid: '120363111111111111@g.us' })).status, 403);

    const nav = navegador();
    assert.equal((await nav.post('/api/sessao', { email: 'agencia@l7.demo', senha: SENHA_DEMO })).status, 204);
    const lista = (await nav.get('/api/plataforma/clientes')).corpo as { id: string; nome: string; daAgencia: boolean }[];
    const aurora = lista.find((c) => c.nome === 'Clínica Aurora Estética')!;
    const propria = lista.find((c) => c.daAgencia)!;
    assert.equal((await nav.post(`/api/plataforma/clientes/${aurora.id}/acessar`)).status, 204);

    // Sem WhatsApp da agência conectado: gera o texto, mas avisa que não dá para enviar.
    api.opcoes.evolutionApi = { serverUrl: `http://127.0.0.1:${(evo.address() as { port: number }).port}`, apiKey: 'global' };
    let r = await nav.get('/api/anuncios/relatorio');
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.match(r.corpo.texto, /^Olá pessoal, segue nosso relatório:\n\n📌 Relatório Semanal – .+\n📆 Período: \d\d\/\d\d a \d\d\/\d\d\n/);
    assert.match(r.corpo.texto, /📌 Investimento total: R\$ 80,00/);
    assert.match(r.corpo.texto, /📌 Custo por conversa: R\$ 13,33/);
    assert.equal(r.corpo.grupo, null);
    assert.equal(r.corpo.envioDisponivel, false);
    assert.match(r.corpo.motivoSemEnvio, /WhatsApp da agência/);
    assert.equal((await nav.post('/api/anuncios/relatorio/enviar', { texto: 'oi' })).status, 422, 'sem grupo não envia');

    // Conecta (no banco) o número da agência — na empresa da AGÊNCIA, não na do cliente.
    await b.admin.query(
      `INSERT INTO instancia_whatsapp (empresa_id, provedor, provedor_instancia_id, nome, numero, estado, status_conexao, token_cifrado)
       VALUES ($1, 'evolution_api', 'crm-l7-agencia', 'L7', '5511900000000', 'ativa', 'conectado', $2)`,
      [propria.id, cifrarCredencial('token-da-agencia', CHAVE_MESTRA_TESTE)]);
    try {
      const grupos = await nav.get('/api/anuncios/relatorio/grupos');
      assert.equal(grupos.status, 200, JSON.stringify(grupos.corpo));
      assert.deepEqual(grupos.corpo.map((g: { nome: string }) => g.nome), ['Equipe L7', 'L7 + Clínica Aurora']);
      assert.equal(pedidosEvo.at(-1)!.apikey, 'token-da-agencia');

      assert.equal((await nav.post('/api/anuncios/relatorio/grupo', { jid: '5511999999999@s.whatsapp.net' })).status, 422);
      assert.equal((await nav.post('/api/anuncios/relatorio/grupo', { jid: '120363111111111111@g.us', nome: 'L7 + Clínica Aurora' })).status, 204);
      r = await nav.get('/api/anuncios/relatorio');
      assert.deepEqual(r.corpo.grupo, { jid: '120363111111111111@g.us', nome: 'L7 + Clínica Aurora' });
      assert.equal(r.corpo.envioDisponivel, true);

      const texto = `${r.corpo.texto}\n\nObs.: semana com feriado.`;
      const env = await nav.post('/api/anuncios/relatorio/enviar', { texto });
      assert.equal(env.status, 204, JSON.stringify(env.corpo));
      const envio = pedidosEvo.at(-1)!;
      assert.equal(envio.caminho, '/message/sendText/crm-l7-agencia');
      assert.equal(envio.apikey, 'token-da-agencia');
      assert.deepEqual(envio.corpo, { number: '120363111111111111@g.us', text: texto });
      r = await nav.get('/api/anuncios/relatorio');
      assert.ok(r.corpo.ultimoEnvioEm);

      // O grupo fica gravado no cliente (RLS), não na agência.
      const linhas = (await b.admin.query('SELECT empresa_id FROM relatorio_anuncios_grupo')).rows;
      assert.deepEqual(linhas.map((l) => l.empresa_id), [aurora.id]);
      // Nenhuma mensagem de grupo vira conversa no CRM da agência.
      assert.equal(Number((await b.admin.query("SELECT count(*) FROM contato WHERE telefone_e164 LIKE '+120363%'")).rows[0].count), 0);
    } finally {
      await b.admin.query("DELETE FROM instancia_whatsapp WHERE provedor_instancia_id = 'crm-l7-agencia'");
      api.opcoes.evolutionApi = undefined;
    }
  });

  test('token vencido: mensagem clara, sem eco do token', async () => {
    erroMeta = { status: 400, corpo: { error: { code: 190, message: `Invalid OAuth access token ${TOKEN}` } } };
    try {
      const r = await patricia.get('/api/anuncios?de=2026-11-01&ate=2026-11-07');
      assert.equal(r.status, 502);
      assert.match(r.corpo.mensagem, /expirou/);
      assert.ok(!JSON.stringify(r.corpo).includes(TOKEN));
    } finally {
      erroMeta = null;
    }
  });

  test('desconectar apaga a conexão', async () => {
    assert.equal((await patricia.post('/api/integracoes/meta-anuncios/excluir', {})).status, 204);
    assert.equal((await patricia.get('/api/integracoes/meta-anuncios')).corpo.configurada, false);
  });
});
