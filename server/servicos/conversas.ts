import { randomUUID } from 'node:crypto';
import type { Cliente } from '../db/conexao.ts';
import type { ConversaDetalheDTO, ConversaResumoDTO, MensagemDTO } from '../compartilhado/tipos.ts';
import { naoEncontrado } from '../http/roteador.ts';
import { paraContato, paraMensagem, paraOportunidade, iso, SELECT_OPORTUNIDADE } from './mapeadores.ts';

export type Aba = 'nao_respondidas' | 'minhas' | 'todas';

const SELECT_CONVERSA = `
  SELECT cv.*, ct.nome AS contato_nome, ct.telefone_e164 AS contato_telefone,
         u.nome AS responsavel_nome, i.nome AS canal_nome, i.provedor AS canal_provedor,
         ult.texto AS previa, ult.simulada AS previa_simulada
    FROM conversa cv
    JOIN contato ct ON ct.id = cv.contato_id
    JOIN instancia_whatsapp i ON i.id = cv.instancia_id
    LEFT JOIN usuario u ON u.id = cv.responsavel_id
    LEFT JOIN LATERAL (
      SELECT m.texto, m.simulada FROM mensagem m
       WHERE m.conversa_id = cv.id AND NOT m.nota_interna
       ORDER BY m.criado_em DESC LIMIT 1
    ) ult ON true`;

function paraResumo(r: Record<string, unknown>): ConversaResumoDTO {
  return {
    id: String(r['id']),
    contatoId: String(r['contato_id']),
    contatoNome: (r['contato_nome'] as string | null) ?? null,
    contatoTelefone: String(r['contato_telefone']),
    responsavelId: (r['responsavel_id'] as string | null) ?? null,
    responsavelNome: (r['responsavel_nome'] as string | null) ?? null,
    status: r['status_conversa'] as 'aberta' | 'fechada',
    ultimaMensagemEm: iso(r['ultima_mensagem_em']),
    aguardandoResposta: r['ultima_mensagem_de'] === 'entrada' && r['status_conversa'] === 'aberta',
    previa: (r['previa'] as string | null) ?? null,
    previaSimulada: r['previa_simulada'] === true,
    canalNome: String(r['canal_nome']),
    canalSimulado: r['canal_provedor'] === 'simulador',
  };
}

