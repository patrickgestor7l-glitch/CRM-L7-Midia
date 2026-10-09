# PRD — Documento de Requisitos do Produto
**Versão 1.1 · 08/10/2026 · Decisões fechadas — ver DECISOES-TOMADAS.md**

---

## Como ler este documento

Toda afirmação deste PRD carrega uma marcação de origem. Nenhuma sugestão minha vira requisito aprovado sem você decidir.

| Marca | Significado |
|---|---|
| `[PDF]` | Requisito já definido na visão do produto que você enviou |
| `[SUG]` | Sugestão minha — ainda **não** é requisito aprovado |
| `[DEC-nn]` | Decisão já tomada — a justificativa completa está em DECISOES-TOMADAS.md |
| `[VAL]` | Viabilidade **não comprovada** — depende de prova técnica antes de entrar em escopo |
| `[CONF]` | Confirmado em documentação oficial consultada em 08/10/2026 |

Regra de ouro deste projeto: **nada marcado `[VAL]` entra em compromisso de entrega até existir evidência de captura real.**

---

## 1. Problema e posicionamento

### 1.1 O problema real `[PDF]`

Clínicas, lojas e prestadores de serviço que vendem por WhatsApp operam com três buracos simultâneos:

1. **Atendimento sem fila.** Ninguém sabe quem está esperando resposta. Lead esfria por silêncio, não por preço.
2. **Funil que não existe.** O "funil" mora na cabeça do atendente ou numa planilha desatualizada. O gestor não consegue dizer quantas oportunidades estão abertas nem quanto valem.
3. **Marketing cego.** O gestor de tráfego sabe quantas conversas a campanha gerou. Não sabe quantas viraram venda. Sem isso, a otimização da Meta trabalha com um sinal pobre (volume de conversa) em vez de um sinal rico (venda).

O terceiro buraco é o que sustenta o preço do produto. Os dois primeiros são o que sustenta o uso diário.

### 1.2 Posicionamento `[PDF]`

> Menos gestão manual. Mais vendas e controle.

Não é "um CRM com mais recursos que a Kommo". É um CRM que faz menos coisas e faz duas delas melhor que qualquer concorrente no mercado brasileiro de PME:

- **Atendimento no WhatsApp sem trocar de tela.**
- **Ligação auditável entre campanha → conversa → venda.**

### 1.3 O que o produto precisa responder `[PDF]`

| Pergunta | Área | Tela que responde |
|---|---|---|
| Quem está esperando resposta? | Atendimento | Caixa de entrada |
| Em que etapa estão as oportunidades e o que falta para avançarem? | Comercial | Kanban |
| Quanto podemos vender, quanto vendemos e quanto falta receber? | Financeiro comercial | Kanban (totais) + Relatórios |
| Quais campanhas geraram conversas, leads qualificados, agendamentos e vendas? | Marketing | Relatório Origem → Venda |

**Critério de validação do produto:** se qualquer uma das quatro perguntas exigir exportar dados para uma planilha, o produto falhou.

---

## 2. Personas e permissões

### 2.1 Personas `[PDF]`

| Persona | Objetivo principal | Tela onde vive | Métrica que a define |
|---|---|---|---|
| **Atendente** | Responder rápido e não esquecer ninguém | Caixa de entrada | Tempo até primeira resposta |
| **Supervisor/Gestor** | Enxergar gargalos e redistribuir | Kanban + Relatórios | Taxa de conversão por etapa |
| **Administrador** | Configurar e garantir que nada quebrou | Configurações + Saúde da integração | Integrações saudáveis |
| **Você (agência/operador do SaaS)** | Provar ROI das campanhas ao cliente | Relatórios + Rastreamento | Receita atribuída |

A quarta persona não está no PDF. `[SUG]` Ela importa porque é quem decide a renovação da assinatura: o cliente final renova se o atendimento melhorou, mas **você** renova o contrato se conseguir provar faturamento atribuído.

### 2.2 Matriz de permissões

| Ação | Atendente | Supervisor | Admin |
|---|---|---|---|
| Ver e responder conversas atribuídas a si | ✓ | ✓ | ✓ |
| Ver conversas de outros | conforme escopo de visibilidade | ✓ | ✓ |
| Transferir atendimento | próprias | ✓ | ✓ |
| Mover oportunidade de etapa | próprias | ✓ | ✓ |
| Marcar ganho/perdido | próprias | ✓ | ✓ |
| Editar valores fechados | próprias, com auditoria (DEC-07) | ✓ | ✓ |
| Ver relatórios da equipe | ✗ | ✓ | ✓ |
| Configurar funis, campos, automações | ✗ | ✗ | ✓ |
| Conectar instância WhatsApp e integrações | ✗ | ✗ | ✓ |
| Ver logs de auditoria | ✗ | somente leitura (DEC-07) | ✓ |

**Escopo de visibilidade de registros** `[PDF]` — configurável por usuário, independente do papel: `somente próprios` · `da equipe` · `todos`.

**RN-PERM-01** `[PDF]` A permissão é validada no backend, por registro, em toda requisição. Esconder um botão na interface não é controle de acesso.

**RN-PERM-02** `[PDF]` Nenhum usuário de uma empresa pode, em nenhuma rota, ler ou escrever dado de outra empresa. Isso é critério de aceitação bloqueante do MVP, não um item de hardening futuro.

---

## 3. O modelo central: Contato, Conversa e Oportunidade

Esta é a decisão de modelagem que define se o produto funciona ou vira retrabalho em seis meses. `[PDF]`

### 3.1 As três entidades são separadas

```
CONTATO (quem é a pessoa)
   │  1
   ├──────────── N ─────────► CONVERSA (as mensagens trocadas num canal)
   │  1
   └──────────── N ─────────► OPORTUNIDADE (o que está sendo vendido)

CONVERSA ──── N:N* ──── OPORTUNIDADE   (vínculo opcional e explícito)
```

