/**
 * Dados fictícios de demonstração.
 *
 * Duas empresas, para que o isolamento possa ser verificado no navegador:
 * entrar como alguém da Aurora nunca mostra nada da Horizonte.
 *
 * Toda mensagem aqui é marcada como SIMULADA no banco. Nenhuma passou pelo
 * WhatsApp. Recusa rodar com NODE_ENV=production.
 */
import pg from 'pg';
import { gerarHashSenha } from '../server/auth/senha.ts';

export const SENHA_DEMO = 'demo1234';

export const USUARIOS_DEMO = {
  aurora: [
    { nome: 'Patrícia Lima', email: 'patricia@aurora.demo', papel: 'admin' },
    { nome: 'Bruno Costa', email: 'bruno@aurora.demo', papel: 'atendente' },
    { nome: 'Carla Mendes', email: 'carla@aurora.demo', papel: 'atendente' },
  ],
  horizonte: [{ nome: 'Diego Ramos', email: 'diego@horizonte.demo', papel: 'admin' }],
  /** A agência (dona da plataforma): vê o painel Clientes. */
  agencia: [{ nome: 'Equipe L7', email: 'agencia@l7.demo', papel: 'admin' }],
} as const;

const ETAPAS = [
  { nome: 'Novo lead', cor: '#5B7F86' },
  { nome: 'Qualificado', cor: '#0E4F52' },
  { nome: 'Agendado', cor: '#2F6B4F' },
  { nome: 'Proposta', cor: '#8A6420' },
  { nome: 'Fechamento', cor: '#6B3F5E' },
];

const MOTIVOS = ['Preço acima do esperado', 'Lead parou de responder', 'Fechou com outra clínica', 'Sem horário compatível', 'Procedimento não indicado'];

type Msg = { de: 'lead' | 'equipe' | 'nota'; texto: string; minutosAtras: number; autor?: number };

interface LeadDemo {
  nome: string;
  telefone: string;
  email?: string;
  etapa: number;
  responsavel: number | null;
  titulo: string;
  estimado?: number;
  status?: 'ganho' | 'perdido';
  fechado?: number;
  recebido?: number;
  motivo?: number;
  conversa: Msg[];
}

