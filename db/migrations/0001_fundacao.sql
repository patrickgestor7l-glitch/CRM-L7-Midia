-- ============================================================================
-- 0001 — Fundação multiempresa
--
-- Executada como crm_owner (via SET ROLE pelo runner). Todo objeto criado aqui
-- pertence a crm_owner. A aplicação conecta como crm_app, que:
--   - não é dona de nenhuma tabela;
--   - não tem BYPASSRLS nem SUPERUSER;
--   - não é membro de crm_owner.
-- Essas três condições são verificadas por teste contra o banco
-- (test/integracao/isolamento.test.ts).
-- ============================================================================

-- Contexto de tenant da transação corrente. NULL quando não definido.
-- STABLE + sem default: sem contexto, nenhuma política casa e a consulta
-- devolve zero linhas (RN-SEC-10).
CREATE FUNCTION tenant_atual() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.empresa_id', true), '')::uuid $$;

CREATE FUNCTION usuario_atual() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.usuario_id', true), '')::uuid $$;

CREATE FUNCTION tocar_atualizado_em() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW.atualizado_em := now();
  RETURN NEW;
END $$;

-- ─────────────────────────── Empresa e usuários ───────────────────────────

CREATE TABLE empresa (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nome           text NOT NULL CHECK (length(trim(nome)) > 0),
  timezone       text NOT NULL DEFAULT 'America/Sao_Paulo',      -- DEC-18
  modo_demo      boolean NOT NULL DEFAULT false,
  criado_em      timestamptz NOT NULL DEFAULT now(),
  atualizado_em  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE usuario (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id     uuid NOT NULL REFERENCES empresa(id),
  nome           text NOT NULL CHECK (length(trim(nome)) > 0),
  email          text NOT NULL,
  papel          text NOT NULL CHECK (papel IN ('admin', 'supervisor', 'atendente')),
  ativo          boolean NOT NULL DEFAULT true,
  criado_em      timestamptz NOT NULL DEFAULT now(),
  atualizado_em  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id)
);

-- Credenciais e sessões ficam FORA do alcance da aplicação: sem RLS, sem
-- nenhum privilégio para crm_app. O acesso é exclusivamente pelas funções
-- auth_* abaixo (SECURITY DEFINER). Assim, um atendente autenticado não
-- consegue ler o hash de senha de um colega nem enumerar sessões.
--
-- E-mail é único GLOBALMENTE para login (resolve a ambiguidade P2-16 da
-- auditoria: o mesmo e-mail em duas empresas tornaria o login indefinido).
CREATE TABLE credencial (
  usuario_id     uuid PRIMARY KEY REFERENCES usuario(id) ON DELETE CASCADE,
  email          text NOT NULL UNIQUE CHECK (email = lower(email)),
  senha_hash     text NOT NULL,
  atualizado_em  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessao (
  token_hash     text PRIMARY KEY,                -- sha256 do token; o token em si nunca é gravado
  usuario_id     uuid NOT NULL REFERENCES usuario(id) ON DELETE CASCADE,
  empresa_id     uuid NOT NULL REFERENCES empresa(id),
  criado_em      timestamptz NOT NULL DEFAULT now(),
  expira_em      timestamptz NOT NULL
);
CREATE INDEX sessao_expira_idx ON sessao (expira_em);

-- ─────────────────────────── Funil ───────────────────────────

CREATE TABLE pipeline (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id     uuid NOT NULL REFERENCES empresa(id),
  nome           text NOT NULL,
  padrao         boolean NOT NULL DEFAULT false,
  criado_em      timestamptz NOT NULL DEFAULT now(),
  atualizado_em  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id)
);
-- Uma empresa tem no máximo um pipeline padrão.
CREATE UNIQUE INDEX pipeline_padrao_unico ON pipeline (empresa_id) WHERE padrao;

