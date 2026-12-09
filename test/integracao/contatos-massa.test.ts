/**
 * Testes de integração — contatos: apagar, mover de etapa, exportar e importar.
 *
 * Tudo contra o Postgres real com RLS: a exclusão precisa levar conversas,
 * mensagens e oportunidades junto (sem quebrar chave estrangeira), e nenhuma
 * ação em massa pode alcançar contato de outra empresa.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

let b: BancoTeste;
let api: ApiTeste;
let admin: Cliente;      // Patrícia (admin, Aurora)
let atendente: Cliente;  // Bruno (atendente, Aurora)
let horizonte: Cliente;  // Diego (outra empresa)

before(async () => {
  b = await criarBancoTeste('contatos_massa');
  api = await subirApi(b);
  admin = await api.entrar('patricia@aurora.demo');
  atendente = await api.entrar('bruno@aurora.demo');
  horizonte = await api.entrar('diego@horizonte.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
});

async function contar(tabela: string, onde: string, params: unknown[]): Promise<number> {
  const r = await b.admin.query(`SELECT count(*)::int AS n FROM ${tabela} WHERE ${onde}`, params);
  return r.rows[0].n as number;
}

/** Contato da Aurora com conversa, mensagens e oportunidade (o que o seed tiver de mais completo). */
async function contatoCompleto(): Promise<string> {
  const r = await b.admin.query(
    `SELECT ct.id FROM contato ct
      WHERE ct.empresa_id = $1
        AND EXISTS (SELECT 1 FROM conversa cv JOIN mensagem m ON m.conversa_id = cv.id WHERE cv.contato_id = ct.id)
        AND EXISTS (SELECT 1 FROM oportunidade o WHERE o.contato_id = ct.id)
      LIMIT 1`,
    [b.ids.aurora],
  );
  assert.ok(r.rows[0], 'o seed deve ter um contato com conversa e oportunidade');
  return r.rows[0].id;
}

describe('apagar contatos', () => {
  test('apaga o contato com conversas, mensagens, oportunidades e histórico de etapa', async () => {
    const id = await contatoCompleto();
    const ops = (await b.admin.query('SELECT id FROM oportunidade WHERE contato_id = $1', [id])).rows.map((l) => l.id);
    assert.ok(await contar('oportunidade_etapa_historico', 'oportunidade_id = ANY($1)', [ops]) > 0);

    const r = await admin.post('/api/contatos/excluir', { ids: [id] });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.excluidos, 1);

    assert.equal(await contar('contato', 'id = $1', [id]), 0);
    assert.equal(await contar('conversa', 'contato_id = $1', [id]), 0);
    assert.equal(await contar('oportunidade', 'contato_id = $1', [id]), 0);
    assert.equal(await contar('oportunidade_etapa_historico', 'oportunidade_id = ANY($1)', [ops]), 0);
    assert.equal((await admin.get(`/api/contatos/${id}`)).status, 404);
  });

  test('deixa no log só o registro da exclusão, sem dado pessoal', async () => {
    const novo = await admin.post('/api/contatos', { nome: 'Para Apagar', telefone: '(11) 97777-1234' });
    assert.equal(novo.status, 201);
    await admin.post('/api/contatos/excluir', { ids: [novo.corpo.id] });
    const log = await b.admin.query(
      `SELECT usuario_id, valor_anterior, valor_novo FROM log_auditoria WHERE entidade_id = $1 AND acao = 'excluido'`,
      [novo.corpo.id],
    );
    assert.equal(log.rows.length, 1);
    assert.ok(log.rows[0].usuario_id, 'registra quem apagou');
    assert.equal(log.rows[0].valor_anterior, null);
    assert.equal(log.rows[0].valor_novo, null);
  });

  test('o mesmo telefone pode voltar a ser cadastrado depois de apagado', async () => {
    const a = await admin.post('/api/contatos', { nome: 'Volta', telefone: '(11) 97777-4321' });
    await admin.post('/api/contatos/excluir', { ids: [a.corpo.id] });
    const de_novo = await admin.post('/api/contatos', { nome: 'Volta', telefone: '(11) 97777-4321' });
    assert.equal(de_novo.status, 201);
  });

  test('atendente não pode apagar', async () => {
    const id = (await admin.get('/api/contatos')).corpo[0].id;
    const r = await atendente.post('/api/contatos/excluir', { ids: [id] });
    assert.equal(r.status, 403);
    assert.equal(await contar('contato', 'id = $1', [id]), 1);
  });

  test('não alcança contato de outra empresa', async () => {
    const alheio = (await admin.get('/api/contatos')).corpo[0].id;
    const r = await horizonte.post('/api/contatos/excluir', { ids: [alheio] });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.excluidos, 0);
    assert.equal(await contar('contato', 'id = $1', [alheio]), 1);
  });

  test('pede ao menos um contato', async () => {
    const r = await admin.post('/api/contatos/excluir', { ids: [] });
    assert.equal(r.status, 400);
  });
});

