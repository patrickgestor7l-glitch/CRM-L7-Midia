# CRM L7 — guia para quem (ou o que) abrir este repositório

Este arquivo é o ponto de entrada. Leia-o antes de tocar em qualquer código.
Ele existe porque o desenvolvimento começou em sessões de chat (Claude.ai) e
migrou para o Claude Code — este arquivo é a ponte: consolida onde o projeto
está, as decisões já tomadas e as restrições que não podem ser quebradas.

## O que é este projeto

CRM de vendas conversacionais via WhatsApp, construído pela L7 Mídia
(agência de marketing digital) para **uso próprio e para revenda aos
clientes da agência** (clínicas estéticas, negócios locais, vendedores de
infoproduto). Não é um projeto de estudo — é um produto que vai rodar em
produção com dados e clientes reais do dono da agência.

Dono do produto: Patrick (não-técnico em código; acompanha e aprova por
decisão, não por linha de código). Trata qualquer trabalho aqui como
deliverable de produção — sem gambiarra, sem "depois eu arrumo".

## Onde paramos (19/10/2026)

- **Núcleo funcional completo**: caixa de entrada, Kanban, contatos,
  oportunidades, histórico, tudo gravando em PostgreSQL real com RLS
  (isolamento por empresa garantido pelo banco, não pela aplicação).
- **Três provedores de WhatsApp, à escolha (10/12/2026):** Evolution API v2
  (uso atual — já roda no Portainer do Patrick em
  `atendente.agencial7midia.com.br`), Evolution Go e Uazapi (mantida pronta, em
  segundo plano). Escolha por `WHATSAPP_PROVEDOR` (`evolution_api` |
  `evolution_go` | `uazapi`); cada instância guarda o próprio `provedor` no
  banco. Código: `server/servicos/provedores.ts` (despacho),
  `server/integracao/evolution-api/` e `evolution-go/` (cliente + tradutor de
  webhook para o formato interno). **Evolution API e Evolution Go foram
  testadas só com mock baseado no código-fonte delas — nunca contra uma
  instância real.** Atenção: Evolution API ≠ Evolution Go (produtos e APIs
  diferentes). A Evolution API autentica o webhook por cabeçalho `x-crm-token`
  (configurado na criação da instância), não pelo corpo.
- **Primeiro teste REAL com a Evolution API deu certo (10/12/2026):** Patrick
  conectou o número dele, recebeu mensagem de texto de outro número, o lead e o
  contato foram criados. Envio pelo CRM ainda não confirmado por ele.
- **WhatsApp real (envio E recebimento) está implementado e testado** —
  não é só o self-service de conectar/desconectar: a mensagem que o
  atendente manda pela caixa de entrada **sai de verdade** pelo WhatsApp
  quando o canal está conectado, e a resposta do lead **chega de verdade**
  via webhook. Ver `docs/10-GUIA-WHATSAPP-REAL-E-DEPLOY.md` (se não existir
  aqui, está nos documentos do projeto no Claude.ai) para o passo a passo
  de deploy e conexão.
- **Permissões por papel (F-05) implementadas**: admin/supervisor têm
  acesso total; atendente é restrito (não edita contato, não vê/altera
  financeiro, não marca ganho/perda, só edita as próprias
  oportunidades/conversas). Aplicado no backend (rotas) e refletido no
  frontend (`PermissoesDTO`).
- **Identidade visual L7 aplicada (09/12/2026)**: paleta azul/marinho,
  barra lateral com marca e ícones, cartões com selo de status, balão de
  saída no verde do WhatsApp, fonte Inter auto-hospedada. O sistema
  visual vive quase todo em `web/src/estilos.css` — os nomes de classe
  foram preservados, então restyle se faz lá, sem mexer nas telas. **A
  hachura que marca o que é simulado é trava de honestidade do produto:
  não remova.** Proposta aprovada pelo Patrick antes de aplicar.
