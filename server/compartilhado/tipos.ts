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
  /** Dono da plataforma (agência): vê o painel Clientes. */
  operador: boolean;
  /** Esta sessão é a agência dentro do CRM do cliente (acesso de suporte). */
  suporte: { iniciadoEm: string; expiraEm: string } | null;
  /** A agência está acessando o CRM desta empresa agora (aviso para o cliente). */
  acessoAgencia: { desde: string; nome: string } | null;
  /** Marca do cliente (nome exibido, cor, logo). Campos nulos = padrão L7. */
  marca: MarcaDTO;
}

export interface MarcaDTO {
  nome: string | null;
  subtitulo: string | null;
  /** Cor principal "#RRGGBB". */
  cor: string | null;
  /** Muda quando o logo muda (para o navegador buscar de novo). Null = sem logo. */
  logoVersao: string | null;
}

export interface IntegracaoAnunciosDTO {
  configurada: boolean;
  contaId: string | null;
  /** Usa o mesmo token da integração "Avisar vendas ao Meta". */
  tokenDaIntegracaoVendas: boolean;
  /** Há integração de vendas com token para reaproveitar. */
  podeUsarTokenVendas: boolean;
  chaveDisponivel: boolean;
  atualizadoEm: string | null;
}

export interface MetricasAnuncioDTO {
  investimentoCents: number;
  impressoes: number;
  alcance: number;
  frequencia: number | null;
  cliquesLink: number;
  ctrPct: number | null;
  cpcCents: number | null;
  cpmCents: number | null;
  conversas: number;
  leadsMeta: number;
  comprasMeta: number;
  valorComprasMetaCents: number;
  /** Todos os cliques (inclui curtir, abrir perfil, expandir texto...). */
  cliques: number;
  /** null = o Meta não mandou esse número para esta conta (não é zero). */
  visitasPerfil: number | null;
  seguidores: number | null;
  /** Vezes que um vídeo do anúncio começou a tocar. */
  reproducoesVideo: number;
}

export interface CriativoAnuncioDTO {
  /** Id do anúncio no Meta. */
  id: string;
  nome: string;
  campanha: string;
  status: string | null;
  tipo: 'video' | 'imagem' | 'carrossel' | 'outro';
  /** Imagem do criativo (ou capa do vídeo), servida pelo CDN do Meta. */
  imagemUrl: string | null;
  /** Arquivo do vídeo para tocar na tela; null quando o Meta não libera (aí vale o link). */
  videoUrl: string | null;
  /**
   * Prévia oficial do anúncio (página do Meta em www.facebook.com, feita para
   * ser mostrada dentro de outra página). Toca o vídeo mesmo quando o Meta não
   * libera o arquivo. Vale por algumas horas; o painel busca de novo.
   */
  previaUrl: string | null;
  /** Link da publicação no Instagram/Facebook. */
  linkPublicacao: string | null;
  titulo: string | null;
  texto: string | null;
  metricas: MetricasAnuncioDTO;
}

/** Relatório semanal de anúncios (texto pronto para o WhatsApp) — só a agência. */
export interface RelatorioAnunciosDTO {
  texto: string;
  de: string;
  ate: string;
  /** Grupo do cliente que recebe o relatório (configurado pela agência). */
  grupo: { jid: string; nome: string | null } | null;
  ultimoEnvioEm: string | null;
  /** O número da agência está conectado e pode enviar? Se não, o motivo. */
  envioDisponivel: boolean;
  motivoSemEnvio: string | null;
}

export interface GrupoWhatsAppDTO {
  id: string;
  nome: string;
  membros: number | null;
}

export interface AnunciosMetaDTO {
  /**
   * 'agencia': análise completa (comparação com o período anterior, público,
   * plataformas, diagnóstico). 'cliente': relatório enxuto — o servidor nem
   * manda o que é só da análise.
   */
  visao: 'agencia' | 'cliente';
  de: string;
  ate: string;
  conta: { id: string; nome: string; moeda: string };
  atual: MetricasAnuncioDTO;
  /** Só na visão da agência. */
  anterior: MetricasAnuncioDTO | null;
  /** Os anúncios com melhor resultado no período, com a mídia. */
  criativos: CriativoAnuncioDTO[];
  /** Como os criativos foram ordenados. */
  criterioCriativos: 'custo_resultado' | 'ctr' | 'investimento';
  /** Do lado do CRM, no mesmo período. */
  crm: {
    leadsAnuncio: number;
    leadsTotal: number;
    vendasAnuncio: number;
    receitaAnuncioCents: number;
  };
  porDia: { dia: string; investimentoCents: number; conversas: number; cliquesLink: number; impressoes: number; resultados: number }[];
  campanhas: (MetricasAnuncioDTO & { id: string; nome: string; status: string | null })[];
  publico: { idade: string; genero: 'masculino' | 'feminino' | 'outro'; investimentoCents: number; resultados: number }[];
  plataformas: { plataforma: string; investimentoCents: number; resultados: number }[];
  atualizadoEm: string;
}

