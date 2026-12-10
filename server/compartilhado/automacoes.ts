/**
 * Automações de mensagem: tipos, modelos iniciais (editáveis) e as contas de
 * horário. Sem dependências — usado no servidor, na tela e nos testes.
 */

export type TipoAutomacao = 'lembrete_agendamento' | 'follow_up' | 'fora_horario' | 'boas_vindas' | 'pos_venda';
export type TipoAtividadeAuto = 'consulta' | 'reuniao' | 'visita' | 'retorno' | 'ligacao' | 'proposta' | 'tarefa';

/** "08:00" */
export type Hora = string;
/** Dias da semana: 0 = domingo … 6 = sábado. */
export interface Janela { dias: number[]; inicio: Hora; fim: Hora }
/** Horário de atendimento: um intervalo por dia (null = fechado). Índice 0 = domingo. */
export type Expediente = (null | { inicio: Hora; fim: Hora })[];

export interface Passo {
  /** Lembrete: minutos ANTES do agendamento. Demais: minutos DEPOIS do gatilho. */
  minutos: number;
  texto: string;
}

export interface ConfigLembrete {
  tiposAtividade: TipoAtividadeAuto[];
  /** Ler a resposta do lead ao lembrete. Comparação com a mensagem INTEIRA (sem acento/pontuação). */
  respostas: {
    ativo: boolean;
    confirmar: string[];
    remarcar: string[];
    textoConfirmado: string | null;
    textoRemarcar: string | null;
  };
  janela: Janela | null;
}

export interface ConfigFollowUp {
  /** Só oportunidades nestas etapas (vazio = qualquer etapa de qualquer funil). */
  etapaIds: string[];
  /** Só contatos com alguma destas etiquetas (vazio = todos). */
  comEtiquetaIds: string[];
  /** Nunca para contatos com estas etiquetas (e para, se ganharem uma delas). */
  semEtiquetaIds: string[];
  /** Para se a oportunidade mudar de etapa. */
  pararSeMudarEtapa: boolean;
  janela: Janela | null;
}

export interface ConfigForaHorario {
  expediente: Expediente;
  /** Não manda de novo para o mesmo contato antes de X horas. */
  intervaloHoras: number;
}

export interface ConfigBoasVindas {
  /** Se a mensagem de fora do horário sair, a de boas-vindas não sai. */
  pularSeForaHorario: boolean;
}

export interface ConfigPosVenda {
  gatilho: 'ganho' | 'etapa';
  etapaId: string | null;
  linkAvaliacao: string | null;
  janela: Janela | null;
}

export type ConfigAutomacao = ConfigLembrete | ConfigFollowUp | ConfigForaHorario | ConfigBoasVindas | ConfigPosVenda;

export interface AutomacaoDTO {
  id: string;
  tipo: TipoAutomacao;
  nome: string;
  ativa: boolean;
  ativadaEm: string | null;
  config: ConfigAutomacao;
  passos: Passo[];
  atualizadaEm: string;
  resumo: { disparos30d: number; enviadas30d: number; paradas30d: number; aguardando: number };
}

export interface ExecucaoAutomacaoDTO {
  id: string;
  contatoId: string;
  contato: string;
  conversaId: string | null;
  estado: 'ativa' | 'concluida' | 'parada';
  motivoParada: string | null;
  iniciadaEm: string;
  enviadas: number;
  pendentes: number;
  proximaEm: string | null;
}

// ─────────────────────────── Textos para a tela ───────────────────────────

export const TIPOS_AUTOMACAO: { tipo: TipoAutomacao; titulo: string; descricao: string; unidadeTempo: 'antes' | 'depois' }[] = [
  { tipo: 'lembrete_agendamento', titulo: 'Lembrete de agendamento', unidadeTempo: 'antes',
    descricao: 'Avisa o lead antes da consulta, reunião ou visita. A resposta dele pode confirmar ou pedir para remarcar.' },
  { tipo: 'follow_up', titulo: 'Follow-up de lead sem resposta', unidadeTempo: 'depois',
    descricao: 'Se o lead não responder a última mensagem da equipe, manda uma sequência de mensagens até ele responder.' },
  { tipo: 'fora_horario', titulo: 'Mensagem fora do horário', unidadeTempo: 'depois',
    descricao: 'Responde na hora quem escreve fora do horário de atendimento.' },
  { tipo: 'boas_vindas', titulo: 'Boas-vindas', unidadeTempo: 'depois',
    descricao: 'Primeira resposta para quem manda mensagem pela primeira vez.' },
  { tipo: 'pos_venda', titulo: 'Pós-venda', unidadeTempo: 'depois',
    descricao: 'Depois da venda (ou de chegar numa etapa): pedir avaliação no Google, lembrar do retorno, oferecer de novo.' },
];