\* **Decidido (DEC-01): 1 conversa : N oportunidades.** `oportunidade.conversa_id` é o vínculo canônico; `mensagem.oportunidade_id` é carimbo histórico derivado, não um segundo vínculo.

**RN-MODEL-01** **Regra de carimbo.** Quando uma oportunidade é criada, todas as mensagens da conversa desde o fim da oportunidade anterior — ou desde o início da conversa, se for a primeira — são carimbadas com ela, em lote, na mesma transação. Nenhuma mensagem fica órfã e o histórico não parte ao meio no relatório.

**RN-MODEL-02** **Recompra (DEC-03).** Contato que já comprou e volta gera **nova** oportunidade, com `anterior_id` apontando para a anterior. A anterior nunca é reaberta — reabrir destruiria a receita já contabilizada no período passado.

### 3.2 Por que separar

O caso que quebra qualquer modelo unificado `[PDF]`: a pessoa conversa com a clínica em janeiro sobre Botox, não fecha. Volta em abril interessada em Full Face e fecha R$ 4.200.

| Modelo | O que acontece |
|---|---|
| Contato = Oportunidade | A segunda visita apaga o histórico da primeira, ou duplica o contato |
| Conversa = Oportunidade | Fechar o atendimento de janeiro "perde" a venda de abril |
| **Separados** | Um contato, uma conversa contínua, duas oportunidades com resultados distintos |

### 3.3 Os quatro estados que nunca se confundem `[PDF]`

| Controle | Valores | Quem muda | Regra |
|---|---|---|---|
| **Etapa do funil** | Configurável por pipeline (ex.: Novo lead → Qualificado → Agendado → Proposta → Fechamento) | Atendente | Só avança/retrocede dentro do mesmo pipeline |
| **Status comercial** | `em_aberto` · `ganho` · `perdido` | Atendente | `perdido` exige motivo |
| **Status da conversa** | `aberta` · `aguardando_cliente` · `aguardando_equipe` · `fechada` | Atendente ou automação | Independente do status comercial |
| **Estado da atividade** | `pendente` · `concluida` · `atrasada` · `cancelada` | Atendente ou sistema | `atrasada` é derivado de data, não setado manualmente |

**RN-EST-01** `[PDF]` Fechar uma conversa **não** marca a oportunidade como perdida.
**RN-EST-02** `[PDF]` Marcar oportunidade como ganha **não** exige e **não** força o fechamento da conversa.
**RN-EST-03** `[PDF]` Uma mensagem nova em contato com oportunidade já ganha reabre a conversa, mas **não** reabre a oportunidade — cria-se uma nova se houver intenção comercial.
**RN-EST-04** `[SUG]` `aguardando_equipe` é derivado automaticamente: última mensagem é do contato e ainda não houve resposta. Isso alimenta o filtro "não respondidas" sem exigir ação manual do atendente.

### 3.4 Entidades do modelo

| Entidade | Papel | Chave natural |
|---|---|---|
| `empresa` (tenant) | Ambiente isolado do cliente | — |
| `usuario` | Pessoa que opera o CRM | email + empresa |
| `contato` | Identidade da pessoa | telefone E.164 + empresa |
| `conversa` | Thread de mensagens num canal | chat_id do provedor + instância |
| `mensagem` | Unidade de conteúdo | message_id do provedor |
| `oportunidade` | O negócio sendo vendido | id interno |
| `pipeline` / `etapa` | Estrutura do funil | — |
| `atividade` | Tarefa, lembrete ou agendamento | id interno |
| `campo_personalizado` / `valor_campo` | Extensão de contato e oportunidade | — |
| `atribuicao` | Identificadores de origem do lead | vinculado a contato **e** oportunidade |
| `evento_conversao` | Fato comercial a ser reportado | id interno |
| `entrega_evento` | Tentativa de envio a uma plataforma | evento + destino |
| `log_auditoria` | Registro de alteração sensível | — |

Detalhamento de campos e relacionamentos: **ARQUITETURA.md §3**.

---

## 4. Caixa de entrada

### 4.1 Objetivo `[PDF]`

O atendente executa **todo** o trabalho sem sair do chat. Se uma ação comum exigir abrir outra tela, é defeito de design.

### 4.2 Layout

Três colunas: **lista de conversas** · **thread da conversa** · **painel do lead/oportunidade**. `[PDF]`

### 4.3 Abas e contadores `[PDF]`

| Aba | Critério |
|---|---|
| Não respondidas | Última mensagem é do contato, sem resposta da equipe |
| Minhas conversas | Atribuídas ao usuário logado |
| Atrasadas | Sem resposta da equipe há mais de 30 min dentro do expediente (DEC-02) |
| Todas | Conforme escopo de visibilidade |

**Decidido (DEC-02):** a aba "Atrasadas" usa **tempo sem resposta da equipe dentro do expediente configurado**, com limiar padrão de 30 minutos, ajustável por empresa. **Atividade vencida é badge separado** no cartão, com filtro próprio.

São problemas de pessoas diferentes: lead esperando resposta é do atendente, agora; tarefa vencida é do supervisor, hoje. Um contador que soma os dois é um número em que ninguém confia depois da primeira semana.

### 4.4 A separação que não pode ser perdida `[PDF]`

**RN-INBOX-01** Mensagem nova e atividade pendente são sinais independentes e exibidos separadamente.
- Conversa sem mensagem nova **pode** exigir retorno agendado para amanhã.
- Mensagem nova **pode** chegar de cliente cuja oportunidade já foi ganha.

Um único contador de "pendências" misturando os dois torna a caixa de entrada inútil em duas semanas de uso.

### 4.5 Ações obrigatórias dentro do chat `[PDF]`