export async function listarConversas(
  c: Cliente,
  o: { aba: Aba; usuarioId: string | null; busca?: string },
): Promise<{ conversas: ConversaResumoDTO[]; contadores: Record<Aba, number> }> {
  const cond: string[] = [];
  const params: unknown[] = [];
  if (o.aba === 'nao_respondidas') cond.push(`cv.ultima_mensagem_de = 'entrada' AND cv.status_conversa = 'aberta'`);
  if (o.aba === 'minhas') {
    params.push(o.usuarioId);
    cond.push(`cv.responsavel_id = $${params.length}`);
  }
  const termo = (o.busca ?? '').trim().toLowerCase();
  if (termo) {
    params.push(`%${termo.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    const p = `$${params.length}`;
    const digitos = termo.replace(/\D/g, '');
    let busca = `lower(coalesce(ct.nome, '')) LIKE ${p}`;
    if (digitos.length >= 3) {
      params.push(`%${digitos}%`);
      busca += ` OR ct.telefone_e164 LIKE $${params.length}`;
    }
    cond.push(`(${busca})`);
  }
  const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
  const r = await c.query(
    `${SELECT_CONVERSA} ${where} ORDER BY cv.ultima_mensagem_em DESC NULLS LAST LIMIT 200`,
    params,
  );
  const contadores = await c.query<{ nao_respondidas: number; minhas: number; todas: number }>(
    `SELECT count(*) FILTER (WHERE ultima_mensagem_de = 'entrada' AND status_conversa = 'aberta')::int AS nao_respondidas,
            count(*) FILTER (WHERE responsavel_id = $1)::int AS minhas,
            count(*)::int AS todas
       FROM conversa`,
    [o.usuarioId],
  );
  return { conversas: r.rows.map(paraResumo), contadores: contadores.rows[0]! };
}

export async function obterConversa(c: Cliente, id: string): Promise<ConversaDetalheDTO> {
  const r = await c.query(`${SELECT_CONVERSA} WHERE cv.id = $1`, [id]);
  const linha = r.rows[0];
  if (!linha) throw naoEncontrado('Conversa não encontrada.');
  const msgs = await c.query(
    `SELECT * FROM (
       SELECT m.*, u.nome AS autor_nome FROM mensagem m
         LEFT JOIN usuario u ON u.id = m.autor_id
        WHERE m.conversa_id = $1
        ORDER BY m.criado_em DESC LIMIT 500
     ) t ORDER BY criado_em ASC`,
    [id],
  );
  const contato = await c.query('SELECT * FROM contato WHERE id = $1', [linha['contato_id']]);
  const op = await c.query(
    `${SELECT_OPORTUNIDADE} WHERE o.contato_id = $1
      ORDER BY (o.status_comercial = 'em_aberto') DESC, o.criada_em DESC LIMIT 1`,
    [linha['contato_id']],
  );
  return {
    ...paraResumo(linha),
    mensagens: msgs.rows.map(paraMensagem),
    contato: paraContato(contato.rows[0]!),
    oportunidade: op.rows[0] ? paraOportunidade(op.rows[0]) : null,
  };
}

export async function atualizarConversa(
  c: Cliente,
  id: string,
  d: { responsavelId?: string | null; status?: 'aberta' | 'fechada' },
): Promise<ConversaDetalheDTO> {
  const sets: string[] = [];
  const params: unknown[] = [];
  if (d.responsavelId !== undefined) {
    params.push(d.responsavelId);
    sets.push(`responsavel_id = $${params.length}`);
  }
  if (d.status !== undefined) {
    params.push(d.status);
    sets.push(`status_conversa = $${params.length}`);
  }
  if (sets.length) {
    params.push(id);
    const r = await c.query(`UPDATE conversa SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
    if (r.rowCount === 0) throw naoEncontrado('Conversa não encontrada.');
  }
  return obterConversa(c, id);
}

/**
 * Registra uma mensagem feita pela interface.
 *
 * Nesta versão NÃO existe envio real: o registro é sempre nota interna ou
 * resposta SIMULADA. O banco reforça isso com o CHECK
 * interface_sem_envio_real — nenhum caminho consegue gravar uma mensagem da
 * interface que se passe por enviada pelo WhatsApp.
 */
export async function registrarMensagem(
  c: Cliente,
  conversaId: string,
  d: { texto: string; notaInterna: boolean },
  autorId: string,
): Promise<MensagemDTO> {
  const cv = await c.query<{ contato_id: string }>('SELECT contato_id FROM conversa WHERE id = $1 FOR UPDATE', [conversaId]);
  if (!cv.rows[0]) throw naoEncontrado('Conversa não encontrada.');

  const op = await c.query<{ id: string }>(
    `SELECT id FROM oportunidade WHERE contato_id = $1 AND status_comercial = 'em_aberto'
      ORDER BY criada_em DESC LIMIT 1`,
    [cv.rows[0].contato_id],
  );
  const r = await c.query(
    `INSERT INTO mensagem (empresa_id, conversa_id, oportunidade_id, provedor_id, direcao, tipo, texto,
                           origem, simulada, nota_interna, autor_id)
     VALUES (tenant_atual(), $1, $2, $3, 'saida', 'Conversation', $4, 'interface', $5, $6, $7)
     RETURNING *, (SELECT nome FROM usuario WHERE id = $7) AS autor_nome`,
    [conversaId, op.rows[0]?.id ?? null, `local:${randomUUID()}`, d.texto, !d.notaInterna, d.notaInterna, autorId],
  );

  // Nota interna não conta como resposta ao lead: a conversa continua
  // "aguardando resposta" (RN-INBOX-01).
  if (!d.notaInterna) {
    await c.query(
      `UPDATE conversa SET ultima_mensagem_em = now(), ultima_mensagem_de = 'saida' WHERE id = $1`,
      [conversaId],
    );
    if (op.rows[0]) {
      await c.query('UPDATE oportunidade SET ultima_interacao_em = now() WHERE id = $1', [op.rows[0].id]);
    }
  }
  return paraMensagem(r.rows[0]!);
}

export async function obterInstanciaSimulador(c: Cliente): Promise<string> {
  const r = await c.query<{ id: string }>(`SELECT id FROM instancia_whatsapp WHERE provedor = 'simulador' LIMIT 1`);
  if (r.rows[0]) return r.rows[0].id;
  const novo = await c.query<{ id: string }>(
    `INSERT INTO instancia_whatsapp (empresa_id, provedor, provedor_instancia_id, nome, estado)
     VALUES (tenant_atual(), 'simulador', 'simulador', 'Simulador (sem WhatsApp)', 'simulado')
     ON CONFLICT (empresa_id, provedor, provedor_instancia_id) DO UPDATE SET nome = EXCLUDED.nome
     RETURNING id`,
  );
  return novo.rows[0]!.id;
}

/** JID a partir do E.164 — formato documentado `5511999999999@s.whatsapp.net`. */
export const jidDeTelefone = (e164: string) => `${e164.replace(/^\+/, '')}@s.whatsapp.net`;

/** Abre (ou reabre) a conversa do contato no canal simulado. */
export async function abrirConversaDoContato(c: Cliente, contatoId: string): Promise<string> {
  const ct = await c.query<{ telefone_e164: string }>('SELECT telefone_e164 FROM contato WHERE id = $1', [contatoId]);
  if (!ct.rows[0]) throw naoEncontrado('Contato não encontrado.');

  const existente = await c.query<{ id: string }>(
    'SELECT id FROM conversa WHERE contato_id = $1 ORDER BY ultima_mensagem_em DESC NULLS LAST LIMIT 1',
    [contatoId],
  );
  let conversaId = existente.rows[0]?.id;
  if (!conversaId) {
    const instancia = await obterInstanciaSimulador(c);
    const r = await c.query<{ id: string }>(
      `INSERT INTO conversa (empresa_id, contato_id, instancia_id, provedor_chat_id)
       VALUES (tenant_atual(), $1, $2, $3)
       ON CONFLICT (empresa_id, instancia_id, provedor_chat_id) DO UPDATE SET status_conversa = 'aberta'
       RETURNING id`,
      [contatoId, instancia, jidDeTelefone(ct.rows[0].telefone_e164)],
    );
    conversaId = r.rows[0]!.id;
  }
  await c.query(
    'UPDATE oportunidade SET conversa_id = $1 WHERE contato_id = $2 AND conversa_id IS NULL',
    [conversaId, contatoId],
  );
  return conversaId;
}
