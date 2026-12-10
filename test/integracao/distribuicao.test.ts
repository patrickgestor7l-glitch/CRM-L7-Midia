/**
 * Testes de integração — distribuição automática de leads (rodízio).
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { criarBancoTeste, subirApi, type ApiTeste, type BancoTeste, type Cliente } from './ambiente.ts';

let b: BancoTeste;
let api: ApiTeste;
let admin: Cliente;
let atendente: Cliente;
let horizonte: Cliente;

before(async () => {
  b = await criarBancoTeste('distribuicao');
  api = await subirApi(b);
  admin = await api.entrar('patricia@aurora.demo');
  atendente = await api.entrar('bruno@aurora.demo');
  horizonte = await api.entrar('diego@horizonte.demo');
});

after(async () => {
  await api.fechar();
  await b.fechar();
});

let seq = 0;
/** Lead novo pelo simulador; devolve o nome do responsável da conversa e da oportunidade. */
async function leadNovo(): Promise<{ conversa: string | null; oportunidade: string | null; telefone: string }> {
  seq++;
  const tel = `(31) 93${String(seq).padStart(3, '0')}-0000`;
  const r = await admin.post('/api/simulador/mensagem-recebida', { telefone: tel, nome: `Lead ${seq}`, texto: 'Oi' });
  assert.ok(r.status < 300, JSON.stringify(r.corpo));
  const linha = (await b.admin.query(
    `SELECT uc.nome AS conversa, uo.nome AS oportunidade, c.telefone_e164
       FROM contato c JOIN conversa cv ON cv.contato_id = c.id
       JOIN oportunidade o ON o.contato_id = c.id
       LEFT JOIN usuario uc ON uc.id = cv.responsavel_id
       LEFT JOIN usuario uo ON uo.id = o.responsavel_id
      WHERE c.nome = $1 ORDER BY o.criada_em DESC LIMIT 1`, [`Lead ${seq}`])).rows[0];
  return { conversa: linha.conversa, oportunidade: linha.oportunidade, telefone: tel };
}

describe('distribuição de leads', () => {
  test('desligada por padrão: lead novo fica sem responsável', async () => {
    const d = await admin.get('/api/distribuicao');
    assert.equal(d.status, 200);
    assert.equal(d.corpo.ativa, false);
    // Por padrão recebem os atendentes; a administração não.
    const recebem = d.corpo.usuarios.filter((u: { recebeLeads: boolean }) => u.recebeLeads).map((u: { nome: string }) => u.nome);
    assert.deepEqual(recebem, ['Bruno Costa', 'Carla Mendes']);
    const l = await leadNovo();
    assert.equal(l.conversa, null);
    assert.equal(l.oportunidade, null);
  });

  test('ligada: rodízio entre todos os marcados, na ordem, e volta ao primeiro', async () => {
    const r = await admin.patch('/api/distribuicao', { ativa: true });
    assert.equal(r.status, 200, JSON.stringify(r.corpo));
    const nomes = [];
    for (let i = 0; i < 4; i++) {
      const l = await leadNovo();
      assert.equal(l.conversa, l.oportunidade, 'conversa e oportunidade ficam com a mesma pessoa');
      nomes.push(l.conversa);
    }
    assert.equal(nomes[0], nomes[2]);
    assert.equal(nomes[1], nomes[3]);
    assert.notEqual(nomes[0], nomes[1]);
    assert.deepEqual([...new Set(nomes)].sort(), ['Bruno Costa', 'Carla Mendes']);
  });

  test('incluir a administração no rodízio; tirar todos para a fila', async () => {
    const lista = (await admin.get('/api/distribuicao')).corpo.usuarios;
    const patricia = lista.find((u: { nome: string }) => u.nome === 'Patrícia Lima');
    await admin.patch(`/api/distribuicao/usuarios/${patricia.id}`, { recebeLeads: true });
    const nomes = new Set<string | null>();
    for (let i = 0; i < 3; i++) nomes.add((await leadNovo()).conversa);
    assert.equal(nomes.size, 3);
    for (const u of lista) await admin.patch(`/api/distribuicao/usuarios/${u.id}`, { recebeLeads: false });
    const d = (await admin.get('/api/distribuicao')).corpo;
    assert.equal(d.proximo, null);
    assert.equal((await leadNovo()).conversa, null, 'ninguém marcado: fica sem responsável');
    for (const u of lista) {
      if (u.nome !== 'Patrícia Lima') await admin.patch(`/api/distribuicao/usuarios/${u.id}`, { recebeLeads: true });
    }
  });

  test('contato que volta a comprar fica com quem já o atendia', async () => {
    const primeiro = await leadNovo();
    const ct = (await b.admin.query(`SELECT id FROM contato WHERE nome = $1`, [`Lead ${seq}`])).rows[0].id;
    const op = (await b.admin.query('SELECT id FROM oportunidade WHERE contato_id = $1', [ct])).rows[0].id;
    const motivo = (await admin.get('/api/funil')).corpo.motivosPerda[0].id;
    await admin.patch(`/api/oportunidades/${op}`, { statusComercial: 'perdido', motivoPerdaId: motivo });
    await admin.post('/api/simulador/mensagem-recebida', { telefone: primeiro.telefone, texto: 'Voltei' });
    const ops = (await b.admin.query(
      `SELECT u.nome FROM oportunidade o LEFT JOIN usuario u ON u.id = o.responsavel_id WHERE o.contato_id = $1 ORDER BY o.criada_em`, [ct])).rows;
    assert.equal(ops.length, 2);
    assert.equal(ops[1].nome, primeiro.conversa);
  });

  test('atendente não configura; cada empresa tem a sua', async () => {
    assert.equal((await atendente.get('/api/distribuicao')).status, 403);
    assert.equal((await atendente.patch('/api/distribuicao', { ativa: false })).status, 403);
    const h = await horizonte.get('/api/distribuicao');
    assert.equal(h.status, 200);
    assert.equal(h.corpo.ativa, false);
    assert.ok(!h.corpo.usuarios.some((u: { nome: string }) => u.nome === 'Bruno Costa'));
    const bruno = (await admin.get('/api/distribuicao')).corpo.usuarios.find((u: { nome: string }) => u.nome === 'Bruno Costa');
    assert.equal((await horizonte.patch(`/api/distribuicao/usuarios/${bruno.id}`, { recebeLeads: false })).status, 404);
  });
});
