/**
 * Vigia de novidades (mensagem nova, atividade vencendo) e a janela de
 * "Notificações e aplicativo" (som, avisos, instalar o CRM).
 */
import { useEffect, useRef, useState } from 'react';
import type { AtividadeDTO, ConversaResumoDTO, SessaoDTO } from '../../../server/compartilhado/tipos.ts';
import { api } from '../lib/api.ts';
import { navegar } from '../lib/navegacao.ts';
import { nomeOuTelefone } from '../lib/formato.ts';
import {
  lerPrefs, mostrarAviso, pedirPermissao, permissaoAviso, salvarPrefs, suportaAviso, tocarSom,
  type PrefsNotificacao,
} from '../lib/notificacoes.ts';
import { Modal } from './base.tsx';
import { rotuloTipo } from './atividades.tsx';

function usePrefs(): PrefsNotificacao {
  const [p, setP] = useState(lerPrefs);
  useEffect(() => {
    const f = () => setP(lerPrefs());
    window.addEventListener('crm:prefs-notificacao', f);
    return () => window.removeEventListener('crm:prefs-notificacao', f);
  }, []);
  return p;
}

const abertaNaTela = (conversaId: string) =>
  document.visibilityState === 'visible' && new URLSearchParams(location.search).get('c') === conversaId;

/**
 * Consulta a cada 10 s as conversas aguardando resposta e a cada minuto as
 * atividades. A primeira leitura só marca o ponto de partida: o que já estava
 * lá ao abrir o CRM não dispara aviso.
 */
export function useVigiaNovidades(sessao: SessaoDTO) {
  const prefs = usePrefs();
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const vistas = useRef<Map<string, string> | null>(null);
  const ultimaChecagem = useRef(Date.now());

  // Clique num aviso: abre a conversa.
  useEffect(() => {
    const f = (e: Event) => navegar((e as CustomEvent<string>).detail);
    window.addEventListener('crm:abrir', f);
    return () => window.removeEventListener('crm:abrir', f);
  }, []);

  useEffect(() => {
    let vivo = true;
    const ehAtendente = sessao.usuario.papel === 'atendente';

    async function mensagens() {
      let r: { conversas: ConversaResumoDTO[]; contadores: { nao_respondidas: number } };
      try { r = await api.get('/api/conversas?aba=nao_respondidas'); } catch { return; }
      if (!vivo) return;
      const n = r.contadores.nao_respondidas;
      document.title = n > 0 ? `(${n}) CRM L7` : 'CRM L7';
      const antes = vistas.current;
      const agora = new Map(r.conversas.map((c) => [c.id, c.ultimaMensagemEm ?? '']));
      vistas.current = agora;
      if (!antes) return;
      const novas = r.conversas.filter((c) => {
        const anterior = antes.get(c.id);
        const nova = anterior === undefined || (c.ultimaMensagemEm ?? '') > anterior;
        // Atendente é avisado do que é dele ou ainda não tem dono.
        const minha = !ehAtendente || !c.responsavelId || c.responsavelId === sessao.usuario.id;
        return nova && minha && !abertaNaTela(c.id);
      });
      if (!novas.length) return;
      const p = prefsRef.current;
      if (p.som) tocarSom();
      if (p.aviso && document.visibilityState !== 'visible') {
        for (const c of novas.slice(0, 3)) {
          void mostrarAviso(nomeOuTelefone(c.contatoNome, c.contatoTelefone), c.previa ?? 'Nova mensagem', `/caixa?c=${c.id}`, `conversa-${c.id}`);
        }
      }
    }

    async function atividades() {
      const desde = ultimaChecagem.current;
      const agora = Date.now();
      ultimaChecagem.current = agora;
      let lista: AtividadeDTO[];
      try { lista = await api.get('/api/atividades?periodo=pendentes&responsavel=eu'); } catch { return; }
      if (!vivo) return;
      const venceram = lista.filter((a) => { const t = new Date(a.venceEm).getTime(); return t > desde && t <= agora; });
      if (!venceram.length) return;
      const p = prefsRef.current;
      if (p.som) tocarSom();
      window.dispatchEvent(new Event('crm:agenda'));
      if (p.aviso) {
        for (const a of venceram.slice(0, 3)) {
          void mostrarAviso(`Hora de: ${rotuloTipo(a.tipo)}`, `${a.contatoNome || a.contatoTelefone}${a.titulo ? ` — ${a.titulo}` : ''}`,
            a.conversaId ? `/caixa?c=${a.conversaId}` : `/contatos/${a.contatoId}`, `atividade-${a.id}`);
        }
      }
    }

    void mensagens();
    const t1 = setInterval(() => void mensagens(), 10000);
    const t2 = setInterval(() => void atividades(), 60000);
    return () => { vivo = false; clearInterval(t1); clearInterval(t2); document.title = 'CRM L7'; };
  }, [sessao.usuario.id, sessao.usuario.papel]);
}

