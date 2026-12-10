/**
 * Ingestão de mensagens recebidas — o caminho único para webhook real e para
 * o simulador. A única diferença entre os dois é o campo `origem` (e, por
 * consequência, `simulada`): a regra de negócio é a mesma, e é isso que torna
 * o simulador um teste honesto do fluxo.
 *
 * Portado da prova técnica (poc-uazapi/src/ingest.ts), trocando o store em
 * memória pelo Postgres. A idempotência que lá era uma busca no Map aqui é a
 * constraint UNIQUE (empresa_id, provedor_id) do banco.
 */
import { aoReceberMensagem } from './automacoes.ts';
import type { Cliente } from '../db/conexao.ts';
import { extrairAtribuicao } from '../integracao/uazapi/attribution.ts';
import { normalizarAtualizacaoStatus, normalizarMensagem, sanitizarPayload } from '../integracao/uazapi/normalize.ts';
import { transicionar } from '../integracao/uazapi/status.ts';
import type { EstadoMensagem, UazapiMessage } from '../integracao/uazapi/tipos.ts';
import { log, mascararTelefone } from '../lib/logger.ts';
import { normalizarE164 } from '../lib/phone.ts';
import { pipelinePadrao } from './funil.ts';
import { distribuirLead } from './distribuicao.ts';

export type ResultadoIngestao =
  | {
      tipo: 'processado';
      mensagemId: string;
      nova: boolean;
      contatoId: string;
      conversaId: string;
      oportunidadeId: string | null;
      oportunidadeCriada: boolean;
    }
  | { tipo: 'status_atualizado'; afetadas: number; ignoradas: number }
  | { tipo: 'ignorado'; motivo: string };

