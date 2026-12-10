/**
 * Google Agenda: cada pessoa conecta a própria conta. As atividades em que ela
 * é responsável aparecem na agenda dela (só do CRM para o Google).
 */
import { useEffect, useState } from 'react';
import type { GoogleAgendaDTO } from '../../../server/servicos/google-agenda.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dataHora } from '../lib/formato.ts';
import { useAviso } from './base.tsx';

const RETORNOS: Record<string, [string, boolean]> = {
  ok: ['Google Agenda conectado. Suas atividades aparecem lá em até 1 minuto.', false],
  negado: ['A conexão foi cancelada ou a permissão da agenda não foi marcada.', true],
  expirado: ['O tempo para conectar acabou. Tente de novo.', true],
  falhou: ['O Google não concluiu a conexão. Tente de novo em instantes.', true],
};

export function SecaoGoogleAgenda() {
  const avisar = useAviso();
  const carga = useCarga(() => api.get<GoogleAgendaDTO>('/api/google-agenda'), [], 60000);
  const [ocupado, setOcupado] = useState(false);
  const d = carga.dados;

  // Volta do Google: mostra o resultado e limpa o endereço.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const r = q.get('google');
    if (!r) return;
    const aviso = RETORNOS[r];
    if (aviso) avisar(aviso[0], aviso[1] ? { erro: true } : undefined);
    q.delete('google');
    window.history.replaceState(null, '', `${window.location.pathname}${q.size ? `?${q}` : ''}${window.location.hash}`);
    document.getElementById('google-agenda')?.scrollIntoView({ block: 'start' });
  }, []);

  if (!d || !d.disponivel) return null; // servidor sem as chaves do Google: nada a mostrar

  async function conectar() {
    setOcupado(true);
    try {
      const r = await api.post<{ url: string }>('/api/google-agenda/conectar', {});
      window.location.assign(r.url);
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível conectar.', { erro: true });
      setOcupado(false);
    }
  }
  async function sair() {
    if (!window.confirm('Desconectar o Google Agenda? Os eventos já criados continuam na sua agenda, mas param de ser atualizados.')) return;
    try {
      await api.post('/api/google-agenda/desconectar', {});
      await carga.recarregar({ silencioso: true });
      avisar('Google Agenda desconectado');
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível desconectar.', { erro: true });
    }
  }

  return (
    <div className="cartao-secao" id="google-agenda" style={{ marginTop: 20 }}>
      <header><h2>Google Agenda</h2>{d.conectado && <span className="selo selo-ganho">Conectado</span>}</header>
      <div className="corpo">
        <p className="mudo" style={{ margin: 0 }}>
          Suas atividades do CRM (consultas, retornos, reuniões…) aparecem sozinhas na <strong>sua</strong> agenda do Google, com o
          nome e o WhatsApp do contato. Mudou o horário ou cancelou no CRM, muda lá também. É só de ida: o que você mexer
          direto no Google não volta para o CRM. Cada pessoa da equipe conecta a própria conta.
        </p>
        {d.conectado ? (
          <>
            <p style={{ margin: 0 }}>
              Conectado como <strong>{d.email ?? 'sua conta Google'}</strong> · {d.eventos} evento(s) na agenda
              {d.ultimaSyncEm && <span className="mudo"> · atualizado {dataHora(d.ultimaSyncEm)}</span>}
            </p>
            {d.ultimoErro && <div className="alerta alerta-aviso">{d.ultimoErro}</div>}
            <div style={{ display: 'flex', gap: 8 }}>
              {d.ultimoErro && <button className="btn" disabled={ocupado} onClick={() => void conectar()}>Conectar de novo</button>}
              <button className="btn btn-fantasma texto-perigo" onClick={() => void sair()}>Desconectar</button>
            </div>
          </>
        ) : (
          <div><button className="btn btn-primario" disabled={ocupado} onClick={() => void conectar()}>Conectar meu Google Agenda</button></div>
        )}
      </div>
    </div>
  );
}