const LEADS_AURORA: LeadDemo[] = [
  {
    nome: 'Mariana Souza', telefone: '+5511987650001', etapa: 0, responsavel: null, titulo: 'Harmonização facial', estimado: 280000,
    conversa: [
      { de: 'lead', texto: 'Oi! Vi o anúncio da harmonização. Vocês fazem avaliação?', minutosAtras: 42 },
      { de: 'lead', texto: 'Queria saber o valor também, se possível', minutosAtras: 41 },
    ],
  },
  {
    nome: 'Rafael Antunes', telefone: '+5511987650002', etapa: 1, responsavel: 1, titulo: 'Botox — testa e glabela', estimado: 120000,
    conversa: [
      { de: 'lead', texto: 'Boa tarde, quanto fica o botox?', minutosAtras: 60 * 26 },
      { de: 'equipe', texto: 'Oi, Rafael! Depende das áreas. Você pensa em testa, olhos ou glabela?', minutosAtras: 60 * 25, autor: 1 },
      { de: 'lead', texto: 'Testa e entre as sobrancelhas', minutosAtras: 60 * 24 },
      { de: 'nota', texto: 'Já fez botox em outra clínica em 2025. Sensível a preço.', minutosAtras: 60 * 24 - 5, autor: 1 },
      { de: 'lead', texto: 'Tem horário sábado?', minutosAtras: 18 },
    ],
  },
  {
    nome: 'Juliana Prado', telefone: '+5521987650003', email: 'juliana.prado@exemplo.com', etapa: 2, responsavel: 2, titulo: 'Avaliação — preenchimento labial', estimado: 190000,
    conversa: [
      { de: 'lead', texto: 'Quero marcar uma avaliação para preenchimento labial', minutosAtras: 60 * 50 },
      { de: 'equipe', texto: 'Perfeito, Juliana! Temos quinta às 15h ou sexta às 10h.', minutosAtras: 60 * 49, autor: 2 },
      { de: 'lead', texto: 'Quinta 15h fechado', minutosAtras: 60 * 48 },
      { de: 'equipe', texto: 'Agendado! Te mando um lembrete na véspera.', minutosAtras: 60 * 48 - 3, autor: 2 },
    ],
  },
  {
    nome: 'Fernanda Lopes', telefone: '+5511987650004', etapa: 3, responsavel: 1, titulo: 'Full face', estimado: 520000,
    conversa: [
      { de: 'lead', texto: 'Recebi a proposta. Dá pra parcelar em 10x?', minutosAtras: 60 * 5 },
      { de: 'equipe', texto: 'Dá sim, Fernanda. Em até 10x sem juros no cartão.', minutosAtras: 60 * 4, autor: 1 },
    ],
  },
  {
    nome: 'Tatiane Ribeiro', telefone: '+5511987650005', etapa: 4, responsavel: 2, titulo: 'Bioestimulador — 2 sessões', estimado: 360000,
    conversa: [
      { de: 'lead', texto: 'Vou fechar as duas sessões. Como faço o pagamento?', minutosAtras: 95 },
    ],
  },
  {
    nome: 'Camila Duarte', telefone: '+5531987650006', etapa: 4, responsavel: 1, titulo: 'Harmonização facial', status: 'ganho', estimado: 300000, fechado: 280000, recebido: 140000,
    conversa: [
      { de: 'lead', texto: 'Paguei a primeira parte, segue o comprovante', minutosAtras: 60 * 72 },
      { de: 'equipe', texto: 'Recebido, Camila! Te esperamos dia 14.', minutosAtras: 60 * 71, autor: 1 },
    ],
  },
  {
    nome: 'Patrícia Gomes', telefone: '+5511987650007', etapa: 3, responsavel: 2, titulo: 'Preenchimento de olheiras', status: 'perdido', estimado: 150000, motivo: 0,
    conversa: [
      { de: 'lead', texto: 'Achei um pouco caro, vou pensar', minutosAtras: 60 * 96 },
      { de: 'equipe', texto: 'Tudo bem, Patrícia. Se quiser rever, estou por aqui.', minutosAtras: 60 * 95, autor: 2 },
    ],
  },
  {
    nome: 'Lucas Martins', telefone: '+5511987650008', etapa: 1, responsavel: null, titulo: 'Skinbooster', estimado: 90000,
    conversa: [
      { de: 'lead', texto: 'Vocês atendem homens? Queria saber sobre skinbooster', minutosAtras: 7 },
    ],
  },
];

const LEADS_HORIZONTE: LeadDemo[] = [
  {
    nome: 'Otávio Cardoso', telefone: '+5511976540001', etapa: 0, responsavel: 0, titulo: 'Sofá retrátil 3 lugares', estimado: 459000,
    conversa: [{ de: 'lead', texto: 'Esse sofá retrátil tem em cinza?', minutosAtras: 30 }],
  },
  {
    nome: 'Beatriz Nogueira', telefone: '+5511976540002', etapa: 1, responsavel: 0, titulo: 'Mesa de jantar 6 lugares', estimado: 289000,
    conversa: [{ de: 'lead', texto: 'Qual o prazo de entrega para Campinas?', minutosAtras: 60 * 3 }],
  },
];

