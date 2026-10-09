# DECISÕES TOMADAS
**Versão 1.1 · 08/10/2026 · Substitui DECISOES-PENDENTES.md**

Todas as 20 decisões em aberto foram fechadas. Este documento registra **o que foi decidido, por quê, e o que muda se for revertido depois**.

Regra para o futuro: nenhuma decisão aqui é alterada por conveniência durante a implementação. Se a realidade contradisser uma delas, a decisão é revista **neste documento primeiro**, com a justificativa registrada.

---

## Quadro rápido

| ID | Decisão | Escolha |
|---|---|---|
| DEC-01 | Conversa ↔ oportunidade | 1 conversa : N oportunidades |
| DEC-02 | "Conversa atrasada" | Tempo sem resposta no expediente; atividade vencida é badge separado |
| DEC-03 | Reabertura de oportunidade ganha | Sempre nova, com vínculo à anterior |
| DEC-04 | Cálculo de tempo de resposta | Agrupa consecutivas, desconta fora do expediente, bot não conta, transferência não zera |
| DEC-05 | Parcelas e condições de pagamento | Fase 2 |
| DEC-06 | Envio automático de WhatsApp | Só lembrete interno no MVP; envio com limites na Fase 2 |
| DEC-07 | Permissões granulares | Atendente edita valor próprio com auditoria; supervisor lê auditoria |
| DEC-08 | Custo de mídia | Registro manual mensal primeiro |
| DEC-09 | Mapeamento de eventos | `purchase→Purchase`, `appointment_attended→QualifiedLead`, agendamento não envia |
| DEC-10 | Importação de base legada | Script pontual, não é produto |
| DEC-11 | Isolamento multi-tenant | `empresa_id` + RLS forçado |
| DEC-12 | Caminho do CTWA | **Híbrido** + página-ponte sempre ativa |
| DEC-13 | Stack de backend | Node + TypeScript |
| DEC-14 | Infraestrutura | App na VPS própria; **Postgres gerenciado com PITR** |
| DEC-15 | Retenção do payload bruto | Só metadados e contexto, TTL 180 dias |
| DEC-16 | Pooling do Postgres | Pool da aplicação em session mode; contexto por transação |
| DEC-17 | Chave de deduplicação | Sem janela temporal; usa sequência explícita |
| DEC-18 | Timezone | UTC no banco, fuso da empresa na exibição |
| DEC-19 | Backup | RPO 15 min, RTO 4h, restauração testada mensalmente |
| DEC-20 | Chave de cifragem | Envelope encryption com chave mestra fora do ambiente da aplicação |

---

## As decisões, com justificativa

### DEC-01 · Cardinalidade conversa ↔ oportunidade
**Decidido:** 1 conversa : N oportunidades. `oportunidade.conversa_id` é o vínculo canônico. `mensagem.oportunidade_id` é **carimbo histórico derivado**, não um segundo vínculo.

**Regra de carimbo (resolve a lacuna apontada na auditoria):** quando uma oportunidade é criada, todas as mensagens da conversa **desde o fim da oportunidade anterior** (ou desde o início da conversa, se for a primeira) são carimbadas com ela, em lote, na mesma transação. Nenhuma mensagem fica órfã e o histórico não parte ao meio no relatório.

**Por quê:** N:N resolveria um caso que não existe na prática — ninguém negocia uma oportunidade em duas conversas simultâneas do mesmo contato. O custo de N:N é uma tabela de junção que complica toda consulta de funil.

**Se reverter depois:** migração média. Aceitável.

---

### DEC-02 · Definição de "conversa atrasada"
**Decidido:** a aba "Atrasadas" usa **tempo sem resposta da equipe dentro do expediente configurado**, com limiar padrão de 30 minutos, ajustável por empresa. Atividade vencida vira **badge separado** no cartão e filtro próprio.

**Por quê:** são problemas de pessoas diferentes. Lead esperando resposta é problema do atendente, agora. Tarefa vencida é problema do supervisor, hoje. Um contador que soma os dois é um número em que ninguém confia depois da primeira semana.

