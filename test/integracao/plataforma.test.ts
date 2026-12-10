/**
 * Testes de integração — painel da agência (clientes, bloqueio, acesso de
 * suporte) e equipe (logins criados pelo admin do cliente).
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';
import { SENHA_DEMO } from '../../seed/demo.ts';

let b: BancoTeste;
let api: ApiTeste;
let agencia: Cliente;
let patricia: Cliente;
let bruno: Cliente;

before(async () => {
  b = await criarBancoTeste('plataforma');
  api = await subirApi(b);
  agencia = await api.entrar('agencia@l7.demo');
  patricia = await api.entrar('patricia@aurora.demo');
  bruno = await api.entrar('bruno@aurora.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
});

/** Navegador mínimo com pote de cookies (para o fluxo de acesso de suporte). */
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
  return {
    pote,
    get: (c: string) => chamar('GET', c),
    post: (c: string, corpo: unknown = {}) => chamar('POST', c, corpo),
    patch: (c: string, corpo: unknown) => chamar('PATCH', c, corpo),
  };
}

async function login(email: string, senha: string): Promise<number> {
  const r = await fetch(`${api.base}/api/sessao`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, senha }),
  });
  return r.status;
}

describe('painel da agência', () => {
  test('só o operador vê e cadastra clientes', async () => {
    const s = await agencia.get('/api/sessao');
    assert.equal(s.corpo.operador, true);
    assert.equal((await patricia.get('/api/sessao')).corpo.operador, false);

    const lista = await agencia.get('/api/plataforma/clientes');
    assert.equal(lista.status, 200);
    const nomes = lista.corpo.map((e: { nome: string }) => e.nome);
    assert.ok(nomes.includes('Clínica Aurora Estética'));
    assert.ok(lista.corpo.find((e: { daAgencia: boolean }) => e.daAgencia));

    assert.equal((await patricia.get('/api/plataforma/clientes')).status, 403);
    assert.equal((await patricia.post('/api/plataforma/clientes', {
      empresa: 'Invasora', adminNome: 'Xavier', adminEmail: 'x@x.com', senha: '12345678',
    })).status, 403);
  });

  test('cadastrar cliente cria empresa isolada, admin que entra e funil padrão', async () => {
    const r = await agencia.post('/api/plataforma/clientes', {
      empresa: 'Clínica Sol', adminNome: 'Sofia', adminEmail: 'Sofia@Sol.com', senha: 'senha-forte-1',
    });
    assert.equal(r.status, 201, JSON.stringify(r.corpo));
    assert.equal(await login('sofia@sol.com', 'senha-forte-1'), 204);

    // e-mail repetido → 409 com mensagem clara
    const dup = await agencia.post('/api/plataforma/clientes', {
      empresa: 'Outra', adminNome: 'Yara', adminEmail: 'patricia@aurora.demo', senha: '12345678',
    });
    assert.equal(dup.status, 409);
    assert.match(dup.corpo.mensagem, /e-mail/);

    // a nova empresa não enxerga dados da Aurora e tem funil próprio
    const nav = navegador();
    assert.equal((await nav.post('/api/sessao', { email: 'sofia@sol.com', senha: 'senha-forte-1' })).status, 204);
    const cts = (await nav.get('/api/contatos')).corpo;
    assert.equal((cts.itens ?? cts).length, 0);
    const funis = await nav.get('/api/funis');
    assert.equal(funis.status, 200);
    assert.equal(funis.corpo.length, 1);
  });

  test('bloquear derruba sessões e impede login; liberar devolve o acesso', async () => {
    const lista = (await agencia.get('/api/plataforma/clientes')).corpo;
    const sol = lista.find((e: { nome: string }) => e.nome === 'Clínica Sol');
    const nav = navegador();
    await nav.post('/api/sessao', { email: 'sofia@sol.com', senha: 'senha-forte-1' });
    assert.equal((await nav.get('/api/sessao')).status, 200);

    assert.equal((await agencia.post(`/api/plataforma/clientes/${sol.id}/bloquear`, { bloquear: true })).status, 204);
    assert.equal((await nav.get('/api/sessao')).status, 401);
    assert.equal(await login('sofia@sol.com', 'senha-forte-1'), 401);

    // a empresa da própria agência não pode ser bloqueada
    const minha = lista.find((e: { daAgencia: boolean }) => e.daAgencia);
    assert.equal((await agencia.post(`/api/plataforma/clientes/${minha.id}/bloquear`, { bloquear: true })).status, 422);

    assert.equal((await agencia.post(`/api/plataforma/clientes/${sol.id}/bloquear`, { bloquear: false })).status, 204);
    assert.equal(await login('sofia@sol.com', 'senha-forte-1'), 204);
  });

  test('acesso de suporte: entra no cliente, fica registrado, cliente vê o aviso, volta ao painel', async () => {
    const lista = (await agencia.get('/api/plataforma/clientes')).corpo;
    const aurora = lista.find((e: { nome: string }) => e.nome === 'Clínica Aurora Estética');

    const nav = navegador();
    await nav.post('/api/sessao', { email: 'agencia@l7.demo', senha: SENHA_DEMO });
    assert.equal((await nav.post(`/api/plataforma/clientes/${aurora.id}/acessar`)).status, 204);

    const s = (await nav.get('/api/sessao')).corpo;
    assert.equal(s.empresa.nome, 'Clínica Aurora Estética');
    assert.ok(s.suporte);
    assert.equal(s.operador, false);
    assert.equal(s.usuario.papel, 'admin');
    // vê os dados do cliente
    const contatos = await nav.get('/api/contatos');
    assert.equal(contatos.status, 200);
    // dentro do cliente o painel da agência fica fechado
    assert.equal((await nav.get('/api/plataforma/clientes')).status, 403);

    // o cliente vê que a agência está acessando, e o registro
    const daPatricia = (await patricia.get('/api/sessao')).corpo;
    assert.equal(daPatricia.acessoAgencia?.nome, 'Equipe L7');
    const equipe = (await patricia.get('/api/equipe')).corpo;
    assert.equal(equipe.acessos.length, 1);
    assert.equal(equipe.acessos[0].encerradoEm, null);
    // o usuário Suporte não aparece na equipe nem na lista de responsáveis
    assert.ok(!equipe.membros.some((m: { nome: string }) => m.nome.startsWith('Suporte')));
    const usuarios = (await patricia.get('/api/usuarios')).corpo;
    assert.ok(!usuarios.some((m: { nome: string }) => m.nome.startsWith('Suporte')));

    // voltar ao painel encerra o acesso
    assert.equal((await nav.post('/api/plataforma/voltar')).status, 204);
    const deVolta = (await nav.get('/api/sessao')).corpo;
    assert.equal(deVolta.operador, true);
    assert.equal(deVolta.suporte, null);
    assert.equal((await patricia.get('/api/sessao')).corpo.acessoAgencia, null);
    const depois = (await patricia.get('/api/equipe')).corpo;
    assert.notEqual(depois.acessos[0].encerradoEm, null);

    // quem não é operador não consegue abrir acesso de suporte
    assert.equal((await patricia.post(`/api/plataforma/clientes/${aurora.id}/acessar`)).status, 403);
  });
});

