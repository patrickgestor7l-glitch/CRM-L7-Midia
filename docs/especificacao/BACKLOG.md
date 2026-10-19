# BACKLOG — Plano de Execução
**Versão 1.3 · 09/10/2026 · Núcleo funcional implementado sobre PostgreSQL**

> **Aviso de desatualização (19/10/2026):** este arquivo não foi
> re-marcado depois de duas entregas importantes. **F-05 (permissões por
> papel) está concluído** — matriz aplicada no backend e refletida no
> frontend, não só "papéis gravados" como a linha abaixo ainda diz.
> **O envio e recebimento real de mensagens pelo WhatsApp também está
> implementado e testado** (outbox durável, worker com retry/backoff,
> webhook gravando direto no Postgres) — não é mais o caso de "envio real
> não existe" nem "fila ainda em memória" nas linhas de W-03/W-04/W-07
> abaixo. O código está publicado e commitado, mas **ainda não está em
> deploy de produção**. Para o estado atual confiável, veja `CLAUDE.md`
> na raiz do repositório antes de confiar nos checkmarks desta seção.

**Marcação de progresso:** ✅ concluído e verificado · 🟡 parcial (prova técnica feita, falta a versão de produto) · ⬜ não iniciado.

A prova técnica `poc-uazapi` (96 testes, 0 falhas) adiantou parte da Etapa 2 em escopo isolado. **Nada ali está pronto para produção**: o store é em memória e a fila não é durável. O que foi verificado está marcado abaixo; o resto segue como estava.

Mudanças desde a v1.0: 5 tarefas novas, 4 tarefas movidas de etapa, 3 removidas do MVP, critérios de aceitação reescritos onde eram frouxos, Etapa 0.5 criada.

Esforço relativo: **P** (até 1 dia) · **M** (2–4 dias) · **G** (1–2 semanas) · **GG** (2+ semanas). Não são prazos.

Todo critério de conclusão é **binário**. Se não der para responder sim ou não olhando para um resultado, o critério está errado.

---

---

## Estado após o núcleo funcional (09/10/2026)

> **Atenção ao nome.** O pedido de 09/10 foi chamado de "Fase 2", mas o que foi construído **não é** a Fase 2 deste backlog (Etapa 7, inteligência comercial). É uma fatia vertical das Etapas 1, 3, 4 e 5: fundação, modelo central, caixa de entrada e Kanban, funcionando de ponta a ponta. Nenhum item da Etapa 7 em diante foi iniciado.

Legenda: ✅ feito e verificado contra PostgreSQL real · 🟡 parcial (o que falta está descrito) · ⬜ não iniciado.

Verificação: 60 testes unitários · **65 testes de integração contra PostgreSQL 17** · **12 passos do roteiro manual executados no Chromium** · typecheck limpo · prova técnica preservada (96/96).

### Etapa 0 — Spikes
| ID | Estado | Observação |
|---|---|---|
| **S-08** | ✅ | 23 testes contra o banco, incluindo reuso da mesma conexão física e **controle negativo** (desligando a proteção, o teste detecta o vazamento) |
| S-01 a S-07 | ⬜ | Dependem de instância real da Uazapi ou de contas Meta e Google. Não tocados |

