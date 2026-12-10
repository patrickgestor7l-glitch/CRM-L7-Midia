import { randomUUID } from 'node:crypto';
import type { Cliente } from '../db/conexao.ts';
import type {
  EtiquetaDTO,
  ConversaDetalheDTO, ConversaResumoDTO, EventoConversaDTO, MensagemDTO, StatusComercial, TipoMidia,
} from '../compartilhado/tipos.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import { ehProvedorReal, suportaMidia } from './provedores.ts';
import { ETIQUETAS_SQL, paraContato, paraMensagem, paraOportunidade, iso, isoObrig, SELECT_CONTATO, SELECT_OPORTUNIDADE } from './mapeadores.ts';

export type Aba = 'nao_respondidas' | 'minhas' | 'todas';

/** Última mensagem é do contato, conversa aberta e ninguém marcou como lida. */
const AGUARDANDO = (p = '') =>
  `(${p}ultima_mensagem_de = 'entrada' AND ${p}status_conversa = 'aberta' AND ${p}lida_em IS NULL)`;

const SELECT_CONVERSA = `
  SELECT cv.*, ${AGUARDANDO('cv.')} AS aguardando, ct.nome AS contato_nome, ct.telefone_e164 AS contato_telefone,
         u.nome AS responsavel_nome, i.nome AS canal_nome, i.provedor AS canal_provedor,
         (i.provedor IN ('uazapi', 'evolution_go', 'evolution_api') AND i.estado = 'ativa' AND i.status_conexao = 'conectado') AS canal_conectado,
         ult.texto AS previa, ult.simulada AS previa_simulada, ult.midia_tipo AS previa_midia,
         opa.status_comercial AS op_status,
         EXISTS (SELECT 1 FROM oportunidade og WHERE og.contato_id = cv.contato_id AND og.status_comercial = 'ganho') AS ja_cliente,
         ${ETIQUETAS_SQL('ct')} AS etiquetas
    FROM conversa cv
    JOIN contato ct ON ct.id = cv.contato_id
    JOIN instancia_whatsapp i ON i.id = cv.instancia_id
    LEFT JOIN usuario u ON u.id = cv.responsavel_id
    LEFT JOIN LATERAL (
      SELECT m.texto, m.simulada, m.midia_tipo FROM mensagem m
       WHERE m.conversa_id = cv.id AND NOT m.nota_interna
       ORDER BY m.criado_em DESC LIMIT 1
    ) ult ON true
    LEFT JOIN LATERAL (
      SELECT o.status_comercial FROM oportunidade o
       WHERE o.contato_id = cv.contato_id
       ORDER BY (o.status_comercial = 'em_aberto') DESC, o.criada_em DESC LIMIT 1
    ) opa ON true`;

const ROTULO_MIDIA: Record<TipoMidia, string> = {
  imagem: '📷 Foto', audio: '🎤 Áudio', video: '🎥 Vídeo', documento: '📄 Documento', figurinha: 'Figurinha',
};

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
    aguardandoResposta: r['aguardando'] === true,
    previa: (r['previa'] as string | null)
      ?? (r['previa_midia'] ? ROTULO_MIDIA[r['previa_midia'] as TipoMidia] ?? 'Arquivo' : null),
    previaSimulada: r['previa_simulada'] === true,
    canalNome: String(r['canal_nome']),
    canalSimulado: r['canal_provedor'] === 'simulador',
    canalConectado: r['canal_conectado'] === true,
    statusOportunidade: (r['op_status'] as StatusComercial | null) ?? null,
    jaCliente: r['ja_cliente'] === true,
    aceitaMidia: r['canal_conectado'] === true && provedorAceitaMidia(String(r['canal_provedor'])),
    etiquetas: (r['etiquetas'] as EtiquetaDTO[] | undefined) ?? [],
  };
}

function provedorAceitaMidia(p: string): boolean {
  return ehProvedorReal(p) && suportaMidia(p);
}

/** Colunas de mensagem para a tela — sem a miniatura (servida à parte). */
const COLUNAS_MENSAGEM = `m.id, m.direcao, m.texto, m.origem, m.simulada, m.nota_interna, m.status, m.criado_em,
  m.envio_estado, m.midia_tipo, m.midia_mime, m.midia_nome, m.midia_bytes, m.midia_duracao_s,
  CASE WHEN m.midia_ref IS NULL THEN NULL ELSE true END AS midia_ref,
  (m.midia_miniatura IS NOT NULL) AS tem_miniatura`;

