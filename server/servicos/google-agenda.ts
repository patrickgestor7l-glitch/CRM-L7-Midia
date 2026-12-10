/**
 * Google Agenda (migração 0020): cada pessoa conecta a própria conta e as
 * atividades em que é responsável aparecem na agenda dela. Uma via só
 * (CRM → Google): o CRM continua sendo o lugar onde a atividade é editada.
 *
 * O refresh token fica cifrado no banco; o token de acesso (1 h) só em memória.
 * Nada de token vai para a tela, para log ou para mensagem de erro.
 */
import { randomBytes } from 'node:crypto';
import { comTenant, semTenant, type Cliente } from '../db/conexao.ts';
import { cifrarCredencial, decifrarCredencial } from '../lib/crypto.ts';
import { ErroHttp } from '../http/roteador.ts';
import { log } from '../lib/logger.ts';

export interface ConfigGoogle {
  clientId: string;
  clientSecret: string;
  /** Endereço do CRM + /api/google-agenda/retorno (cadastrado no Google Cloud). */
  redirectUri: string;
  authUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  apiUrl: string;
}

export const GOOGLE_ENDERECOS = {
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  revokeUrl: 'https://oauth2.googleapis.com/revoke',
  apiUrl: 'https://www.googleapis.com',
};

const ESCOPOS = 'openid email https://www.googleapis.com/auth/calendar.events';

export interface GoogleAgendaDTO {
  /** O servidor tem as chaves do Google configuradas? Sem isso, o botão não aparece. */
  disponivel: boolean;
  conectado: boolean;
  email: string | null;
  conectadoEm: string | null;
  ultimaSyncEm: string | null;
  ultimoErro: string | null;
  eventos: number;
}

export async function statusGoogleAgenda(c: Cliente, usuarioId: string, cfg: ConfigGoogle | null): Promise<GoogleAgendaDTO> {
  const r = await c.query<{ email: string | null; conectado_em: Date; ultima_sync_em: Date | null; ultimo_erro: string | null; eventos: number }>(
    `SELECT g.email, g.conectado_em, g.ultima_sync_em, g.ultimo_erro,
            (SELECT count(*)::int FROM atividade_google a WHERE a.usuario_id = g.usuario_id) AS eventos
       FROM google_agenda_conexao g WHERE g.usuario_id = $1`, [usuarioId]);
  const g = r.rows[0];
  return {
    disponivel: Boolean(cfg), conectado: Boolean(g), email: g?.email ?? null,
    conectadoEm: g ? g.conectado_em.toISOString() : null, ultimaSyncEm: g?.ultima_sync_em?.toISOString() ?? null,
    ultimoErro: g?.ultimo_erro ?? null, eventos: g?.eventos ?? 0,
  };
}

/** Gera o endereço do Google para a pessoa autorizar. */
export async function iniciarConexao(c: Cliente, usuarioId: string, cfg: ConfigGoogle): Promise<string> {
  const estado = randomBytes(32).toString('base64url');
  await c.query(`DELETE FROM google_oauth_estado WHERE usuario_id = $1 OR criado_em < now() - interval '1 hour'`, [usuarioId]);
  await c.query('INSERT INTO google_oauth_estado (estado, empresa_id, usuario_id) VALUES ($1, tenant_atual(), $2)', [estado, usuarioId]);
  const q = new URLSearchParams({
    client_id: cfg.clientId, redirect_uri: cfg.redirectUri, response_type: 'code', scope: ESCOPOS,
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state: estado,
  });
  return `${cfg.authUrl}?${q}`;
}

async function postarForm(url: string, corpo: Record<string, string>): Promise<{ status: number; json: Record<string, unknown> }> {
  const r = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(corpo), signal: AbortSignal.timeout(15_000),
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, unknown> };
}

/** E-mail da conta, lido do id_token que veio direto do Google (HTTPS) na troca do código. */
function emailDoIdToken(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null;
  try {
    const p = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as { email?: unknown };
    return typeof p.email === 'string' ? p.email.slice(0, 320) : null;
  } catch { return null; }
}

/**
 * Retorno do Google. Chega sem sessão (cookie SameSite=Strict): quem conectou
 * é dito pelo código de uso único. Devolve 'ok' ou o motivo da falha (texto
 * para a tela, sem detalhe técnico).
 */
