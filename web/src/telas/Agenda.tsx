/**
 * Agenda: as próximas ações de todos os leads, para ninguém ser esquecido.
 * Atrasadas primeiro; "Minhas" por padrão, "Toda a equipe" para quem gerencia.
 */
import { SecaoGoogleAgenda } from '../componentes/google-agenda.tsx';
import type { AtividadeDTO } from '../../../server/compartilhado/tipos.ts';
import { api } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { definirParametro, navegar, useLocal } from '../lib/navegacao.ts';
import { Carregando, Falha, Vazio } from '../componentes/base.tsx';
import { useApoio } from '../componentes/contexto.tsx';
import { useState } from 'react';
import { avisarAgenda, ItemAtividade, OfertaProxima } from '../componentes/atividades.tsx';

type Periodo = 'atrasadas' | 'hoje' | 'proximas' | 'concluidas';

const ABAS: { valor: Periodo; rotulo: string; vazio: string }[] = [
  { valor: 'atrasadas', rotulo: 'Atrasadas', vazio: 'Nenhuma atividade atrasada. Tudo em dia.' },
  { valor: 'hoje', rotulo: 'Hoje', vazio: 'Nada mais marcado para hoje.' },
  { valor: 'proximas', rotulo: 'Próximos dias', vazio: 'Nada agendado para os próximos dias.' },
  { valor: 'concluidas', rotulo: 'Concluídas', vazio: 'Nenhuma atividade concluída ainda.' },
];

export function Agenda() {
  const { busca } = useLocal();
  const { versao } = useApoio();
  const periodo = (ABAS.some((a) => a.valor === busca.get('aba')) ? busca.get('aba') : 'atrasadas') as Periodo;
  const quem = busca.get('quem') === 'todos' ? 'todos' : 'eu';
  const [encerrada, setEncerrada] = useState<AtividadeDTO | null>(null);

  const carga = useCarga(
    () => api.get<AtividadeDTO[]>(`/api/atividades?periodo=${periodo}&responsavel=${quem}`),
    [periodo, quem, versao], 30000,
  );
  const resumo = useCarga(
    () => api.get<{ atrasadas: number; hoje: number }>(`/api/atividades/resumo${quem === 'todos' ? '?responsavel=todos' : ''}`),
    [quem, versao], 30000,
  );

  const abrir = (a: AtividadeDTO) => navegar(a.conversaId ? `/caixa?c=${a.conversaId}` : `/contatos/${a.contatoId}`);
  const contador = (p: Periodo) => (p === 'atrasadas' ? resumo.dados?.atrasadas : p === 'hoje' ? resumo.dados?.hoje : undefined);
  const aba = ABAS.find((a) => a.valor === periodo)!;

  return (
    <div className="pagina agenda">
      <div className="barra-agenda">
        <div className="abas" role="tablist" aria-label="Período">
          {ABAS.map((a) => (
            <button key={a.valor} role="tab" aria-selected={a.valor === periodo}
              className={a.valor === 'atrasadas' && (contador('atrasadas') ?? 0) > 0 ? 'aba-alerta' : undefined}
              onClick={() => definirParametro('aba', a.valor === 'atrasadas' ? null : a.valor)}>
              {a.rotulo}{contador(a.valor) ? <span className="contador num">{contador(a.valor)}</span> : null}
            </button>
          ))}
        </div>
        <select className="entrada seletor-quem" aria-label="De quem" value={quem}
          onChange={(e) => definirParametro('quem', e.target.value === 'todos' ? 'todos' : null)}>
          <option value="eu">Minhas atividades</option>
          <option value="todos">Toda a equipe</option>
        </select>
      </div>
      {encerrada && (
        <div className="lista-agenda" style={{ marginBottom: 12 }}>
          <OfertaProxima de={encerrada} fechar={() => setEncerrada(null)}
            aoSalvar={() => { void carga.recarregar({ silencioso: true }); void resumo.recarregar({ silencioso: true }); avisarAgenda(); }} />
        </div>
      )}
      {carga.erro ? <Falha erro={carga.erro} tentar={() => void carga.recarregar()} />
        : !carga.dados ? <Carregando />
          : carga.dados.length === 0 ? (
            <Vazio titulo={aba.vazio}
              texto="Agende a próxima ação de cada lead pelo painel da conversa (seção “Próxima ação”) ou pela página do contato." />
          ) : (
            <ul className="lista-atividades lista-agenda">
              {carga.dados.map((a) => (
                <ItemAtividade key={a.id} a={a} mostrarContato abrirContato={() => abrir(a)} aoEncerrar={setEncerrada}
                  aoMudar={() => { void carga.recarregar({ silencioso: true }); void resumo.recarregar({ silencioso: true }); avisarAgenda(); }} />
              ))}
            </ul>
          )}
      <SecaoGoogleAgenda />
    </div>
  );
}
