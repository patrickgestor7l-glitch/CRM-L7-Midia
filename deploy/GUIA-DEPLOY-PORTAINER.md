# Guia de deploy no Portainer (Docker Swarm + Traefik)

Este guia é para o Patrick. Não precisa editar arquivo nenhum —
tudo é feito pela interface do Portainer e do seu provedor de domínio.

> Pré-requisitos (você já tem):
> - VPS com Portainer e Docker Swarm rodando.
> - Traefik instalado no Swarm, com HTTPS automático via Let's Encrypt.
> - Domínio `agencial7midia.com.br` sob seu controle.

---

## Passo 1 — Apontar o subdomínio para o VPS

Vamos usar **`crm.agencial7midia.com.br`**.

1. Entre no painel do seu registrador de domínio (onde você comprou
   `agencial7midia.com.br` — Registro.br, GoDaddy, etc.).
2. Vá em **DNS / Zona DNS**.
3. Crie um registro novo:
   - **Tipo:** `A`
   - **Nome / Host:** `crm`
   - **Valor / Aponta para:** o **IP público do seu VPS**
   - **TTL:** deixe o padrão (geralmente 3600).
4. Salve. Pode levar de 5 minutos a algumas horas para o DNS propagar.

Para testar se já propagou, no computador abra o terminal e rode:
```bash
ping crm.agencial7midia.com.br
```
Se aparecer o IP do seu VPS, está pronto.

---

## Passo 2 — Descobrir o nome da sua rede Traefik e do certresolver

Antes de criar a stack, precisamos de dois nomes:

**Nome da rede do Traefik:**
1. No Portainer, menu lateral → **Networks**.
2. Procure uma rede marcada como `overlay` que o Traefik usa (nomes
   comuns: `network_public`, `traefik-public`, `traefik_proxy`).
3. Anote o nome exato (letra por letra).

**Nome do certresolver:**
1. No Portainer, menu lateral → **Stacks** → clique na stack do Traefik.
2. Veja o `docker-compose.yml` dele. Procure uma linha parecida com:
   ```
   --certificatesresolvers.letsencrypt.acme...
   ```
   O nome entre `--certificatesresolvers.` e `.acme` é o nome do
   certresolver (no exemplo acima: `letsencrypt`).
3. Anote.

> Se você não achar nem a rede nem o certresolver, me manda uma captura
> de tela da aba Networks e do compose do Traefik que eu te digo quais usar.

---

## Passo 3 — Gerar os segredos do CRM

Antes de criar a stack, você precisa de 3 senhas aleatórias. Rode no
seu computador (ou em qualquer servidor Linux) os comandos abaixo e
**anote cada resultado** — você vai colar no Portainer no próximo passo.

```bash
# Senha do superusuário do Postgres
openssl rand -hex 24

# Senha da aplicação (role crm_app)
openssl rand -hex 24

# Chave mestra de criptografia (cifra os tokens do WhatsApp)
openssl rand -base64 32
```

Se você não tiver `openssl` à mão, pode usar qualquer gerador de senha
forte online, com **48 caracteres aleatórios** para as duas primeiras
e **44 caracteres base64** para a terceira.

Guarde essas 3 senhas num lugar seguro (gerenciador de senhas). Depois
do primeiro deploy elas ficam no banco — perdê-las significa precisar
reconectar tudo do zero.

---

## Passo 3B — Deixar a imagem do CRM pública no GitHub (uma vez só)

O Docker Swarm não constrói imagem: ele baixa uma pronta. A cada
atualização na branch `main`, o GitHub constrói a imagem sozinho
(aba **Actions** do repositório) e guarda em `ghcr.io`. Para o seu
servidor conseguir baixá-la sem senha, ela precisa ser pública:

1. Abra o repositório no GitHub → aba **Actions** e confirme que a
   execução mais recente do workflow **CI** terminou com o job
   **imagem** verde.
2. Na página inicial do repositório, na coluna da direita, clique em
   **Packages** → **crm-l7-midia**.
3. **Package settings** → role até **Danger Zone** → **Change
   visibility** → **Public** → confirme digitando o nome do pacote.

Se o job **imagem** falhar, me mande o texto do erro.

---

## Passo 4 — Criar a stack no Portainer

1. No Portainer, menu lateral → **Stacks** → **Add stack**.
2. **Name:** `crm-l7`
3. **Build method:** escolha **Repository**.
4. Preencha:
   - **Repository URL:** `https://github.com/patrickgestor7l-glitch/CRM-L7-Midia`
   - **Repository reference:** `refs/heads/main`
   - **Compose path:** `docker-compose.swarm.yml`
   - **Authentication:** só marque se o repo for privado (hoje é público,
     então deixe desmarcado).
5. **Environment variables** → clique em **Add an environment variable**
   e crie uma a uma as linhas abaixo:

