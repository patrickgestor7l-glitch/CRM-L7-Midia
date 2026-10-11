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
import { randomBytes } from 'node:crypto';
import type { Cliente } from '../db/conexao.ts';
import { cifrarCredencial, decifrarCredencial, hashSegredo } from '../lib/crypto.ts';
import { ErroHttp, naoEncontrado } from '../http/roteador.ts';
import {
  conectarInstanciaUazapi,
  configurarWebhookUazapi,
  criarInstanciaUazapi,
  desconectarInstanciaUazapi,
  statusInstanciaUazapi,
  type ConfigUazapi,
} from './uazapi-client.ts';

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
      WHERE provedor = 'uazapi'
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
      WHERE provedor = 'uazapi' AND estado = 'ativa'
      ORDER BY criado_em DESC LIMIT 1`,
  );
  return r.rows[0] ?? null;
}

/**
 * Fluxo principal: cria uma instância na Uazapi, grava no banco,
 * inicia conexão (gera QR code) e configura o webhook.
 *
 * Retorna o QR code para o frontend exibir.
 */
export async function conectarWhatsApp(
  c: Cliente,
  d: { nome: string },
  cfg: ConfigUazapi,
  baseUrl: string,
  chaveMestra: Buffer,
): Promise<ConexaoDTO & InstanciaDTO> {
  // Verificar se já existe instância ativa
  const existente = await obterInstanciaAtiva(c);
  if (existente) {
    throw new ErroHttp(409, 'instancia_ja_existe', 'Já existe uma instância WhatsApp ativa. Desconecte-a antes de criar outra.');
  }

  // 1. Criar instância na Uazapi
  const criada = await criarInstanciaUazapi(cfg, d.nome);

  // 2. Gravar no banco
  const webhookSegredo = randomBytes(24).toString('base64url');
  const webhookSegredoHash = hashSegredo(webhookSegredo);
  const tokenHash = hashSegredo(criada.token);
  const tokenCifrado = cifrarCredencial(criada.token, chaveMestra);

  const r = await c.query<Record<string, unknown>>(
    `INSERT INTO instancia_whatsapp
       (empresa_id, provedor, provedor_instancia_id, nome, estado, status_conexao,
        token_hash, webhook_segredo_hash, token_cifrado)
     VALUES (tenant_atual(), 'uazapi', $1, $2, 'ativa', 'conectando',
             $3, $4, $5)
     RETURNING id, nome, provedor, provedor_instancia_id, numero, estado,
               status_conexao, jid, webhook_configurado, criado_em`,
    [criada.instance.id, d.nome, tokenHash, webhookSegredoHash, tokenCifrado],
  );
  const instancia = paraDTO(r.rows[0]!);

  // 3. Configurar webhook na Uazapi (antes do connect, para não perder eventos)
  const webhookUrl = `${baseUrl.replace(/\/$/, '')}/webhooks/whatsapp/${instancia.id}/${webhookSegredo}`;
  await configurarWebhookUazapi(cfg, criada.token, webhookUrl);
  await c.query(
    `UPDATE instancia_whatsapp SET webhook_configurado = true WHERE id = $1`,
    [instancia.id],
  );
  instancia.webhookConfigurado = true;

  // 4. Iniciar conexão (gera QR code)
  const conexao = await conectarInstanciaUazapi(cfg, criada.token);
  const qrcode = conexao.instance.qrcode ?? null;

  return { ...instancia, qrcode, statusConexao: 'conectando' };
}

/**
 * Reconecta uma instância existente (gera novo QR code).
 */
export async function reconectarWhatsApp(
  c: Cliente,
  cfg: ConfigUazapi,
  chaveMestra: Buffer,
): Promise<ConexaoDTO> {
  const inst = await obterInstanciaAtiva(c);
  if (!inst) throw naoEncontrado('Nenhuma instância WhatsApp ativa.');

  const tokenCifrado = inst['token_cifrado'] as string | null;
  if (!tokenCifrado) throw new ErroHttp(500, 'token_ausente', 'Token da instância não encontrado.');

  const token = decifrarCredencial(tokenCifrado, chaveMestra);

  await c.query(
    `UPDATE instancia_whatsapp SET status_conexao = 'conectando' WHERE id = $1`,
    [inst['id']],
  );

  const conexao = await conectarInstanciaUazapi(cfg, token);
  return {
    qrcode: conexao.instance.qrcode ?? null,
    statusConexao: 'conectando',
  };
}

/**
 * Consulta o status atual da conexão.
 * Se houver instância ativa, também consulta a Uazapi para sincronizar o estado.
 */
export async function statusWhatsApp(
  c: Cliente,
  cfg: ConfigUazapi | null,
  chaveMestra: Buffer | undefined,
): Promise<InstanciaDTO | null> {
  const inst = await obterInstanciaAtiva(c);
  if (!inst) return null;

  // Se temos as credenciais, sincronizar com a Uazapi
  if (cfg && chaveMestra) {
    const tokenCifrado = inst['token_cifrado'] as string | null;
    if (tokenCifrado) {
      try {
        const token = decifrarCredencial(tokenCifrado, chaveMestra);
        const status = await statusInstanciaUazapi(cfg, token);

        // Mapear status da Uazapi para nosso modelo
        const statusConexao = mapearStatus(status.instance.status);
        const jid = status.jid ? JSON.stringify(status.jid) : null;
        const numero = status.instance.owner ?? null;

        await c.query(
          `UPDATE instancia_whatsapp
              SET status_conexao = $1, jid = $2, numero = $3
            WHERE id = $4`,
          [statusConexao, jid, numero, inst['id']],
        );
        inst['status_conexao'] = statusConexao;
        inst['jid'] = jid;
        inst['numero'] = numero;
      } catch {
        // Se falhar a consulta (ex: instância deletada na Uazapi),
        // retorna o status local sem atualizar.
      }
    }
  }

  return paraDTO(inst);
}

/**
 * Desconecta o WhatsApp da empresa.
 */
export async function desconectarWhatsApp(
  c: Cliente,
  cfg: ConfigUazapi,
  chaveMestra: Buffer,
): Promise<void> {
  const inst = await obterInstanciaAtiva(c);
  if (!inst) throw naoEncontrado('Nenhuma instância WhatsApp ativa.');

  const tokenCifrado = inst['token_cifrado'] as string | null;
  if (tokenCifrado) {
    try {
      const token = decifrarCredencial(tokenCifrado, chaveMestra);
      await desconectarInstanciaUazapi(cfg, token);
    } catch {
      // Se falhar na Uazapi, desconectamos localmente mesmo assim.
    }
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
  const statusConexao = mapearStatus(statusUazapi);
  await c.query(
    `UPDATE instancia_whatsapp
        SET status_conexao = $1,
            jid = COALESCE($2, jid),
            numero = COALESCE($3, numero)
      WHERE id = $4`,
    [statusConexao, jid ?? null, numero ?? null, instanciaId],
  );
}

function mapearStatus(statusUazapi: string): string {
  switch (statusUazapi) {
    case 'connected': return 'conectado';
    case 'connecting': return 'conectando';
    case 'disconnected': return 'desconectado';
    case 'hibernated': return 'hibernado';
    default: return 'desconectado';
  }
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