| Ação | Comportamento |
|---|---|
| Enviar texto | Envio otimista na UI, com indicador de estado real |
| Enviar mídia | Imagem, vídeo, áudio, documento — conforme tipos suportados pelo provedor |
| Consultar histórico | Scroll infinito sobre o histórico **armazenado no CRM** (ver RN-MSG-03) |
| Alterar etapa do funil | Sem abrir outra tela |
| Atribuir / transferir atendimento | Com registro de quem transferiu |
| Editar campos do lead e da oportunidade | Salvamento automático, sem botão "salvar" |
| Nota interna | Nunca enviada ao contato; visualmente distinta |
| Criar atividade / lembrete / agendamento | A partir do chat |
| Marcar ganho | Exige valor fechado e data (ver RN-CAMPO-02) |
| Marcar perdido | Exige motivo de perda de lista padronizada |
| Ver origem do lead | Painel lateral mostra campanha/anúncio quando houver atribuição |
| Ver eventos de conversão disparados | Lista do que foi enviado para Meta/Google e o estado de cada envio |

### 4.6 Estados de mensagem `[CONF]`

Estados reportados pelo provedor: `Queued` · `Sent` · `Delivered` · `Read` · `Played` · `Failed` · `Expired` · `Canceled` · `Deleted`.

**RN-MSG-01** `[CONF]` Resposta HTTP 2xx do provedor **não** significa entrega. `Queued` significa apenas aceite em fila.
**RN-MSG-02** `[CONF]` Eventos de status chegam repetidos e fora de ordem. A máquina de estados é **monotônica**: uma mensagem nunca regride de `Read` para `Sent`.
**RN-MSG-03** `[CONF]` **O provedor retém mensagens por até 7 dias e mídias por 2 dias no CDN.** O CRM é o arquivo permanente: toda mensagem recebida é persistida no banco e toda mídia é baixada para armazenamento próprio. Guardar apenas a URL do provedor significa perder a mídia em 48 horas.
**RN-MSG-04** `[CONF]` Nunca repetir automaticamente um envio após timeout. Consultar o estado pelo ID antes de qualquer reenvio — o primeiro request pode ter sido processado.
**RN-MSG-05** `[CONF]` Falha de envio é exibida ao atendente com ação explícita de reenviar. Reenvio silencioso gera mensagem duplicada no cliente.

### 4.7 Usabilidade `[PDF]`

- Atalhos de teclado para ações frequentes (responder, próxima conversa, mudar etapa).
- Respostas rápidas com variáveis (`{{nome}}`, `{{valor}}`).
- Salvamento automático de campos.
- Indicador de envio e falha por mensagem.
- Busca por nome ou telefone.

`[SUG]` Acrescentar: **indicador de "outro atendente está digitando/vendo esta conversa"** — em operação com 3+ atendentes, resposta duplicada no mesmo lead é a reclamação nº 1. Custo baixo, impacto alto na percepção de qualidade.

---

## 5. Kanban

### 5.1 Cartão `[PDF]`

Padrão inicial bem resolvido. A configuração dos campos exibidos é **Fase 2** — no MVP vale o padrão abaixo:

```
Nome do contato
Canal · Origem (ex.: WhatsApp · Meta Ads)              [badge: Parado]
Valor da oportunidade        Responsável
Último contato               Próxima tarefa
```

### 5.2 Comportamento `[PDF]`

- Arrastar entre etapas, com persistência imediata e rollback visual em caso de erro.
- Clique abre o chat da conversa vinculada.
- Ações rápidas no cartão sem abrir página de detalhe.
- Totais por coluna: contagem + soma de valores.

**RN-KAN-01** `[PDF]` O Kanban exibe **três números separados** e nunca os soma entre si:
- **Pipeline aberto** — soma do valor estimado das oportunidades em aberto
- **Vendas fechadas** — soma do valor fechado das oportunidades ganhas
- **Recebido** — soma do valor recebido registrado

**RN-KAN-02** `[SUG]` Colunas com mais de ~50 cartões degradam a usabilidade. Carregamento paginado por coluna com contagem total no cabeçalho.

### 5.3 Filtros combináveis `[PDF]`

Os filtros operam em conjunto (AND entre categorias, OR dentro da categoria).

| Categoria | Filtros |
|---|---|
| Período | criação · última interação · agendamento · fechamento |
| Atendimento | não respondido · aguardando cliente · sem resposta da equipe · conversa aberta/fechada |
| Funil | etapa · pipeline · ganho/perdido/em aberto |
| Perda | motivo · responsável · período |
| Comercial | responsável · valor mínimo/máximo · previsão de fechamento |
| Marketing | origem · campanha · conjunto · anúncio · canal (**quando disponíveis**) |
| Atividades | com tarefa pendente · atrasada · agendada · sem próxima ação |

**RN-FILT-01** `[PDF]` **Listas inteligentes:** qualquer combinação de filtros pode ser salva com nome e reutilizada. Ex.: "Qualificados sem retorno há +24h", "Propostas acima de R$ 2.000".
**RN-FILT-02** `[SUG]` **Fase 2.** Listas inteligentes compartilhadas com a equipe pelo administrador transformam o CRM em processo, não em preferência individual — mas compartilhar traz permissão, propriedade e edição concorrente. No MVP, cada usuário salva as suas.

---

## 6. Campos personalizados

### 6.1 Campos padrão — existem sem configuração `[PDF]`

**Contato:** nome · telefone · e-mail · empresa (quando aplicável) · data de entrada · origem
**Oportunidade:** pipeline · etapa · responsável · equipe · status comercial · motivo de perda · valor estimado · valor da proposta · valor fechado · valor recebido · data prevista de fechamento · data da venda · situação do pagamento · data do último contato · próxima atividade

### 6.2 Campos criados pelo cliente `[PDF]`

Tipos: texto curto · texto longo · número · moeda · data · seleção única · seleção múltipla · sim/não · usuário.

**No MVP entram 6**: texto curto, número, moeda, data, seleção única e sim/não. Texto longo, seleção múltipla e usuário entram na Fase 2 — os seis cobrem o modelo de clínica estética, que é o segmento de validação.

Cada campo configura:
- nome, tipo, descrição
- obrigatório sim/não e **em quais etapas**
- onde aparece: cartão do Kanban · painel lateral · formulário
- se pode ser usado em filtros, relatórios e automações

### 6.3 A regra que protege o produto `[PDF]`

