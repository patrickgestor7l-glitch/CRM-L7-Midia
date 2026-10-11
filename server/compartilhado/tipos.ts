/**
 * Contratos da API, compartilhados entre backend e frontend (DEC-13: tipos
 * compartilhados eliminam uma classe inteira de bugs de integração).
 *
 * Valores monetários sempre em centavos inteiros (RN-FIN-03).
 * Datas-hora em ISO 8601 UTC; datas puras em 'YYYY-MM-DD'.
 */

export type Papel = 'admin' | 'supervisor' | 'atendente';
export type StatusComercial = 'em_aberto' | 'ganho' | 'perdido';
export type OrigemMensagem = 'webhook' | 'simulador' | 'interface';

export interface UsuarioDTO {
  id: string;
  nome: string;
  email: string;
  papel: Papel;
}

/** Flags derivadas do papel — o frontend usa diretamente sem replicar lógica. */
export interface PermissoesDTO {
  /** Pode gerenciar WhatsApp, instâncias, configurações. */
  gerenciarConfig: boolean;
  /** Pode editar contatos. */
  editarContatos: boolean;
  /** Pode editar qualquer oportunidade (não só as próprias). */
  editarTodasOportunidades: boolean;
  /** Pode alterar valores financeiros e status comercial. */
  editarFinanceiro: boolean;
  /** Pode atribuir conversas a qualquer pessoa. */
  atribuirConversas: boolean;
}

export interface SessaoDTO {
  usuario: UsuarioDTO;
  empresa: { id: string; nome: string; modoDemo: boolean; timezone: string };
  /** Só verdadeiro fora de produção E em empresa marcada como demonstração. */
  simuladorDisponivel: boolean;
  /** Permissões derivadas do papel, prontas para uso no frontend. */
  permissoes: PermissoesDTO;
}

export interface EtapaDTO {
  id: string;
  nome: string;
  ordem: number;
  cor: string;
}

export interface MotivoPerdaDTO {
  id: string;
  nome: string;
}

export interface PipelineDTO {
  id: string;
  nome: string;
  etapas: EtapaDTO[];
  motivosPerda: MotivoPerdaDTO[];
}

export interface ContatoDTO {
  id: string;
  nome: string | null;
  telefone: string;
  email: string | null;
  observacoes: string | null;
  origem: string | null;
  criadoEm: string;
  atualizadoEm: string;
}

export interface ContatoResumoDTO extends ContatoDTO {
  oportunidadesAbertas: number;
  conversaId: string | null;
}

export interface OportunidadeDTO {
  id: string;
  titulo: string;
  contatoId: string;
  contatoNome: string | null;
  contatoTelefone: string;
  conversaId: string | null;
  anteriorId: string | null;
  pipelineId: string;
  etapaId: string;
  etapaNome: string;
  responsavelId: string | null;
  responsavelNome: string | null;
  statusComercial: StatusComercial;
  motivoPerdaId: string | null;
  motivoPerdaNome: string | null;
  moeda: string;
  valorEstimadoCents: number | null;
  valorPropostaCents: number | null;
  valorFechadoCents: number | null;
  valorRecebidoCents: number | null;
  /** Derivado (RN-FIN-02): fechado − recebido. Nunca editável. */
  saldoEmAbertoCents: number | null;
  dataPrevistaFechamento: string | null;
  dataVenda: string | null;
  ultimaInteracaoEm: string | null;
  criadaEm: string;
  atualizadoEm: string;
}

export interface MensagemDTO {
  id: string;
  direcao: 'entrada' | 'saida';
  texto: string | null;
  origem: OrigemMensagem;
  /** Verdadeiro para tudo que NÃO passou pelo WhatsApp de verdade. */
  simulada: boolean;
  notaInterna: boolean;
  status: string | null;
  autorNome: string | null;
  criadoEm: string;
}

export interface ConversaResumoDTO {
  id: string;
  contatoId: string;
  contatoNome: string | null;
  contatoTelefone: string;
  responsavelId: string | null;
  responsavelNome: string | null;
  status: 'aberta' | 'fechada';
  ultimaMensagemEm: string | null;
  /** Última mensagem é do contato: alguém precisa responder. */
  aguardandoResposta: boolean;
  previa: string | null;
  previaSimulada: boolean;
  canalNome: string;
  canalSimulado: boolean;
  /** Canal WhatsApp real e conectado: respostas saem de verdade pelo WhatsApp. */
  canalConectado: boolean;
}

export interface ConversaDetalheDTO extends ConversaResumoDTO {
  mensagens: MensagemDTO[];
  contato: ContatoDTO;
  /** A oportunidade em aberto mais recente; se não houver, a mais recente. */
  oportunidade: OportunidadeDTO | null;
}

export interface ColunaKanbanDTO {
  etapa: EtapaDTO;
  oportunidades: OportunidadeDTO[];
  quantidade: number;
  somaEstimadaCents: number;
}

export interface KanbanDTO {
  pipeline: PipelineDTO;
  colunas: ColunaKanbanDTO[];
  /** RN-KAN-01: três números separados, nunca somados entre si. */
  totais: {
    pipelineAbertoCents: number;
    vendasFechadasCents: number;
    recebidoCents: number;
    quantidadeAbertas: number;
    quantidadeGanhas: number;
  };
}

export interface EventoHistoricoDTO {
  id: string;
  tipo: 'criacao' | 'etapa' | 'alteracao';
  ocorridoEm: string;
  usuarioNome: string | null;
  linhas: string[];
}

export interface OportunidadeDetalheDTO extends OportunidadeDTO {
  historico: EventoHistoricoDTO[];
}

export interface ContatoDetalheDTO extends ContatoDTO {
  oportunidades: OportunidadeDTO[];
  conversaId: string | null;
  historico: EventoHistoricoDTO[];
}

export interface ErroApiDTO {
  erro: string;
  mensagem: string;
  detalhes?: unknown;
}
