# CRM L7 — núcleo funcional (Fase 2)

Primeira versão navegável do CRM: **caixa de entrada, funil (Kanban), contatos e oportunidades**, gravando num PostgreSQL real, com isolamento entre empresas garantido pelo próprio banco.

> **Neste modo local (`npm run demo`) nada fala com o WhatsApp de verdade.** As mensagens de entrada são criadas pelo **simulador** e as respostas são **registradas, não enviadas**. Toda mensagem simulada aparece com hachura diagonal e um rótulo. Fora deste modo local, o CRM já é capaz de enviar e receber mensagens reais pelo WhatsApp (via Uazapi) — veja `CLAUDE.md` e o guia de deploy para como ligar isso em produção. O banco impede que uma mensagem simulada seja gravada como se fosse real.

---

## Rodar na sua máquina

### O que você precisa

- **Node.js 22 ou mais novo** — baixe a versão LTS em [nodejs.org](https://nodejs.org). É a única instalação necessária.
- **Não precisa** instalar PostgreSQL nem Docker: o projeto traz um PostgreSQL 17 embutido, que roda dentro da pasta do projeto.

### Passo a passo

1. **Baixe e descompacte** o projeto numa pasta, por exemplo `Documentos/crm-l7`.

2. **Abra um terminal nessa pasta.**
   - **Windows:** abra a pasta no Explorador, clique na barra de endereço, digite `cmd` e tecle Enter.
   - **Mac:** abra o Terminal, digite `cd ` (com espaço), arraste a pasta para a janela e tecle Enter.

3. **Instale as dependências** (só na primeira vez, leva cerca de 1 minuto):
   ```
   npm install
   ```

4. **Suba o CRM:**
   ```
   npm run demo
   ```
   Na primeira vez ele cria o banco, aplica as migrações e coloca dados de demonstração. Espere aparecer **"Pronto. Abra http://localhost:3000"**.

5. **Abra no navegador:** [http://localhost:3000](http://localhost:3000)

6. **Para encerrar:** volte ao terminal e tecle `Ctrl+C`. Os dados ficam salvos; no próximo `npm run demo` tudo continua de onde parou.

### Logins de demonstração

Senha de todos: **`demo1234`**. Na tela de login há atalhos para entrar com um clique.

| E-mail | Pessoa | Empresa |
|---|---|---|
| patricia@aurora.demo | Patrícia Lima (admin) | Clínica Aurora Estética |
| bruno@aurora.demo | Bruno Costa (atendente) | Clínica Aurora Estética |
| carla@aurora.demo | Carla Mendes (atendente) | Clínica Aurora Estética |
| diego@horizonte.demo | Diego Ramos (admin) | Loja Horizonte Móveis |
| agencia@l7.demo | Equipe L7 (admin, operador da plataforma) | L7 Mídia (agência) — vê o painel Clientes |

Existem **duas empresas** de propósito: entrando como Diego, nada da Clínica Aurora aparece. É assim que o isolamento pode ser conferido no navegador.

### Começar do zero

Apaga **todos** os dados locais e recria a demonstração:
```
npm run demo:reset
```

### Se algo der errado

| Sintoma | O que fazer |
|---|---|
| `npm: command not found` | O Node.js não está instalado ou o terminal foi aberto antes da instalação. Instale e abra um terminal novo. |
| "porta 3000 em uso" | Outro programa usa a porta. Crie (ou edite) o arquivo `.env` e coloque `PORT=3001`. |
| "porta 54329 em uso" | Outro Postgres embutido ficou aberto. Feche os outros terminais do CRM, ou defina `EMBEDDED_PG_PORT=54330` no `.env`. |
| Tela de login em branco | Rode `npm run demo` de novo: ele recompila a interface antes de subir. |

---

## Roteiro de teste manual

Cada passo diz o que fazer e o que você deve ver. Entre como **Patrícia**.

### Caixa de entrada

| # | Faça | Deve acontecer |
|---|---|---|
| 1 | Clique em **Novo lead**. Preencha nome, WhatsApp `(11) 94444-3333`, interesse e valor `1.500,00`. Clique em **Criar lead**. | Abre a conversa do lead na caixa de entrada. No painel da direita aparecem o contato e a oportunidade em **Novo lead**. |
| 2 | Clique em **Simular mensagem** (botão com listras). Em "Quem envia", escolha o lead criado. Escreva uma mensagem e clique em **Simular chegada**. | A mensagem aparece à esquerda com o rótulo **Recebida no simulador**. Na lista, a conversa ganha a bolinha laranja e o selo **Aguardando resposta**. |
| 3 | Com **Resposta simulada** selecionado, escreva uma resposta e clique em **Registrar resposta** (ou `Ctrl+Enter`). | A resposta aparece à direita com o rótulo **Resposta simulada — não enviada**. O selo "Aguardando resposta" some. |
| 4 | Clique em **Nota interna**, escreva algo e clique em **Salvar nota**. | Aparece um bloco amarelo **Nota interna — só a equipe vê**. A nota **não** conta como resposta ao lead. |
| 5 | No painel da direita, altere o **e-mail** e clique fora do campo. Troque o **Responsável pela oportunidade**. Mude a **Etapa do funil**. | A cada alteração aparece **Salvo** em verde. |
| 6 | Clique em **Ver detalhes e histórico**. | Cada alteração está no histórico, com data, hora e quem fez. |

### Funil (Kanban)

| # | Faça | Deve acontecer |
|---|---|---|
| 7 | Vá em **Funil**. Arraste o cartão do lead para outra coluna. | O cartão muda de coluna e aparece o aviso "… movido para …". Os totais da coluna se atualizam. |
| 8 | **Recarregue a página** (F5). | O cartão continua na coluna para onde você o arrastou. |
| 9 | Clique no cartão. Clique em **Marcar como ganho**, informe o valor fechado e confirme. | O cartão sai do funil (só oportunidades em aberto ficam nas colunas). **Vendas fechadas**, no topo, aumenta. |
| 10 | Num cartão aberto, clique em **Marcar como perdido**. | Pede o motivo da perda. Sem motivo, não deixa marcar. |

No topo do funil há **três números separados**: pipeline aberto (valor estimado), vendas fechadas (valor fechado) e recebido. Eles nunca são somados entre si.

### Contatos

| # | Faça | Deve acontecer |
|---|---|---|
| 11 | Vá em **Contatos** e clique em **Novo contato**. Cadastre alguém com telefone `(48) 93333-2222`. | Abre a página do contato. |
| 12 | Volte à lista e busque por um pedaço do nome, depois por `3333-22`. | Nos dois casos o contato aparece. |
| 13 | Tente cadastrar outro contato com o **mesmo telefone**. | Aparece "Já existe um contato com este telefone" e um botão para abrir o existente. |
| 14 | Na página do contato, clique em **Iniciar conversa**. | Abre a conversa desse contato na caixa de entrada. |

### Isolamento entre empresas

| # | Faça | Deve acontecer |
|---|---|---|
| 15 | Clique em **Sair** e entre como **Diego (Loja Horizonte)**. | Só aparecem os 2 contatos da Horizonte. Nada da Clínica Aurora, nem o que você criou. |
| 16 | Copie a URL de uma oportunidade da Aurora (`/funil?op=…`) quando logado como Patrícia, e abra-a logado como Diego. | Aparece **"Oportunidade não encontrada."** O banco não entrega o registro. |

---

## Testes automatizados

```
npm run verificar
```

Roda tudo, na ordem: typecheck, testes unitários, testes de integração e o roteiro acima executado num navegador real.

| Comando | O que testa | Contra o quê |
|---|---|---|
| `npm run typecheck` | Tipos do servidor, interface, testes e scripts | — |
| `npm run test:unit` | Normalização de telefone, máquina de estados, autenticação do webhook, cifragem, redação de logs | Código isolado |
| `npm run test:integracao` | API, regras de negócio, isolamento entre empresas, persistência após reinício | **PostgreSQL real e descartável** |
| `npm run test:e2e` | O roteiro manual inteiro, clicando na interface | **Chromium + servidor + PostgreSQL reais** |

Os testes de integração e de navegador sobem um PostgreSQL **próprio e temporário** e o apagam no fim. Eles nunca tocam seus dados da demonstração.

O teste de navegador precisa de um Chrome ou Chromium instalado. Se o seu não for encontrado, defina `PLAYWRIGHT_CHROMIUM` com o caminho do executável.

---

## Usar um PostgreSQL seu em vez do embutido

Crie um `.env` a partir do `.env.example` e preencha:

```
DATABASE_ADMIN_URL=postgres://postgres:SENHA_DO_SUPERUSUARIO@localhost:5432/postgres
DATABASE_URL=postgres://crm_app:SENHA_DO_APP@localhost:5432/crm
CRM_APP_PASSWORD=SENHA_DO_APP
```

Depois:
```
npm run db:migrate   # cria as roles, o banco e aplica as migrações
npm run db:seed      # dados de demonstração (recusa rodar com NODE_ENV=production)
npm run build:web
npm start
```

A conexão administrativa é usada **apenas** por migrações e seed. O servidor se recusa a subir se `DATABASE_URL` não usar a role `crm_app`.

---

## Como o projeto está organizado

```
db/migrations/        migrações SQL versionadas (com checksum)
server/
  db/                 conexão com contexto de empresa, provisionamento, Postgres embutido
  auth/               senha (scrypt) e sessão
  http/               roteador, erros, cabeçalhos de segurança
  servicos/           contatos, conversas, oportunidades, funil, ingestão, histórico
  integracao/uazapi/  módulos da prova técnica (normalização, estados, autenticação do webhook)
  compartilhado/      tipos usados pelo servidor e pela interface
  app.ts, rotas.ts, main.ts
web/src/              interface (React)
seed/demo.ts          dados fictícios
scripts/              demo, migrações, seed, testes
test/unit/            testes unitários
test/integracao/      testes contra o banco
```

Documentação de produto e arquitetura: `docs/especificacao/`.

## Segurança desta versão

- Isolamento entre empresas por **Row Level Security forçado** no PostgreSQL, testado contra o banco, inclusive com reuso da mesma conexão.
- A aplicação conecta com uma role sem privilégio de contornar o isolamento e que não é dona de nenhuma tabela.
- Senhas com scrypt. Sessão em cookie `HttpOnly` + `SameSite=Strict`; o banco guarda só o hash do token.
- A interface **não armazena nenhum token**: nem de sessão (cookie inacessível ao JavaScript), nem de integração.
- O `.env` com as senhas locais é gerado na primeira execução e está no `.gitignore`.

## O que esta versão **não** faz

Atividades e lembretes, campos personalizados, automações, relatórios, filtros combinados no Kanban, permissões por papel (hoje todo usuário vê tudo da própria empresa), envio real de mensagens e qualquer integração externa. A lista completa, com a ordem prevista, está em `docs/especificacao/BACKLOG.md`.