/**
 * Linha do tempo das oportunidades do contato, para aparecer no meio da
 * conversa: criação, cada mudança de etapa, ganho, perda e reabertura. Os dados
 * vêm dos gatilhos do banco (nenhuma rota consegue mover sem deixar rastro).
 */
export async function eventosDaConversa(c: Cliente, contatoId: string): Promise<EventoConversaDTO[]> {
  const etapas = await c.query<{ id: string; anterior: string | null; nova: string; usuario: string | null; em: Date }>(
    `SELECT h.id, ea.nome AS anterior, en.nome AS nova, u.nome AS usuario, h.alterado_em AS em
       FROM oportunidade_etapa_historico h
       JOIN oportunidade o ON o.id = h.oportunidade_id
       JOIN etapa en ON en.id = h.etapa_nova_id
       LEFT JOIN etapa ea ON ea.id = h.etapa_anterior_id
       LEFT JOIN usuario u ON u.id = h.alterado_por_id
      WHERE o.contato_id = $1`,
    [contatoId],
  );
  const status = await c.query<{ id: string; novo: string; motivo: string | null; usuario: string | null; em: Date }>(
    `SELECT a.id, a.valor_novo ->> 'status_comercial' AS novo, mp.nome AS motivo, u.nome AS usuario, a.ocorrido_em AS em
       FROM log_auditoria a
       JOIN oportunidade o ON o.id = a.entidade_id
       LEFT JOIN motivo_perda mp ON mp.id::text = a.valor_novo ->> 'motivo_perda_id'
       LEFT JOIN usuario u ON u.id = a.usuario_id
      WHERE a.entidade = 'oportunidade' AND o.contato_id = $1 AND a.valor_novo ? 'status_comercial'`,
    [contatoId],
  );
  const eventos: EventoConversaDTO[] = etapas.rows.map((r) => ({
    id: r.id,
    tipo: r.anterior ? 'etapa' as const : 'criacao' as const,
    texto: r.anterior ? `Movido para ${r.nova}` : `Entrou no funil em ${r.nova}`,
    usuarioNome: r.usuario,
    ocorridoEm: isoObrig(r.em),
  }));
  for (const r of status.rows) {
    if (r.novo === 'ganho') {
      eventos.push({ id: r.id, tipo: 'ganho', texto: 'Venda ganha', usuarioNome: r.usuario, ocorridoEm: isoObrig(r.em) });
    } else if (r.novo === 'perdido') {
      eventos.push({ id: r.id, tipo: 'perdido', texto: r.motivo ? `Venda perdida · ${r.motivo}` : 'Venda perdida', usuarioNome: r.usuario, ocorridoEm: isoObrig(r.em) });
    } else if (r.novo === 'em_aberto') {
      eventos.push({ id: r.id, tipo: 'reaberta', texto: 'Oportunidade reaberta', usuarioNome: r.usuario, ocorridoEm: isoObrig(r.em) });
    }
  }
  return eventos.sort((a, b) => a.ocorridoEm.localeCompare(b.ocorridoEm));
}

export async function listarConversas(
  c: Cliente,
  o: { aba: Aba; usuarioId: string | null; busca?: string },
): Promise<{ conversas: ConversaResumoDTO[]; contadores: Record<Aba, number> }> {
  const cond: string[] = [];
  const params: unknown[] = [];
  if (o.aba === 'nao_respondidas') cond.push(AGUARDANDO('cv.'));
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
    `SELECT count(*) FILTER (WHERE ${AGUARDANDO()})::int AS nao_respondidas,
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
       SELECT ${COLUNAS_MENSAGEM}, coalesce(u.nome, 'Automação · ' || au.nome) AS autor_nome FROM mensagem m
         LEFT JOIN usuario u ON u.id = m.autor_id
         LEFT JOIN automacao au ON au.id = m.automacao_id
        WHERE m.conversa_id = $1
        ORDER BY m.criado_em DESC LIMIT 500
     ) t ORDER BY criado_em ASC`,
    [id],
  );
  const contato = await c.query(`${SELECT_CONTATO} WHERE ct.id = $1`, [linha['contato_id']]);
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
    eventos: await eventosDaConversa(c, String(linha['contato_id'])),
  };
}

