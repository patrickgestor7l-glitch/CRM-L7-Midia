# ARQUITETURA
**Versão 1.3 · 09/10/2026 · Núcleo funcional implementado sobre PostgreSQL**

Marcações de verificação:
- **`[POC-OK]`** — verificado por teste na prova técnica `poc-uazapi` (96 testes, 08/10/2026).
- **`[IMPL]`** — implementado no repositório `crm` e verificado por teste **contra PostgreSQL 17 real** (65 testes de integração + 12 passos no navegador, 09/10/2026).
- **`[PEND]`** — especificado e ainda não implementado, ou implementado sem verificação suficiente.

A seção §13 lista o que foi implementado, as decisões tomadas durante a implementação e onde a implementação diverge do texto anterior desta especificação.

Mudanças desde a v1.0: isolamento multi-tenant especificado por completo, autenticação do receptor de webhook, resolução do conflito entre payload bruto e LGPD, histórico de etapa, opt-out, timezone, prioridade de fila, política de backup e offboarding.

---

## 1. Princípio que governa todas as decisões

> **A lógica comercial é separada dos conectores externos.** `[PDF]`

O CRM registra que uma oportunidade foi ganha. Depois, o motor de eventos decide se esse fato vai para a Meta, para o Google ou para ambos. Se a integração falhar, **a venda continua registrada corretamente**.

Decorrências que valem como regra de revisão de código:
- Nenhum código de domínio (oportunidade, funil, atividade) importa, referencia ou conhece Meta ou Google.
- Nenhum conector escreve em tabela de domínio.
- A comunicação entre as camadas é por **evento de domínio persistido**, nunca por chamada direta.

---

## 2. Visão em camadas

```
┌──────────────────────────────────────────────────────────┐
│  FRONTEND (SPA TypeScript)                               │
│  Zero credenciais de provedor. Fala só com nosso API.    │
└───────────────────────┬──────────────────────────────────┘
                        │ HTTPS + sessão
┌───────────────────────▼──────────────────────────────────┐
│  API DA APLICAÇÃO (Node/TypeScript)                      │
│  AuthN · AuthZ por registro · contexto de tenant         │
└───┬──────────┬──────────┬──────────┬─────────────────┬───┘
    │          │          │          │                 │
┌───▼────┐ ┌───▼─────┐ ┌──▼──────┐ ┌─▼────────┐ ┌──────▼──────┐
│DOMÍNIO │ │INGESTÃO │ │AUTOMAÇÃO│ │ EVENTOS  │ │PÁGINA-PONTE │
│comercial│ │WhatsApp │ │         │ │          │ │             │
│        │ │webhook  │ │gatilho  │ │registra  │ │captura gclid│
│contato │ │fila     │ │condição │ │resolve   │ │fbclid, UTMs │
│conversa│ │dedupe   │ │ação     │ │destinos  │ │token correl.│
│oportun.│ │reconcil.│ │antiloop │ │fila+retry│ │→ wa.me      │
│ativid. │ │envio    │ │         │ │dedupe    │ │             │
└───┬────┘ └────┬────┘ └─────────┘ └────┬─────┘ └──────┬──────┘
    │           │                       │              │
┌───▼───────────▼───────────────────────▼──────────────▼───┐
│  POSTGRES GERENCIADO (RLS) + FILA + S3                   │
└──────────────────────────────────────────────────────────┘
            │                              │
    ┌───────▼────────┐          ┌──────────▼────────────┐
    │ Provedor       │          │ CONECTORES (isolados) │
    │ WhatsApp       │          │ Meta CAPI · Google DM │
    └────────────────┘          └───────────────────────┘
```

A página-ponte é componente de primeira classe desde o MVP, por decisão DEC-12.

---

## 3. Modelo de dados

### 3.1 🔒 Isolamento multi-tenant — especificação completa

**Decisão DEC-11:** `empresa_id` em todas as tabelas + Row Level Security **forçado**.

A v1.0 dizia apenas "usar RLS". Isso era insuficiente de forma perigosa. A especificação real é esta:

**Papéis no banco**

```sql
-- Role dona do schema: executa migrações. A aplicação NUNCA usa esta role.
CREATE ROLE crm_owner;

-- Role da aplicação: sem BYPASSRLS, sem SUPERUSER, não é dona de nenhuma tabela.
CREATE ROLE crm_app NOLOGIN NOBYPASSRLS;
CREATE ROLE crm_api LOGIN INHERIT IN ROLE crm_app;
```

**RN-SEC-05** A aplicação conecta exclusivamente como `crm_api`. Se ela conectar como dona das tabelas, **o RLS não se aplica** — o dono ignora políticas por padrão no Postgres. Esse detalhe é o que transforma um isolamento aparente em nenhum isolamento.

**Política em cada tabela**

```sql
ALTER TABLE contato ENABLE ROW LEVEL SECURITY;
ALTER TABLE contato FORCE  ROW LEVEL SECURITY;   -- obrigatório

CREATE POLICY tenant_isolation ON contato
  USING      (empresa_id = current_setting('app.empresa_id', true)::uuid)
  WITH CHECK (empresa_id = current_setting('app.empresa_id', true)::uuid);
```

**RN-SEC-06** `FORCE ROW LEVEL SECURITY` é obrigatório em toda tabela com `empresa_id`. Sem ele, a política vale para uns papéis e não para outros.