### Etapa 0.5 e Etapa 1 — Fundação
| ID | Estado | Observação |
|---|---|---|
| P-01 | ⬜ | Postgres gerenciado não contratado. Desenvolvimento usa PostgreSQL 17 embutido |
| P-02 | ⬜ | Secret manager não provisionado |
| P-03 | 🟡 | Repositório e scripts de verificação prontos (`npm run verificar`). **Falta CI** rodando a cada commit |
| F-01 | 🟡 | Ambiente de desenvolvimento com um comando (`npm run demo`). Staging e produção não existem |
| F-02 | ✅ | Migração versionada com checksum; `empresa_id`, `timestamptz`, `timezone`, `opt_out`, `moeda` |
| F-03 | ✅ | `crm_app` sem BYPASSRLS, FORCE + `USING` + `WITH CHECK` em 13 tabelas; sem contexto, zero linhas |
| F-04 | ✅ | Login, sessão e encerramento. **Falta recuperação de senha** |
| F-05 | 🟡 | Papéis gravados. **Matriz de permissões e escopo de visibilidade NÃO aplicados**: dentro da empresa, todos veem tudo |
| F-06 | 🟡 | Suíte de isolamento completa e passando. **Falta rodar no CI bloqueando merge** |
| F-07 | 🟡 | Auditoria de oportunidade e contato por gatilho. Exclusão, permissão e integração ainda não auditadas (não há essas operações) |
| F-08 | 🟡 | `correlation_id` por requisição, presente nos logs e nas respostas de erro 500. Não propaga para jobs (não há jobs) |
| F-09 | 🟡 | Módulo de envelope encryption portado e testado; nenhuma credencial real gravada ainda |
| F-10 | ⬜ | Backup e PITR dependem do banco de produção |

### Etapa 2 — Integração WhatsApp
| ID | Estado | Observação |
|---|---|---|
| W-03 / W-03b | 🟡 | Receptor e as 4 camadas de autenticação agora gravam no **Postgres**. Falta rotação do segredo (RN-ARQ-32) |
| W-04 | 🟡 | Ingestão idempotente no banco (`UNIQUE (empresa_id, provedor_id)`), testada. **Fila ainda em memória**: bloqueante antes do webhook real |
| W-05 | ✅ | E.164 para JID **e** para telefone digitado (defeito real encontrado e corrigido) |
| W-08 | ✅ | Máquina monotônica aplicada no banco; testada via webhook |
| W-12 | 🟡 | Atribuição gravada com ausências explícitas. Captura real depende de S-01 |
| W-01, W-02, W-06, W-07, W-09, W-10, W-11, W-13 | ⬜ | Não iniciados. **Envio real não existe**: o banco recusa mensagem da interface que se passe por enviada |

### Etapa 3 — Núcleo comercial
| ID | Estado | Observação |
|---|---|---|
| C-01 | ✅ | Contato, conversa e oportunidade separados; recompra cria nova oportunidade com `anterior_id` |
| C-02 | 🟡 | Funil e motivos de perda no banco, criados pelo seed. **Não há tela para criar ou reordenar etapas** |
| C-03 | 🟡 | Status da conversa e status comercial independentes (testado: fechar conversa não altera oportunidade). Estado de atividade não existe ainda |
| C-04 | ✅ | Mensagem de lead com oportunidade em aberto não cria outra; serializado por contato |
| C-05 | ✅ | Centavos; saldo derivado; moeda. Situação de pagamento não implementada |
| C-07 | 🟡 | Ganho exige valor e data, perda exige motivo, no banco e na interface. **Campos obrigatórios configuráveis por etapa não existem** |
| C-13 | ✅ | Histórico de etapa por gatilho, com autor |
| C-06, C-08, C-09, C-10, C-12 | ⬜ | Campos personalizados, atividades, próxima ação e registro de eventos de conversão **não iniciados** |

### Etapa 4 — Caixa de entrada
| ID | Estado | Observação |
|---|---|---|
| I-01 | ✅ | Três colunas; em telas menores o painel vira gaveta; no celular, lista e conversa alternam |
| I-02 | 🟡 | Abas Não respondidas, Minhas, Todas, com contadores. **Aba Atrasadas (DEC-02) não existe** |
| I-03 | 🟡 | Thread com as 500 mensagens mais recentes. Desempenho com 10.000 **não medido** |
| I-04 | 🟡 | Resposta simulada e nota interna. **Sem mídia** |
| I-05 | ✅ | Painel com salvamento automático e indicador "Salvo" |
| I-06 | 🟡 | Etapa, responsável, valor, ganho e perda dentro do chat. Faltam atividades e eventos de conversão |
| I-07 | 🟡 | Atualização a cada 5 s por consulta, não por WebSocket |
| I-10 | 🟡 | Só `Ctrl+Enter` para registrar |
| I-11 | ✅ | Busca por nome e telefone na caixa e nos contatos |
| I-08, I-09 | ⬜ | Dependem de atividades e respostas rápidas |