| Nome | Valor |
|---|---|
| `CRM_HOST` | `crm.agencial7midia.com.br` |
| `BASE_URL` | `https://crm.agencial7midia.com.br` |
| `TRAEFIK_NETWORK` | `L7Midianet` *(rede do Traefik da L7, confirmada no Passo 2)* |
| `TRAEFIK_CERTRESOLVER` | `letsencryptresolver` *(confirmado no Passo 2)* |
| `POSTGRES_PASSWORD` | *(a 1ª senha gerada no Passo 3)* |
| `CRM_APP_PASSWORD` | *(a 2ª senha gerada no Passo 3)* |
| `MASTER_KEY_BASE64` | *(a 3ª chave gerada no Passo 3)* |
| `NOME_EMPRESA` | `L7 Mídia` |
| `ADMIN_NOME` | `Patrick` |
| `ADMIN_EMAIL` | *(seu e-mail de login no CRM)* |
| `ADMIN_SENHA` | *(a senha que você vai usar para entrar no CRM)* |
| `UAZAPI_SERVER_URL` | *(deixe em branco por enquanto — preenche quando conectar o WhatsApp)* |
| `UAZAPI_ADMIN_TOKEN` | *(idem — em branco por enquanto)* |

6. Clique em **Deploy the stack**.

O Portainer vai baixar a imagem pronta do CRM (publicada pelo GitHub no
Passo 3B) e subir os dois containers (banco + aplicação). O primeiro
deploy leva alguns minutos.

---

## Passo 5 — Confirmar que está no ar

1. Abra no navegador: **https://crm.agencial7midia.com.br**
2. Deve aparecer a tela de login do CRM, com HTTPS (cadeado verde).
3. Entre com o e-mail e a senha de admin que você definiu no Passo 4.

Se der erro de certificado, espere 2 minutos (o Traefik demora um
pouco para pedir o certificado na primeira vez) e tente de novo.

Se aparecer `502 Bad Gateway`:
1. No Portainer → **Stacks** → `crm-l7` → container `app` → **Logs**.
2. Me manda as últimas 30 linhas que eu te digo o que está pegando.

---

## Passo 6 — Atualizações futuras

Toda vez que o código no GitHub for atualizado, você atualiza o CRM
assim:

1. Portainer → **Stacks** → `crm-l7` → **Editor**.
2. Clique em **Pull and redeploy**.
3. Marque **Re-pull image** e confirme.

Antes, espere o job **imagem** da aba **Actions** do GitHub ficar verde
(é ele que gera a versão nova). O Portainer então baixa a imagem nova e
substitui o container antigo pelo novo. O banco de dados não é tocado
— os dados permanecem.

---

## Passo 7 — Conectar o WhatsApp (Evolution API, a que você já tem)

O CRM suporta três provedores de WhatsApp, à escolha por variável da stack:
**Evolution API** (uso atual — a que já roda no seu Portainer), **Evolution Go**
e **Uazapi** (guardada para o futuro). Instâncias já conectadas não mudam se
você trocar o provedor depois.

**O que você precisa ter:**
1. A **Evolution API** no ar com HTTPS. No seu caso:
   `https://atendente.agencial7midia.com.br`.
2. A **chave global** dela: na stack `evolution`, a variável
   `AUTHENTICATION_API_KEY`.

**O CRM cria uma instância própria** (o nome começa com `crm-`) e não mexe nas
instâncias que você já usa para outras coisas.

**Passo a passo:**
1. Portainer → **Stacks** → `crm-l7` → **Editor** → **Environment variables**.
2. Preencha:

| Nome | Valor |
|---|---|
| `EVOLUTION_API_SERVER_URL` | `https://atendente.agencial7midia.com.br` (sem barra no final) |
| `EVOLUTION_API_KEY` | o valor de `AUTHENTICATION_API_KEY` da stack `evolution` |
| `WHATSAPP_PROVEDOR` | `evolution_api` |

3. Clique em **Update the stack** (marque **Re-pull image**) e espere o `app`
   voltar a verde.
4. No CRM, entre como administrador → **Configurações** → conecte o WhatsApp.
   Vai aparecer um QR code: no celular, WhatsApp → **Aparelhos conectados** →
   **Conectar um aparelho** → leia o QR. Se o QR não aparecer na hora, clique em
   gerar novo QR.
5. Quando o status ficar **Conectado**, mande uma mensagem de outro número para
   o WhatsApp conectado: ela deve aparecer na caixa de entrada. Responda pelo
   CRM e confirme que chega no celular de quem escreveu.

> **Cuidado:** a chave global da Evolution API controla *todas* as instâncias do
> servidor (inclusive as do n8n). Ela fica só no servidor do CRM — nunca no
> navegador — mas trate-a como senha.

**Para usar outro provedor no futuro:** preencha as variáveis dele (veja
`.env.example`), troque `WHATSAPP_PROVEDOR`, atualize a stack e desconecte/conecte
de novo no CRM. As variáveis dos outros provedores podem ficar preenchidas —
só vale o escolhido em `WHATSAPP_PROVEDOR`.

---

## Depois do deploy

Com o CRM no ar e acessível em HTTPS público, você pode:
- Conectar o WhatsApp real (Passo 7 abaixo; usa a Evolution API que você já tem).
- Começar a cadastrar clientes de verdade.
- Me chamar para seguir com o próximo item do backlog
  (atividades e "próxima ação" por oportunidade — C-08 a C-10).