**RN-SEC-07** `WITH CHECK` é obrigatório junto do `USING`. Sem ele, o isolamento protege leitura mas permite **escrever** registro com `empresa_id` de outro tenant.

**Injeção de contexto (DEC-16)**

```sql
BEGIN;
  SET LOCAL app.empresa_id = '<uuid da empresa da sessão>';
  -- toda operação de domínio acontece aqui
COMMIT;
```

**RN-SEC-08** Toda operação de domínio roda **dentro de uma transação**, com `SET LOCAL`. `SET LOCAL` expira no fim da transação; `SET` simples persiste na conexão e vaza para a próxima requisição que pegar aquela conexão do pool.

**RN-SEC-09** Pool da aplicação em **session mode**. PgBouncer em *transaction mode* é proibido neste projeto. A conexão é devolvida ao pool com `RESET ALL`.

**RN-SEC-10** Quando `app.empresa_id` não está definido, `current_setting('app.empresa_id', true)` devolve NULL e a política não casa com nada — **a consulta retorna zero linhas**, que é o comportamento seguro. Nunca usar um valor padrão.

**Defesa em profundidade**

| Camada | Controle |
|---|---|
| Banco | RLS forçado, role sem bypass |
| Aplicação | Validação explícita de `empresa_id` em toda consulta de domínio |
| API | Contexto de tenant derivado **da sessão autenticada**, nunca de parâmetro da requisição |
| Teste | F-06 no CI, incluindo o caso de reuso de conexão |

**RN-SEC-11** O `empresa_id` **nunca** vem do corpo, da query string ou de header da requisição. Vem da sessão. Um parâmetro de tenant controlado pelo cliente é uma falha de controle de acesso, por mais validação que tenha em volta.

`[POC-OK]` Verificado por teste que o tenant é resolvido pela **instância registrada no nosso banco**: um payload que alega `owner`/`instanceName`/`empresa_id` de outra empresa grava na instância autenticada, não na alegada.

`[IMPL]` **O RLS foi verificado contra o banco (spike S-08 concluído em 09/10/2026).** Arquivo `test/integracao/isolamento.test.ts`, 23 testes, todos executados como `crm_app` contra PostgreSQL 17:
- `crm_app` sem SUPERUSER e sem BYPASSRLS, não é membro de `crm_owner`, não é dona de nenhuma tabela;
- todas as 13 tabelas com `empresa_id` têm RLS **ativo e forçado**, com política;
- sem contexto, toda consulta devolve zero linhas, com dados existentes no banco;
- `WITH CHECK` recusa inserir ou mover registro para outra empresa (erro 42501);
- UPDATE e DELETE em registro de outra empresa afetam zero linhas;
- **a mesma conexão física** (`pg_backend_pid` idêntico) usada por duas empresas em sequência não vaza contexto;
- um `SET` de sessão acidental (em vez de `SET LOCAL`) é limpo pelo `RESET ALL` antes de a conexão voltar ao pool;
- **controle negativo:** com RLS desligado numa tabela, ou com BYPASSRLS concedido à aplicação, o mesmo teste DETECTA o vazamento. Prova que os testes passam pelo motivo certo.

O antigo `poc-uazapi/db/schema.sql` foi substituído por `crm/db/migrations/0001_fundacao.sql`, que foi executado.

### 3.2 Entidades

```sql
-- ─── Fundação ───
empresa(id uuid, nome, documento, plano, status,
        timezone text NOT NULL DEFAULT 'America/Sao_Paulo',   -- DEC-18
        expediente jsonb,                                      -- DEC-04
        retencao_mensagens_dias int,
        criado_em timestamptz, configuracoes jsonb)

usuario(id, empresa_id, nome, email, senha_hash, papel,
        escopo_visibilidade, ativo, ultimo_acesso,
        UNIQUE(empresa_id, email))

equipe(id, empresa_id, nome)
usuario_equipe(usuario_id, equipe_id)

-- ─── Canal ───
instancia_whatsapp(id, empresa_id, provedor, provedor_instancia_id,
                   token_cifrado, chave_dados_cifrada,        -- DEC-20
                   webhook_segredo_hash,                       -- P0-3
                   numero, estado, ultima_sincronizacao,
                   reconciliacao_janela_ate timestamptz)       -- P1-10

-- ─── Núcleo comercial ───
contato(id, empresa_id, nome, telefone_e164, email, empresa_nome,
        opt_out bool DEFAULT false,                            -- P1-8
        opt_out_em timestamptz, opt_out_origem text,
        base_legal text,                                       -- LGPD
        criado_em timestamptz, origem_primeira_entrada,
        UNIQUE(empresa_id, telefone_e164))

conversa(id, empresa_id, contato_id, instancia_id, canal,
         provedor_chat_id, status_conversa, responsavel_id,
         ultima_mensagem_em, ultima_mensagem_de,
         primeira_resposta_em,
         UNIQUE(empresa_id, instancia_id, provedor_chat_id))

mensagem(id, empresa_id, conversa_id,
         oportunidade_id NULL,          -- carimbo histórico, DEC-01
         provedor_message_id, direcao, tipo, texto,
         midia_url_propria, midia_mimetype, status,
         enviada_por_id NULL, nota_interna bool,
         automatica bool,               -- DEC-04 item 3
         timestamp_provedor timestamptz, recebida_em timestamptz,
         UNIQUE(empresa_id, provedor_message_id))
-- payload_bruto NÃO fica aqui (P2-17). Ver webhook_payload.

pipeline(id, empresa_id, nome, padrao bool, ativo)
etapa(id, pipeline_id, nome, ordem, cor, campos_obrigatorios jsonb)

oportunidade(id, empresa_id, contato_id, conversa_id NULL,
             anterior_id NULL,                                 -- DEC-03
             pipeline_id, etapa_id, titulo,
             responsavel_id, equipe_id,
             status_comercial, motivo_perda_id NULL,
             moeda char(3) NOT NULL DEFAULT 'BRL',             -- P2-19
             valor_estimado_cents, valor_proposta_cents,
             valor_fechado_cents, valor_recebido_cents,
             data_prevista_fechamento, data_venda,
             criada_em, atualizada_em, ultima_interacao_em,
             parada_desde)

-- NOVA (P1-7): sem isto, relatório de funil é impossível
oportunidade_etapa_historico(
  id, empresa_id, oportunidade_id,
  etapa_anterior_id NULL, etapa_nova_id,
  alterada_por_id NULL, alterada_por_automacao_id NULL,
  alterada_em timestamptz)

motivo_perda(id, empresa_id, nome, ordem, ativo)

atividade(id, empresa_id, contato_id NULL, oportunidade_id NULL,
          tipo, titulo, descricao, responsavel_id,
          data_hora timestamptz, duracao_min NULL,
          status, situacao_agendamento NULL,
          concluida_em, criada_por_id, criada_por_automacao_id NULL)

-- ─── Extensibilidade ───
campo_personalizado(id, empresa_id, entidade, chave, nome, tipo,
                    opcoes jsonb, obrigatorio_em_etapas jsonb,
                    exibir_em jsonb, filtrable bool, ordem)
valor_campo(id, empresa_id, campo_id, entidade, entidade_id, valor jsonb,
            UNIQUE(campo_id, entidade, entidade_id))

lista_inteligente(id, empresa_id, nome, filtros jsonb,
                  criada_por_id, compartilhada bool)
```

