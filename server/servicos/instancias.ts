/**
 * Serviço de instâncias WhatsApp — fluxo self-service.
 *
 * Cada empresa cria e conecta sua instância WhatsApp diretamente pelo CRM.
 * O backend intermedia todas as chamadas à Uazapi: o frontend NUNCA toca
 * a API externa.
 *
 * Segurança:
 *   - Token da instância cifrado com AES-256-GCM (envelope encryption).
 *   - Hash do token para validação do webhook (camada 4).
 *   - Webhook secret aleatório, gravado apenas como hash.
 *   - Nenhum segredo aparece em log, resposta de erro ou listagem.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { Cliente } from '../db/conexao.ts';
import { cifrarCredencial, decifrarCredencial, hashSegredo } from '../lib/crypto.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import {
  conectarProvedor, criarInstanciaProvedor, desconectarProvedor, ehProvedorReal,
  mapearStatusUazapi, provedorConfigurado, provedorParaNovasConexoes, qrAtualProvedor, statusProvedor,
  type ConfigProvedores, type Provedor,
} from './provedores.ts';

export interface InstanciaDTO {
  id: string;
  nome: string;
  provedor: string;
  provedorInstanciaId: string;
  numero: string | null;
  estado: string;
  statusConexao: string;
  jid: string | null;
  webhookConfigurado: boolean;
  criadoEm: string;
}

export interface ConexaoDTO {
  qrcode: string | null;
  statusConexao: string;
}

function paraDTO(r: Record<string, unknown>): InstanciaDTO {
  return {
    id: String(r['id']),
    nome: String(r['nome']),
    provedor: String(r['provedor']),
    provedorInstanciaId: String(r['provedor_instancia_id']),
    numero: (r['numero'] as string | null) ?? null,
    estado: String(r['estado']),
    statusConexao: String(r['status_conexao'] ?? 'desconectado'),
    jid: (r['jid'] as string | null) ?? null,
    webhookConfigurado: Boolean(r['webhook_configurado']),
    criadoEm: r['criado_em'] instanceof Date ? r['criado_em'].toISOString() : String(r['criado_em']),
  };
}

export async function listarInstancias(c: Cliente): Promise<InstanciaDTO[]> {
  const r = await c.query(
    `SELECT id, nome, provedor, provedor_instancia_id, numero, estado,
            status_conexao, jid, webhook_configurado, criado_em
       FROM instancia_whatsapp
      WHERE provedor IN ('uazapi', 'evolution_go', 'evolution_api')
      ORDER BY criado_em DESC`,
  );
  return r.rows.map(paraDTO);
}

/** Retorna a instância ativa da empresa, ou null. */
async function obterInstanciaAtiva(c: Cliente): Promise<Record<string, unknown> | null> {
  const r = await c.query(
    `SELECT id, nome, provedor, provedor_instancia_id, numero, estado,
            status_conexao, jid, webhook_configurado, criado_em,
            token_cifrado, token_hash, webhook_segredo_hash
       FROM instancia_whatsapp
      WHERE provedor IN ('uazapi', 'evolution_go', 'evolution_api') AND estado = 'ativa'
      ORDER BY criado_em DESC LIMIT 1`,
  );
  return r.rows[0] ?? null;
}

/** Credenciais da instância ativa, prontas para chamar o provedor dela. */
function credenciaisDaInstancia(inst: Record<string, unknown>, cfgs: ConfigProvedores, chaveMestra: Buffer) {
  const provedor = String(inst['provedor']);
  if (!ehProvedorReal(provedor) || !provedorConfigurado(cfgs, provedor)) {
    throw new ErroHttp(500, 'configuracao_ausente', `O provedor "${provedor}" desta instância não está configurado no servidor.`);
  }
  const tokenCifrado = inst['token_cifrado'] as string | null;
  if (!tokenCifrado) throw new ErroHttp(500, 'token_ausente', 'Token da instância não encontrado.');
  return {
    provedor: provedor as Provedor,
    provedorInstanciaId: String(inst['provedor_instancia_id']),
    token: decifrarCredencial(tokenCifrado, chaveMestra),
  };
}

/**
 * Credenciais do WhatsApp CONECTADO desta empresa, para um envio avulso (ex.:
 * relatório de anúncios saindo do número da agência). Sem número conectado,
 * recusa com mensagem clara — nunca finge que enviou.
 */
export async function instanciaConectada(c: Cliente, cfgs: ConfigProvedores, chaveMestra: Buffer) {
  const inst = await obterInstanciaAtiva(c);
  if (!inst || inst['status_conexao'] !== 'conectado') {
    throw new ErroHttp(409, 'agencia_sem_whatsapp',
      'O WhatsApp da agência não está conectado. No CRM da agência (Voltar ao painel), conecte o número em Configurações → WhatsApp.');
  }
  return credenciaisDaInstancia(inst, cfgs, chaveMestra);
}

function urlDoWebhook(baseUrl: string, instanciaId: string, segredo: string): string {
  return `${baseUrl.replace(/\/$/, '')}/webhooks/whatsapp/${instanciaId}/${segredo}`;
}