- **275 testes de integração contra Postgres real, 0 falhas; 103
  unitários; 12/12 no e2e.** Rode `npm run verificar` antes de
  considerar qualquer entrega terminada. Dois bugs que faziam a
  verificação mentir já foram corrigidos (09/12/2026): o `spawn` do
  `test:integracao` quebrava no Windows em `C:\Program Files\...` e a
  suíte inteira não rodava; e um passo do e2e procurava um rótulo que
  tinha sido renomeado. Se a contagem cair, pare e investigue — e
  desconfie de suíte que "passa" rápido demais.
- **Código publicado em
  `github.com/patrickgestor7l-glitch/CRM-L7-Midia`, branch `main`.** Ainda
  **não está em deploy em produção** — roda só localmente (`npm run demo`).
  A stack para Docker Swarm + Traefik já está pronta em
  `docker-compose.swarm.yml`, com labels do Traefik, redirect HTTP→HTTPS e
  rede externa parametrizada. O passo a passo para o Patrick subir pelo
  Portainer está em `deploy/GUIA-DEPLOY-PORTAINER.md`. O
  `docker-compose.yml` original foi mantido no formato *standalone* para
  rodar com Docker local em desenvolvimento. Falta o Patrick executar o
  guia (criar o DNS do subdomínio `crm.agencial7midia.com.br` e a stack no
  Portainer).
- **CI configurado em `.github/workflows/ci.yml` (10/12/2026), ainda não
  verificado rodando no GitHub.** Roda typecheck + testes e, na `main`,
  publica a imagem em `ghcr.io/patrickgestor7l-glitch/crm-l7-midia`. A stack
  Swarm usa essa imagem (Swarm não faz `build:`). Traefik da L7: rede
  `L7Midianet`, certresolver `letsencryptresolver`.