CREATE TABLE etapa (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id     uuid NOT NULL,
  pipeline_id    uuid NOT NULL,
  nome           text NOT NULL,
  ordem          int  NOT NULL,
  cor            text NOT NULL DEFAULT '#0E4F52',
  criado_em      timestamptz NOT NULL DEFAULT now(),
  atualizado_em  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id),
  UNIQUE (empresa_id, pipeline_id, id),
  UNIQUE (pipeline_id, ordem) DEFERRABLE INITIALLY DEFERRED,
  -- Chave composta: impede referenciar pipeline de outra empresa. Checagens
  -- de FK NÃO passam pelo RLS no Postgres; sem a composição, uma linha da
  -- empresa A poderia apontar para um registro da B.
  FOREIGN KEY (empresa_id, pipeline_id) REFERENCES pipeline (empresa_id, id)
);

CREATE TABLE motivo_perda (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id     uuid NOT NULL REFERENCES empresa(id),
  nome           text NOT NULL,
  ordem          int  NOT NULL DEFAULT 0,
  ativo          boolean NOT NULL DEFAULT true,
  UNIQUE (empresa_id, id)
);

-- ─────────────────────────── Canal ───────────────────────────

CREATE TABLE instancia_whatsapp (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id            uuid NOT NULL REFERENCES empresa(id),
  -- 'simulador' existe para o ambiente de teste: as mensagens passam pelo
  -- mesmo caminho de ingestão, mas ficam marcadas como simuladas.
  provedor              text NOT NULL CHECK (provedor IN ('uazapi', 'simulador')),
  provedor_instancia_id text NOT NULL,
  nome                  text NOT NULL,
  numero                text,
  estado                text NOT NULL DEFAULT 'desconhecido',
  token_hash            text,     -- camada 4 de RN-ARQ-31
  webhook_segredo_hash  text,     -- camada 3 de RN-ARQ-31
  token_cifrado         text,     -- DEC-20; nunca em texto puro
  criado_em             timestamptz NOT NULL DEFAULT now(),
  atualizado_em         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id),
  UNIQUE (empresa_id, provedor, provedor_instancia_id)
);

-- ─────────────────────────── Núcleo comercial ───────────────────────────

CREATE TABLE contato (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id       uuid NOT NULL REFERENCES empresa(id),
  nome             text,
  telefone_e164    text NOT NULL CHECK (telefone_e164 ~ '^\+[0-9]{8,15}$'),
  email            text,
  observacoes      text,
  origem           text,
  opt_out          boolean NOT NULL DEFAULT false,
  opt_out_em       timestamptz,
  base_legal       text,
  criado_em        timestamptz NOT NULL DEFAULT now(),
  atualizado_em    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id),
  UNIQUE (empresa_id, telefone_e164)
);
CREATE INDEX contato_nome_idx ON contato (empresa_id, lower(nome));

CREATE TABLE conversa (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id          uuid NOT NULL,
  contato_id          uuid NOT NULL,
  instancia_id        uuid NOT NULL,
  canal               text NOT NULL DEFAULT 'whatsapp',
  provedor_chat_id    text NOT NULL,
  status_conversa     text NOT NULL DEFAULT 'aberta'
                        CHECK (status_conversa IN ('aberta', 'fechada')),
  responsavel_id      uuid,
  ultima_mensagem_em  timestamptz,
  ultima_mensagem_de  text CHECK (ultima_mensagem_de IN ('entrada', 'saida')),
  criado_em           timestamptz NOT NULL DEFAULT now(),
  atualizado_em       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id),
  UNIQUE (empresa_id, instancia_id, provedor_chat_id),
  FOREIGN KEY (empresa_id, contato_id)     REFERENCES contato (empresa_id, id),
  FOREIGN KEY (empresa_id, instancia_id)   REFERENCES instancia_whatsapp (empresa_id, id),
  FOREIGN KEY (empresa_id, responsavel_id) REFERENCES usuario (empresa_id, id)
);
CREATE INDEX conversa_lista_idx ON conversa (empresa_id, ultima_mensagem_em DESC NULLS LAST);

