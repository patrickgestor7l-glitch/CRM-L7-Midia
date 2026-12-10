/**
 * Testes de integração — Google Agenda. Roda contra um GOOGLE FALSO (servidor
 * local imitando OAuth e Calendar API): prova a lógica (conexão, criar/mudar/
 * apagar evento, token cifrado, erro), não a conexão com o Google de verdade.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { sincronizarTodos, type ConfigGoogle } from '../../server/servicos/google-agenda.ts';
import { CHAVE_MESTRA_TESTE, criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

let b: BancoTeste;
let api: ApiTeste;
let admin: Cliente;
let atendente: Cliente;
let horizonte: Cliente;
let mock: Server;
let cfg: ConfigGoogle;

interface Chamada { metodo: string; caminho: string; auth: string | undefined; corpo: any }
const chamadas: Chamada[] = [];
const eventos = new Map<string, any>();
let recusarRefresh = false;
let seq = 0;

before(async () => {
  b = await criarBancoTeste('google_agenda');
  api = await subirApi(b);
  admin = await api.entrar('patricia@aurora.demo');
  atendente = await api.entrar('bruno@aurora.demo');
  horizonte = await api.entrar('diego@horizonte.demo');
  mock = createServer((req, res) => {
    let txt = '';
    req.on('data', (d) => { txt += d; });
    req.on('end', () => {
      const u = new URL(req.url!, 'http://x');
      const corpo = req.headers['content-type']?.includes('json') ? JSON.parse(txt || '{}') : Object.fromEntries(new URLSearchParams(txt));
      chamadas.push({ metodo: req.method!, caminho: u.pathname, auth: req.headers.authorization, corpo });
      const json = (s: number, o: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (u.pathname === '/token') {
        if (corpo.grant_type === 'authorization_code') {
          if (corpo.code !== 'codigo-bom') return json(400, { error: 'invalid_grant' });
          const idToken = `x.${Buffer.from(JSON.stringify({ email: 'patricia@gmail.test' })).toString('base64url')}.y`;
          return json(200, { access_token: 'acesso-1', refresh_token: 'REFRESH-SECRETO-123', expires_in: 3600, id_token: idToken, scope: 'openid email https://www.googleapis.com/auth/calendar.events' });
        }
        if (recusarRefresh) return json(400, { error: 'invalid_grant' });
        return json(200, { access_token: 'acesso-2', expires_in: 3600 });
      }
      if (u.pathname === '/revoke') return json(200, {});
      const m = /^\/calendar\/v3\/calendars\/primary\/events(?:\/(.+))?$/.exec(u.pathname);
      if (!m) return json(404, {});
      if (req.method === 'POST') { const id = `ev${++seq}`; eventos.set(id, corpo); return json(200, { id }); }
      if (!eventos.has(m[1]!)) return json(404, {});
      if (req.method === 'PATCH') { eventos.set(m[1]!, corpo); return json(200, { id: m[1] }); }
      if (req.method === 'DELETE') { eventos.delete(m[1]!); res.writeHead(204); return res.end(); }
      json(405, {});
    });
  });
  await new Promise<void>((r) => mock.listen(0, r));
  const base = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;
  cfg = {
    clientId: 'cliente-teste', clientSecret: 'segredo-teste', redirectUri: `${api.opcoes.baseUrl}/api/google-agenda/retorno`,
    authUrl: `${base}/auth`, tokenUrl: `${base}/token`, revokeUrl: `${base}/revoke`, apiUrl: base,
  };
});

after(async () => {
  await new Promise<void>((r) => mock.close(() => r()));
  await api.fechar();
  await b.fechar();
});

const sync = () => sincronizarTodos(cfg, CHAVE_MESTRA_TESTE, 'https://crm.exemplo');
async function conectar(c: Cliente, code = 'codigo-bom'): Promise<string> {
  const r = await c.post('/api/google-agenda/conectar', {});
  assert.equal(r.status, 200, JSON.stringify(r.corpo));
  const url = new URL(r.corpo.url);
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.match(url.searchParams.get('scope')!, /calendar\.events/);
  const estado = url.searchParams.get('state')!;
  // Volta do Google SEM cookie (como acontece de verdade com SameSite=Strict).
  const volta = await fetch(`${api.opcoes.baseUrl}/api/google-agenda/retorno?code=${code}&state=${encodeURIComponent(estado)}`);
  assert.equal(volta.status, 200);
  const html = await volta.text();
  assert.ok(!/sandbox/.test(volta.headers.get('content-security-policy') ?? ''), 'sem sandbox, senão o cookie não volta');
  return /google=(\w+)/.exec(html)![1]!;
}

describe('Google Agenda', () => {
  test('sem as chaves do Google no servidor, a função fica escondida', async () => {
    api.opcoes.google = null;
    const r = await admin.get('/api/google-agenda');
    assert.equal(r.status, 200);
    assert.equal(r.corpo.disponivel, false);
    assert.equal((await admin.post('/api/google-agenda/conectar', {})).status, 409);
    api.opcoes.google = cfg;
  });

  test('conectar: código de uso único, token cifrado, e-mail da conta', async () => {
    assert.equal(await conectar(admin, 'codigo-ruim'), 'falhou');
    assert.equal(await conectar(admin), 'ok');
    // Reusar o mesmo código de volta não vale.
    const r = await fetch(`${api.opcoes.baseUrl}/api/google-agenda/retorno?code=codigo-bom&state=inventado`);
    assert.match(await r.text(), /google=expirado/);
    const st = (await admin.get('/api/google-agenda')).corpo;
    assert.equal(st.conectado, true);
    assert.equal(st.email, 'patricia@gmail.test');
    assert.ok(!JSON.stringify(st).includes('REFRESH'), 'token nunca volta para a tela');
    const linha = (await b.admin.query('SELECT refresh_token_cifrado FROM google_agenda_conexao')).rows[0];
    assert.ok(!linha.refresh_token_cifrado.includes('REFRESH-SECRETO'), 'guardado cifrado');
    // Cada um vê só a própria conexão; outra empresa não vê nada.
    assert.equal((await atendente.get('/api/google-agenda')).corpo.conectado, false);
    assert.equal((await horizonte.get('/api/google-agenda')).corpo.conectado, false);
  });

  test('atividade vira evento; muda junto; cancelada sai; de outra pessoa não entra', async () => {
    const contato = (await admin.post('/api/contatos', { nome: 'Rita Agenda', telefone: '(31) 98888-1212' })).corpo;
    const vence = new Date(Date.now() + 2 * 86400_000);
    const at = (await admin.post('/api/atividades', { contatoId: contato.id, tipo: 'consulta', venceEm: vence.toISOString(), duracaoMin: 60, titulo: 'Avaliação' })).corpo;
    const daEquipe = (await atendente.post('/api/atividades', { contatoId: contato.id, tipo: 'retorno', venceEm: vence.toISOString() })).corpo;
    assert.ok(daEquipe.id);
    chamadas.length = 0;
    await sync();
    const criados = chamadas.filter((c) => c.metodo === 'POST' && c.caminho.endsWith('/events'));
    assert.equal(criados.length, 1, 'só a atividade da Patrícia');
    const ev = criados[0]!;
    assert.equal(ev.auth, 'Bearer acesso-2');
    assert.equal(ev.corpo.summary, 'Consulta · Rita Agenda — Avaliação');
    assert.equal(ev.corpo.start.dateTime, vence.toISOString());
    assert.equal(ev.corpo.end.dateTime, new Date(vence.getTime() + 3600_000).toISOString());
    assert.match(ev.corpo.description, /WhatsApp: \+5531988881212/);

    chamadas.length = 0;
    await sync();
    assert.equal(chamadas.filter((c) => c.caminho.includes('/calendar/')).length, 0, 'nada mudou: não chama o Google');

    const nova = new Date(Date.now() + 3 * 86400_000);
    await admin.patch(`/api/atividades/${at.id}`, { venceEm: nova.toISOString() });
    await sync();
    assert.equal(chamadas.filter((c) => c.metodo === 'PATCH').length, 1);
    assert.equal([...eventos.values()][0].start.dateTime, nova.toISOString());

    // Apagaram o evento direto no Google: o CRM recria.
    eventos.clear();
    await admin.patch(`/api/atividades/${at.id}`, { titulo: 'Avaliação facial' });
    await sync();
    assert.equal(eventos.size, 1);

    await admin.patch(`/api/atividades/${at.id}`, { estado: 'cancelada' });
    await sync();
    assert.equal(eventos.size, 0, 'cancelada some da agenda');
    assert.equal((await admin.get('/api/google-agenda')).corpo.eventos, 0);
  });

  test('Google recusa o acesso: aviso na tela, sem vazar token; desconectar revoga', async () => {
    const contato = (await admin.post('/api/contatos', { nome: 'Sara Erro', telefone: '(31) 98888-3434' })).corpo;
    await admin.post('/api/atividades', { contatoId: contato.id, tipo: 'reuniao', venceEm: new Date(Date.now() + 86400_000).toISOString() });
    // Força pedir token novo.
    await admin.post('/api/google-agenda/desconectar', {});
    assert.equal(await conectar(admin), 'ok');
    recusarRefresh = true;
    await sync();
    const st = (await admin.get('/api/google-agenda')).corpo;
    assert.match(st.ultimoErro, /Conecte de novo/);
    assert.ok(!JSON.stringify(st).includes('REFRESH'));
    recusarRefresh = false;

    chamadas.length = 0;
    assert.equal((await admin.post('/api/google-agenda/desconectar', {})).status, 204);
    const revoga = chamadas.find((c) => c.caminho === '/revoke');
    assert.equal(revoga?.corpo.token, 'REFRESH-SECRETO-123');
    assert.equal((await admin.get('/api/google-agenda')).corpo.conectado, false);
    assert.equal(Number((await b.admin.query('SELECT count(*) FROM google_agenda_conexao')).rows[0].count), 0);
  });
});