**RN-CAMPO-01** Campos personalizados **não substituem** campos centrais. Etapa, status comercial, responsável, datas e valores mantêm estrutura padronizada. Sem isso, relatórios e automações viram impossíveis de manter, e cada cliente exige código próprio.

**RN-CAMPO-02** `[PDF]` **Campos obrigatórios por etapa.** Ao mover uma oportunidade para uma etapa que exige campos, o sistema bloqueia e solicita o preenchimento. Exemplo canônico: mover para "Ganho" exige valor fechado e data de fechamento.

**RN-CAMPO-03** `[PDF]` Modelos iniciais por segmento — clínica estética, serviço local, operação comercial. O cliente começa com pipeline, etapas, campos e motivos de perda já úteis, e adapta o que precisar. **`[SUG]`** Isso reduz o abandono no onboarding, que é onde um CRM vendido a PME morre.

---

## 7. Controle comercial

### 7.1 Escopo `[PDF]`

Acompanhar a venda. **Não** construir sistema financeiro. O CRM registra e acompanha valores; não processa pagamentos, não emite nota, não faz conciliação bancária.

### 7.2 Campos de valor `[PDF]`

| Campo | Finalidade |
|---|---|
| Valor estimado | Potencial da oportunidade |
| Valor da proposta | Apresentado ao cliente |
| Valor fechado | Efetivamente vendido |
| Valor recebido | Já pago |
| Saldo em aberto | Derivado: fechado − recebido |
| Data prevista de fechamento | Previsão |
| Data da venda | Quando foi ganho |
| Situação do pagamento | pendente · parcial · pago · atrasado |

**RN-FIN-01** `[PDF]` Valor estimado, fechado e recebido **nunca** são somados como receitas distintas. Qualquer relatório que os agregue sem distinção é defeito.
**RN-FIN-02** `[PDF]` `saldo_em_aberto` e `situacao_pagamento` são **derivados**, não editáveis diretamente.
**RN-FIN-03** `[SUG]` Valores monetários armazenados como inteiro em centavos. Ponto flutuante em dinheiro produz divergência de centavos nos relatórios e destrói a confiança do cliente no sistema.
**RN-FIN-04** `[PDF]` Registro de condições de pagamento, parcelas e vencimentos. **Decidido (DEC-05): Fase 2.** No MVP, `valor_recebido` como campo único responde "quanto falta receber".

**RN-FIN-05** Toda oportunidade carrega moeda explícita (padrão BRL). O evento de conversão exige `currency`, e moeda implícita vira defeito no momento da integração.

---

## 8. Agenda, tarefas e lembretes

### 8.1 Escopo `[PDF]`

Não é um calendário completo. O objetivo é que nenhuma oportunidade seja esquecida.

### 8.2 Modelo `[PDF]`

Atividade vinculada a contato e/ou oportunidade, com: tipo · responsável · data · hora · status · observações.

Tipos iniciais: retorno pelo WhatsApp · ligação · reunião · consulta · visita · envio de proposta · tarefa geral.

Quando a atividade é um **agendamento**, ganha: duração e situação (`confirmado` · `realizado` · `cancelado` · `nao_compareceu`).

### 8.3 Regras `[PDF]`

**RN-ATIV-01** Ao **concluir** uma atividade, o sistema oferece imediatamente a criação da próxima, com valores pré-preenchidos. Dois cliques para reagendar um contato não realizado.
**RN-ATIV-02** Oportunidade **em aberto sem nenhuma próxima atividade** recebe alerta visual no cartão e aparece no filtro "sem próxima ação".
**RN-ATIV-03** `atrasada` é derivado da data/hora, calculado na consulta — nunca um status persistido que precisa ser atualizado por job.
**RN-ATIV-04** `[SUG]` A situação `nao_compareceu` é a mais valiosa de todas para uma clínica e **precisa** ser um estado de primeira classe, não uma observação em texto. É ela que permite ao gestor de tráfego saber se o problema é lead ruim ou operação de confirmação ruim — e é um dos eventos mais fortes para enviar às plataformas.

---

## 9. Automações

### 9.1 Escopo `[PDF]`

Construtor de três blocos. **Não** é editor visual de fluxo com ramificações. Isso é decisão de produto, não limitação técnica: o editor visual aumenta o custo de implementação e o custo de suporte, e 90% dos clientes PME nunca passam das cinco regras abaixo.

```
QUANDO isso acontecer  →  SE estas condições  →  EXECUTE esta ação
```

**Gatilhos:** novo lead · mudou de etapa · proposta enviada · consulta agendada · oportunidade ganha · oportunidade perdida · sem resposta há X tempo
**Condições:** está em aberto · responsável definido · sem resposta · ainda não comprou · não existe tarefa futura
**Ações:** criar lembrete/tarefa · atribuir responsável · mover oportunidade · enviar evento de conversão · enviar mensagem WhatsApp (**Fase 2 apenas** — DEC-06)

### 9.2 As cinco automações prioritárias `[PDF]`

| Automação | Resultado |
|---|---|
| Novo lead recebido | Localizar ou criar contato, abrir oportunidade quando apropriado, atribuir responsável |
| Lead sem atendimento | Alertar responsável e sinalizar supervisor |
| Follow-up pendente | Criar tarefa após prazo configurado |
| Oportunidade ganha ou perdida | Registrar resultado e acionar regras comerciais e de rastreamento |
| Consulta agendada | Criar atividade e lembretes correspondentes |

### 9.3 Regras de segurança da automação `[PDF]`

**RN-AUTO-01** Toda automação tem histórico de execução com resultado (sucesso/falha/motivo) e pode ser pausada pelo administrador.
**RN-AUTO-02** Uma sequência de follow-up **para imediatamente** quando: o cliente comprou · foi perdido · pediu para não receber contato · respondeu. Nenhuma exceção.
**RN-AUTO-03** Proteção contra ciclo: uma automação não pode disparar a si mesma, direta ou indiretamente. Limite de profundidade de encadeamento e de execuções por oportunidade por janela de tempo.
**RN-AUTO-04** `[SUG]` Toda regra passa por um **modo simulação** antes de ativar: o admin vê quantos registros seriam afetados agora. Uma regra mal configurada em base de 4.000 leads é um incidente com o cliente final, não um bug.