/**
 * Fluxo principal: cria uma instância no provedor escolhido (Uazapi ou
 * Evolution Go), grava no banco, registra o webhook e inicia a conexão (QR code).
 *
 * Retorna o QR code para o frontend exibir.
 */
export async function conectarWhatsApp(
  c: Cliente,
  d: { nome: string },
  cfgs: ConfigProvedores,
  baseUrl: string,
  chaveMestra: Buffer,
): Promise<ConexaoDTO & InstanciaDTO> {
  const provedor = provedorParaNovasConexoes(cfgs);
  if (!provedor) {
    throw new ErroHttp(500, 'configuracao_ausente', 'Nenhum provedor de WhatsApp configurado no servidor (Uazapi, Evolution Go ou Evolution API).');
  }

  // Verificar se já existe instância ativa
  const existente = await obterInstanciaAtiva(c);
  if (existente) {
    throw new ErroHttp(409, 'instancia_ja_existe', 'Já existe uma instância WhatsApp ativa. Desconecte-a antes de criar outra.');
  }

  // O id da instância e o segredo da URL do webhook nascem ANTES de falar com o
  // provedor: a Evolution API recebe a URL do webhook já na criação.
  const instanciaId = randomUUID();
  const webhookSegredo = randomBytes(24).toString('base64url');
  const webhookUrl = urlDoWebhook(baseUrl, instanciaId, webhookSegredo);

  // 1. Criar instância no provedor
  const criada = await criarInstanciaProvedor(provedor, cfgs, d.nome, webhookUrl);

  // 2. Gravar no banco
  const webhookSegredoHash = hashSegredo(webhookSegredo);
  const tokenHash = hashSegredo(criada.token);
  const tokenCifrado = cifrarCredencial(criada.token, chaveMestra);

  const r = await c.query<Record<string, unknown>>(
    `INSERT INTO instancia_whatsapp
       (id, empresa_id, provedor, provedor_instancia_id, nome, estado, status_conexao,
        token_hash, webhook_segredo_hash, token_cifrado)
     VALUES ($1, tenant_atual(), $2, $3, $4, 'ativa', 'conectando',
             $5, $6, $7)
     RETURNING id, nome, provedor, provedor_instancia_id, numero, estado,
               status_conexao, jid, webhook_configurado, criado_em`,
    [instanciaId, provedor, criada.provedorInstanciaId, d.nome, tokenHash, webhookSegredoHash, tokenCifrado],
  );
  const instancia = paraDTO(r.rows[0]!);

  // 3. Webhook (Uazapi / Evolution Go) + conexão (gera o QR code). O webhook é
  //    registrado antes de conectar para não perder eventos.
  const qrcode = await conectarProvedor(provedor, cfgs, {
    token: criada.token,
    provedorInstanciaId: criada.provedorInstanciaId,
    webhookUrl,
  });
  await c.query(
    `UPDATE instancia_whatsapp SET webhook_configurado = true WHERE id = $1`,
    [instancia.id],
  );
  instancia.webhookConfigurado = true;

  return { ...instancia, qrcode, statusConexao: 'conectando' };
}

/**
 * Reconecta uma instância existente (gera novo QR code).
 */
export async function reconectarWhatsApp(
  c: Cliente,
  cfgs: ConfigProvedores,
  chaveMestra: Buffer,
): Promise<ConexaoDTO> {
  const inst = await obterInstanciaAtiva(c);
  if (!inst) throw naoEncontrado('Nenhuma instância WhatsApp ativa.');

  const cred = credenciaisDaInstancia(inst, cfgs, chaveMestra);

  await c.query(
    `UPDATE instancia_whatsapp SET status_conexao = 'conectando' WHERE id = $1`,
    [inst['id']],
  );

  const qrcode = await conectarProvedor(cred.provedor, cfgs, cred);
  return { qrcode, statusConexao: 'conectando' };
}

/**
 * QR code vigente enquanto a conexão está em andamento. Não reinicia o
 * pareamento: só lê o QR atual (o WhatsApp o troca a cada poucos segundos).
 */
export async function qrcodeWhatsApp(
  c: Cliente,
  cfgs: ConfigProvedores,
  chaveMestra: Buffer,
): Promise<ConexaoDTO> {
  const inst = await obterInstanciaAtiva(c);
  if (!inst) throw naoEncontrado('Nenhuma instância WhatsApp ativa.');
  const statusConexao = String(inst['status_conexao'] ?? 'desconectado');
  if (statusConexao !== 'conectando') return { qrcode: null, statusConexao };
  const cred = credenciaisDaInstancia(inst, cfgs, chaveMestra);
  const qrcode = await qrAtualProvedor(cred.provedor, cfgs, cred).catch(() => null);
  return { qrcode, statusConexao };
}

/**
 * Consulta o status atual da conexão.
 * Se houver instância ativa, também consulta o provedor para sincronizar o estado.
 */