**RN-ARQ-26** Toda tabela nasce com `empresa_id`, `criado_em` e `atualizado_em`. Acrescentar `empresa_id` em tabela já populada é uma das migrações mais caras que existem.

**RN-ARQ-27** Todos os campos de data/hora são `timestamptz` e armazenam **UTC**. Conversão para `empresa.timezone` acontece na borda — exibição e agrupamento de relatório (DEC-18).

### 3.3 Payload bruto — tabela própria com TTL

Resolve simultaneamente o conflito com LGPD (P0-4) e a inflação da tabela de mensagens (P2-17).

```sql
webhook_payload(
  id, empresa_id, instancia_id,
  provedor_message_id NULL,
  evento_tipo,
  payload_sanitizado jsonb,   -- metadados + contexto; SEM corpo da mensagem
  recebido_em timestamptz,
  expira_em timestamptz        -- recebido_em + 180 dias (DEC-15)
)
```

**RN-ARQ-02** `payload_sanitizado` preserva identificadores, timestamps, tipo e os blocos de contexto (`contextInfo`, `content` estruturado). **O corpo textual da mensagem é removido antes de gravar** — ele já está em `mensagem` e respeita a retenção de lá.

**RN-ARQ-09** É esta tabela que permite reprocessar o histórico se descobrirmos depois que o `ctwa_clid` vinha num campo que não estávamos lendo. Dada a incerteza documentada, é provável que precisemos.

**RN-ARQ-28** Expurgo automático diário por `expira_em`. Exclusão de contato por solicitação do titular remove os payloads correspondentes na mesma transação.

### 3.4 Atribuição

```sql
atribuicao(
  id, empresa_id,
  contato_id, conversa_id, oportunidade_id NULL,
  canal,
  -- Meta
  ctwa_clid NULL, fbclid NULL, fbc NULL, fbp NULL,
  -- Google
  gclid NULL, gbraid NULL, wbraid NULL,
  -- Contexto
  source_id NULL, source_type NULL, source_url NULL, headline NULL,
  campanha_id NULL, conjunto_id NULL, anuncio_id NULL,
  utm_source NULL, utm_medium NULL, utm_campaign NULL,
  utm_content NULL, utm_term NULL,
  -- Rastreabilidade
  capturado_em timestamptz,
  origem_captura,   -- webhook_payload | pagina_ponte | manual
  identificadores_ausentes jsonb
)

-- Página-ponte (DEC-12, camada 1)
token_correlacao(
  id, empresa_id, token,
  gclid NULL, gbraid NULL, wbraid NULL, fbclid NULL,
  utms jsonb, user_agent, ip_hash,
  criado_em timestamptz, expira_em timestamptz,   -- 7 dias
  consumido_por_conversa_id NULL)
```

**RN-ARQ-03** `identificadores_ausentes` registra explicitamente o que **não** veio. O sistema nunca aparenta rastreamento completo quando não é.

**RN-ARQ-04** A atribuição é vinculada ao contato e à conversa na entrada e **copiada** para a oportunidade quando ela é criada. Copiar, não referenciar: se o contato voltar em abril por outro anúncio, a oportunidade de janeiro mantém a atribuição de janeiro.

**RN-ARQ-29** Correlação da página-ponte: o token chega na mensagem pré-preenchida e é consumido na primeira mensagem da conversa. Fallback por telefone + janela de 30 minutos quando o token não vier. Correlação por fallback é marcada como tal em `origem_captura` — **nunca apresentada como certeza**.

