# MVP — Escopo da Primeira Versão
**Versão 1.1 · 08/10/2026 · Decisões fechadas — ver DECISOES-TOMADAS.md**

Marcações de origem conforme PRD.md §"Como ler este documento".

**Mudanças desde a v1.0:** quatro itens saíram do escopo (I-12, K-02, compartilhamento de listas, tipos extras de campo); quatro entraram (página-ponte, histórico de etapa, registro de eventos, backup testado); o DoD foi corrigido.

---

## 1. A tese do MVP

> Um CRM pode ter dezenas de funções e ainda ser ruim se as tarefas básicas forem lentas. `[PDF]`

O MVP tem **um** objetivo: colocar uma operação real rodando dentro do sistema, com uma clínica ou prestador de serviço de verdade abandonando o WhatsApp Web e a planilha.

Se ao fim da Fase 1 o cliente ainda abrir o WhatsApp Web para alguma tarefa do dia a dia, o MVP não está pronto — independente de quantos recursos tiverem sido entregues.

**O que o MVP não precisa provar:** que o rastreamento funciona.
**O que o MVP precisa garantir:** que o rastreamento **poderá** funcionar sem reconstruir o banco. `[PDF]`

Esta distinção é a decisão mais importante do planejamento. A infraestrutura de atribuição e eventos nasce na Fase 1 mesmo que os conectores só sejam liberados na Fase 3. Identificador não capturado no momento certo é identificador perdido para sempre — não existe backfill de `ctwa_clid`.

---

## 2. Dentro do MVP (Fase 1)

### 2.1 Fundação

| Item | Detalhe |
|---|---|
| Multiempresa (multi-tenant) | Isolamento de dados validado no backend em toda rota |
| Autenticação | Login por e-mail e senha, sessão, recuperação |
| Papéis e permissões | Administrador · Supervisor · Atendente |
| Escopo de visibilidade | Próprios · equipe · todos |
| Auditoria | Alteração de valor, responsável, status comercial e exclusão |

### 2.2 Canal WhatsApp

| Item | Detalhe |
|---|---|
| Conexão de instância | Criação, pareamento (QR/código), estado da sessão |
| Recepção de mensagens | Webhook com aceite imediato e fila durável |
| **Reconciliação** | Job que recupera mensagens perdidas por falha de entrega do webhook — **obrigatório, não opcional** (ver §5) |
| Envio de mensagens | Texto e mídia, com estado real por mensagem |
| Deduplicação | Por ID de mensagem do provedor |
| Persistência de mídia | Download e armazenamento próprio dentro da janela de 48h do CDN |
| Saúde da conexão | Indicador visível de instância conectada/desconectada |

### 2.3 Núcleo comercial

| Item | Detalhe |
|---|---|
| Contato | CRUD, normalização E.164, detecção de duplicado por telefone |
| Conversa | Thread, status da conversa, atribuição de responsável |
| Oportunidade | CRUD, pipeline, etapa, status comercial, motivo de perda |
| Kanban | Arrastar, totais por coluna (3 números separados), ações rápidas |
| Caixa de entrada | 3 colunas, abas, ações completas dentro do chat |
| Campos personalizados | **6 tipos**: texto, número, moeda, data, seleção única, sim/não. Obrigatoriedade por etapa |
| **Histórico de etapa** | 🆕 Toda mudança gravada com etapa anterior, nova, autor e timestamp — sem backfill possível depois |
| Filtros e busca | Filtros combináveis + listas inteligentes salvas (sem compartilhamento) |
| Valores comerciais | Estimado, proposta, fechado, recebido, saldo derivado |
| Atividades | Tarefas, lembretes e agendamentos com situação |
| Próxima ação | Alerta de oportunidade em aberto sem próxima atividade |

### 2.4 Infraestrutura de rastreamento — sem interface de conector

**Entra na Fase 1 a camada de dados e a página-ponte.** A página-ponte subiu de fase por decisão DEC-12: é ela que garante atribuição desde o primeiro cliente, independente do resultado dos spikes, e serve Meta e Google com o mesmo código.

| Item | Detalhe |
|---|---|
| **Página-ponte** | 🆕 Captura `gclid`/`gbraid`/`wbraid`/`fbclid`/UTMs, gera token de correlação e redireciona para o `wa.me` |
| Tabela de atribuição | Estrutura separada, vinculada a contato e oportunidade |
| Captura bruta | Payload **sanitizado** (metadados e contexto, sem corpo da mensagem), TTL de 180 dias — DEC-15 |
| **Registro de eventos de conversão** | 🆕 Fatos gravados com chave de dedupe **definitiva** desde o primeiro dia. Sem isso, o histórico da Fase 1 não poderia ser entregue depois sem risco de duplicar conversão |
| Tabela de entregas | Estrutura pronta, nenhum conector ativo |
| Registro de ausência | Quando um identificador não vem, isso é registrado explicitamente `[PDF]` |