export async function ingerirEvento(
  c: Cliente,
  payload: Record<string, unknown>,
  o: { instanciaId: string; origem: 'webhook' | 'simulador'; correlationId: string },
): Promise<ResultadoIngestao> {
  const eventType = typeof payload['EventType'] === 'string' ? payload['EventType'] : null;
  const simulado = o.origem === 'simulador';

  const gravarPayload = (tipo: string, msgId: string | null) =>
    c.query(
      `INSERT INTO webhook_payload (empresa_id, instancia_id, evento_tipo, provedor_message_id, payload_sanitizado, simulado)
       VALUES (tenant_atual(), $1, $2, $3, $4, $5)`,
      [o.instanciaId, tipo, msgId, JSON.stringify(sanitizarPayload(payload)), simulado],
    );

  if (!eventType) return { tipo: 'ignorado', motivo: 'sem_event_type' };

  if (eventType === 'messages_update') {
    await gravarPayload(eventType, null);
    return atualizarStatus(c, payload);
  }
  if (eventType !== 'messages') {
    await gravarPayload(eventType, null);
    return { tipo: 'ignorado', motivo: `evento_nao_tratado:${eventType}` };
  }

  const norm = normalizarMensagem(payload['message'] as UazapiMessage | undefined);
  if (!norm.ok) {
    await gravarPayload(eventType, null);
    return { tipo: 'ignorado', motivo: norm.motivo };
  }
  const m = norm.mensagem;
  await gravarPayload(eventType, m.provedorMessageId);

  if (m.isGroup) return { tipo: 'ignorado', motivo: 'mensagem_de_grupo' };

  // Idempotência — primeira checagem barata; a garantia final é a UNIQUE.
  const ja = await c.query<{ id: string; conversa_id: string }>(
    // Também casa por provedor_message_id: o provedor ecoa em webhook a mensagem que
    // NÓS enviamos (já gravada pelo envio), e isso não pode virar uma segunda mensagem.
    'SELECT id, conversa_id FROM mensagem WHERE provedor_id = $1 OR provedor_message_id = $2 LIMIT 1',
    [m.provedorId, m.provedorMessageId],
  );
  if (ja.rows[0]) {
    log.info('mensagem duplicada descartada', { correlationId: o.correlationId });
    const cv = await c.query<{ contato_id: string }>('SELECT contato_id FROM conversa WHERE id = $1', [ja.rows[0].conversa_id]);
    return {
      tipo: 'processado',
      mensagemId: ja.rows[0].id,
      nova: false,
      contatoId: cv.rows[0]!.contato_id,
      conversaId: ja.rows[0].conversa_id,
      oportunidadeId: null,
      oportunidadeCriada: false,
    };
  }

  const jidContato = m.fromMe ? m.chatId : (m.senderJid ?? m.chatId);
  const tel = normalizarE164(jidContato);
  if (!tel.e164) return { tipo: 'ignorado', motivo: `sem_telefone:${tel.motivo ?? 'desconhecido'}` };

  const contato = await c.query<{ id: string }>(
    `INSERT INTO contato (empresa_id, nome, telefone_e164, origem)
     VALUES (tenant_atual(), $1, $2, $3)
     ON CONFLICT (empresa_id, telefone_e164) DO UPDATE SET nome = coalesce(contato.nome, EXCLUDED.nome)
     RETURNING id`,
    [m.fromMe ? null : m.senderName, tel.e164, simulado ? 'simulador' : 'whatsapp'],
  );
  const contatoId = contato.rows[0]!.id;

  // Conversa iniciada pelo CRM guarda o JID montado a partir do telefone; o
  // WhatsApp pode responder com outro (celular antigo sem o nono dígito). O
  // contato já converge pelo telefone normalizado — a conversa também precisa:
  // a do mesmo contato neste número passa a usar o JID real.
  const mesmoContato = await c.query<{ id: string }>(
    `SELECT id FROM conversa cv
      WHERE cv.contato_id = $1 AND cv.instancia_id = $2 AND cv.provedor_chat_id <> $3
        AND NOT EXISTS (SELECT 1 FROM conversa o WHERE o.instancia_id = $2 AND o.provedor_chat_id = $3)
      ORDER BY cv.ultima_mensagem_em DESC NULLS LAST LIMIT 1`,
    [contatoId, o.instanciaId, m.chatId],
  );
  if (mesmoContato.rows[0]) {
    await c.query('UPDATE conversa SET provedor_chat_id = $1 WHERE id = $2', [m.chatId, mesmoContato.rows[0].id]);
  }
  const conversa = await c.query<{ id: string; nova: boolean }>(
    `INSERT INTO conversa (empresa_id, contato_id, instancia_id, provedor_chat_id)
     VALUES (tenant_atual(), $1, $2, $3)
     ON CONFLICT (empresa_id, instancia_id, provedor_chat_id) DO UPDATE SET provedor_chat_id = EXCLUDED.provedor_chat_id
     RETURNING id, (xmax = 0) AS nova`,
    [contatoId, o.instanciaId, m.chatId],
  );
  const conversaId = conversa.rows[0]!.id;
  const conversaNova = conversa.rows[0]!.nova;

  // Serializa por contato: duas mensagens simultâneas do mesmo lead não podem
  // criar duas oportunidades (C-04).
  await c.query('SELECT 1 FROM contato WHERE id = $1 FOR UPDATE', [contatoId]);

  let oportunidadeId: string | null = null;
  let oportunidadeCriada = false;
  const aberta = await c.query<{ id: string }>(
    `SELECT id FROM oportunidade WHERE contato_id = $1 AND status_comercial = 'em_aberto'
      ORDER BY criada_em DESC LIMIT 1`,
    [contatoId],
  );
  if (aberta.rows[0]) {
    oportunidadeId = aberta.rows[0].id;
  } else if (!m.fromMe) {
    // RN-FLUXO-01: só cria se não houver oportunidade em aberto. Recompra
    // (DEC-03) gera nova oportunidade apontando para a anterior.
    const pipeline = await pipelinePadrao(c);
    const anterior = await c.query<{ id: string }>(
      `SELECT id FROM oportunidade WHERE contato_id = $1 ORDER BY criada_em DESC LIMIT 1`,
      [contatoId],
    );
    const nomeContato = await c.query<{ nome: string | null; telefone_e164: string }>(
      'SELECT nome, telefone_e164 FROM contato WHERE id = $1',
      [contatoId],
    );
    const nc = nomeContato.rows[0]!;
    const nova = await c.query<{ id: string }>(
      `INSERT INTO oportunidade (empresa_id, contato_id, conversa_id, anterior_id, pipeline_id, etapa_id, titulo, ultima_interacao_em)
       VALUES (tenant_atual(), $1, $2, $3, $4, $5, $6, now()) RETURNING id`,
      [contatoId, conversaId, anterior.rows[0]?.id ?? null, pipeline.id, pipeline.etapas[0]!.id,
       `${anterior.rows[0] ? 'Nova compra' : 'Lead'} — ${nc.nome ?? nc.telefone_e164}`],
    );
    oportunidadeId = nova.rows[0]!.id;
    oportunidadeCriada = true;
    await distribuirLead(c, conversaId, oportunidadeId);
    // RN-MODEL-01: mensagens ainda sem oportunidade passam a pertencer a esta.
    await c.query(
      'UPDATE mensagem SET oportunidade_id = $1 WHERE conversa_id = $2 AND oportunidade_id IS NULL',
      [oportunidadeId, conversaId],
    );
  }

  // Eco da NOSSA mensagem que chegou antes de o envio gravar o id do provedor:
  // em vez de criar uma segunda, liga o id à mensagem que está saindo.
  if (m.fromMe && m.provedorMessageId) {
    const saindo = await c.query<{ id: string }>(
      `UPDATE mensagem SET provedor_message_id = $1
        WHERE id = (
          SELECT id FROM mensagem
           WHERE conversa_id = $2 AND origem = 'interface' AND direcao = 'saida'
             AND envio_estado IN ('pendente', 'enviando') AND provedor_message_id IS NULL
             AND coalesce(texto, '') = coalesce($3, '') AND coalesce(midia_tipo, '') = coalesce($4, '')
             AND criado_em > now() - interval '10 minutes'
           ORDER BY criado_em LIMIT 1)
       RETURNING id`,
      [m.provedorMessageId, conversaId, m.texto, m.midia?.tipo ?? null],
    );
    if (saindo.rows[0]) {
      return {
        tipo: 'processado', mensagemId: saindo.rows[0].id, nova: false,
        contatoId, conversaId, oportunidadeId, oportunidadeCriada: false,
      };
    }
  }

  const md = m.midia;
  const ins = await c.query<{ id: string }>(
    `INSERT INTO mensagem (empresa_id, conversa_id, oportunidade_id, provedor_id, provedor_message_id,
                           direcao, tipo, texto, status, origem, simulada, timestamp_provedor,
                           midia_tipo, midia_mime, midia_nome, midia_bytes, midia_duracao_s, midia_miniatura, midia_ref)
     VALUES (tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
     ON CONFLICT (empresa_id, provedor_id) DO NOTHING
     RETURNING id`,
    [conversaId, oportunidadeId, m.provedorId, m.provedorMessageId, m.fromMe ? 'saida' : 'entrada',
     m.tipo, m.texto, m.status, o.origem, simulado, m.timestampProvedor,
     md?.tipo ?? null, md?.mime ?? null, md?.nome ?? null, md?.bytes ?? null, md?.duracaoS ?? null,
     md?.miniatura ?? null, md?.ref ? JSON.stringify(md.ref) : null],
  );
  if (!ins.rows[0]) {
    // Corrida perdida para uma entrega concorrente idêntica: a outra venceu.
    const vencedora = await c.query<{ id: string }>('SELECT id FROM mensagem WHERE provedor_id = $1', [m.provedorId]);
    return {
      tipo: 'processado', mensagemId: vencedora.rows[0]!.id, nova: false,
      contatoId, conversaId, oportunidadeId, oportunidadeCriada: false,
    };
  }

  // Mensagem recebida reabre a conversa (RN-EST-03) mas nunca reabre uma
  // oportunidade ganha ou perdida.
  await c.query(
    `UPDATE conversa SET ultima_mensagem_em = coalesce($2, now()), ultima_mensagem_de = $3, status_conversa = 'aberta',
            lida_em = CASE WHEN $3 = 'entrada' THEN NULL ELSE lida_em END
      WHERE id = $1`,
    [conversaId, m.timestampProvedor, m.fromMe ? 'saida' : 'entrada'],
  );
  if (oportunidadeId) {
    await c.query('UPDATE oportunidade SET ultima_interacao_em = now() WHERE id = $1', [oportunidadeId]);
  }

  if (!m.fromMe) {
    await aoReceberMensagem(c, {
      mensagemId: ins.rows[0].id, contatoId, conversaId, texto: m.texto, recebidaEm: m.timestampProvedor ? new Date(m.timestampProvedor) : new Date(),
    });
  }

  if (conversaNova && !m.fromMe) {
    const a = extrairAtribuicao(payload);
    await c.query(
      `INSERT INTO atribuicao (empresa_id, contato_id, conversa_id, oportunidade_id, ctwa_clid, source_id,
                               source_type, source_url, headline, identificadores_ausentes, origem_captura)
       VALUES (tenant_atual(), $1, $2, $3, $4, $5, $6, $7, $8, $9, 'webhook_payload')`,
      [contatoId, conversaId, oportunidadeId, a.ctwaClid, a.sourceId, a.sourceType, a.sourceUrl, a.headline,
       JSON.stringify(a.identificadoresAusentes)],
    );
  }

  log.info('mensagem ingerida', {
    correlationId: o.correlationId,
    origem: o.origem,
    telefone: mascararTelefone(tel.e164),
    conversaNova,
    oportunidadeCriada,
  });

  return {
    tipo: 'processado', mensagemId: ins.rows[0].id, nova: true,
    contatoId, conversaId, oportunidadeId, oportunidadeCriada,
  };
}