### Etapa 5 — Kanban
| ID | Estado | Observação |
|---|---|---|
| K-01 | 🟡 | Colunas pelas etapas. Desempenho com 2.000 cartões **não medido**; sem paginação por coluna |
| K-03 | ✅ | Arrastar com atualização otimista e retorno do cartão se o servidor recusar; histórico gravado |
| K-04 | ✅ | Pipeline aberto, vendas fechadas e recebido, separados |
| K-05, K-06, K-08 | ⬜ | Filtros combináveis, listas inteligentes e selo de parada **não iniciados** |

### Etapa 6 — Onboarding
| ID | Estado | Observação |
|---|---|---|
| O-01 | 🟡 | Funil de clínica estética existe **só no seed de demonstração**; uma empresa nova não nasce com ele |
| O-02, O-03, O-05 | ⬜ | Não iniciados |

### Próximos itens recomendados, nesta ordem
1. **F-05** — permissões por papel. Hoje um atendente edita qualquer oportunidade da empresa.
2. **C-08 a C-10** — atividades e próxima ação. É o que impede um lead de ser esquecido, metade da proposta do produto.
3. **C-12** — registro de eventos de conversão. Sem ele, o histórico gravado agora não poderá ser enviado à Meta depois.
4. **P-03 + F-06 no CI** — a suíte de isolamento precisa bloquear merge automaticamente.
5. **W-04 com fila durável** — pré-requisito para ligar qualquer webhook real.

---

## ETAPA 0 — Spikes de validação

Nenhum código de produto antes disto.

| ID | Spike | Dep. | Esf. | Critério de conclusão |
|---|---|---|---|---|
| **S-01** | Captura real de CTWA | — | M | Anúncio CTWA real no ar, 10 cliques de dispositivos diferentes, payload bruto completo registrado. Documento responde: o `ctwa_clid` aparece? Em qual campo? Em quantos dos 10? |
| **S-02** | Estrutura real de `content` | S-01 | P | Tabela com a estrutura real de `message.content` por tipo de mensagem, incluindo originadas de anúncio |
| **S-03** | Dataset Meta sem WABA | — | M | Tentativa registrada de criar dataset e obter permissões sem Cloud API ativa. Resultado sim/não com o erro literal retornado |
| **S-04** | Data Manager API | — | M | 1 evento de teste com `gclid` enviado e **visível na interface do Google Ads** |
| **S-05** | Página-ponte | — | P | Protótipo captura `gclid`/`gbraid`/`wbraid`/`fbclid`/UTMs, gera token e redireciona. Taxa de correlação medida em 20 cliques reais |
| **S-06** | Rate limit e volume | — | P | 500 mensagens/hora numa instância. Latência da fila medida; nenhum 429 não tratado |
| **S-07** | Perda de webhook | — | P | Receptor derrubado 10 min sob tráfego. Número de eventos perdidos registrado; reconciliação recupera 100% |
| **S-08** ✅ | 🔒 RLS sob pooling | — | P | **Mesma conexão física** usada para dois tenants em sequência. Confirmado que o segundo não lê dado do primeiro |

**S-08 é novo e previne o risco mais perigoso do projeto.** Meia hora de trabalho contra um vazamento que falharia em silêncio.

**Estado dos spikes após a prova técnica (08/10/2026):**

