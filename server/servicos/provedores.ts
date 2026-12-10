/**
 * Camada de provedores de WhatsApp — Uazapi, Evolution Go ou Evolution API.
 *
 * Cada instância guarda o seu próprio `provedor` no banco; as operações abaixo
 * despacham para o cliente certo com base nele. O provedor usado em NOVAS
 * conexões vem da configuração do servidor (WHATSAPP_PROVEDOR); instâncias já
 * existentes continuam no provedor em que foram criadas.
 *
 * Nada aqui toca o frontend nem grava segredo em log.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  conectarInstanciaUazapi, configurarWebhookUazapi, criarInstanciaUazapi,
  desconectarInstanciaUazapi, enviarTextoUazapi, statusInstanciaUazapi,
  type ConfigUazapi, type RespostaEnvioTexto,
} from './uazapi-client.ts';
import {
  conectarEvolutionGo, criarInstanciaEvolutionGo, enviarTextoEvolutionGo, numeroEvolutionGo,
  obterQrEvolutionGo, removerEvolutionGo, statusEvolutionGo, type ConfigEvolutionGo,
} from '../integracao/evolution-go/cliente.ts';
import {
  baixarMidiaEvolutionApi, criarInstanciaEvolutionApi, enviarMidiaEvolutionApi, enviarTextoEvolutionApi,
  estadoEvolutionApi, fotoPerfilEvolutionApi, listarGruposEvolutionApi, numeroEvolutionApi, obterQrEvolutionApi, removerEvolutionApi,
  type ArquivoBaixado, type ConfigEvolutionApi, type RefMidiaEvolutionApi, type TipoMidiaEnvio,
} from '../integracao/evolution-api/cliente.ts';

export type Provedor = 'uazapi' | 'evolution_go' | 'evolution_api';

export const PROVEDORES_REAIS: readonly Provedor[] = ['uazapi', 'evolution_go', 'evolution_api'];

export function ehProvedorReal(v: string): v is Provedor {
  return (PROVEDORES_REAIS as readonly string[]).includes(v);
}

export interface ConfigProvedores {
  uazapi?: ConfigUazapi;
  evolutionGo?: ConfigEvolutionGo;
  evolutionApi?: ConfigEvolutionApi;
  /** Provedor das NOVAS conexões. Se ausente, usa o único configurado (ordem: Uazapi, Evolution Go, Evolution API). */
  padrao?: Provedor;
}

export function provedorConfigurado(c: ConfigProvedores, p: Provedor): boolean {
  switch (p) {
    case 'uazapi': return Boolean(c.uazapi);
    case 'evolution_go': return Boolean(c.evolutionGo);
    case 'evolution_api': return Boolean(c.evolutionApi);
  }
}

/** Há ao menos um provedor configurado? (habilita o envio real) */
export function algumProvedorConfigurado(c: ConfigProvedores | null | undefined): boolean {
  return Boolean(c && PROVEDORES_REAIS.some((p) => provedorConfigurado(c, p)));
}

export function provedorParaNovasConexoes(c: ConfigProvedores): Provedor | null {
  if (c.padrao) return provedorConfigurado(c, c.padrao) ? c.padrao : null;
  return PROVEDORES_REAIS.find((p) => provedorConfigurado(c, p)) ?? null;
}

/** Estado de conexão no vocabulário do CRM (o mesmo gravado em status_conexao). */
export type StatusConexao = 'conectado' | 'conectando' | 'desconectado' | 'hibernado';

export interface InstanciaCriada {
  provedorInstanciaId: string;
  token: string;
}

function nomeUnico(nome: string): string {
  const slug = nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'crm';
  return `crm-${slug}-${randomBytes(3).toString('hex')}`;
}

/**
 * Cria a instância no provedor. `webhookUrl` só é usado pela Evolution API, que
 * configura o webhook na própria criação.
 */