### 3.5 Eventos e entregas

```sql
evento_conversao(
  id, empresa_id, oportunidade_id, contato_id,
  tipo, ocorrido_em timestamptz,
  valor_cents NULL, moeda NULL,
  snapshot_atribuicao jsonb,
  sequencia int NOT NULL DEFAULT 1,          -- DEC-17
  chave_dedupe text NOT NULL,
  criado_em,
  UNIQUE(empresa_id, chave_dedupe))

entrega_evento(
  id, empresa_id, evento_id,
  destino, conta_destino_id,
  estado,   -- pendente | enviando | aceito_aguardando_processamento
            -- | entregue | rejeitado | sem_identificador | nao_mapeado
  tentativas, proxima_tentativa_em,
  request_payload jsonb, response_payload jsonb,
  codigo_erro NULL, mensagem_erro NULL,
  enviado_em NULL,
  UNIQUE(evento_id, destino))

conexao_plataforma(
  id, empresa_id, plataforma, conta_externa_id,
  dataset_id NULL, waba_id NULL,
  credencial_cifrada, chave_dados_cifrada,
  expira_em, estado, ultimo_diagnostico_em)

mapeamento_evento(
  id, empresa_id, evento_interno, plataforma,
  evento_externo, condicao jsonb, ativo)
```

**RN-ARQ-05** `sem_identificador` é resultado de primeira classe, não erro. Alimenta o relatório de cobertura e é o número que explica honestamente por que nem toda venda aparece no Gerenciador.

**RN-ARQ-06** `snapshot_atribuicao` congela os identificadores no momento do fato.

**RN-ARQ-23** `chave_dedupe = hash(empresa_id, oportunidade_id, tipo, sequencia)`, com constraint única. `sequencia` só incrementa por intenção deliberada; replay, reprocessamento e clique duplo nunca incrementam (DEC-17).

**RN-ARQ-30** `entregue` só é atingível quando a plataforma confirma item a item. Para a Data Manager API, que é assíncrona e devolve apenas `request_id`, o estado final por via de API é **`aceito_aguardando_processamento`**. A interface mostra exatamente isso. Exibir "entregue" seria mentira de produto.

### 3.6 Auditoria

```sql
log_auditoria(id, empresa_id, usuario_id, entidade, entidade_id,
              acao, valor_anterior jsonb, valor_novo jsonb,
              ip, user_agent, ocorrido_em timestamptz)
```

Registra: alteração de valores, mudança de responsável, exclusão, mudança de status comercial, alteração de permissão, conexão e desconexão de integração.

---

## 4. Camada de integração WhatsApp

Tudo nesta seção decorre de documentação verificada do provedor em 08/10/2026 `[CONF]`.

### 4.1 Restrições reais

| Restrição | Consequência |
|---|---|
| **Sem retry de webhook** | Reconciliação ativa obrigatória |
| **Receptor lento atrasa a fila da instância**; eventos podem ser descartados | Responder 200 antes de qualquer processamento |
| **Retenção de 7 dias** | O CRM é o arquivo permanente; janela de recuperação é de 7 dias |
| **Mídia no CDN por 2 dias** | Download imediato para storage próprio |
| **10 req/s por instância, burst 20** | Fila única por instância com prioridade |
| **Sem HMAC; token no corpo** | Autenticação própria (§4.2) |
| **`track_id` aceita duplicados** | Idempotência pelo ID da mensagem `[POC-OK]` |
| **Eventos repetidos e fora de ordem** | Dedupe + máquina de estados monotônica `[POC-OK]` |
| **`messages_update` NÃO traz objeto `message`** — traz `event.MessageIDs`, que são os `messageid` do WhatsApp | A correlação de status é por `provedor_message_id`, **não** pelo `id` consolidado `[POC-OK]` |
| Doc inconsistente: `id` descrito como "r + 7 hex" mas declarado `format: uuid` | IDs tratados como string opaca, nunca parseados `[POC-OK]` |
| Filtros aceitos por `/message/find` não detalhados na doc | A reconciliação depende disso — **validação real pendente** `[PEND]` |

### 4.2 🔒 Receptor de webhook — autenticação

A v1.0 validava apenas um segredo na URL. Insuficiente.

```
POST /webhooks/whatsapp/{instancia_id}/{segredo}
```

**RN-ARQ-31** Validação em quatro camadas, nesta ordem, antes de qualquer gravação:
1. **Tamanho do corpo** acima do limite → rejeita sem ler
2. **Rate limit por instância** no receptor → excedido, responde 429 e descarta
3. **Segredo da URL** conferido contra `webhook_segredo_hash` daquela instância
4. **Token do corpo** comparado em **tempo constante** contra o token cifrado da instância

O passo 4 é a defesa mais óbvia disponível e estava ausente na v1.0. O provedor envia o token da instância no payload justamente porque não assina a requisição.

`[POC-OK]` As quatro camadas estão implementadas e cobertas por 11 testes, incluindo o caso central: **segredo de URL válido + token do corpo inválido → 403**, sem gravar nada.

**RN-ARQ-08** A empresa é resolvida pela instância autorizada no **nosso** banco. `owner` e `instanceName` do payload são dados, nunca autorização.

**RN-ARQ-32** O segredo do webhook é rotacionável sem derrubar a instância: período de graça aceitando segredo antigo e novo.

### 4.3 Fluxo de ingestão

