/**
 * Envio real de mensagens — worker da outbox.
 *
 * A mensagem já está persistida (envio_estado='pendente') quando chega aqui: o
 * worker só a despacha. Isso torna o envio durável — se o processo cair, a fila
 * sobrevive no Postgres e é retomada no próximo ciclo.
 *
 * Fluxo de um ciclo:
 *   1. envio_recuperar_travados: solta despachos presos em 'enviando'.
 *   2. envio_reivindicar: marca um lote como 'enviando' (cross-tenant, SKIP LOCKED).
 *   3. para cada mensagem, dentro do tenant dono: lê token, cifrado→claro, envia.
 *      - sucesso → 'enviado', grava provedor_message_id p/ correlacionar recibos.
 *      - falha   → nova tentativa com backoff, ou 'falha' após o limite.
 *
 * Nada de segredos em log/erro: o token nunca sai do backend e o erro gravado
 * é só o código HTTP e o endpoint.
 */
import { semTenant, comTenant, type Cliente } from '../db/conexao.ts';
import { decifrarCredencial } from '../lib/crypto.ts';
import { log } from '../lib/logger.ts';
import { ehEstadoConhecido } from '../integracao/uazapi/status.ts';
import { ErroUazapi } from './uazapi-client.ts';
import { ErroEvolutionGo } from '../integracao/evolution-go/cliente.ts';
import { ErroEvolutionApi } from '../integracao/evolution-api/cliente.ts';
import {
  enviarMidiaProvedor, enviarTextoProvedor, ehProvedorReal, provedorConfigurado, RecursoNaoSuportado,
  type ConfigProvedores,
} from './provedores.ts';

const MAX_TENTATIVAS = 5;
const LOTE_PADRAO = 5;
/** ~8 msg/s: abaixo do teto de 10 req/s por instância da Uazapi (a Evolution Go não tem teto documentado; mantemos o mesmo ritmo). */
const PAUSA_ENTRE_ENVIOS_MS = 120;
const TRAVADO_APOS_MIN = 2;

const pausa = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Backoff exponencial em segundos: 2, 4, 8, 16… limitado a 5 min. */
function proximaTentativaEm(tentativas: number): Date {
  const segundos = Math.min(2 ** tentativas, 300);
  return new Date(Date.now() + segundos * 1000);
}

/** Erro curto e sem segredos para gravar em envio_erro. */
function descreverErro(e: unknown): string {
  if (e instanceof ErroUazapi) return `Uazapi ${e.endpoint}: HTTP ${e.statusCode}`;
  if (e instanceof ErroEvolutionGo) return `Evolution Go ${e.endpoint}: HTTP ${e.statusCode}`;
  if (e instanceof ErroEvolutionApi) return `Evolution API ${e.endpoint}: HTTP ${e.statusCode}`;
  if (e instanceof RecursoNaoSuportado) return e.message;
  return `erro inesperado: ${(e as Error).message?.slice(0, 120) ?? 'desconhecido'}`;
}

export interface ResultadoDespacho {
  enviados: number;
  falhas: number;
  reagendados: number;
}

/** Despacha um lote de pendentes. Exportado para os testes chamarem direto. */
export async function despacharPendentes(
  cfgs: ConfigProvedores,
  chaveMestra: Buffer,
  lote = LOTE_PADRAO,
): Promise<ResultadoDespacho> {
  await semTenant((c) => c.query('SELECT envio_recuperar_travados($1)', [TRAVADO_APOS_MIN]));

  const reivindicadas = await semTenant((c) =>
    c.query<{ id: string; empresa_id: string }>('SELECT id, empresa_id FROM envio_reivindicar($1)', [lote]),
  );

  const r: ResultadoDespacho = { enviados: 0, falhas: 0, reagendados: 0 };
  for (const linha of reivindicadas.rows) {
    const desfecho = await comTenant(
      { empresaId: linha.empresa_id, usuarioId: null },
      (db) => processarMensagem(db, linha.id, cfgs, chaveMestra),
    ).catch((e) => {
      log.error('envio: falha inesperada ao processar', { erro: (e as Error).message });
      return 'erro' as const;
    });
    if (desfecho === 'enviado') r.enviados++;
    else if (desfecho === 'falha') r.falhas++;
    else r.reagendados++;
    if (PAUSA_ENTRE_ENVIOS_MS > 0) await pausa(PAUSA_ENTRE_ENVIOS_MS);
  }
  return r;
}

