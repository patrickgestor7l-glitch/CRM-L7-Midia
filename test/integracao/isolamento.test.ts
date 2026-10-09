/**
 * Isolamento entre empresas — verificado CONTRA O BANCO e as políticas
 * efetivamente configuradas. É o spike S-08 da especificação.
 *
 * Toda consulta aqui roda como crm_app, a mesma role do servidor. Nenhuma
 * verificação depende do código da aplicação se comportar bem: o que se testa
 * é o que o Postgres permite e recusa.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { comTenant } from '../../server/db/conexao.ts';
import { criarBancoTeste, type BancoTeste } from './ambiente.ts';

let b: BancoTeste;
let pool: pg.Pool;
const A = () => ({ empresaId: b.ids.aurora, usuarioId: null });
const B = () => ({ empresaId: b.ids.horizonte, usuarioId: null });

before(async () => {
  b = await criarBancoTeste('isolamento');
  pool = new pg.Pool({ connectionString: b.appUrl, max: 1 }); // UMA conexão física: força o reuso
});
after(async () => {
  await pool.end();
  await b.fechar();
});

async function contarComo(ctx: { empresaId: string; usuarioId: null } | null, tabela: string): Promise<number> {
  if (!ctx) {
    const c = await pool.connect();
    try {
      return (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${tabela}`)).rows[0]!.n;
    } finally {
      c.release();
    }
  }
  return comTenant(ctx, async (c) => (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${tabela}`)).rows[0]!.n, pool);
}

describe('a role da aplicação', () => {
  test('crm_app não é superusuário nem tem BYPASSRLS', async () => {
    const r = await b.admin.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'crm_app'`);
    assert.equal(r.rows[0].rolsuper, false);
    assert.equal(r.rows[0].rolbypassrls, false);
  });

  test('crm_app não é membro de crm_owner (não herda os poderes do dono)', async () => {
    const r = await b.admin.query(`SELECT pg_has_role('crm_app', 'crm_owner', 'MEMBER') AS membro`);
    assert.equal(r.rows[0].membro, false);
  });

  test('crm_app não é dona de nenhuma tabela — o dono ignoraria o RLS', async () => {
    const r = await b.admin.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
        WHERE r.rolname = 'crm_app' AND c.relkind = 'r'`);
    assert.equal(r.rows[0].n, 0);
  });

  test('a conexão do teste é de fato crm_app', async () => {
    const r = await pool.query('SELECT current_user');
    assert.equal(r.rows[0].current_user, 'crm_app');
  });
});

describe('políticas configuradas', () => {
  test('toda tabela com empresa_id tem RLS ATIVO e FORÇADO, com política', async () => {
    const r = await b.admin.query(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
             (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid)::int AS politicas
        FROM pg_class c
       WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
         AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'empresa_id' AND NOT a.attisdropped)
         AND c.relname <> 'sessao'`);
    assert.ok(r.rows.length >= 13, `esperava ao menos 13 tabelas de tenant, achei ${r.rows.length}`);
    for (const t of r.rows) {
      assert.equal(t.relrowsecurity, true, `${t.relname}: RLS desativado`);
      assert.equal(t.relforcerowsecurity, true, `${t.relname}: RLS não forçado`);
      assert.ok(t.politicas >= 1, `${t.relname}: sem política`);
    }
  });

  test('credencial e sessao são inacessíveis para a aplicação', async () => {
    for (const t of ['credencial', 'sessao']) {
      await assert.rejects(pool.query(`SELECT * FROM ${t} LIMIT 1`), (e: any) => e.code === '42501', `${t} deveria negar leitura`);
    }
  });
});

describe('leitura', () => {
  test('SEM contexto de tenant, a consulta devolve zero linhas — mesmo com dados no banco', async () => {
    const total = (await b.admin.query('SELECT count(*)::int AS n FROM contato')).rows[0].n;
    assert.ok(total > 0, 'pré-condição: o banco tem contatos');
    for (const t of ['contato', 'conversa', 'mensagem', 'oportunidade', 'usuario', 'empresa']) {
      assert.equal(await contarComo(null, t), 0, `${t} vazou sem contexto`);
    }
  });

  test('com contexto da Aurora, vê exatamente os registros da Aurora', async () => {
    for (const t of ['contato', 'conversa', 'mensagem', 'oportunidade', 'usuario']) {
      const esperado = (await b.admin.query(`SELECT count(*)::int AS n FROM ${t} WHERE empresa_id = $1`, [b.ids.aurora])).rows[0].n;
      assert.equal(await contarComo(A(), t), esperado, t);
    }
    assert.equal(await contarComo(A(), 'empresa'), 1);
  });

  test('a Aurora não encontra um registro da Horizonte nem pelo id exato', async () => {
    const idB = (await b.admin.query('SELECT id FROM oportunidade WHERE empresa_id = $1 LIMIT 1', [b.ids.horizonte])).rows[0].id;
    const r = await comTenant(A(), (c) => c.query('SELECT * FROM oportunidade WHERE id = $1', [idB]), pool);
    assert.equal(r.rowCount, 0);
  });
});

describe('escrita', () => {
  test('WITH CHECK: inserir com empresa_id de outra empresa é RECUSADO pelo banco', async () => {
    await assert.rejects(
      comTenant(A(), (c) => c.query(
        `INSERT INTO contato (empresa_id, nome, telefone_e164) VALUES ($1, 'Intruso', '+5511900000099')`, [b.ids.horizonte]), pool),
      (e: any) => e.code === '42501' && /row-level security/.test(e.message),
    );
  });

  test('UPDATE em registro de outra empresa não afeta nenhuma linha', async () => {
    const idB = (await b.admin.query('SELECT id, titulo FROM oportunidade WHERE empresa_id = $1 LIMIT 1', [b.ids.horizonte])).rows[0];
    const r = await comTenant(A(), (c) => c.query(`UPDATE oportunidade SET titulo = 'invadido' WHERE id = $1`, [idB.id]), pool);
    assert.equal(r.rowCount, 0);
    const depois = (await b.admin.query('SELECT titulo FROM oportunidade WHERE id = $1', [idB.id])).rows[0].titulo;
    assert.equal(depois, idB.titulo, 'o título da Horizonte não pode mudar');
  });

  test('DELETE em registro de outra empresa não afeta nenhuma linha', async () => {
    const idB = (await b.admin.query('SELECT id FROM mensagem WHERE empresa_id = $1 LIMIT 1', [b.ids.horizonte])).rows[0].id;
    const r = await comTenant(A(), (c) => c.query('DELETE FROM mensagem WHERE id = $1', [idB]), pool);
    assert.equal(r.rowCount, 0);
    assert.equal((await b.admin.query('SELECT 1 FROM mensagem WHERE id = $1', [idB])).rowCount, 1);
  });

  test('UPDATE não consegue MOVER um registro próprio para outra empresa', async () => {
    const idA = (await b.admin.query('SELECT id FROM contato WHERE empresa_id = $1 LIMIT 1', [b.ids.aurora])).rows[0].id;
    await assert.rejects(
      comTenant(A(), (c) => c.query('UPDATE contato SET empresa_id = $1 WHERE id = $2', [b.ids.horizonte, idA]), pool),
      (e: any) => e.code === '42501',
    );
  });

  test('chave estrangeira composta: não dá para apontar para registro de outra empresa', async () => {
    // Checagens de FK NÃO passam pelo RLS no Postgres. Sem a FK composta
    // (empresa_id, contato_id), esta conversa da Aurora apontaria para um
    // contato da Horizonte.
    const contatoB = (await b.admin.query('SELECT id FROM contato WHERE empresa_id = $1 LIMIT 1', [b.ids.horizonte])).rows[0].id;
    const instA = (await b.admin.query('SELECT id FROM instancia_whatsapp WHERE empresa_id = $1 LIMIT 1', [b.ids.aurora])).rows[0].id;
    await assert.rejects(
      comTenant(A(), (c) => c.query(
        `INSERT INTO conversa (empresa_id, contato_id, instancia_id, provedor_chat_id) VALUES (tenant_atual(), $1, $2, 'x@s.whatsapp.net')`,
        [contatoB, instA]), pool),
      (e: any) => e.code === '23503',
    );
  });

  test('histórico e auditoria são somente-inclusão para a aplicação', async () => {
    for (const t of ['log_auditoria', 'oportunidade_etapa_historico']) {
      await assert.rejects(comTenant(A(), (c) => c.query(`DELETE FROM ${t}`), pool), (e: any) => e.code === '42501', `${t}: DELETE deveria ser negado`);
      await assert.rejects(comTenant(A(), (c) => c.query(`UPDATE ${t} SET empresa_id = empresa_id`), pool), (e: any) => e.code === '42501', `${t}: UPDATE deveria ser negado`);
    }
  });
});

describe('reuso de conexão (DEC-16) — o modo de falha silencioso', () => {
  test('a MESMA conexão física, usada pela Aurora e depois pela Horizonte, não vaza contexto', async () => {
    const pidA = await comTenant(A(), async (c) => (await c.query('SELECT pg_backend_pid() AS p')).rows[0].p, pool);
    const contatosB = await comTenant(B(), async (c) => {
      const pid = (await c.query('SELECT pg_backend_pid() AS p')).rows[0].p;
      assert.equal(pid, pidA, 'pré-condição: precisa ser a mesma conexão física');
      return (await c.query('SELECT empresa_id FROM contato')).rows;
    }, pool);
    assert.ok(contatosB.length > 0);
    assert.ok(contatosB.every((r: any) => r.empresa_id === b.ids.horizonte), 'a Horizonte viu contato da Aurora');
  });

  test('depois da transação, a conexão devolvida ao pool não carrega tenant nenhum', async () => {
    await comTenant(A(), (c) => c.query('SELECT 1'), pool);
    const c = await pool.connect();
    try {
      const r = await c.query(`SELECT current_setting('app.empresa_id', true) AS t, (SELECT count(*)::int FROM contato) AS n`);
      assert.ok(!r.rows[0].t, `contexto sobreviveu à transação: ${r.rows[0].t}`);
      assert.equal(r.rows[0].n, 0);
    } finally {
      c.release();
    }
  });

  test('mesmo um SET de sessão (bug de código) é limpo pelo RESET ALL ao devolver a conexão', async () => {
    // Simula um desenvolvedor usando SET em vez de SET LOCAL.
    await comTenant(A(), (c) => c.query(`SELECT set_config('app.empresa_id', $1, false)`, [b.ids.aurora]), pool);
    const c = await pool.connect();
    try {
      const n = (await c.query('SELECT count(*)::int AS n FROM contato')).rows[0].n;
      assert.equal(n, 0, 'SET de sessão vazou para a próxima requisição');
    } finally {
      c.release();
    }
  });
});

describe('funções de autenticação', () => {
  test('a aplicação valida sessão pela função, sem acesso à tabela', async () => {
    const r = await pool.query(`SELECT * FROM auth_validar_sessao('token-que-nao-existe')`);
    assert.equal(r.rowCount, 0);
  });

  test('auth_criar_sessao deriva a empresa do usuário — não aceita empresa como parâmetro', async () => {
    const assinatura = (await b.admin.query(`SELECT pg_get_function_arguments('auth_criar_sessao'::regproc) AS a`)).rows[0].a;
    assert.ok(!/empresa/.test(assinatura), `a função não deveria receber empresa: ${assinatura}`);
  });

  test('funções SECURITY DEFINER têm search_path fixo', async () => {
    const r = await b.admin.query(`
      SELECT proname, proconfig FROM pg_proc
       WHERE prosecdef AND pronamespace = 'public'::regnamespace`);
    assert.ok(r.rows.length >= 5);
    for (const f of r.rows) {
      assert.ok((f.proconfig ?? []).some((c: string) => c.startsWith('search_path=')), `${f.proname} sem search_path fixo`);
    }
  });
});

describe('controle negativo — o teste consegue detectar um isolamento quebrado', () => {
  // Sem isto, os testes acima poderiam estar passando por um motivo errado
  // (ex.: banco vazio, consulta errada). Aqui a proteção é desligada de
  // propósito e o vazamento PRECISA aparecer; depois ela é religada.
  test('com RLS desligado na tabela, a mesma consulta sem contexto VAZA dados', async () => {
    await b.admin.query('ALTER TABLE contato NO FORCE ROW LEVEL SECURITY');
    await b.admin.query('ALTER TABLE contato DISABLE ROW LEVEL SECURITY');
    try {
      const vazou = await contarComo(null, 'contato');
      assert.ok(vazou > 0, 'o controle negativo não detectou o vazamento — o teste de isolamento seria inútil');
    } finally {
      await b.admin.query('ALTER TABLE contato ENABLE ROW LEVEL SECURITY');
      await b.admin.query('ALTER TABLE contato FORCE ROW LEVEL SECURITY');
    }
    assert.equal(await contarComo(null, 'contato'), 0, 'proteção religada');
  });

  test('com BYPASSRLS concedido à aplicação, a Aurora passaria a ver a Horizonte', async () => {
    await b.admin.query('ALTER ROLE crm_app BYPASSRLS');
    const c = new pg.Client({ connectionString: b.appUrl });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.empresa_id', $1, true)`, [b.ids.aurora]);
      const r = await c.query('SELECT DISTINCT empresa_id FROM contato');
      await c.query('COMMIT');
      assert.ok(r.rowCount! > 1, 'com BYPASSRLS o vazamento deveria aparecer');
    } finally {
      await c.end();
      await b.admin.query('ALTER ROLE crm_app NOBYPASSRLS');
    }
    const r = await b.admin.query(`SELECT rolbypassrls FROM pg_roles WHERE rolname = 'crm_app'`);
    assert.equal(r.rows[0].rolbypassrls, false, 'atributo restaurado');
  });
});
