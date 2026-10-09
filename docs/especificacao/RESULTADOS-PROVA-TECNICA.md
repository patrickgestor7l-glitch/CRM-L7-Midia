# Resultados da prova técnica — integração Uazapi

**08/10/2026 · Escopo isolado, nenhum módulo do CRM construído**

---

## 1. O que foi efetivamente verificado

96 testes automatizados, 0 falhas, nenhum tocando a rede. Typecheck limpo.

| # | Verificado | Como | Ref. |
|---|---|---|---|
| 1 | Receptor rejeita corpo grande, flood, segredo errado e **token do corpo errado** | 11 testes | RN-ARQ-31 |
| 2 | 200 chega antes do processamento terminar | medição de latência, 300ms | RN-ARQ-07 |
| 3 | 3 replays do mesmo payload → 1 mensagem, 1 contato, 1 conversa | ponta a ponta HTTP | CA-03 |
| 4 | Payload que **alega** outra empresa grava na instância autenticada | teste com payload hostil | RN-ARQ-08 |
| 5 | Empresa A não lê dado de B; operação sem contexto lança | 4 testes | CA-01 |
| 6 | `Read` não regride para `Sent`; sequência embaralhada converge | 11 testes | RN-MSG-02 |
| 7 | Envio grava localmente **antes** da chamada; timeout não reenvia | 8 testes | RN-ARQ-11 |
| 8 | Payload persistido não contém corpo de mensagem nem token; TTL 180 dias | 3 testes | DEC-15 |
| 9 | Atribuição ausente é **registrada como ausente**, nunca inventada | 11 testes | RN-ARQ-03 |
| 10 | Token não aparece em log nem em mensagem de erro | 7 testes | RN-SEC-02 |
| 11 | Variações do mesmo número convergem para um E.164 | 8 testes | — |

### Um defeito real que os testes encontraram

O receptor usava `queueMicrotask` para enfileirar o processamento depois de responder 200. **Microtasks rodam no mesmo tick, antes de o Node fazer flush do socket** — então um processamento pesado atrasava a resposta, exatamente o que RN-ARQ-07 proíbe. Trocado por `setImmediate`, que cai na fase de check, depois do I/O.

Isso não apareceria em revisão de código nem em "o código compilou": a ordem das linhas estava certa, o comportamento é que não era.

---

## 2. Decisões técnicas tomadas nesta etapa

| Decisão | Razão |
|---|---|
| **Chave de idempotência é `(empresa_id, provedor_id)`**, onde `provedor_id` é o `id` consolidado | É o identificador estável da API. O `track_id` **não serve**: a doc diz que aceita duplicados e não é chave de idempotência |
| **Status correlaciona por `provedor_message_id`**, não por `provedor_id` | Descoberta ao ler `/webhook/messages_update`: o evento não traz objeto `message`, traz `event.MessageIDs` — que são os `messageid` do WhatsApp |
| **Envio grava local ANTES de chamar a API** | Gravar depois deixaria uma mensagem possivelmente enviada sem registro nenhum após timeout — impossível reconciliar |
| **`GroupReceipts` não altera status** | Documentado: a leitura de um participante não significa que o grupo leu. Fonte de verdade é `/message/status` |
| **Varredura de atribuição sem caminho fixo** | A doc não documenta nenhum caminho; fixar um seria chute. A varredura **reporta onde achou** — é a evidência do S-01 |
| **JIDs `@lid` recusados** | Não contêm telefone utilizável; tratá-los como número criaria contatos fantasma |
| **Corpo da mensagem removido do payload persistido** | Resolve o conflito LGPD × reprocessamento (P0-4): preserva contexto, descarta conteúdo |
| **`setImmediate` em vez de `queueMicrotask`** | Ver o defeito acima |
| **Campos explícitos em vez de parameter properties** | O modo strip-only do Node não as suporta |

---

## 3. Limitações encontradas na API

Todas verificadas na documentação oficial em 08/10/2026.