| Spike | Estado | Observação |
|---|---|---|
| S-01 | ⬜ | **Não executado.** Exige anúncio real. A POC deixou a captura instrumentada: o log emite `caminhosEncontrados` com o caminho em notação de ponto |
| S-02 | 🟡 | Estrutura documentada de `messages` e `messages_update` mapeada e normalizada; a estrutura **real** de `content` por tipo continua desconhecida |
| S-03 a S-08 | ⬜ | Não executados |

Roteiro de execução com instância real: `poc-uazapi/docs/ROTEIRO-TESTE-REAL.md`.

**Entregável:** `VALIDACAO-INTEGRACOES.md` com payloads reais, prints e veredito por spike.

**Decisão de saída:** o resultado de S-01 e S-03 define quais clientes entram na camada 2 da DEC-12. **A camada 1 (página-ponte) acontece independentemente do resultado** — é essa a proteção que a DEC-12 comprou.

---

## ETAPA 0.5 — Preparação *(nova)*

| ID | Tarefa | Esf. | Critério |
|---|---|---|---|
| P-01 | Contratar Postgres gerenciado com PITR | P | Instância criada, PITR confirmado, credenciais no secret manager |
| P-02 | Provisionar secret manager | P | Chave mestra criada fora do ambiente da aplicação |
| P-03 | Repositório, monorepo, CI | P | Pipeline roda lint, testes e build a cada commit |

---

## ETAPA 1 — Fundação

| ID | Tarefa | Dep. | Esf. | Critério de conclusão |
|---|---|---|---|---|
| F-01 | Ambientes dev/staging/prod | P-01..03 | M | Deploy automatizado em staging a partir da branch principal |
| **F-10** | 🆕 Backup, PITR e teste de restauração | P-01 | M | Restauração completa executada em staging a partir de um ponto no tempo; data e resultado registrados |
| F-02 | Schema base multi-tenant | F-01 | M | Migração versionada com `empresa_id`, `timestamptz` UTC, `timezone`, `expediente`, `opt_out`, `moeda` em todas as tabelas aplicáveis |
| F-03 | 🔒 RLS forçado | F-02, S-08 | M | `crm_api` sem BYPASSRLS; `FORCE ROW LEVEL SECURITY` e política com `USING` + `WITH CHECK` em toda tabela; consulta sem contexto retorna **zero linhas** |
| F-06 | 🔒 Teste de isolamento no CI | F-03, F-05 | M | Suíte percorre **toda** rota tentando cross-tenant: 100% negado. **Inclui caso de reuso da mesma conexão física entre tenants.** Roda a cada commit e bloqueia o merge |
| F-04 | Autenticação | F-02 | M | Login, sessão e recuperação testados ponta a ponta |
| F-05 | Papéis, permissões e visibilidade | F-04 | M | Matriz do PRD §2.2 testada por papel, incluindo DEC-07 |
| F-09 | Envelope encryption | F-02, P-02 | M | Token de instância cifrado; chave mestra fora do ambiente; rotação executada sem redeploy |
| F-07 | Log de auditoria | F-02 | P | Alteração de valor, responsável, status, exclusão, permissão e integração registram autor, antes, depois, timestamp |
| F-08 | `correlation_id` ponta a ponta | F-01 | P | Um ID rastreável de uma requisição até o evento emitido |

**Gate da Etapa 1:** F-06 verde no CI. Sem isso, nada avança.

---

## ETAPA 2 — Integração WhatsApp

