/**
 * Bootstrap de PRODUÇÃO — cria uma empresa real (não-demo), um usuário admin
 * e o funil padrão. Diferente do seed de demonstração: nenhum lead fictício,
 * nenhuma mensagem, modo_demo=false (o simulador não existe aqui).
 *
 * Idempotente: se o e-mail do admin já tem credencial, não cria nada de novo.
 *
 * Esse admin é o dono da plataforma (a agência): ele é sempre marcado como
 * operador — quem vê o painel "Clientes", cadastra, bloqueia e acessa clientes.
 *
 * Uso (via env ou flags):
 *   NOME_EMPRESA, ADMIN_NOME, ADMIN_EMAIL, ADMIN_SENHA
 *   node --experimental-strip-types scripts/criar-empresa.ts \
 *     --empresa "L7 Mídia" --nome "Patrick" --email patrick@l7.com --senha '...'
 *
 * Lê DATABASE_ADMIN_URL (superusuário) e DATABASE_URL (para o nome do banco).
 */
import pg from 'pg';
import { carregarDotEnv, envObrigatorio, nomeDoBanco } from '../server/config.ts';
import { gerarHashSenha } from '../server/auth/senha.ts';

const ETAPAS = [
  { nome: 'Novo lead', cor: '#5B7F86' },
  { nome: 'Qualificado', cor: '#0E4F52' },
  { nome: 'Proposta', cor: '#8A6420' },
  { nome: 'Negociação', cor: '#2F6B4F' },
  { nome: 'Fechamento', cor: '#6B3F5E' },
];
const MOTIVOS = ['Preço acima do esperado', 'Parou de responder', 'Fechou com concorrente', 'Sem perfil', 'Fora de prazo'];

function arg(nome: string): string | undefined {
  const i = process.argv.indexOf(`--${nome}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  carregarDotEnv();
  const adminUrl = envObrigatorio('DATABASE_ADMIN_URL');
  const appUrl = envObrigatorio('DATABASE_URL');
  const banco = nomeDoBanco(appUrl);

  const nomeEmpresa = arg('empresa') ?? process.env['NOME_EMPRESA'];
  const adminNome = arg('nome') ?? process.env['ADMIN_NOME'];
  const adminEmail = (arg('email') ?? process.env['ADMIN_EMAIL'])?.toLowerCase();
  const adminSenha = arg('senha') ?? process.env['ADMIN_SENHA'];
  if (!nomeEmpresa || !adminNome || !adminEmail || !adminSenha) {
    throw new Error('Faltam dados: NOME_EMPRESA, ADMIN_NOME, ADMIN_EMAIL, ADMIN_SENHA (env ou flags).');
  }
  if (adminSenha.length < 8) throw new Error('ADMIN_SENHA deve ter pelo menos 8 caracteres.');

  const u = new URL(adminUrl);
  u.pathname = `/${banco}`;
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  try {
    await c.query('SET ROLE crm_owner');

    const ja = await c.query('SELECT 1 FROM credencial WHERE email = $1', [adminEmail]);
    const marcarOperador = () => c.query(
      `INSERT INTO operador_plataforma (usuario_id)
       SELECT usuario_id FROM credencial WHERE email = $1
       ON CONFLICT (usuario_id) DO NOTHING`, [adminEmail]);
    if (ja.rowCount) {
      await marcarOperador();
      process.stdout.write(`  · já existe credencial para ${adminEmail} — mantida (operador da plataforma)\n`);
      return;
    }

    await c.query('BEGIN');
    const emp = await c.query<{ id: string }>(
      `INSERT INTO empresa (nome, modo_demo) VALUES ($1, false) RETURNING id`, [nomeEmpresa]);
    const empresaId = emp.rows[0]!.id;
    await c.query(`SELECT set_config('app.empresa_id', $1, true)`, [empresaId]);

    const usr = await c.query<{ id: string }>(
      `INSERT INTO usuario (empresa_id, nome, email, papel) VALUES ($1, $2, $3, 'admin') RETURNING id`,
      [empresaId, adminNome, adminEmail]);
    const senhaHash = await gerarHashSenha(adminSenha);
    await c.query(`INSERT INTO credencial (usuario_id, email, senha_hash) VALUES ($1, $2, $3)`,
      [usr.rows[0]!.id, adminEmail, senhaHash]);

    const pipe = await c.query<{ id: string }>(
      `INSERT INTO pipeline (empresa_id, nome, padrao) VALUES ($1, 'Funil de vendas', true) RETURNING id`, [empresaId]);
    const pipelineId = pipe.rows[0]!.id;
    for (const [i, e] of ETAPAS.entries()) {
      await c.query(`INSERT INTO etapa (empresa_id, pipeline_id, nome, ordem, cor) VALUES ($1, $2, $3, $4, $5)`,
        [empresaId, pipelineId, e.nome, i + 1, e.cor]);
    }
    for (const [i, m] of MOTIVOS.entries()) {
      await c.query(`INSERT INTO motivo_perda (empresa_id, nome, ordem) VALUES ($1, $2, $3)`, [empresaId, m, i]);
    }
    await marcarOperador();
    await c.query('COMMIT');
    process.stdout.write(`  · empresa "${nomeEmpresa}" e admin ${adminEmail} criados\n`);
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  process.stderr.write(`Falha ao criar empresa: ${(e as Error).message}\n`);
  process.exit(1);
});