| # | Limitação | Impacto | Mitigação nesta POC |
|---|---|---|---|
| L1 | **`ctwa_clid` não é documentado.** Payload de `messages` documenta 14 campos; nenhum de referral | Crítico: é o diferencial do produto | Varredura defensiva que reporta o caminho. **Não resolve** — só S-01 resolve |
| L2 | **Sem retry de webhook.** "O worker não repete automaticamente uma entrega HTTP malsucedida" | Alto: receptor fora do ar = evento perdido | Nada na POC. Exige W-10 (reconciliação) |
| L3 | **Sem assinatura HMAC.** Token vem no corpo | Alto: URL vazada = injeção | Camada 4 de RN-ARQ-31, implementada e testada |
| L4 | **Retenção de 7 dias** (mensagens) e **2 dias** (mídia no CDN) | Alto: CRM é o arquivo permanente | Persistência local. Download de mídia **não implementado** nesta POC |
| L5 | **`track_id` aceita duplicados**, não é idempotência | Médio | Idempotência pelo `id` do provedor |
| L6 | **Eventos repetidos e fora de ordem** | Médio | Dedupe + máquina monotônica, testados |
| L7 | **10 req/s por instância, todas as rotas na mesma cota** | Médio: reconciliação compete com atendimento | Não implementado. Exige a fila com prioridade (W-09) |
| L8 | **`messages_update` não traz objeto `message`** | Médio: correlação por chave diferente | Implementado e testado |
| L9 | **Inconsistência na própria doc**: `id` descrito como "r + 7 hex" mas declarado `format: uuid` | Baixo | IDs tratados como string opaca, nunca parseados |
| L10 | **`queuePosition` citado nos guias, ausente do schema** de `/send/text` | Baixo | Não usado |
| L11 | **Filtros de `/message/find` não detalhados** | Médio: a reconciliação depende disso | `extrairItens()` tenta 4 formatos. **Precisa de validação real** (Etapa 6 do roteiro) |

---

## 4. O que você precisa executar

Detalhe completo em `docs/ROTEIRO-TESTE-REAL.md`. Resumo do que exige sua autorização:

| Etapa | O que faz | Risco |
|---|---|---|
| 2 | Configurar webhook da instância | Altera configuração — **anote a atual antes** |
| 5 | Envio real de mensagem | Manda WhatsApp de verdade |
| 7 | Derrubar receptor 10 min | Causa perda real de eventos (é o ponto) |
| 8 | **Spike S-01** — anúncio CTWA real | ~R$ 20 e anúncio público |

Seguras, sem consulta: etapas 0, 1, 3, 4, 6 e 9.

**A etapa 8 é a que importa.** O log já emite `caminhosEncontrados` com o caminho em notação de ponto — a evidência sai pronta.

---

## 5. Pendências para integrar ao CRM definitivo

### Bloqueantes antes de promover este código

| # | Pendência | Backlog |
|---|---|---|
| P1 | **Substituir o store em memória por Postgres com RLS.** Um store em memória não pode provar isolamento — ele prova que o *código* sempre passa contexto, não que o banco barra quem não passa | F-02, F-03, S-08 |
| P2 | **Fila durável.** A fila em memória perde tudo num restart — e sem retry do provedor, perdido é perdido | W-04 |
| P3 | **Job de reconciliação** com janela adaptativa até 7 dias | W-10 |
| P4 | **Fila por instância com prioridade** (envio > webhook > reconciliação) | W-09 |
| P5 | **Download e persistência de mídia** dentro da janela de 48h | W-06 |

### Não bloqueantes, mas necessários

| # | Pendência | Backlog |
|---|---|---|
| P6 | Abstração `ProvedorMensageria` — a POC fala direto com o cliente Uazapi; a DEC-12 prevê dois provedores | W-01 |
| P7 | Monitor de saúde (`/instance/status`, `/webhook/errors`) | W-11 |
| P8 | Conexão de instância por QR | W-02 |
| P9 | Rotação do segredo de webhook com período de graça (RN-ARQ-32) | W-03b |
| P10 | Chave mestra em secret manager, não em env | P-02, F-09 |
| P11 | Script de envio pontual para a Etapa 5 do roteiro | — |
| P12 | Validar o formato real de `/message/find` e ajustar `extrairItens()` | W-10 |

### O que pode ser promovido quase como está

`crypto.ts`, `logger.ts`, `phone.ts`, `uazapi/status.ts`, `uazapi/normalize.ts`, `uazapi/webhook-auth.ts` e `uazapi/attribution.ts` são independentes de infraestrutura e vêm com teste. `server.ts` e `ingest.ts` precisam da fila durável e do store real.

---

## 6. Conclusão honesta

**A integração funciona** no que depende de nós: autenticar, deduplicar, normalizar, enviar, atualizar estado e isolar tenants — tudo com teste.

**O que decide o produto continua em aberto** e nenhum código resolve: se o `ctwa_clid` chega. Esta POC deixou a captura pronta e instrumentada para responder essa pergunta com evidência, mas quem responde é o anúncio real.

A arquitetura não muda com o resultado do S-01 — e isso é consequência da DEC-12, que colocou a página-ponte na camada 1. Se o `ctwa_clid` não vier, perdemos a camada 3, não o produto.