---

### DEC-03 · Reabertura de oportunidade ganha
**Decidido:** sempre nova oportunidade, com `oportunidade.anterior_id` apontando para a anterior. A interface mostra "2ª compra" no cartão.

**Por quê:** reabrir destrói a receita já contabilizada no período anterior. E saber que é recompra é informação comercial valiosa — para clínica, recorrência é o indicador de retenção.

---

### DEC-04 · Cálculo de tempo de resposta
**Decidido:**
1. Mensagens consecutivas do contato em janela de **1 minuto** contam como uma
2. Horário fora do expediente é **descontado**
3. Resposta automática **não** conta como primeira resposta
4. Transferência **não** zera o cronômetro — ele é do lead, não do atendente

**Por quê o item 3 é o mais importante:** se resposta automática contasse, todo cliente com bot teria "tempo de resposta de 3 segundos" e o indicador viraria lixo exatamente para quem mais precisa dele.

---

### DEC-05 · Parcelas e condições de pagamento
**Decidido:** Fase 2. No MVP, `valor_recebido` como campo único responde "quanto falta receber".

---

### DEC-06 · Envio automático de WhatsApp por automação
**Decidido:** **MVP:** automação cria apenas lembrete interno para o atendente. **Fase 2:** envio permitido com limites rígidos e não configuráveis para baixo — só em conversa já aberta nas últimas 24h, teto de volume por hora, intervalo aleatório entre envios, e parada obrigatória nas condições de RN-AUTO-02.

**Por quê:** o número banido é do cliente, não nosso, e o cliente vai culpar o CRM. Essa é a diferença entre um churn e um processo. Follow-up automático não vale esse risco antes do produto ter maturidade.

---

### DEC-07 · Permissões granulares
**Decidido:** atendente edita o valor fechado da própria oportunidade, com registro em auditoria. Supervisor tem acesso somente-leitura ao log de auditoria.

**Por quê:** bloquear o atendente cria gargalo de supervisor para cada venda. A auditoria resolve o controle sem travar a operação.

---

### DEC-08 · Origem do custo de mídia
**Decidido:** registro manual mensal por campanha. Conexão com as APIs fica para a Fase 4.

**Por quê:** entrega 80% do valor (CPL e CAC passam a existir) com 10% do esforço, e não cria dependência de mais duas integrações externas numa fase que já tem duas.

---

### DEC-09 · Mapeamento de eventos internos → oficiais

| Evento interno | Meta | Google |
|---|---|---|
| `lead_received` | não envia | ação de conversão própria |
| `lead_replied` | não envia | não envia |
| `lead_qualified` | `QualifiedLead` | ação de conversão própria |
| `appointment_scheduled` | **não envia** | ação de conversão própria |
| `appointment_attended` | `QualifiedLead` | ação de conversão própria |
| `purchase` | `Purchase` | conversão com valor |
| `lead_lost` | não envia | não envia |

**Por quê agendamento não envia para a Meta:** não existe evento oficial correspondente na lista fechada de Business Messaging, e agendamento sem comparecimento polui o aprendizado da campanha. A clínica agenda 10 e comparecem 6 — otimizar para os 10 ensina o algoritmo a buscar quem marca e não aparece.

**Por quê `appointment_attended` vira `QualifiedLead`:** comparecimento é o sinal de qualidade real antes da venda, e `QualifiedLead` é o evento da lista oficial que mais se aproxima semanticamente.

**Nota:** `lead_qualified` e `appointment_attended` mapeiam para o mesmo evento Meta. O cliente escolhe **um dos dois** na configuração, nunca os dois — senão duplica sinal.

---

### DEC-10 · Importação de base legada
**Decidido:** não é funcionalidade de produto. Script pontual executado no onboarding de cada cliente.

---

### DEC-11 · Isolamento multi-tenant
**Decidido:** coluna `empresa_id` em todas as tabelas + **Row Level Security forçado** no Postgres. Detalhamento técnico completo em ARQUITETURA.md §3.1 — incluindo role de aplicação sem privilégio de bypass, `FORCE ROW LEVEL SECURITY` e mecanismo de injeção de contexto.

