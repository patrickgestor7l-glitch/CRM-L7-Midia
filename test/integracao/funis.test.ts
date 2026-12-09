/**
 * Testes de integração — vários funis: criar, renomear, escolher o principal,
 * reordenar/criar/apagar etapas e apagar funis, sempre levando os leads para
 * um destino escolhido e sem perder o histórico de etapa.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

let b: BancoTeste;
let api: ApiTeste;
let admin: Cliente;      // Patrícia (admin, Aurora)
let atendente: Cliente;  // Bruno (atendente, Aurora)
let horizonte: Cliente;  // Diego (outra empresa)

before(async () => {
  b = await criarBancoTeste('funis');
  api = await subirApi(b);
  admin = await api.entrar('patricia@aurora.demo');
  atendente = await api.entrar('bruno@aurora.demo');
  horizonte = await api.entrar('diego@horizonte.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
});

interface Etapa { id: string; nome: string; abertas?: number }
interface Funil { id: string; nome: string; principal: boolean; etapas: Etapa[]; totalOportunidades?: number }

async function funis(): Promise<Funil[]> {
  const r = await admin.get('/api/funis');
  assert.equal(r.status, 200);
  return r.corpo;
}

async function novoFunil(nome: string, etapas?: string[]): Promise<Funil> {
  const r = await admin.post('/api/funis', etapas ? { nome, etapas } : { nome });
  assert.equal(r.status, 201, JSON.stringify(r.corpo));
  return r.corpo;
}

/** Cria um lead (contato + oportunidade) numa etapa. */
async function leadEm(etapaId: string, telefone: string): Promise<string> {
  const ct = await admin.post('/api/contatos', { nome: `Lead ${telefone}`, telefone });
  assert.equal(ct.status, 201, JSON.stringify(ct.corpo));
  const op = await admin.post('/api/oportunidades', { contatoId: ct.corpo.id, titulo: 'Teste', etapaId });
  assert.equal(op.status, 201, JSON.stringify(op.corpo));
  return op.corpo.id;
}

describe('funis', () => {
  test('a empresa começa com um funil, que é o principal', async () => {
    const lista = await funis();
    assert.equal(lista.length, 1);
    assert.equal(lista[0]!.principal, true);
    assert.ok(lista[0]!.etapas.length > 0);
  });

  test('cria funil com as etapas escolhidas, na ordem', async () => {
    const f = await novoFunil('Botox', ['Contato', 'Avaliação', 'Aplicação']);
    assert.equal(f.principal, false);
    assert.deepEqual(f.etapas.map((e) => e.nome), ['Contato', 'Avaliação', 'Aplicação']);
    assert.equal((await funis()).length, 2);
  });

  test('cria funil com etapas iniciais quando nenhuma é informada', async () => {
    const f = await novoFunil('Harmonização');
    assert.ok(f.etapas.length >= 2);
  });

  test('não deixa dois funis com o mesmo nome', async () => {
    const r = await admin.post('/api/funis', { nome: 'botox' });
    assert.equal(r.status, 409);
  });

  test('renomeia funil', async () => {
    const f = (await funis()).find((x) => x.nome === 'Harmonização')!;
    const r = await admin.patch(`/api/funis/${f.id}`, { nome: 'Harmonização facial' });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.nome, 'Harmonização facial');
  });

  test('kanban mostra o funil escolhido; sem escolha, o principal', async () => {
    const botox = (await funis()).find((x) => x.nome === 'Botox')!;
    const k = await admin.get(`/api/kanban?funil=${botox.id}`);
    assert.equal(k.status, 200);
    assert.equal(k.corpo.pipeline.id, botox.id);
    assert.deepEqual(k.corpo.colunas.map((c: { etapa: Etapa }) => c.etapa.nome), ['Contato', 'Avaliação', 'Aplicação']);
    const padrao = await admin.get('/api/kanban');
    assert.equal(padrao.corpo.pipeline.principal, true);
  });

  test('trocar o principal: o lead novo do WhatsApp passa a entrar nele', async () => {
    const botox = (await funis()).find((x) => x.nome === 'Botox')!;
    const r = await admin.patch(`/api/funis/${botox.id}`, { principal: true });
    assert.equal(r.status, 200);
    const lista = await funis();
    assert.equal(lista.filter((f) => f.principal).length, 1);
    assert.equal(lista[0]!.id, botox.id, 'o principal vem primeiro');

    const sim = await admin.post('/api/simulador/mensagem-recebida', { telefone: '(31) 97000-0001', nome: 'Novo do Zap', texto: 'Oi' });
    assert.ok(sim.status < 300, JSON.stringify(sim.corpo));
    const op = await b.admin.query(
      `SELECT o.pipeline_id, o.etapa_id FROM oportunidade o JOIN contato c ON c.id = o.contato_id WHERE c.telefone_e164 = '+5531970000001'`);
    assert.equal(op.rows[0].pipeline_id, botox.id);
    assert.equal(op.rows[0].etapa_id, botox.etapas[0]!.id);
  });

  test('não dá para desmarcar o principal sem marcar outro', async () => {
    const principal = (await funis()).find((x) => x.principal)!;
    const r = await admin.patch(`/api/funis/${principal.id}`, { principal: false });
    assert.equal(r.status, 422);
  });

  test('o funil principal não pode ser apagado', async () => {
    const principal = (await funis()).find((x) => x.principal)!;
    const r = await admin.post(`/api/funis/${principal.id}/excluir`, {});
    assert.equal(r.status, 409);
  });
});