export async function atualizarConversa(
  c: Cliente,
  id: string,
  d: { responsavelId?: string | null; status?: 'aberta' | 'fechada'; lida?: boolean },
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
  // "Marcar como lida": sai de "aguardando resposta" sem precisar responder.
  if (d.lida !== undefined) sets.push(d.lida ? 'lida_em = now()' : 'lida_em = NULL');
  if (sets.length) {
    params.push(id);
    const r = await c.query(`UPDATE conversa SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
    if (r.rowCount === 0) throw naoEncontrado('Conversa não encontrada.');
  }
  return obterConversa(c, id);
}

/** Arquivo anexado pelo atendente, já validado pela rota. */
export interface AnexoEnvio {
  tipo: 'imagem' | 'video' | 'audio' | 'documento';
  mime: string;
  nome: string | null;
  dados: Buffer;
  duracaoS?: number | null;
}

export interface ResultadoRegistro {
  mensagem: MensagemDTO;
  /** Verdadeiro quando entrou na outbox de envio real (o worker precisa ser cutucado). */
  enfileirada: boolean;
}

/**
 * Registra uma mensagem feita pela interface.
 *
 * Três desfechos, decididos pelo canal da conversa — nunca por um campo que o
 * cliente mande:
 *   - nota interna        → fica só no CRM (nota_interna=true, não envia nada).
 *   - canal real conectado→ ENVIO REAL: grava na outbox (envio_estado='pendente',
 *                            simulada=false) e o worker despacha pela Uazapi.
 *   - caso contrário       → resposta SIMULADA (simulada=true), como antes.
 *
 * A honestidade é garantida no banco (CHECKs da migração 0003): uma saída não
 * simulada da interface só existe se de fato entrou no pipeline de envio real.
 */
export async function registrarMensagem(
  c: Cliente,
  conversaId: string,
  d: { texto: string | null; notaInterna: boolean; midia?: AnexoEnvio },
  /** null = mensagem do sistema (automação). */
  autorId: string | null,
  opcoes: { envioRealHabilitado: boolean } = { envioRealHabilitado: false },
): Promise<ResultadoRegistro> {
  const cv = await c.query<{
    contato_id: string; provedor: string; estado: string; status_conexao: string | null;
  }>(
    `SELECT cv.contato_id, i.provedor, i.estado, i.status_conexao
       FROM conversa cv
       JOIN instancia_whatsapp i ON i.id = cv.instancia_id
      WHERE cv.id = $1 FOR UPDATE OF cv`,
    [conversaId],
  );
  if (!cv.rows[0]) throw naoEncontrado('Conversa não encontrada.');
  const info = cv.rows[0];

  const canalConectado =
    ehProvedorReal(info.provedor) && info.estado === 'ativa' && info.status_conexao === 'conectado';
  const envioReal = !d.notaInterna && opcoes.envioRealHabilitado && canalConectado;
  const simulada = !d.notaInterna && !envioReal;
  // Arquivo só existe como envio REAL: não há "foto simulada" nem nota com anexo.
  if (d.midia && (d.notaInterna || !envioReal || !provedorAceitaMidia(info.provedor))) {
    throw new ErroHttp(409, 'midia_indisponivel', 'Para enviar arquivos e áudios, o WhatsApp precisa estar conectado pela Evolution API.');
  }

  const op = await c.query<{ id: string }>(
    `SELECT id FROM oportunidade WHERE contato_id = $1 AND status_comercial = 'em_aberto'
      ORDER BY criada_em DESC LIMIT 1`,
    [info.contato_id],
  );

  // envio_estado/status/proxima só vão para o INSERT quando é envio real.
  const envioEstado = envioReal ? 'pendente' : null;
  const status = envioReal ? 'Queued' : null;
  const envioProxima = envioReal ? new Date() : null;

  const md = d.midia;
  const r = await c.query(
    `INSERT INTO mensagem (empresa_id, conversa_id, oportunidade_id, provedor_id, direcao, tipo, texto,
                           origem, simulada, nota_interna, autor_id, status, envio_estado, envio_proxima_em,
                           midia_tipo, midia_mime, midia_nome, midia_bytes, midia_duracao_s)
     VALUES (tenant_atual(), $1, $2, $3, 'saida', $11, $4, 'interface', $5, $6, $7, $8, $9, $10, $12, $13, $14, $15, $16)
     RETURNING *, (SELECT nome FROM usuario WHERE id = $7) AS autor_nome`,
    [conversaId, op.rows[0]?.id ?? null, `local:${randomUUID()}`, d.texto,
     simulada, d.notaInterna, autorId, status, envioEstado, envioProxima,
     md ? md.tipo : 'Conversation', md?.tipo ?? null, md?.mime ?? null, md?.nome ?? null, md ? md.dados.length : null,
     md?.duracaoS ?? null],
  );
  if (md) {
    // O arquivo fica guardado SÓ até sair: o worker apaga a linha após o envio.
    await c.query(
      'INSERT INTO mensagem_anexo_envio (empresa_id, mensagem_id, conteudo) VALUES (tenant_atual(), $1, $2)',
      [r.rows[0]!['id'], md.dados],
    );
  }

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
  return { mensagem: paraMensagem(r.rows[0]!), enfileirada: envioReal };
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

/**
 * Abre (ou reabre) a conversa do contato — inclusive com quem nunca mandou
 * mensagem. Com um número de WhatsApp conectado, a conversa nasce nele e o
 * envio é real; sem número conectado, fica no canal simulado, como antes.
 * Quem inicia a conversa vira o responsável, se ela ainda não tiver um.
 */
export async function abrirConversaDoContato(c: Cliente, contatoId: string, usuarioId: string | null = null): Promise<string> {
  const ct = await c.query<{ telefone_e164: string }>('SELECT telefone_e164 FROM contato WHERE id = $1', [contatoId]);
  if (!ct.rows[0]) throw naoEncontrado('Contato não encontrado.');
  const jid = jidDeTelefone(ct.rows[0].telefone_e164);

  const real = (await c.query<{ id: string }>(
    `SELECT id FROM instancia_whatsapp
      WHERE provedor <> 'simulador' AND estado = 'ativa' AND status_conexao = 'conectado'
      ORDER BY atualizado_em DESC LIMIT 1`)).rows[0]?.id ?? null;
  const existentes = (await c.query<{ id: string; instancia_id: string; provedor: string }>(
    `SELECT cv.id, cv.instancia_id, i.provedor FROM conversa cv JOIN instancia_whatsapp i ON i.id = cv.instancia_id
      WHERE cv.contato_id = $1 ORDER BY cv.ultima_mensagem_em DESC NULLS LAST`,
    [contatoId])).rows;

  let conversaId: string | undefined;
  if (real) {
    conversaId = existentes.find((e) => e.instancia_id === real)?.id;
    const simulada = existentes.find((e) => e.provedor === 'simulador');
    if (!conversaId && simulada) {
      // A conversa de teste passa para o número real. As mensagens antigas
      // continuam marcadas como simuladas (trava de honestidade intacta).
      await c.query('UPDATE conversa SET instancia_id = $1, provedor_chat_id = $2 WHERE id = $3', [real, jid, simulada.id]);
      conversaId = simulada.id;
    }
  } else {
    conversaId = existentes[0]?.id;
  }
  if (!conversaId) {
    const instancia = real ?? await obterInstanciaSimulador(c);
    const r = await c.query<{ id: string }>(
      `INSERT INTO conversa (empresa_id, contato_id, instancia_id, provedor_chat_id)
       VALUES (tenant_atual(), $1, $2, $3)
       ON CONFLICT (empresa_id, instancia_id, provedor_chat_id) DO UPDATE SET status_conversa = 'aberta'
       RETURNING id`,
      [contatoId, instancia, jid],
    );
    conversaId = r.rows[0]!.id;
  }
  if (usuarioId) {
    await c.query('UPDATE conversa SET responsavel_id = $1 WHERE id = $2 AND responsavel_id IS NULL', [usuarioId, conversaId]);
  }
  await c.query(
    'UPDATE oportunidade SET conversa_id = $1 WHERE contato_id = $2 AND conversa_id IS NULL',
    [conversaId, contatoId],
  );
  return conversaId;
}