async function processarMensagem(
  db: Cliente,
  mensagemId: string,
  cfgs: ConfigProvedores,
  chaveMestra: Buffer,
): Promise<'enviado' | 'falha' | 'reagendado'> {
  const q = await db.query<{
    texto: string | null;
    midia_tipo: 'imagem' | 'video' | 'audio' | 'documento' | null;
    midia_mime: string | null;
    midia_nome: string | null;
    envio_tentativas: number;
    telefone_e164: string;
    token_cifrado: string | null;
    provedor_instancia_id: string;
    status_conexao: string | null;
    estado: string;
    provedor: string;
  }>(
    `SELECT m.texto, m.midia_tipo, m.midia_mime, m.midia_nome, m.envio_tentativas, ct.telefone_e164,
            i.token_cifrado, i.provedor_instancia_id, i.status_conexao, i.estado, i.provedor
       FROM mensagem m
       JOIN conversa cv ON cv.id = m.conversa_id
       JOIN contato ct ON ct.id = cv.contato_id
       JOIN instancia_whatsapp i ON i.id = cv.instancia_id
      WHERE m.id = $1`,
    [mensagemId],
  );
  const linha = q.rows[0];
  if (!linha) return 'falha'; // sumiu (empresa isolada / apagada)

  const conectada =
    ehProvedorReal(linha.provedor) && linha.estado === 'ativa' && linha.status_conexao === 'conectado';
  if (!conectada || !linha.token_cifrado) {
    await marcarFalha(db, mensagemId, 'instância não está conectada');
    return 'falha';
  }
  if (!ehProvedorReal(linha.provedor) || !provedorConfigurado(cfgs, linha.provedor)) {
    await marcarFalha(db, mensagemId, `provedor ${linha.provedor} não configurado no servidor`);
    return 'falha';
  }

  const numero = linha.telefone_e164.replace(/^\+/, '');
  try {
    const token = decifrarCredencial(linha.token_cifrado, chaveMestra);
    const inst = { token, provedorInstanciaId: linha.provedor_instancia_id };
    if (linha.midia_tipo) {
      const anexo = await db.query<{ conteudo: Buffer }>('SELECT conteudo FROM mensagem_anexo_envio WHERE mensagem_id = $1', [mensagemId]);
      if (!anexo.rows[0]) {
        await marcarFalha(db, mensagemId, 'arquivo do envio não encontrado');
        return 'falha';
      }
      const resp = await enviarMidiaProvedor(linha.provedor, cfgs, inst, {
        numero, tipo: linha.midia_tipo, dados: anexo.rows[0].conteudo,
        mime: linha.midia_mime ?? 'application/octet-stream', nome: linha.midia_nome, legenda: linha.texto,
      });
      await db.query(
        `UPDATE mensagem
            SET envio_estado = 'enviado', provedor_message_id = $2, status = 'Sent', midia_ref = $3,
                envio_erro = NULL, atualizado_em = now()
          WHERE id = $1`,
        [mensagemId, resp.messageid ?? null, resp.ref ? JSON.stringify(resp.ref) : null],
      );
      // Enviado: o arquivo sai do servidor (rever = buscar no provedor, como os recebidos).
      await db.query('DELETE FROM mensagem_anexo_envio WHERE mensagem_id = $1', [mensagemId]);
      return 'enviado';
    }
    const resp = await enviarTextoProvedor(linha.provedor, cfgs, inst, { numero, texto: linha.texto ?? '' });
    const estado = resp.status && ehEstadoConhecido(resp.status) ? resp.status : 'Sent';
    await db.query(
      `UPDATE mensagem
          SET envio_estado = 'enviado', provedor_message_id = $2, status = $3,
              envio_erro = NULL, atualizado_em = now()
        WHERE id = $1`,
      [mensagemId, resp.messageid ?? null, estado],
    );
    return 'enviado';
  } catch (e) {
    if (e instanceof RecursoNaoSuportado) {
      await marcarFalha(db, mensagemId, descreverErro(e));
      return 'falha';
    }
    const tentativas = linha.envio_tentativas + 1;
    const descricao = descreverErro(e);
    if (tentativas >= MAX_TENTATIVAS) {
      await marcarFalha(db, mensagemId, descricao, tentativas);
      log.warn('envio: falha definitiva', { mensagemId, tentativas });
      return 'falha';
    }
    await db.query(
      `UPDATE mensagem
          SET envio_estado = 'pendente', envio_tentativas = $2, envio_proxima_em = $3,
              envio_erro = $4, atualizado_em = now()
        WHERE id = $1`,
      [mensagemId, tentativas, proximaTentativaEm(tentativas), descricao],
    );
    return 'reagendado';
  }
}

async function marcarFalha(db: Cliente, mensagemId: string, erro: string, tentativas?: number): Promise<void> {
  const sets = ["envio_estado = 'falha'", "status = 'Failed'", 'envio_erro = $2', 'atualizado_em = now()'];
  const params: unknown[] = [mensagemId, erro];
  if (tentativas !== undefined) {
    params.push(tentativas);
    sets.push(`envio_tentativas = $${params.length}`);
  }
  await db.query(`UPDATE mensagem SET ${sets.join(', ')} WHERE id = $1`, params);
  // Falha definitiva: o arquivo anexado (se houver) também sai do servidor.
  await db.query('DELETE FROM mensagem_anexo_envio WHERE mensagem_id = $1', [mensagemId]);
}

// ───────────────────────── Worker periódico ─────────────────────────

let timer: ReturnType<typeof setTimeout> | null = null;
let rodando = false;
let configAtual: { cfgs: ConfigProvedores; chaveMestra: Buffer; intervaloMs: number } | null = null;

async function ciclo(): Promise<void> {
  if (!configAtual || rodando) return;
  rodando = true;
  try {
    await despacharPendentes(configAtual.cfgs, configAtual.chaveMestra);
  } catch (e) {
    log.error('envio: ciclo falhou', { erro: (e as Error).message });
  } finally {
    rodando = false;
  }
}

function agendar(atrasoMs: number): void {
  if (!configAtual) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    void ciclo().finally(() => agendar(configAtual?.intervaloMs ?? 2000));
  }, atrasoMs);
}

/** Inicia o worker. Idempotente: uma segunda chamada reconfigura. */
export function iniciarWorkerEnvio(cfgs: ConfigProvedores, chaveMestra: Buffer, intervaloMs = 2000): void {
  configAtual = { cfgs, chaveMestra, intervaloMs };
  agendar(intervaloMs);
  log.info('worker de envio iniciado', { intervaloMs });
}

export function pararWorkerEnvio(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  configAtual = null;
}

/** Acorda o worker para despachar logo (ex.: logo após enfileirar). No-op se desligado. */
export function cutucarEnvio(): void {
  if (configAtual && !rodando) agendar(0);
}