| ID | Tarefa | Dep. | Esf. | Critério de conclusão |
|---|---|---|---|---|
| W-01 ⬜ | Abstração `ProvedorMensageria` | F-01 | P | Interface com os 7 métodos; adaptador Uazapi implementado; **teste roda contra um adaptador falso sem tocar a rede**. *POC fala direto com o cliente Uazapi, sem a interface* |
| W-02 | Conexão de instância | W-01, F-05 | M | Admin conecta um número por QR e vê o estado mudar em tempo real |
| W-03 🟡 | Receptor de webhook | W-01 | M | Responde 200 em < 100 ms sob carga; grava em `webhook_payload` sanitizado. *POC: 200-antes-do-processamento verificado por latência; sanitização e TTL de 180 dias testados. Falta carga real e fila durável* |
| **W-03b** 🟡 | 🆕 🔒 Autenticação do receptor | W-03 | M | As 4 camadas de RN-ARQ-31 implementadas. *POC: 11 testes passando, incluindo segredo válido + token do corpo inválido → 403. Falta rotação com período de graça (RN-ARQ-32)* |
| W-04 🟡 | Worker de processamento | W-03b, F-03 | G | 3 replays do mesmo payload → 1 registro. Transação com `SET LOCAL` em toda operação. *POC: dedupe verificado ponta a ponta por `(empresa_id, provedor_id)`. **Falta o `SET LOCAL` real** — o store é em memória* |
| W-05 ✅ | Normalização E.164 e duplicados | W-04 | P | 10 variações de formato do mesmo número convergem para 1 contato. *Verificado: 8 testes, incluindo nono dígito, JID `@lid`, grupo e newsletter* |
| W-06 | Mídia em storage próprio | W-04 | M | Mídia acessível 72h depois do recebimento (além da janela de 48h do CDN) |
| **W-09** | Fila por instância com prioridade | W-01 | M | Reconciliação ativa não atrasa envio do atendente. Teste sob cota saturada: envio sai em < 2 s |
| W-07 🟡 | Envio de texto e mídia | W-01, W-09 | M | Mensagem aparece na UI imediatamente; estado real atualiza via `messages_update`. *POC: texto verificado com fetch simulado, registro local antes da chamada, resultado incerto sem reenvio (RN-ARQ-11). **Mídia não implementada**; envio real nunca executado* |
| W-08 ✅ | Máquina de estados monotônica | W-07 | P | Evento fora de ordem não regride `Read` para `Sent`. *Verificado: 11 testes, incluindo sequência embaralhada e terminais* |
| W-10 | Reconciliação com janela adaptativa | W-04, W-09 | G | Receptor derrubado 10 min → 100% recuperado. Receptor derrubado 48h → janela expande e recupera 100% |
| W-11 | Monitor de saúde | W-02 | M | Desconexão detectada em < 5 min com alerta ao admin |
| W-12 🟡 | Extração de atribuição | S-01, W-04 | M | Identificadores capturados; `identificadores_ausentes` preenchido quando faltam. *POC: varredura sem caminho fixo implementada e testada, reporta o caminho onde encontrou. **A captura real continua não comprovada — depende de S-01*** |
| **W-13** | 🆕 Página-ponte | S-05, W-04 | G | Clique no anúncio → página captura e gera token → `wa.me` → primeira mensagem consome o token e vincula a atribuição. Taxa de correlação medida e exibida |

**W-13 subiu da Etapa 8 por decisão DEC-12.** É o que garante atribuição desde o primeiro cliente, independente dos spikes.

**O que a prova técnica NÃO adiantou, e continua integral:** W-02 (conexão por QR), W-06 (mídia), W-09 (fila com prioridade), W-10 (reconciliação), W-11 (monitor de saúde) e W-13 (página-ponte). Nenhum foi tocado.

**Dívida a liquidar antes de promover o código da POC** (detalhe em `poc-uazapi/docs/RESULTADOS.md` §5): store em memória → Postgres com RLS; fila em memória → fila durável; cliente direto → abstração `ProvedorMensageria`; chave mestra em env → secret manager.

**Gate da Etapa 2:** instância real com tráfego por 72h, sem perda e sem duplicação, confirmado por reconciliação.

---

## ETAPA 3 — Núcleo comercial