export interface ClienteAgenciaDTO {
  id: string;
  nome: string;
  bloqueado: boolean;
  bloqueadoEm: string | null;
  criadoEm: string;
  demonstracao: boolean;
  /** A própria empresa da agência (não se bloqueia nem se acessa como suporte). */
  daAgencia: boolean;
  usuarios: number;
  contatos: number;
  ultimoAcesso: string | null;
}

export interface MembroEquipeDTO {
  id: string;
  nome: string;
  email: string;
  papel: Papel;
  ativo: boolean;
  voce: boolean;
}

export interface AcessoSuporteDTO {
  id: string;
  operadorNome: string;
  iniciadoEm: string;
  encerradoEm: string | null;
  expiraEm: string;
}

export interface EtapaDTO {
  id: string;
  nome: string;
  ordem: number;
  cor: string;
  /** Oportunidades em aberto nesta etapa (só na lista de funis). */
  abertas?: number;
}

export interface MotivoPerdaDTO {
  id: string;
  nome: string;
}

export interface PipelineDTO {
  id: string;
  nome: string;
  /** Funil principal: onde entra o lead novo do WhatsApp. */
  principal: boolean;
  etapas: EtapaDTO[];
  /** Oportunidades do funil, abertas ou fechadas (só na lista de funis). */
  totalOportunidades?: number;
  motivosPerda: MotivoPerdaDTO[];
}

export interface ContatoDTO {
  id: string;
  nome: string | null;
  telefone: string;
  email: string | null;
  observacoes: string | null;
  origem: string | null;
  /** "De onde veio", preenchido pela equipe. */
  fonte: string | null;
  /** Origem exibida: anúncio identificado > o que a equipe preencheu > canal de entrada. */
  origemLead: string;
  criadoEm: string;
  atualizadoEm: string;
  etiquetas: EtiquetaDTO[];
  /** Campos personalizados preenchidos: id do campo → valor normalizado. */
  campos: Record<string, string>;
}

export interface EtiquetaDTO {
  id: string;
  nome: string;
  cor: string;
}

export type TipoCampo = 'texto' | 'numero' | 'moeda' | 'data' | 'selecao' | 'sim_nao';

export interface CampoPersonalizadoDTO {
  id: string;
  nome: string;
  tipo: TipoCampo;
  /** Só em "selecao". */
  opcoes: string[];
  ordem: number;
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
  pipelineNome: string;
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
  contatoEtiquetas: EtiquetaDTO[];
  /** Vencimento da próxima atividade pendente (dela ou do contato sem oportunidade ligada). */
  proximaAtividadeEm: string | null;
  /** Há atividade pendente com vencimento no passado. */
  atividadeAtrasada: boolean;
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
  /** Anexo da mensagem. O arquivo em si é buscado na hora em /api/mensagens/:id/midia. */
  midia: MidiaDTO | null;
}

export type TipoMidia = 'imagem' | 'audio' | 'video' | 'documento' | 'figurinha';

export interface MidiaDTO {
  tipo: TipoMidia;
  mime: string | null;
  nome: string | null;
  bytes: number | null;
  duracaoS: number | null;
  /** Há miniatura em /api/mensagens/:id/miniatura (prévia que nunca expira). */
  temMiniatura: boolean;
  /** O arquivo pode ser buscado pelo CRM (falso: provedor não permite abrir por aqui). */
  disponivel: boolean;
}

/** Linha do tempo da conversa: mudanças de etapa e resultado da oportunidade. */
export interface EventoConversaDTO {
  id: string;
  tipo: 'criacao' | 'etapa' | 'ganho' | 'perdido' | 'reaberta';
  texto: string;
  usuarioNome: string | null;
  ocorridoEm: string;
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
  /** Resultado da oportunidade atual do contato (a em aberto; se não houver, a mais recente). */
  statusOportunidade: StatusComercial | null;
  /** O contato já fechou alguma venda (mesmo que a oportunidade atual esteja em aberto). */
  jaCliente: boolean;
  /** Dá para enviar arquivos e áudio por este canal. */
  aceitaMidia: boolean;
  etiquetas: EtiquetaDTO[];
}