describe('etapas', () => {
  test('cria, renomeia e reordena etapas', async () => {
    const f = await novoFunil('Etapas', ['A', 'B', 'C']);
    let r = await admin.post(`/api/funis/${f.id}/etapas`, { nome: 'D' });
    assert.equal(r.status, 201);
    assert.deepEqual(r.corpo.etapas.map((e: Etapa) => e.nome), ['A', 'B', 'C', 'D']);

    const b_ = r.corpo.etapas[1];
    r = await admin.patch(`/api/etapas/${b_.id}`, { nome: 'B2' });
    assert.equal(r.status, 200);

    const ids = r.corpo.etapas.map((e: Etapa) => e.id);
    r = await admin.post(`/api/funis/${f.id}/ordem`, { etapaIds: [ids[3], ids[0], ids[2], ids[1]] });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.deepEqual(r.corpo.etapas.map((e: Etapa) => e.nome), ['D', 'A', 'C', 'B2']);
  });

  test('reordenar com a lista incompleta é recusado', async () => {
    const f = (await funis()).find((x) => x.nome === 'Etapas')!;
    const r = await admin.post(`/api/funis/${f.id}/ordem`, { etapaIds: [f.etapas[0]!.id] });
    assert.equal(r.status, 422);
  });

  test('apagar etapa com lead em aberto exige destino; o lead vai para lá com histórico', async () => {
    const f = (await funis()).find((x) => x.nome === 'Etapas')!;
    const [origem, destino] = [f.etapas[0]!, f.etapas[1]!];
    const op = await leadEm(origem.id, '(31) 97000-0002');

    const sem = await admin.post(`/api/etapas/${origem.id}/excluir`, {});
    assert.equal(sem.status, 422);
    assert.equal(sem.corpo.erro, 'destino_obrigatorio');

    const r = await admin.post(`/api/etapas/${origem.id}/excluir`, { destinoEtapaId: destino.id });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.movidas, 1);

    const depois = (await funis()).find((x) => x.id === f.id)!;
    assert.ok(!depois.etapas.some((e) => e.id === origem.id), 'a etapa apagada some da lista');
    const o = await admin.get(`/api/oportunidades/${op}`);
    assert.equal(o.corpo.etapaId, destino.id);
    const hist = await b.admin.query(
      'SELECT 1 FROM oportunidade_etapa_historico WHERE oportunidade_id = $1 AND etapa_anterior_id = $2 AND etapa_nova_id = $3',
      [op, origem.id, destino.id]);
    assert.equal(hist.rows.length, 1, 'a mudança entra no histórico de etapa');
  });

  test('etapa nova depois de apagar uma não colide na ordem', async () => {
    const f = (await funis()).find((x) => x.nome === 'Etapas')!;
    const r = await admin.post(`/api/funis/${f.id}/etapas`, { nome: 'E' });
    assert.equal(r.status, 201, JSON.stringify(r.corpo));
    assert.equal(r.corpo.etapas.at(-1).nome, 'E');
  });

  test('não apaga a última etapa do funil', async () => {
    const f = await novoFunil('Uma etapa', ['Única']);
    const r = await admin.post(`/api/etapas/${f.etapas[0]!.id}/excluir`, {});
    assert.equal(r.status, 409);
  });
});