| ID | Tarefa | Dep. | Esf. | Critério de conclusão |
|---|---|---|---|---|
| C-01 | Contato, Conversa, Oportunidade | W-04 | G | Caso Botox/Full Face produz 1 contato, 1 conversa, 2 oportunidades. Mensagens anteriores à 2ª oportunidade permanecem carimbadas com a 1ª |
| **C-13** | 🆕 Histórico de etapa | C-01 | P | Toda mudança de etapa grava linha com etapa anterior, nova, autor e timestamp. Tempo por etapa calculável |
| C-02 | Pipeline, etapas, motivos de perda | C-01 | M | Admin cria pipeline, reordena etapas, define motivos |
| C-03 | Quatro estados independentes | C-01 | M | Suíte cobrindo RN-EST-01 a 04 verde |
| C-04 | Regra de criação de oportunidade | C-01, W-04 | P | Lead com oportunidade em aberto manda 3 mensagens → continua 1 oportunidade |
| C-05 | Valores comerciais | C-01 | M | Centavos; saldo e situação derivados e não editáveis; moeda presente |
| **C-12** | 🆕 Registro de eventos de conversão | C-01, W-12 | M | Ganhar uma oportunidade grava `evento_conversao` com `chave_dedupe` e snapshot. 3 cliques no botão → 1 evento. **Sem entrega a nenhuma plataforma** |
| C-06 | Campos personalizados (6 tipos) | C-01 | M | Texto, número, moeda, data, seleção única, sim/não. Cada um aparece onde configurado |
| C-07 | Obrigatórios por etapa | C-06, C-02 | M | Mover para "Ganho" sem valor fechado é bloqueado com mensagem clara |
| C-08 | Atividades | C-01 | M | `nao_compareceu` é estado próprio, filtrável |
| C-09 | Próxima atividade ao concluir | C-08 | P | Concluir oferece a próxima pré-preenchida em 2 cliques |
| C-10 | Alerta de oportunidade sem próxima ação | C-08 | P | Badge no cartão + filtro funcionando |

---

## ETAPA 4 — Caixa de entrada

| ID | Tarefa | Dep. | Esf. | Critério de conclusão |
|---|---|---|---|---|
| I-01 | Layout de 3 colunas | C-01 | M | Utilizável em notebook e mobile |
| I-02 | Lista com abas e contadores | C-03, W-04 | G | Aba "Atrasadas" usa tempo sem resposta no expediente (DEC-02); contadores batem com os filtros |
| I-03 | Thread com carregamento sob demanda | W-04 | M | Conversa com 10.000 mensagens abre em < 1 s |
| I-04 | Composer: texto, mídia, nota interna | W-07 | M | Nota interna visualmente distinta e **nunca** enviada ao contato |
| I-05 | Painel lateral | C-01, C-06 | G | Salvamento automático, sem botão salvar |
| I-06 | Ações comerciais no chat | C-02, C-05, C-07 | G | Todas as ações do PRD §4.5 sem sair da tela |
| I-07 | Tempo real | W-04, F-01 | M | Mensagem nova aparece sem refresh em < 2 s |
| I-08 | Mensagem nova × atividade pendente | I-02, C-08 | M | Indicadores distintos e nunca somados num contador único |
| I-09 | Respostas rápidas com variáveis | I-04 | M | `{{nome}}` substituído corretamente |
| I-10 | Atalhos de teclado | I-01 | P | Responder, próxima conversa, mudar etapa |
| I-11 | Busca por nome e telefone | C-01 | P | Resultado em < 500 ms com 50.000 contatos |

**Removido do MVP:** I-12 (indicador de atendente simultâneo) → Fase 2.

**Gate da Etapa 4:** um atendente real passa um dia inteiro sem abrir o WhatsApp Web. Se abrir, o motivo vira o próximo item do backlog.

---

## ETAPA 5 — Kanban e filtros

