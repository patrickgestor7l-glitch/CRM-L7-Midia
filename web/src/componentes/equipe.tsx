/**
 * Configurações → Equipe: logins da empresa (só admin).
 * Também mostra o registro de quando a agência entrou para dar suporte.
 */
import { useState, type FormEvent } from 'react';
import type { AcessoSuporteDTO, MembroEquipeDTO, Papel } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dataHora } from '../lib/formato.ts';
import { Campo, Modal, useAviso } from './base.tsx';

const PAPEIS: Record<Papel, string> = {
  admin: 'Administração (tudo, inclusive logins)',
  supervisor: 'Supervisão (tudo, menos logins)',
  atendente: 'Atendimento (só as próprias conversas)',
};
const PAPEL_CURTO: Record<Papel, string> = { admin: 'Administração', supervisor: 'Supervisão', atendente: 'Atendimento' };

export function SecaoEquipe() {
  const avisar = useAviso();
  const carga = useCarga(() => api.get<{ membros: MembroEquipeDTO[]; acessos: AcessoSuporteDTO[] }>('/api/equipe'), [], 30000);
  const [editando, setEditando] = useState<MembroEquipeDTO | 'novo' | null>(null);
  const [senhaDe, setSenhaDe] = useState<MembroEquipeDTO | null>(null);
  const membros = carga.dados?.membros ?? [];
  const acessos = carga.dados?.acessos ?? [];

  async function alternarAtivo(m: MembroEquipeDTO) {
    if (m.ativo && !window.confirm(`Desativar o acesso de ${m.nome}? A pessoa sai do CRM na hora e não consegue mais entrar.`)) return;
    try {
      await api.patch(`/api/equipe/${m.id}`, { ativo: !m.ativo });
      await carga.recarregar({ silencioso: true });
      avisar(m.ativo ? 'Acesso desativado' : 'Acesso reativado');
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível salvar.', { erro: true });
    }
  }

  return (
    <div className="cartao-secao" style={{ marginTop: 20 }}>
      <header>
        <h2>Equipe e acessos</h2>
        <button className="btn btn-pequeno btn-primario" onClick={() => setEditando('novo')}>+ Novo login</button>
      </header>
      <div className="corpo">
        <p className="mudo" style={{ margin: 0 }}>
          Quem pode entrar no CRM desta empresa. Desativar tira a pessoa do sistema na hora; o histórico dela continua.
        </p>
        <ul className="lista-config">
          {membros.map((m) => (
            <li key={m.id} className="item-membro">
              <div className="regra-texto">
                <strong>{m.nome}{m.voce && <span className="mudo"> (você)</span>}</strong>
                <span className="mudo">{m.email} · {PAPEL_CURTO[m.papel]}{!m.ativo && ' · desativado'}</span>
              </div>
              <button className="btn btn-pequeno btn-fantasma" onClick={() => setEditando(m)}>Editar</button>
              <button className="btn btn-pequeno btn-fantasma" onClick={() => setSenhaDe(m)}>Trocar senha</button>
              {!m.voce && (
                <button className={`btn btn-pequeno btn-fantasma${m.ativo ? ' texto-perigo' : ''}`} onClick={() => void alternarAtivo(m)}>
                  {m.ativo ? 'Desativar' : 'Reativar'}
                </button>
              )}
            </li>
          ))}
        </ul>
        {acessos.length > 0 && (
          <>
            <h3 className="subtitulo-secao">Acessos da agência (suporte)</h3>
            <ul className="lista-config">
              {acessos.map((a) => (
                <li key={a.id} className="item-membro">
                  <div className="regra-texto">
                    <strong>{a.operadorNome}</strong>
                    <span className="mudo">
                      Entrou em {dataHora(a.iniciadoEm)} · {a.encerradoEm ? `saiu em ${dataHora(a.encerradoEm)}`
                        : new Date(a.expiraEm) > new Date() ? 'acessando agora' : `expirou em ${dataHora(a.expiraEm)}`}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {editando && (
        <ModalMembro membro={editando === 'novo' ? null : editando} fechar={() => setEditando(null)}
          aoSalvar={() => { setEditando(null); void carga.recarregar({ silencioso: true }); }} />
      )}
      {senhaDe && <ModalSenha membro={senhaDe} fechar={() => setSenhaDe(null)} />}
    </div>
  );
}

function ModalMembro({ membro, fechar, aoSalvar }: { membro: MembroEquipeDTO | null; fechar: () => void; aoSalvar: () => void }) {
  const avisar = useAviso();
  const [nome, setNome] = useState(membro?.nome ?? '');
  const [email, setEmail] = useState(membro?.email ?? '');
  const [papel, setPapel] = useState<Papel>(membro?.papel ?? 'atendente');
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setErro(null);
    setSalvando(true);
    try {
      if (membro) await api.patch(`/api/equipe/${membro.id}`, { nome, email, papel });
      else await api.post('/api/equipe', { nome, email, papel, senha });
      avisar(membro ? 'Login atualizado' : 'Login criado. Passe o e-mail e a senha para a pessoa.');
      aoSalvar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível salvar.');
      setSalvando(false);
    }
  }

  return (
    <Modal titulo={membro ? `Editar ${membro.nome}` : 'Novo login'} fechar={fechar}
      descricao={membro ? undefined : 'A pessoa entra com este e-mail e esta senha. Ela pode ser trocada depois.'}>
      <form onSubmit={salvar}>
        <Campo id="eq-nome" rotulo="Nome">
          <input id="eq-nome" className="entrada" required minLength={2} maxLength={120} value={nome} onChange={(e) => setNome(e.target.value)} />
        </Campo>
        <Campo id="eq-email" rotulo="E-mail de login">
          <input id="eq-email" className="entrada" type="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} />
        </Campo>
        <Campo id="eq-papel" rotulo="O que pode fazer">
          <select id="eq-papel" className="entrada" value={papel} disabled={membro?.voce} onChange={(e) => setPapel(e.target.value as Papel)}>
            {(Object.keys(PAPEIS) as Papel[]).map((p) => <option key={p} value={p}>{PAPEIS[p]}</option>)}
          </select>
        </Campo>
        {!membro && (
          <Campo id="eq-senha" rotulo="Senha inicial" dica="Pelo menos 8 caracteres.">
            <input id="eq-senha" className="entrada" type="text" autoComplete="new-password" required minLength={8} maxLength={200}
              value={senha} onChange={(e) => setSenha(e.target.value)} />
          </Campo>
        )}
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={salvando}>Salvar</button>
        </div>
      </form>
    </Modal>
  );
}

function ModalSenha({ membro, fechar }: { membro: MembroEquipeDTO; fechar: () => void }) {
  const avisar = useAviso();
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setErro(null);
    setSalvando(true);
    try {
      await api.post(`/api/equipe/${membro.id}/senha`, { senha });
      avisar(membro.voce ? 'Senha trocada' : `Senha trocada. ${membro.nome} precisa entrar de novo com a nova senha.`);
      fechar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível trocar a senha.');
      setSalvando(false);
    }
  }

  return (
    <Modal titulo={`Trocar senha de ${membro.nome}`} fechar={fechar}>
      <form onSubmit={salvar}>
        <Campo id="eq-nova-senha" rotulo="Nova senha" dica="Pelo menos 8 caracteres.">
          <input id="eq-nova-senha" className="entrada" type="text" autoComplete="new-password" required minLength={8} maxLength={200}
            value={senha} onChange={(e) => setSenha(e.target.value)} />
        </Campo>
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={salvando || senha.length < 8}>Trocar senha</button>
        </div>
      </form>
    </Modal>
  );
}