export async function statusWhatsApp(
  c: Cliente,
  cfgs: ConfigProvedores | null,
  chaveMestra: Buffer | undefined,
): Promise<InstanciaDTO | null> {
  const inst = await obterInstanciaAtiva(c);
  if (!inst) return null;

  // Se temos as credenciais, sincronizar com o provedor
  if (cfgs && chaveMestra) {
    try {
      const cred = credenciaisDaInstancia(inst, cfgs, chaveMestra);
      const st = await statusProvedor(cred.provedor, cfgs, cred);
      // Evolution Go não informa o número no status: preserva o já conhecido.
      const numero = st.numero ?? (inst['numero'] as string | null) ?? null;
      const jid = st.jid ?? (inst['jid'] as string | null) ?? null;

      await c.query(
        `UPDATE instancia_whatsapp
            SET status_conexao = $1, jid = $2, numero = $3
          WHERE id = $4`,
        [st.status, jid, numero, inst['id']],
      );
      inst['status_conexao'] = st.status;
      inst['jid'] = jid;
      inst['numero'] = numero;
    } catch {
      // Se falhar a consulta (ex: instância apagada no provedor),
      // retorna o status local sem atualizar.
    }
  }

  return paraDTO(inst);
}

/**
 * Desconecta o WhatsApp da empresa.
 */
export async function desconectarWhatsApp(
  c: Cliente,
  cfgs: ConfigProvedores,
  chaveMestra: Buffer,
): Promise<void> {
  const inst = await obterInstanciaAtiva(c);
  if (!inst) throw naoEncontrado('Nenhuma instância WhatsApp ativa.');

  try {
    const cred = credenciaisDaInstancia(inst, cfgs, chaveMestra);
    await desconectarProvedor(cred.provedor, cfgs, cred);
  } catch {
    // Se falhar no provedor, desconectamos localmente mesmo assim.
  }

  await c.query(
    `UPDATE instancia_whatsapp
        SET status_conexao = 'desconectado', estado = 'desativada'
      WHERE id = $1`,
    [inst['id']],
  );
}

/**
 * Atualiza o status de conexão a partir de um evento webhook `connection`.
 */
export async function atualizarStatusConexao(
  c: Cliente,
  instanciaId: string,
  statusUazapi: string,
  jid?: string | null,
  numero?: string | null,
): Promise<void> {
  const statusConexao = mapearStatusUazapi(statusUazapi);
  await c.query(
    `UPDATE instancia_whatsapp
        SET status_conexao = $1,
            jid = COALESCE($2, jid),
            numero = COALESCE($3, numero)
      WHERE id = $4`,
    [statusConexao, jid ?? null, numero ?? null, instanciaId],
  );
}

// ─── Funções legadas (mantidas para compatibilidade dos testes existentes) ───

export interface InstanciaCadastradaDTO extends InstanciaDTO {
  webhookUrl: string;
  webhookSegredo: string;
}

export async function cadastrarInstancia(
  c: Cliente,
  d: { nome: string; provedorInstanciaId: string; token: string; numero?: string | null },
  baseUrl: string,
  chaveMestra: Buffer,
): Promise<InstanciaCadastradaDTO> {
  const webhookSegredo = randomBytes(24).toString('base64url');
  const webhookSegredoHash = hashSegredo(webhookSegredo);
  const tokenHash = hashSegredo(d.token);
  const tokenCifrado = cifrarCredencial(d.token, chaveMestra);

  const r = await c.query<Record<string, unknown>>(
    `INSERT INTO instancia_whatsapp
       (empresa_id, provedor, provedor_instancia_id, nome, numero, estado,
        token_hash, webhook_segredo_hash, token_cifrado, status_conexao)
     VALUES (tenant_atual(), 'uazapi', $1, $2, $3, 'ativa',
             $4, $5, $6, 'desconectado')
     RETURNING id, nome, provedor, provedor_instancia_id, numero, estado,
               status_conexao, jid, webhook_configurado, criado_em`,
    [d.provedorInstanciaId, d.nome, d.numero ?? null,
     tokenHash, webhookSegredoHash, tokenCifrado],
  );

  const inst = paraDTO(r.rows[0]!);
  const webhookUrl = `${baseUrl.replace(/\/$/, '')}/webhooks/whatsapp/${inst.id}/${webhookSegredo}`;

  return { ...inst, webhookUrl, webhookSegredo };
}

export async function removerInstancia(c: Cliente, id: string): Promise<void> {
  const conversas = await c.query(
    'SELECT 1 FROM conversa WHERE instancia_id = $1 LIMIT 1', [id],
  );
  if (conversas.rows.length > 0) {
    const r = await c.query(
      `UPDATE instancia_whatsapp SET estado = 'desativada' WHERE id = $1`, [id],
    );
    if (r.rowCount === 0) throw naoEncontrado('Instância não encontrada.');
    return;
  }
  const r = await c.query('DELETE FROM instancia_whatsapp WHERE id = $1', [id]);
  if (r.rowCount === 0) throw naoEncontrado('Instância não encontrada.');
}