```
POST /webhooks/whatsapp/{instancia}/{segredo}
  ├─ 1. Valida (RN-ARQ-31: tamanho → rate limit → segredo → token)
  ├─ 2. Sanitiza e persiste em webhook_payload
  ├─ 3. RESPONDE 200                           ← antes de tudo
  └─ 4. Enfileira

WORKER
  ├─ Resolve a empresa pela instância
  ├─ Abre transação e define app.empresa_id    ← RN-SEC-08
  ├─ Deduplica por provedor_message_id
  ├─ Normaliza telefone (E.164)
  ├─ Upsert contato → conversa → mensagem
  ├─ Consome token de correlação, se houver     ← RN-ARQ-29
  ├─ Extrai atribuição do payload sanitizado
  ├─ Baixa e armazena mídia (janela de 48h)
  ├─ Carimba oportunidade na mensagem           ← DEC-01
  ├─ Aplica automações
  ├─ Emite eventos de domínio
  └─ Notifica a interface
```

**RN-ARQ-07** O passo 3 acontece antes do 4. A documentação do provedor é explícita: não aguardar enfileiramento nem regras de negócio antes de responder.

**RN-ARQ-07a** `[POC-OK]` **O enfileiramento usa `setImmediate`, nunca `queueMicrotask`.** Microtasks executam no mesmo tick, **antes** de o runtime fazer flush do socket da resposta — com processamento pesado, o 200 chega atrasado mesmo com a ordem das linhas correta. Defeito real encontrado pelo teste de latência da prova técnica; não apareceria em revisão de código.

**RN-ARQ-07b** `[POC-OK]` Pelo mesmo motivo, o processamento do evento **não roda no processo do receptor** em produção. Trabalho síncrono pesado em runtime single-thread atrasa a resposta independente da ordem de enfileiramento.

### 4.4 Fila por instância com prioridade

Todas as rotas compartilham a cota de 10 req/s por instância. Sem prioridade, a reconciliação consome a cota e o atendente leva 429 ao enviar mensagem.

**RN-ARQ-33** Fila única por instância, com três níveis:

| Prioridade | O quê | Orçamento |
|---|---|---|
| **1 — Alta** | Envio iniciado por atendente | Sem limite dentro da cota |
| **2 — Média** | Download de mídia, consulta de status | Até 30% da cota |
| **3 — Baixa** | Reconciliação, diagnóstico | Até 20% da cota, suspensa quando a prioridade 1 está ativa |

**RN-ARQ-34** `/chat/details` respeita o limite adicional de 4 consultas concorrentes por instância. Para listas, usar `/chat/avatar`, que é mais leve.

**RN-ARQ-09b** `Retry-After` do header 429 é respeitado literalmente. Backoff exponencial com jitter a partir dele.

### 4.5 Reconciliação com janela adaptativa

| Job | Frequência | Janela |
|---|---|---|
| Conversas | 15 min | — |
| Mensagens | 15 min | **Adaptativa** |
| `GET /webhook/errors` | 1 h | — |
| `GET /instance/status` | 5 min | — |

**RN-ARQ-35** A janela de reconciliação é de 24h no ciclo normal e **expande automaticamente até 7 dias** quando o monitor registra indisponibilidade do receptor, erro de webhook ou `*_queue_full`. O campo `instancia.reconciliacao_janela_ate` controla isso.

Motivo: a retenção do provedor é de 7 dias, e essa é a janela real de recuperação. Uma falha num feriado prolongado excede 24h e o dado se perde dentro do prazo em que ainda era recuperável.

**RN-ARQ-10** Toda reconciliação usa o mesmo caminho de upsert idempotente do webhook.

### 4.6 Envio

**RN-ARQ-11** Timeout nunca gera retry automático. Consultar `/message/find` pelo ID antes de qualquer reenvio.
**RN-ARQ-12** Falha é exibida ao atendente com ação de reenvio manual.
**RN-ARQ-13** Máquina de estados monotônica: `Queued < Sent < Delivered < Read/Played`. Evento que proponha regressão é descartado.

### 4.7 Abstração de provedor

Interface `ProvedorMensageria`: `enviarTexto` · `enviarMidia` · `baixarMidia` · `consultarMensagem` · `listarConversas` · `estadoInstancia` · `normalizarWebhook`.

Deixou de ser conveniência e virou requisito: a DEC-12 prevê **dois provedores em produção simultaneamente** — Uazapi na camada 1 e Cloud API oficial na camada 2.

---

## 5. Motor de automação

```sql
automacao(id, empresa_id, nome, gatilho, condicoes jsonb, acoes jsonb,
          ativa, criada_por_id)
execucao_automacao(id, empresa_id, automacao_id, entidade, entidade_id,
                   estado, resultado jsonb, erro,
                   executada_em, profundidade int)
```

**RN-ARQ-14** Profundidade máxima de encadeamento: 3.
**RN-ARQ-15** Limite de execuções por oportunidade por janela.
**RN-ARQ-16** Condições de parada obrigatórias e não removíveis: comprou · perdido · **opt-out** · respondeu.
**RN-ARQ-17** Ação agendada **revalida** a condição no momento de executar. Lembrete agendado ontem não dispara se o lead comprou hoje de manhã.
**RN-ARQ-36** No MVP, a ação de envio de mensagem não existe (DEC-06). O motor é construído com a ação prevista na estrutura, mas desabilitada.

---

## 6. Motor de eventos e conectores