CREATE TABLE oportunidade (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id                uuid NOT NULL,
  contato_id                uuid NOT NULL,
  conversa_id               uuid,
  anterior_id               uuid,                         -- DEC-03 (recompra)
  pipeline_id               uuid NOT NULL,
  etapa_id                  uuid NOT NULL,
  titulo                    text NOT NULL CHECK (length(trim(titulo)) > 0),
  responsavel_id            uuid,
  status_comercial          text NOT NULL DEFAULT 'em_aberto'
                              CHECK (status_comercial IN ('em_aberto', 'ganho', 'perdido')),
  motivo_perda_id           uuid,
  moeda                     char(3) NOT NULL DEFAULT 'BRL',  -- RN-FIN-05
  -- Centavos inteiros, nunca float (RN-FIN-03).
  valor_estimado_cents      bigint CHECK (valor_estimado_cents >= 0),
  valor_proposta_cents      bigint CHECK (valor_proposta_cents >= 0),
  valor_fechado_cents       bigint CHECK (valor_fechado_cents >= 0),
  valor_recebido_cents      bigint CHECK (valor_recebido_cents >= 0),
  data_prevista_fechamento  date,
  data_venda                date,
  ultima_interacao_em       timestamptz,
  criada_em                 timestamptz NOT NULL DEFAULT now(),
  atualizado_em             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id),
  FOREIGN KEY (empresa_id, contato_id)              REFERENCES contato (empresa_id, id),
  FOREIGN KEY (empresa_id, conversa_id)             REFERENCES conversa (empresa_id, id),
  FOREIGN KEY (empresa_id, anterior_id)             REFERENCES oportunidade (empresa_id, id),
  -- A etapa precisa pertencer ao MESMO pipeline da oportunidade.
  FOREIGN KEY (empresa_id, pipeline_id, etapa_id)   REFERENCES etapa (empresa_id, pipeline_id, id),
  FOREIGN KEY (empresa_id, responsavel_id)          REFERENCES usuario (empresa_id, id),
  FOREIGN KEY (empresa_id, motivo_perda_id)         REFERENCES motivo_perda (empresa_id, id),
  -- RN-CAMPO-02 no banco: nenhum caminho de código consegue burlar.
  CONSTRAINT ganho_exige_valor_e_data CHECK (
    status_comercial <> 'ganho' OR (valor_fechado_cents IS NOT NULL AND data_venda IS NOT NULL)),
  CONSTRAINT perdido_exige_motivo CHECK (
    status_comercial <> 'perdido' OR motivo_perda_id IS NOT NULL)
);
CREATE INDEX oportunidade_kanban_idx ON oportunidade (empresa_id, pipeline_id, status_comercial, etapa_id);
CREATE INDEX oportunidade_contato_idx ON oportunidade (empresa_id, contato_id);

CREATE TABLE mensagem (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id           uuid NOT NULL,
  conversa_id          uuid NOT NULL,
  oportunidade_id      uuid,                    -- carimbo histórico (DEC-01)
  -- Chave de idempotência (CA-03). Para mensagens do provedor é o `id`
  -- consolidado; para registros locais, 'local:<uuid>'.
  provedor_id          text NOT NULL,
  provedor_message_id  text,                    -- correlação de messages_update
  direcao              text NOT NULL CHECK (direcao IN ('entrada', 'saida')),
  tipo                 text,
  texto                text,
  status               text,
  -- Procedência da mensagem. Responde, sem ambiguidade, de onde ela veio.
  --   webhook   : recebida de um provedor real
  --   simulador : chegada simulada no ambiente de teste
  --   interface : registrada por um usuário no CRM
  origem               text NOT NULL CHECK (origem IN ('webhook', 'simulador', 'interface')),
  simulada             boolean NOT NULL,
  nota_interna         boolean NOT NULL DEFAULT false,
  autor_id             uuid,
  timestamp_provedor   timestamptz,
  criado_em            timestamptz NOT NULL DEFAULT now(),
  atualizado_em        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id),
  UNIQUE (empresa_id, provedor_id),
  FOREIGN KEY (empresa_id, conversa_id)     REFERENCES conversa (empresa_id, id),
  FOREIGN KEY (empresa_id, oportunidade_id) REFERENCES oportunidade (empresa_id, id),
  FOREIGN KEY (empresa_id, autor_id)        REFERENCES usuario (empresa_id, id),
  -- Garantias de honestidade, no banco:
  CONSTRAINT webhook_nunca_simulada  CHECK (NOT (origem = 'webhook' AND simulada)),
  CONSTRAINT simulador_sempre_simulada CHECK (origem <> 'simulador' OR simulada),
  CONSTRAINT nota_nunca_simulada     CHECK (NOT (nota_interna AND simulada)),
  CONSTRAINT nota_nunca_entrada      CHECK (NOT (nota_interna AND direcao = 'entrada')),
  -- Não existe envio real nesta versão. Toda mensagem registrada pela
  -- interface é nota interna OU resposta simulada — nunca pode se passar por
  -- uma mensagem enviada de verdade pelo WhatsApp.
  CONSTRAINT interface_sem_envio_real CHECK (origem <> 'interface' OR nota_interna OR simulada)
);
CREATE INDEX mensagem_thread_idx ON mensagem (empresa_id, conversa_id, criado_em);
CREATE INDEX mensagem_msgid_idx  ON mensagem (empresa_id, provedor_message_id);