**Por quê não schema por tenant:** cada migração passaria a ser executada N vezes, e com 40 clientes isso vira uma operação de risco por release.

---

### DEC-12 · ⭐ Caminho do CTWA — a decisão que define o produto

**Decidido: híbrido, com página-ponte sempre ativa.**

**Camada 1 — padrão, todos os clientes:** provedor atual (Uazapi) + **página-ponte obrigatória** em toda campanha. A página captura `gclid`, `gbraid`, `wbraid`, `fbclid` e UTMs, grava um token de correlação e redireciona para o `wa.me` com esse token na mensagem pré-preenchida. Correlação feita pelo token, com fallback por telefone + janela de tempo.

**Camada 2 — clientes com tráfego relevante:** WhatsApp Cloud API oficial, com WABA própria, habilitando `ctwa_clid` oficial e CAPI de Business Messaging pelo caminho documentado pela Meta.

**Camada 3 — oportunista:** se o spike S-01 comprovar que o `ctwa_clid` chega pelo payload bruto do provedor atual, ele é capturado e armazenado — mas **nunca** vira a base de uma promessa comercial, porque é campo não documentado que pode sumir em qualquer atualização.

**Por quê esta combinação:**
- A página-ponte serve Meta **e** Google com o mesmo código. Se paga duas vezes e não depende de nenhum campo não documentado.
- O cliente que justifica o preço do produto é o que investe em tráfego. Para ele, o custo da Cloud API é irrelevante perto do que ele gasta em mídia.
- O cliente pequeno continua sabendo de qual campanha veio cada lead — que já é mais do que ele tem hoje.

**Consequência operacional imediata:** a página-ponte deixa de ser item da Fase 3 e **entra no MVP**. É ela que garante atribuição desde o primeiro cliente, independente do resultado dos spikes. A tarefa T-07 sobe para a Etapa 2 como **W-13**.

**Consequência comercial:** o material de venda do CRM **não** promete "rastreamento completo de CTWA" no plano básico. Promete "saber de qual campanha veio cada lead" no básico e "devolver vendas para a Meta otimizar" no plano com Cloud API.

---

### DEC-13 · Stack de backend
**Decidido:** **Node + TypeScript**, monorepo com tipos compartilhados entre backend e frontend.

**Por quê:** o frontend será TypeScript de qualquer forma; compartilhar tipos elimina uma classe inteira de bugs de integração. Disponibilidade de desenvolvedor no mercado brasileiro é maior. E ferramentas de geração assistida de código produzem TypeScript com mais consistência do que alternativas — relevante dado como este projeto vai ser construído.

---

### DEC-14 · Infraestrutura
**Decidido:**
- **Aplicação e workers:** VPS própria com Docker (infraestrutura que você já opera)
- **Postgres:** **serviço gerenciado**, não contêiner na VPS
- **Storage de mídia:** S3-compatível
- **Staging:** mesma VPS, stack separada

**Por quê o Postgres gerenciado é a exceção:** o CRM é a única cópia permanente do histórico de conversas dos clientes — o provedor retém 7 dias. Backup contínuo, PITR e restauração testada não são opcionais nesse cenário, e manter isso à mão numa VPS é trabalho recorrente que vai ser esquecido no terceiro mês. É o único item onde pagar a mais compra tranquilidade proporcional ao risco.

---

### DEC-15 · Retenção do payload bruto *(nova — resolve o conflito com LGPD)*
**Decidido:** o payload bruto é armazenado em tabela própria (`webhook_payload`), contendo **apenas metadados e blocos de contexto** — identificadores, timestamps, tipo, e o bloco `contextInfo`/`content` estruturado. **O corpo textual da mensagem é removido antes da gravação**, porque já está em `mensagem` e respeita a retenção de lá.

TTL de **180 dias**, com expurgo automático. Incluído na exclusão de contato por solicitação do titular.