export async function concluirConexao(
  q: { code: string | null; state: string | null; error: string | null }, cfg: ConfigGoogle, chaveMestra: Buffer,
): Promise<'ok' | 'negado' | 'expirado' | 'falhou'> {
  if (!q.state) return 'expirado';
  const dono = (await semTenant((c) => c.query<{ empresa_id: string; usuario_id: string }>(
    'SELECT empresa_id, usuario_id FROM google_oauth_consumir_estado($1)', [q.state]))).rows[0];
  if (!dono) return 'expirado';
  if (q.error || !q.code) return 'negado';
  let resp: { status: number; json: Record<string, unknown> };
  try {
    resp = await postarForm(cfg.tokenUrl, {
      code: q.code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri, grant_type: 'authorization_code',
    });
  } catch (e) {
    log.warn('google agenda: falha de rede na troca do código', { erro: (e as Error).name });
    return 'falhou';
  }
  const refresh = resp.json['refresh_token'];
  if (resp.status !== 200 || typeof refresh !== 'string') {
    log.warn('google agenda: troca do código recusada', { status: resp.status, erro: String(resp.json['error'] ?? '') });
    return 'falhou';
  }
  const escopo = String(resp.json['scope'] ?? '');
  if (escopo && !escopo.includes('calendar')) return 'negado';
  await comTenant({ empresaId: dono.empresa_id, usuarioId: dono.usuario_id }, async (c) => {
    await c.query(
      `INSERT INTO google_agenda_conexao (empresa_id, usuario_id, email, refresh_token_cifrado)
       VALUES (tenant_atual(), $1, $2, $3)
       ON CONFLICT (empresa_id, usuario_id) DO UPDATE
         SET email = EXCLUDED.email, refresh_token_cifrado = EXCLUDED.refresh_token_cifrado,
             conectado_em = now(), ultimo_erro = NULL, ultimo_erro_em = NULL`,
      [dono.usuario_id, emailDoIdToken(resp.json['id_token']), cifrarCredencial(refresh, chaveMestra)]);
    // Conta nova: os eventos antigos eram de outra agenda.
    await c.query('DELETE FROM atividade_google WHERE usuario_id = $1', [dono.usuario_id]);
  });
  acessos.delete(dono.usuario_id);
  return 'ok';
}

/** Desconectar: tira do CRM e tenta revogar no Google. Os eventos já criados ficam na agenda da pessoa. */
export async function desconectar(c: Cliente, usuarioId: string, cfg: ConfigGoogle | null, chaveMestra: Buffer | null): Promise<void> {
  const g = (await c.query<{ refresh_token_cifrado: string }>(
    'DELETE FROM google_agenda_conexao WHERE usuario_id = $1 RETURNING refresh_token_cifrado', [usuarioId])).rows[0];
  await c.query('DELETE FROM atividade_google WHERE usuario_id = $1', [usuarioId]);
  acessos.delete(usuarioId);
  if (g && cfg && chaveMestra) {
    try {
      await postarForm(cfg.revokeUrl, { token: decifrarCredencial(g.refresh_token_cifrado, chaveMestra) });
    } catch { /* sem rede: o acesso some sozinho quando a pessoa tirar o app na conta Google */ }
  }
}

// ─────────────────────────── Sincronização ───────────────────────────

const acessos = new Map<string, { token: string; expira: number }>();

class ErroGoogle extends Error {
  definitivo: boolean;
  constructor(m: string, definitivo: boolean) { super(m); this.definitivo = definitivo; }
}

async function tokenDeAcesso(usuarioId: string, refreshCifrado: string, cfg: ConfigGoogle, chaveMestra: Buffer): Promise<string> {
  const atual = acessos.get(usuarioId);
  if (atual && atual.expira > Date.now() + 60_000) return atual.token;
  const r = await postarForm(cfg.tokenUrl, {
    client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: 'refresh_token',
    refresh_token: decifrarCredencial(refreshCifrado, chaveMestra),
  });
  const token = r.json['access_token'];
  if (r.status === 400 || r.status === 401) {
    throw new ErroGoogle('O Google recusou o acesso (a permissão foi retirada ou expirou). Conecte de novo.', true);
  }
  if (r.status !== 200 || typeof token !== 'string') throw new ErroGoogle(`O Google não respondeu (código ${r.status}). Tentando de novo.`, false);
  acessos.set(usuarioId, { token, expira: Date.now() + Number(r.json['expires_in'] ?? 3600) * 1000 });
  return token;
}

const NOMES: Record<string, string> = {
  consulta: 'Consulta', reuniao: 'Reunião', visita: 'Visita', retorno: 'Retorno', ligacao: 'Ligação', proposta: 'Proposta', tarefa: 'Tarefa',
};

interface AtividadeSync {
  id: string; tipo: string; titulo: string | null; observacoes: string | null; vence_em: Date; duracao_min: number | null;
  estado: string; situacao: string | null; contato: string; telefone: string | null;
  /** Texto, não Date: o JS perderia os microssegundos e a comparação nunca bateria. */
  versao_atual: string;
  evento_id: string | null; versao: Date | null;
}