/** messages_update: correlação por `messageid` (event.MessageIDs), máquina monotônica. */
async function atualizarStatus(c: Cliente, payload: Record<string, unknown>): Promise<ResultadoIngestao> {
  const upd = normalizarAtualizacaoStatus(payload);
  if (!upd) return { tipo: 'ignorado', motivo: 'update_sem_message_ids' };
  if (upd.estadoBruto === 'GroupReceipts') {
    return { tipo: 'status_atualizado', afetadas: 0, ignoradas: upd.messageIds.length };
  }
  if (!upd.estado) return { tipo: 'ignorado', motivo: `estado_desconhecido:${upd.estadoBruto ?? 'nulo'}` };

  let afetadas = 0;
  let ignoradas = 0;
  for (const mid of upd.messageIds) {
    const r = await c.query<{ id: string; status: EstadoMensagem | null }>(
      'SELECT id, status FROM mensagem WHERE provedor_message_id = $1 FOR UPDATE',
      [mid],
    );
    const msg = r.rows[0];
    if (!msg) { ignoradas++; continue; }
    const t = transicionar(msg.status, upd.estado);
    if (t.mudou) {
      await c.query('UPDATE mensagem SET status = $1 WHERE id = $2', [t.estado, msg.id]);
      afetadas++;
    } else {
      ignoradas++;
    }
  }
  return { tipo: 'status_atualizado', afetadas, ignoradas };
}
