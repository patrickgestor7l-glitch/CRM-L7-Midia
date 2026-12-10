/**
 * Variáveis das respostas rápidas ({{nome}}, {{primeiro_nome}}, ...).
 * Usado na tela (troca antes de enviar) e nos testes. Sem dependências.
 */

export interface DadosVariaveis {
  nomeContato: string | null;
  atendente: string | null;
  empresa: string | null;
}

export const VARIAVEIS: { chave: string; descricao: string }[] = [
  { chave: 'nome', descricao: 'nome do lead' },
  { chave: 'primeiro_nome', descricao: 'primeiro nome do lead' },
  { chave: 'atendente', descricao: 'seu nome' },
  { chave: 'empresa', descricao: 'nome da empresa' },
  { chave: 'saudacao', descricao: 'bom dia / boa tarde / boa noite' },
];

export function saudacao(agora: Date = new Date()): string {
  const h = agora.getHours();
  return h < 12 ? 'bom dia' : h < 18 ? 'boa tarde' : 'boa noite';
}

/**
 * Troca as variáveis. Sem o nome do lead, {{nome}} some sem deixar espaço
 * duplo nem vírgula solta ("Olá {{nome}}, tudo bem?" → "Olá, tudo bem?").
 * Variável desconhecida fica como está, para a pessoa ver e corrigir.
 */
export function aplicarVariaveis(texto: string, d: DadosVariaveis, agora: Date = new Date()): string {
  const nome = d.nomeContato?.trim() || '';
  const valores: Record<string, string> = {
    nome,
    primeiro_nome: nome.split(/\s+/)[0] ?? '',
    atendente: d.atendente?.trim().split(/\s+/)[0] ?? '',
    empresa: d.empresa?.trim() ?? '',
    saudacao: saudacao(agora),
  };
  return texto
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (todo, chave: string) => {
      const k = chave.toLowerCase();
      return k in valores ? valores[k]! : todo;
    })
    .replace(/[ \t]+([,.!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