**RN-AUTO-05 (DEC-06) Envio automático de mensagem WhatsApp.** **No MVP a automação não envia mensagem** — cria apenas lembrete interno para o atendente. Na Fase 2 o envio é liberado com limites rígidos e não afrouxáveis: só em conversa já aberta nas últimas 24h, teto de volume por hora, intervalo aleatório entre envios, e as paradas obrigatórias de RN-AUTO-02.

A razão é de risco, não técnica: envio automatizado por API não-oficial é o principal vetor de banimento de número, e o número banido é do cliente — que vai culpar o CRM.

---

## 10. Rastreamento de marketing e vendas

**Esta seção contém os únicos requisitos do produto marcados `[VAL]`. Leia-a inteira antes de qualquer compromisso de prazo.**

### 10.1 O caminho dos dados `[PDF]`

```
Anúncio (Meta/Google)
   ↓
Lead entra pelo WhatsApp
   ↓
CRM registra a atribuição (identificadores + campanha + data)
   ↓
Oportunidade evolui (responde → qualifica → agenda → comparece → compra)
   ↓
Motor de eventos devolve o resultado às plataformas
```

**RN-TRACK-01** `[PDF]` O CRM é o registro central do que aconteceu. As plataformas recebem **cópias** de eventos relevantes. Falha de integração **nunca** afeta o registro comercial.

### 10.2 Identificadores a capturar `[PDF]`

| Identificador | Origem | Status |
|---|---|---|
| `ctwa_clid` | Click-to-WhatsApp da Meta | `[VAL]` **Crítico — ver 10.3** |
| `gclid` | Clique Google Ads | `[VAL]` Depende de página-ponte |
| `gbraid` / `wbraid` | Clique Google em contextos app/web | `[VAL]` Idem |
| `fbclid` / `fbc` / `fbp` | Interação Meta via web | `[VAL]` Só existe se houver página |
| UTMs | Parâmetros de URL | Viável com página-ponte |
| ID de campanha / conjunto / anúncio | Payload do referral ou enriquecimento por API | `[VAL]` |
| Data e hora de entrada | Sempre disponível | ✓ Viável |

**RN-TRACK-02** `[PDF]` **Nenhum identificador é fabricado, inferido ou preenchido por aproximação.** Ausente é ausente, e o sistema registra a ausência explicitamente.

### 10.3 `[VAL]` Risco crítico 1 — o `ctwa_clid` não está documentado no provedor atual

**Fato apurado em 08/10/2026 na documentação da Uazapi (v2.6.0):** o payload documentado do evento `messages` contém `id`, `messageid`, `chatid`, `sender`, `senderName`, `fromMe`, `wasSentByApi`, `isGroup`, `messageType`, `text`, `messageTimestamp`, `content`, `status` e `ai_metadata`. **Nenhum campo de referral, anúncio ou click id aparece na documentação pública.** O campo `content` é descrito como "conteúdo específico do tipo de mensagem; não possui um formato único" — é o único ponto onde o `contextInfo` bruto do WhatsApp poderia trafegar.

**Fato apurado na documentação oficial da Meta (Conversions API for Business Messaging):** para anúncios que clicam para WhatsApp, o pré-requisito declarado é estar integrado ao WhatsApp Business Platform — **Cloud API (recomendado) ou On-Premises API 2.45.1+** (cujo cliente final expirou em 23/10/2025). O `ctwa_clid` oficial é obtido do objeto `referral` do webhook Messages, junto de `source_id`, `source_type`, `source_url` e `headline`.

**Consequência:** o diferencial central do produto depende de um dado que (a) não é documentado pelo provedor escolhido e (b) tem um caminho oficial que o provedor escolhido não atende.

**Isto não encerra o projeto.** Encerra a possibilidade de tratar o rastreamento CTWA como requisito aprovado antes do spike descrito em **BACKLOG.md §Etapa 0**.

### 10.3b Decisão tomada (DEC-12) — arquitetura de atribuição em três camadas

**Camada 1 — padrão, todos os clientes, desde o MVP:** provedor atual + **página-ponte obrigatória** em toda campanha. A página captura `gclid`, `gbraid`, `wbraid`, `fbclid` e UTMs, grava um token de correlação e redireciona para o `wa.me`. A correlação acontece pelo token na primeira mensagem, com fallback por telefone e janela de 30 minutos.

**Camada 2 — clientes com tráfego relevante:** WhatsApp Cloud API oficial com WABA própria, habilitando o `ctwa_clid` oficial e o CAPI pelo caminho documentado pela Meta.

**Camada 3 — oportunista:** se o spike S-01 comprovar que o `ctwa_clid` chega pelo payload bruto do provedor atual, ele é capturado e armazenado — mas **nunca** sustenta uma promessa comercial, por ser campo não documentado.

**Consequência de escopo:** a página-ponte deixa de ser item da Fase 3 e **entra no MVP** (tarefa W-13). É ela que garante atribuição desde o primeiro cliente, independente do resultado dos spikes — e serve Meta e Google com o mesmo código.

**Consequência comercial:** o material de venda não promete "rastreamento completo de CTWA" no plano básico. Promete **saber de qual campanha veio cada lead** no básico, e **devolver vendas para a Meta otimizar** no plano com Cloud API.

### 10.4 Requisitos oficiais do CAPI de Business Messaging `[CONF]`

Para quando a atribuição for comprovada:

