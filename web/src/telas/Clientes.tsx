/**
 * Painel da agência: clientes que usam o CRM. Só para o operador da plataforma
 * (o servidor confere no banco; esta tela só aparece para ele).
 */
import { useState, type FormEvent } from 'react';
import type { ClienteAgenciaDTO } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useCarga } from '../lib/dados.ts';
import { dataHora } from '../lib/formato.ts';
import { Campo, Carregando, Falha, Modal, useAviso } from '../componentes/base.tsx';

export function Clientes() {
  const avisar = useAviso();
  const carga = useCarga(() => api.get<ClienteAgenciaDTO[]>('/api/plataforma/clientes'), [], 30000);
  const [novo, setNovo] = useState(false);
  const [busca, setBusca] = useState('');
  const [excluindo, setExcluindo] = useState<ClienteAgenciaDTO | null>(null);

  async function bloquear(c: ClienteAgenciaDTO) {
    const bloquearAgora = !c.bloqueado;
    if (bloquearAgora && !window.confirm(`Bloquear ${c.nome}? Todos os logins desse cliente saem do CRM na hora e não conseguem entrar até você liberar. Nenhum dado é apagado.`)) return;
    try {
      await api.post(`/api/plataforma/clientes/${c.id}/bloquear`, { bloquear: bloquearAgora });
      await carga.recarregar({ silencioso: true });
      avisar(bloquearAgora ? 'Cliente bloqueado' : 'Acesso liberado');
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível salvar.', { erro: true });
    }
  }

  async function acessar(c: ClienteAgenciaDTO) {
    if (!window.confirm(`Entrar no CRM de ${c.nome} como suporte? O cliente vê um aviso de que a agência está acessando, e a entrada fica registrada. O acesso dura até 2 horas.`)) return;
    try {
      await api.post(`/api/plataforma/clientes/${c.id}/acessar`, {});
      location.href = '/caixa';
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível entrar.', { erro: true });
    }
  }

  if (carga.erro) return <Falha erro={carga.erro} tentar={() => void carga.recarregar()} />;
  if (!carga.dados) return <Carregando />;
  const termo = busca.trim().toLowerCase();
  const lista = carga.dados.filter((c) => !termo || c.nome.toLowerCase().includes(termo));
  const ativos = carga.dados.filter((c) => !c.bloqueado && !c.daAgencia).length;

  return (
    <div className="tela-clientes">
      <div className="barra-clientes">
        <input className="entrada" type="search" placeholder="Buscar cliente" aria-label="Buscar cliente" value={busca} onChange={(e) => setBusca(e.target.value)} />
        <span className="mudo">{ativos} cliente(s) com acesso liberado</span>
        <button className="btn btn-primario" onClick={() => setNovo(true)}>+ Novo cliente</button>
      </div>
      <div className="cartao-secao">
        <table className="tabela tabela-clientes">
          <thead>
            <tr><th>Cliente</th><th>Situação</th><th className="num">Logins</th><th className="num">Contatos</th><th>Último login</th><th aria-label="Ações" /></tr>
          </thead>
          <tbody>
            {lista.map((c) => (
              <tr key={c.id}>
                <td>
                  <strong>{c.nome}</strong>
                  {c.daAgencia && <span className="selo selo-aguardando" style={{ marginLeft: 8 }}>Sua empresa</span>}
                  {c.demonstracao && <span className="selo" style={{ marginLeft: 8 }}>Demonstração</span>}
                  <div className="mudo">Desde {dataHora(c.criadoEm)}</div>
                </td>
                <td>{c.bloqueado
                  ? <span className="selo selo-perdido">Bloqueado</span>
                  : <span className="selo selo-ganho">Liberado</span>}</td>
                <td className="num">{c.usuarios}</td>
                <td className="num">{c.contatos}</td>
                <td>{c.ultimoAcesso ? dataHora(c.ultimoAcesso) : <span className="mudo">nunca</span>}</td>
                <td className="acoes-cliente">
                  {!c.daAgencia && (
                    <>
                      <button className="btn btn-pequeno" disabled={c.bloqueado} onClick={() => void acessar(c)}>Acessar</button>
                      <button className={`btn btn-pequeno btn-fantasma${c.bloqueado ? '' : ' texto-perigo'}`} onClick={() => void bloquear(c)}>
                        {c.bloqueado ? 'Liberar' : 'Bloquear'}
                      </button>
                      {c.bloqueado && (
                        <button className="btn btn-pequeno btn-perigo" onClick={() => setExcluindo(c)}>Excluir</button>
                      )}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mudo">
        Para criar ou trocar logins da equipe de um cliente, clique em <strong>Acessar</strong> e vá em
        Configurações → Equipe e acessos. O admin do cliente também consegue fazer isso sozinho.
      </p>
      <p className="mudo">
        Cliente que parou de usar o CRM: primeiro <strong>Bloqueie</strong>; depois aparece o botão <strong>Excluir</strong>,
        que apaga a conta e todos os dados dela de vez.
      </p>
      {excluindo && <ModalExcluirCliente cliente={excluindo} fechar={() => setExcluindo(null)}
        aoExcluir={() => { setExcluindo(null); void carga.recarregar({ silencioso: true }); }} />}
      {novo && <ModalNovoCliente fechar={() => setNovo(false)} aoCriar={() => { setNovo(false); void carga.recarregar({ silencioso: true }); }} />}
    </div>
  );
}

function ModalNovoCliente({ fechar, aoCriar }: { fechar: () => void; aoCriar: () => void }) {
  const avisar = useAviso();
  const [empresa, setEmpresa] = useState('');
  const [adminNome, setAdminNome] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  async function salvar(e: FormEvent) {
    e.preventDefault();
    setErro(null);
    setSalvando(true);
    try {
      await api.post('/api/plataforma/clientes', { empresa, adminNome, adminEmail, senha });
      avisar(`${empresa} cadastrado. Passe o e-mail e a senha para o cliente.`);
      aoCriar();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível cadastrar.');
      setSalvando(false);
    }
  }

  return (
    <Modal titulo="Novo cliente" fechar={fechar}
      descricao="Cria um CRM separado para o cliente, com funil padrão e um login de administrador. Os dados dele ficam isolados dos outros clientes.">
      <form onSubmit={salvar}>
        <Campo id="cl-empresa" rotulo="Nome da empresa do cliente">
          <input id="cl-empresa" className="entrada" required minLength={2} maxLength={120} value={empresa} onChange={(e) => setEmpresa(e.target.value)} />
        </Campo>
        <Campo id="cl-nome" rotulo="Nome do responsável (administrador)">
          <input id="cl-nome" className="entrada" required minLength={2} maxLength={120} value={adminNome} onChange={(e) => setAdminNome(e.target.value)} />
        </Campo>
        <Campo id="cl-email" rotulo="E-mail de login do responsável">
          <input id="cl-email" className="entrada" type="email" required maxLength={200} value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} />
        </Campo>
        <Campo id="cl-senha" rotulo="Senha inicial" dica="Pelo menos 8 caracteres. Ele pode trocar depois em Configurações.">
          <input id="cl-senha" className="entrada" type="text" autoComplete="new-password" required minLength={8} maxLength={200}
            value={senha} onChange={(e) => setSenha(e.target.value)} />
        </Campo>
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-primario" disabled={salvando}>Cadastrar cliente</button>
        </div>
      </form>
    </Modal>
  );
}

function ModalExcluirCliente({ cliente, fechar, aoExcluir }: { cliente: ClienteAgenciaDTO; fechar: () => void; aoExcluir: () => void }) {
  const avisar = useAviso();
  const [nome, setNome] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const confere = nome.trim().toLowerCase() === cliente.nome.trim().toLowerCase();

  async function excluir(e: FormEvent) {
    e.preventDefault();
    setErro(null);
    setOcupado(true);
    try {
      await api.post(`/api/plataforma/clientes/${cliente.id}/excluir`, { confirmacao: nome });
      avisar(`${cliente.nome} foi excluído.`);
      aoExcluir();
    } catch (err) {
      setErro(err instanceof ErroApi ? err.message : 'Não foi possível excluir.');
      setOcupado(false);
    }
  }

  return (
    <Modal titulo={`Excluir ${cliente.nome}`} fechar={fechar}
      descricao="Apaga a conta do cliente e TUDO o que há nela: contatos, conversas, mensagens, funis, oportunidades, agenda e logins. Não dá para desfazer.">
      <form onSubmit={excluir}>
        <div className="alerta alerta-erro" style={{ marginBottom: 14 }}>
          <strong>Isso é definitivo.</strong> Se o cliente puder voltar, prefira deixar só bloqueado — bloqueado não entra, mas nada se perde.
          {cliente.contatos > 0 && <> Esta conta tem <strong>{cliente.contatos} contato(s)</strong>.</>}
          {' '}Se o cliente quiser os contatos, libere o acesso, entre e exporte a planilha antes (Contatos → Exportar).
          O número de WhatsApp dele continua no servidor do WhatsApp; desconecte por lá se for preciso.
        </div>
        <Campo id="ex-nome" rotulo={`Para confirmar, digite o nome do cliente: ${cliente.nome}`}>
          <input id="ex-nome" className="entrada" autoComplete="off" value={nome} onChange={(e) => setNome(e.target.value)} />
        </Campo>
        {erro && <div className="alerta alerta-erro" role="alert">{erro}</div>}
        <div className="rodape-modal">
          <button type="button" className="btn" onClick={fechar}>Cancelar</button>
          <button type="submit" className="btn btn-perigo" disabled={!confere || ocupado}>Excluir para sempre</button>
        </div>
      </form>
    </Modal>
  );
}