export interface ConversaDetalheDTO extends ConversaResumoDTO {
  mensagens: MensagemDTO[];
  contato: ContatoDTO;
  /** A oportunidade em aberto mais recente; se não houver, a mais recente. */
  oportunidade: OportunidadeDTO | null;
  /** Histórico de etapas/resultado de todas as oportunidades do contato. */
  eventos: EventoConversaDTO[];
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

// ───────────────────────── Atividades (próxima ação) ─────────────────────────

export type TipoAtividade = 'retorno' | 'ligacao' | 'reuniao' | 'consulta' | 'visita' | 'proposta' | 'tarefa';
export type EstadoAtividade = 'pendente' | 'concluida' | 'cancelada';
export type SituacaoAgendamento = 'confirmado' | 'realizado' | 'cancelado' | 'nao_compareceu';

export interface AtividadeDTO {
  id: string;
  contatoId: string;
  contatoNome: string | null;
  contatoTelefone: string;
  conversaId: string | null;
  oportunidadeId: string | null;
  oportunidadeTitulo: string | null;
  tipo: TipoAtividade;
  titulo: string | null;
  observacoes: string | null;
  responsavelId: string | null;
  responsavelNome: string | null;
  venceEm: string;
  duracaoMin: number | null;
  estado: EstadoAtividade;
  /** Só em agendamento (consulta, reunião, visita). */
  situacao: SituacaoAgendamento | null;
  /** Derivado: pendente com vencimento no passado (RN-ATIV-03). */
  atrasada: boolean;
  concluidaEm: string | null;
  criadoEm: string;
}

export interface ResumoAgendaDTO {
  atrasadas: number;
  hoje: number;
}

// ───────────────────────── Respostas rápidas ─────────────────────────

export interface RespostaRapidaDTO {
  id: string;
  /** Digitado depois da barra: "/preco". Minúsculas, números, - e _. */
  atalho: string;
  titulo: string;
  texto: string;
  atualizadoEm: string;
}

// ─────────────────────────── Painel de resultados ───────────────────────────

export interface ResultadosDTO {
  de: string;
  ate: string;
  /** Nome do funil filtrado; null = todos os funis. */
  funilNome: string | null;
  totais: {
    leadsNovos: number;
    vendas: number;
    perdas: number;
    valorFechadoCents: number;
    valorRecebidoCents: number;
    ticketMedioCents: number | null;
    /** Dos leads novos do período, % que já virou venda. */
    conversaoPct: number | null;
    emAberto: number;
    valorEmAbertoCents: number;
    conversasNovas: number;
    semResposta: number;
    /** Mediana, em minutos corridos. */
    primeiraRespostaMin: number | null;
  };
  porOrigem: { origem: string; leads: number; vendas: number; valorFechadoCents: number }[];
  porAtendente: {
    usuarioId: string | null; nome: string; leads: number; vendas: number; perdas: number; valorFechadoCents: number;
    respostas: number; primeiraRespostaMin: number | null;
  }[];
  motivosPerda: { motivo: string; quantidade: number }[];
  funilAtual: { nome: string | null; etapas: { etapa: string; quantidade: number; valorCents: number }[] };
  porDia: { dia: string; leads: number; vendas: number }[];
}

// ─────────────────────────── Distribuição de leads ───────────────────────────

export interface DistribuicaoDTO {
  ativa: boolean;
  /** Quem recebe o próximo lead novo (null = ninguém marcado). */
  proximo: { id: string; nome: string } | null;
  usuarios: { id: string; nome: string; papel: Papel; recebeLeads: boolean }[];
}

// ─────────────────────────── Mensagem agendada e envio em massa ───────────────────────────

export interface EnvioProgramadoDTO {
  id: string;
  conversaId: string | null;
  texto: string;
  enviarEm: string;
  estado: 'pendente' | 'processando' | 'enviado' | 'cancelado' | 'falha';
  autorId: string;
  autorNome: string | null;
  erro: string | null;
}

export interface CampanhaDTO {
  id: string;
  nome: string;
  texto: string;
  autorNome: string;
  criadaEm: string;
  canceladaEm: string | null;
  total: number;
  enviados: number;
  pendentes: number;
  falhas: number;
  cancelados: number;
  proximoEm: string | null;
  terminaEm: string | null;
}

// ─────────────────────────── Avisar vendas ao Meta ───────────────────────────

export interface IntegracaoMetaDTO {
  configurada: boolean;
  datasetId: string | null;
  ativa: boolean;
  atualizadoEm: string | null;
  /** O servidor tem a chave mestra para guardar o token cifrado? */
  chaveDisponivel: boolean;
  /** Últimos 30 dias. */
  resumo: { enviados: number; pendentes: number; falhas: number; ignorados: number };
  recentes: {
    id: string;
    contato: string;
    /** Nome do evento no Meta (Purchase ou o da regra). */
    evento: string;
    valorCents: number | null;
    moeda: string;
    ocorridoEm: string;
    estado: 'pendente' | 'processando' | 'enviado' | 'falha' | 'ignorado';
    erro: string | null;
    enviadoEm: string | null;
  }[];
}

/** Regra "quando X acontecer, mande o evento Y ao Meta" (adaptada do sistema antigo). */
export interface RegraEventoMetaDTO {
  id: string;
  nomeEvento: string;
  gatilho: 'etapa' | 'ganho' | 'perdido';
  etapaId: string | null;
  etapaNome: string | null;
  funilNome: string | null;
  valorModo: 'nenhum' | 'fixo' | 'oportunidade';
  valorCents: number | null;
  ativa: boolean;
  /** Quantas vezes já disparou (oportunidades diferentes). */
  disparos: number;
}