| ID | Tarefa | Dep. | Esf. | Critério de conclusão |
|---|---|---|---|---|
| K-01 | Quadro por etapa, paginado por coluna | C-02 | M | < 1 s com 2.000 oportunidades |
| K-03 | Drag and drop | C-02, C-07, C-13 | M | Erro no servidor devolve o cartão à posição original; histórico de etapa gravado |
| K-04 | Totais por coluna | C-05 | M | Pipeline aberto, vendas fechadas e recebido exibidos separados e **nunca somados** |
| K-05 | Filtros combináveis | C-01..C-08 | G | Todas as categorias do PRD §5.3 operando em conjunto |
| K-06 | Listas inteligentes salvas | K-05 | M | Salvar, renomear, excluir, reutilizar |
| K-08 | Badge de oportunidade parada | C-01 | P | Configurável por dias sem movimentação |

**Removido do MVP:** K-02 (cartão configurável) e compartilhamento de listas → Fase 2. O padrão bem resolvido atende.

---

## ETAPA 6 — Onboarding

| ID | Tarefa | Dep. | Esf. | Critério |
|---|---|---|---|---|
| O-01 | Modelo "clínica estética" | C-02, C-06 | M | Nova empresa nasce com pipeline, 6 campos, motivos e tipos de atividade utilizáveis sem configuração |
| O-02 | Assistente de primeira configuração | O-01, W-02 | M | Do cadastro ao WhatsApp conectado em < 10 min, medido com um usuário real |
| O-03 | Tela de Saúde da Integração | W-11, C-12 | M | Exibe: instância conectada sim/não, mensagens com falha nas 24h, eventos pendentes, última reconciliação bem-sucedida |
| **O-05** | 🆕 Exportação e offboarding | F-07 | M | Admin exporta contatos, oportunidades e histórico em CSV. Suspensão bloqueia acesso preservando dados |

**→ FIM DO MVP.** Validar o DoD em MVP.md §6.2.

---

## ETAPA 7 — Fase 2: Inteligência comercial

| ID | Tarefa | Dep. | Esf. | Critério de conclusão |
|---|---|---|---|---|
| R-01 | Métricas de tempo de resposta | I-02 | G | As 4 regras de DEC-04 implementadas; metodologia exibida na tela |
| R-02 | Relatório de atendimento | R-01 | M | Tempo até 1ª resposta, tempo médio, não respondidas e volume por atendente, filtráveis por período, responsável e equipe, no fuso da empresa |
| R-03 | Relatório de funil com coorte | C-13 | G | Denominador declarado na tela; tempo por etapa calculado a partir do histórico |
| R-04 | Vendas e financeiro comercial | C-05 | M | Os 3 valores separados; nenhuma soma entre eles |
| R-05 | Relatório de equipe | C-08 | M | Atividades concluídas, atrasadas e conversões por usuário |
| R-06 | Análise de motivos de perda | C-02 | M | Ranking por motivo, responsável e etapa |
| A-01 | Motor de automação | C-01..C-08 | GG | As 5 automações do PRD §9.2, **sem ação de envio de mensagem** (DEC-06) |
| A-02 | Histórico e pausa de regra | A-01 | M | Admin vê resultado de cada execução e pausa a regra |
| A-03 | Condições de parada | A-01 | M | Suíte confirmando parada em comprou, perdido, opt-out e respondeu |
| A-04 | Antiloop | A-01 | M | Encadeamento acima de 3 níveis é interrompido e registrado |
| A-05 | Modo simulação | A-01 | M | Admin vê a contagem de registros afetados antes de ativar |
| A-06 | Envio de mensagem com limites | A-03 | G | Só em conversa aberta nas últimas 24h; teto por hora; intervalo aleatório; parada obrigatória |
| I-12 | Atendente simultâneo | I-07 | M | Dois usuários na mesma conversa veem o aviso |
| K-02 | Cartão configurável | K-01 | M | Admin escolhe os campos exibidos |
| C-06b | Tipos de campo restantes | C-06 | M | Texto longo, seleção múltipla, usuário |
| C-11 | Parcelas e vencimentos | C-05 | M | Condições registradas; situação de pagamento derivada |
| O-04 | Modelos: serviço local e comercial | O-01 | M | Dois modelos adicionais |