### Pendências de maior prioridade, nesta ordem
0. **Lote de 10/12/2026 implementado, aguardando deploy e teste real do
   Patrick:** QR que se renova sozinho (rota `GET /api/whatsapp/qrcode`);
   mídia recebida e enviada (imagem, áudio, vídeo, documento, áudio gravado no
   navegador); foto de perfil; histórico de etapa/ganho/perda dentro da conversa;
   selo de ganho/perdido/"já é cliente"; "Marcar como lida" (`conversa.lida_em`);
   tiques no padrão do WhatsApp; sem hachura no campo quando o canal é real.
   **Mídia e foto só pela Evolution API** (Uazapi/Evolution Go mostram o aviso
   "abra no celular"). Testado só com mock da Evolution API.
   **Decisão do Patrick: o CRM NÃO guarda arquivos de mídia na VPS.** Guarda
   metadados + referência (`mensagem.midia_ref`) + miniatura do WhatsApp (≤64 KB)
   e busca o arquivo na hora (`/chat/getBase64FromMediaMessage`), com cópia
   temporária de 24 h e teto de 512 MB (`server/lib/cache-temporario.ts`,
   `MIDIA_CACHE_DIR`). Arquivo enviado fica em `mensagem_anexo_envio` só até sair.
   Foto de perfil: só o endereço em `contato_foto`. Não reverter essa decisão
   sem falar com ele. Limite: arquivo antigo pode sumir do WhatsApp (a tela
   mostra miniatura + aviso; a Evolution tenta pedir de novo ao celular).
   **Mídia confirmada pelo Patrick em produção (09/12/2026)**: foto recebida e
   enviada aparecem. Depois disso: foto abre num visualizador no estilo do
   WhatsApp Web (setas + miniaturas), e o balão com foto não é mais coberto
   pela mensagem seguinte.
   **Contatos (09/12/2026, aguardando deploy):** apagar (um ou vários — leva
   conversas, mensagens e oportunidades; no log fica só "excluído", sem dado
   pessoal), seleção em massa, mover para etapa do funil (quem não tem
   oportunidade em aberto ganha uma), exportar e importar CSV (`;` + BOM para
   o Excel; telefone que já existe não é alterado). Só admin/supervisor.
   Rotas `POST /api/contatos/{excluir,mover-etapa,exportar,importar}`.
   **Vários funis (09/12/2026, aguardando deploy):** criar, renomear e apagar
   funis; criar, renomear, reordenar e apagar etapas (aba de funis + "Editar
   funil" na tela Funil; só admin/supervisor). Um funil é o **principal**: lead
   novo do WhatsApp entra na 1ª etapa dele; o principal não pode ser apagado.
   Apagar etapa/funil com lead pede para onde os leads vão (etapa: só os em
   aberto; funil: todos). Funil/etapa apagados ficam no banco com
   `excluido_em`/`excluida_em` (migração 0007) porque o histórico de etapa
   aponta para eles. Escolher etapa de outro funil muda a oportunidade de funil.
   Rotas `/api/funis`, `/api/funis/:id/{etapas,ordem,excluir}`, `/api/etapas/:id`,
   `GET /api/kanban?funil=`.
1. Patrick executar `deploy/GUIA-DEPLOY-PORTAINER.md` (ação dele, não do
   código): criar o DNS do subdomínio e a stack no Portainer, confirmar
   que o CRM responde em https://crm.agencial7midia.com.br.
2. ~~C-08 a C-10~~ — **feito (09/12/2026, aguardando deploy)**: atividades
   (retorno, ligação, consulta, reunião, visita, proposta, tarefa) por contato,
   ligadas à oportunidade em aberto; seção "Próxima ação" no painel da conversa
   e na página do contato; tela **Agenda** (atrasadas / hoje / próximos dias /
   concluídas, minhas ou da equipe) com contador no menu; selo no cartão do
   funil ("Sem próxima ação", "Atrasada" ou a data). "Atrasada" é calculada na
   consulta, nunca gravada (RN-ATIV-03); "não compareceu" é situação própria do
   agendamento (RN-ATIV-04); ao concluir, oferece agendar a próxima (RN-ATIV-01).
   Atendente cria só para si e só mexe nas próprias. Migração 0008, rotas
   `/api/atividades`, `/api/atividades/resumo`, `/api/atividades/:id{,/excluir}`.
   **Respostas rápidas (I-09, 09/12/2026, aguardando deploy):** mensagens
   prontas da empresa, inseridas digitando `/atalho` na caixa (ou pelo botão ⚡),
   com variáveis `{{nome}}`, `{{primeiro_nome}}`, `{{atendente}}`, `{{empresa}}`,
   `{{saudacao}}` trocadas na tela (`server/compartilhado/variaveis.ts`).
   Cadastro em Configurações, só admin/supervisor. Só texto (sem arquivo).
   Migração 0009, rotas `/api/respostas-rapidas{,/:id,/:id/excluir}`.
   **Notificações e app instalável (09/12/2026, aguardando deploy):** som (gerado
   na hora, sem arquivo) e aviso do sistema quando chega mensagem nova (atendente:
   só as dele ou sem dono) ou vence atividade; título da aba com o nº de não
   respondidas. Preferência por aparelho (localStorage), no botão de sino do topo
   (que no celular também tem "Sair da conta"). PWA: `web/public/manifest.webmanifest`,
   ícones e `sw.js` — o service worker **não guarda cache de nada** (só instalar
   e mostrar aviso), para nunca mostrar dado velho nem deixar dado no aparelho.
   **Etiquetas e campos personalizados do contato (C-06, 09/12/2026, aguardando
   deploy):** etiquetas com cor (todos põem/tiram; criar/renomear/apagar só
   admin/supervisor), filtro em Contatos e no Funil, etiquetar em massa, chips na
   caixa e no cartão. Campos nos 6 tipos do MVP (texto, número, moeda, data,
   lista, sim/não), validados em `server/compartilhado/campos.ts`; preencher é
   editar contato (atendente só vê, F-05). Tipo do campo não muda depois de
   criado; tirar opção da lista limpa quem a tinha. Exportação CSV ganha colunas
   "Etiquetas" e uma por campo. Migração 0010; rotas `/api/etiquetas`,
   `/api/campos`, `/api/contatos/:id/{etiquetas,campos}`, `/api/contatos/etiquetar`,
   filtros `?etiqueta=` em `/api/contatos` e `/api/kanban`.
   **Origem do lead e painel de Resultados (09/12/2026, aguardando deploy):**
   `contato.fonte` ("De onde veio", preenchido pela equipe; ≠ `contato.origem`,
   que é técnico). Origem exibida = função SQL `origem_do_lead()`: anúncio
   identificado na 1ª mensagem (tabela `atribuicao`, só com identificador real —
   RN-TRACK-02) > `fonte` > canal de entrada. O título do anúncio também é lido
   de `externalAdReply.title` (formato **hipotético**: nunca visto num anúncio
   real; confirmar no primeiro lead de anúncio). `oportunidade.encerrada_em`
   gravada por gatilho. Tela **Resultados** (só admin/supervisor): leads,
   vendas, conversão, ticket, 1ª resposta (mediana), por origem, por
   responsável, funil agora, motivos de perda. Migração 0011, rota
   `GET /api/resultados?de&ate&funil`.
   **Distribuição automática de leads (09/12/2026, aguardando deploy):** rodízio
   entre **todos** os marcados para receber (decisão do Patrick: com o CRM
   aberto ou não). `usuario.recebe_leads` (padrão: atendentes sim, admin/
   supervisão não), tabela `distribuicao_leads` (ligada/desligada + último que
   recebeu; desligada por padrão). Só lead novo do WhatsApp sem responsável;
   contato que já tem atendente continua com ele. Configura em Configurações
   (admin/supervisor). Migração 0012, rotas `/api/distribuicao{,/usuarios/:id}`.
   **Iniciar conversa com número novo (09/12/2026, aguardando deploy):** botão
   "+ Nova" na caixa (`POST /api/conversas/nova`); "Iniciar conversa" no contato
   e "Novo lead" também. Com número conectado, a conversa nasce nele e o envio é
   real; sem número, fica no simulador. Conversa antiga do simulador migra para o
   número real (mensagens antigas seguem `simulada`). Quem inicia vira
   responsável. A resposta que chega com JID sem o nono dígito cai na mesma
   conversa (ingestão casa pelo contato). Testado só com mock da Evolution API.
   **Mensagem agendada e envio em massa (09/12/2026, aguardando deploy):**
   tabela `envio_programado` (+ `campanha`); worker `iniciarWorkerProgramados`
   (sempre ligado) transforma o que venceu em mensagem comum via
   `registrarMensagem` — nada sai por fora da outbox. **Ritmo do envio em massa:
   decisão do Patrick, máx. 10/min com intervalo aleatório** (horários nascem
   4–8 s espaçados e `programado_reivindicar` recusa >10 em 60 s ou <4 s entre
   envios). Opt-out fica de fora. Sem WhatsApp conectado numa empresa real, nada
   sai e nada vira simulado: espera 5 min e tenta de novo. Agendar: ícone de
   relógio na conversa (qualquer um; atendente cancela só as suas). Envio em
   massa: Contatos → selecionados → "Enviar mensagem" (admin/supervisor);
   acompanhar/parar em Configurações. Variáveis com saudação no fuso da empresa.
   Migração 0014; rotas `/api/conversas/:id/{agendar,agendadas}`,
   `/api/agendadas/:id/cancelar`, `/api/campanhas{,/:id/cancelar}`.
3. ~~C-12~~ — **feito, com entrega ao Meta (09/12/2026, aguardando deploy e
   teste real):** venda ganha grava `evento_conversao` por gatilho (dedupe
   empresa+oportunidade+tipo+sequência; reabrir/ganhar de novo não duplica). Se a
   empresa ligou "Avisar vendas ao Meta" (Configurações, admin), uma
   `entrega_conversao` vai ao Meta pela Conversions API: `Purchase`,
   `action_source: "chat"`, telefone/nome/id em SHA-256, `event_id` = id do
   evento (reenvio não duplica). **Não** é o caminho `business_messaging` com
   `ctwa_clid` (esse exige Cloud API oficial, DEC-12 camada 2). Token cifrado
   (DEC-20), nunca volta à tela; worker `iniciarWorkerConversoes` só liga com a
   chave mestra. Falha 4xx = definitiva com motivo; 5xx/rede = novas tentativas.
   Ao ligar, manda as vendas dos últimos 7 dias (o Meta recusa mais antigas).
   Versão da Graph API em `META_PADRAO` (v25.0). Testado só com Meta falso
   (mock); confirmar com "Enviar teste" no Gerenciador de Eventos. Ajuste de
   valor depois de enviado (RN-EVT-06) ainda não existe. Migração 0015, rotas
   `/api/integracoes/meta{,/excluir,/teste,/entregas/:id/reenviar}`.
   **Eventos do Meta por etapa do funil (09/12/2026, aguardando deploy):**
   adaptado do `meta-capi` do sistema antigo do Patrick (repo
   `vivid-revenue-view`), onde os eventos eram fixos no código. Aqui viram
   cadastro (`regra_evento_meta`, Configurações, admin): nome do evento (padrão
   ou personalizado), gatilho (chegar numa etapa — **ou numa mais adiante do
   mesmo funil**, como o `max_stage_rank` antigo —, ganho ou perdido) e valor
   (nenhum, fixo ou da oportunidade). Uma vez por oportunidade e regra (gatilho
   `disparar_regras_meta`), mesma fila/entrega da venda. "Purchase" é reservado
   (a venda já vai sozinha). Regra apagada fica com `excluida_em`. Migração 0016
   (troca a chave única da venda por índice parcial); rotas
   `/api/integracoes/meta/regras{,/:id,/:id/excluir}`.
   **Painel da agência e logins (10/12/2026, aguardando deploy):** cada cliente
   da L7 é uma empresa (isolada pelo RLS de sempre). Operador da plataforma =
   tabela `operador_plataforma` (sem privilégio para `crm_app`); o `ADMIN_EMAIL`
   da stack vira operador no boot (`scripts/criar-empresa.ts`). Tela **Clientes**
   (só operador): cadastrar cliente (empresa + admin + funil padrão), bloquear/
   liberar (bloqueado não entra e as sessões caem; nada é apagado) e **Acessar**
   (decisão do Patrick: a agência entra no CRM do cliente, com registro e aviso
   visível ao cliente). O acesso usa um usuário oculto "Suporte <agência>"
   (`usuario.suporte`) da própria empresa do cliente, sessão de 2 h ligada a
   `acesso_suporte`; a sessão da agência fica no cookie `crm_agencia` até
   "Voltar ao painel". **Equipe** em Configurações (só papel admin; decisão do
   Patrick: o admin do cliente e a agência cuidam dos logins): criar login,
   mudar papel, desativar, trocar senha (derruba as sessões da pessoa); sempre
   sobra 1 admin. Senha só pelas funções `plataforma_criar_empresa`/
   `equipe_definir_credencial` (SECURITY DEFINER). Migração 0017; rotas
   `/api/plataforma/{clientes,clientes/:id/{bloquear,acessar},voltar}`,
   `/api/equipe{,/:id,/:id/senha}`. Demo: `agencia@l7.demo`.
   **Excluir cliente, marca do cliente, modo escuro e painel de anúncios
   (10/12/2026, aguardando deploy):** Clientes → Bloquear → **Excluir** (digitar
   o nome; apaga a empresa e tudo dela, de qualquer tabela com `empresa_id`; fica
   só nome/data/quem em `empresa_excluida`; a instância no servidor do WhatsApp
   NÃO é apagada). Configurações → **Aparência**: modo claro/escuro/igual ao
   aparelho (por aparelho, `localStorage crm:tema`, CSS `[data-tema='escuro']`
   no fim de `estilos.css`) e, para admin, nome exibido, subtítulo, cor e logo
   (`empresa_marca`, logo ≤300 KB no banco, servido em `/api/marca/logo`; SVG com
   script é recusado). Tela **Anúncios** (admin/supervisor): lê a Marketing API do
   Meta na hora (`/insights`, nada guardado, 10 min em memória) e cruza com o CRM
   (leads com origem "Anúncio:" e vendas deles → custo por lead e retorno em
   vendas). Conexão em Configurações → Anúncios do Meta (conta + token
   `ads_read`, ou reaproveita o token de "Avisar vendas"). **Testado só com Meta
   falso (mock)** — o formato real das ações (`messaging_conversation_started_7d`
   etc.) precisa ser confirmado na conta do Patrick. Migração 0018; rotas
   `/api/plataforma/clientes/:id/excluir`, `/api/marca{,/logo}`,
   `/api/integracoes/meta-anuncios{,/excluir}`, `GET /api/anuncios?de&ate`.
   **Painel de anúncios em duas visões (10/12/2026, aguardando deploy):**
   decisão do Patrick: o cliente vê um **relatório enxuto e positivo** (investido,
   conversas/leads, custo por resultado, cliques, CTR, CPM, CPC, alcance,
   seguidores, visitas ao perfil, vídeos reproduzidos, campanhas sem "selos" de
   crítica, melhores criativos) — sem comparação com o período anterior nem
   leituras de alerta. A **análise completa** (variações ▲▼, leituras, frequência,
   do anúncio à venda, público, plataformas) só para a agência (acesso de suporte
   ou operador), com o botão "Como o cliente vê" (`?como=cliente`). Quem decide a
   visão é o servidor (`visao` no DTO): para o cliente, `anterior`, `publico` e
   `plataformas` nem saem do servidor, e `?como=agencia` não tem efeito.
   **Melhores criativos:** até 8 anúncios (menor custo por resultado; sem
   resultado, maior CTR), com imagem e **vídeo tocando na tela** (`source` do
   vídeo no Graph). Só URLs `https` de `fbcdn.net`/`cdninstagram.com` passam
   (CSP: `img-src`/`media-src` liberam só esses CDNs); se o Meta não liberar o
   arquivo do vídeo, aparece "Assistir na publicação". **Seguidores e visitas ao
   perfil** são lidos por nome de ação que **ainda não foi visto numa conta real**
   (`/follow/`, `/profile_visit/`); sem o dado, o cartão some (nunca mostra 0
   inventado). Tudo testado só com Meta falso (mock).
   **Vídeo dos criativos e relatório semanal (10/12/2026, aguardando deploy):**
   no Patrick as prévias aparecem, mas o vídeo não tocava (o Meta não libera o
   arquivo). Agora, sem o arquivo, o visualizador abre a **prévia oficial do
   anúncio** (`/{anúncio}/previews`, formato Instagram e, se recusar, feed do
   Facebook): iframe de `www.facebook.com/ads/api/preview_iframe.php`, único
   endereço aceito (`urlPrevia`; CSP `frame-src https://www.facebook.com`).
   **Relatório semanal** (botão em Anúncios, **só a agência**): últimos 7 dias
   completos no fuso da empresa, no formato que a L7 manda ("Olá pessoal, segue
   nosso relatório…", `server/servicos/relatorio-anuncios.ts`); texto editável,
   "Copiar" e "Enviar no grupo". **Decisão do Patrick: sai do número de WhatsApp
   da AGÊNCIA** (instância conectada no CRM da L7; a empresa da agência vem do
   cookie `crm_agencia` dentro do cliente, nunca do corpo). Grupo por cliente em
   `relatorio_anuncios_grupo` (só o `…@g.us`), escolhido na lista de grupos do
   número da agência (`/group/fetchAllGroups`, só Evolution API) ou colado.
   Linha sem dado não aparece. Leads = leads de formulário do Meta; sem eles, os
   leads de anúncio do CRM. "Custo por visita" usa só o investimento das
   campanhas que trouxeram visitas sem conversa/lead ("Campanha de Descoberta").
   Prévia do vídeo, grupos e envio **testados só com mock**. Migração 0021; rotas
   `GET /api/anuncios/relatorio{,/grupos}`, `POST /api/anuncios/relatorio/{grupo,enviar}`.
   **Automações de mensagem (10/12/2026, aguardando deploy):** tela
   **Automações** (admin/supervisor). Cinco tipos, todos opcionais, criados
   DESLIGADOS e 100% editáveis (decisão do Patrick: nada engessado): lembrete de
   agendamento (tempos antes da atividade, tipos de atividade, leitura da
   resposta "confirmar"/"remarcar" → confirma a atividade + nota interna +
   resposta opcional), follow-up (sequência de até 10 mensagens contadas da
   última mensagem da equipe; filtros por etapa e etiqueta; para se o lead
   responder, a equipe mandar outra, ganhar/perder, mudar de etapa — opcional —
   ou ganhar etiqueta proibida), fora do horário (expediente por dia + intervalo
   sem repetir), boas-vindas (1ª mensagem do contato) e pós-venda (venda ganha
   ou etapa; `{{link_avaliacao}}` do Google). Janela de dias/horários de envio.
   Ao ligar, vale só dali em diante (`ativada_em`). Editar refaz o que ainda não
   saiu; desligar/apagar cancela o pendente. As condições de parada são
   conferidas no ciclo (30 s) **e de novo na hora do envio**
   (`conferirAntesDeEnviar`). Tudo sai pela fila `envio_programado` → outbox
   (mesmas travas de honestidade); mensagem fica com `mensagem.automacao_id` e
   aparece como "Automação · nome". Opt-out do contato é respeitado. Transcrição
   de áudio ficou de fora (decisão do Patrick). Migração 0019; rotas
   `/api/automacoes{,/:id,/:id/ligar,/:id/excluir,/:id/execucoes}`.
   **Google Agenda (10/12/2026, aguardando configuração e teste real):** cada
   pessoa conecta a própria conta (Configurações e fim da tela Agenda); as
   atividades em que é responsável viram eventos na agenda principal dela (só
   CRM → Google; mudou/cancelou/apagou/trocou de responsável, atualiza lá;
   worker a cada 60 s). Refresh token cifrado (DEC-20). O retorno do Google
   chega sem cookie (SameSite=Strict): quem conectou vem de um código de uso
   único (`google_oauth_consumir_estado`, 15 min), e a página de retorno NÃO
   pode ter CSP `sandbox` (senão o cookie não volta). Só aparece com
   `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` + `BASE_URL`. **Testado só com
   Google falso (mock).** Migração 0020; rotas
   `/api/google-agenda{,/conectar,/desconectar,/retorno}`.
   **Tela de login nova (10/12/2026, aguardando deploy):** visual da L7 Mídia
   (cartão escuro, botão ciano) com fundo animado em WebGL
   (`web/src/componentes/fundo-animado.tsx`, adaptado do "Velaris" sem
   Tailwind/shadcn — o projeto segue com CSS puro em `estilos.css`). Quadro
   parado para quem pede menos movimento; sem WebGL, gradiente de CSS.
   "Lembrar de mim" desmarcado = cookie sem validade (`lembrar` em
   `POST /api/sessao`). "Esqueci minha senha" só orienta a pedir ao admin
   (Equipe → Trocar senha): **não existe recuperação por e-mail**.
4. CI rodando a suíte de integração a cada commit.
5. Mídia pela Uazapi e pela Evolution Go (hoje só pela Evolution API).
6. ~~Iniciar conversa "do zero"~~ — feito (ver acima), falta teste real.

A lista completa e detalhada de tarefas, com IDs e critérios de aceite,
está em `docs/especificacao/BACKLOG.md`. **Esse arquivo tem entradas
desatualizadas** sobre F-05 e sobre o envio/recebimento real do WhatsApp
(foram escritas antes dessas duas coisas ficarem prontas) — confie neste
CLAUDE.md para o estado atual, não nos checkmarks antigos do backlog.

## Documentação de referência (leia antes de decisões grandes)

- `docs/especificacao/PRD.md` — requisitos de produto, regras de negócio
  (RN-*), matriz de permissões.
- `docs/especificacao/ARQUITETURA.md` — desenho técnico, decisões de
  arquitetura (DEC-*).
- `docs/especificacao/DECISOES-TOMADAS.md` — decisões já fechadas; não
  reabrir sem motivo novo.
- `docs/especificacao/BACKLOG.md` — backlog com IDs e esforço estimado
  (ver aviso de desatualização acima).
- `docs/especificacao/MVP.md`, `RESULTADOS-PROVA-TECNICA.md` — histórico.
- `README.md` — como rodar localmente, logins de demonstração.

## Restrições que não podem ser quebradas (valem para qualquer sessão)

Essas vieram de instruções explícitas do Patrick ao longo do projeto.
Prevalecem sobre qualquer conveniência de implementação:

- **Não reconstruir a interface nem alterar funcionalidades existentes
  sem necessidade** — mudanças cirúrgicas, não refatorações por estética.
- **Tokens e credenciais ficam exclusivamente no backend.** Nunca no
  frontend, nunca em log, nunca em mensagem de erro.
- **Não confiar em identificação de empresa declarada livremente no
  payload** — isolamento é sempre via RLS/contexto de sessão, nunca via
  campo que o cliente manda.
- **Nenhuma alteração remota numa instância real da Uazapi (ou qualquer
  integração externa) sem autorização explícita do Patrick, passo a
  passo.** Ações que mudam estado fora deste repositório (chamar a API da
  Uazapi com token real, alterar config de produção, etc.) são
  apresentadas como comando para o Patrick executar/autorizar — nunca
  disparadas sozinhas, mesmo que a sessão tenha o token em mãos.
  **Mock não conta como conexão real.** Nunca reportar uma integração como
  "funcionando de verdade" se só foi testada com servidor mock.
- **Não commitar segredo nenhum** (`.env`, tokens reais, chaves). Verifique
  `git status`/`git diff --cached` antes de qualquer commit.
- **Patrick não lê código.** Toda explicação técnica para ele vai em
  linguagem simples, com passo a passo de interface (GitHub web UI,
  Portainer) quando a ação é dele — nunca "edite esta linha do arquivo X".

## Como trabalhar neste repo

### Stack e convenções
- Node.js 22+, TypeScript executado direto via `--experimental-strip-types`
  (sem build step no backend). **Isso proíbe**: parâmetros de construtor
  com modificador de acesso (`constructor(private x: T)`) e `enum` —
  nenhum dos dois é aceito pelo strip-types. Use union types literais em
  vez de enum, e atribuição explícita em vez de parameter properties.
- Frontend: React 18 + Vite 5, em `web/`.
- Banco: PostgreSQL 17. Em dev, embutido (`embedded-postgres`, sem Docker
  precisar estar instalado). Isolamento multiempresa via **RLS forçado**
  (`FORCE ROW LEVEL SECURITY`) em todas as tabelas com dado de empresa —
  nunca confie em `WHERE empresa_id = ...` na aplicação como única
  barreira.
- Dois roles de banco: `crm_owner` (NOLOGIN, BYPASSRLS, dono das tabelas)
  e `crm_app` (LOGIN, sem BYPASSRLS — é com quem a aplicação conecta).
  Login e troca de instância WhatsApp passam por funções
  `SECURITY DEFINER` com `search_path` fixo.
- Credenciais (tokens de instância WhatsApp) ficam cifradas no banco
  (AES-256-GCM, chave mestra fora do banco) — ver `server/lib/crypto.ts`.
- Mensagem simulada vs. enviada de verdade é decidido **só pelo estado do
  canal no banco**, nunca por um campo que o cliente manda — e há um
  `CHECK` no Postgres (`interface_real_tem_envio`) que impede fisicamente
  uma mensagem se passar por enviada sem ter passado pela outbox. Não
  remova nem contorne esse tipo de trava de honestidade.

### Comandos
```
npm install              # uma vez
npm run demo             # roda local, Postgres embutido, dados de demo
npm run demo:reset       # idem, zerando os dados
npm run typecheck        # tsc --noEmit (backend + frontend)
npm run test:unit        # testes unitários
npm run test:integracao  # 275 testes contra Postgres real — rode sempre
npm run test:e2e         # roteiro no Chromium
npm run verificar        # typecheck + test + e2e — rode antes de entregar
```

### Antes de qualquer entrega
1. `npm run typecheck` limpo.
2. `npm run test:integracao` verde (275 testes hoje — se você adicionar
   funcionalidade, adicione teste; se o número cair, pare e investigue).
3. Se mudou frontend: `npx vite build web --emptyOutDir` sem erro.
4. Revisar `git diff` antes de commitar — nenhum `.env`, nenhum token.
5. Reportar ao Patrick em linguagem simples: o que mudou, o que ele
   precisa fazer (se algo), o que ainda falta.
