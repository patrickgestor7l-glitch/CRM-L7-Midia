/**
 * Tela de Configurações — conexão WhatsApp self-service.
 *
 * Apenas administradores veem/usam os botões de conectar e desconectar.
 * A tela é acessível a todos para consultar o status da integração.
 *
 * Fluxo:
 *   1. Sem instância → botão "Conectar WhatsApp" (admin)
 *   2. Conectando → exibe QR code + polling do status a cada 3s; o QR é
 *      renovado sozinho (o do WhatsApp vence em poucos segundos)
 *   3. Conectado → mostra número + botão "Desconectar"
 *   4. Hibernado → mostra status + botão "Reconectar"
 *   5. Desconectado (com instância existente) → botão "Reconectar"
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { InstanciaDTO } from '../../../server/servicos/instancias.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useApoio } from '../componentes/contexto.tsx';
import { Carregando } from '../componentes/base.tsx';
import { SecaoRespostasRapidas } from '../componentes/respostas.tsx';
import { SecaoCampos, SecaoEtiquetas } from '../componentes/etiquetas.tsx';
import { SecaoDistribuicao } from '../componentes/distribuicao.tsx';
import { SecaoCampanhas } from '../componentes/programados.tsx';
import { SecaoMeta, SecaoRegrasMeta } from '../componentes/meta.tsx';
import { SecaoEquipe } from '../componentes/equipe.tsx';
import { SecaoAnunciosMeta, SecaoAparencia } from '../componentes/aparencia.tsx';
import { SecaoGoogleAgenda } from '../componentes/google-agenda.tsx';

type StatusTela =
  | { tipo: 'carregando' }
  | { tipo: 'erro'; mensagem: string }
  | { tipo: 'sem_instancia' }
  | { tipo: 'instancia'; instancia: InstanciaDTO; qrcode?: string | null };

const STATUS_LABELS: Record<string, { texto: string; classe: string }> = {
  conectado: { texto: 'Conectado', classe: 'selo-ganho' },
  conectando: { texto: 'Conectando…', classe: 'selo-aguardando' },
  desconectado: { texto: 'Desconectado', classe: 'selo-perdido' },
  hibernado: { texto: 'Hibernado', classe: 'selo-aguardando' },
};

export function Configuracoes() {
  const { sessao } = useApoio();
  const ehAdmin = sessao.permissoes.gerenciarConfig;
  const [estado, setEstado] = useState<StatusTela>({ tipo: 'carregando' });
  const [carregandoAcao, setCarregandoAcao] = useState(false);
  const [erroAcao, setErroAcao] = useState<string | null>(null);
  const [nome, setNome] = useState(sessao.empresa.nome);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const limparPoll = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  const carregarStatus = useCallback(async () => {
    try {
      const r = await api.get<InstanciaDTO | null>('/api/whatsapp/status');
      if (!r) {
        setEstado({ tipo: 'sem_instancia' });
        limparPoll();
      } else {
        // O status não traz o QR: mantém o que já está na tela enquanto conecta
        // (antes o QR era apagado no primeiro ciclo e a tela travava em "Aguardando").
        setEstado((ant) => ({
          tipo: 'instancia',
          instancia: r,
          qrcode: r.statusConexao === 'conectando' && ant.tipo === 'instancia' ? ant.qrcode : null,
        }));
        // Se conectou, para o polling
        if (r.statusConexao === 'conectado') limparPoll();
      }
    } catch (e) {
      setEstado({ tipo: 'erro', mensagem: e instanceof ErroApi ? e.message : 'Erro ao carregar status.' });
      limparPoll();
    }
  }, [limparPoll]);

  useEffect(() => {
    void carregarStatus();
    return limparPoll;
  }, [carregarStatus, limparPoll]);

  // Polling enquanto está conectando (esperando QR code ser escaneado)
  const iniciarPoll = useCallback(() => {
    limparPoll();
    pollRef.current = setInterval(() => void carregarStatus(), 3000);
  }, [carregarStatus, limparPoll]);

  // Enquanto conecta, busca o QR vigente: logo de cara se ainda não há QR na
  // tela, e depois a cada 15 s (o WhatsApp troca o QR a cada ~20 s).
  const conectando = estado.tipo === 'instancia' && estado.instancia.statusConexao === 'conectando';
  const temQr = estado.tipo === 'instancia' && Boolean(estado.qrcode);
  useEffect(() => {
    if (!conectando || !ehAdmin) return;
    let ativo = true;
    async function renovar() {
      try {
        const r = await api.get<{ qrcode: string | null; statusConexao: string }>('/api/whatsapp/qrcode');
        if (ativo && r.qrcode) {
          setEstado((ant) => (ant.tipo === 'instancia' && ant.instancia.statusConexao === 'conectando' ? { ...ant, qrcode: r.qrcode } : ant));
        }
      } catch { /* o polling de status continua; tenta de novo no próximo ciclo */ }
    }
    if (!temQr) void renovar();
    const t = setInterval(() => void renovar(), temQr ? 15000 : 4000);
    return () => { ativo = false; clearInterval(t); };
  }, [conectando, temQr, ehAdmin]);

  async function conectar() {
    setCarregandoAcao(true);
    setErroAcao(null);
    try {
      const r = await api.post<InstanciaDTO & { qrcode?: string | null }>('/api/whatsapp/conectar', { nome });
      setEstado({ tipo: 'instancia', instancia: r, qrcode: r.qrcode });
      iniciarPoll();
    } catch (e) {
      setErroAcao(e instanceof ErroApi ? e.message : 'Erro ao conectar.');
    } finally {
      setCarregandoAcao(false);
    }
  }

  async function reconectar() {
    setCarregandoAcao(true);
    setErroAcao(null);
    try {
      const r = await api.post<{ qrcode?: string | null; statusConexao: string }>('/api/whatsapp/reconectar');
      if (estado.tipo === 'instancia') {
        setEstado({ tipo: 'instancia', instancia: { ...estado.instancia, statusConexao: 'conectando' }, qrcode: r.qrcode });
      }
      iniciarPoll();
    } catch (e) {
      setErroAcao(e instanceof ErroApi ? e.message : 'Erro ao reconectar.');
    } finally {
      setCarregandoAcao(false);
    }
  }

  async function desconectar() {
    if (!confirm('Desconectar o WhatsApp? As conversas existentes serão mantidas.')) return;
    setCarregandoAcao(true);
    setErroAcao(null);
    try {
      await api.post('/api/whatsapp/desconectar');
      limparPoll();
      setEstado({ tipo: 'sem_instancia' });
    } catch (e) {
      setErroAcao(e instanceof ErroApi ? e.message : 'Erro ao desconectar.');
    } finally {
      setCarregandoAcao(false);
    }
  }

  return (
    <div className="pagina">
      <h2 style={{ margin: '0 0 20px', fontSize: 18 }}>Configurações</h2>

      <div className="cartao-secao">
        <header>
          <h2>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: -3, marginRight: 6 }}>
              <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
            </svg>
            WhatsApp
          </h2>
          {estado.tipo === 'instancia' && (
            <span className={`selo ${STATUS_LABELS[estado.instancia.statusConexao]?.classe ?? 'selo-aberto'}`}>
              {STATUS_LABELS[estado.instancia.statusConexao]?.texto ?? estado.instancia.statusConexao}
            </span>
          )}
        </header>

        <div className="corpo">
          {estado.tipo === 'carregando' && <Carregando linhas={2} />}

          {estado.tipo === 'erro' && (
            <div className="alerta alerta-erro">{estado.mensagem}</div>
          )}

          {estado.tipo === 'sem_instancia' && (
            <>
              <p style={{ margin: 0, color: 'var(--tinta-2)' }}>
                Conecte o WhatsApp da sua empresa para receber e enviar mensagens pelo CRM.
              </p>
              {ehAdmin ? (
                <div style={{ display: 'grid', gap: 12, maxWidth: 360 }}>
                  <div className="campo">
                    <label htmlFor="nome-instancia">Nome da instância</label>
                    <input
                      id="nome-instancia"
                      className="entrada"
                      value={nome}
                      onChange={(e) => setNome(e.target.value)}
                      placeholder="Ex: WhatsApp Vendas"
                    />
                  </div>
                  {erroAcao && <div className="alerta alerta-erro">{erroAcao}</div>}
                  <button className="btn btn-primario" onClick={() => void conectar()} disabled={carregandoAcao || !nome.trim()}>
                    {carregandoAcao ? 'Conectando…' : 'Conectar WhatsApp'}
                  </button>
                </div>
              ) : (
                <p className="mudo" style={{ margin: 0 }}>Apenas administradores podem conectar o WhatsApp.</p>
              )}
            </>
          )}

          {estado.tipo === 'instancia' && (
            <>
              {/* QR Code — exibido enquanto está conectando */}
              {estado.instancia.statusConexao === 'conectando' && estado.qrcode && (
                <div className="config-qr">
                  <p style={{ margin: '0 0 12px', fontWeight: 600 }}>Escaneie o QR code com seu WhatsApp</p>
                  <div className="config-qr-img">
                    <img
                      src={estado.qrcode.startsWith('data:') ? estado.qrcode : `data:image/png;base64,${estado.qrcode}`}
                      alt="QR code para conexão WhatsApp"
                      width={280}
                      height={280}
                    />
                  </div>
                  <p className="mudo" style={{ margin: '12px 0 0', fontSize: 13 }}>
                    Abra o WhatsApp no celular → Configurações → Aparelhos conectados → Conectar aparelho
                  </p>
                </div>
              )}

              {estado.instancia.statusConexao === 'conectando' && !estado.qrcode && (
                <div className="alerta alerta-info">
                  Aguardando QR code… Isso pode levar alguns segundos.
                </div>
              )}

              {/* Info da instância */}
              <div className="config-info">
                <div className="config-info-linha">
                  <span className="rotulo">Instância</span>
                  <span>{estado.instancia.nome}</span>
                </div>
                {estado.instancia.numero && (
                  <div className="config-info-linha">
                    <span className="rotulo">Número</span>
                    <span>{estado.instancia.numero}</span>
                  </div>
                )}
                <div className="config-info-linha">
                  <span className="rotulo">Webhook</span>
                  <span>{estado.instancia.webhookConfigurado ? 'Configurado ✓' : 'Pendente'}</span>
                </div>
              </div>

              {erroAcao && <div className="alerta alerta-erro">{erroAcao}</div>}

              {/* Ações */}
              {ehAdmin && (
                <div className="linha-acoes">
                  {(estado.instancia.statusConexao === 'desconectado' || estado.instancia.statusConexao === 'hibernado') && (
                    <button className="btn btn-primario" onClick={() => void reconectar()} disabled={carregandoAcao}>
                      {carregandoAcao ? 'Reconectando…' : 'Reconectar'}
                    </button>
                  )}
                  {estado.instancia.statusConexao === 'conectando' && (
                    <button className="btn" onClick={() => void reconectar()} disabled={carregandoAcao}>
                      {carregandoAcao ? 'Gerando…' : 'Gerar novo QR'}
                    </button>
                  )}
                  {estado.instancia.statusConexao === 'conectado' && (
                    <button className="btn btn-perigo" onClick={() => void desconectar()} disabled={carregandoAcao}>
                      {carregandoAcao ? 'Desconectando…' : 'Desconectar'}
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {sessao.usuario.papel === 'admin' && <SecaoEquipe />}
      <SecaoDistribuicao />
      <SecaoCampanhas />
      <SecaoAparencia />
      <SecaoGoogleAgenda />
      {ehAdmin && <div id="anuncios"><SecaoAnunciosMeta /></div>}
      <SecaoMeta />
      <SecaoRegrasMeta />
      <SecaoRespostasRapidas />
      <SecaoEtiquetas />
      <SecaoCampos />
    </div>
  );
}
