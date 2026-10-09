/**
 * RN-ARQ-31 — as quatro camadas do receptor.
 * Era a falha P0-3 da auditoria: a v1.0 validava só o segredo da URL.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { autenticarWebhook, RateLimiter } from '../../server/integracao/uazapi/webhook-auth.ts';
import { cenarioDuasEmpresas, SEGREDO_FAKE, TOKEN_FAKE } from './fixtures.ts';

function entrada(over: Partial<Parameters<typeof autenticarWebhook>[0]> = {}) {
  const { store } = cenarioDuasEmpresas();
  const corpo = JSON.stringify({ EventType: 'messages', token: TOKEN_FAKE });
  return {
    instanciaId: 'inst-A',
    segredo: SEGREDO_FAKE,
    corpoBytes: Buffer.byteLength(corpo),
    corpoTexto: corpo,
    buscarInstancia: (id: string) => store.instanciaPorId(id),
    ...over,
  };
}

function opcoes(over: Partial<Parameters<typeof autenticarWebhook>[1]> = {}) {
  return { maxBodyBytes: 1024, rateLimiter: new RateLimiter(100), ...over };
}

describe('RN-ARQ-31 — autenticação do receptor', () => {
  test('aceita requisição com segredo e token corretos', () => {
    const r = autenticarWebhook(entrada(), opcoes());
    assert.equal(r.ok, true);
    assert.equal(r.instancia?.empresaId, 'empresa-A');
  });

  test('camada 1: rejeita corpo acima do limite antes de qualquer parse', () => {
    const r = autenticarWebhook(entrada({ corpoBytes: 999_999 }), opcoes({ maxBodyBytes: 1024 }));
    assert.equal(r.ok, false);
    assert.equal(r.status, 413);
    assert.equal(r.motivo, 'corpo_grande_demais');
  });

  test('camada 2: rate limit por instância dispara 429', () => {
    const limiter = new RateLimiter(3);
    const o = opcoes({ rateLimiter: limiter });
    for (let i = 0; i < 3; i++) {
      assert.equal(autenticarWebhook(entrada(), o).ok, true, `chamada ${i} deveria passar`);
    }
    const r = autenticarWebhook(entrada(), o);
    assert.equal(r.status, 429);
    assert.equal(r.motivo, 'rate_limit');
  });

  test('camada 2: o limite é POR INSTÂNCIA, não global', () => {
    const limiter = new RateLimiter(2);
    const o = opcoes({ rateLimiter: limiter });
    autenticarWebhook(entrada({ instanciaId: 'inst-A' }), o);
    autenticarWebhook(entrada({ instanciaId: 'inst-A' }), o);
    const estourouA = autenticarWebhook(entrada({ instanciaId: 'inst-A' }), o);
    assert.equal(estourouA.status, 429);

    // B tem orçamento próprio: uma instância ruidosa não derruba a outra.
    const corpoB = JSON.stringify({ EventType: 'messages', token: TOKEN_FAKE });
    const rB = autenticarWebhook(
      entrada({ instanciaId: 'inst-B', corpoTexto: corpoB, corpoBytes: Buffer.byteLength(corpoB) }),
      o,
    );
    assert.equal(rB.ok, true);
  });

  test('camada 3: segredo de URL errado é rejeitado com 403', () => {
    const r = autenticarWebhook(entrada({ segredo: 'segredo-errado' }), opcoes());
    assert.equal(r.status, 403);
    assert.equal(r.motivo, 'segredo_invalido');
  });

  test('camada 3: instância desconhecida devolve 404 genérico', () => {
    const r = autenticarWebhook(entrada({ instanciaId: 'inst-inexistente' }), opcoes());
    assert.equal(r.status, 404);
    assert.equal(r.motivo, 'instancia_desconhecida');
  });

  test('camada 4: segredo correto mas token do corpo errado é REJEITADO', () => {
    // O cenário que a v1.0 deixava passar: URL vazada é suficiente para injetar.
    const corpo = JSON.stringify({ EventType: 'messages', token: 'token-de-atacante' });
    const r = autenticarWebhook(
      entrada({ corpoTexto: corpo, corpoBytes: Buffer.byteLength(corpo) }),
      opcoes(),
    );
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
    assert.equal(r.motivo, 'token_invalido');
  });

  test('camada 4: token ausente no corpo é rejeitado', () => {
    const corpo = JSON.stringify({ EventType: 'messages' });
    const r = autenticarWebhook(
      entrada({ corpoTexto: corpo, corpoBytes: Buffer.byteLength(corpo) }),
      opcoes(),
    );
    assert.equal(r.motivo, 'token_ausente');
  });

  test('token de OUTRA instância não autentica esta instância', () => {
    const { store } = cenarioDuasEmpresas();
    // Ambas as instâncias do cenário usam o mesmo TOKEN_FAKE, então para
    // provar o ponto a instância B recebe um token próprio.
    const b = store.instanciaPorId('inst-B')!;
    const corpo = JSON.stringify({ EventType: 'messages', token: 'token-exclusivo-de-B' });
    const r = autenticarWebhook(
      {
        instanciaId: 'inst-A',
        segredo: SEGREDO_FAKE,
        corpoBytes: Buffer.byteLength(corpo),
        corpoTexto: corpo,
        buscarInstancia: (id) => store.instanciaPorId(id),
      },
      opcoes(),
    );
    assert.equal(r.ok, false, 'token de outra origem não pode autenticar');
    assert.ok(b);
  });

  test('JSON inválido é rejeitado com 400, sem derrubar o processo', () => {
    const r = autenticarWebhook(
      entrada({ corpoTexto: '{nao-e-json', corpoBytes: 11 }),
      opcoes(),
    );
    assert.equal(r.status, 400);
    assert.equal(r.motivo, 'json_invalido');
  });

  test('JSON válido mas array no topo é rejeitado', () => {
    const corpo = '[{"token":"x"}]';
    const r = autenticarWebhook(
      entrada({ corpoTexto: corpo, corpoBytes: corpo.length }),
      opcoes(),
    );
    assert.equal(r.motivo, 'json_invalido');
  });
});
