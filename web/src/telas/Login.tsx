import { useState, type FormEvent } from 'react';
import { api, ErroApi } from '../lib/api.ts';
import { FundoAnimado } from '../componentes/fundo-animado.tsx';

/** Contas fictícias do seed. Só aparecem na tela quando o servidor não é produção. */
const CONTAS_DEMO = [
  { email: 'patricia@aurora.demo', quem: 'Patrícia — Clínica Aurora (admin)' },
  { email: 'bruno@aurora.demo', quem: 'Bruno — Clínica Aurora (atendente)' },
  { email: 'diego@horizonte.demo', quem: 'Diego — Loja Horizonte (outra empresa)' },
];

const Traco = ({ children }: { children: React.ReactNode }) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const IconeEmail = () => <Traco><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3.5 6.5 8.5 6.5 8.5-6.5" /></Traco>;
const IconeCadeado = () => <Traco><rect x="5" y="10.5" width="14" height="10" rx="2" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /><path d="M12 14.5v2.5" /></Traco>;
const IconeOlho = ({ aberto }: { aberto: boolean }) => (
  <Traco>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
    {!aberto && <path d="M4 20 20 4" />}
  </Traco>
);

/** Marca L7 Mídia (antes do login não se sabe a empresa: aparece a da agência). */
const LogoL7 = () => (
  <svg width="34" height="34" viewBox="0 0 32 32" aria-hidden="true">
    <defs>
      <linearGradient id="login-l7" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#22D3EE" /><stop offset="1" stopColor="#0EA5E9" />
      </linearGradient>
    </defs>
    <path d="M7 4h18l-4 7H11z" fill="url(#login-l7)" />
    <path d="M25 4 11 28H4L18 4z" fill="url(#login-l7)" opacity="0.92" />
    <path d="M7 21h18l-3 7H4z" fill="url(#login-l7)" />
  </svg>
);

export function Login({ aoEntrar }: { aoEntrar: () => void }) {
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [verSenha, setVerSenha] = useState(false);
  const [lembrar, setLembrar] = useState(true);
  const [esqueci, setEsqueci] = useState(false);
  const [erro, setErro] = useState<string>();
  const [enviando, setEnviando] = useState(false);

  async function entrar(e?: FormEvent, credenciais?: { email: string; senha: string }) {
    e?.preventDefault();
    setEnviando(true);
    setErro(undefined);
    try {
      await api.post('/api/sessao', { ...(credenciais ?? { email, senha }), lembrar });
      aoEntrar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível entrar.');
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="login">
      <div className="login-cartao">
        <FundoAnimado className="login-arte">
          <div className="login-marca">
            <div className="login-logo"><LogoL7 /><span>L7 <b>Mídia</b></span></div>
            <h1>CRM, Tráfego e Automação</h1>
            <p>Performance para a sua operação digital.</p>
          </div>
          <svg className="login-onda" viewBox="0 0 600 160" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id="login-onda-cor" x1="0" x2="1">
                <stop offset="0" stopColor="#38bdf8" stopOpacity="0" />
                <stop offset="0.45" stopColor="#7dd3fc" stopOpacity="0.95" />
                <stop offset="1" stopColor="#0ea5e9" stopOpacity="0.15" />
              </linearGradient>
            </defs>
            <path className="onda-brilho" d="M0 120 C 120 150, 220 150, 320 110 S 520 30, 600 20" />
            <path className="onda-linha" d="M0 120 C 120 150, 220 150, 320 110 S 520 30, 600 20" />
            <path className="onda-fina" d="M0 135 C 140 160, 260 150, 360 115 S 530 55, 600 45" />
          </svg>
        </FundoAnimado>

        <form className="login-form" onSubmit={entrar} noValidate>
          <h2>Acesse sua conta</h2>
          <div className="login-campo">
            <label htmlFor="lg-email">E-mail</label>
            <div className="login-entrada">
              <IconeEmail />
              <input id="lg-email" type="email" autoComplete="username" placeholder="Seu e-mail" value={email}
                onChange={(e) => setEmail(e.target.value)} autoFocus />
            </div>
          </div>
          <div className="login-campo">
            <label htmlFor="lg-senha">Senha</label>
            <div className="login-entrada">
              <IconeCadeado />
              <input id="lg-senha" type={verSenha ? 'text' : 'password'} autoComplete="current-password" placeholder="Sua senha"
                value={senha} onChange={(e) => setSenha(e.target.value)} />
              <button type="button" className="login-olho" onClick={() => setVerSenha((v) => !v)}
                aria-label={verSenha ? 'Esconder a senha' : 'Mostrar a senha'} aria-pressed={verSenha}>
                <IconeOlho aberto={!verSenha} />
              </button>
            </div>
          </div>
          <div className="login-linha">
            <label className="login-lembrar" title="Desmarcado, você sai sozinho quando fechar o navegador (bom para computador compartilhado).">
              <input type="checkbox" checked={lembrar} onChange={(e) => setLembrar(e.target.checked)} />
              <span>Lembrar de mim</span>
            </label>
            <button type="button" className="login-link" aria-expanded={esqueci} onClick={() => setEsqueci((v) => !v)}>Esqueci minha senha</button>
          </div>
          {esqueci && (
            <div className="login-aviso" role="status">
              Peça ao administrador da sua empresa para criar uma senha nova (Configurações → Equipe → Trocar senha).
              Se você é o administrador, fale com a L7 Mídia.
            </div>
          )}
          {erro && <div className="login-erro" role="alert">{erro}</div>}
          <button className="login-botao" type="submit" disabled={enviando}>{enviando ? 'Entrando…' : 'Entrar'}</button>
          {import.meta.env.DEV || location.hostname === 'localhost' ? (
            <div className="contas-demo">
              <strong>Contas de demonstração</strong> <span>(senha demo1234)</span>
              {CONTAS_DEMO.map((c) => (
                <button key={c.email} type="button" onClick={() => void entrar(undefined, { email: c.email, senha: 'demo1234' })}>
                  Entrar como {c.quem}
                </button>
              ))}
            </div>
          ) : null}
        </form>
      </div>
    </div>
  );
}