**Por quê:** preserva integralmente a capacidade de reprocessar o histórico se descobrirmos um campo novo (que é o motivo de existir), sem manter uma segunda cópia eterna de conteúdo de saúde de pacientes fora da política de retenção.

---

### DEC-16 · Pooling do Postgres *(nova — resolve o risco silencioso de vazamento)*
**Decidido:** pool da aplicação em **session mode**, sem PgBouncer em transaction mode. O contexto de tenant é definido com `SET LOCAL` **dentro da transação**, e toda operação de domínio roda obrigatoriamente dentro de uma transação.

Reforço obrigatório: a conexão é devolvida ao pool com `RESET ALL` e **o teste F-06 inclui um caso que reutiliza a mesma conexão física entre dois tenants diferentes**.

**Por quê:** é o modo de falha mais perigoso do projeto inteiro — contexto vazado entre tenants numa conexão reaproveitada não gera erro, não aparece em log e passaria no teste de isolamento escrito da forma ingênua.

---

### DEC-17 · Chave de deduplicação de eventos *(nova)*
**Decidido:** sem janela temporal.

```
chave_dedupe = hash(empresa_id, oportunidade_id, tipo_evento, sequencia)
```

`sequencia` é um contador explícito por (oportunidade, tipo), incrementado **apenas** quando há intenção deliberada de registrar o mesmo tipo de evento outra vez na mesma oportunidade. Reprocessamento, replay de fila e clique duplo nunca incrementam.

**Por quê:** janela por dia criaria duplicata numa venda registrada às 23h50 e corrigida às 00h10. Janela infinita descartaria uma segunda compra legítima. A sequência explícita elimina a ambiguidade do relógio.

---

### DEC-18 · Timezone *(nova)*
**Decidido:** tudo em **UTC** no banco (`timestamptz`). `empresa.timezone` define a conversão na exibição e no agrupamento de relatórios. Todo relatório por período declara o fuso usado.

**Por quê:** sem isso, "leads de hoje" na tela e "leads de hoje" no relatório divergem, e a divergência só aparece perto da virada do dia — quando é difícil de diagnosticar e fácil de perder confiança.

---

### DEC-19 · Backup, RPO e RTO *(nova)*
**Decidido:**
- **RPO 15 minutos** via PITR do Postgres gerenciado
- **RTO 4 horas**
- Retenção de backup: 30 dias
- **Teste de restauração mensal**, com registro de data e resultado
- Mídia em storage com versionamento e replicação

**Por quê:** RN-MSG-03 define o CRM como arquivo permanente das conversas. Um SaaS que é a única cópia do histórico comercial de dezenas de clientes, sem política de backup testada, tem um risco de negócio maior do que qualquer bug de produto.

---

### DEC-20 · Gestão da chave de cifragem *(nova)*
**Decidido:** envelope encryption. Cada credencial é cifrada com uma chave de dados, e as chaves de dados são cifradas por uma **chave mestra guardada em secret manager**, fora do ambiente de variáveis da aplicação. Rotação da chave mestra suportada sem redeploy.

**Por quê:** chave no mesmo `.env` do banco não protege contra o cenário realista — vazamento de ambiente, backup de configuração, acesso indevido ao servidor. Nesse cenário, o atacante teria os tokens de WhatsApp de todos os clientes.

---

## Decisões que deliberadamente **não** tomei

Três coisas continuam abertas porque dependem de fatos que ainda não existem. Forçar uma escolha aqui seria inventar certeza.

| Questão | Por que fica aberta | Quando se resolve |
|---|---|---|
| Se o `ctwa_clid` chega pelo provedor atual | Depende de medição real, não de argumento | Spike S-01 |
| Se a Meta aceita dataset sem WABA ativa | Depende da resposta da API, não da documentação | Spike S-03 |
| Limiar de "tráfego relevante" para migrar o cliente à Cloud API | Depende de custo real por conversa e do seu ticket | Após os 5 primeiros clientes |

**A camada 1 da DEC-12 foi desenhada justamente para que o produto funcione independentemente do resultado dessas três.** Essa é a proteção estrutural contra o risco R1.
