/**
 * Dados de apoio que quase toda tela usa: sessão, equipe e funil.
 * Carregados uma vez e compartilhados — evita uma chamada por componente.
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { PipelineDTO, SessaoDTO, UsuarioDTO } from '../../../server/compartilhado/tipos.ts';

export interface Apoio {
  sessao: SessaoDTO;
  usuarios: UsuarioDTO[];
  /** Funil principal (onde entra o lead novo). */
  funil: PipelineDTO;
  /** Todos os funis, o principal primeiro. */
  funis: PipelineDTO[];
  /** Busca de novo os funis depois de criar, renomear ou apagar funil/etapa. */
  recarregarFunis: () => Promise<void>;
  sair: () => Promise<void>;
  /** Avisa a navegação lateral que algo mudou (ex.: contador de não respondidas). */
  sinalizarMudanca: () => void;
  versao: number;
}

const Ctx = createContext<Apoio | null>(null);

export function ProvedorApoio({ valor, children }: { valor: Apoio; children: ReactNode }) {
  return <Ctx.Provider value={valor}>{children}</Ctx.Provider>;
}

export function useApoio(): Apoio {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApoio fora do provedor');
  return v;
}
