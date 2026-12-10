/**
 * Servidor HTTP do CRM: API, receptor de webhook e frontend compilado.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { comTenant, semTenant } from './db/conexao.ts';
import {
  CABECALHOS_SEGURANCA, ErroHttp, erroParaResposta, lerCookies, lerCorpo, responderJson, Roteador, type Ctx,
} from './http/roteador.ts';
import { COOKIE_SESSAO, validarSessao } from './auth/sessao.ts';
import { registrarRotas, type OpcoesRotas } from './rotas.ts';
import { autenticarWebhook, RateLimiter, type Instancia } from './integracao/uazapi/webhook-auth.ts';
import { ehProvedorReal } from './servicos/provedores.ts';
import { ingerirEvento } from './servicos/ingestao.ts';
import { atualizarStatusConexao } from './servicos/instancias.ts';
import { tokenDoCorpoEvolutionGo, traduzirEventoEvolutionGo } from './integracao/evolution-go/traduzir.ts';
import { traduzirEventoEvolutionApi } from './integracao/evolution-api/traduzir.ts';
import { CABECALHO_TOKEN_WEBHOOK } from './integracao/evolution-api/cliente.ts';
import { log } from './lib/logger.ts';

export interface OpcoesApp extends OpcoesRotas {
  pastaWeb: string | null;
  maxBodyBytes?: number;
  webhookRatePorMinuto?: number;
}

const TIPOS: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
};

export function criarApp(o: OpcoesApp) {
  const roteador = new Roteador();
  registrarRotas(roteador, o);
  const maxBody = o.maxBodyBytes ?? 256 * 1024;
  const limiteWebhook = new RateLimiter(o.webhookRatePorMinuto ?? 600);

  async function tratarApi(req: IncomingMessage, res: ServerResponse, url: URL, correlationId: string) {
    const metodo = req.method ?? 'GET';
    // Proteção CSRF: mutação só com corpo JSON. Um formulário de outro site
    // não consegue enviar application/json sem preflight CORS — e esta API
    // não responde preflight. Somado ao cookie SameSite=Strict.
    if (metodo !== 'GET' && !(req.headers['content-type'] ?? '').startsWith('application/json')) {
      return responderJson(res, 415, { erro: 'tipo_invalido', mensagem: 'Envie os dados como JSON.' });
    }
    const achado = roteador.encontrar(metodo, url.pathname);
    if (!achado) return responderJson(res, 404, { erro: 'rota_desconhecida', mensagem: 'Rota não encontrada.' });

    // Sessão antes do corpo: rota com limite grande (envio de arquivo) não lê
    // megabytes de quem nem está logado.
    const cookies = lerCookies(req.headers.cookie);
    const sessao = await validarSessao(cookies[COOKIE_SESSAO]);
    if (!achado.rota.publica && !sessao) {
      req.resume();
      return responderJson(res, 401, { erro: 'nao_autenticado', mensagem: 'Faça login para continuar.' });
    }

    const { texto, excedeu } = await lerCorpo(req, achado.rota.maxBytes ?? maxBody);
    if (excedeu) return responderJson(res, 413, { erro: 'corpo_grande_demais', mensagem: 'Dados grandes demais.' });

    let corpo: unknown = undefined;
    if (texto) {
      try {
        corpo = JSON.parse(texto);
      } catch {
        return responderJson(res, 400, { erro: 'json_invalido', mensagem: 'JSON inválido.' });
      }
    }

    const ctx: Ctx = { req, res, url, params: achado.params, corpo, cookies, sessao, correlationId };
    try {
      const r = await achado.rota.handler(ctx);
      if (r.binario) {
        res.writeHead(r.status ?? 200, {
          ...CABECALHOS_SEGURANCA,
          // Arquivo vindo de fora nunca roda como página do CRM.
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Content-Length': r.binario.length,
          ...r.headers,
        });
        res.end(r.binario);
        return;
      }
      responderJson(res, r.status ?? 200, r.corpo, r.headers);
    } catch (e) {
      const { status, corpo: c } = erroParaResposta(e, correlationId);
      responderJson(res, status, c);
    }
  }

  /**
   * POST /webhooks/whatsapp/:instancia/:segredo — mesmo desenho da prova
   * técnica (4 camadas de RN-ARQ-31, 200 antes de processar), agora com a
   * instância resolvida no banco e a gravação no Postgres.
   */
  async function tratarWebhook(req: IncomingMessage, res: ServerResponse, partes: string[], correlationId: string) {
    const [instanciaId, segredo] = [partes[2] ?? '', partes[3] ?? ''];
    const { texto, excedeu } = await lerCorpo(req, maxBody);
    if (excedeu) return responderJson(res, 413, { erro: 'corpo_grande_demais' });
    // Camada 2 antes de tocar o banco: um flood não vira carga no Postgres.
    if (!limiteWebhook.permitir(instanciaId)) return responderJson(res, 429, { erro: 'rate_limit' });

    let instancia: Instancia | null = null;
    if (/^[0-9a-f-]{36}$/i.test(instanciaId)) {
      const r = await semTenant((c) =>
        c.query<{ empresa_id: string; provedor: string; token_hash: string | null; webhook_segredo_hash: string | null }>(
          'SELECT * FROM resolver_instancia($1)', [instanciaId]),
      );
      const l = r.rows[0];
      if (l && ehProvedorReal(l.provedor) && l.token_hash && l.webhook_segredo_hash) {
        instancia = { id: instanciaId, empresaId: l.empresa_id, provedor: l.provedor, tokenHash: l.token_hash, webhookSegredoHash: l.webhook_segredo_hash };
      }
    }
    const auth = autenticarWebhook(
      {
        instanciaId, segredo, corpoBytes: Buffer.byteLength(texto), corpoTexto: texto, buscarInstancia: () => instancia,
        // A Evolution Go manda o token da instância em `instanceToken`; a Uazapi em `token`.
        // A Evolution API manda o token no cabeçalho `x-crm-token` (configurado na criação).
        cabecalhos: req.headers,
        extrairToken: instancia?.provedor === 'evolution_go'
          ? tokenDoCorpoEvolutionGo
          : instancia?.provedor === 'evolution_api'
            ? (_p, h) => { const v = h[CABECALHO_TOKEN_WEBHOOK]; return typeof v === 'string' && v ? v : null; }
            : undefined,
      },
      // O rate limit já foi aplicado acima, antes da consulta ao banco.
      { maxBodyBytes: maxBody, rateLimiter: new RateLimiter(Number.MAX_SAFE_INTEGER) },
    );
    if (!auth.ok || !auth.instancia || !auth.payload) {
      log.warn('webhook rejeitado', { correlationId, motivo: auth.motivo });
      return responderJson(res, auth.status, { erro: auth.motivo });
    }
    responderJson(res, 200, { ok: true }); // RN-ARQ-07: 200 antes de processar
    const inst = auth.instancia;
    // Provedor traduzido para o formato interno (e sem o token da instância).
    let payload = auth.payload;
    if (inst.provedor === 'evolution_go' || inst.provedor === 'evolution_api') {
      const t = inst.provedor === 'evolution_go' ? traduzirEventoEvolutionGo(payload) : traduzirEventoEvolutionApi(payload);
      if (t.tipo === 'ignorado') {
        log.info('webhook de provedor ignorado', { correlationId, motivo: t.motivo });
        return;
      }
      payload = t.payload;
    }
    setImmediate(() => {
      const eventType = typeof payload['EventType'] === 'string' ? payload['EventType'] : null;

      // Evento de conexão: atualiza status_conexao no banco (não passa por ingestão de mensagens).
      if (eventType === 'connection') {
        const instance = payload['instance'] as Record<string, unknown> | undefined;
        const statusUazapi = typeof instance?.['status'] === 'string' ? instance['status'] : null;
        if (statusUazapi) {
          const ownerField = typeof payload['owner'] === 'string' ? payload['owner'] : null;
          comTenant({ empresaId: inst.empresaId, usuarioId: null }, (c) =>
            atualizarStatusConexao(c, inst.id, statusUazapi, null, ownerField),
          ).catch((e) => log.error('falha ao atualizar status conexão', { correlationId, erro: (e as Error).message }));
        }
        return;
      }

      comTenant({ empresaId: inst.empresaId, usuarioId: null }, (c) =>
        ingerirEvento(c, payload, { instanciaId: inst.id, origem: 'webhook', correlationId }),
      ).catch((e) => log.error('falha ao processar webhook', { correlationId, erro: (e as Error).message }));
    });
  }

  async function servirEstatico(res: ServerResponse, caminho: string) {
    if (!o.pastaWeb) return responderJson(res, 404, { erro: 'frontend_nao_compilado', mensagem: 'Rode npm run build:web.' });
    const raiz = resolve(o.pastaWeb);
    let alvo = normalize(join(raiz, decodeURIComponent(caminho)));
    if (!alvo.startsWith(raiz)) return responderJson(res, 404, { erro: 'nao_encontrado' });
    let arquivo: Buffer;
    try {
      const s = await stat(alvo);
      if (s.isDirectory()) alvo = join(alvo, 'index.html');
      arquivo = await readFile(alvo);
    } catch {
      alvo = join(raiz, 'index.html'); // SPA: qualquer rota cai no index
      try {
        arquivo = await readFile(alvo);
      } catch {
        return responderJson(res, 404, { erro: 'frontend_nao_compilado', mensagem: 'Rode npm run build:web.' });
      }
    }
    const imutavel = caminho.startsWith('/assets/');
    res.writeHead(200, {
      ...CABECALHOS_SEGURANCA,
      'Content-Type': TIPOS[extname(alvo)] ?? 'application/octet-stream',
      'Cache-Control': imutavel ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(arquivo);
  }

  return createServer((req, res) => {
    const correlationId = randomUUID();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const partes = url.pathname.split('/').filter(Boolean);
    const tarefa =
      url.pathname.startsWith('/api/')
        ? tratarApi(req, res, url, correlationId)
        : partes[0] === 'webhooks' && partes[1] === 'whatsapp' && partes.length === 4 && req.method === 'POST'
          ? tratarWebhook(req, res, partes, correlationId)
          : req.method === 'GET'
            ? servirEstatico(res, url.pathname)
            : Promise.resolve(responderJson(res, 404, { erro: 'rota_desconhecida' }));
    tarefa.catch((e) => {
      const { status, corpo } = e instanceof ErroHttp ? erroParaResposta(e, correlationId) : erroParaResposta(e, correlationId);
      if (!res.headersSent) responderJson(res, status, corpo);
    });
  });
}