- **Endpoint:** `POST https://graph.facebook.com/v{versão}/{DATASET_ID}/events`
- **Dataset:** criado a partir do `whatsapp_business_account_id` (WABA)
- **Permissões:** `whatsapp_business_management`, `whatsapp_business_manage_events`, e acesso avançado à Marketing API
- **Payload obrigatório:** `action_source: "business_messaging"`, `messaging_channel: "whatsapp"`, `user_data: { whatsapp_business_account_id, ctwa_clid }`, `event_name`, `event_time`, `custom_data: { currency, value }`
- **Eventos aceitos (lista fechada):** `Purchase`, `LeadSubmitted`, `QualifiedLead`, `InitiateCheckout`, `AddToCart`, `ViewContent`, `OrderCreated`, `OrderShipped`, `OrderDelivered`, `OrderCanceled`, `OrderReturned`, `CartAbandoned`, `RatingProvided`, `ReviewProvided`
- **Deduplicação:** a Meta **não** deduplica eventos de business messaging. É responsabilidade do CRM.

**RN-TRACK-03** `[CONF]` Os nomes de evento internos (`lead_received`, `lead_qualified`, `appointment_scheduled`, `appointment_attended`, `purchase`, `lead_lost`) são **convenção do CRM**, não nomes aceitos pelas plataformas. A camada de integração mapeia cada um para o nome oficial do destino. **O mapeamento está fechado em §10.6 (DEC-09)** e é o único válido.

### 10.5 `[VAL]` Risco crítico 2 — a janela do Google Ads API já fechou

**Fato apurado em 08/10/2026:** a partir de **15/06/2026**, importação de conversões offline e enhanced conversions for leads foram migradas para a **Data Manager API** e bloqueadas na Google Ads API. Developer tokens sem requisições de upload de conversão offline na janela de dez/2025–jun/2026 **não** foram incluídos na lista de acesso legado. Tentativas posteriores retornam `CUSTOMER_NOT_ALLOWLISTED_FOR_THIS_FEATURE`.

**Consequência direta para este projeto:** como novo adotante em outubro de 2026, **a Data Manager API é obrigatória**. Não é uma escolha de arquitetura — é a única via.

**Características da Data Manager API que afetam o desenho** `[CONF]`:
- **Não requer developer token** (diferente da Google Ads API).
- `gclid` vai em `adIdentifiers.gclid`, **sem hash**. Dados pessoais (e-mail, telefone) vão hasheados em SHA-256 com codificação hex.
- **Não suporta partial failure.** Se um único campo do request falhar na validação, **a requisição inteira é rejeitada**. → lotes pequenos e validação local rigorosa antes do envio.
- **Processamento assíncrono.** A resposta devolve apenas um `request_id`; não há resultado por item. → não existe confirmação item a item; o diagnóstico depende de reconciliação na interface do Google Ads.
- `transactionId` é usado para deduplicação entre fontes.

**RN-TRACK-04** `[CONF]` Lead que abre o WhatsApp diretamente de um anúncio, sem passar por uma página, **não** carrega `gclid`. Para rastrear Google, é obrigatória uma **página-ponte** que capture os parâmetros de clique antes de redirecionar para o `wa.me`. Sem página-ponte, não há atribuição Google — e isso deve estar explícito na interface, não escondido.

### 10.6 Eventos de conversão configuráveis `[PDF]`

Cada cliente define quais eventos são enviados, para qual plataforma, sob qual condição.

Mapeamento decidido (DEC-09):

| Evento interno | Quando dispara | Meta | Google |
|---|---|---|---|
| `lead_received` | Primeira mensagem do contato | não envia | ação de conversão própria |
| `lead_replied` | Contato responde após contato da equipe | não envia | não envia |
| `lead_qualified` | Qualificação **efetivamente registrada** | `QualifiedLead` | ação de conversão própria |
| `lead_disqualified` | Desqualificação registrada | não envia | não envia |
| `appointment_scheduled` | Agendamento criado | **não envia** | ação de conversão própria |
| `appointment_attended` | Situação marcada como `realizado` | `QualifiedLead` | ação de conversão própria |
| `purchase` | Oportunidade confirmada como ganha | `Purchase` | conversão com valor |
| `lead_lost` | Oportunidade perdida | não envia | não envia |

**RN-EVT-07** Agendamento não é enviado à Meta porque não existe evento correspondente na lista fechada de Business Messaging — e porque agendamento sem comparecimento polui o aprendizado da campanha. A clínica agenda 10 e comparecem 6; otimizar para os 10 ensina o algoritmo a buscar quem marca e não aparece.

**RN-EVT-08** `lead_qualified` e `appointment_attended` mapeiam para o mesmo evento Meta. A configuração permite ativar **apenas um dos dois** por conta, nunca ambos — caso contrário o sinal é duplicado.

### 10.7 Proteções de disparo `[PDF]`

**RN-EVT-01** Evento de qualificação só é enviado quando a qualificação é efetivamente registrada — nunca inferido por etapa do funil, a menos que o cliente configure explicitamente essa equivalência.
**RN-EVT-02** Venda só é enviada após o negócio ser confirmado como ganho, conforme a regra definida.
**RN-EVT-03** Edição irrelevante (nome do lead, observação) **não** reprocessa eventos.
**RN-EVT-04** Evento com falha pode ser reprocessado **sem gerar conversão duplicada**. Chave de deduplicação por (empresa, oportunidade, tipo de evento, sequência) — DEC-17. A `sequência` só incrementa por intenção deliberada de registrar o mesmo tipo de evento outra vez; replay de fila, reprocessamento e clique duplo nunca incrementam.
**RN-EVT-05** O administrador vê quais eventos foram enviados, quais falharam, e o motivo.
**RN-EVT-06** `[SUG]` Mudança de valor de uma oportunidade já reportada como `Purchase` gera um **ajuste**, não um novo evento. Reenviar o evento inteiro duplica receita no relatório da plataforma e destrói a confiança no número.

### 10.8 Central de Rastreamento e Conversões `[PDF]`

Quatro áreas:

1. **Conexões** — contas Meta e Google conectadas, permissões, estado da integração
2. **Mapeamento de eventos** — evento interno → destino → condição de envio
3. **Diagnóstico** — pendentes, entregues, rejeitados, tentativas, mensagens de erro
4. **Qualidade dos dados** — cobertura de identificadores, dados ausentes, eventos sem correspondência

