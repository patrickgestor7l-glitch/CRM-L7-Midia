/**
 * Rotas da API. Toda rota autenticada roda em comTenant com o empresaId da
 * SESSÃO — nunca de parâmetro da requisição (RN-SEC-11). Um id de outra
 * empresa na URL simplesmente não é encontrado: o RLS o torna invisível.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { SessaoDTO } from './compartilhado/tipos.ts';
import { comTenant, type ContextoTenant } from './db/conexao.ts';
import { ErroHttp, Roteador, type Ctx } from './http/roteador.ts';
import { autenticar, cookieExpirado, cookieSessao, encerrarSessao } from './auth/sessao.ts';
import { RateLimiter } from './integracao/uazapi/webhook-auth.ts';
import { listarUsuarios, pipelinePadrao } from './servicos/funil.ts';
import { atualizarContato, criarContato, listarContatos, obterContato } from './servicos/contatos.ts';
import {
  abrirConversaDoContato, atualizarConversa, jidDeTelefone, listarConversas, obterConversa,
  obterInstanciaSimulador, registrarMensagem, type Aba,
} from './servicos/conversas.ts';
import { atualizarOportunidade, criarOportunidade, kanban, obterOportunidade, obterOportunidadeSimples } from './servicos/oportunidades.ts';
import { ingerirEvento } from './servicos/ingestao.ts';
import { exigirTelefone } from './servicos/contatos.ts';

export interface OpcoesRotas {
  cookieSeguro: boolean;
  /** Falso em produção: o simulador não existe fora do desenvolvimento. */
  simuladorPermitido: boolean;
}

const uuid = z.string().uuid();
const centavos = z.number().int().min(0).max(100_000_000_000).nullable();
const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data no formato AAAA-MM-DD').nullable();
const textoOpcional = z.string().max(2000).nullable().optional();

function ctxDe(c: Ctx): ContextoTenant {
  if (!c.sessao) throw new ErroHttp(401, 'nao_autenticado', 'Faça login para continuar.');
  return { empresaId: c.sessao.empresaId, usuarioId: c.sessao.usuarioId };
}

/** Ids malformados viram 404, não erro de sintaxe do Postgres. */
function id(c: Ctx, nome = 'id'): string {
  const v = c.params[nome];
  if (!v || !uuid.safeParse(v).success) throw new ErroHttp(404, 'nao_encontrado', 'Registro não encontrado.');
  return v;
}