// ─────────────────────────── Instalar como aplicativo ───────────────────────────

interface EventoInstalar extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
let pedidoInstalar: EventoInstalar | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pedidoInstalar = e as EventoInstalar; });
}
const instalado = () => window.matchMedia('(display-mode: standalone)').matches
  || (navigator as Navigator & { standalone?: boolean }).standalone === true;
const ehIphone = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

// ─────────────────────────── Janela de preferências ───────────────────────────

export function ModalNotificacoes({ fechar, sair }: { fechar: () => void; sair: () => void }) {
  const prefs = usePrefs();
  const [permissao, setPermissao] = useState(permissaoAviso);
  const [podeInstalar, setPodeInstalar] = useState(!!pedidoInstalar);
  useEffect(() => {
    const f = () => setPodeInstalar(true);
    window.addEventListener('beforeinstallprompt', f);
    return () => window.removeEventListener('beforeinstallprompt', f);
  }, []);

  async function ligarAviso(ligar: boolean) {
    if (!ligar) { salvarPrefs({ ...prefs, aviso: false }); return; }
    const ok = await pedirPermissao();
    setPermissao(permissaoAviso());
    salvarPrefs({ ...prefs, aviso: ok });
    if (ok) void mostrarAviso('Avisos ligados', 'Você será avisado de mensagens novas e atividades vencendo.', '/caixa', 'teste');
  }

  async function instalar() {
    if (!pedidoInstalar) return;
    await pedidoInstalar.prompt();
    await pedidoInstalar.userChoice.catch(() => undefined);
    pedidoInstalar = null;
    setPodeInstalar(false);
  }

  return (
    <Modal titulo="Notificações e aplicativo" fechar={fechar}
      descricao="Vale só para este aparelho e este navegador. Cada pessoa da equipe escolhe no seu.">
      <form onSubmit={(e) => { e.preventDefault(); fechar(); }}>
        <label className="opcao-check">
          <input type="checkbox" checked={prefs.som} onChange={(e) => { salvarPrefs({ ...prefs, som: e.target.checked }); if (e.target.checked) tocarSom(); }} />
          <span><strong>Tocar um som</strong><small>Quando chega mensagem nova ou vence uma atividade sua.</small></span>
        </label>
        <label className="opcao-check">
          <input type="checkbox" checked={prefs.aviso && permissao === 'granted'} disabled={!suportaAviso() || permissao === 'denied'}
            onChange={(e) => void ligarAviso(e.target.checked)} />
          <span>
            <strong>Mostrar aviso na tela</strong>
            <small>Aparece mesmo com o CRM minimizado ou em outra aba. Clicar no aviso abre a conversa.</small>
          </span>
        </label>
        {permissao === 'denied' && (
          <div className="alerta alerta-aviso">
            O navegador está bloqueando os avisos deste site. Para liberar: clique no cadeado ao lado do endereço,
            em <strong>Notificações</strong> escolha <strong>Permitir</strong> e recarregue a página.
          </div>
        )}
        {!suportaAviso() && (
          <div className="alerta alerta-info">
            Este navegador não mostra avisos. No iPhone, eles funcionam depois de instalar o CRM na tela de início (abaixo).
          </div>
        )}

        <div className="bloco-instalar">
          <strong>Usar como aplicativo</strong>
          {instalado() ? <p className="mudo">O CRM já está instalado neste aparelho.</p>
            : podeInstalar ? (
              <>
                <p className="mudo">Instala o CRM com ícone próprio, em janela separada, como um aplicativo.</p>
                <button type="button" className="btn btn-primario" onClick={() => void instalar()}>Instalar o CRM</button>
              </>
            ) : ehIphone() ? (
              <p className="mudo">No Safari, toque em <strong>Compartilhar</strong> (quadrado com seta) e depois em <strong>Adicionar à Tela de Início</strong>.</p>
            ) : (
              <p className="mudo">
                No celular Android, abra o menu do Chrome (⋮) e toque em <strong>Instalar app</strong> ou <strong>Adicionar à tela inicial</strong>.
                No computador, use o ícone de instalar na barra de endereço do Chrome ou do Edge.
              </p>
            )}
        </div>
        <div className="rodape-modal">
          {/* No celular a barra lateral (com o "Sair") some: a saída fica aqui. */}
          <button type="button" className="btn btn-fantasma so-celular" onClick={sair}>Sair da conta</button>
          <button type="submit" className="btn btn-primario">Pronto</button>
        </div>
      </form>
    </Modal>
  );
}