describe('mover contatos de etapa', () => {
  test('move a oportunidade em aberto e cria uma para quem não tem', async () => {
    const etapas = (await admin.get('/api/funil')).corpo.etapas as { id: string }[];
    const destino = etapas[etapas.length - 1]!.id;
    const comOp = await b.admin.query(
      `SELECT contato_id AS id FROM oportunidade WHERE empresa_id = $1 AND status_comercial = 'em_aberto' AND etapa_id <> $2 LIMIT 1`,
      [b.ids.aurora, destino],
    );
    const semOp = await admin.post('/api/contatos', { nome: 'Sem Oportunidade', telefone: '(21) 96666-0001' });
    const ids = [comOp.rows[0].id, semOp.corpo.id];

    const r = await admin.post('/api/contatos/mover-etapa', { ids, etapaId: destino });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.ok(r.corpo.movidas >= 1);
    assert.equal(r.corpo.criadas, 1);

    const abertas = await b.admin.query(
      `SELECT contato_id, etapa_id FROM oportunidade WHERE contato_id = ANY($1) AND status_comercial = 'em_aberto'`, [ids]);
    assert.ok(abertas.rows.every((l) => l.etapa_id === destino));
    const hist = await contar('oportunidade_etapa_historico',
      `etapa_nova_id = $1 AND oportunidade_id IN (SELECT id FROM oportunidade WHERE contato_id = $2)`, [destino, comOp.rows[0].id]);
    assert.ok(hist >= 1, 'a mudança de etapa entra no histórico');
  });

  test('atendente não pode mover em massa', async () => {
    const etapas = (await admin.get('/api/funil')).corpo.etapas as { id: string }[];
    const id = (await admin.get('/api/contatos')).corpo[0].id;
    const r = await atendente.post('/api/contatos/mover-etapa', { ids: [id], etapaId: etapas[0]!.id });
    assert.equal(r.status, 403);
  });

  test('etapa de outra empresa é recusada', async () => {
    const etapaAlheia = (await horizonte.get('/api/funil')).corpo.etapas[0].id;
    const id = (await admin.get('/api/contatos')).corpo[0].id;
    const r = await admin.post('/api/contatos/mover-etapa', { ids: [id], etapaId: etapaAlheia });
    assert.equal(r.status, 422);
  });
});

describe('exportar e importar', () => {
  test('exporta CSV que abre no Excel (BOM, ponto e vírgula) com todos os contatos', async () => {
    const r = await admin.postArquivo('/api/contatos/exportar', {});
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') ?? '', /text\/csv/);
    assert.match(r.headers.get('content-disposition') ?? '', /attachment; filename="contatos-/);
    const texto = r.dados.toString('utf8');
    assert.ok(texto.startsWith('﻿Nome;Telefone;E-mail'));
    const total = await contar('contato', 'empresa_id = $1', [b.ids.aurora]);
    assert.equal(texto.trim().split('\r\n').length, total + 1);
    // Nada da outra empresa
    const alheio = await b.admin.query('SELECT nome FROM contato WHERE empresa_id = $1 AND nome IS NOT NULL LIMIT 1', [b.ids.horizonte]);
    assert.ok(!texto.includes(alheio.rows[0].nome));
  });

  test('exporta só os selecionados', async () => {
    const lista = (await admin.get('/api/contatos')).corpo.slice(0, 2).map((c: { id: string }) => c.id);
    const r = await admin.postArquivo('/api/contatos/exportar', { ids: lista });
    assert.equal(r.dados.toString('utf8').trim().split('\r\n').length, 3);
  });

  test('atendente não pode exportar', async () => {
    const r = await atendente.postArquivo('/api/contatos/exportar', {});
    assert.equal(r.status, 403);
  });

  test('importa: cria novos, pula os que já existem e aponta linhas inválidas', async () => {
    const existente = (await admin.get('/api/contatos')).corpo[0];
    const csv = [
      'Nome;Celular;E-mail;Obs',
      'Ana Importada;(31) 99999-0001;ana@exemplo.com;veio da planilha',
      '"Silva, Bruno";31999990002;;',
      `Repetido;${existente.telefone};;`,
      'Sem Telefone;;;',
      'Número Ruim;123;;',
      'Ana de Novo;(31) 99999-0001;;',
    ].join('\r\n');
    const r = await admin.post('/api/contatos/importar', { csv });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.criados, 2);
    assert.equal(r.corpo.jaExistiam, 2);
    assert.equal(r.corpo.totalInvalidos, 2);
    assert.deepEqual(r.corpo.invalidos.map((i: { linha: number }) => i.linha), [5, 6]);

    const ana = await b.admin.query(`SELECT nome, email, observacoes, origem, empresa_id FROM contato WHERE telefone_e164 = '+5531999990001'`);
    assert.equal(ana.rows[0].nome, 'Ana Importada');
    assert.equal(ana.rows[0].email, 'ana@exemplo.com');
    assert.equal(ana.rows[0].origem, 'importacao');
    assert.equal(ana.rows[0].empresa_id, b.ids.aurora);
    const bruno = await b.admin.query(`SELECT nome FROM contato WHERE telefone_e164 = '+5531999990002'`);
    assert.equal(bruno.rows[0].nome, 'Silva, Bruno');
  });

  test('o arquivo exportado volta a ser importado sem duplicar nada', async () => {
    const csv = (await admin.postArquivo('/api/contatos/exportar', {})).dados.toString('utf8');
    const r = await admin.post('/api/contatos/importar', { csv });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.criados, 0);
    assert.equal(r.corpo.totalInvalidos, 0);
  });

  test('planilha sem coluna de telefone explica o que falta', async () => {
    const r = await admin.post('/api/contatos/importar', { csv: 'Nome;Cidade\nAna;BH' });
    assert.equal(r.status, 422);
    assert.equal(r.corpo.erro, 'planilha_sem_telefone');
  });

  test('atendente não pode importar', async () => {
    const r = await atendente.post('/api/contatos/importar', { csv: 'Nome;Telefone\nX;(31) 98888-0000' });
    assert.equal(r.status, 403);
  });
});
