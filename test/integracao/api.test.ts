/**
 * API ponta a ponta: HTTP real → servidor real → Postgres real, como crm_app.
 * Cobre criação, leitura e atualização das operações da primeira versão,
 * as regras de negócio e o isolamento visto de fora (pela API).
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { comTenant } from '../../server/db/conexao.ts';
import { ingerirEvento } from '../../server/servicos/ingestao.ts';
import { decifrarCredencial, hashSegredo } from '../../server/lib/crypto.ts';
import { criarBancoTeste, subirApi, CHAVE_MESTRA_TESTE, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

let b: BancoTeste;
let api: ApiTeste;
let aurora: Cliente;
let horizonte: Cliente;

before(async () => {
  b = await criarBancoTeste('api');
  api = await subirApi(b);
  aurora = await api.entrar('patricia@aurora.demo');
  horizonte = await api.entrar('diego@horizonte.demo');
});
after(async () => {
  await api.fechar();
  await b.fechar();
});

describe('autenticação e proteção', () => {
  test('sem sessão: 401', async () => {
    const r = await fetch(`${api.base}/api/kanban`);
    assert.equal(r.status, 401);
  });

  test('senha errada: 401 com mensagem clara', async () => {
    const r = await fetch(`${api.base}/api/sessao`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'patricia@aurora.demo', senha: 'errada' }),
    });
    assert.equal(r.status, 401);
    assert.equal(((await r.json()) as { mensagem: string }).mensagem, 'E-mail ou senha incorretos.');
  });

  test('cookie de sessão é HttpOnly e SameSite=Strict — inacessível ao JavaScript da página', async () => {
    const r = await fetch(`${api.base}/api/sessao`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bruno@aurora.demo', senha: 'demo1234' }),
    });
    const cookie = r.headers.get('set-cookie') ?? '';
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
  });

  test('"Lembrar de mim" desmarcado: cookie sem validade (sai ao fechar o navegador); marcado: dura a sessão', async () => {
    const entrar = (lembrar?: boolean) => fetch(`${api.base}/api/sessao`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bruno@aurora.demo', senha: 'demo1234', ...(lembrar === undefined ? {} : { lembrar }) }),
    }).then((r) => r.headers.get('set-cookie') ?? '');
    assert.doesNotMatch(await entrar(false), /Max-Age/);
    assert.match(await entrar(true), /Max-Age=\d+/);
    assert.match(await entrar(), /Max-Age=\d+/, 'sem o campo, continua como antes');
  });

  test('o token de sessão não fica gravado no banco, só o hash', async () => {
    const r = await fetch(`${api.base}/api/sessao`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'carla@aurora.demo', senha: 'demo1234' }),
    });
    const token = (r.headers.get('set-cookie') ?? '').split(';')[0]!.split('=')[1]!;
    const gravado = await b.admin.query('SELECT 1 FROM sessao WHERE token_hash = $1', [token]);
    assert.equal(gravado.rowCount, 0, 'o token em si não pode estar no banco');
    const hash = await b.admin.query('SELECT 1 FROM sessao WHERE token_hash = $1', [hashSegredo(token)]);
    assert.equal(hash.rowCount, 1);
  });

  test('mutação sem JSON é recusada (proteção CSRF)', async () => {
    const r = await fetch(`${api.base}/api/leads`, { method: 'POST', body: 'nome=x' });
    assert.equal(r.status, 415);
  });

  test('sessão informa empresa e disponibilidade do simulador', async () => {
    const r = await aurora.get('/api/sessao');
    assert.equal(r.corpo.empresa.nome, 'Clínica Aurora Estética');
    assert.equal(r.corpo.simuladorDisponivel, true);
  });
});

describe('contatos', () => {
  let id: string;

  test('cria contato normalizando telefone digitado', async () => {
    const r = await aurora.post('/api/contatos', { nome: 'Ana Teste', telefone: '(11) 91111-2222', email: 'ana@exemplo.com' });
    assert.equal(r.status, 201);
    assert.equal(r.corpo.telefone, '+5511911112222');
    id = r.corpo.id;
  });

  test('telefone duplicado: 409 apontando o contato existente', async () => {
    const r = await aurora.post('/api/contatos', { nome: 'Outra', telefone: '11 91111 2222' });
    assert.equal(r.status, 409);
    assert.equal(r.corpo.detalhes.contatoId, id);
  });

  test('telefone inválido: 422 com mensagem útil', async () => {
    const r = await aurora.post('/api/contatos', { nome: 'X', telefone: '123' });
    assert.equal(r.status, 422);
    assert.equal(r.corpo.erro, 'telefone_invalido');
  });

  test('o mesmo telefone pode existir em outra empresa', async () => {
    const r = await horizonte.post('/api/contatos', { nome: 'Ana na Horizonte', telefone: '(11) 91111-2222' });
    assert.equal(r.status, 201);
  });

  test('lê e atualiza; a alteração entra no histórico', async () => {
    const u = await aurora.patch(`/api/contatos/${id}`, { nome: 'Ana Souza', observacoes: 'Prefere contato à tarde' });
    assert.equal(u.status, 200);
    assert.equal(u.corpo.nome, 'Ana Souza');
    const g = await aurora.get(`/api/contatos/${id}`);
    assert.equal(g.corpo.observacoes, 'Prefere contato à tarde');
    assert.ok(g.corpo.historico.some((h: any) => h.linhas.some((l: string) => l.includes('Nome: Ana Teste → Ana Souza'))));
  });

  test('busca por nome, por trecho do telefone e por e-mail', async () => {
    assert.ok((await aurora.get('/api/contatos?busca=souza')).corpo.some((c: any) => c.id === id));
    assert.ok((await aurora.get('/api/contatos?busca=1111-22')).corpo.some((c: any) => c.id === id));
    assert.ok((await aurora.get('/api/contatos?busca=ana%40exemplo')).corpo.some((c: any) => c.id === id));
    assert.equal((await aurora.get('/api/contatos?busca=zzznaoexiste')).corpo.length, 0);
  });

  test('curinga do LIKE digitado na busca é tratado como texto', async () => {
    const r = await aurora.get('/api/contatos?busca=%25');
    assert.equal(r.status, 200);
    assert.equal(r.corpo.length, 0, '"%" não pode virar "todos os registros"');
  });

  test('abrir conversa associa uma conversa ao contato', async () => {
    const r = await aurora.post(`/api/contatos/${id}/conversa`);
    assert.equal(r.status, 200);
    const cv = await aurora.get(`/api/conversas/${r.corpo.conversaId}`);
    assert.equal(cv.corpo.contato.id, id);
    const de_novo = await aurora.post(`/api/contatos/${id}/conversa`);
    assert.equal(de_novo.corpo.conversaId, r.corpo.conversaId, 'não duplica a conversa');
  });
});

describe('lead, simulador e caixa de entrada', () => {
  let conversaId: string;
  let oportunidadeId: string;

  test('criar lead gera contato, conversa e oportunidade na primeira etapa', async () => {
    const r = await aurora.post('/api/leads', { nome: 'Lead Teste', telefone: '(21) 97777-6666', titulo: 'Botox', valorEstimadoCents: 150000 });
    assert.equal(r.status, 201);
    conversaId = r.corpo.conversaId;
    oportunidadeId = r.corpo.oportunidade.id;
    assert.equal(r.corpo.oportunidade.etapaNome, 'Novo lead');
    assert.equal(r.corpo.oportunidade.valorEstimadoCents, 150000);
    assert.equal(r.corpo.oportunidade.responsavelNome, 'Patrícia Lima');
  });

  test('mensagem simulada chega pela ingestão e fica MARCADA como simulada', async () => {
    const r = await aurora.post('/api/simulador/mensagem-recebida', { telefone: '(21) 97777-6666', texto: 'Oi, quero agendar' });
    assert.equal(r.status, 201);
    assert.equal(r.corpo.conversaId, conversaId, 'cai na conversa do lead já existente');
    assert.equal(r.corpo.oportunidadeCriada, false, 'não cria oportunidade duplicada (C-04)');
    const ultima = r.corpo.conversa.mensagens.at(-1);
    assert.equal(ultima.origem, 'simulador');
    assert.equal(ultima.simulada, true);
    assert.equal(r.corpo.conversa.aguardandoResposta, true);
    const db = await b.admin.query('SELECT origem, simulada FROM mensagem WHERE id = $1', [ultima.id]);
    assert.deepEqual(db.rows[0], { origem: 'simulador', simulada: true });
  });

  test('número novo no simulador cria contato, conversa e oportunidade', async () => {
    const r = await aurora.post('/api/simulador/mensagem-recebida', { telefone: '(31) 96666-5555', nome: 'Desconhecido', texto: 'Olá' });
    assert.equal(r.status, 201);
    assert.equal(r.corpo.oportunidadeCriada, true);
    assert.equal(r.corpo.oportunidade.etapaNome, 'Novo lead');
    assert.equal(r.corpo.conversa.contatoNome, 'Desconhecido');
  });

  test('IDEMPOTÊNCIA no banco: o mesmo evento 3 vezes gera 1 mensagem', async () => {
    const inst = (await b.admin.query(`SELECT id FROM instancia_whatsapp WHERE empresa_id = $1 AND provedor = 'simulador'`, [b.ids.aurora])).rows[0].id;
    const payload = JSON.parse(readFileSync('test/fixtures/messages-texto-recebida.json', 'utf8'));
    const ctx = { empresaId: b.ids.aurora, usuarioId: null };
    const r = [];
    for (let i = 0; i < 3; i++) r.push(await comTenant(ctx, (c) => ingerirEvento(c, payload, { instanciaId: inst, origem: 'simulador', correlationId: 't' })));
    assert.deepEqual(r.map((x: any) => x.nova), [true, false, false]);
    const n = await b.admin.query('SELECT count(*)::int AS n FROM mensagem WHERE provedor_id = $1', [payload.message.id]);
    assert.equal(n.rows[0].n, 1);
  });

  test('resposta simulada é registrada, marcada como não enviada, e responde o lead', async () => {
    const r = await aurora.post(`/api/conversas/${conversaId}/mensagens`, { texto: 'Temos sexta às 10h', notaInterna: false });
    assert.equal(r.status, 201);
    assert.equal(r.corpo.simulada, true);
    assert.equal(r.corpo.origem, 'interface');
    assert.equal(r.corpo.autorNome, 'Patrícia Lima');
    const cv = await aurora.get(`/api/conversas/${conversaId}`);
    assert.equal(cv.corpo.aguardandoResposta, false);
  });

  test('nota interna NÃO conta como resposta ao lead', async () => {
    await aurora.post('/api/simulador/mensagem-recebida', { telefone: '(21) 97777-6666', texto: 'Pode ser às 11h?' });
    const r = await aurora.post(`/api/conversas/${conversaId}/mensagens`, { texto: 'Lead prefere manhã', notaInterna: true });
    assert.equal(r.corpo.notaInterna, true);
    assert.equal(r.corpo.simulada, false);
    const cv = await aurora.get(`/api/conversas/${conversaId}`);
    assert.equal(cv.corpo.aguardandoResposta, true, 'continua aguardando resposta');
  });

  test('o banco IMPEDE gravar mensagem da interface que se passe por envio real sem passar pela outbox', async () => {
    // Saída 'interface' não-simulada e não-nota só é válida se entrou no pipeline
    // de envio real (envio_estado preenchido). Sem ele, o banco recusa.
    await assert.rejects(
      comTenant({ empresaId: b.ids.aurora, usuarioId: null }, (c) => c.query(
        `INSERT INTO mensagem (empresa_id, conversa_id, provedor_id, direcao, texto, origem, simulada, nota_interna)
         VALUES (tenant_atual(), $1, 'falso:1', 'saida', 'enviei de verdade', 'interface', false, false)`, [conversaId])),
      (e: any) => e.code === '23514' && e.constraint === 'interface_real_tem_envio',
    );
  });

  test('abas: não respondidas, minhas e todas', async () => {
    const nr = await aurora.get('/api/conversas?aba=nao_respondidas');
    assert.ok(nr.corpo.conversas.every((c: any) => c.aguardandoResposta));
    assert.ok(nr.corpo.conversas.some((c: any) => c.id === conversaId));
    await aurora.patch(`/api/conversas/${conversaId}`, { responsavelId: (await aurora.get('/api/sessao')).corpo.usuario.id });
    const minhas = await aurora.get('/api/conversas?aba=minhas');
    assert.ok(minhas.corpo.conversas.some((c: any) => c.id === conversaId));
    const todas = await aurora.get('/api/conversas');
    assert.equal(todas.corpo.contadores.todas, todas.corpo.conversas.length);
  });

  test('busca na caixa de entrada por nome e telefone', async () => {
    assert.ok((await aurora.get('/api/conversas?busca=lead%20teste')).corpo.conversas.some((c: any) => c.id === conversaId));
    assert.ok((await aurora.get('/api/conversas?busca=97777')).corpo.conversas.some((c: any) => c.id === conversaId));
  });

  test('fechar a conversa não altera a oportunidade (RN-EST-01)', async () => {
    await aurora.patch(`/api/conversas/${conversaId}`, { status: 'fechada' });
    const op = await aurora.get(`/api/oportunidades/${oportunidadeId}`);
    assert.equal(op.corpo.statusComercial, 'em_aberto');
    await aurora.patch(`/api/conversas/${conversaId}`, { status: 'aberta' });
  });
});

describe('oportunidades e funil', () => {
  let op: any;
  let funil: any;

  before(async () => {
    funil = (await aurora.get('/api/funil')).corpo;
    op = (await aurora.get('/api/kanban')).corpo.colunas[0].oportunidades[0];
  });

  test('o kanban tem as colunas das etapas configuradas', async () => {
    const k = (await aurora.get('/api/kanban')).corpo;
    assert.deepEqual(k.colunas.map((c: any) => c.etapa.nome), ['Novo lead', 'Qualificado', 'Agendado', 'Proposta', 'Fechamento']);
  });

  test('mover de etapa persiste e entra no histórico com autor', async () => {
    const r = await aurora.patch(`/api/oportunidades/${op.id}`, { etapaId: funil.etapas[2].id });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.etapaNome, 'Agendado');
    const ev = r.corpo.historico.find((h: any) => h.tipo === 'etapa');
    assert.equal(ev.linhas[0], 'Etapa: Novo lead → Agendado');
    assert.equal(ev.usuarioNome, 'Patrícia Lima');
    const db = await b.admin.query('SELECT count(*)::int AS n FROM oportunidade_etapa_historico WHERE oportunidade_id = $1', [op.id]);
    assert.ok(db.rows[0].n >= 2);
  });

  test('etapa inexistente nesta empresa é recusada', async () => {
    const etapaB = (await b.admin.query('SELECT id FROM etapa WHERE empresa_id = $1 LIMIT 1', [b.ids.horizonte])).rows[0].id;
    const r = await aurora.patch(`/api/oportunidades/${op.id}`, { etapaId: etapaB });
    assert.equal(r.status, 422);
  });

  test('valores em centavos: estimado e proposta, com auditoria', async () => {
    const r = await aurora.patch(`/api/oportunidades/${op.id}`, { valorEstimadoCents: 250000, valorPropostaCents: 230050 });
    assert.equal(r.corpo.valorPropostaCents, 230050);
    assert.ok(r.corpo.historico.some((h: any) => h.linhas.some((l: string) => l.startsWith('Valor da proposta:') && l.includes('2.300,50'))));
  });

  test('ganho SEM valor fechado e data é recusado (RN-CAMPO-02)', async () => {
    const r = await aurora.patch(`/api/oportunidades/${op.id}`, { statusComercial: 'ganho' });
    assert.equal(r.status, 422);
    assert.equal(r.corpo.erro, 'ganho_incompleto');
  });

  test('ganho com valor e data: saldo derivado, somado em "vendas fechadas"', async () => {
    const antes = (await aurora.get('/api/kanban')).corpo.totais;
    const r = await aurora.patch(`/api/oportunidades/${op.id}`, {
      statusComercial: 'ganho', valorFechadoCents: 220000, valorRecebidoCents: 100000, dataVenda: '2026-10-09',
    });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.saldoEmAbertoCents, 120000);
    const depois = (await aurora.get('/api/kanban')).corpo.totais;
    assert.equal(depois.vendasFechadasCents - antes.vendasFechadasCents, 220000);
    assert.equal(depois.recebidoCents - antes.recebidoCents, 100000);
    assert.ok(!(await aurora.get('/api/kanban')).corpo.colunas.some((c: any) => c.oportunidades.some((o: any) => o.id === op.id)),
      'ganha sai das colunas em aberto');
  });

  test('perdido sem motivo é recusado; com motivo funciona; reabrir limpa o motivo', async () => {
    const outra = (await aurora.get('/api/kanban')).corpo.colunas[1].oportunidades[0];
    assert.equal((await aurora.patch(`/api/oportunidades/${outra.id}`, { statusComercial: 'perdido' })).status, 422);
    const p = await aurora.patch(`/api/oportunidades/${outra.id}`, { statusComercial: 'perdido', motivoPerdaId: funil.motivosPerda[0].id });
    assert.equal(p.corpo.motivoPerdaNome, funil.motivosPerda[0].nome);
    const r = await aurora.patch(`/api/oportunidades/${outra.id}`, { statusComercial: 'em_aberto' });
    assert.equal(r.corpo.statusComercial, 'em_aberto');
    assert.equal(r.corpo.motivoPerdaId, null);
  });

  test('cria oportunidade nova para um contato existente', async () => {
    const contato = (await aurora.get('/api/contatos?busca=Mariana')).corpo[0];
    const r = await aurora.post('/api/oportunidades', { contatoId: contato.id, titulo: 'Retorno — skinbooster', valorEstimadoCents: 80000 });
    assert.equal(r.status, 201);
    assert.equal(r.corpo.etapaNome, 'Novo lead');
  });

  test('dados inválidos devolvem 400 com o campo', async () => {
    const r = await aurora.patch(`/api/oportunidades/${op.id}`, { valorEstimadoCents: -5 });
    assert.equal(r.status, 400);
    assert.equal(r.corpo.detalhes[0].campo, 'valorEstimadoCents');
  });

  test('campo desconhecido é recusado (não vira escrita silenciosa)', async () => {
    const r = await aurora.patch(`/api/oportunidades/${op.id}`, { empresaId: b.ids.horizonte });
    assert.equal(r.status, 400);
  });
});

describe('isolamento visto pela API', () => {
  test('a Horizonte não lê, não altera e não lista nada da Aurora', async () => {
    const opA = (await aurora.get('/api/kanban')).corpo.colunas.flatMap((c: any) => c.oportunidades)[0];
    const contatoA = (await aurora.get('/api/contatos')).corpo[0];
    const conversaA = (await aurora.get('/api/conversas')).corpo.conversas[0];

    assert.equal((await horizonte.get(`/api/oportunidades/${opA.id}`)).status, 404);
    assert.equal((await horizonte.patch(`/api/oportunidades/${opA.id}`, { titulo: 'x' })).status, 404);
    assert.equal((await horizonte.get(`/api/contatos/${contatoA.id}`)).status, 404);
    assert.equal((await horizonte.patch(`/api/contatos/${contatoA.id}`, { nome: 'x' })).status, 404);
    assert.equal((await horizonte.get(`/api/conversas/${conversaA.id}`)).status, 404);
    assert.equal((await horizonte.post(`/api/conversas/${conversaA.id}/mensagens`, { texto: 'x', notaInterna: true })).status, 404);
    assert.equal((await horizonte.post('/api/oportunidades', { contatoId: contatoA.id, titulo: 'x' })).status, 404);

    const contatosH = (await horizonte.get('/api/contatos')).corpo;
    assert.ok(contatosH.every((c: any) => !c.nome?.includes('Mariana')));
    const kanbanH = (await horizonte.get('/api/kanban')).corpo;
    assert.equal(kanbanH.colunas.flatMap((c: any) => c.oportunidades).length, 2);

    // E nada da Aurora mudou.
    assert.equal((await aurora.get(`/api/oportunidades/${opA.id}`)).corpo.titulo, opA.titulo);
  });

  test('id malformado vira 404, não erro interno', async () => {
    assert.equal((await aurora.get('/api/oportunidades/nao-e-uuid')).status, 404);
  });
});

describe('receptor de webhook sobre o banco', () => {
  const TOKEN = 'TOKEN_DA_INSTANCIA_FICTICIO';
  const SEGREDO = 'segredo-de-teste';
  let instancia: string;

  before(async () => {
    const r = await b.admin.query(
      `SET ROLE crm_owner;
       INSERT INTO instancia_whatsapp (empresa_id, provedor, provedor_instancia_id, nome, token_hash, webhook_segredo_hash)
       VALUES ('${b.ids.aurora}', 'uazapi', 'teste', 'Uazapi de teste', '${hashSegredo(TOKEN)}', '${hashSegredo(SEGREDO)}') RETURNING id;
       RESET ROLE;`);
    instancia = (r as any)[1].rows[0].id;
  });

  const enviar = (segredo: string, corpo: unknown) =>
    fetch(`${api.base}/webhooks/whatsapp/${instancia}/${segredo}`, { method: 'POST', body: JSON.stringify(corpo) });
  const esperar = () => new Promise((r) => setTimeout(r, 200));

  test('evento autêntico é gravado na empresa DA INSTÂNCIA, como origem webhook', async () => {
    const payload = JSON.parse(readFileSync('test/fixtures/messages-texto-recebida.json', 'utf8'));
    payload.message.id = 'wh-1'; payload.message.messageid = 'WH_1';
    payload.owner = 'empresa-alheia'; // dado do payload, nunca autorização
    assert.equal((await enviar(SEGREDO, payload)).status, 200);
    await esperar();
    const m = await b.admin.query(`SELECT empresa_id, origem, simulada FROM mensagem WHERE provedor_id = 'wh-1'`);
    assert.deepEqual(m.rows[0], { empresa_id: b.ids.aurora, origem: 'webhook', simulada: false });
  });

  test('segredo certo e token do corpo errado: 403 e nada gravado', async () => {
    const payload = JSON.parse(readFileSync('test/fixtures/messages-texto-recebida.json', 'utf8'));
    payload.token = 'token-de-atacante'; payload.message.id = 'wh-2';
    assert.equal((await enviar(SEGREDO, payload)).status, 403);
    await esperar();
    assert.equal((await b.admin.query(`SELECT 1 FROM mensagem WHERE provedor_id = 'wh-2'`)).rowCount, 0);
  });

  test('instância do simulador não aceita webhook', async () => {
    const sim = (await b.admin.query(`SELECT id FROM instancia_whatsapp WHERE provedor = 'simulador' LIMIT 1`)).rows[0].id;
    const r = await fetch(`${api.base}/webhooks/whatsapp/${sim}/qualquer`, { method: 'POST', body: '{"token":"x"}' });
    assert.equal(r.status, 404);
  });

  test('status: Read aplicado e Delivered atrasado não regride', async () => {
    const upd = JSON.parse(readFileSync('test/fixtures/messages-update-read.json', 'utf8'));
    upd.event.MessageIDs = ['WH_1'];
    await enviar(SEGREDO, upd);
    await esperar();
    const atrasado = { ...upd, state: 'Delivered', event: { ...upd.event, Type: 'Delivered' } };
    await enviar(SEGREDO, atrasado);
    await esperar();
    const s = await b.admin.query(`SELECT status FROM mensagem WHERE provedor_id = 'wh-1'`);
    assert.equal(s.rows[0].status, 'Read');
  });
});

describe('cadastro de instâncias via API', () => {
  test('apenas admin pode cadastrar instância', async () => {
    // bruno é vendedor na Aurora
    const bruno = await api.entrar('bruno@aurora.demo');
    const r = await bruno.post('/api/instancias', {
      nome: 'Minha instância', provedorInstanciaId: 'inst-001', token: 'tok-secreto',
    });
    assert.equal(r.status, 403);
    assert.equal(r.corpo.erro, 'sem_permissao');
  });

  let instanciaId: string;
  let webhookSegredo: string;
  const TOKEN_REAL = 'meu-token-secreto-uazapi-2026';

  test('admin cadastra instância real — recebe URL do webhook e segredo (UMA VEZ)', async () => {
    const r = await aurora.post('/api/instancias', {
      nome: 'WhatsApp Principal', provedorInstanciaId: 'inst-prod-001', token: TOKEN_REAL, numero: '+5511999990000',
    });
    assert.equal(r.status, 201);
    assert.ok(r.corpo.id);
    assert.equal(r.corpo.nome, 'WhatsApp Principal');
    assert.equal(r.corpo.provedor, 'uazapi');
    assert.equal(r.corpo.estado, 'ativa');
    assert.ok(r.corpo.webhookUrl, 'deve retornar a URL do webhook');
    assert.ok(r.corpo.webhookSegredo, 'deve retornar o segredo em texto (exibição única)');
    assert.ok(r.corpo.webhookUrl.includes(r.corpo.id), 'URL contém o id da instância');
    assert.ok(r.corpo.webhookUrl.includes(r.corpo.webhookSegredo), 'URL contém o segredo');
    instanciaId = r.corpo.id;
    webhookSegredo = r.corpo.webhookSegredo;
  });

  test('token fica cifrado no banco, não em texto', async () => {
    const row = await b.admin.query<{ token_hash: string; token_cifrado: string; webhook_segredo_hash: string }>(
      'SELECT token_hash, token_cifrado, webhook_segredo_hash FROM instancia_whatsapp WHERE id = $1', [instanciaId],
    );
    const inst = row.rows[0]!;
    // hash do token é sha256, não o token em si
    assert.equal(inst.token_hash, hashSegredo(TOKEN_REAL));
    assert.notEqual(inst.token_hash, TOKEN_REAL);
    // token cifrado decifra de volta ao original
    assert.equal(decifrarCredencial(inst.token_cifrado, CHAVE_MESTRA_TESTE), TOKEN_REAL);
    // segredo do webhook é gravado como hash
    assert.equal(inst.webhook_segredo_hash, hashSegredo(webhookSegredo));
  });

  test('listagem NÃO expõe token nem segredo', async () => {
    const r = await aurora.get('/api/instancias');
    assert.equal(r.status, 200);
    const inst = r.corpo.find((i: any) => i.id === instanciaId);
    assert.ok(inst);
    assert.equal(inst.nome, 'WhatsApp Principal');
    assert.equal(inst.numero, '+5511999990000');
    // Nenhum segredo na listagem
    assert.equal(inst.webhookUrl, undefined);
    assert.equal(inst.webhookSegredo, undefined);
    assert.equal(inst.tokenHash, undefined);
    assert.equal(inst.tokenCifrado, undefined);
  });

  test('fluxo completo: cadastro → webhook real → mensagem aparece na conversa certa', async () => {
    const payload = JSON.parse(readFileSync('test/fixtures/messages-texto-recebida.json', 'utf8'));
    payload.token = TOKEN_REAL; // camada 4: token do corpo deve bater com o hash no banco
    payload.message.id = 'real-001';
    payload.message.messageid = 'REAL_001';
    payload.message.chatid = '5511999990000@s.whatsapp.net';
    payload.message.sender = '5511888887777@s.whatsapp.net';
    payload.message.senderName = 'Cliente Real';
    payload.message.text = 'Olá, vi o anúncio e quero agendar';

    const r = await fetch(`${api.base}/webhooks/whatsapp/${instanciaId}/${webhookSegredo}`, {
      method: 'POST', body: JSON.stringify(payload),
    });
    assert.equal(r.status, 200);
    await new Promise((r) => setTimeout(r, 300));

    // Mensagem gravada com origem webhook e simulada=false
    const m = await b.admin.query(
      `SELECT empresa_id, origem, simulada, texto FROM mensagem WHERE provedor_id = 'real-001'`,
    );
    assert.equal(m.rows.length, 1);
    assert.equal(m.rows[0].empresa_id, b.ids.aurora);
    assert.equal(m.rows[0].origem, 'webhook');
    assert.equal(m.rows[0].simulada, false);
    assert.equal(m.rows[0].texto, 'Olá, vi o anúncio e quero agendar');
  });

  test('idempotência: mesmo evento duas vezes não duplica mensagem', async () => {
    const payload = JSON.parse(readFileSync('test/fixtures/messages-texto-recebida.json', 'utf8'));
    payload.token = TOKEN_REAL;
    payload.message.id = 'real-001';
    payload.message.messageid = 'REAL_001';
    payload.message.chatid = '5511999990000@s.whatsapp.net';
    payload.message.sender = '5511888887777@s.whatsapp.net';
    payload.message.text = 'Olá, vi o anúncio e quero agendar';

    await fetch(`${api.base}/webhooks/whatsapp/${instanciaId}/${webhookSegredo}`, {
      method: 'POST', body: JSON.stringify(payload),
    });
    await new Promise((r) => setTimeout(r, 200));

    const n = await b.admin.query(
      `SELECT count(*)::int AS n FROM mensagem WHERE provedor_id = 'real-001'`,
    );
    assert.equal(n.rows[0].n, 1);
  });

  test('isolamento: Horizonte não vê instâncias da Aurora', async () => {
    const r = await horizonte.get('/api/instancias');
    assert.equal(r.status, 200);
    assert.ok(!r.corpo.some((i: any) => i.id === instanciaId));
  });

  test('desativar instância com conversas: muda estado para desativada', async () => {
    const r = await aurora.post(`/api/instancias/${instanciaId}/desativar`);
    assert.equal(r.status, 204);
    const row = await b.admin.query('SELECT estado FROM instancia_whatsapp WHERE id = $1', [instanciaId]);
    assert.equal(row.rows[0].estado, 'desativada');
  });

  test('instância sem nome cadastrado: 400', async () => {
    const r = await aurora.post('/api/instancias', {
      nome: '', provedorInstanciaId: 'inst-002', token: 'tok',
    });
    assert.equal(r.status, 400);
  });
});