**RN-TRACK-05** `[PDF]` A área de Qualidade dos Dados exibe a **taxa de cobertura real** de cada identificador (ex.: "72% dos leads deste mês têm `ctwa_clid`"). Esconder essa métrica para o produto parecer melhor é o caminho mais rápido para perder o cliente quando ele comparar com o Gerenciador de Anúncios.

### 10.9 Privacidade e LGPD `[PDF]`

- Controle de acesso aos identificadores e dados pessoais
- Critérios de retenção configuráveis
- Registro de consentimento ou demais bases legais aplicáveis
- Dados pessoais enviados às plataformas são hasheados conforme exigido por cada destino
- `[SUG]` Exclusão de contato propaga para o cancelamento de eventos ainda não enviados

---

## 11. Relatórios

### 11.1 Princípio `[PDF]`

Não começar com 40 gráficos. O painel responde rapidamente se a operação está funcionando.

### 11.2 Visão geral

Quatro números no topo: **Leads recebidos** · **Leads qualificados** (com %) · **Vendas fechadas** (com %) · **Valor vendido**.
Abaixo: **funil comercial** em etapas com contagem e queda entre elas.

### 11.3 Indicadores do lançamento `[PDF]`

| Área | Indicadores |
|---|---|
| Aquisição | Leads recebidos · origem · campanha · custo e CPL **quando houver dados de gasto** |
| Atendimento | Tempo até a primeira resposta · tempo médio de resposta · conversas não respondidas · volume por atendente |
| Qualificação | Quantidade e taxa de qualificação e desqualificação · motivos |
| Agendamento | Agendamentos · comparecimentos · cancelamentos · faltas |
| Vendas | Ganhos · perdas · taxa de conversão · ticket médio · tempo até fechamento |
| Financeiro comercial | Valor vendido · pipeline aberto · valor recebido · saldo em aberto |
| Equipe | Atividades concluídas · tarefas atrasadas · conversões · tempo de atendimento |

Todos filtráveis por período, responsável, equipe, origem e pipeline.

### 11.4 Rigor metodológico — o que separa este CRM dos outros `[PDF]`

**RN-REL-01** **Denominadores explícitos.** Taxa de conversão de leads em vendas é calculada por **coorte**: dos leads que entraram no período X, quantos converteram até agora. Dividir vendas do mês pelos leads do mês mistura coortes e produz número falso — algumas vendas vêm de leads antigos. A interface declara a metodologia usada.

**RN-REL-02** **Duas métricas de tempo, nunca uma:**
- **Tempo até a primeira resposta** — quanto o lead esperou pela primeira resposta válida
- **Tempo médio de resposta** — intervalo ao longo da conversa

Juntá-las em "tempo de resposta" faz o relatório parecer bom enquanto leads novos esperam 40 minutos.

**RN-REL-03** **Decidido (DEC-04).** A regra de cálculo do tempo de resposta é:
1. Mensagens consecutivas do contato em janela de **1 minuto** contam como uma
2. Horário fora do expediente configurado é **descontado**
3. Resposta automática **não** conta como primeira resposta
4. Transferência **não** zera o cronômetro — ele é do lead, não do atendente

O item 3 é o que preserva a utilidade do indicador: se resposta automática contasse, todo cliente com bot teria "tempo de resposta de 3 segundos" e a métrica viraria lixo justamente para quem mais precisa dela.

**RN-REL-06** **Timezone (DEC-18).** Todo cálculo por período usa o fuso configurado da empresa; o armazenamento é sempre UTC. Todo relatório declara o fuso aplicado. Sem isso, "leads de hoje" na tela diverge de "leads de hoje" no relatório perto da virada do dia.

**RN-REL-04** `[PDF]` O CRM **não** exibe CAC ou ROAS como confiáveis sem dados suficientes de gasto e receita atribuída. Quando os dados estiverem incompletos, a métrica aparece marcada como parcial, com a cobertura explícita.

### 11.5 O relatório estratégico `[PDF]`

**Origem → Lead → Qualificado → Agendado → Compareceu → Ganho → Valor vendido**

Tabela com uma linha por origem/campanha/conjunto/anúncio e as colunas acima. É o relatório que responde onde está o gargalo: qualidade do lead, velocidade de atendimento, agendamento ou fechamento.

**RN-REL-05** `[PDF]` Dados de custo de mídia vêm de conexão com as plataformas, importação ou registro manual. **Decidido (DEC-08): registro manual mensal por campanha primeiro.** Entrega CPL e CAC com uma fração do esforço; conexão por API fica para a Fase 4.

---

## 12. Fluxos de usuário

### 12.1 Lead novo chega

```
1. Webhook de mensagem recebida   → aceite + 200 imediato + fila
2. Worker processa:
   a. identifica empresa pela instância
   b. normaliza telefone (E.164)
   c. localiza contato existente OU cria
   d. localiza conversa aberta OU cria
   e. extrai e persiste identificadores de atribuição  [VAL]
   f. aplica regra "novo lead": cria oportunidade e atribui responsável
   g. persiste mensagem; se mídia, baixa e armazena  [RN-MSG-03]
3. Interface recebe atualização em tempo real
4. Evento interno lead_received enfileirado conforme mapeamento
```

**RN-FLUXO-01** `[SUG]` Mensagem de contato que **já possui oportunidade em aberto** não cria nova oportunidade. Só cria se não houver nenhuma em aberto — ou se o atendente criar manualmente. Sem essa regra, um lead que manda três mensagens vira três oportunidades e o funil perde o sentido no primeiro dia.

### 12.2 Atendente responde e qualifica

```
1. Abre a aba "Não respondidas"
2. Clica na conversa → thread + painel lateral
3. Responde (envio otimista, estado real no indicador)
4. Preenche campos de qualificação no painel (salvamento automático)
5. Move a etapa para "Qualificado" direto no painel
   → campos obrigatórios da etapa são validados  [RN-CAMPO-02]
   → evento lead_qualified enfileirado  [RN-EVT-01]
6. Cria a próxima atividade antes de sair da conversa
```