**Sem** conectores Meta/Google. **Sem** envio de evento. **Com** o histórico completo e a chave de dedupe corretos para serem entregues quando os conectores existirem.

### 2.5 Modelos iniciais

Um modelo pronto para **clínica estética** `[SUG]`: pipeline, etapas, campos personalizados (procedimento de interesse, origem), motivos de perda e tipos de atividade. É o segmento que você já domina e o melhor ponto de validação.

---

## 3. Fora do MVP — e em qual fase entra

### Fase 2 — Inteligência comercial `[PDF]`

- Relatórios de atendimento, funil, vendas e equipe
- Automações (construtor de 3 blocos) e follow-ups
- Motivos de perda com análise de gargalo
- Modelos adicionais por segmento
- Condições de pagamento, parcelas e vencimentos (DEC-05)
- Cartão do Kanban configurável, compartilhamento de listas e os 3 tipos restantes de campo personalizado
- Indicador de atendente simultâneo na conversa

### Fase 3 — Rastreamento avançado `[PDF]`

- Central de conexões Meta e Google
- Mapeamento de eventos e regras de envio
- Fila de eventos com tentativas, logs, deduplicação e diagnóstico
- Relatório de cobertura de identificadores
- Relatório Origem → Venda
- Validação de conversões com eventos reais de teste

### Fase 4 — Evolução `[PDF]`

- Outros canais de atendimento
- Sincronização de calendário
- Relatórios personalizados avançados
- IA para resumir conversas e sugerir respostas

### Nunca (nesta versão do produto) `[PDF]`

Construtor visual de fluxos · módulo financeiro completo · disparo em massa · telefonia/e-mail marketing/omnicanal · IA autônoma sem supervisão · construtor livre de dashboards.

---

## 4. Exclusões com justificativa

Itens que parecem pertencer ao MVP e não pertencem:

| Excluído do MVP | Por quê | Risco de incluir |
|---|---|---|
| **Relatórios** | O gestor precisa de 30 dias de dados reais antes de qualquer relatório fazer sentido | Construir gráficos sobre base vazia gera retrabalho quando os dados reais mostram o que realmente importa |
| **Automações** | Automação sobre funil não validado automatiza o processo errado | Cliente configura regra ruim, perde lead, culpa o sistema |
| **Conectores Meta/Google** | Dependem de viabilidade não comprovada (PRD §10.3 e §10.5) | Prometer prazo sobre integração não validada é a forma mais rápida de quebrar a confiança no projeto |
| **Múltiplos pipelines por empresa** | Um pipeline resolve 90% dos casos de PME | Multiplica complexidade de filtros, relatórios e automações sem demanda comprovada |
| **Cartão do Kanban configurável** | O padrão bem resolvido atende; configurabilidade é custo sem demanda | Tempo gasto em preferência antes de validar o padrão |
| **Compartilhamento de listas inteligentes** | Salvar é simples; compartilhar traz permissão, propriedade e edição concorrente | Três problemas novos para resolver um que ainda não apareceu |
| **Indicador de atendente simultâneo** | Resolve problema de equipe com 3+ atendentes; o primeiro cliente não tem | Recurso construído para um usuário que ainda não existe |
| **App mobile nativo** | Web responsiva atende o atendente | Dobra o custo de cada funcionalidade |
| **Importação de base legada** | Decidido (DEC-10): script pontual no onboarding | Virar funcionalidade de produto para um caso que acontece uma vez por cliente |

---

## 5. O item do MVP que ninguém espera e é obrigatório

**Job de reconciliação de mensagens.**

**Fato apurado na documentação da Uazapi** `[CONF]`: *"O worker não repete automaticamente uma entrega HTTP malsucedida."* Não há retry de webhook. Se o receptor estiver fora do ar, lento, ou responder erro, **o evento é perdido**. A documentação adiciona que um webhook lento ocupa a capacidade de entrega e que, com volume alto, eventos podem ser descartados.

Combinado com a retenção de **7 dias** de mensagens no provedor, isso significa:

- Sem reconciliação, um deploy de 3 minutos pode custar conversas perdidas sem ninguém perceber.
- A janela para recuperar é de 7 dias. Depois disso, o dado não existe em lugar nenhum.