export const VARIAVEIS_AUTOMACAO: Record<TipoAutomacao, { chave: string; descricao: string }[]> = {
  lembrete_agendamento: [
    { chave: 'data', descricao: 'data do agendamento (25/12)' }, { chave: 'hora', descricao: 'horário (14:30)' },
    { chave: 'dia_semana', descricao: 'dia da semana (quinta-feira)' }, { chave: 'agendamento', descricao: 'consulta, reunião, visita…' },
  ],
  follow_up: [],
  fora_horario: [],
  boas_vindas: [],
  pos_venda: [{ chave: 'link_avaliacao', descricao: 'link de avaliação no Google' }],
};

const DIAS_UTEIS = [1, 2, 3, 4, 5];
const EXPEDIENTE_PADRAO: Expediente = [
  null, { inicio: '08:00', fim: '18:00' }, { inicio: '08:00', fim: '18:00' }, { inicio: '08:00', fim: '18:00' },
  { inicio: '08:00', fim: '18:00' }, { inicio: '08:00', fim: '18:00' }, { inicio: '08:00', fim: '12:00' },
];

/** Ponto de partida ao criar (tudo editável — nada aqui é fixo). */
export function modeloInicial(tipo: TipoAutomacao): { nome: string; config: ConfigAutomacao; passos: Passo[] } {
  switch (tipo) {
    case 'lembrete_agendamento':
      return {
        nome: 'Lembrete de consulta',
        config: {
          tiposAtividade: ['consulta'],
          respostas: {
            ativo: true, confirmar: ['1', 'sim', 'confirmo', 'confirmado'], remarcar: ['2', 'remarcar', 'nao', 'não posso'],
            textoConfirmado: 'Perfeito, {{primeiro_nome}}! Sua {{agendamento}} está confirmada. Até {{dia_semana}}!',
            textoRemarcar: 'Sem problema, {{primeiro_nome}}. Já já alguém da equipe fala com você para remarcar.',
          },
          janela: null,
        } satisfies ConfigLembrete,
        passos: [
          { minutos: 1440, texto: '{{saudacao}}, {{primeiro_nome}}! Passando para lembrar da sua {{agendamento}} amanhã, {{data}} às {{hora}}.\n\nResponda *1* para confirmar ou *2* para remarcar.' },
          { minutos: 120, texto: '{{primeiro_nome}}, sua {{agendamento}} é hoje às {{hora}}. Estamos te esperando!' },
        ],
      };
    case 'follow_up':
      return {
        nome: 'Follow-up de lead sem resposta',
        config: { etapaIds: [], comEtiquetaIds: [], semEtiquetaIds: [], pararSeMudarEtapa: true,
          janela: { dias: DIAS_UTEIS, inicio: '09:00', fim: '19:00' } } satisfies ConfigFollowUp,
        passos: [
          { minutos: 1440, texto: '{{saudacao}}, {{primeiro_nome}}! Conseguiu ver minha última mensagem?' },
          { minutos: 4320, texto: '{{primeiro_nome}}, ainda tem interesse? Posso te ajudar com alguma dúvida?' },
          { minutos: 10080, texto: 'Oi {{primeiro_nome}}, vou deixar seu atendimento em espera por aqui. Quando quiser retomar, é só me chamar!' },
        ],
      };
    case 'fora_horario':
      return {
        nome: 'Fora do horário de atendimento',
        config: { expediente: EXPEDIENTE_PADRAO, intervaloHoras: 12 } satisfies ConfigForaHorario,
        passos: [{ minutos: 0, texto: 'Olá! Recebemos sua mensagem. Nosso atendimento é de segunda a sexta, das 8h às 18h, e sábado até 12h. Assim que abrirmos, respondemos você. 😊' }],
      };
    case 'boas_vindas':
      return {
        nome: 'Boas-vindas',
        config: { pularSeForaHorario: true } satisfies ConfigBoasVindas,
        passos: [{ minutos: 0, texto: '{{saudacao}}! Seja bem-vindo(a) à {{empresa}}. Já vamos te atender — enquanto isso, conte pra gente como podemos ajudar.' }],
      };
    case 'pos_venda':
      return {
        nome: 'Pedido de avaliação no Google',
        config: { gatilho: 'ganho', etapaId: null, linkAvaliacao: null,
          janela: { dias: [1, 2, 3, 4, 5, 6], inicio: '10:00', fim: '19:00' } } satisfies ConfigPosVenda,
        passos: [{ minutos: 4320, texto: '{{primeiro_nome}}, como foi sua experiência com a {{empresa}}? Sua opinião ajuda muito! Se puder, deixe sua avaliação aqui: {{link_avaliacao}}' }],
      };
  }
}