---

## ETAPA 8 — Fase 3: Rastreamento avançado

| ID | Tarefa | Dep. | Esf. | Critério de conclusão |
|---|---|---|---|---|
| T-01 | Resolução de destinos e fila | C-12 | G | Evento resolve destinos por mapeamento; estados corretos; replay triplo não duplica |
| T-02 | Fila de entrega com backoff | T-01 | G | Os 7 estados operando, incluindo `aceito_aguardando_processamento` |
| T-03 | Conexão de conta Meta | S-03 | G | Admin conecta via Embedded Signup; `dataset_id` e `waba_id` gravados; estado da conexão exibido com a permissão concedida |
| T-04 | Conector Meta CAPI | T-02, T-03 | G | Evento de teste **visível no Gerenciador de Eventos da Meta** |
| T-05 | Conexão Google (Data Manager) | S-04 | G | Destination criada; evento de teste **visível no Google Ads** |
| T-06 | Conector Google | T-02, T-05 | G | Lotes ≤ 50; evento inválido barrado **antes** do envio; lote nunca rejeitado inteiro por validação local |
| T-08 | Tela de mapeamento | T-01 | G | Admin define evento interno → destino → condição; impede mapear `lead_qualified` e `appointment_attended` para o mesmo evento Meta simultaneamente |
| T-09 | Tela de diagnóstico | T-02 | M | Pendentes, aceitos, rejeitados, tentativas e erro por evento |
| T-10 | Qualidade dos dados | W-12, T-02 | M | Cobertura real por identificador exibida em percentual, sem arredondar para cima |
| T-11 | Relatório Origem → Venda | T-01, R-03, C-13 | GG | Linha por campanha com lead, qualificado, agendado, compareceu, ganho e valor |
| T-12 | Ajuste de valor | T-01 | M | Mudança em oportunidade já reportada gera ajuste, não novo evento |
| T-13 | Reprocessamento do histórico | W-03 | M | Campo descoberto depois é extraído retroativamente de `webhook_payload` dentro do TTL |
| T-14 | Custo de mídia manual | T-11 | M | Admin registra gasto por campanha/mês; CPL e CAC só aparecem com dados suficientes |

---

## ETAPA 9 — Fase 4

| ID | Tarefa | Critério de conclusão |
|---|---|---|
| E-01 | Outros canais de atendimento | Segundo canal operando pela mesma abstração, sem alterar o domínio |
| E-02 | Sincronização de calendário | Agendamento no CRM aparece no calendário externo em < 5 min |
| E-03 | Relatórios personalizados | Usuário monta relatório com métricas existentes, sem SQL |
| E-04 | IA para resumo e sugestão | Resumo de conversa gerado sob demanda; sugestão exige confirmação humana antes de enviar |

---

## Caminhos críticos

```
S-08 → F-03 → F-06 → tudo o mais
  (isolamento: falha em silêncio se não for validado antes)

S-05 → W-13 (página-ponte) → atribuição desde o 1º cliente
  (independente de S-01: é a proteção da DEC-12)

S-01 / S-03 → quais clientes entram na camada 2 → T-03 → T-04
  (decide o alcance do rastreamento, não a existência dele)

W-03b → W-04 → W-09 → W-10 → confiabilidade do MVP
```

### Três itens que parecem adiáveis e não são

- **C-12** precisa existir na Fase 1. Evento gravado sem chave de dedupe definitiva não pode ser entregue depois sem risco de duplicar conversão.
- **C-13** precisa existir na Fase 1. Histórico de etapa não tem backfill; sem ele o relatório de funil é impossível na Fase 2.
- **F-10** precisa existir antes do schema. Backup configurado depois do primeiro cliente é backup que não existe quando precisa.
