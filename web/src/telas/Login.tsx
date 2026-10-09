import { useState, type FormEvent } from 'react';
import { api, ErroApi } from '../lib/api.ts';
import { Campo } from '../componentes/base.tsx';

/** Contas fictícias do seed. Só aparecem na tela quando o servidor não é produção. */
const CONTAS_DEMO = [
  { email: 'patricia@aurora.demo', quem: 'Patrícia — Clínica Aurora (admin)' },
  { email: 'bruno@aurora.demo', quem: 'Bruno — Clínica Aurora (atendente)' },
  { email: 'diego@horizonte.demo', quem: 'Diego — Loja Horizonte (outra empresa)' },
];

export function Login({ aoEntrar }: { aoEntrar: () => void }) {
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState<string>();
  const [enviando, setEnviando] = useState(false);

  async function entrar(e?: FormEvent, credenciais?: { email: string; senha: string }) {
    e?.preventDefault();
    setEnviando(true);
    setErro(undefined);
    try {
      await api.post('/api/sessao', credenciais ?? { email, senha });
      aoEntrar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível entrar.');
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="entrar">
      <div className="entrar-marca">
        <div className="marca" style={{ padding: 0 }}>
          <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#0E4F52" /><path d="M9 8v16h8" stroke="#F2F4F1" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" /><path d="M17 8h7l-5 16" stroke="#7FB8B0" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
          CRM L7
        </div>
        <div>
          <h1>Quem está esperando resposta agora?</h1>
          <p>Conversas, funil e vendas no mesmo lugar, sem trocar de tela.</p>
        </div>
        <small style={{ color: '#7d9d98' }}>Versão de desenvolvimento</small>
      </div>
      <form className="entrar-form" onSubmit={entrar} noValidate>
        <h2>Entrar</h2>
        <Campo id="lg-email" rotulo="E-mail">
          <input id="lg-email" className="entrada" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </Campo>
        <Campo id="lg-senha" rotulo="Senha">
          <input id="lg-senha" className="entrada" type="password" autoComplete="current-password" value={senha} onChange={(e) => setSenha(e.target.value)} />
        </Campo>
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <button className="btn btn-primario" type="submit" disabled={enviando}>{enviando ? 'Entrando…' : 'Entrar'}</button>
        {import.meta.env.DEV || location.hostname === 'localhost' ? (
          <div className="contas-demo">
            <strong>Contas de demonstração</strong> <span className="mudo">(senha demo1234)</span>
            {CONTAS_DEMO.map((c) => (
              <button key={c.email} type="button" onClick={() => void entrar(undefined, { email: c.email, senha: 'demo1234' })}>
                Entrar como {c.quem}
              </button>
            ))}
          </div>
        ) : null}
      </form>
    </div>
  );
}