// ─────────────────────────── Horário ───────────────────────────

const minutosDe = (h: Hora) => { const [a, b] = h.split(':'); return Number(a) * 60 + Number(b); };

/** Dia da semana e minuto do dia de um instante, no fuso dado. */
export function horaLocal(t: Date, fuso: string): { dia: number; minuto: number; ano: number; mes: number; dataDia: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: fuso, weekday: 'short', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(t).map((x) => [x.type, x.value]));
  const dia = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p['weekday']!);
  return { dia, minuto: Number(p['hour']) * 60 + Number(p['minute']), ano: Number(p['year']), mes: Number(p['month']), dataDia: Number(p['day']) };
}

/** Instante em que o relógio local (fuso) marca a data e o minuto dados. */
function instanteLocal(ano: number, mes: number, dia: number, minuto: number, fuso: string): Date {
  const palpite = Date.UTC(ano, mes - 1, dia, Math.floor(minuto / 60), minuto % 60);
  const l = horaLocal(new Date(palpite), fuso);
  const comoUtc = Date.UTC(l.ano, l.mes - 1, l.dataDia, Math.floor(l.minuto / 60), l.minuto % 60);
  return new Date(palpite - (comoUtc - palpite));
}

/** Está dentro do expediente? */
export function dentroDoExpediente(t: Date, expediente: Expediente, fuso: string): boolean {
  const l = horaLocal(t, fuso);
  const d = expediente[l.dia];
  return Boolean(d && l.minuto >= minutosDe(d.inicio) && l.minuto < minutosDe(d.fim));
}

/** Empurra o horário para dentro da janela de envio (o próximo início permitido). */
export function ajustarJanela(t: Date, janela: Janela | null, fuso: string): Date {
  if (!janela || !janela.dias.length) return t;
  const ini = minutosDe(janela.inicio);
  const fim = minutosDe(janela.fim);
  if (fim <= ini) return t;
  let atual = t;
  for (let i = 0; i < 9; i++) {
    const l = horaLocal(atual, fuso);
    if (janela.dias.includes(l.dia)) {
      if (l.minuto >= ini && l.minuto < fim) return atual;
      if (l.minuto < ini) return instanteLocal(l.ano, l.mes, l.dataDia, ini, fuso);
    }
    // Vai para o início do dia seguinte (meio-dia + 24 h evita borda de fuso).
    const amanha = instanteLocal(l.ano, l.mes, l.dataDia, 12 * 60, fuso).getTime() + 86400_000;
    const la = horaLocal(new Date(amanha), fuso);
    atual = instanteLocal(la.ano, la.mes, la.dataDia, 0, fuso);
  }
  return t;
}

/** Resposta do lead normalizada: minúsculas, sem acento, sem pontuação nem emoji. */
export function normalizarResposta(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** Minutos → "2 dias", "3 h", "30 min". */
export function descreverMinutos(m: number): string {
  if (m === 0) return 'na hora';
  if (m % 1440 === 0) return `${m / 1440} dia${m === 1440 ? '' : 's'}`;
  if (m % 60 === 0) return `${m / 60} h`;
  return `${m} min`;
}