### 6.1 Duas etapas

```
ETAPA A — Registro (síncrono, mesma transação do domínio)
  Oportunidade ganha → evento_conversao criado com snapshot → commit.
  O CRM já cumpriu seu papel.

ETAPA B — Entrega (assíncrona, isolada, falível)
  Resolver destinos → validar identificadores
    ausente → "sem_identificador", não envia, não é erro
  → enfileirar → enviar com backoff → registrar
```

**RN-ARQ-18** A Etapa B jamais falha a Etapa A.

**RN-ARQ-37** A Etapa A existe **desde a Fase 1**, sem a Etapa B. Os eventos são registrados desde o primeiro cliente, com chave de dedupe definitiva, e ficam prontos para entrega quando os conectores existirem. Isso resolve a lacuna entre o DoD do MVP e o backlog.

### 6.2 Conector Meta `[CONF]`

| Aspecto | Definição |
|---|---|
| Endpoint | `POST graph.facebook.com/v{N}/{DATASET_ID}/events` |
| Dataset | criado a partir do `waba_id` |
| Permissões | `whatsapp_business_management`, `whatsapp_business_manage_events`, acesso avançado Marketing API |
| Obrigatórios | `action_source: "business_messaging"`, `messaging_channel: "whatsapp"`, `user_data.whatsapp_business_account_id`, `user_data.ctwa_clid`, `event_name`, `event_time` |
| Eventos | lista fechada — mapeamento em DECISOES-TOMADAS.md DEC-09 |
| Dedupe | **nossa responsabilidade** — a Meta não deduplica business messaging |

**RN-ARQ-19** `ctwa_clid` **nunca** é hasheado. Hashear = atribuição zero.
**RN-ARQ-38** Este conector só é ativado para clientes na camada 2 da DEC-12 (Cloud API). Cliente na camada 1 vê a funcionalidade marcada como indisponível com a razão explícita, nunca com erro genérico.

### 6.3 Conector Google `[CONF]`

**Data Manager API, obrigatoriamente** — a janela de acesso legado à Google Ads API fechou em 15/06/2026.

| Aspecto | Definição |
|---|---|
| Developer token | não necessário |
| Clique | `adIdentifiers.gclid`, sem hash |
| Dados pessoais | SHA-256 hex |
| Partial failure | **não suportado** — um campo inválido rejeita o request inteiro |
| Resposta | assíncrona, apenas `request_id` |
| Dedupe | `transactionId` |

**RN-ARQ-20** Lotes de no máximo **50 eventos**, com validação local estrita antes do envio. Um evento malformado no meio de 500 derruba os 500.
**RN-ARQ-21** Sem confirmação item a item. Estado final por API é `aceito_aguardando_processamento` (RN-ARQ-30).
**RN-ARQ-22** Sem página-ponte não há `gclid`. Por DEC-12, a página-ponte é parte do MVP e isso deixa de ser risco.

---

## 7. Segurança

### 7.1 Credenciais

**RN-SEC-01** Token de instância e `admintoken` vivem apenas no backend, cifrados.
**RN-SEC-02** Nunca em `NEXT_PUBLIC_*`/`VITE_*`, no bundle, em `localStorage`, em log ou em analytics.
**RN-SEC-03** Rotação suportada; caches invalidados imediatamente.
**RN-SEC-04** SSE do provedor nunca é consumido pelo navegador.

**RN-SEC-12** Envelope encryption (DEC-20): credenciais cifradas por chave de dados; chaves de dados cifradas pela chave mestra, que vive em **secret manager separado do ambiente da aplicação**. Rotação da mestra sem redeploy.

### 7.2 Dados e LGPD

| Controle | Implementação |
|---|---|
| Em trânsito | TLS obrigatório |
| Em repouso | Envelope encryption para credenciais e identificadores |
| Plataformas | Hash conforme exigência de cada destino |
| Retenção de mensagens | `empresa.retencao_mensagens_dias`, expurgo diário |
| Retenção de payload bruto | 180 dias, sanitizado (DEC-15) |
| Base legal | `contato.base_legal` e `opt_out` |
| Exclusão do titular | Propaga para mensagens, mídias, payloads e eventos não enviados |
| Logs | Nunca token, nunca conteúdo de mensagem |

### 7.3 Observabilidade

`correlation_id` que percorre webhook → fila → domínio → evento → entrega. Sem ele, diagnosticar "por que a venda do cliente X não chegou na Meta" vira arqueologia.

---

## 8. Tratamento de falhas

| Falha | Detecção | Resposta | Visível para |
|---|---|---|---|
| Instância desconectada | status a cada 5 min | Banner + alerta; envios em fila | Admin e atendente |
| Webhook não entregue | Reconciliação + `/webhook/errors` | Janela expande até 7 dias | Admin |
| Rate limit 429 | `Retry-After` | Backoff; prioridade 3 suspensa | Logs |
| Envio falhou | Status `Failed` | Marcação + reenvio manual | Atendente |
| Mídia expirada | Download na ingestão | Retry imediato, depois "indisponível" | Atendente |
| Token de plataforma expirado | Erro de auth | Conexão inválida; eventos ficam pendentes, **não são descartados** | Admin |
| Evento rejeitado | Resposta de erro | Estado `rejeitado` com motivo; reprocessável sem duplicar | Admin |
| Sem identificador | Validação pré-envio | `sem_identificador`; alimenta cobertura | Admin |
| Automação em loop | Contador de profundidade | Interrupção + alerta | Admin |
| Contexto de tenant ausente | RLS | Zero linhas + erro de aplicação | Logs + alerta |

