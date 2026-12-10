/**
 * Configurações → Distribuição de leads: liga o rodízio e escolhe quem recebe.
 */
import type { DistribuicaoDTO } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { useAviso } from './base.tsx';

const PAPEL: Record<string, string> = { admin: 'Administração', supervisor: 'Supervisão', atendente: 'Atendimento' };

export function SecaoDistribuicao() {
  const avisar = useAviso();
  const carga = useCarga(() => api.get<DistribuicaoDTO>('/api/distribuicao'), []);
  const d = carga.dados;

  async function mudar(fn: () => Promise<DistribuicaoDTO>, ok: string) {
    try {
      const novo = await fn();
      carga.definir(() => novo);
      avisar(ok);
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível salvar.', { erro: true });
    }
  }

  return (
    <div className="cartao-secao" style={{ marginTop: 20 }}>
      <header><h2>Distribuição de leads</h2></header>
      <div className="corpo">
        <p className="mudo" style={{ margin: 0 }}>
          Cada lead novo que chega pelo WhatsApp vai para a próxima pessoa da lista, em rodízio — esteja ela com o CRM aberto ou não.
          Contato que já tem atendente continua com ele.
        </p>
        {!d ? <p className="mudo">Carregando…</p> : (
          <>
            <label className="linha-interruptor">
              <input type="checkbox" checked={d.ativa}
                onChange={(e) => void mudar(() => api.patch('/api/distribuicao', { ativa: e.target.checked }),
                  e.target.checked ? 'Distribuição ligada' : 'Distribuição desligada')} />
              <span><strong>Distribuir leads novos automaticamente</strong>
                <small className="mudo">{d.ativa ? 'Ligada.' : 'Desligada: lead novo chega sem responsável, como hoje.'}</small></span>
            </label>
            <fieldset className="lista-recebem">
              <legend className="rotulo">Quem recebe leads</legend>
              {d.usuarios.map((u) => (
                <label key={u.id} className="item-recebe">
                  <input type="checkbox" checked={u.recebeLeads}
                    onChange={(e) => void mudar(() => api.patch(`/api/distribuicao/usuarios/${u.id}`, { recebeLeads: e.target.checked }),
                      e.target.checked ? `${u.nome} entrou no rodízio` : `${u.nome} saiu do rodízio`)} />
                  <span>{u.nome} <small className="mudo">· {PAPEL[u.papel]}</small></span>
                  {d.ativa && d.proximo?.id === u.id && <span className="selo selo-proximo">Próximo a receber</span>}
                </label>
              ))}
            </fieldset>
            {d.ativa && !d.proximo && (
              <div className="alerta alerta-aviso" role="status">Ninguém está marcado para receber: os leads novos vão chegar sem responsável.</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