function montarEvento(a: AtividadeSync, baseUrl: string | undefined): Record<string, unknown> {
  const marca = a.estado === 'concluida' ? '✓ ' : a.situacao === 'confirmado' ? '✅ ' : '';
  const titulo = `${marca}${NOMES[a.tipo] ?? a.tipo} · ${a.contato}${a.titulo ? ` — ${a.titulo}` : ''}`;
  const fim = new Date(a.vence_em.getTime() + (a.duracao_min ?? 30) * 60_000);
  const linhas = [
    a.observacoes, a.telefone ? `WhatsApp: ${a.telefone}` : null,
    a.situacao === 'confirmado' ? 'Confirmado pelo lead.' : null,
    baseUrl ? `Abrir no CRM: ${baseUrl.replace(/\/$/, '')}/agenda` : null,
    'Criado pelo CRM — edite pelo CRM (mudanças feitas aqui no Google não voltam para lá).',
  ].filter(Boolean);
  return {
    summary: titulo.slice(0, 250), description: linhas.join('\n\n'),
    start: { dateTime: a.vence_em.toISOString() }, end: { dateTime: fim.toISOString() },
    extendedProperties: { private: { crmAtividade: a.id } },
    reminders: { useDefault: true },
  };
}

async function chamarApi(cfg: ConfigGoogle, token: string, metodo: string, caminho: string, corpo?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const r = await fetch(`${cfg.apiUrl}/calendar/v3${caminho}`, {
    method: metodo,
    headers: { authorization: `Bearer ${token}`, ...(corpo ? { 'content-type': 'application/json' } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined, signal: AbortSignal.timeout(15_000),
  });
  const json = r.status === 204 ? {} : ((await r.json().catch(() => ({}))) as Record<string, unknown>);
  return { status: r.status, json };
}

/** Sincroniza a agenda de uma pessoa. Exportado para os testes. */
export async function sincronizarUsuario(c: Cliente, usuarioId: string, cfg: ConfigGoogle, chaveMestra: Buffer, baseUrl?: string): Promise<{ criados: number; alterados: number; removidos: number }> {
  const con = (await c.query<{ refresh_token_cifrado: string; calendario_id: string }>(
    'SELECT refresh_token_cifrado, calendario_id FROM google_agenda_conexao WHERE usuario_id = $1', [usuarioId])).rows[0];
  const n = { criados: 0, alterados: 0, removidos: 0 };
  if (!con) return n;
  const cal = encodeURIComponent(con.calendario_id);
  try {
    const token = await tokenDeAcesso(usuarioId, con.refresh_token_cifrado, cfg, chaveMestra);
    const chamar = async (metodo: string, caminho: string, corpo?: unknown) => {
      const r = await chamarApi(cfg, token, metodo, caminho, corpo);
      if (r.status === 401) {
        acessos.delete(usuarioId); // token de acesso vencido antes da hora: pega outro no próximo ciclo
        throw new ErroGoogle('O Google pediu um novo acesso. Tentando de novo.', false);
      }
      return r;
    };

    // 1. Sair da agenda: apagada, cancelada, passou para outra pessoa.
    const sair = await c.query<{ atividade_id: string; evento_id: string }>(
      `SELECT g.atividade_id, g.evento_id FROM atividade_google g
         LEFT JOIN atividade a ON a.id = g.atividade_id
        WHERE g.usuario_id = $1
          AND (a.id IS NULL OR a.estado = 'cancelada' OR a.situacao IN ('cancelado') OR a.responsavel_id IS DISTINCT FROM g.usuario_id)
        LIMIT 100`, [usuarioId]);
    for (const s of sair.rows) {
      const r = await chamar('DELETE', `/calendars/${cal}/events/${encodeURIComponent(s.evento_id)}`);
      if (r.status >= 500 || r.status === 429) throw new ErroGoogle(`O Google não respondeu (código ${r.status}). Tentando de novo.`, false);
      await c.query('DELETE FROM atividade_google WHERE atividade_id = $1 AND usuario_id = $2', [s.atividade_id, usuarioId]);
      n.removidos++;
    }

    // 2. Criar ou atualizar: as da pessoa, de 7 dias atrás em diante, que mudaram desde a última vez.
    const r = await c.query<AtividadeSync>(
      `SELECT a.id, a.tipo, a.titulo, a.observacoes, a.vence_em, a.duracao_min, a.estado, a.situacao,
              greatest(a.atualizado_em, ct.atualizado_em)::text AS versao_atual,
              coalesce(ct.nome, ct.telefone_e164) AS contato, ct.telefone_e164 AS telefone, g.evento_id, g.versao
         FROM atividade a
         JOIN contato ct ON ct.id = a.contato_id
         LEFT JOIN atividade_google g ON g.atividade_id = a.id AND g.usuario_id = $1
        WHERE a.responsavel_id = $1 AND a.estado <> 'cancelada' AND coalesce(a.situacao, '') <> 'cancelado'
          AND (g.evento_id IS NOT NULL OR (a.estado = 'pendente' AND a.vence_em > now() - interval '7 days'))
          AND (g.versao IS NULL OR g.versao < a.atualizado_em OR g.versao < ct.atualizado_em)
        ORDER BY a.vence_em LIMIT 100`, [usuarioId]);
    for (const a of r.rows) {
      const evento = montarEvento(a, baseUrl);
      let resp = a.evento_id
        ? await chamar('PATCH', `/calendars/${cal}/events/${encodeURIComponent(a.evento_id)}`, evento)
        : null;
      if (resp && (resp.status === 404 || resp.status === 410)) resp = null; // apagado lá: cria de novo
      const criando = !resp;
      if (!resp) resp = await chamar('POST', `/calendars/${cal}/events`, evento);
      if (resp.status >= 500 || resp.status === 429) throw new ErroGoogle(`O Google não respondeu (código ${resp.status}). Tentando de novo.`, false);
      if (resp.status === 403) throw new ErroGoogle('O Google recusou criar eventos nesta agenda. Conecte de novo e marque a permissão da agenda.', true);
      if (resp.status !== 200 || typeof resp.json['id'] !== 'string') throw new ErroGoogle(`O Google recusou o evento (código ${resp.status}).`, true);
      await c.query(
        `INSERT INTO atividade_google (empresa_id, atividade_id, usuario_id, evento_id, versao)
         VALUES (tenant_atual(), $1, $2, $3, $4::timestamptz)
         ON CONFLICT (atividade_id, usuario_id) DO UPDATE SET evento_id = EXCLUDED.evento_id, versao = EXCLUDED.versao`,
        [a.id, usuarioId, resp.json['id'], a.versao_atual]);
      if (criando) n.criados++; else n.alterados++;
    }
    await c.query('UPDATE google_agenda_conexao SET ultima_sync_em = now(), ultimo_erro = NULL, ultimo_erro_em = NULL WHERE usuario_id = $1', [usuarioId]);
  } catch (e) {
    const msg = e instanceof ErroGoogle ? e.message : 'Sem conexão com o Google. Tentando de novo.';
    await c.query('UPDATE google_agenda_conexao SET ultimo_erro = $2, ultimo_erro_em = now() WHERE usuario_id = $1', [usuarioId, msg]);
    if (!(e instanceof ErroGoogle)) log.warn('google agenda: falha na sincronização', { erro: (e as Error).name });
  }
  return n;
}

/** Um ciclo para todas as pessoas conectadas. Exportado para os testes. */
export async function sincronizarTodos(cfg: ConfigGoogle, chaveMestra: Buffer, baseUrl?: string): Promise<void> {
  const r = await semTenant((c) => c.query<{ empresa_id: string; usuario_id: string }>('SELECT empresa_id, usuario_id FROM google_agenda_conexoes()'));
  for (const x of r.rows) {
    await comTenant({ empresaId: x.empresa_id, usuarioId: x.usuario_id }, (c) => sincronizarUsuario(c, x.usuario_id, cfg, chaveMestra, baseUrl))
      .catch((e) => log.error('google agenda: ciclo', { erro: (e as Error).message }));
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
export function iniciarWorkerGoogleAgenda(cfg: ConfigGoogle, chaveMestra: Buffer, baseUrl?: string, intervaloMs = 60_000): void {
  const ciclo = async () => {
    try { await sincronizarTodos(cfg, chaveMestra, baseUrl); } catch (e) { log.error('worker google agenda', { erro: (e as Error).message }); }
    timer = setTimeout(() => void ciclo(), intervaloMs);
  };
  timer = setTimeout(() => void ciclo(), 10_000);
  log.info('sincronização com o Google Agenda ligada', { intervaloMs });
}
export function pararWorkerGoogleAgenda(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

/** Lê a configuração do ambiente. Sem as chaves (ou sem BASE_URL), a função fica escondida. */
export function configGoogleDoAmbiente(env: (k: string) => string | undefined, baseUrl: string | undefined): ConfigGoogle | null {
  const clientId = env('GOOGLE_CLIENT_ID');
  const clientSecret = env('GOOGLE_CLIENT_SECRET');
  if (!clientId || !clientSecret || !baseUrl) return null;
  return { clientId, clientSecret, redirectUri: `${baseUrl.replace(/\/$/, '')}/api/google-agenda/retorno`, ...GOOGLE_ENDERECOS };
}

export function exigirGoogle(cfg: ConfigGoogle | null | undefined, chave: Buffer | null | undefined): { cfg: ConfigGoogle; chave: Buffer } {
  if (!cfg) throw new ErroHttp(409, 'google_indisponivel', 'A conexão com o Google Agenda ainda não foi ativada neste servidor.');
  if (!chave) throw new ErroHttp(409, 'sem_chave_mestra', 'Falta a chave de segurança do servidor (MASTER_KEY_BASE64).');
  return { cfg, chave };
}