-- ─────────────────────────── Histórico ───────────────────────────

-- C-13: sem histórico de etapa não há relatório de funil, e não há backfill.
CREATE TABLE oportunidade_etapa_historico (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id         uuid NOT NULL,
  oportunidade_id    uuid NOT NULL,
  etapa_anterior_id  uuid,
  etapa_nova_id      uuid NOT NULL,
  alterado_por_id    uuid,
  alterado_em        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (empresa_id, oportunidade_id) REFERENCES oportunidade (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, etapa_anterior_id) REFERENCES etapa (empresa_id, id),
  FOREIGN KEY (empresa_id, etapa_nova_id)     REFERENCES etapa (empresa_id, id),
  FOREIGN KEY (empresa_id, alterado_por_id)   REFERENCES usuario (empresa_id, id)
);
CREATE INDEX etapa_hist_op_idx ON oportunidade_etapa_historico (empresa_id, oportunidade_id, alterado_em);

-- F-07
CREATE TABLE log_auditoria (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id      uuid NOT NULL REFERENCES empresa(id),
  usuario_id      uuid,
  entidade        text NOT NULL,
  entidade_id     uuid NOT NULL,
  acao            text NOT NULL,
  valor_anterior  jsonb,
  valor_novo      jsonb,
  ocorrido_em     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (empresa_id, usuario_id) REFERENCES usuario (empresa_id, id)
);
CREATE INDEX auditoria_entidade_idx ON log_auditoria (empresa_id, entidade, entidade_id, ocorrido_em);

-- ─────────────────────────── Integração ───────────────────────────

-- DEC-15: payload sanitizado, tabela própria, TTL de 180 dias.
CREATE TABLE webhook_payload (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id           uuid NOT NULL,
  instancia_id         uuid NOT NULL,
  evento_tipo          text NOT NULL,
  provedor_message_id  text,
  payload_sanitizado   jsonb NOT NULL,
  simulado             boolean NOT NULL,
  recebido_em          timestamptz NOT NULL DEFAULT now(),
  expira_em            timestamptz NOT NULL DEFAULT (now() + interval '180 days'),
  FOREIGN KEY (empresa_id, instancia_id) REFERENCES instancia_whatsapp (empresa_id, id)
);
CREATE INDEX webhook_payload_expira_idx ON webhook_payload (expira_em);

CREATE TABLE atribuicao (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id                uuid NOT NULL,
  contato_id                uuid NOT NULL,
  conversa_id               uuid NOT NULL,
  oportunidade_id           uuid,
  ctwa_clid                 text,
  source_id                 text,
  source_type               text,
  source_url                text,
  headline                  text,
  identificadores_ausentes  jsonb NOT NULL DEFAULT '[]'::jsonb,   -- RN-ARQ-03
  origem_captura            text NOT NULL,
  capturado_em              timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (empresa_id, contato_id)      REFERENCES contato (empresa_id, id),
  FOREIGN KEY (empresa_id, conversa_id)     REFERENCES conversa (empresa_id, id),
  FOREIGN KEY (empresa_id, oportunidade_id) REFERENCES oportunidade (empresa_id, id)
);