### 12.3 Agendamento e comparecimento

```
1. Atendente cria atividade tipo "consulta" com data, hora e duração
2. Situação inicial: confirmado (ou pendente de confirmação)
3. Automação cria lembretes
4. Após a data, alguém registra: realizado | cancelado | nao_compareceu
5. appointment_attended enfileirado apenas em "realizado"  [RN-ATIV-04]
```

### 12.4 Fechamento

```
1. Atendente marca "Ganho"
2. Sistema exige valor fechado e data da venda  [RN-CAMPO-02]
3. Oportunidade: status_comercial = ganho; conversa permanece como está  [RN-EST-02]
4. Evento purchase enfileirado com valor e moeda
5. Motor de eventos resolve destinos:
   - Meta: exige ctwa_clid presente; sem ele → registra "sem identificador", não envia
   - Google: exige gclid/gbraid/wbraid ou user data hasheado; sem isso → não envia
6. Entregas registradas com estado individual por destino
7. Qualquer falha de envio NÃO afeta o registro da venda  [RN-TRACK-01]
```

### 12.5 Perda

```
1. Atendente marca "Perdido"
2. Sistema exige motivo da lista padronizada da empresa
3. Automações de follow-up da oportunidade param imediatamente  [RN-AUTO-02]
4. lead_lost enfileirado apenas se houver mapeamento configurado
```

---

## 13. Critérios de aceitação

Divididos por fase. A v1.0 deste documento declarava todos os dez como bloqueantes do lançamento, mas dois deles dependiam de funcionalidades que o MVP não contém — o que tornava o MVP impossível de aprovar. Corrigido abaixo.

### 13.1 Bloqueantes do MVP

Nenhum pode ser dispensado para antecipar lançamento.

| # | Critério | Como verificar |
|---|---|---|
| CA-01 | Isolamento entre empresas | Teste automatizado tentando acessar registro de outro tenant por cada rota da API — todas negam. **Inclui o caso de reuso da mesma conexão física entre dois tenants** |
| CA-02 | Nenhuma mensagem perdida em falha temporária | Receptor derrubado 10 min sob tráfego real → reconciliação recupera 100%. Receptor derrubado 48h → janela expande e recupera 100% |
| CA-03 | Nenhuma mensagem duplicada | Reenviar os mesmos webhooks 3x → 1 registro por mensagem |
| CA-04 | Movimentações comerciais auditáveis | Log com autor, antes, depois e timestamp para valor, responsável, status e exclusão |
| CA-06 | Estados nunca confundidos | Fechar conversa não altera status comercial; ganhar não força fechar conversa |
| CA-07 | Nenhum identificador fabricado | Revisão de código: nenhum caminho preenche `ctwa_clid`/`gclid` por inferência |
| CA-08 | Caixa de entrada rápida | Lista de conversas e thread com 10.000 mensagens em < 1 s |
| CA-10 | Relatórios declaram metodologia | Toda taxa exibe o denominador e o fuso usados |
| **CA-11** | 🆕 Receptor de webhook autenticado | Requisição com segredo válido e token do corpo inválido é rejeitada; payload acima do limite é rejeitado sem leitura |
| **CA-12** | 🆕 Restauração de backup testada | Restauração a partir de um ponto no tempo executada com sucesso em staging, com registro de data e resultado |
| **CA-13** | 🆕 Eventos registrados desde o primeiro dia | Ganhar oportunidade grava `evento_conversao` com chave de dedupe definitiva; 3 cliques no botão → 1 evento |

### 13.2 Bloqueantes da Fase 2

| # | Critério | Como verificar |
|---|---|---|
| CA-09 | Nenhuma automação dispara após compra, perda, opt-out ou resposta | Teste de regressão por regra |
| CA-14 | Relatório de funil com coorte explícita | Denominador declarado na tela; tempo por etapa calculado a partir do histórico |

### 13.3 Bloqueantes da Fase 3

| # | Critério | Como verificar |
|---|---|---|
| CA-05 | Eventos de conversão testados ponta a ponta | Evento real de teste visível no Gerenciador de Eventos da Meta e no Google Ads |
| CA-15 | Cobertura de identificadores exibida com honestidade | Percentual real por identificador, sem arredondar para cima nem ocultar ausências |

---

## 14. Fora de escopo — explicitamente `[PDF]`

Não desenvolver agora, e a razão:

| Item | Razão |
|---|---|
| Construtor visual de fluxos complexos | Custo alto, uso baixo, concorre com n8n/Make que o cliente já pode usar |
| Módulo financeiro completo (contas a pagar/receber, conciliação, fiscal) | É outro produto. Compete com ERP e não prova o valor central |
| Disparo de campanhas em massa | Vetor de banimento de número e desvio do posicionamento |
| Telefonia, e-mail marketing, omnicanal completo | Dilui o foco no canal que realmente vende |
| IA autônoma conversando sem supervisão | Risco reputacional alto no cliente final antes de o produto ter maturidade |
| Construtor de dashboards livre | Substitui decisão de produto por configuração infinita |

**Não significa que sejam ruins. Significa que não provam o valor principal.**

---

## 15. Referências consultadas

- Documentação uazapi v2.6.0 — guias consolidados, catálogo de webhooks, autenticação, erros e confiabilidade, retenção de histórico, entrega e status. Consultado em 08/10/2026.
- Meta — *Conversions API for Business Messaging: Onboarding Guide*, seção "Ads That Click to WhatsApp". Consultado em 08/10/2026.
- Google Ads API — *Deprecations and unversioned changes*, entrada de 15/06/2026 sobre conversões offline. Consultado em 08/10/2026.
- Google Ads Help — migração de conversões offline e enhanced conversions for leads para a Data Manager API. Consultado em 08/10/2026.
- Google Data Manager API — guias de envio de eventos e mapeamento de campos a partir da Google Ads API. Consultado em 08/10/2026.
