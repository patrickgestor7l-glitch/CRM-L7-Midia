/**
 * Mensagem agendada (na conversa) e envio em massa (Contatos → selecionados).
 */
import { useState, type FormEvent } from 'react';
import type { CampanhaDTO, EnvioProgramadoDTO } from '../../../server/compartilhado/tipos.ts';
import { VARIAVEIS } from '../../../server/compartilhado/variaveis.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dataHora } from '../lib/formato.ts';
import { Campo, Modal, useAviso } from './base.tsx';
import { useApoio } from './contexto.tsx';

/** "2026-12-10T09:00" no horário local do navegador. */
function paraCampo(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function amanhaNove(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return paraCampo(d);
}

function DicaVariaveis() {
  return (
    <p className="mudo dica-variaveis">
      Variáveis: {VARIAVEIS.map((v, i) => <span key={v.chave}>{i > 0 && ', '}<code>{`{{${v.chave}}}`}</code></span>)}
    </p>
  );
}

// ─────────────────────────── Mensagem agendada ───────────────────────────

export function ModalAgendar({ conversaId, textoInicial, real, fechar, aoAgendar }: {
  conversaId: string; textoInicial: string; real: boolean; fechar: () => void; aoAgendar: () => void;
}) {
  const avisar = useAviso();
  const [texto, setTexto] = useState(textoInicial);
  const [quando, setQuando] = useState(amanhaNove());
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setEnviando(true);
    setErro(null);
    try {
      const d = new Date(quando);
      await api.post(`/api/conversas/${conversaId}/agendar`, { texto, enviarEm: d.toISOString() });
      avisar(`Mensagem agendada para ${dataHora(d.toISOString())}`);
      aoAgendar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível agendar.');
      setEnviando(false);
    }
  }

  return (
    <Modal titulo="Agendar mensagem" fechar={fechar}
      descricao={real ? 'Sai pelo WhatsApp no horário escolhido, mesmo com o CRM fechado.' : 'O WhatsApp não está conectado: no horário, ela fica registrada como simulada.'}>
      <form onSubmit={salvar}>
        <Campo id="ag-texto" rotulo="Mensagem">
          <textarea id="ag-texto" className="entrada" rows={4} required maxLength={4000} value={texto} onChange={(e) => setTexto(e.target.value)} />
        </Campo>
        <DicaVariaveis />
        <Campo id="ag-quando" rotulo="Enviar em">
          <input id="ag-quando" className="entrada" type="datetime-local" required value={quando} min={paraCampo(new Date())}
            onChange={(e) => setQuando(e.target.value)} />
        </Campo>
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={enviando || !texto.trim() || !quando}>{enviando ? 'Agendando…' : 'Agendar'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** As mensagens agendadas da conversa, acima da caixa de escrever. */
export function AgendadasConversa({ conversaId, versao }: { conversaId: string; versao: number }) {
  const avisar = useAviso();
  const { sessao } = useApoio();
  const carga = useCarga(() => api.get<EnvioProgramadoDTO[]>(`/api/conversas/${conversaId}/agendadas`), [conversaId, versao], 15000);
  const lista = carga.dados ?? [];
  if (!lista.length) return null;
  const pode = (p: EnvioProgramadoDTO) => sessao.permissoes.atribuirConversas || p.autorId === sessao.usuario.id;

  async function cancelar(p: EnvioProgramadoDTO) {
    try {
      await api.post(`/api/agendadas/${p.id}/cancelar`, {});
      avisar('Mensagem agendada cancelada');
      await carga.recarregar({ silencioso: true });
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível cancelar.', { erro: true });
    }
  }

  return (
    <ul className="agendadas" aria-label="Mensagens agendadas">
      {lista.map((p) => (
        <li key={p.id} className={p.estado === 'falha' ? 'falhou' : undefined}>
          <span className="quando-agendada">🕒 {p.estado === 'falha' ? 'Não enviada' : dataHora(p.enviarEm)}</span>
          <span className="texto-agendada" title={p.texto}>{p.texto}</span>
          {p.erro && <span className="erro-agendada">{p.erro}</span>}
          {p.estado !== 'processando' && pode(p) && (
            <button type="button" className="btn btn-pequeno btn-fantasma" onClick={() => void cancelar(p)}>Cancelar</button>
          )}
        </li>
      ))}
    </ul>
  );
}

// ─────────────────────────── Envio em massa ───────────────────────────

export function ModalCampanha({ contatos, fechar, aoCriar }: { contatos: string[]; fechar: () => void; aoCriar: () => void }) {
  const avisar = useAviso();
  const [nome, setNome] = useState('');
  const [texto, setTexto] = useState('');
  const [agendar, setAgendar] = useState(false);
  const [quando, setQuando] = useState(amanhaNove());
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const minutos = Math.max(1, Math.ceil(contatos.length / 10));

  async function criar(e: FormEvent) {
    e.preventDefault();
    setEnviando(true);
    setErro(null);
    try {
      const r = await api.post<{ destinatarios: number; ignorados: number; terminaPrevistoEm: string }>('/api/campanhas', {
        nome, texto, contatos, inicioEm: agendar ? new Date(quando).toISOString() : null,
      });
      avisar(`Envio programado para ${r.destinatarios} contato(s)${r.ignorados ? ` (${r.ignorados} pediram para não receber e ficaram de fora)` : ''}. Acompanhe em Configurações → Envios em massa.`);
      aoCriar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível programar o envio.');
      setEnviando(false);
    }
  }

  return (
    <Modal titulo={`Enviar mensagem para ${contatos.length} contato(s)`} fechar={fechar}
      descricao={`Sai aos poucos: no máximo 10 por minuto, com intervalo aleatório, para proteger o número. Leva cerca de ${minutos} min.`}>
      <form onSubmit={criar}>
        <Campo id="cp-nome-envio" rotulo="Nome do envio (só para você identificar)">
          <input id="cp-nome-envio" className="entrada" required maxLength={80} placeholder="Promoção de dezembro" value={nome} onChange={(e) => setNome(e.target.value)} />
        </Campo>
        <Campo id="cp-texto" rotulo="Mensagem">
          <textarea id="cp-texto" className="entrada" rows={5} required maxLength={4000} value={texto} onChange={(e) => setTexto(e.target.value)}
            placeholder="Oi {{primeiro_nome}}, {{saudacao}}! …" />
        </Campo>
        <DicaVariaveis />
        <label className="linha-interruptor" style={{ marginBottom: 10 }}>
          <input type="checkbox" checked={agendar} onChange={(e) => setAgendar(e.target.checked)} />
          <span>Começar mais tarde</span>
        </label>
        {agendar && (
          <Campo id="cp-quando" rotulo="Começar em">
            <input id="cp-quando" className="entrada" type="datetime-local" required value={quando} min={paraCampo(new Date())}
              onChange={(e) => setQuando(e.target.value)} />
          </Campo>
        )}
        <div className="alerta alerta-aviso">
          Mande só para quem conhece a sua empresa. Muitas pessoas bloqueando ou denunciando o número pode fazer o WhatsApp bani-lo.
          Contatos que pediram para não receber mensagens ficam de fora.
        </div>
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={enviando || !nome.trim() || !texto.trim()}>
            {enviando ? 'Programando…' : agendar ? 'Agendar envio' : 'Começar envio'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function SecaoCampanhas() {
  const avisar = useAviso();
  const carga = useCarga(() => api.get<CampanhaDTO[]>('/api/campanhas'), [], 10000);
  const lista = carga.dados ?? [];

  async function cancelar(c: CampanhaDTO) {
    if (!window.confirm(`Parar o envio “${c.nome}”? As ${c.pendentes} mensagem(ns) que ainda não saíram serão canceladas.`)) return;
    try {
      await api.post(`/api/campanhas/${c.id}/cancelar`, {});
      avisar('Envio parado');
      await carga.recarregar({ silencioso: true });
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível parar.', { erro: true });
    }
  }

  return (
    <div className="cartao-secao" style={{ marginTop: 20 }}>
      <header><h2>Envios em massa</h2></header>
      <div className="corpo">
        <p className="mudo" style={{ margin: 0 }}>
          Para enviar, selecione os contatos em <strong>Contatos</strong> (dá para filtrar por etiqueta) e clique em “Enviar mensagem”.
          As mensagens saem no máximo 10 por minuto.
        </p>
        {lista.length > 0 && (
          <ul className="lista-config">
            {lista.map((c) => {
              const feitos = c.enviados + c.falhas + c.cancelados;
              return (
                <li key={c.id} className="item-campanha">
                  <div className="campanha-topo">
                    <strong>{c.nome}</strong>
                    <span className="mudo">por {c.autorNome} · {dataHora(c.criadaEm)}</span>
                    {c.pendentes > 0 && !c.canceladaEm && (
                      <button className="btn btn-pequeno btn-fantasma texto-perigo" onClick={() => void cancelar(c)}>Parar envio</button>
                    )}
                  </div>
                  <span className="barra-linha" aria-hidden="true"><span style={{ width: `${c.total ? (feitos / c.total) * 100 : 0}%` }} /></span>
                  <span className="mudo campanha-numeros">
                    {c.enviados} de {c.total} enviadas
                    {c.falhas > 0 && ` · ${c.falhas} com falha`}
                    {c.cancelados > 0 && ` · ${c.cancelados} canceladas`}
                    {c.pendentes > 0 && c.terminaEm && ` · termina por volta de ${dataHora(c.terminaEm)}`}
                    {c.pendentes > 0 && c.proximoEm && Date.parse(c.proximoEm) > Date.now() + 60_000 && ` · começa ${dataHora(c.proximoEm)}`}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