describe('mover lead entre funis e apagar funil', () => {
  test('mudar a oportunidade para a etapa de outro funil muda o funil junto', async () => {
    const lista = await funis();
    const a = lista.find((x) => x.nome === 'Harmonização facial')!;
    const destino = lista.find((x) => x.nome === 'Botox')!.etapas[1]!;
    const op = await leadEm(a.etapas[0]!.id, '(31) 97000-0003');
    const r = await admin.patch(`/api/oportunidades/${op}`, { etapaId: destino.id });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.etapaId, destino.id);
    assert.equal(r.corpo.pipelineNome, 'Botox');
  });

  test('apagar funil com leads exige destino em outro funil e leva todos, abertos e fechados', async () => {
    const lista = await funis();
    const alvo = lista.find((x) => x.nome === 'Harmonização facial')!;
    const destino = lista.find((x) => x.nome === 'Botox')!.etapas[0]!;
    const aberta = await leadEm(alvo.etapas[0]!.id, '(31) 97000-0004');
    const fechada = await leadEm(alvo.etapas[1]!.id, '(31) 97000-0005');
    const motivo = (await admin.get('/api/funil')).corpo.motivosPerda[0].id;
    assert.equal((await admin.patch(`/api/oportunidades/${fechada}`, { statusComercial: 'perdido', motivoPerdaId: motivo })).status, 200);

    assert.equal((await admin.post(`/api/funis/${alvo.id}/excluir`, {})).status, 422);
    const mesmoFunil = await admin.post(`/api/funis/${alvo.id}/excluir`, { destinoEtapaId: alvo.etapas[0]!.id });
    assert.equal(mesmoFunil.status, 422);

    const r = await admin.post(`/api/funis/${alvo.id}/excluir`, { destinoEtapaId: destino.id });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.movidas, 2);
    assert.ok(!(await funis()).some((x) => x.id === alvo.id));
    for (const id of [aberta, fechada]) {
      const o = await admin.get(`/api/oportunidades/${id}`);
      assert.equal(o.corpo.etapaId, destino.id);
    }
    assert.equal((await admin.get(`/api/kanban?funil=${alvo.id}`)).status, 404);
  });

  test('funil vazio é apagado sem pedir destino', async () => {
    const f = await novoFunil('Vazio');
    const r = await admin.post(`/api/funis/${f.id}/excluir`, {});
    assert.equal(r.status, 200);
  });

  test('o nome de um funil apagado pode ser usado de novo', async () => {
    await novoFunil('Vazio');
  });

  test('reabrir oportunidade fechada numa etapa apagada volta para a 1ª etapa do funil', async () => {
    const f = await novoFunil('Reabrir', ['X', 'Y']);
    const op = await leadEm(f.etapas[1]!.id, '(31) 97000-0006');
    const motivo = (await admin.get('/api/funil')).corpo.motivosPerda[0].id;
    await admin.patch(`/api/oportunidades/${op}`, { statusComercial: 'perdido', motivoPerdaId: motivo });
    assert.equal((await admin.post(`/api/etapas/${f.etapas[1]!.id}/excluir`, {})).status, 200, 'fechada não exige destino');
    const r = await admin.patch(`/api/oportunidades/${op}`, { statusComercial: 'em_aberto' });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.etapaId, f.etapas[0]!.id);
  });

  test('mover contatos em massa só mexe no funil da etapa escolhida', async () => {
    const lista = await funis();
    const botox = lista.find((x) => x.nome === 'Botox')!;
    const outro = lista.find((x) => x.nome === 'Etapas')!;
    const opOutro = await leadEm(outro.etapas[0]!.id, '(31) 97000-0007');
    const contatoId = (await admin.get(`/api/oportunidades/${opOutro}`)).corpo.contatoId;

    const r = await admin.post('/api/contatos/mover-etapa', { ids: [contatoId], etapaId: botox.etapas[2]!.id });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    assert.equal(r.corpo.criadas, 1, 'ganha uma oportunidade no Botox');
    assert.equal(r.corpo.movidas, 0, 'a do outro funil não é mexida');
    assert.equal((await admin.get(`/api/oportunidades/${opOutro}`)).corpo.etapaId, outro.etapas[0]!.id);
  });
});

describe('permissões e isolamento', () => {
  test('atendente vê os funis mas não altera', async () => {
    const r = await atendente.get('/api/funis');
    assert.equal(r.status, 200);
    const f = r.corpo[0];
    assert.equal((await atendente.post('/api/funis', { nome: 'Do atendente' })).status, 403);
    assert.equal((await atendente.patch(`/api/funis/${f.id}`, { nome: 'X' })).status, 403);
    assert.equal((await atendente.post(`/api/funis/${f.id}/etapas`, { nome: 'X' })).status, 403);
    assert.equal((await atendente.patch(`/api/etapas/${f.etapas[0].id}`, { nome: 'X' })).status, 403);
    assert.equal((await atendente.post(`/api/etapas/${f.etapas[0].id}/excluir`, {})).status, 403);
  });

  test('outra empresa não vê nem altera os funis da Aurora', async () => {
    const aurora = await funis();
    const lista = (await horizonte.get('/api/funis')).corpo as Funil[];
    assert.ok(!lista.some((f) => aurora.some((a) => a.id === f.id)));
    const alvo = aurora.find((f) => f.nome === 'Botox')!;
    assert.equal((await horizonte.patch(`/api/funis/${alvo.id}`, { nome: 'Invadido' })).status, 404);
    assert.equal((await horizonte.post(`/api/funis/${alvo.id}/etapas`, { nome: 'Invadido' })).status, 404);
    assert.equal((await horizonte.patch(`/api/etapas/${alvo.etapas[0]!.id}`, { nome: 'Invadido' })).status, 422);
    assert.equal((await horizonte.get(`/api/kanban?funil=${alvo.id}`)).status, 404);
    // Mover oportunidade da Horizonte para uma etapa da Aurora
    const opH = (await horizonte.get('/api/kanban')).corpo.colunas.flatMap((c: { oportunidades: { id: string }[] }) => c.oportunidades)[0];
    if (opH) assert.equal((await horizonte.patch(`/api/oportunidades/${opH.id}`, { etapaId: alvo.etapas[0]!.id })).status, 422);
    assert.equal((await funis()).find((f) => f.id === alvo.id)!.nome, 'Botox');
  });
});
