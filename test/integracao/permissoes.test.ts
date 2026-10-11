/**
 * Testes de integração — F-05: permissões por papel.
 *
 * Valida que atendentes (Bruno) são impedidos pelo backend de executar ações
 * reservadas a admin/supervisor, e que admins (Patrícia) continuam operando
 * normalmente. A camada frontend já trata as flags de PermissoesDTO; aqui
 * testamos a barreira real no servidor.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

let b: BancoTeste;
let api: ApiTeste;
let admin: Cliente;      // Patrícia (admin)
let atendente: Cliente;  // Bruno (atendente)

before(async () => {
  b = await criarBancoTeste('permissoes');
  api = await subirApi(b);
  admin = await api.entrar('patricia@aurora.demo');
  atendente = await api.entrar('bruno@aurora.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
});

describe('sessão retorna permissões', () => {
  test('admin recebe todas as permissões', async () => {
    const r = await admin.get('/api/sessao');
    assert.equal(r.status, 200);
    assert.ok(r.corpo.permissoes, 'sessão deve conter permissoes');
    assert.equal(r.corpo.permissoes.gerenciarConfig, true);
    assert.equal(r.corpo.permissoes.editarContatos, true);
    assert.equal(r.corpo.permissoes.editarTodasOportunidades, true);
    assert.equal(r.corpo.permissoes.editarFinanceiro, true);
    assert.equal(r.corpo.permissoes.atribuirConversas, true);
  });

  test('atendente recebe permissões restritas', async () => {
    const r = await atendente.get('/api/sessao');
    assert.equal(r.status, 200);
    assert.ok(r.corpo.permissoes, 'sessão deve conter permissoes');
    assert.equal(r.corpo.permissoes.gerenciarConfig, false);
    assert.equal(r.corpo.permissoes.editarContatos, false);
    assert.equal(r.corpo.permissoes.editarTodasOportunidades, false);
    assert.equal(r.corpo.permissoes.editarFinanceiro, false);
    assert.equal(r.corpo.permissoes.atribuirConversas, false);
  });
});

describe('contatos — restrição de edição', () => {
  let contatoId: string;

  before(async () => {
    // Listar contatos para pegar um id
    const r = await admin.get('/api/contatos');
    assert.ok(r.corpo.length > 0, 'deve existir pelo menos um contato no seed');
    contatoId = r.corpo[0].id;
  });

  test('admin pode editar contato', async () => {
    const r = await admin.patch(`/api/contatos/${contatoId}`, { nome: 'Nome Editado Admin' });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.nome, 'Nome Editado Admin');
  });

  test('atendente não pode editar contato (403)', async () => {
    const r = await atendente.patch(`/api/contatos/${contatoId}`, { nome: 'Tentativa' });
    assert.equal(r.status, 403);
    assert.equal(r.corpo.erro, 'sem_permissao');
  });
});

describe('oportunidades — restrição por papel', () => {
  let opAdmin: string;        // oportunidade de outro responsável
  let opAtendente: string;    // oportunidade atribuída ao Bruno
  let brunoId: string;

  before(async () => {
    // Descobrir o id do Bruno
    const sessao = await atendente.get('/api/sessao');
    brunoId = sessao.corpo.usuario.id;

    // Buscar oportunidades do kanban
    const kanban = await admin.get('/api/kanban');
    const ops = kanban.corpo.colunas.flatMap((c: any) => c.oportunidades);
    assert.ok(ops.length > 0, 'deve existir oportunidades no seed');

    // Pegar uma op qualquer e atribuir ao admin (garantir que não é do Bruno)
    opAdmin = ops[0].id;
    await admin.patch(`/api/oportunidades/${opAdmin}`, { responsavelId: sessao.corpo.usuario.id === brunoId ? null : undefined });

    // Se a op já é do Bruno, pegar outra; se não, atribuir uma ao Bruno
    const outra = ops.find((o: any) => o.id !== opAdmin);
    if (outra) {
      opAtendente = outra.id;
      await admin.patch(`/api/oportunidades/${opAtendente}`, { responsavelId: brunoId });
    } else {
      // Só existe uma: atribuir ao Bruno para testar, e reatribuir depois
      opAtendente = opAdmin;
      await admin.patch(`/api/oportunidades/${opAtendente}`, { responsavelId: brunoId });
      opAdmin = ''; // marcar como indisponível
    }
  });

  test('atendente pode editar título da própria oportunidade', async () => {
    const r = await atendente.patch(`/api/oportunidades/${opAtendente}`, { titulo: 'Editado pelo Bruno' });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.titulo, 'Editado pelo Bruno');
  });

  test('atendente pode mover etapa da própria oportunidade', async () => {
    // Pegar etapas do funil
    const kanban = await atendente.get('/api/kanban');
    const etapas = kanban.corpo.pipeline.etapas;
    assert.ok(etapas.length >= 2, 'deve haver pelo menos 2 etapas');

    const op = await admin.get(`/api/oportunidades/${opAtendente}`);
    const etapaAtual = op.corpo.etapaId;
    const outraEtapa = etapas.find((e: any) => e.id !== etapaAtual);
    assert.ok(outraEtapa, 'deve existir outra etapa');

    const r = await atendente.patch(`/api/oportunidades/${opAtendente}`, { etapaId: outraEtapa.id });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.etapaId, outraEtapa.id);
  });

  test('atendente não pode editar oportunidade de outro (403)', async () => {
    if (!opAdmin) return; // skip se só havia uma op
    // Garantir que opAdmin não é do Bruno
    await admin.patch(`/api/oportunidades/${opAdmin}`, { responsavelId: null });

    const r = await atendente.patch(`/api/oportunidades/${opAdmin}`, { titulo: 'Invasão' });
    assert.equal(r.status, 403);
    assert.equal(r.corpo.erro, 'sem_permissao');
  });

  test('atendente não pode alterar valor financeiro (403)', async () => {
    const r = await atendente.patch(`/api/oportunidades/${opAtendente}`, { valorEstimadoCents: 50000 });
    assert.equal(r.status, 403);
    assert.equal(r.corpo.erro, 'sem_permissao');
  });

  test('atendente não pode alterar valor da proposta (403)', async () => {
    const r = await atendente.patch(`/api/oportunidades/${opAtendente}`, { valorPropostaCents: 70000 });
    assert.equal(r.status, 403);
    assert.equal(r.corpo.erro, 'sem_permissao');
  });

  test('atendente não pode marcar como ganho (403)', async () => {
    const r = await atendente.patch(`/api/oportunidades/${opAtendente}`, {
      statusComercial: 'ganho', valorFechadoCents: 50000, dataVenda: '2024-06-01',
    });
    assert.equal(r.status, 403);
    assert.equal(r.corpo.erro, 'sem_permissao');
  });

  test('atendente não pode marcar como perdido (403)', async () => {
    const kanban = await admin.get('/api/kanban');
    const motivos = kanban.corpo.pipeline.motivosPerda;
    const r = await atendente.patch(`/api/oportunidades/${opAtendente}`, {
      statusComercial: 'perdido', motivoPerdaId: motivos[0]?.id ?? null,
    });
    assert.equal(r.status, 403);
    assert.equal(r.corpo.erro, 'sem_permissao');
  });

  test('admin pode alterar qualquer campo financeiro', async () => {
    const r = await admin.patch(`/api/oportunidades/${opAtendente}`, { valorEstimadoCents: 99900 });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.valorEstimadoCents, 99900);
  });
});

describe('conversas — atribuição restrita para atendente', () => {
  let conversaId: string;
  let brunoId: string;
  let patriId: string;

  before(async () => {
    const sessaoB = await atendente.get('/api/sessao');
    brunoId = sessaoB.corpo.usuario.id;
    const sessaoP = await admin.get('/api/sessao');
    patriId = sessaoP.corpo.usuario.id;

    const r = await admin.get('/api/conversas?aba=todas');
    assert.ok(r.corpo.conversas.length > 0, 'deve existir conversa no seed');
    conversaId = r.corpo.conversas[0].id;
  });

  test('atendente pode assumir conversa para si', async () => {
    const r = await atendente.patch(`/api/conversas/${conversaId}`, { responsavelId: brunoId });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.responsavelId, brunoId);
  });

  test('atendente pode remover responsável da conversa', async () => {
    const r = await atendente.patch(`/api/conversas/${conversaId}`, { responsavelId: null });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.responsavelId, null);
  });

  test('atendente não pode atribuir conversa a outro (403)', async () => {
    const r = await atendente.patch(`/api/conversas/${conversaId}`, { responsavelId: patriId });
    assert.equal(r.status, 403);
    assert.equal(r.corpo.erro, 'sem_permissao');
  });

  test('admin pode atribuir conversa a qualquer um', async () => {
    const r = await admin.patch(`/api/conversas/${conversaId}`, { responsavelId: brunoId });
    assert.equal(r.status, 200);
    assert.equal(r.corpo.responsavelId, brunoId);
  });
});

describe('instâncias e configurações — bloqueio para atendente', () => {
  test('atendente não pode cadastrar instância (403)', async () => {
    const r = await atendente.post('/api/instancias', {
      nome: 'Tentativa', provedor: 'simulador', identificador: 'sim-hack', apiUrl: null, apiToken: null,
    });
    assert.equal(r.status, 403);
    assert.equal(r.corpo.erro, 'sem_permissao');
  });
});