-- ─────────────────────────── Gatilhos ───────────────────────────

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['empresa','usuario','pipeline','etapa','instancia_whatsapp',
                           'contato','conversa','oportunidade','mensagem'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I
                    FOR EACH ROW EXECUTE FUNCTION tocar_atualizado_em()', t || '_atualizado', t);
  END LOOP;
END $$;

-- Histórico de etapa e auditoria por GATILHO, não por código de aplicação:
-- nenhuma rota, script ou correção futura consegue mover uma oportunidade
-- sem deixar rastro. Rodam como o invocador (crm_app), então o RLS vale para
-- as linhas de histórico também.
CREATE FUNCTION registrar_historico_oportunidade() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  campos text[] := ARRAY['titulo','responsavel_id','status_comercial','motivo_perda_id',
                         'valor_estimado_cents','valor_proposta_cents','valor_fechado_cents',
                         'valor_recebido_cents','data_prevista_fechamento','data_venda'];
  c text;
  antes jsonb := '{}'::jsonb;
  depois jsonb := '{}'::jsonb;
  j_old jsonb;
  j_new jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO oportunidade_etapa_historico (empresa_id, oportunidade_id, etapa_anterior_id, etapa_nova_id, alterado_por_id)
    VALUES (NEW.empresa_id, NEW.id, NULL, NEW.etapa_id, usuario_atual());
    INSERT INTO log_auditoria (empresa_id, usuario_id, entidade, entidade_id, acao, valor_novo)
    VALUES (NEW.empresa_id, usuario_atual(), 'oportunidade', NEW.id, 'criada',
            jsonb_build_object('titulo', NEW.titulo, 'valor_estimado_cents', NEW.valor_estimado_cents));
    RETURN NEW;
  END IF;

  IF NEW.etapa_id IS DISTINCT FROM OLD.etapa_id THEN
    INSERT INTO oportunidade_etapa_historico (empresa_id, oportunidade_id, etapa_anterior_id, etapa_nova_id, alterado_por_id)
    VALUES (NEW.empresa_id, NEW.id, OLD.etapa_id, NEW.etapa_id, usuario_atual());
  END IF;

  j_old := to_jsonb(OLD);
  j_new := to_jsonb(NEW);
  FOREACH c IN ARRAY campos LOOP
    IF j_old -> c IS DISTINCT FROM j_new -> c THEN
      antes  := antes  || jsonb_build_object(c, j_old -> c);
      depois := depois || jsonb_build_object(c, j_new -> c);
    END IF;
  END LOOP;

  IF depois <> '{}'::jsonb THEN
    INSERT INTO log_auditoria (empresa_id, usuario_id, entidade, entidade_id, acao, valor_anterior, valor_novo)
    VALUES (NEW.empresa_id, usuario_atual(), 'oportunidade', NEW.id, 'alterada', antes, depois);
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER oportunidade_historico
  AFTER INSERT OR UPDATE ON oportunidade
  FOR EACH ROW EXECUTE FUNCTION registrar_historico_oportunidade();

CREATE FUNCTION registrar_auditoria_contato() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  campos text[] := ARRAY['nome','telefone_e164','email','observacoes','opt_out'];
  c text;
  antes jsonb := '{}'::jsonb;
  depois jsonb := '{}'::jsonb;
BEGIN
  FOREACH c IN ARRAY campos LOOP
    IF to_jsonb(OLD) -> c IS DISTINCT FROM to_jsonb(NEW) -> c THEN
      antes  := antes  || jsonb_build_object(c, to_jsonb(OLD) -> c);
      depois := depois || jsonb_build_object(c, to_jsonb(NEW) -> c);
    END IF;
  END LOOP;
  IF depois <> '{}'::jsonb THEN
    INSERT INTO log_auditoria (empresa_id, usuario_id, entidade, entidade_id, acao, valor_anterior, valor_novo)
    VALUES (NEW.empresa_id, usuario_atual(), 'contato', NEW.id, 'alterado', antes, depois);
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER contato_auditoria
  AFTER UPDATE ON contato
  FOR EACH ROW EXECUTE FUNCTION registrar_auditoria_contato();

-- ─────────────────────────── RLS forçado (DEC-11) ───────────────────────────

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['usuario','pipeline','etapa','motivo_perda','instancia_whatsapp',
                           'contato','conversa','oportunidade','mensagem',
                           'oportunidade_etapa_historico','log_auditoria',
                           'webhook_payload','atribuicao'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    -- USING filtra leitura/atualização/exclusão; WITH CHECK barra ESCRITA com
    -- empresa_id de outro tenant (RN-SEC-07).
    EXECUTE format('CREATE POLICY isolamento_tenant ON %I
                      USING (empresa_id = tenant_atual())
                      WITH CHECK (empresa_id = tenant_atual())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;

-- empresa: o tenant enxerga apenas a própria linha, e só lê.
ALTER TABLE empresa ENABLE ROW LEVEL SECURITY;
ALTER TABLE empresa FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_tenant ON empresa USING (id = tenant_atual());
GRANT SELECT ON empresa TO crm_app;

-- Auditoria e histórico são apêndices: a aplicação insere e lê, nunca altera.
REVOKE UPDATE, DELETE ON log_auditoria, oportunidade_etapa_historico FROM crm_app;

-- Credenciais e sessões: nenhum privilégio para a aplicação.
REVOKE ALL ON credencial, sessao FROM PUBLIC, crm_app;

-- ─────────────────────────── Funções de autenticação ───────────────────────────
-- SECURITY DEFINER: executam como crm_owner (que tem BYPASSRLS), porque o
-- login acontece ANTES de existir contexto de tenant. São a única porta para
-- credencial e sessao, e devolvem o mínimo necessário.
-- search_path fixo impede sequestro por objeto homônimo em outro schema.

CREATE FUNCTION auth_buscar_credencial(p_email text)
  RETURNS TABLE (usuario_id uuid, empresa_id uuid, senha_hash text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT u.id, u.empresa_id, c.senha_hash
      FROM credencial c JOIN usuario u ON u.id = c.usuario_id
     WHERE c.email = lower(trim(p_email)) AND u.ativo
  $$;

CREATE FUNCTION auth_criar_sessao(p_token_hash text, p_usuario_id uuid, p_expira_em timestamptz)
  RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    -- empresa_id vem do usuário, nunca de um parâmetro: a aplicação não tem
    -- como criar sessão de um usuário numa empresa que não é a dele.
    INSERT INTO sessao (token_hash, usuario_id, empresa_id, expira_em)
    SELECT p_token_hash, u.id, u.empresa_id, p_expira_em
      FROM usuario u WHERE u.id = p_usuario_id AND u.ativo
  $$;

CREATE FUNCTION auth_validar_sessao(p_token_hash text)
  RETURNS TABLE (usuario_id uuid, empresa_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT s.usuario_id, s.empresa_id
      FROM sessao s JOIN usuario u ON u.id = s.usuario_id
     WHERE s.token_hash = p_token_hash AND s.expira_em > now() AND u.ativo
  $$;

CREATE FUNCTION auth_encerrar_sessao(p_token_hash text)
  RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ DELETE FROM sessao WHERE token_hash = p_token_hash $$;

-- RN-ARQ-08: resolve a empresa pela instância registrada no NOSSO banco, para
-- o receptor de webhook — que também opera antes de haver contexto de tenant.
CREATE FUNCTION resolver_instancia(p_instancia_id uuid)
  RETURNS TABLE (empresa_id uuid, provedor text, token_hash text, webhook_segredo_hash text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT i.empresa_id, i.provedor, i.token_hash, i.webhook_segredo_hash
      FROM instancia_whatsapp i WHERE i.id = p_instancia_id
  $$;

REVOKE ALL ON FUNCTION auth_buscar_credencial(text), auth_criar_sessao(text, uuid, timestamptz),
                      auth_validar_sessao(text), auth_encerrar_sessao(text),
                      resolver_instancia(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_buscar_credencial(text), auth_criar_sessao(text, uuid, timestamptz),
                         auth_validar_sessao(text), auth_encerrar_sessao(text),
                         resolver_instancia(uuid) TO crm_app;
GRANT EXECUTE ON FUNCTION tenant_atual(), usuario_atual() TO crm_app;