**Portanto, no MVP:**
1. Job periódico que consulta `POST /chat/find` e `POST /message/find` e importa o que falta.
2. Consulta a `GET /webhook/errors` para diagnóstico de falhas recentes.
3. Alerta ao administrador quando a reconciliação encontra divergência acima de um limiar.

Isso não é "hardening para depois". É o que separa um CRM confiável de um CRM que perde conversa silenciosamente — e perder conversa silenciosamente é o defeito que faz um cliente cancelar e falar mal.

---

## 6. Definição de Pronto (DoD)

### 6.1 DoD de tarefa

- [ ] Funciona no fluxo completo, não só no caminho feliz
- [ ] Validação de tenant no backend, testada
- [ ] Erros tratados e exibidos ao usuário de forma acionável
- [ ] Estados de carregamento e vazio implementados
- [ ] Funciona em tela de notebook e em mobile responsivo
- [ ] Nenhum segredo (token de instância, admintoken, token de API) exposto ao frontend `[CONF]`
- [ ] Nenhum token ou conteúdo sensível em log

### 6.2 DoD do MVP — bloqueantes `[PDF]`

O MVP está pronto quando **todos** forem verdadeiros:

| # | Critério | Verificação |
|---|---|---|
| 1 | Mensagens recebidas e enviadas de forma confiável | 7 dias de operação real com uma clínica, sem perda |
| 2 | Nenhuma oportunidade perdida durante falha temporária | Receptor derrubado 10 min → 100% recuperado. Derrubado 48h → janela expande e recupera 100% |
| 3 | Isolamento de dados entre clientes | Teste por rota tentando cross-tenant → 100% negado, **incluindo reuso da mesma conexão física** |
| 4 | Movimentações comerciais auditáveis | Log com autor, valor anterior, novo e timestamp |
| 5 | **Eventos e atribuição funcionando** | Ganhar oportunidade grava `evento_conversao` com chave de dedupe definitiva; 3 cliques → 1 evento. Página-ponte correlaciona clique e conversa, com taxa medida |
| 6 | Caixa de entrada rápida | Abrir conversa com 10.000 mensagens em < 1 s |
| 7 | Os quatro estados nunca se confundem | Suíte de testes de RN-EST-01 a 04 |
| 8 | 🆕 **Receptor de webhook autenticado** | Segredo válido com token do corpo inválido é rejeitado; payload acima do limite rejeitado sem leitura |
| 9 | 🆕 **Backup restaurado com sucesso** | Restauração por ponto no tempo executada em staging, com data e resultado registrados |

**Se o spike S-01 der negativo**, o item 5 continua verificável: a página-ponte entrega correlação independente do `ctwa_clid`. Esse é exatamente o motivo de a DEC-12 ter colocado a camada 1 no MVP — o critério de pronto não fica refém de um campo não documentado.

### 6.3 O teste final

Um atendente real da clínica passa **um dia inteiro** no CRM sem abrir o WhatsApp Web.

Se abrir, anotar o motivo. Esse motivo é o próximo item do backlog, antes de qualquer coisa da Fase 2.

---

## 7. Prioridades dentro do MVP

Ordem de construção, por dependência e por risco:

Mapeamento direto para as etapas do BACKLOG:

| Etapa | Bloco | Por que nesta posição |
|---|---|---|
| **0** | Spikes de validação | Decidem a arquitetura. Antes de qualquer código de produto |
| **0.5** | Preparação (Postgres gerenciado, secret manager, CI) | Infraestrutura que as decisões DEC-14, DEC-19 e DEC-20 exigem |
| **1** | Fundação: backup → schema → RLS → auth → permissões | Tudo depende disso. Refatorar tenant depois é reescrever o sistema, e backup configurado depois do primeiro cliente não existe quando precisa |
| **2** | Integração WhatsApp + página-ponte | O componente de maior risco técnico e menor visibilidade |
| **3** | Contato / Conversa / Oportunidade + histórico + eventos + campos + atividades + valores | O modelo central e tudo que não tem backfill |
| **4** | Caixa de entrada | A tela que define se o produto é **usado** |
| **5** | Kanban e filtros | A tela que define se o produto é **vendido** |
| **6** | Onboarding, saúde da integração e offboarding | O que torna o produto entregável a um cliente real |

**Observação sobre a ordem:** os itens 2 e 3 não são glamourosos e consomem tempo sem produzir tela. É exatamente aí que projetos assim costumam cortar caminho — e é exatamente aí que se cria o retrabalho de seis meses depois.
