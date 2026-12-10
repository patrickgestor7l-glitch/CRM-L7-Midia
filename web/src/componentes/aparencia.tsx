/**
 * Aparência: modo claro/escuro (preferência deste aparelho) e marca do
 * cliente (nome, subtítulo, cor e logotipo — vale para toda a equipe).
 */
import { useEffect, useState, type FormEvent } from 'react';
import type { IntegracaoAnunciosDTO, MarcaDTO } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { Campo, useAviso } from './base.tsx';
import { useApoio } from './contexto.tsx';

// ─────────────────────────── Modo claro / escuro ───────────────────────────

export type Tema = 'claro' | 'escuro' | 'sistema';
const CHAVE_TEMA = 'crm:tema';

export function temaSalvo(): Tema {
  const t = localStorage.getItem(CHAVE_TEMA);
  return t === 'claro' || t === 'escuro' ? t : 'sistema';
}

function escuroAgora(t: Tema): boolean {
  return t === 'escuro' || (t === 'sistema' && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

export function aplicarTema(t: Tema = temaSalvo()): void {
  const escuro = escuroAgora(t);
  document.documentElement.dataset['tema'] = escuro ? 'escuro' : 'claro';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', escuro ? '#0b1220' : '#0F1B2D');
}

export function useTema(): [Tema, (t: Tema) => void] {
  const [tema, setTema] = useState<Tema>(temaSalvo);
  useEffect(() => {
    aplicarTema(tema);
    if (tema !== 'sistema') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const ouvir = () => aplicarTema('sistema');
    mq.addEventListener('change', ouvir);
    return () => mq.removeEventListener('change', ouvir);
  }, [tema]);
  return [tema, (t: Tema) => {
    if (t === 'sistema') localStorage.removeItem(CHAVE_TEMA); else localStorage.setItem(CHAVE_TEMA, t);
    setTema(t);
  }];
}

/** Botão do topo: alterna claro ↔ escuro. */
export function BotaoTema() {
  const [tema, definir] = useTema();
  const escuro = escuroAgora(tema);
  return (
    <button className="btn btn-icone" title={escuro ? 'Usar modo claro' : 'Usar modo escuro'}
      aria-label={escuro ? 'Usar modo claro' : 'Usar modo escuro'} onClick={() => definir(escuro ? 'claro' : 'escuro')}>
      {escuro ? (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      ) : (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        </svg>
      )}
    </button>
  );
}

// ─────────────────────────── Marca do cliente ───────────────────────────

/** Troca a cor principal da interface (botões, links, item ativo). */
export function aplicarCorMarca(cor: string | null): void {
  const s = document.documentElement.style;
  const vars = ['--azul', '--azul-forte', '--azul-claro', '--azul-meio', '--foco'];
  if (!cor) { vars.forEach((v) => s.removeProperty(v)); return; }
  s.setProperty('--azul', cor);
  s.setProperty('--azul-forte', `color-mix(in srgb, ${cor} 72%, var(--tinta))`);
  s.setProperty('--azul-claro', `color-mix(in srgb, ${cor} 10%, var(--superficie))`);
  s.setProperty('--azul-meio', `color-mix(in srgb, ${cor} 35%, var(--superficie))`);
  s.setProperty('--foco', `0 0 0 3px color-mix(in srgb, ${cor} 28%, transparent)`);
}

export const EVENTO_MARCA = 'crm:marca';

const CORES = ['#2563EB', '#0E7490', '#047857', '#7C3AED', '#C2185B', '#DC2626', '#EA580C', '#B45309', '#0F172A'];

export function SecaoAparencia() {
  const avisar = useAviso();
  const { sessao } = useApoio();
  const ehAdmin = sessao.permissoes.gerenciarConfig;
  const [marca, setMarca] = useState<MarcaDTO>(sessao.marca);
  const [nome, setNome] = useState(sessao.marca.nome ?? '');
  const [subtitulo, setSubtitulo] = useState(sessao.marca.subtitulo ?? '');
  const [cor, setCor] = useState(sessao.marca.cor ?? '');
  const [logo, setLogo] = useState<{ base64: string; mime: string; url: string } | null | undefined>(undefined);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [tema, definirTema] = useTema();

  // Pré-visualização ao vivo da cor; volta à salva ao sair da tela.
  useEffect(() => { aplicarCorMarca(cor || null); }, [cor]);
  useEffect(() => () => aplicarCorMarca(marca.cor), [marca.cor]);

  function escolherArquivo(arquivo: File | undefined) {
    setErro(null);
    if (!arquivo) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(arquivo.type)) {
      setErro('Use uma imagem PNG, JPG, WEBP ou SVG.'); return;
    }
    if (arquivo.size > 300_000) { setErro('Logo grande demais (máximo 300 KB). Reduza a imagem antes.'); return; }
    const leitor = new FileReader();
    leitor.onload = () => {
      const url = String(leitor.result);
      setLogo({ base64: url.slice(url.indexOf(',') + 1), mime: arquivo.type, url });
    };
    leitor.readAsDataURL(arquivo);
  }

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setOcupado(true);
    setErro(null);
    try {
      const corpo: Record<string, unknown> = { nome: nome.trim() || null, subtitulo: subtitulo.trim() || null, cor: cor || null };
      if (logo !== undefined) corpo['logo'] = logo ? { base64: logo.base64, mime: logo.mime } : null;
      const nova = await api.post<MarcaDTO>('/api/marca', corpo);
      setMarca(nova);
      setLogo(undefined);
      window.dispatchEvent(new CustomEvent(EVENTO_MARCA, { detail: nova }));
      avisar('Aparência salva para toda a equipe');
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível salvar.');
    } finally {
      setOcupado(false);
    }
  }

  const logoAtual = logo === undefined ? (marca.logoVersao ? `/api/marca/logo?v=${marca.logoVersao}` : null) : logo?.url ?? null;

  return (
    <div className="cartao-secao" style={{ marginTop: 20 }}>
      <header><h2>Aparência</h2></header>
      <div className="corpo">
        <div className="campo">
          <span className="rotulo">Modo da tela (só neste aparelho)</span>
          <div className="segmentado" role="radiogroup" aria-label="Modo da tela">
            {([['claro', 'Claro'], ['escuro', 'Escuro'], ['sistema', 'Igual ao aparelho']] as const).map(([v, r]) => (
              <button key={v} type="button" role="radio" aria-checked={tema === v} onClick={() => definirTema(v)}>{r}</button>
            ))}
          </div>
        </div>

        {ehAdmin && (
          <form onSubmit={salvar} className="form-marca">
            <p className="mudo" style={{ margin: '4px 0 12px' }}>
              Deixe o CRM com a cara da empresa: o nome, o logo e a cor aparecem para toda a equipe na barra lateral.
            </p>
            <div className="marca-grade">
              <div>
                <Campo id="marca-nome" rotulo="Nome exibido" dica={`Em branco: “${sessao.empresa.nome}”.`}>
                  <input id="marca-nome" className="entrada" maxLength={60} value={nome} onChange={(e) => setNome(e.target.value)} placeholder={sessao.empresa.nome} />
                </Campo>
                <Campo id="marca-sub" rotulo="Frase curta abaixo do nome (opcional)">
                  <input id="marca-sub" className="entrada" maxLength={60} value={subtitulo} onChange={(e) => setSubtitulo(e.target.value)} placeholder="Ex.: Estética avançada" />
                </Campo>
                <div className="campo">
                  <span className="rotulo">Cor principal</span>
                  <div className="cores-marca">
                    {CORES.map((c) => (
                      <button key={c} type="button" className="cor-opcao" style={{ background: c }} aria-label={`Cor ${c}`}
                        aria-pressed={cor.toLowerCase() === c.toLowerCase()} onClick={() => setCor(c)} />
                    ))}
                    <label className="cor-livre" title="Escolher outra cor">
                      <input type="color" value={cor || '#2563eb'} onChange={(e) => setCor(e.target.value)} aria-label="Escolher outra cor" />
                    </label>
                    {cor && <button type="button" className="btn btn-pequeno btn-fantasma" onClick={() => setCor('')}>Cor padrão</button>}
                  </div>
                </div>
                <div className="campo">
                  <span className="rotulo">Logotipo</span>
                  <div className="linha-botoes">
                    <label className="btn btn-pequeno">
                      {logoAtual ? 'Trocar logo' : 'Enviar logo'}
                      <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden onChange={(e) => escolherArquivo(e.target.files?.[0])} />
                    </label>
                    {logoAtual && <button type="button" className="btn btn-pequeno btn-fantasma texto-perigo" onClick={() => setLogo(null)}>Tirar logo</button>}
                  </div>
                  <small className="mudo">PNG com fundo transparente fica melhor. Quadrado, até 300 KB.</small>
                </div>
              </div>
              <div className="previa-marca" aria-label="Prévia da barra lateral">
                <span className="mudo" style={{ fontSize: 12 }}>Prévia</span>
                <div className="lateral previa-lateral">
                  <div className="marca">
                    {logoAtual ? <img className="logo-marca" src={logoAtual} alt="" /> : <span className="logo-letra" style={{ background: cor || 'var(--azul)' }}>{(nome || sessao.empresa.nome).slice(0, 1).toUpperCase()}</span>}
                    <span className="marca-nome">{nome || sessao.empresa.nome}<small>{subtitulo || 'CRM'}</small></span>
                  </div>
                  <nav className="nav"><a aria-current="page" style={{ background: cor || undefined }}><span>Caixa de entrada</span></a><a><span>Funil</span></a></nav>
                </div>
              </div>
            </div>
            {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
            <div className="linha-botoes">
              <button type="submit" className="btn btn-primario" disabled={ocupado}>Salvar aparência</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────── Conexão com os anúncios do Meta ───────────────────────────

export function SecaoAnunciosMeta() {
  const avisar = useAviso();
  const carga = useCarga(() => api.get<IntegracaoAnunciosDTO>('/api/integracoes/meta-anuncios'), []);
  const d = carga.dados;
  const [conta, setConta] = useState('');
  const [token, setToken] = useState('');
  const [usarVendas, setUsarVendas] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    if (d) { setConta(d.contaId?.replace('act_', '') ?? ''); setUsarVendas(d.tokenDaIntegracaoVendas); }
  }, [d?.contaId, d?.tokenDaIntegracaoVendas]);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setOcupado(true);
    setErro(null);
    try {
      const novo = await api.post<IntegracaoAnunciosDTO>('/api/integracoes/meta-anuncios', { conta, token: usarVendas ? null : token.trim() || null, usarTokenVendas: usarVendas });
      carga.definir(() => novo);
      setToken('');
      avisar('Conta de anúncios conectada. Veja os números em Anúncios.');
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível salvar.');
    } finally {
      setOcupado(false);
    }
  }

  async function remover() {
    if (!window.confirm('Desconectar a conta de anúncios? O painel de Anúncios para de mostrar os números (nada muda no Meta).')) return;
    try {
      await api.post('/api/integracoes/meta-anuncios/excluir', {});
      setConta('');
      await carga.recarregar({ silencioso: true });
      avisar('Conta de anúncios desconectada');
    } catch (err) {
      avisar(err instanceof ErroApi ? err.message : 'Não foi possível desconectar.', { erro: true });
    }
  }

  return (
    <div className="cartao-secao" style={{ marginTop: 20 }}>
      <header><h2>Anúncios do Meta (painel)</h2>{d?.configurada && <span className="selo selo-ganho">Conectado</span>}</header>
      <div className="corpo">
        <p className="mudo" style={{ margin: 0 }}>
          Liga a conta de anúncios do Facebook/Instagram para o CRM mostrar quanto foi investido, quantas conversas os anúncios geraram
          e quanto isso virou de venda. O CRM só <strong>lê</strong> os números — não muda nada nos anúncios.
        </p>
        {!d ? <p className="mudo">Carregando…</p> : !d.chaveDisponivel ? (
          <div className="alerta alerta-aviso">O servidor ainda não tem a chave de segurança configurada. Sem ela não dá para guardar o token.</div>
        ) : (
          <form onSubmit={salvar} className="form-meta">
            <Campo id="ads-conta" rotulo="Número da conta de anúncios" dica="Gerenciador de Anúncios → o número que aparece ao lado do nome da conta (ou cole o link da página).">
              <input id="ads-conta" className="entrada" required value={conta} onChange={(e) => setConta(e.target.value)} placeholder="123456789012345" />
            </Campo>
            {d.podeUsarTokenVendas && (
              <label className="linha-interruptor">
                <input type="checkbox" checked={usarVendas} onChange={(e) => setUsarVendas(e.target.checked)} />
                <span>Usar o mesmo token de “Avisar vendas ao Meta”</span>
              </label>
            )}
            {!usarVendas && (
              <Campo id="ads-token" rotulo={d.configurada && !d.tokenDaIntegracaoVendas ? 'Token de acesso (deixe em branco para manter o atual)' : 'Token de acesso'}
                dica='Gerenciador de Negócios → Usuários do sistema → Gerar token, com a permissão “ads_read” e acesso a esta conta.'>
                <input id="ads-token" className="entrada" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)}
                  placeholder={d.configurada && !d.tokenDaIntegracaoVendas ? '•••••••• (salvo com criptografia)' : 'Cole aqui o token'}
                  required={!d.configurada || d.tokenDaIntegracaoVendas} />
              </Campo>
            )}
            {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
            <div className="linha-botoes">
              <button type="submit" className="btn btn-primario" disabled={ocupado || !conta.trim()}>Salvar</button>
              {d.configurada && <button type="button" className="btn btn-fantasma texto-perigo" onClick={() => void remover()}>Desconectar</button>}
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