export async function criarInstanciaProvedor(
  p: Provedor, c: ConfigProvedores, nome: string, webhookUrl: string,
): Promise<InstanciaCriada> {
  switch (p) {
    case 'uazapi': {
      const r = await criarInstanciaUazapi(c.uazapi!, nome);
      return { provedorInstanciaId: r.instance.id, token: r.token };
    }
    case 'evolution_go': {
      const token = randomBytes(24).toString('base64url');
      const r = await criarInstanciaEvolutionGo(c.evolutionGo!, { instanceId: randomUUID(), name: nomeUnico(nome), token });
      return { provedorInstanciaId: r.instanceId, token };
    }
    case 'evolution_api': {
      const token = randomBytes(24).toString('base64url');
      const name = nomeUnico(nome);
      await criarInstanciaEvolutionApi(c.evolutionApi!, { name, token, webhookUrl });
      return { provedorInstanciaId: name, token };
    }
  }
}

/**
 * Registra o webhook (quando o provedor ainda não o tem) e inicia a conexão.
 * Devolve o QR code (imagem), se já disponível. `webhookUrl` ausente = reconexão.
 */
export async function conectarProvedor(
  p: Provedor, c: ConfigProvedores, i: { token: string; provedorInstanciaId: string; webhookUrl?: string },
): Promise<string | null> {
  switch (p) {
    case 'uazapi': {
      if (i.webhookUrl) await configurarWebhookUazapi(c.uazapi!, i.token, i.webhookUrl);
      const r = await conectarInstanciaUazapi(c.uazapi!, i.token);
      return r.instance.qrcode ?? null;
    }
    case 'evolution_go':
      // A Evolution Go registra o webhook no connect (e o connect SOBRESCREVE a URL
      // salva). Na primeira conexão passamos a URL; no reconectar não a temos (o
      // segredo só existe em hash), então pulamos o connect e só pedimos o QR — a
      // rota de QR religa a sessão sem tocar no webhook já gravado.
      if (i.webhookUrl) await conectarEvolutionGo(c.evolutionGo!, i.token, i.webhookUrl);
      return obterQrEvolutionGo(c.evolutionGo!, i.token);
    case 'evolution_api':
      // Webhook já foi configurado na criação; aqui só iniciamos a sessão e lemos o QR.
      return obterQrEvolutionApi(c.evolutionApi!, i.provedorInstanciaId, i.token);
  }
}

/**
 * QR code ATUAL de uma conexão em andamento, sem reiniciar o pareamento. O QR do
 * WhatsApp troca a cada poucos segundos; a tela chama isto periodicamente.
 */
export async function qrAtualProvedor(
  p: Provedor, c: ConfigProvedores, i: { token: string; provedorInstanciaId: string },
): Promise<string | null> {
  switch (p) {
    case 'uazapi': {
      const r = await conectarInstanciaUazapi(c.uazapi!, i.token);
      return r.instance.qrcode ?? null;
    }
    case 'evolution_go':
      return obterQrEvolutionGo(c.evolutionGo!, i.token, 1);
    case 'evolution_api':
      // Com a sessão em "connecting", a Evolution API devolve o QR vigente sem reiniciar.
      return obterQrEvolutionApi(c.evolutionApi!, i.provedorInstanciaId, i.token, 1);
  }
}

export async function statusProvedor(
  p: Provedor, c: ConfigProvedores, i: { token: string; provedorInstanciaId: string },
): Promise<{ status: StatusConexao; jid: string | null; numero: string | null }> {
  switch (p) {
    case 'uazapi': {
      const s = await statusInstanciaUazapi(c.uazapi!, i.token);
      return {
        status: mapearStatusUazapi(s.instance.status),
        jid: s.jid ? JSON.stringify(s.jid) : null,
        numero: s.instance.owner ?? null,
      };
    }
    case 'evolution_go': {
      const s = await statusEvolutionGo(c.evolutionGo!, i.token);
      const status: StatusConexao = s.conectado && s.logado ? 'conectado' : s.conectado ? 'conectando' : 'desconectado';
      const numero = status === 'conectado'
        ? await numeroEvolutionGo(c.evolutionGo!, i.provedorInstanciaId).catch(() => null)
        : null;
      return { status, jid: null, numero };
    }
    case 'evolution_api': {
      const estado = await estadoEvolutionApi(c.evolutionApi!, i.provedorInstanciaId, i.token);
      const status: StatusConexao = estado === 'open' ? 'conectado' : estado === 'connecting' ? 'conectando' : 'desconectado';
      const numero = status === 'conectado'
        ? await numeroEvolutionApi(c.evolutionApi!, i.provedorInstanciaId).catch(() => null)
        : null;
      return { status, jid: null, numero };
    }
  }
}