**RN-ARQ-25** **Saúde da integração** é tela de primeira classe. Um CRM pode parecer ótimo na demonstração e perder a confiança do cliente se as mensagens pararem sem aviso.

---

## 9. Backup, continuidade e offboarding

Ausente na v1.0. Como o CRM é a única cópia permanente do histórico (o provedor retém 7 dias), isto é requisito de projeto, não tarefa de operação.

### 9.1 Backup (DEC-19)

| Parâmetro | Valor |
|---|---|
| RPO | **15 minutos** (PITR do Postgres gerenciado) |
| RTO | **4 horas** |
| Retenção de backup | 30 dias |
| Teste de restauração | **Mensal**, com registro de data e resultado |
| Mídia | Storage com versionamento e replicação |

**RN-ARQ-39** Restauração nunca testada é backup que não existe. O teste mensal é tarefa recorrente com responsável nomeado.

### 9.2 Offboarding

**RN-ARQ-40** Cancelamento do cliente segue três etapas:
1. **Suspensão** — acesso bloqueado, dados preservados, instância desconectada, automações pausadas, eventos pendentes cancelados
2. **Janela de exportação** — 30 dias para o cliente baixar contatos, oportunidades e histórico em CSV
3. **Expurgo** — após a janela, exclusão definitiva com registro em auditoria

---

## 10. Stack

| Decisão | Escolha | Ref. |
|---|---|---|
| Backend | Node + TypeScript, monorepo com tipos compartilhados | DEC-13 |
| Banco | **Postgres gerenciado** com PITR | DEC-14, DEC-19 |
| Pooling | Pool da aplicação em session mode; PgBouncer transaction mode proibido | DEC-16 |
| Fila | Postgres com `SKIP LOCKED` no MVP; migrar se o volume exigir | — |
| Frontend | SPA TypeScript, tempo real via WebSocket do **nosso** backend | RN-SEC-04 |
| Storage | S3-compatível com versionamento | DEC-19 |
| App e workers | VPS própria com Docker | DEC-14 |
| Secrets | Secret manager separado do ambiente da aplicação | DEC-20 |

---

## 11. Metas de performance

Unificadas (corrige a inconsistência da v1.0).

| Tela | Meta | Volume de referência |
|---|---|---|
| Lista de conversas | < 1 s | 5.000 conversas |
| Abrir thread | < 1 s | 10.000 mensagens na conversa |
| Kanban | < 1 s | 2.000 oportunidades, carregamento paginado por coluna |
| Busca | < 500 ms | 50.000 contatos |
| Receptor de webhook | < 100 ms até o 200 | sob carga |
| Mensagem nova na tela | < 2 s | — |

---

## 12. Quadro final de decisões

| Decisão | Escolha | Status |
|---|---|---|
| Modelo do produto | SaaS multiempresa | fechado |
| Canal inicial | **Dois provedores**: Uazapi (padrão) e Cloud API (camada 2) | DEC-12 |
| Atribuição | **Página-ponte desde o MVP** + identificadores oportunistas | DEC-12 |
| Organização comercial | Contato, conversa e oportunidade separados; 1:N | DEC-01 |
| Interface principal | Caixa de entrada e Kanban | fechado |
| Isolamento | `empresa_id` + RLS forçado, role sem bypass, session pooling | DEC-11, DEC-16 |
| Autenticação do webhook | Segredo por instância + token do corpo em tempo constante | novo |
| Reconciliação | Ativa, janela adaptativa até 7 dias | novo |
| Fila | Prioridade por tipo de operação | novo |
| Rastreamento | Motor próprio; Etapa A desde a Fase 1 | DEC-12 |
| Payload bruto | Sanitizado, TTL 180 dias | DEC-15 |
| Timezone | UTC no banco, fuso da empresa na borda | DEC-18 |
| Backup | RPO 15 min, RTO 4h, teste mensal | DEC-19 |
| Cifragem | Envelope com chave mestra externa | DEC-20 |
| Stack | Node/TS, Postgres gerenciado, VPS própria | DEC-13, DEC-14 |


---

## 13. Implementação do núcleo funcional (09/10/2026)

Repositório `crm`. Nenhuma integração externa ativa: não há conexão com Uazapi, Meta ou Google.

### 13.1 O que foi implementado e verificado `[IMPL]`