describe('equipe (logins do cliente)', () => {
  test('admin cria login, troca senha, desativa; atendente não mexe', async () => {
    assert.equal((await bruno.get('/api/equipe')).status, 403);
    assert.equal((await bruno.post('/api/equipe', { nome: 'X', email: 'x@aurora.demo', papel: 'admin', senha: '12345678' })).status, 403);

    const novo = await patricia.post('/api/equipe', { nome: 'Daniela', email: 'daniela@aurora.demo', papel: 'atendente', senha: 'primeira-1' });
    assert.equal(novo.status, 201, JSON.stringify(novo.corpo));
    assert.equal(await login('daniela@aurora.demo', 'primeira-1'), 204);

    // e-mail que já tem login em OUTRA empresa → 409, sem vazar qual empresa
    const dup = await patricia.post('/api/equipe', { nome: 'Zeca', email: 'diego@horizonte.demo', papel: 'atendente', senha: '12345678' });
    assert.equal(dup.status, 409);
    assert.doesNotMatch(dup.corpo.mensagem, /Horizonte/);

    // troca de senha derruba a sessão antiga
    const nav = navegador();
    await nav.post('/api/sessao', { email: 'daniela@aurora.demo', senha: 'primeira-1' });
    assert.equal((await patricia.post(`/api/equipe/${novo.corpo.id}/senha`, { senha: 'segunda-22' })).status, 204);
    assert.equal((await nav.get('/api/sessao')).status, 401);
    assert.equal(await login('daniela@aurora.demo', 'primeira-1'), 401);
    assert.equal(await login('daniela@aurora.demo', 'segunda-22'), 204);

    // desativar impede o login
    assert.equal((await patricia.patch(`/api/equipe/${novo.corpo.id}`, { ativo: false })).status, 200);
    assert.equal(await login('daniela@aurora.demo', 'segunda-22'), 401);

    // admin não tira o próprio acesso
    const eu = (await patricia.get('/api/equipe')).corpo.membros.find((m: { voce: boolean }) => m.voce);
    assert.equal((await patricia.patch(`/api/equipe/${eu.id}`, { papel: 'atendente' })).status, 422);
    assert.equal((await patricia.patch(`/api/equipe/${eu.id}`, { ativo: false })).status, 422);

    // id de outra empresa não é encontrado
    const horizonte = await api.entrar('diego@horizonte.demo');
    const doDiego = (await horizonte.get('/api/equipe')).corpo.membros[0];
    assert.equal((await patricia.post(`/api/equipe/${doDiego.id}/senha`, { senha: 'invasao-123' })).status, 404);
  });
});