export async function desconectarProvedor(
  p: Provedor, c: ConfigProvedores, i: { token: string; provedorInstanciaId: string },
): Promise<void> {
  switch (p) {
    case 'uazapi': return desconectarInstanciaUazapi(c.uazapi!, i.token);
    case 'evolution_go': return removerEvolutionGo(c.evolutionGo!, i.token, i.provedorInstanciaId);
    case 'evolution_api': return removerEvolutionApi(c.evolutionApi!, i.provedorInstanciaId);
  }
}

export async function enviarTextoProvedor(
  p: Provedor, c: ConfigProvedores, i: { token: string; provedorInstanciaId: string },
  m: { numero: string; texto: string },
): Promise<RespostaEnvioTexto> {
  switch (p) {
    case 'uazapi':
      return enviarTextoUazapi(c.uazapi!.serverUrl, i.token, m);
    case 'evolution_go': {
      const r = await enviarTextoEvolutionGo(c.evolutionGo!, i.token, m);
      return { messageid: r.messageid, status: 'Sent' };
    }
    case 'evolution_api': {
      const r = await enviarTextoEvolutionApi(c.evolutionApi!, i.provedorInstanciaId, i.token, m);
      return { messageid: r.messageid, status: 'Sent' };
    }
  }
}

// ───────────────────────── Mídia e foto de perfil ─────────────────────────
// Por enquanto só a Evolution API (o provedor em uso). Nos outros, a mensagem de
// mídia aparece no painel com o aviso de que o arquivo não pode ser aberto por aqui.

export class RecursoNaoSuportado extends Error {
  constructor(recurso: string, p: Provedor) {
    super(`${recurso} ainda não disponível no provedor ${p}`);
    this.name = 'RecursoNaoSuportado';
  }
}

export function suportaMidia(p: Provedor): boolean {
  return p === 'evolution_api';
}

export async function baixarMidiaProvedor(
  p: Provedor, c: ConfigProvedores, i: { token: string; provedorInstanciaId: string }, ref: Record<string, unknown>,
): Promise<ArquivoBaixado> {
  if (p !== 'evolution_api') throw new RecursoNaoSuportado('Abrir mídia', p);
  return baixarMidiaEvolutionApi(c.evolutionApi!, i.provedorInstanciaId, i.token, ref as unknown as RefMidiaEvolutionApi);
}

export async function fotoPerfilProvedor(
  p: Provedor, c: ConfigProvedores, i: { token: string; provedorInstanciaId: string }, numero: string,
): Promise<string | null> {
  if (p !== 'evolution_api') return null;
  return fotoPerfilEvolutionApi(c.evolutionApi!, i.provedorInstanciaId, i.token, numero);
}

export async function enviarMidiaProvedor(
  p: Provedor, c: ConfigProvedores, i: { token: string; provedorInstanciaId: string },
  m: { numero: string; tipo: TipoMidiaEnvio; dados: Buffer; mime: string; nome: string | null; legenda: string | null },
): Promise<{ messageid?: string; ref: Record<string, unknown> | null }> {
  if (p !== 'evolution_api') throw new RecursoNaoSuportado('Enviar arquivo', p);
  const r = await enviarMidiaEvolutionApi(c.evolutionApi!, i.provedorInstanciaId, i.token, m);
  return { messageid: r.messageid, ref: r.ref as unknown as Record<string, unknown> | null };
}

/** Grupos do número conectado (para escolher o grupo do relatório). Só Evolution API por enquanto. */
export async function listarGruposProvedor(
  p: Provedor, c: ConfigProvedores, i: { token: string; provedorInstanciaId: string },
): Promise<{ id: string; nome: string; membros: number | null }[]> {
  if (p !== 'evolution_api') throw new RecursoNaoSuportado('Listar grupos', p);
  return listarGruposEvolutionApi(c.evolutionApi!, i.provedorInstanciaId, i.token);
}

/** Vocabulário da Uazapi (e dos eventos já traduzidos) → vocabulário do CRM. */
export function mapearStatusUazapi(s: string): StatusConexao {
  switch (s) {
    case 'connected': return 'conectado';
    case 'connecting': return 'conectando';
    case 'hibernated': return 'hibernado';
    default: return 'desconectado';
  }
}