| Área | Implementado | Evidência |
|---|---|---|
| Banco | PostgreSQL 17, migração versionada `0001_fundacao.sql` com checksum (migração aplicada e depois editada aborta o processo) | Aplicada em todos os testes; reaplicação não reexecuta |
| Roles | `crm_owner` (NOLOGIN, BYPASSRLS, dona) e `crm_app` (aplicação). O provisionamento reafirma `NOBYPASSRLS` a cada execução | `isolamento.test.ts` |
| Isolamento | RLS forçado em 13 tabelas + **chaves estrangeiras compostas** `(empresa_id, id)` | 23 testes contra o banco, incluindo controle negativo |
| Autenticação | Login por e-mail/senha (scrypt), sessão opaca em cookie `HttpOnly; SameSite=Strict`, só o sha256 do token no banco | `api.test.ts` |
| Contatos | Criar, ler, editar, buscar (nome, e-mail, trecho do telefone), telefone único por empresa, histórico de alterações | `api.test.ts`, navegador |
| Conversas | Lista com abas (não respondidas, minhas, todas), busca, thread, responsável, abrir/fechar | `api.test.ts`, navegador |
| Mensagens | Ingestão pelo mesmo caminho para webhook e simulador; resposta simulada; nota interna | `api.test.ts`, navegador |
| Oportunidades | Criar, editar, mover de etapa, ganho/perda com regras, reabrir, valores em centavos, saldo derivado | `api.test.ts`, navegador |
| Kanban | Colunas pelas etapas, arrastar com rollback se o servidor recusar, três totais separados | Navegador |
| Histórico | Mudança de etapa e alterações relevantes gravadas por **gatilho no banco** | `api.test.ts`, navegador |
| Webhook | Receptor da prova técnica portado para o banco: 4 camadas de autenticação, 200 antes de processar | `api.test.ts` |
| Persistência | Dados sobrevivem a `SIGKILL` do servidor | `persistencia.test.ts` |
| Interface | React; caixa de entrada, funil, contatos, detalhe; responsiva até 390 px | 12 passos no Chromium |

### 13.2 Decisões tomadas durante a implementação

| Decisão | Motivo |
|---|---|
| **E-mail de login único globalmente**, em tabela `credencial` separada de `usuario` | Resolve P2-16 da auditoria: o mesmo e-mail em duas empresas deixaria o login ambíguo. Separar impede que um atendente leia o hash de senha de um colega |
| `credencial` e `sessao` **sem nenhum privilégio** para `crm_app`; acesso só por funções `SECURITY DEFINER` com `search_path` fixo | O login acontece antes de existir contexto de empresa. A função de sessão deriva a empresa do usuário; a aplicação não consegue criar sessão em outra empresa |
| `crm_owner` com **BYPASSRLS** e NOLOGIN | As funções de autenticação precisam ler antes do contexto de empresa. Ninguém conecta como `crm_owner` |
| **Chaves estrangeiras compostas** `(empresa_id, x_id)` em toda referência | No Postgres, a checagem de FK **não passa pelo RLS**. Sem a composição, uma linha da empresa A poderia apontar para um registro da B. Verificado por teste |
| `etapa` ganhou `empresa_id` | A especificação (§3.2) não tinha; sem ele não há RLS na tabela |
| **Histórico e auditoria por gatilho**, não por código | Nenhuma rota, script ou correção futura consegue alterar uma oportunidade sem deixar rastro. A aplicação só insere e lê: UPDATE e DELETE nessas tabelas são negados |
| `mensagem.origem` (`webhook`/`simulador`/`interface`) + `simulada` + 5 `CHECK` | O banco impede: webhook marcado como simulado, simulador marcado como real, e **mensagem da interface que se passe por envio real** (`interface_sem_envio_real`) |
| Instância com `provedor = 'simulador'` | O simulador usa o mesmo caminho de ingestão do webhook real; só a procedência muda |
| Regras de ganho e perda como `CHECK` no banco | `ganho` exige valor fechado e data; `perdido` exige motivo. A API traduz a violação numa mensagem compreensível |
| **Telefone digitado** tem normalização própria | Defeito encontrado na revisão visual: `(11) 91234-5678` virava `+11912345678` (EUA). A função da prova técnica supõe JID com código do país. Corrigido com 7 testes |
| **PostgreSQL embutido** (binários oficiais via npm) no desenvolvimento | Roda sem instalar Postgres nem Docker. Em produção continua valendo a DEC-14 (Postgres gerenciado) |
| Proteção CSRF: mutação só com `Content-Type: application/json` + cookie `SameSite=Strict` | Formulário de outro site não envia JSON sem preflight, e a API não responde preflight |
| Fontes servidas localmente; CSP `font-src 'self'` sem `data:` | Defeito encontrado: o build embutia fontes como `data:` e a própria CSP as bloqueava. Corrigido no build, não afrouxando a política |

### 13.3 Onde a implementação diverge desta especificação

| Especificação | Implementação | Situação |
|---|---|---|
| Fila durável no Postgres (`SKIP LOCKED`) | O webhook processa com `setImmediate`, em memória | `[PEND]` Um reinício entre o 200 e o processamento perde o evento. Sem impacto agora (sem webhook real); bloqueante antes da conexão real |
| Tempo real por WebSocket | Consulta periódica: 5 s na caixa de entrada, 15 s no funil | Suficiente para teste. `[PEND]` |
| DEC-20 envelope encryption em uso | Módulo portado e testado, coluna `token_cifrado` existe, mas **nenhuma credencial real é gravada** | `[PEND]` até haver instância real |
| Permissões por papel e escopo de visibilidade (PRD §2.2) | Papéis gravados, **mas não aplicados**: todo usuário vê e edita tudo da própria empresa | `[PEND]` O isolamento ENTRE empresas é real; DENTRO da empresa ainda não há restrição |
| DEC-19 backup com PITR | Não se aplica ao Postgres embutido de desenvolvimento | `[PEND]` até provisionar o banco de produção |
| Conversa → oportunidade (DEC-01) | `oportunidade.conversa_id` canônico + carimbo em `mensagem.oportunidade_id` | Conforme |
| Metas de §11 (10.000 mensagens, 2.000 cartões em < 1 s) | Thread limitada às 500 mensagens mais recentes; Kanban carrega tudo de uma vez | `[PEND]` Desempenho **não medido** com esses volumes |