export function registrarRotas(r: Roteador, o: OpcoesRotas): void {
  const limiteLogin = new RateLimiter(10);

  // ───────────────────────── Sessão ─────────────────────────

  r.post('/api/sessao', async (c) => {
    const d = z.object({ email: z.string().email().max(200), senha: z.string().min(1).max(200) }).parse(c.corpo);
    const ip = c.req.socket.remoteAddress ?? 'desconhecido';
    if (!limiteLogin.permitir(`${ip}|${d.email.toLowerCase()}`)) {
      throw new ErroHttp(429, 'muitas_tentativas', 'Muitas tentativas de login. Aguarde um minuto.');
    }
    const s = await autenticar(d.email, d.senha);
    if (!s) throw new ErroHttp(401, 'credenciais_invalidas', 'E-mail ou senha incorretos.');
    return { status: 204, headers: { 'Set-Cookie': cookieSessao(s.token, o.cookieSeguro) } };
  }, { publica: true });

  r.post('/api/sessao/encerrar', async (c) => {
    if (c.sessao) await encerrarSessao(c.sessao.tokenHash);
    return { status: 204, headers: { 'Set-Cookie': cookieExpirado(o.cookieSeguro) } };
  }, { publica: true });

  r.get('/api/sessao', async (c) => {
    const ctx = ctxDe(c);
    return {
      corpo: await comTenant(ctx, async (db) => {
        const u = await db.query('SELECT id, nome, email, papel FROM usuario WHERE id = $1', [ctx.usuarioId]);
        const e = await db.query('SELECT id, nome, modo_demo, timezone FROM empresa WHERE id = $1', [ctx.empresaId]);
        const emp = e.rows[0]!;
        const s: SessaoDTO = {
          usuario: u.rows[0]!,
          empresa: { id: emp.id, nome: emp.nome, modoDemo: emp.modo_demo, timezone: emp.timezone },
          simuladorDisponivel: o.simuladorPermitido && emp.modo_demo === true,
        };
        return s;
      }),
    };
  });

  // ───────────────────────── Cadastros de apoio ─────────────────────────

  r.get('/api/usuarios', async (c) => ({ corpo: await comTenant(ctxDe(c), listarUsuarios) }));
  r.get('/api/funil', async (c) => ({ corpo: await comTenant(ctxDe(c), pipelinePadrao) }));

  // ───────────────────────── Conversas ─────────────────────────

  r.get('/api/conversas', async (c) => {
    const ctx = ctxDe(c);
    const aba = z.enum(['nao_respondidas', 'minhas', 'todas']).catch('todas').parse(c.url.searchParams.get('aba')) as Aba;
    const busca = c.url.searchParams.get('busca')?.slice(0, 100) ?? '';
    return { corpo: await comTenant(ctx, (db) => listarConversas(db, { aba, usuarioId: ctx.usuarioId, busca })) };
  });

  r.get('/api/conversas/:id', async (c) => ({ corpo: await comTenant(ctxDe(c), (db) => obterConversa(db, id(c))) }));

  r.patch('/api/conversas/:id', async (c) => {
    const d = z.object({ responsavelId: uuid.nullable().optional(), status: z.enum(['aberta', 'fechada']).optional() }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctxDe(c), (db) => atualizarConversa(db, id(c), d)) };
  });

  r.post('/api/conversas/:id/mensagens', async (c) => {
    const ctx = ctxDe(c);
    const d = z.object({ texto: z.string().trim().min(1, 'Escreva a mensagem.').max(4000), notaInterna: z.boolean() }).strict().parse(c.corpo);
    return { status: 201, corpo: await comTenant(ctx, (db) => registrarMensagem(db, id(c), d, ctx.usuarioId!)) };
  });

  // ───────────────────────── Contatos ─────────────────────────

  const camposContato = {
    nome: z.string().trim().max(200).nullable().optional(),
    email: z.string().trim().max(200).email('E-mail inválido.').nullable().optional().or(z.literal('').transform(() => null)),
    observacoes: textoOpcional,
  };

  r.get('/api/contatos', async (c) => ({
    corpo: await comTenant(ctxDe(c), (db) => listarContatos(db, c.url.searchParams.get('busca')?.slice(0, 100))),
  }));

  r.post('/api/contatos', async (c) => {
    const d = z.object({ ...camposContato, telefone: z.string().min(1, 'Informe o telefone.').max(40) }).strict().parse(c.corpo);
    return { status: 201, corpo: await comTenant(ctxDe(c), (db) => criarContato(db, d)) };
  });

  r.get('/api/contatos/:id', async (c) => ({ corpo: await comTenant(ctxDe(c), (db) => obterContato(db, id(c))) }));

  r.patch('/api/contatos/:id', async (c) => {
    const d = z.object({ ...camposContato, telefone: z.string().min(1).max(40).optional() }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctxDe(c), (db) => atualizarContato(db, id(c), d)) };
  });

  r.post('/api/contatos/:id/conversa', async (c) => ({
    corpo: { conversaId: await comTenant(ctxDe(c), (db) => abrirConversaDoContato(db, id(c))) },
  }));

  // ───────────────────────── Oportunidades e Kanban ─────────────────────────

  r.get('/api/kanban', async (c) => ({ corpo: await comTenant(ctxDe(c), kanban) }));

  r.post('/api/oportunidades', async (c) => {
    const ctx = ctxDe(c);
    const d = z.object({
      contatoId: uuid,
      titulo: z.string().trim().min(1, 'Dê um título à oportunidade.').max(200),
      etapaId: uuid.nullable().optional(),
      responsavelId: uuid.nullable().optional(),
      valorEstimadoCents: centavos.optional(),
    }).strict().parse(c.corpo);
    return {
      status: 201,
      corpo: await comTenant(ctx, (db) => criarOportunidade(db, { ...d, responsavelId: d.responsavelId === undefined ? ctx.usuarioId : d.responsavelId })),
    };
  });

  r.get('/api/oportunidades/:id', async (c) => ({ corpo: await comTenant(ctxDe(c), (db) => obterOportunidade(db, id(c))) }));

  r.patch('/api/oportunidades/:id', async (c) => {
    const d = z.object({
      titulo: z.string().trim().min(1).max(200).optional(),
      etapaId: uuid.optional(),
      responsavelId: uuid.nullable().optional(),
      statusComercial: z.enum(['em_aberto', 'ganho', 'perdido']).optional(),
      motivoPerdaId: uuid.nullable().optional(),
      valorEstimadoCents: centavos.optional(),
      valorPropostaCents: centavos.optional(),
      valorFechadoCents: centavos.optional(),
      valorRecebidoCents: centavos.optional(),
      dataPrevistaFechamento: data.optional(),
      dataVenda: data.optional(),
    }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctxDe(c), (db) => atualizarOportunidade(db, id(c), d)) };
  });

  // ───────────────────────── Lead de teste ─────────────────────────
  // Contato + conversa no canal simulado + oportunidade na primeira etapa.

  r.post('/api/leads', async (c) => {
    const ctx = ctxDe(c);
    const d = z.object({
      nome: z.string().trim().min(1, 'Informe o nome.').max(200),
      telefone: z.string().min(1, 'Informe o telefone.').max(40),
      email: camposContato.email,
      titulo: z.string().trim().max(200).optional(),
      valorEstimadoCents: centavos.optional(),
    }).strict().parse(c.corpo);
    return {
      status: 201,
      corpo: await comTenant(ctx, async (db) => {
        const contato = await criarContato(db, { nome: d.nome, telefone: d.telefone, email: d.email ?? null, origem: 'lead_manual' });
        const conversaId = await abrirConversaDoContato(db, contato.id);
        const op = await criarOportunidade(db, {
          contatoId: contato.id,
          conversaId,
          titulo: d.titulo || `Lead — ${d.nome}`,
          responsavelId: ctx.usuarioId,
          valorEstimadoCents: d.valorEstimadoCents ?? null,
        });
        return { contato, conversaId, oportunidade: op };
      }),
    };
  });

  // ───────────────────────── Simulador ─────────────────────────
  // Monta um payload no formato DOCUMENTADO do evento `messages` da Uazapi e
  // o passa pelo MESMO pipeline de ingestão do webhook real. A mensagem fica
  // gravada com origem='simulador' e simulada=true — o banco impede que ela
  // seja confundida com uma recebida de verdade.

  r.post('/api/simulador/mensagem-recebida', async (c) => {
    const ctx = ctxDe(c);
    if (!o.simuladorPermitido) throw new ErroHttp(403, 'simulador_indisponivel', 'O simulador só existe no ambiente de desenvolvimento.');
    const d = z.object({
      telefone: z.string().min(1, 'Informe o telefone de quem envia.').max(40),
      nome: z.string().trim().max(200).optional(),
      texto: z.string().trim().min(1, 'Escreva a mensagem.').max(4000),
    }).strict().parse(c.corpo);
    const e164 = exigirTelefone(d.telefone);

    return {
      status: 201,
      corpo: await comTenant(ctx, async (db) => {
        const demo = await db.query<{ modo_demo: boolean }>('SELECT modo_demo FROM empresa WHERE id = tenant_atual()');
        if (!demo.rows[0]?.modo_demo) {
          throw new ErroHttp(403, 'simulador_indisponivel', 'O simulador só funciona em empresas de demonstração.');
        }
        const instanciaId = await obterInstanciaSimulador(db);
        const sufixo = randomUUID();
        const jid = jidDeTelefone(e164);
        const payload = {
          EventType: 'messages',
          _simulado: true,
          message: {
            id: `sim:${sufixo}`,
            messageid: `SIM_${sufixo}`,
            chatid: jid,
            sender: jid,
            senderName: d.nome || null,
            fromMe: false,
            isGroup: false,
            messageType: 'Conversation',
            text: d.texto,
            messageTimestamp: Date.now(),
          },
        };
        const r = await ingerirEvento(db, payload, { instanciaId, origem: 'simulador', correlationId: c.correlationId });
        if (r.tipo !== 'processado') {
          const motivo = r.tipo === 'ignorado' ? r.motivo : r.tipo;
          throw new ErroHttp(422, 'simulacao_ignorada', `Mensagem simulada ignorada: ${motivo}`);
        }
        return { ...r, conversa: await obterConversa(db, r.conversaId), oportunidade: r.oportunidadeId ? await obterOportunidadeSimples(db, r.oportunidadeId) : null };
      }),
    };
  });
}
