/**
 * Testes de integração — excluir cliente da agência, marca do cliente e painel
 * de anúncios do Meta. O Meta aqui é um servidor FALSO (mock) que imita o
 * /insights da Marketing API: prova a lógica e as contas, não que o Meta real
 * responde assim — isso só o teste com a conta de anúncios do Patrick prova.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';
import { metricas, normalizarConta } from '../../server/servicos/anuncios-meta.ts';

const TOKEN = 'EAAtesteTokenAnuncios1234567890abcdef';
let b: BancoTeste;
let api: ApiTeste;
let agencia: Cliente;
let patricia: Cliente;
let bruno: Cliente;
let mock: Server;
const pedidos: { caminho: string; params: URLSearchParams; auth: string | undefined }[] = [];
let erroMeta: { status: number; corpo: unknown } | null = null;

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
      return enviar({ data: [{ spend: '100.00', impressions: '10000', reach: '6000', frequency: '1.67', inline_link_clicks: '100', actions: acoes(10, 1) }] });
    }
    return enviar({ data: [{ spend: '80.00', impressions: '9000', reach: '5000', inline_link_clicks: '60', actions: acoes(6) }] });
  });
  await new Promise<void>((r) => mock.listen(0, r));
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
});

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
    assert.equal(p.anterior.investimentoCents, 8000);
    // Período anterior: os 7 dias antes de 01/12.
    const ant = pedidos.find((x) => x.params.get('time_range')?.includes('2026-11-24'));
    assert.ok(ant, 'pediu o período anterior');
    assert.equal(JSON.parse(ant!.params.get('time_range')!).until, '2026-11-30');
    assert.equal(p.porDia.length, 7);
    assert.equal(p.porDia[1].investimentoCents, 5000);
    assert.equal(p.campanhas[0].nome, 'Botox WhatsApp');
    assert.equal(p.campanhas[0].status, 'ACTIVE');
    assert.equal(p.publico.length, 2);
    assert.equal(p.publico[0].genero, 'feminino');
    assert.equal(p.plataformas[0].plataforma, 'instagram');
    assert.equal(typeof p.crm.leadsTotal, 'number');

    // Segunda leitura em seguida: vem da memória, sem nova chamada ao Meta.
    const antes = pedidos.length;
    assert.equal((await patricia.get('/api/anuncios?de=2026-12-01&ate=2026-12-07')).status, 200);
    assert.equal(pedidos.length, antes);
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
