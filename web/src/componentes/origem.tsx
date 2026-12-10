/**
 * Origem do lead: a origem identificada (anúncio, quando o WhatsApp manda) e o
 * "De onde veio" que a equipe preenche. Atendente só vê (editar contato, F-05).
 */
import { useEffect, useState } from 'react';
import type { ContatoDTO } from '../../../server/compartilhado/tipos.ts';
import { api, ErroApi } from '../lib/api.ts';
import { useAviso } from './base.tsx';
import { useApoio } from './contexto.tsx';

const SUGESTOES = ['Instagram', 'Facebook', 'Google', 'Indicação', 'Site', 'Passou na frente', 'Cliente antigo', 'Evento'];

export function OrigemContato({ contato, aoMudar }: { contato: ContatoDTO; aoMudar: (c: ContatoDTO) => void }) {
  const { sessao } = useApoio();
  const avisar = useAviso();
  const pode = sessao.permissoes.editarContatos;
  const [fonte, setFonte] = useState(contato.fonte ?? '');
  useEffect(() => setFonte(contato.fonte ?? ''), [contato.id, contato.fonte]);
  const anuncio = contato.origemLead.startsWith('Anúncio');
  const idLista = `fontes-${contato.id}`;

  async function salvar() {
    if (fonte.trim() === (contato.fonte ?? '')) return;
    try {
      aoMudar(await api.patch<ContatoDTO>(`/api/contatos/${contato.id}`, { fonte: fonte.trim() || null }));
    } catch (e) {
      avisar(e instanceof ErroApi ? e.message : 'Não foi possível salvar.', { erro: true });
      setFonte(contato.fonte ?? '');
    }
  }

  return (
    <div className="campo origem-contato">
      <label className="rotulo" htmlFor={`fonte-${contato.id}`}>De onde veio</label>
      {anuncio && <span className="selo selo-anuncio" title="Identificado pelo WhatsApp na primeira mensagem">{contato.origemLead}</span>}
      {pode ? (
        <>
          <input id={`fonte-${contato.id}`} className="entrada" list={idLista} maxLength={60} value={fonte}
            placeholder={anuncio ? 'Anotação opcional' : 'Instagram, Indicação, Google…'}
            onChange={(e) => setFonte(e.target.value)} onBlur={() => void salvar()}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
          <datalist id={idLista}>{SUGESTOES.map((s) => <option key={s} value={s} />)}</datalist>
        </>
      ) : !anuncio && <span id={`fonte-${contato.id}`}>{contato.origemLead}</span>}
    </div>
  );
}
