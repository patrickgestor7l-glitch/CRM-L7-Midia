/**
 * Rotas da API. Toda rota autenticada roda em comTenant com o empresaId da
 * SESSÃO — nunca de parâmetro da requisição (RN-SEC-11). Um id de outra
 * empresa na URL simplesmente não é encontrado: o RLS o torna invisível.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { GrupoWhatsAppDTO, Papel, PermissoesDTO, RelatorioAnunciosDTO, SessaoDTO } from './compartilhado/tipos.ts';
import { comTenant, type ContextoTenant } from './db/conexao.ts';
import { ErroHttp, Roteador, type Ctx, type Resposta } from './http/roteador.ts';
import {
  autenticar, COOKIE_AGENCIA, cookieAgencia, cookieAgenciaExpirado, cookieExpirado, cookieSessao, cookieSessaoSuporte,
  ehOperador, encerrarSessao, hashToken, iniciarSessaoSuporte, sessaoDeSuporte, validarSessao,
} from './auth/sessao.ts';
import { bloquearCliente, criarCliente, excluirCliente, listarClientes } from './servicos/plataforma.ts';
import { logoDaEmpresa, MIMES_LOGO, obterMarca, salvarMarca } from './servicos/marca.ts';
import { excluirIntegracaoAnuncios, obterIntegracaoAnuncios, painelAnuncios, salvarIntegracaoAnuncios } from './servicos/anuncios-meta.ts';
import { atualizarMembro, criarMembro, definirSenha, listarAcessosSuporte, listarEquipe } from './servicos/equipe.ts';
import { RateLimiter } from './integracao/uazapi/webhook-auth.ts';
import {
  atualizarCampo, atualizarEtiqueta, criarCampo, criarEtiqueta, definirEtiquetasContato, etiquetarEmMassa,
  excluirCampo, excluirEtiqueta, listarCampos, listarEtiquetas, salvarCamposContato,
} from './servicos/etiquetas-campos.ts';
import { atualizarResposta, criarResposta, excluirResposta, listarRespostas } from './servicos/respostas-rapidas.ts';
import {
  atualizarAtividade, criarAtividade, excluirAtividade, listarAtividades, resumoAgenda, responsavelDaAtividade,
  type PeriodoAgenda,
} from './servicos/atividades.ts';
import {
  atualizarEtapa, atualizarFunil, criarEtapa, criarFunil, excluirEtapa, excluirFunil, listarFunis, listarUsuarios, pipelinePadrao, reordenarEtapas,
} from './servicos/funil.ts';
import {
  atualizarContato, criarContato, excluirContatos, exportarContatos, importarContatos, listarContatos, moverContatosParaEtapa, obterContato,
} from './servicos/contatos.ts';
import {
  abrirConversaDoContato, atualizarConversa, jidDeTelefone, listarConversas, obterConversa,
  obterInstanciaSimulador, registrarMensagem, type Aba,
} from './servicos/conversas.ts';
import { atualizarOportunidade, criarOportunidade, kanban, obterOportunidade, obterOportunidadeSimples } from './servicos/oportunidades.ts';
import { ingerirEvento } from './servicos/ingestao.ts';
import { cutucarEnvio } from './servicos/envio.ts';
import { exigirTelefone } from './servicos/contatos.ts';
import {
  cadastrarInstancia, conectarWhatsApp, desconectarWhatsApp, instanciaConectada, listarInstancias,
  qrcodeWhatsApp, reconectarWhatsApp, removerInstancia, statusWhatsApp,
} from './servicos/instancias.ts';
import type { ConfigUazapi } from './servicos/uazapi-client.ts';
import type { ConfigEvolutionGo } from './integracao/evolution-go/cliente.ts';
import type { ConfigEvolutionApi } from './integracao/evolution-api/cliente.ts';
import {
  algumProvedorConfigurado, enviarTextoProvedor, listarGruposProvedor, RecursoNaoSuportado, type ConfigProvedores, type Provedor,
} from './servicos/provedores.ts';
import {
  fusoDaEmpresa, grupoDoRelatorio, nomeDoCliente, registrarEnvioDoRelatorio, salvarGrupoDoRelatorio, textoRelatorio, ultimos7Dias,
} from './servicos/relatorio-anuncios.ts';
import { log } from './lib/logger.ts';
import {
  arquivoDaMensagem, exibivel, fotoDoContato, LIMITE_ENVIO_BYTES, mimeBase, miniaturaDaMensagem, type Arquivo,
} from './servicos/midia.ts';
import type { AnexoEnvio } from './servicos/conversas.ts';
import { resultados } from './servicos/resultados.ts';
import {
  concluirConexao, desconectar as desconectarGoogle, exigirGoogle, iniciarConexao, statusGoogleAgenda, type ConfigGoogle,
} from './servicos/google-agenda.ts';
import {
  atualizarAutomacao, corpoAutomacao, criarAutomacao, excluirAutomacao, ligarAutomacao, listarAutomacoes, listarExecucoes,
} from './servicos/automacoes.ts';
import {
  agendarMensagem, cancelarAgendada, cancelarCampanha, criarCampanha, listarAgendadas, listarCampanhas, MAX_DESTINATARIOS,
} from './servicos/programados.ts';
import {
  atualizarRegraMeta, criarRegraMeta, excluirRegraMeta, listarRegrasMeta,
  enviarTesteMeta, excluirIntegracaoMeta, META_PADRAO, obterIntegracaoMeta, reenviarEntrega, salvarIntegracaoMeta, type ConfigMeta,
} from './servicos/conversoes-meta.ts';
import { definirRecebeLeads, ligarDistribuicao, obterDistribuicao } from './servicos/distribuicao.ts';

/** Nome de arquivo seguro para o cabeçalho de download. */
function disposicao(tipo: 'inline' | 'attachment', nome: string | null): string {
  const limpo = (nome ?? 'arquivo').replace(/[\r\n"\\/]/g, '_').slice(0, 150) || 'arquivo';
  const ascii = limpo.replace(/[^\x20-\x7e]/g, '_');
  return `${tipo}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(limpo)}`;
}

/** Arquivo para o navegador: só tipos seguros são exibidos; o resto vira download. */
function respostaArquivo(a: Arquivo, baixar: boolean, cache: string) {
  const mostrar = !baixar && exibivel(a.mime);
  return {
    binario: a.dados,
    headers: {
      'Content-Type': mostrar ? a.mime : 'application/octet-stream',
      'Content-Disposition': disposicao(mostrar ? 'inline' : 'attachment', a.nome),
      'Cache-Control': cache,
    },
  };
}

/** Tipo de envio decidido pelo SERVIDOR a partir do formato do arquivo. */
function tipoDeEnvio(mime: string, voz: boolean): AnexoEnvio['tipo'] {
  if (voz || mime.startsWith('audio/')) return 'audio';
  if (mime === 'image/jpeg' || mime === 'image/png') return 'imagem';
  if (mime === 'video/mp4' || mime === 'video/3gpp') return 'video';
  return 'documento';
}

export interface OpcoesRotas {
  cookieSeguro: boolean;
  /** Falso em produção: o simulador não existe fora do desenvolvimento. */
  simuladorPermitido: boolean;
  /** URL base do CRM para montar a URL do webhook (ex: https://abc.ngrok.io). */
  baseUrl?: string;
  /** Chave mestra para cifrar tokens de instância (DEC-20). Opcional se não cadastrar instâncias reais. */
  chaveMestra?: Buffer;
  /** Configuração da Uazapi (serverUrl + adminToken). Opcional se não usar self-service. */
  uazapi?: ConfigUazapi;
  /** Configuração da Evolution Go (serverUrl + apiKey global). Opcional; alternativa à Uazapi. */
  evolutionGo?: ConfigEvolutionGo;
  /** Configuração da Evolution API v2 (serverUrl + chave global). Opcional; alternativa às outras. */
  evolutionApi?: ConfigEvolutionApi;
  /** Provedor das NOVAS conexões quando os dois estão configurados. */
  provedorPadrao?: Provedor;
  /** Endereço da Graph API do Meta (trocável nos testes). */
  meta?: ConfigMeta;
  /** Google Agenda (OAuth). null/ausente = função escondida. */
  google?: ConfigGoogle | null;
  /** Só para testes: substitui o download da foto de perfil (servidores do WhatsApp). */
  buscarFoto?: (url: string) => Promise<Buffer | null>;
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

/**
 * Consulta o papel do usuário e lança 403 se não for admin ou supervisor.
 * Retorna o papel para uso condicional (ex: atendente pode ler, não pode escrever certos campos).
 */
async function obterPapel(ctx: ContextoTenant): Promise<Papel> {
  return comTenant(ctx, async (db) => {
    const u = await db.query<{ papel: Papel }>('SELECT papel FROM usuario WHERE id = $1', [ctx.usuarioId]);
    return u.rows[0]?.papel ?? 'atendente';
  });
}

function exigirAdmin(papel: Papel, acao: string): void {
  if (papel === 'atendente') {
    throw new ErroHttp(403, 'sem_permissao', `Apenas administradores podem ${acao}.`);
  }
}

function derivarPermissoes(papel: Papel): PermissoesDTO {
  const ehAdmin = papel !== 'atendente'; // admin e supervisor têm os mesmos poderes
  return {
    gerenciarConfig: ehAdmin,
    editarContatos: ehAdmin,
    editarTodasOportunidades: ehAdmin,
    editarFinanceiro: ehAdmin,
    atribuirConversas: ehAdmin,
  };
}

export function registrarRotas(r: Roteador, o: OpcoesRotas): void {
  const limiteLogin = new RateLimiter(10);

  /** Provedores de WhatsApp configurados — lido a cada uso (a config pode ser injetada em runtime nos testes). */
  function provedoresAtuais(): ConfigProvedores {
    return { uazapi: o.uazapi, evolutionGo: o.evolutionGo, evolutionApi: o.evolutionApi, padrao: o.provedorPadrao };
  }

  // ───────────────────────── Sessão ─────────────────────────

  r.post('/api/sessao', async (c) => {
    const d = z.object({ email: z.string().email().max(200), senha: z.string().min(1).max(200), lembrar: z.boolean().optional() }).parse(c.corpo);
    const ip = c.req.socket.remoteAddress ?? 'desconhecido';
    if (!limiteLogin.permitir(`${ip}|${d.email.toLowerCase()}`)) {
      throw new ErroHttp(429, 'muitas_tentativas', 'Muitas tentativas de login. Aguarde um minuto.');
    }
    const s = await autenticar(d.email, d.senha);
    if (!s) throw new ErroHttp(401, 'credenciais_invalidas', 'E-mail ou senha incorretos.');
    return { status: 204, headers: { 'Set-Cookie': cookieSessao(s.token, o.cookieSeguro, d.lembrar ?? true) } };
  }, { publica: true });

  r.post('/api/sessao/encerrar', async (c) => {
    if (c.sessao) await encerrarSessao(c.sessao.tokenHash);
    // Saindo de dentro de um cliente, encerra também a sessão da agência guardada.
    const agencia = c.cookies[COOKIE_AGENCIA];
    if (agencia && agencia.length <= 200) await encerrarSessao(hashToken(agencia));
    return { status: 204, headers: { 'Set-Cookie': [cookieExpirado(o.cookieSeguro), cookieAgenciaExpirado(o.cookieSeguro)] } };
  }, { publica: true });

  r.get('/api/sessao', async (c) => {
    const ctx = ctxDe(c);
    const suporte = await sessaoDeSuporte(c.sessao!.tokenHash);
    const operador = suporte ? false : await ehOperador(ctx.usuarioId!);
    const resp = {
      corpo: await comTenant(ctx, async (db) => {
        const u = await db.query<{ id: string; nome: string; email: string; papel: Papel }>(
          'SELECT id, nome, email, papel FROM usuario WHERE id = $1', [ctx.usuarioId],
        );
        const e = await db.query('SELECT id, nome, modo_demo, timezone FROM empresa WHERE id = $1', [ctx.empresaId]);
        const emp = e.rows[0]!;
        const usr = u.rows[0]!;
        const s: SessaoDTO = {
          usuario: usr,
          empresa: { id: emp.id, nome: emp.nome, modoDemo: emp.modo_demo, timezone: emp.timezone },
          simuladorDisponivel: o.simuladorPermitido && emp.modo_demo === true,
          permissoes: derivarPermissoes(usr.papel),
          operador: false,
          suporte: null,
          acessoAgencia: null,
          marca: await obterMarca(db),
        };
        const a = await db.query<{ iniciado_em: Date; operador_nome: string }>(
          `SELECT iniciado_em, operador_nome FROM acesso_suporte
            WHERE encerrado_em IS NULL AND expira_em > now() ORDER BY iniciado_em LIMIT 1`);
        if (a.rows[0]) s.acessoAgencia = { desde: a.rows[0].iniciado_em.toISOString(), nome: a.rows[0].operador_nome };
        s.operador = operador;
        s.suporte = suporte;
        return s;
      }),
    };
    return resp;
  });

  // ───────────────────────── Painel da agência ─────────────────────────
  // Quem é operador é conferido no BANCO (plataforma_*); aqui só se repassa
  // o usuário da sessão. Dentro de um cliente (suporte) o usuário é o
  // "Suporte" daquela empresa, que não é operador — o painel fica fechado.

  r.get('/api/plataforma/clientes', async (c) => ({ corpo: await listarClientes(ctxDe(c).usuarioId!) }));

  r.post('/api/plataforma/clientes', async (c) => {
    const d = z.object({
      empresa: z.string().trim().min(2).max(120),
      adminNome: z.string().trim().min(2).max(120),
      adminEmail: z.string().trim().email().max(200),
      senha: z.string().min(8, 'A senha precisa de pelo menos 8 caracteres.').max(200),
    }).parse(c.corpo);
    return { status: 201, corpo: await criarCliente(ctxDe(c).usuarioId!, d) };
  });

  r.post('/api/plataforma/clientes/:id/bloquear', async (c) => {
    const d = z.object({ bloquear: z.boolean() }).parse(c.corpo);
    await bloquearCliente(ctxDe(c).usuarioId!, id(c), d.bloquear);
    return { status: 204 };
  });

  r.post('/api/plataforma/clientes/:id/excluir', async (c) => {
    const d = z.object({ confirmacao: z.string().max(200) }).parse(c.corpo);
    await excluirCliente(ctxDe(c).usuarioId!, id(c), d.confirmacao);
    return { status: 204 };
  });

  // ───────────────────────── Marca do cliente ─────────────────────────

  r.get('/api/marca/logo', async (c): Promise<Resposta> => {
    const logo = await comTenant(ctxDe(c), logoDaEmpresa);
    if (!logo) return { status: 404, binario: Buffer.alloc(0), headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=300' } };
    return {
      status: 200, binario: logo.dados,
      headers: {
        'Content-Type': logo.mime, 'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      },
    };
  });

  r.post('/api/marca', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'mudar a aparência do CRM');
    const texto = z.string().trim().max(60).nullable().optional().transform((v) => v || null);
    const d = z.object({
      nome: texto,
      subtitulo: texto,
      cor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Cor inválida.').nullable().optional().transform((v) => v ?? null),
      logo: z.object({ base64: z.string().max(420_000), mime: z.enum(MIMES_LOGO) }).nullable().optional(),
    }).parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => salvarMarca(db, d)) };
  }, { maxBytes: 600 * 1024 });

  // ───────────────────────── Anúncios do Meta (painel) ─────────────────────────

  r.get('/api/integracoes/meta-anuncios', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'ver a conexão com os anúncios do Meta');
    return { corpo: await comTenant(ctx, (db) => obterIntegracaoAnuncios(db, Boolean(o.chaveMestra))) };
  });

  r.post('/api/integracoes/meta-anuncios', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'conectar os anúncios do Meta');
    if (!o.chaveMestra) throw new ErroHttp(503, 'sem_chave', 'O servidor está sem a chave de criptografia (MASTER_KEY_BASE64). Fale com o suporte.');
    const d = z.object({
      conta: z.string().trim().min(5).max(300),
      token: z.string().trim().min(20).max(1000).nullable().optional().transform((v) => v || null),
      usarTokenVendas: z.boolean().default(false),
    }).parse(c.corpo);
    await comTenant(ctx, (db) => salvarIntegracaoAnuncios(db, d, ctx.usuarioId!, o.chaveMestra!));
    return { corpo: await comTenant(ctx, (db) => obterIntegracaoAnuncios(db, true)) };
  });

  r.post('/api/integracoes/meta-anuncios/excluir', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'desconectar os anúncios do Meta');
    await comTenant(ctx, excluirIntegracaoAnuncios);
    return { status: 204 };
  });

  r.get('/api/anuncios', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'ver o painel de anúncios');
    const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
    const de = data.parse(c.url.searchParams.get('de'));
    const ate = data.parse(c.url.searchParams.get('ate'));
    // Análise completa só para a agência (acesso de suporte ou operador da
    // plataforma). O cliente recebe o relatório enxuto. A agência pode pedir
    // ?como=cliente para ver exatamente o que o cliente vê — nunca o contrário.
    const agencia = Boolean(await sessaoDeSuporte(c.sessao!.tokenHash)) || await ehOperador(ctx.usuarioId!);
    const visao = agencia && c.url.searchParams.get('como') !== 'cliente' ? 'agencia' as const : 'cliente' as const;
    return { corpo: await comTenant(ctx, (db) => painelAnuncios(db, de, ate, o.chaveMestra ?? null, o.meta ?? META_PADRAO, ctx.empresaId!, visao)) };
  });

  // ───────────── Relatório semanal de anúncios (só a agência) ─────────────
  // Sai do número de WhatsApp da AGÊNCIA (decisão do Patrick) para o grupo do
  // cliente. A empresa da agência vem da sessão da agência guardada no cookie
  // (dentro de um cliente) ou da própria sessão do operador — nunca do corpo.

  async function contextoDaAgencia(c: Ctx): Promise<ContextoTenant | null> {
    const ctx = ctxDe(c);
    if (await sessaoDeSuporte(c.sessao!.tokenHash)) {
      const guardada = c.cookies[COOKIE_AGENCIA];
      const s = guardada && guardada.length <= 200 ? await validarSessao(guardada) : null;
      return s && (await ehOperador(s.usuarioId)) ? { empresaId: s.empresaId, usuarioId: s.usuarioId } : null;
    }
    return (await ehOperador(ctx.usuarioId!)) ? ctx : null;
  }
  async function exigirAgencia(c: Ctx): Promise<ContextoTenant> {
    const a = await contextoDaAgencia(c);
    if (!a) throw new ErroHttp(403, 'sem_permissao', 'Só a agência gera e envia o relatório semanal.');
    return a;
  }
  async function whatsappDaAgencia(agencia: ContextoTenant) {
    const cfg = provedoresAtuais();
    if (!algumProvedorConfigurado(cfg) || !o.chaveMestra) {
      throw new ErroHttp(409, 'agencia_sem_whatsapp', 'O servidor não tem WhatsApp configurado para enviar.');
    }
    const chave = o.chaveMestra;
    return { cfg, cred: await comTenant(agencia, (db) => instanciaConectada(db, cfg, chave)) };
  }

  r.get('/api/anuncios/relatorio', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'gerar o relatório de anúncios');
    const agencia = await exigirAgencia(c);
    const { de, ate } = await comTenant(ctx, async (db) => ultimos7Dias(await fusoDaEmpresa(db)));
    const base = await comTenant(ctx, async (db) => {
      const p = await painelAnuncios(db, de, ate, o.chaveMestra ?? null, o.meta ?? META_PADRAO, ctx.empresaId!, 'agencia');
      const g = await grupoDoRelatorio(db);
      return { texto: textoRelatorio(p, await nomeDoCliente(db)), grupo: g && { jid: g.jid, nome: g.nome }, ultimoEnvioEm: g?.ultimoEnvioEm ?? null };
    });
    let motivo: string | null = null;
    try { await whatsappDaAgencia(agencia); } catch (e) {
      motivo = e instanceof ErroHttp ? e.message : 'Não deu para conferir o WhatsApp da agência agora.';
    }
    const corpo: RelatorioAnunciosDTO = { ...base, de, ate, envioDisponivel: motivo == null, motivoSemEnvio: motivo };
    return { corpo };
  });

  r.get('/api/anuncios/relatorio/grupos', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'escolher o grupo do relatório');
    const { cfg, cred } = await whatsappDaAgencia(await exigirAgencia(c));
    try {
      const grupos: GrupoWhatsAppDTO[] = (await listarGruposProvedor(cred.provedor, cfg, cred))
        .sort((x, y) => x.nome.localeCompare(y.nome, 'pt-BR'));
      return { corpo: grupos };
    } catch (e) {
      if (e instanceof RecursoNaoSuportado) {
        throw new ErroHttp(422, 'sem_lista_grupos', 'Este provedor de WhatsApp não lista os grupos. Cole o identificador do grupo (termina em @g.us).');
      }
      log.warn('relatorio de anuncios: falha ao listar grupos', { status: (e as { statusCode?: number }).statusCode ?? null });
      throw new ErroHttp(502, 'whatsapp_falhou', 'O servidor do WhatsApp não devolveu a lista de grupos. Tente de novo em instantes.');
    }
  });

  r.post('/api/anuncios/relatorio/grupo', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'escolher o grupo do relatório');
    await exigirAgencia(c);
    const d = z.object({
      jid: z.string().trim().max(80).nullable(),
      nome: z.string().trim().max(200).nullable().optional(),
    }).strict().parse(c.corpo);
    await comTenant(ctx, (db) => salvarGrupoDoRelatorio(db, { jid: d.jid || null, nome: d.nome ?? null }));
    return { status: 204 };
  });

  r.post('/api/anuncios/relatorio/enviar', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'enviar o relatório de anúncios');
    const agencia = await exigirAgencia(c);
    const d = z.object({ texto: z.string().trim().min(1, 'O relatório está vazio.').max(4000, 'O relatório passou de 4.000 caracteres.') }).strict().parse(c.corpo);
    const g = await comTenant(ctx, grupoDoRelatorio);
    if (!g) throw new ErroHttp(422, 'sem_grupo', 'Escolha o grupo do cliente antes de enviar.');
    const { cfg, cred } = await whatsappDaAgencia(agencia);
    try {
      await enviarTextoProvedor(cred.provedor, cfg, cred, { numero: g.jid, texto: d.texto });
    } catch (e) {
      log.warn('relatorio de anuncios: envio falhou', { status: (e as { statusCode?: number }).statusCode ?? null });
      throw new ErroHttp(502, 'envio_falhou', 'O WhatsApp não aceitou o envio. Confira se o número da agência está no grupo e tente de novo.');
    }
    await comTenant(ctx, registrarEnvioDoRelatorio);
    log.info('relatorio de anuncios enviado ao grupo', { empresa: ctx.empresaId });
    return { status: 204 };
  });

  r.post('/api/plataforma/clientes/:id/acessar', async (c) => {
    const ctx = ctxDe(c);
    if (await sessaoDeSuporte(c.sessao!.tokenHash)) {
      throw new ErroHttp(422, 'ja_em_suporte', 'Volte ao painel da agência antes de entrar em outro cliente.');
    }
    const token = await iniciarSessaoSuporte(ctx.usuarioId!, id(c));
    const tokenAgencia = c.cookies['crm_sessao']!;
    return {
      status: 204,
      headers: { 'Set-Cookie': [cookieSessaoSuporte(token, o.cookieSeguro), cookieAgencia(tokenAgencia, o.cookieSeguro)] },
    };
  });

  r.post('/api/plataforma/voltar', async (c) => {
    const agencia = c.cookies[COOKIE_AGENCIA];
    const sessaoAgencia = await validarSessao(agencia);
    if (!agencia || !sessaoAgencia || !(await ehOperador(sessaoAgencia.usuarioId))) {
      throw new ErroHttp(401, 'nao_autenticado', 'Sua sessão da agência expirou. Entre de novo.');
    }
    if (c.sessao && (await sessaoDeSuporte(c.sessao.tokenHash))) await encerrarSessao(c.sessao.tokenHash);
    return { status: 204, headers: { 'Set-Cookie': [cookieSessao(agencia, o.cookieSeguro), cookieAgenciaExpirado(o.cookieSeguro)] } };
  }, { publica: true });

  // ───────────────────────── Equipe (logins) ─────────────────────────
  // Só admin (supervisor não cria logins). A agência faz o mesmo pelo acesso
  // de suporte, em que entra como admin.

  async function exigirSoAdmin(ctx: ContextoTenant): Promise<void> {
    if ((await obterPapel(ctx)) !== 'admin') {
      throw new ErroHttp(403, 'sem_permissao', 'Apenas administradores podem cuidar dos logins da equipe.');
    }
  }
  const papel = z.enum(['admin', 'supervisor', 'atendente']);
  const senha = z.string().min(8, 'A senha precisa de pelo menos 8 caracteres.').max(200);

  r.get('/api/equipe', async (c) => {
    const ctx = ctxDe(c);
    await exigirSoAdmin(ctx);
    return { corpo: await comTenant(ctx, async (db) => ({ membros: await listarEquipe(db, ctx), acessos: await listarAcessosSuporte(db) })) };
  });

  r.post('/api/equipe', async (c) => {
    const ctx = ctxDe(c);
    await exigirSoAdmin(ctx);
    const d = z.object({
      nome: z.string().trim().min(2).max(120), email: z.string().trim().email().max(200), papel, senha,
    }).parse(c.corpo);
    return { status: 201, corpo: await comTenant(ctx, (db) => criarMembro(db, ctx, d)) };
  });

  r.patch('/api/equipe/:id', async (c) => {
    const ctx = ctxDe(c);
    await exigirSoAdmin(ctx);
    const d = z.object({
      nome: z.string().trim().min(2).max(120).optional(), email: z.string().trim().email().max(200).optional(),
      papel: papel.optional(), ativo: z.boolean().optional(),
    }).parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => atualizarMembro(db, ctx, id(c), d)) };
  });

  r.post('/api/equipe/:id/senha', async (c) => {
    const ctx = ctxDe(c);
    await exigirSoAdmin(ctx);
    const d = z.object({ senha }).parse(c.corpo);
    await comTenant(ctx, (db) => definirSenha(db, id(c), d.senha));
    return { status: 204 };
  });

  // ───────────────────────── Cadastros de apoio ─────────────────────────

  r.get('/api/usuarios', async (c) => ({ corpo: await comTenant(ctxDe(c), listarUsuarios) }));
  r.get('/api/funil', async (c) => ({ corpo: await comTenant(ctxDe(c), pipelinePadrao) }));

  // ───────────────────────── Funis e etapas ─────────────────────────
  // Ler: todos. Criar, renomear, reordenar e apagar: só administração/supervisão.

  r.get('/api/funis', async (c) => ({ corpo: await comTenant(ctxDe(c), listarFunis) }));

  const nomeFunil = z.string().trim().min(1, 'Dê um nome ao funil.').max(80);
  const nomeEtapa = z.string().trim().min(1, 'Dê um nome à etapa.').max(60);
  const destino = z.object({ destinoEtapaId: uuid.nullable().optional() }).strict();

  r.post('/api/funis', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'criar funis');
    const d = z.object({ nome: nomeFunil, etapas: z.array(nomeEtapa).min(1).max(30).optional() }).strict().parse(c.corpo);
    return { status: 201, corpo: await comTenant(ctx, (db) => criarFunil(db, d)) };
  });

  r.patch('/api/funis/:id', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'editar funis');
    const d = z.object({ nome: nomeFunil.optional(), principal: z.boolean().optional() }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => atualizarFunil(db, id(c), d)) };
  });

  r.post('/api/funis/:id/excluir', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'apagar funis');
    const d = destino.parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => excluirFunil(db, id(c), d.destinoEtapaId ?? null)) };
  });

  r.post('/api/funis/:id/etapas', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'criar etapas');
    const d = z.object({ nome: nomeEtapa }).strict().parse(c.corpo);
    return { status: 201, corpo: await comTenant(ctx, (db) => criarEtapa(db, id(c), d.nome)) };
  });

  r.post('/api/funis/:id/ordem', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'reordenar etapas');
    const d = z.object({ etapaIds: z.array(uuid).min(1).max(30) }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => reordenarEtapas(db, id(c), d.etapaIds)) };
  });

  r.patch('/api/etapas/:id', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'editar etapas');
    const d = z.object({ nome: nomeEtapa.optional(), cor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Cor inválida.').optional() }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => atualizarEtapa(db, id(c), d)) };
  });

  r.post('/api/etapas/:id/excluir', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'apagar etapas');
    const d = destino.parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => excluirEtapa(db, id(c), d.destinoEtapaId ?? null)) };
  });

  // ───────────────────────── Conversas ─────────────────────────

  r.get('/api/conversas', async (c) => {
    const ctx = ctxDe(c);
    const aba = z.enum(['nao_respondidas', 'minhas', 'todas']).catch('todas').parse(c.url.searchParams.get('aba')) as Aba;
    const busca = c.url.searchParams.get('busca')?.slice(0, 100) ?? '';
    return { corpo: await comTenant(ctx, (db) => listarConversas(db, { aba, usuarioId: ctx.usuarioId, busca })) };
  });

  r.get('/api/conversas/:id', async (c) => ({ corpo: await comTenant(ctxDe(c), (db) => obterConversa(db, id(c))) }));

  r.patch('/api/conversas/:id', async (c) => {
    const ctx = ctxDe(c);
    const d = z.object({
      responsavelId: uuid.nullable().optional(),
      status: z.enum(['aberta', 'fechada']).optional(),
      lida: z.boolean().optional(),
    }).strict().parse(c.corpo);

    // Atendente só pode atribuir conversa para si próprio
    if (d.responsavelId !== undefined) {
      const papel = await obterPapel(ctx);
      if (papel === 'atendente' && d.responsavelId !== null && d.responsavelId !== ctx.usuarioId) {
        throw new ErroHttp(403, 'sem_permissao', 'Atendentes só podem assumir conversas para si.');
      }
    }

    return { corpo: await comTenant(ctx, (db) => atualizarConversa(db, id(c), d)) };
  });

  r.post('/api/conversas/:id/mensagens', async (c) => {
    const ctx = ctxDe(c);
    const d = z.object({ texto: z.string().trim().min(1, 'Escreva a mensagem.').max(4000), notaInterna: z.boolean() }).strict().parse(c.corpo);
    const envioRealHabilitado = Boolean(algumProvedorConfigurado(provedoresAtuais()) && o.chaveMestra);
    const resultado = await comTenant(ctx, (db) => registrarMensagem(db, id(c), d, ctx.usuarioId!, { envioRealHabilitado }));
    // Fora da transação: a linha pendente já está commitada quando o worker a busca.
    if (resultado.enfileirada) cutucarEnvio();
    return { status: 201, corpo: resultado.mensagem };
  });

  // Envio de arquivo/áudio: o arquivo vem em base64 dentro do JSON (mantém a
  // proteção CSRF de "só JSON"). Teto: 16 MB de arquivo.
  r.post('/api/conversas/:id/midia', async (c) => {
    const ctx = ctxDe(c);
    const d = z.object({
      // O teto real é conferido nos bytes (413) e no limite de corpo desta rota.
      base64: z.string().min(1),
      mime: z.string().max(120),
      nome: z.string().trim().max(200).nullable().optional(),
      legenda: z.string().trim().max(1000).nullable().optional(),
      voz: z.boolean().optional(),
      duracaoS: z.number().int().min(0).max(36000).nullable().optional(),
    }).strict().parse(c.corpo);
    const mime = mimeBase(d.mime) ?? 'application/octet-stream';
    const dados = Buffer.from(d.base64, 'base64');
    if (dados.length === 0) throw new ErroHttp(400, 'arquivo_vazio', 'O arquivo está vazio.');
    if (dados.length > LIMITE_ENVIO_BYTES) throw new ErroHttp(413, 'arquivo_grande', 'Arquivo grande demais (máximo 16 MB).');
    const tipo = tipoDeEnvio(mime, d.voz === true);
    const envioRealHabilitado = Boolean(algumProvedorConfigurado(provedoresAtuais()) && o.chaveMestra);
    const resultado = await comTenant(ctx, (db) => registrarMensagem(db, id(c), {
      texto: tipo === 'audio' ? null : (d.legenda || null),
      notaInterna: false,
      midia: { tipo, mime, nome: d.nome || null, dados, duracaoS: d.duracaoS ?? null },
    }, ctx.usuarioId!, { envioRealHabilitado }));
    if (resultado.enfileirada) cutucarEnvio();
    return { status: 201, corpo: resultado.mensagem };
  }, { maxBytes: 23 * 1024 * 1024 });

  // Arquivo de uma mensagem, buscado na hora no provedor (cópia temporária de 24 h).
  r.get('/api/mensagens/:id/midia', async (c) => {
    const a = await arquivoDaMensagem(ctxDe(c), id(c), provedoresAtuais(), o.chaveMestra);
    return respostaArquivo(a, c.url.searchParams.get('baixar') === '1', 'private, max-age=86400');
  });

  r.get('/api/mensagens/:id/miniatura', async (c) => {
    const mini = await miniaturaDaMensagem(ctxDe(c), id(c));
    return respostaArquivo({ dados: mini, mime: 'image/jpeg', nome: 'miniatura.jpg' }, false, 'private, max-age=604800');
  });

  // ───────────────────────── Contatos ─────────────────────────

  r.get('/api/contatos/:id/foto', async (c) => {
    try {
      const a = await fotoDoContato(ctxDe(c), id(c), provedoresAtuais(), o.chaveMestra, { buscarFoto: o.buscarFoto });
      return respostaArquivo(a, false, 'private, max-age=86400');
    } catch (e) {
      // Sem foto: 404 com cache curto, para a lista não perguntar de novo a cada atualização.
      if (e instanceof ErroHttp && e.status === 404) {
        return { status: 404, binario: Buffer.alloc(0), headers: { 'Cache-Control': 'private, max-age=3600', 'Content-Type': 'image/jpeg' } };
      }
      throw e;
    }
  });

  const camposContato = {
    nome: z.string().trim().max(200).nullable().optional(),
    email: z.string().trim().max(200).email('E-mail inválido.').nullable().optional().or(z.literal('').transform(() => null)),
    observacoes: textoOpcional,
    fonte: z.string().trim().max(60, 'Use no máximo 60 caracteres.').nullable().optional(),
  };

  r.get('/api/contatos', async (c) => ({
    corpo: await comTenant(ctxDe(c), (db) => listarContatos(db, c.url.searchParams.get('busca')?.slice(0, 100), 200,
      c.url.searchParams.get('etiqueta') ? uuid.parse(c.url.searchParams.get('etiqueta')) : null)),
  }));

  // Nova conversa com qualquer número, inclusive quem nunca mandou mensagem.
  // Telefone que já é contato reaproveita o contato (e a conversa, se houver).
  r.post('/api/conversas/nova', async (c) => {
    const ctx = ctxDe(c);
    const d = z.object({
      telefone: z.string().min(1, 'Informe o telefone.').max(40),
      nome: z.string().trim().max(200).optional(),
    }).strict().parse(c.corpo);
    const tel = exigirTelefone(d.telefone);
    return {
      status: 201,
      corpo: await comTenant(ctx, async (db) => {
        const existente = await db.query<{ id: string }>('SELECT id FROM contato WHERE telefone_e164 = $1', [tel]);
        const contatoId = existente.rows[0]?.id ?? (await criarContato(db, { nome: d.nome || null, telefone: tel })).id;
        return { contatoId, conversaId: await abrirConversaDoContato(db, contatoId, ctx.usuarioId ?? null), contatoNovo: !existente.rows[0] };
      }),
    };
  });

  r.post('/api/contatos', async (c) => {
    const d = z.object({ ...camposContato, telefone: z.string().min(1, 'Informe o telefone.').max(40) }).strict().parse(c.corpo);
    return { status: 201, corpo: await comTenant(ctxDe(c), (db) => criarContato(db, d)) };
  });

  r.get('/api/contatos/:id', async (c) => ({ corpo: await comTenant(ctxDe(c), (db) => obterContato(db, id(c))) }));

  r.patch('/api/contatos/:id', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'editar contatos');
    const d = z.object({ ...camposContato, telefone: z.string().min(1).max(40).optional() }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => atualizarContato(db, id(c), d)) };
  });

  // Ações em massa: só administração/supervisão (o atendente não edita contatos).
  const listaIds = z.array(uuid).min(1, 'Selecione ao menos um contato.').max(1000, 'Selecione no máximo 1000 contatos por vez.');

  r.post('/api/contatos/excluir', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'apagar contatos');
    const d = z.object({ ids: listaIds }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => excluirContatos(db, [...new Set(d.ids)])) };
  });

  r.post('/api/contatos/mover-etapa', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'mover contatos de etapa');
    const d = z.object({ ids: listaIds, etapaId: uuid }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => moverContatosParaEtapa(db, [...new Set(d.ids)], d.etapaId, ctx.usuarioId ?? null)) };
  });

  r.post('/api/contatos/exportar', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'exportar contatos');
    const d = z.object({ ids: listaIds.optional(), busca: z.string().max(100).optional(), etiquetaId: uuid.optional() }).strict().parse(c.corpo);
    const csv = await comTenant(ctx, (db) => exportarContatos(db, d));
    const hoje = new Date().toISOString().slice(0, 10);
    return {
      binario: Buffer.from(csv, 'utf8'),
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': disposicao('attachment', `contatos-${hoje}.csv`),
        'Cache-Control': 'no-store',
      },
    };
  });

  r.post('/api/contatos/importar', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'importar contatos');
    const d = z.object({ csv: z.string().min(1, 'Arquivo vazio.') }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => importarContatos(db, d.csv)) };
  }, { maxBytes: 8 * 1024 * 1024 });

  r.post('/api/contatos/:id/conversa', async (c) => ({
    corpo: { conversaId: await comTenant(ctxDe(c), (db) => abrirConversaDoContato(db, id(c), ctxDe(c).usuarioId ?? null)) },
  }));

  // ───────────────────────── Atividades (próxima ação) ─────────────────────────
  // Todos veem a agenda. Atendente cria atividade só para si e só altera as dele.

  const tipoAtividade = z.enum(['retorno', 'ligacao', 'reuniao', 'consulta', 'visita', 'proposta', 'tarefa']);
  const momento = z.string().datetime({ offset: true, message: 'Data e hora inválidas.' });
  const duracao = z.number().int().min(5).max(1440).nullable().optional();

  async function exigirDonoDaAtividade(ctx: ReturnType<typeof ctxDe>, idAtividade: string) {
    if ((await obterPapel(ctx)) !== 'atendente') return;
    const resp = await comTenant(ctx, (db) => responsavelDaAtividade(db, idAtividade));
    if (resp && resp !== ctx.usuarioId) {
      throw new ErroHttp(403, 'sem_permissao', 'Atendentes só alteram as próprias atividades.');
    }
  }

  r.get('/api/atividades', async (c) => {
    const ctx = ctxDe(c);
    const q = c.url.searchParams;
    const periodo = z.enum(['atrasadas', 'hoje', 'proximas', 'pendentes', 'concluidas']).optional()
      .parse(q.get('periodo') ?? undefined) as PeriodoAgenda | undefined;
    const resp = q.get('responsavel');
    return {
      corpo: await comTenant(ctx, (db) => listarAtividades(db, {
        contatoId: q.get('contato') ? uuid.parse(q.get('contato')) : undefined,
        oportunidadeId: q.get('oportunidade') ? uuid.parse(q.get('oportunidade')) : undefined,
        responsavelId: resp === 'eu' ? (ctx.usuarioId ?? undefined) : resp && resp !== 'todos' ? uuid.parse(resp) : undefined,
        periodo,
      })),
    };
  });

  // ───────────────────────── Mensagem agendada e envio em massa ─────────────────────────

  const momentoEnvio = z.string().datetime({ offset: true, message: 'Data e hora inválidas.' });

  r.get('/api/conversas/:id/agendadas', async (c) => ({
    corpo: await comTenant(ctxDe(c), (db) => listarAgendadas(db, id(c))),
  }));

  r.post('/api/conversas/:id/agendar', async (c) => {
    const ctx = ctxDe(c);
    const d = z.object({ texto: z.string().trim().min(1, 'Escreva a mensagem.').max(4000), enviarEm: momentoEnvio }).strict().parse(c.corpo);
    return { status: 201, corpo: await comTenant(ctx, (db) => agendarMensagem(db, id(c), d.texto, new Date(d.enviarEm), ctx.usuarioId!)) };
  });

  r.post('/api/agendadas/:id/cancelar', async (c) => {
    const ctx = ctxDe(c);
    const podeTodas = (await obterPapel(ctx)) !== 'atendente';
    await comTenant(ctx, (db) => cancelarAgendada(db, id(c), ctx.usuarioId!, podeTodas));
    return { status: 204 };
  });

  // Envio em massa: só administração/supervisão (decisão de ritmo do Patrick: 10/min).
  r.get('/api/campanhas', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'ver os envios em massa');
    return { corpo: await comTenant(ctx, listarCampanhas) };
  });

  r.post('/api/campanhas', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'fazer envio em massa');
    const d = z.object({
      nome: z.string().trim().min(1, 'Dê um nome ao envio.').max(80),
      texto: z.string().trim().min(1, 'Escreva a mensagem.').max(4000),
      contatos: z.array(uuid).min(1, 'Escolha ao menos um contato.').max(MAX_DESTINATARIOS, `No máximo ${MAX_DESTINATARIOS} contatos por envio.`),
      inicioEm: momentoEnvio.nullable().optional(),
    }).strict().parse(c.corpo);
    return {
      status: 201,
      corpo: await comTenant(ctx, (db) => criarCampanha(db,
        { nome: d.nome, texto: d.texto, contatoIds: d.contatos, inicioEm: d.inicioEm ? new Date(d.inicioEm) : null }, ctx.usuarioId!)),
    };
  });

  r.post('/api/campanhas/:id/cancelar', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'cancelar envio em massa');
    await comTenant(ctx, (db) => cancelarCampanha(db, id(c)));
    return { status: 204 };
  });

  // ───────────────────────── Avisar vendas ao Meta (Conversions API) ─────────────────────────

  r.get('/api/integracoes/meta', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'ver a integração com o Meta');
    return { corpo: await comTenant(ctx, (db) => obterIntegracaoMeta(db, Boolean(o.chaveMestra))) };
  });

  r.post('/api/integracoes/meta', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'configurar a integração com o Meta');
    if (!o.chaveMestra) throw new ErroHttp(500, 'configuracao_ausente', 'MASTER_KEY_BASE64 não configurada no servidor.');
    const d = z.object({
      datasetId: z.string().trim().regex(/^[0-9]{5,25}$/, 'O ID do conjunto de dados tem só números.'),
      token: z.string().trim().min(20, 'Token muito curto.').max(1000).nullable().optional(),
      ativa: z.boolean(),
    }).strict().parse(c.corpo);
    await comTenant(ctx, (db) => salvarIntegracaoMeta(db, { datasetId: d.datasetId, token: d.token ?? null, ativa: d.ativa }, ctx.usuarioId!, o.chaveMestra!));
    return { corpo: await comTenant(ctx, (db) => obterIntegracaoMeta(db, true)) };
  });

  r.post('/api/integracoes/meta/excluir', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'remover a integração com o Meta');
    await comTenant(ctx, excluirIntegracaoMeta);
    return { status: 204 };
  });

  r.post('/api/integracoes/meta/teste', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'testar a integração com o Meta');
    if (!o.chaveMestra) throw new ErroHttp(500, 'configuracao_ausente', 'MASTER_KEY_BASE64 não configurada no servidor.');
    const d = z.object({ codigoTeste: z.string().trim().regex(/^[A-Za-z0-9]{3,40}$/, 'Código de teste inválido.') }).strict().parse(c.corpo);
    await comTenant(ctx, (db) => enviarTesteMeta(db, d.codigoTeste, o.chaveMestra!, o.meta ?? META_PADRAO));
    return { status: 204 };
  });

  r.post('/api/integracoes/meta/entregas/:id/reenviar', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'reenviar venda ao Meta');
    await comTenant(ctx, (db) => reenviarEntrega(db, id(c)));
    return { status: 204 };
  });

  // Regras: evento do Meta por etapa do funil / ganho / perdido.
  const regraMeta = z.object({
    nomeEvento: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_]{1,39}$/,
      'Nome do evento: só letras, números e _, começando por letra (ex.: LeadDesqualificado).'),
    gatilho: z.enum(['etapa', 'ganho', 'perdido']),
    etapaId: uuid.nullable(),
    valorModo: z.enum(['nenhum', 'fixo', 'oportunidade']),
    valorCents: centavos,
    ativa: z.boolean(),
  }).strict();

  r.get('/api/integracoes/meta/regras', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'ver os eventos do Meta');
    return { corpo: await comTenant(ctx, listarRegrasMeta) };
  });
  r.post('/api/integracoes/meta/regras', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'cadastrar eventos do Meta');
    const d = regraMeta.parse(c.corpo);
    return { status: 201, corpo: await comTenant(ctx, (db) => criarRegraMeta(db, d)) };
  });
  r.patch('/api/integracoes/meta/regras/:id', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'editar eventos do Meta');
    const d = regraMeta.parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => atualizarRegraMeta(db, id(c), d)) };
  });
  r.post('/api/integracoes/meta/regras/:id/excluir', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'apagar eventos do Meta');
    await comTenant(ctx, (db) => excluirRegraMeta(db, id(c)));
    return { status: 204 };
  });

  // Distribuição automática de leads: só administração/supervisão configura.
  r.get('/api/distribuicao', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'configurar a distribuição de leads');
    return { corpo: await comTenant(ctx, obterDistribuicao) };
  });

  r.patch('/api/distribuicao', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'configurar a distribuição de leads');
    const d = z.object({ ativa: z.boolean() }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => ligarDistribuicao(db, d.ativa)) };
  });

  r.patch('/api/distribuicao/usuarios/:id', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'configurar a distribuição de leads');
    const d = z.object({ recebeLeads: z.boolean() }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => definirRecebeLeads(db, id(c), d.recebeLeads)) };
  });

  // Painel de resultados: tem valores financeiros, então só administração/supervisão (F-05).
  // ───────────────────────── Google Agenda (cada pessoa, a própria conta) ─────────────────────────

  r.get('/api/google-agenda', async (c) => {
    const ctx = ctxDe(c);
    return { corpo: await comTenant(ctx, (db) => statusGoogleAgenda(db, ctx.usuarioId!, o.google ?? null)) };
  });
  r.post('/api/google-agenda/conectar', async (c) => {
    const ctx = ctxDe(c);
    const { cfg } = exigirGoogle(o.google, o.chaveMestra);
    return { corpo: { url: await comTenant(ctx, (db) => iniciarConexao(db, ctx.usuarioId!, cfg)) } };
  });
  r.post('/api/google-agenda/desconectar', async (c) => {
    const ctx = ctxDe(c);
    await comTenant(ctx, (db) => desconectarGoogle(db, ctx.usuarioId!, o.google ?? null, o.chaveMestra ?? null));
    return { status: 204 };
  });
  // Volta do Google. Chega sem cookie (SameSite=Strict): quem conectou vem do
  // código de uso único. Responde com uma página que leva de volta ao CRM —
  // essa navegação nasce no próprio CRM, então o cookie volta a valer.
  r.get('/api/google-agenda/retorno', async (c): Promise<Resposta> => {
    const q = c.url.searchParams;
    let resultado: string = 'falhou';
    if (o.google && o.chaveMestra) {
      resultado = await concluirConexao({ code: q.get('code'), state: q.get('state'), error: q.get('error') }, o.google, o.chaveMestra);
    }
    const destino = `/configuracoes?google=${resultado}#google-agenda`;
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${destino}">`
      + `<title>Google Agenda</title></head><body style="font-family:system-ui;padding:32px">`
      + `<p>Voltando ao CRM… <a href="${destino}">Clique aqui se não voltar sozinho.</a></p></body></html>`;
    return {
      status: 200, binario: Buffer.from(html, 'utf8'),
      headers: {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
        // Sem "sandbox": página sandbox tem origem opaca e a volta seria tratada como vinda de fora (sem cookie).
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      },
    };
  }, { publica: true });

  // ───────────────────────── Automações de mensagem ─────────────────────────

  r.get('/api/automacoes', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'ver as automações');
    return { corpo: await comTenant(ctx, listarAutomacoes) };
  });
  r.post('/api/automacoes', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'criar automações');
    const d = corpoAutomacao.parse(c.corpo);
    return { status: 201, corpo: await comTenant(ctx, (db) => criarAutomacao(db, d, ctx.usuarioId!)) };
  });
  r.patch('/api/automacoes/:id', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'editar automações');
    const d = corpoAutomacao.parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => atualizarAutomacao(db, id(c), d)) };
  });
  r.post('/api/automacoes/:id/ligar', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'ligar ou desligar automações');
    const d = z.object({ ativa: z.boolean() }).parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => ligarAutomacao(db, id(c), d.ativa)) };
  });
  r.post('/api/automacoes/:id/excluir', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'apagar automações');
    await comTenant(ctx, (db) => excluirAutomacao(db, id(c)));
    return { status: 204 };
  });
  r.get('/api/automacoes/:id/execucoes', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'ver as automações');
    return { corpo: await comTenant(ctx, (db) => listarExecucoes(db, id(c))) };
  });

  r.get('/api/resultados', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'ver o painel de resultados');
    const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida.');
    const q = c.url.searchParams;
    const de = data.parse(q.get('de'));
    const ate = data.parse(q.get('ate'));
    const funil = q.get('funil') ? uuid.parse(q.get('funil')) : null;
    return { corpo: await comTenant(ctx, (db) => resultados(db, de, ate, funil)) };
  });

  r.get('/api/atividades/resumo', async (c) => {
    const ctx = ctxDe(c);
    const todos = c.url.searchParams.get('responsavel') === 'todos';
    return { corpo: await comTenant(ctx, (db) => resumoAgenda(db, todos ? null : (ctx.usuarioId ?? null))) };
  });

  r.post('/api/atividades', async (c) => {
    const ctx = ctxDe(c);
    const d = z.object({
      contatoId: uuid,
      oportunidadeId: uuid.nullable().optional(),
      tipo: tipoAtividade,
      titulo: z.string().trim().max(200).nullable().optional(),
      observacoes: z.string().max(5000).nullable().optional(),
      responsavelId: uuid.nullable().optional(),
      venceEm: momento,
      duracaoMin: duracao,
    }).strict().parse(c.corpo);
    const papel = await obterPapel(ctx);
    if (papel === 'atendente' && d.responsavelId && d.responsavelId !== ctx.usuarioId) {
      throw new ErroHttp(403, 'sem_permissao', 'Atendentes só criam atividades para si mesmos.');
    }
    const responsavelId = d.responsavelId === undefined || papel === 'atendente' ? (ctx.usuarioId ?? null) : d.responsavelId;
    return { status: 201, corpo: await comTenant(ctx, (db) => criarAtividade(db, { ...d, responsavelId })) };
  });

  r.patch('/api/atividades/:id', async (c) => {
    const ctx = ctxDe(c);
    const d = z.object({
      tipo: tipoAtividade.optional(),
      titulo: z.string().trim().max(200).nullable().optional(),
      observacoes: z.string().max(5000).nullable().optional(),
      responsavelId: uuid.nullable().optional(),
      venceEm: momento.optional(),
      duracaoMin: duracao,
      estado: z.enum(['pendente', 'concluida', 'cancelada']).optional(),
      situacao: z.enum(['confirmado', 'realizado', 'cancelado', 'nao_compareceu']).nullable().optional(),
    }).strict().parse(c.corpo);
    await exigirDonoDaAtividade(ctx, id(c));
    if (d.responsavelId !== undefined && d.responsavelId !== ctx.usuarioId && (await obterPapel(ctx)) === 'atendente') {
      throw new ErroHttp(403, 'sem_permissao', 'Atendentes não passam atividades para outra pessoa.');
    }
    return { corpo: await comTenant(ctx, (db) => atualizarAtividade(db, id(c), d)) };
  });

  r.post('/api/atividades/:id/excluir', async (c) => {
    const ctx = ctxDe(c);
    await exigirDonoDaAtividade(ctx, id(c));
    await comTenant(ctx, (db) => excluirAtividade(db, id(c)));
    return { status: 204 };
  });

  // ───────────────────────── Etiquetas e campos personalizados ─────────────────────────
  // Criar/renomear/apagar etiquetas e campos: admin/supervisor.
  // Pôr/tirar etiqueta de um contato: todos (é marcação de trabalho).
  // Preencher campo personalizado: quem edita contato (admin/supervisor, F-05).

  r.get('/api/etiquetas', async (c) => ({ corpo: await comTenant(ctxDe(c), (db) => listarEtiquetas(db)) }));

  const corEtiqueta = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Cor inválida.');
  r.post('/api/etiquetas', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'criar etiquetas');
    const d = z.object({ nome: z.string().trim().min(1, 'Informe o nome.').max(40), cor: corEtiqueta.optional() }).strict().parse(c.corpo);
    return { status: 201, corpo: await comTenant(ctx, (db) => criarEtiqueta(db, d)) };
  });

  r.patch('/api/etiquetas/:id', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'alterar etiquetas');
    const d = z.object({ nome: z.string().trim().min(1).max(40).optional(), cor: corEtiqueta.optional() }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => atualizarEtiqueta(db, id(c), d)) };
  });

  r.post('/api/etiquetas/:id/excluir', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'apagar etiquetas');
    await comTenant(ctx, (db) => excluirEtiqueta(db, id(c)));
    return { status: 204 };
  });

  r.post('/api/contatos/:id/etiquetas', async (c) => {
    const d = z.object({ etiquetas: z.array(uuid).max(50) }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctxDe(c), (db) => definirEtiquetasContato(db, id(c), d.etiquetas)) };
  });

  r.post('/api/contatos/etiquetar', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'etiquetar contatos em massa');
    const d = z.object({ ids: listaIds, etiquetaId: uuid, remover: z.boolean().optional() }).strict().parse(c.corpo);
    const n = await comTenant(ctx, (db) => etiquetarEmMassa(db, d.etiquetaId, d.ids, d.remover ?? false));
    return { corpo: { alterados: n } };
  });

  r.get('/api/campos', async (c) => ({ corpo: await comTenant(ctxDe(c), (db) => listarCampos(db)) }));

  r.post('/api/campos', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'criar campos personalizados');
    const d = z.object({
      nome: z.string().trim().min(1, 'Informe o nome.').max(60),
      tipo: z.enum(['texto', 'numero', 'moeda', 'data', 'selecao', 'sim_nao']),
      opcoes: z.array(z.string().max(80)).max(50).optional(),
    }).strict().parse(c.corpo);
    return { status: 201, corpo: await comTenant(ctx, (db) => criarCampo(db, d)) };
  });

  r.patch('/api/campos/:id', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'alterar campos personalizados');
    const d = z.object({
      nome: z.string().trim().min(1).max(60).optional(),
      opcoes: z.array(z.string().max(80)).max(50).optional(),
      ordem: z.number().int().min(0).max(10000).optional(),
    }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => atualizarCampo(db, id(c), d)) };
  });

  r.post('/api/campos/:id/excluir', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'apagar campos personalizados');
    await comTenant(ctx, (db) => excluirCampo(db, id(c)));
    return { status: 204 };
  });

  r.post('/api/contatos/:id/campos', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'editar contatos');
    const d = z.object({ valores: z.record(z.string().uuid(), z.union([z.string().max(1000), z.number(), z.boolean(), z.null()])) })
      .strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => salvarCamposContato(db, id(c), d.valores)) };
  });

  // ───────────────────────── Respostas rápidas ─────────────────────────
  // Todos usam; só admin/supervisor criam, editam e apagam.

  r.get('/api/respostas-rapidas', async (c) => ({ corpo: await comTenant(ctxDe(c), (db) => listarRespostas(db)) }));

  const camposResposta = {
    atalho: z.string().trim().min(1, 'Informe o atalho.').max(60),
    titulo: z.string().trim().min(1, 'Informe o título.').max(80),
    texto: z.string().trim().min(1, 'Escreva a mensagem.').max(4000),
  };

  r.post('/api/respostas-rapidas', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'gerenciar respostas rápidas');
    const d = z.object(camposResposta).strict().parse(c.corpo);
    return { status: 201, corpo: await comTenant(ctx, (db) => criarResposta(db, d)) };
  });

  r.patch('/api/respostas-rapidas/:id', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'gerenciar respostas rápidas');
    const d = z.object({
      atalho: camposResposta.atalho.optional(), titulo: camposResposta.titulo.optional(), texto: camposResposta.texto.optional(),
    }).strict().parse(c.corpo);
    return { corpo: await comTenant(ctx, (db) => atualizarResposta(db, id(c), d)) };
  });

  r.post('/api/respostas-rapidas/:id/excluir', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'gerenciar respostas rápidas');
    await comTenant(ctx, (db) => excluirResposta(db, id(c)));
    return { status: 204 };
  });

  // ───────────────────────── Oportunidades e Kanban ─────────────────────────

  r.get('/api/kanban', async (c) => {
    const funil = c.url.searchParams.get('funil');
    const funilId = funil ? uuid.parse(funil) : null;
    const etq = c.url.searchParams.get('etiqueta');
    return { corpo: await comTenant(ctxDe(c), (db) => kanban(db, funilId, etq ? uuid.parse(etq) : null)) };
  });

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
    const ctx = ctxDe(c);
    const papel = await obterPapel(ctx);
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

    if (papel === 'atendente') {
      // Atendente não pode alterar valores financeiros nem status comercial
      const camposRestritos = ['statusComercial', 'valorEstimadoCents', 'valorPropostaCents',
        'valorFechadoCents', 'valorRecebidoCents', 'dataPrevistaFechamento', 'dataVenda', 'motivoPerdaId'] as const;
      for (const campo of camposRestritos) {
        if (d[campo] !== undefined) {
          throw new ErroHttp(403, 'sem_permissao', 'Atendentes não podem alterar valores financeiros ou status comercial.');
        }
      }
      // Atendente só edita oportunidades atribuídas a ele
      const dono = await comTenant(ctx, async (db) => {
        const r = await db.query<{ responsavel_id: string | null }>('SELECT responsavel_id FROM oportunidade WHERE id = $1', [id(c)]);
        return r.rows[0]?.responsavel_id;
      });
      if (dono !== ctx.usuarioId) {
        throw new ErroHttp(403, 'sem_permissao', 'Atendentes só podem editar suas próprias oportunidades.');
      }
    }

    return { corpo: await comTenant(ctx, (db) => atualizarOportunidade(db, id(c), d)) };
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
      etapaId: uuid.nullable().optional(),
    }).strict().parse(c.corpo);
    return {
      status: 201,
      corpo: await comTenant(ctx, async (db) => {
        const contato = await criarContato(db, { nome: d.nome, telefone: d.telefone, email: d.email ?? null, origem: 'lead_manual' });
        const conversaId = await abrirConversaDoContato(db, contato.id, ctx.usuarioId ?? null);
        const op = await criarOportunidade(db, {
          contatoId: contato.id,
          conversaId,
          titulo: d.titulo || `Lead — ${d.nome}`,
          etapaId: d.etapaId ?? null,
          responsavelId: ctx.usuarioId,
          valorEstimadoCents: d.valorEstimadoCents ?? null,
        });
        return { contato, conversaId, oportunidade: op };
      }),
    };
  });

  // ───────────────────────── Instâncias WhatsApp ─────────────────────────

  r.get('/api/instancias', async (c) => ({
    corpo: await comTenant(ctxDe(c), listarInstancias),
  }));

  r.post('/api/instancias', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'cadastrar instâncias');
    if (!o.chaveMestra) throw new ErroHttp(500, 'configuracao_ausente', 'MASTER_KEY_BASE64 não configurada no servidor.');
    const baseUrl = o.baseUrl;
    if (!baseUrl) throw new ErroHttp(500, 'configuracao_ausente', 'BASE_URL não configurada no servidor.');

    const d = z.object({
      nome: z.string().trim().min(1, 'Informe o nome da instância.').max(200),
      provedorInstanciaId: z.string().trim().min(1, 'Informe o ID da instância na Uazapi.').max(200),
      token: z.string().min(1, 'Informe o token da instância.').max(500),
      numero: z.string().max(40).nullable().optional(),
    }).strict().parse(c.corpo);
    return {
      status: 201,
      corpo: await comTenant(ctx, (db) => cadastrarInstancia(db, d, baseUrl, o.chaveMestra!)),
    };
  });

  r.post('/api/instancias/:id/desativar', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'desativar instâncias');
    return {
      corpo: await comTenant(ctx, (db) => removerInstancia(db, id(c))),
      status: 204,
    };
  });

  // ───────────────────────── WhatsApp Self-Service ─────────────────────────

  /** Helper para exigir ao menos um provedor de WhatsApp, a chave mestra e a URL base. */
  function exigirProvedores(): { cfg: ConfigProvedores; chaveMestra: Buffer; baseUrl: string } {
    const cfg = provedoresAtuais();
    if (!algumProvedorConfigurado(cfg)) {
      throw new ErroHttp(500, 'configuracao_ausente', 'Nenhum provedor de WhatsApp configurado (UAZAPI_SERVER_URL, EVOLUTION_GO_SERVER_URL ou EVOLUTION_API_SERVER_URL).');
    }
    if (!o.chaveMestra) throw new ErroHttp(500, 'configuracao_ausente', 'MASTER_KEY_BASE64 não configurada no servidor.');
    if (!o.baseUrl) throw new ErroHttp(500, 'configuracao_ausente', 'BASE_URL não configurada no servidor.');
    return { cfg, chaveMestra: o.chaveMestra, baseUrl: o.baseUrl };
  }

  r.post('/api/whatsapp/conectar', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'conectar o WhatsApp');
    const { cfg, chaveMestra, baseUrl } = exigirProvedores();

    const d = z.object({
      nome: z.string().trim().min(1, 'Informe o nome da instância.').max(200),
    }).strict().parse(c.corpo);

    return {
      status: 201,
      corpo: await comTenant(ctx, (db) => conectarWhatsApp(db, d, cfg, baseUrl, chaveMestra)),
    };
  });

  r.get('/api/whatsapp/status', async (c) => {
    const ctx = ctxDe(c);
    const cfg = provedoresAtuais();
    return {
      corpo: await comTenant(ctx, (db) => statusWhatsApp(db, cfg, o.chaveMestra)),
    };
  });

  r.get('/api/whatsapp/qrcode', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'conectar o WhatsApp');
    const { cfg, chaveMestra } = exigirProvedores();
    return { corpo: await comTenant(ctx, (db) => qrcodeWhatsApp(db, cfg, chaveMestra)) };
  });

  r.post('/api/whatsapp/reconectar', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'reconectar o WhatsApp');
    const { cfg, chaveMestra } = exigirProvedores();

    return {
      corpo: await comTenant(ctx, (db) => reconectarWhatsApp(db, cfg, chaveMestra)),
    };
  });

  r.post('/api/whatsapp/desconectar', async (c) => {
    const ctx = ctxDe(c);
    exigirAdmin(await obterPapel(ctx), 'desconectar o WhatsApp');
    const { cfg, chaveMestra } = exigirProvedores();

    return {
      status: 204,
      corpo: await comTenant(ctx, (db) => desconectarWhatsApp(db, cfg, chaveMestra)),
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