async function popularEmpresa(
  c: pg.Client,
  nome: string,
  usuarios: readonly { nome: string; email: string; papel: string }[],
  leads: LeadDemo[],
  senhaHash: string,
) {
  const emp = await c.query<{ id: string }>(
    `INSERT INTO empresa (nome, modo_demo) VALUES ($1, true) RETURNING id`, [nome]);
  const empresaId = emp.rows[0]!.id;
  // Contexto de tenant também no seed, para que os gatilhos de histórico e
  // as colunas padrão se comportem como na aplicação.
  await c.query(`SELECT set_config('app.empresa_id', $1, true)`, [empresaId]);

  const usuarioIds: string[] = [];
  for (const u of usuarios) {
    const r = await c.query<{ id: string }>(
      `INSERT INTO usuario (empresa_id, nome, email, papel) VALUES ($1, $2, $3, $4) RETURNING id`,
      [empresaId, u.nome, u.email, u.papel]);
    usuarioIds.push(r.rows[0]!.id);
    await c.query(`INSERT INTO credencial (usuario_id, email, senha_hash) VALUES ($1, $2, $3)`, [r.rows[0]!.id, u.email, senhaHash]);
  }

  const pipe = await c.query<{ id: string }>(
    `INSERT INTO pipeline (empresa_id, nome, padrao) VALUES ($1, 'Funil de vendas', true) RETURNING id`, [empresaId]);
  const pipelineId = pipe.rows[0]!.id;
  const etapaIds: string[] = [];
  for (const [i, e] of ETAPAS.entries()) {
    const r = await c.query<{ id: string }>(
      `INSERT INTO etapa (empresa_id, pipeline_id, nome, ordem, cor) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [empresaId, pipelineId, e.nome, i + 1, e.cor]);
    etapaIds.push(r.rows[0]!.id);
  }
  const motivoIds: string[] = [];
  for (const [i, m] of MOTIVOS.entries()) {
    const r = await c.query<{ id: string }>(
      `INSERT INTO motivo_perda (empresa_id, nome, ordem) VALUES ($1, $2, $3) RETURNING id`, [empresaId, m, i]);
    motivoIds.push(r.rows[0]!.id);
  }
  const inst = await c.query<{ id: string }>(
    `INSERT INTO instancia_whatsapp (empresa_id, provedor, provedor_instancia_id, nome, estado)
     VALUES ($1, 'simulador', 'simulador', 'Simulador (sem WhatsApp)', 'simulado') RETURNING id`, [empresaId]);
  const instanciaId = inst.rows[0]!.id;

  for (const lead of leads) {
    const ct = await c.query<{ id: string }>(
      `INSERT INTO contato (empresa_id, nome, telefone_e164, email, origem) VALUES ($1, $2, $3, $4, 'demonstracao') RETURNING id`,
      [empresaId, lead.nome, lead.telefone, lead.email ?? null]);
    const contatoId = ct.rows[0]!.id;
    const responsavel = lead.responsavel == null ? null : usuarioIds[lead.responsavel] ?? null;
    const ultima = lead.conversa.filter((m) => m.de !== 'nota').at(-1)!;
    const cv = await c.query<{ id: string }>(
      `INSERT INTO conversa (empresa_id, contato_id, instancia_id, provedor_chat_id, responsavel_id,
                             ultima_mensagem_em, ultima_mensagem_de)
       VALUES ($1, $2, $3, $4, $5, now() - make_interval(mins => $6), $7) RETURNING id`,
      [empresaId, contatoId, instanciaId, `${lead.telefone.slice(1)}@s.whatsapp.net`, responsavel,
       ultima.minutosAtras, ultima.de === 'lead' ? 'entrada' : 'saida']);
    const conversaId = cv.rows[0]!.id;

    const primeira = lead.conversa[0]!.minutosAtras;
    const op = await c.query<{ id: string }>(
      `INSERT INTO oportunidade (empresa_id, contato_id, conversa_id, pipeline_id, etapa_id, titulo, responsavel_id,
                                 valor_estimado_cents, ultima_interacao_em, criada_em)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() - make_interval(mins => $9), now() - make_interval(mins => $10))
       RETURNING id`,
      [empresaId, contatoId, conversaId, pipelineId, etapaIds[0], lead.titulo, responsavel, lead.estimado ?? null,
       ultima.minutosAtras, primeira]);
    const opId = op.rows[0]!.id;
    // Avança etapa por etapa, para o histórico ficar com cara de uso real.
    for (let e = 1; e <= lead.etapa; e++) {
      await c.query('UPDATE oportunidade SET etapa_id = $1 WHERE id = $2', [etapaIds[e], opId]);
    }
    if (lead.status === 'ganho') {
      await c.query(
        `UPDATE oportunidade SET status_comercial = 'ganho', valor_fechado_cents = $1, valor_recebido_cents = $2,
                                 data_venda = current_date - 3 WHERE id = $3`,
        [lead.fechado, lead.recebido ?? null, opId]);
    }
    if (lead.status === 'perdido') {
      await c.query(`UPDATE oportunidade SET status_comercial = 'perdido', motivo_perda_id = $1 WHERE id = $2`,
        [motivoIds[lead.motivo ?? 0], opId]);
    }

    for (const [i, m] of lead.conversa.entries()) {
      const autor = m.autor == null ? null : usuarioIds[m.autor] ?? null;
      // Todas simuladas: o seed nunca finge que algo veio do WhatsApp.
      const [direcao, origem, simulada, nota] =
        m.de === 'lead' ? ['entrada', 'simulador', true, false]
        : m.de === 'equipe' ? ['saida', 'interface', true, false]
        : ['saida', 'interface', false, true];
      await c.query(
        `INSERT INTO mensagem (empresa_id, conversa_id, oportunidade_id, provedor_id, direcao, tipo, texto,
                               origem, simulada, nota_interna, autor_id, criado_em)
         VALUES ($1, $2, $3, $4, $5, 'Conversation', $6, $7, $8, $9, $10, now() - make_interval(mins => $11))`,
        [empresaId, conversaId, opId, `seed:${conversaId}:${i}`, direcao, m.texto, origem, simulada, nota, autor, m.minutosAtras]);
    }
  }
  return empresaId;
}

async function popularAgencia(c: pg.Client, senhaHash: string): Promise<void> {
  await popularEmpresa(c, 'L7 Mídia (agência)', USUARIOS_DEMO.agencia, [], senhaHash);
  await c.query(`INSERT INTO operador_plataforma (usuario_id)
                 SELECT usuario_id FROM credencial WHERE email = $1`, [USUARIOS_DEMO.agencia[0].email]);
}

export async function popularDemo(urlAdminNoBanco: string, log: (m: string) => void = () => {}): Promise<boolean> {
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('Seed de demonstração recusado: NODE_ENV=production.');
  }
  const c = new pg.Client({ connectionString: urlAdminNoBanco });
  await c.connect();
  try {
    await c.query('SET ROLE crm_owner');
    const ja = await c.query('SELECT 1 FROM empresa WHERE modo_demo LIMIT 1');
    const senhaHash = await gerarHashSenha(SENHA_DEMO);
    if (ja.rowCount) {
      // Bancos de demo anteriores ao painel da agência ganham a empresa da agência.
      const temAgencia = await c.query('SELECT 1 FROM credencial WHERE email = $1', [USUARIOS_DEMO.agencia[0].email]);
      if (!temAgencia.rowCount) {
        await c.query('BEGIN');
        await popularAgencia(c, senhaHash);
        await c.query('COMMIT');
        log('empresa da agência (demo) criada');
      } else {
        log('dados de demonstração já existem — nada a fazer');
      }
      return false;
    }
    await c.query('BEGIN');
    await popularEmpresa(c, 'Clínica Aurora Estética', USUARIOS_DEMO.aurora, LEADS_AURORA, senhaHash);
    await popularEmpresa(c, 'Loja Horizonte Móveis', USUARIOS_DEMO.horizonte, LEADS_HORIZONTE, senhaHash);
    await popularAgencia(c, senhaHash);
    await c.query('COMMIT');
    log('dados de demonstração criados (2 empresas, mensagens todas marcadas como simuladas)');
    return true;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
}
