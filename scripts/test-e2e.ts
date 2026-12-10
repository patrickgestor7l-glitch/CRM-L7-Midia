/// <reference lib="dom" />
/**
 * npm run test:e2e
 *
 * Executa no navegador (Chromium, sem janela) o MESMO roteiro de teste manual
 * do README, contra servidor e Postgres reais e descartáveis. Salva uma
 * captura por passo em test-results/e2e/.
 *
 * Navegador: usa o Chromium do Playwright se PLAYWRIGHT_CHROMIUM apontar para
 * ele; senão tenta o Chrome instalado na máquina.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import pg from 'pg';
import { chromium, type Page } from 'playwright-core';
import { iniciarPostgresEmbutido } from '../server/db/embutido.ts';
import { provisionarTudo } from '../server/db/provisionamento.ts';
import { encerrarPool, iniciarPool } from '../server/db/conexao.ts';
import { criarApp } from '../server/app.ts';
import { popularDemo } from '../seed/demo.ts';
import { silenciarLogs } from '../server/lib/logger.ts';

silenciarLogs(true);
const porta = async () => new Promise<number>((r) => { const s = createServer(); s.listen(0, () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });

const pasta = `.data/e2e-${randomBytes(4).toString('hex')}`;
const senhaApp = randomBytes(12).toString('hex');
const pgEmb = await iniciarPostgresEmbutido({ pasta, porta: await porta(), senhaAdmin: randomBytes(12).toString('hex') });
await provisionarTudo({ adminUrl: pgEmb.adminUrl, nomeBanco: 'crm', senhaApp, pastaMigracoes: 'db/migrations' });
const adminUrl = pgEmb.adminUrl.replace(/\/postgres$/, '/crm');
await popularDemo(adminUrl);
const appUrl = new URL(adminUrl);
appUrl.username = 'crm_app';
appUrl.password = senhaApp;
iniciarPool(appUrl.toString());
const app = criarApp({ pastaWeb: resolve('web/dist'), cookieSeguro: false, simuladorPermitido: true });
const p = await porta();
await new Promise<void>((r) => app.listen(p, r));
const BASE = `http://localhost:${p}`;

const saida = 'test-results/e2e';
rmSync(saida, { recursive: true, force: true });
mkdirSync(saida, { recursive: true });

const caminhos = [
  process.env['PLAYWRIGHT_CHROMIUM'],
  '/opt/pw-browsers/chromium-1194/chrome-linux/chrome',
].filter((c): c is string => Boolean(c && existsSync(c)));
const navegador = await chromium.launch(caminhos[0] ? { executablePath: caminhos[0] } : { channel: 'chrome' });

const resultados: { passo: string; ok: boolean; erro?: string }[] = [];
let n = 0;
async function passo(nome: string, page: Page, fn: () => Promise<void>) {
  n++;
  const rotulo = `${String(n).padStart(2, '0')} ${nome}`;
  try {
    await fn();
    resultados.push({ passo: rotulo, ok: true });
    process.stdout.write(`  ✓ ${rotulo}\n`);
  } catch (e) {
    resultados.push({ passo: rotulo, ok: false, erro: (e as Error).message.split('\n')[0] });
    process.stdout.write(`  ✗ ${rotulo}\n      ${(e as Error).message.split('\n')[0]}\n`);
  } finally {
    await page.waitForTimeout(300); // deixa animações de entrada terminarem antes da captura
    await page.screenshot({ path: `${saida}/${String(n).padStart(2, '0')}-${nome.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png` });
  }
}

const errosConsole: string[] = [];
let opId = '';
try {
  const ctx = await navegador.newContext({ viewport: { width: 1440, height: 900 }, locale: 'pt-BR' });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errosConsole.push(String(e)));
  // Respostas HTTP de erro que o app trata (401 antes do login, 404 no teste de
  // isolamento) aparecem como "Failed to load resource"; não são falhas de JS.
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errosConsole.push(m.text()); });

  await passo('entrar com e-mail e senha', page, async () => {
    await page.goto(BASE);
    await page.getByLabel('E-mail').fill('patricia@aurora.demo');
    await page.getByLabel('Senha', { exact: true }).fill('demo1234');
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.getByRole('heading', { name: 'Caixa de entrada' }).waitFor();
    await page.getByText('Clínica Aurora Estética').waitFor();
  });

  await passo('1 criar lead de teste', page, async () => {
    await page.getByRole('button', { name: 'Novo lead' }).click();
    await page.getByLabel('Nome').fill('Lead E2E');
    await page.getByLabel('WhatsApp').fill('(11) 94444-3333');
    await page.getByLabel('Interesse').fill('Preenchimento labial');
    await page.getByLabel('Valor estimado (opcional)').fill('1.500,00');
    await page.getByRole('button', { name: 'Criar lead' }).click();
    await page.locator('.thread-topo').getByText('Lead E2E').waitFor();
    assert.match(page.url(), /\/caixa\?c=/);
  });

  await passo('2 simular chegada de mensagem', page, async () => {
    await page.getByRole('button', { name: /Simular/ }).click();
    const modal = page.getByRole('dialog', { name: 'Simular mensagem recebida' });
    await modal.getByLabel('Quem envia').selectOption({ label: 'Lead E2E — (11) 94444-3333' });
    await modal.getByLabel('Mensagem').fill('Oi! Quero agendar uma avaliação.');
    await modal.getByRole('button', { name: 'Simular chegada' }).click();
    await page.locator('.balao.entrada', { hasText: 'Quero agendar uma avaliação' }).waitFor();
  });

  await passo('3 ver a conversa marcada como simulada na caixa', page, async () => {
    const balao = page.locator('.balao.entrada', { hasText: 'Quero agendar uma avaliação' });
    await balao.getByText('Recebida no simulador').waitFor();
    await page.locator('.item-conversa', { hasText: 'Lead E2E' }).getByText('Aguardando resposta').waitFor();
  });

  await passo('4 registrar resposta simulada e nota interna', page, async () => {
    await page.getByLabel('Escrever mensagem').fill('Temos quinta às 15h. Pode ser?');
    await page.getByRole('button', { name: 'Registrar resposta' }).click();
    await page.locator('.balao.saida', { hasText: 'quinta às 15h' }).getByText('Resposta simulada — não enviada').waitFor();
    await page.getByRole('button', { name: 'Nota interna', exact: true }).click();
    await page.getByLabel('Escrever nota interna').fill('Lead veio do anúncio de lábios.');
    await page.getByRole('button', { name: 'Salvar nota' }).click();
    await page.locator('.balao.nota', { hasText: 'anúncio de lábios' }).waitFor();
  });

  await passo('5 editar lead no painel lateral', page, async () => {
    const painel = page.locator('aside.painel');
    await painel.getByLabel('E-mail').fill('lead.e2e@exemplo.com');
    await painel.getByLabel('Observações').click(); // sai do campo → salva
    await painel.getByText('Salvo').first().waitFor();
    await painel.getByLabel('Responsável pela oportunidade').selectOption({ label: 'Bruno Costa' });
    await painel.getByText('Salvo').first().waitFor();
    await page.waitForTimeout(300);
  });

  await passo('6 mover a oportunidade no Kanban arrastando', page, async () => {
    await page.getByRole('link', { name: 'Funil' }).click();
    const cartao = page.locator('.cartao', { hasText: 'Lead E2E' });
    await cartao.waitFor();
    opId = (await cartao.getAttribute('data-oportunidade'))!;
    await cartao.dragTo(page.locator('section.coluna[aria-label="Agendado"]'));
    await page.locator('section.coluna[aria-label="Agendado"] .cartao', { hasText: 'Lead E2E' }).waitFor();
    await page.getByText('Lead E2E movido para Agendado').waitFor();
  });

  await passo('7 recarregar e confirmar persistência', page, async () => {
    await page.reload();
    await page.locator('section.coluna[aria-label="Agendado"] .cartao', { hasText: 'Lead E2E' }).waitFor();
    await page.locator('.cartao', { hasText: 'Lead E2E' }).click();
    const gaveta = page.locator('.gaveta');
    await gaveta.getByText('Etapa: Novo lead → Agendado').waitFor();
    // O lead nasce com quem o criou como responsável (Patrícia).
    await gaveta.getByText('Responsável: Patrícia Lima → Bruno Costa').waitFor();
    assert.equal(await gaveta.getByLabel('Valor estimado').inputValue(), '1.500,00');
    await gaveta.getByRole('button', { name: 'Fechar' }).click();
    await page.goto(`${BASE}/caixa`);
    await page.locator('.item-conversa', { hasText: 'Lead E2E' }).click();
    await page.locator('.balao.nota', { hasText: 'anúncio de lábios' }).waitFor();
    assert.equal(await page.locator('aside.painel').getByLabel('E-mail').inputValue(), 'lead.e2e@exemplo.com');
  });

  await passo('8 criar outro contato e pesquisar', page, async () => {
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: 'Contatos' }).click();
    await page.getByRole('button', { name: 'Novo contato' }).first().click();
    await page.getByLabel('Nome').fill('Contato Dois');
    await page.getByLabel('Telefone').fill('(48) 93333-2222');
    await page.getByRole('button', { name: 'Criar contato' }).click();
    await page.getByRole('heading', { name: 'Contato Dois' }).waitFor();
    await page.getByRole('button', { name: 'Todos os contatos' }).click();
    // A busca espera 250 ms antes de consultar: aguarda o resultado FILTRADO,
    // não só a presença da linha (que já existia na lista completa).
    const soUmaLinha = () => page.waitForFunction(() => document.querySelectorAll('.tabela tbody tr').length === 1);
    await page.getByLabel('Buscar contatos').fill('Dois');
    await soUmaLinha();
    await page.locator('.tabela tbody tr', { hasText: 'Contato Dois' }).waitFor();
    await page.getByLabel('Buscar contatos').fill('');
    await page.waitForFunction(() => document.querySelectorAll('.tabela tbody tr').length > 1);
    await page.getByLabel('Buscar contatos').fill('3333-22');
    await soUmaLinha();
    assert.match(await page.locator('.tabela tbody tr').first().innerText(), /Contato Dois/);
  });

  await passo('9 ganhar a oportunidade exige valor e data', page, async () => {
    await page.goto(`${BASE}/funil?op=${opId}`);
    const gaveta = page.locator('.gaveta');
    await gaveta.getByRole('button', { name: 'Marcar como ganho' }).click();
    await gaveta.getByLabel('Valor fechado').fill('1.400,00');
    await gaveta.getByRole('button', { name: 'Confirmar venda' }).click();
    await gaveta.getByText('Falta receber').waitFor();
    await gaveta.getByText('Status: Em aberto → Ganho').waitFor();
  });

  await passo('10 outra empresa não vê nada disso', page, async () => {
    await page.keyboard.press('Escape'); // fecha a gaveta do passo anterior
    await page.getByRole('button', { name: 'Sair' }).click();
    await page.getByRole('button', { name: /Diego/ }).click();
    await page.getByText('Loja Horizonte Móveis').waitFor();
    await page.getByRole('link', { name: 'Contatos' }).click();
    await page.locator('.tabela').waitFor();
    assert.equal(await page.locator('.tabela tbody tr', { hasText: 'Lead E2E' }).count(), 0);
    assert.equal(await page.locator('.tabela tbody tr', { hasText: 'Contato Dois' }).count(), 0);
    await page.goto(`${BASE}/funil?op=${opId}`);
    await page.locator('.gaveta').getByText('Oportunidade não encontrada.').waitFor();
  });

  const m = await navegador.newContext({ viewport: { width: 390, height: 844 }, locale: 'pt-BR' });
  const pm = await m.newPage();
  await passo('11 celular: caixa e conversa', pm, async () => {
    await pm.goto(BASE);
    await pm.getByRole('button', { name: /Patrícia/ }).click();
    await pm.locator('.item-conversa', { hasText: 'Lead E2E' }).click();
    await pm.locator('.balao', { hasText: 'quinta às 15h' }).waitFor();
    await pm.getByRole('button', { name: 'Voltar' }).click();
    await pm.locator('.item-conversa').first().waitFor();
  });
} finally {
  await navegador.close();
  app.closeAllConnections();
  await new Promise<void>((r) => app.close(() => r()));
  await encerrarPool();
  await pgEmb.parar();
  rmSync(pasta, { recursive: true, force: true });
}

const falhas = resultados.filter((r) => !r.ok);
process.stdout.write(`\n  ${resultados.length - falhas.length}/${resultados.length} passos aprovados no navegador\n`);
process.stdout.write(`  erros de JavaScript no console: ${errosConsole.length}\n`);
for (const e of errosConsole) process.stdout.write(`    ${e.slice(0, 200)}\n`);
process.stdout.write(`  capturas em ${saida}/\n\n`);
process.exit(falhas.length || errosConsole.length ? 1 : 0);
