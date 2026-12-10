-- 0017 — Painel da agência e gestão da equipe.
--
-- A agência (L7) cadastra clientes: cada cliente é uma EMPRESA, isolada das
-- outras pelo RLS que já existe. Aqui entram:
--   * operador_plataforma — quem pode cadastrar/bloquear/acessar clientes.
--     Sem nenhum privilégio para crm_app: só se mexe por fora (script de
--     implantação) e só se lê pelas funções plataforma_* abaixo.
--   * empresa.bloqueada_em — cliente bloqueado não entra (login e sessões).
--   * acesso de suporte — a agência entra no CRM do cliente como um usuário
--     "Suporte" próprio daquela empresa (usuario.suporte), com sessão curta
--     marcada e registrada em acesso_suporte, que o cliente consegue ver.
--   * equipe_definir_credencial — o admin do cliente cria logins e troca
--     senhas da própria equipe sem que a aplicação toque na tabela credencial.

ALTER TABLE empresa ADD COLUMN bloqueada_em timestamptz;

ALTER TABLE usuario ADD COLUMN suporte boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX usuario_um_suporte_por_empresa ON usuario (empresa_id) WHERE suporte;

CREATE TABLE operador_plataforma (
  usuario_id  uuid PRIMARY KEY REFERENCES usuario(id) ON DELETE CASCADE,
  criado_em   timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON operador_plataforma FROM PUBLIC;

CREATE TABLE acesso_suporte (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id    uuid NOT NULL REFERENCES empresa(id),
  operador_id   uuid NOT NULL REFERENCES usuario(id),
  operador_nome text NOT NULL,
  iniciado_em   timestamptz NOT NULL DEFAULT now(),
  expira_em     timestamptz NOT NULL,
  encerrado_em  timestamptz
);
CREATE INDEX acesso_suporte_empresa ON acesso_suporte (empresa_id, iniciado_em DESC);
ALTER TABLE acesso_suporte ENABLE ROW LEVEL SECURITY;
ALTER TABLE acesso_suporte FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_tenant ON acesso_suporte
  USING (empresa_id = tenant_atual()) WITH CHECK (empresa_id = tenant_atual());
-- Só leitura: quem grava é a função de início/fim de acesso.
GRANT SELECT ON acesso_suporte TO crm_app;

ALTER TABLE sessao ADD COLUMN acesso_suporte_id uuid REFERENCES acesso_suporte(id);

-- ───────────── Login e sessão respeitam empresa bloqueada ─────────────

CREATE OR REPLACE FUNCTION auth_buscar_credencial(p_email text)
  RETURNS TABLE (usuario_id uuid, empresa_id uuid, senha_hash text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT u.id, u.empresa_id, c.senha_hash
      FROM credencial c
      JOIN usuario u ON u.id = c.usuario_id
      JOIN empresa e ON e.id = u.empresa_id
     WHERE c.email = lower(trim(p_email)) AND u.ativo AND NOT u.suporte AND e.bloqueada_em IS NULL
  $$;

CREATE OR REPLACE FUNCTION auth_validar_sessao(p_token_hash text)
  RETURNS TABLE (usuario_id uuid, empresa_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT s.usuario_id, s.empresa_id
      FROM sessao s
      JOIN usuario u ON u.id = s.usuario_id
      JOIN empresa e ON e.id = s.empresa_id
     WHERE s.token_hash = p_token_hash AND s.expira_em > now() AND u.ativo AND e.bloqueada_em IS NULL
       -- sessão de suporte: só vale enquanto o acesso estiver aberto
       AND (s.acesso_suporte_id IS NULL OR EXISTS (
             SELECT 1 FROM acesso_suporte a
              WHERE a.id = s.acesso_suporte_id AND a.encerrado_em IS NULL AND a.expira_em > now()))
  $$;

CREATE OR REPLACE FUNCTION auth_encerrar_sessao(p_token_hash text)
  RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    UPDATE acesso_suporte SET encerrado_em = now()
     WHERE id = (SELECT acesso_suporte_id FROM sessao WHERE token_hash = p_token_hash)
       AND encerrado_em IS NULL;
    DELETE FROM sessao WHERE token_hash = p_token_hash;
  $$;

-- Se a sessão é de suporte, devolve quando começou o acesso.
CREATE FUNCTION auth_sessao_suporte(p_token_hash text)
  RETURNS TABLE (acesso_id uuid, iniciado_em timestamptz, expira_em timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT a.id, a.iniciado_em, a.expira_em
      FROM sessao s JOIN acesso_suporte a ON a.id = s.acesso_suporte_id
     WHERE s.token_hash = p_token_hash
  $$;

-- ───────────── Plataforma (só operadores) ─────────────

CREATE FUNCTION plataforma_eh_operador(p_usuario uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM operador_plataforma o JOIN usuario u ON u.id = o.usuario_id
       WHERE o.usuario_id = p_usuario AND u.ativo AND NOT u.suporte)
  $$;

CREATE FUNCTION plataforma_exigir_operador(p_usuario uuid)
  RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF NOT plataforma_eh_operador(p_usuario) THEN
      RAISE EXCEPTION 'Apenas a agência pode fazer isso.' USING ERRCODE = 'P0403';
    END IF;
  END $$;

CREATE FUNCTION plataforma_listar_empresas(p_op uuid)
  RETURNS TABLE (id uuid, nome text, bloqueada_em timestamptz, criado_em timestamptz, modo_demo boolean,
                 da_agencia boolean, usuarios int, contatos int, ultimo_acesso timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    PERFORM plataforma_exigir_operador(p_op);
    RETURN QUERY
      SELECT e.id, e.nome, e.bloqueada_em, e.criado_em, e.modo_demo,
             e.id = (SELECT u.empresa_id FROM usuario u WHERE u.id = p_op),
             (SELECT count(*)::int FROM usuario u WHERE u.empresa_id = e.id AND u.ativo AND NOT u.suporte),
             (SELECT count(*)::int FROM contato ct WHERE ct.empresa_id = e.id),
             (SELECT max(s.criado_em) FROM sessao s JOIN usuario u ON u.id = s.usuario_id
               WHERE s.empresa_id = e.id AND NOT u.suporte)
        FROM empresa e
       ORDER BY lower(e.nome);
  END $$;

CREATE FUNCTION plataforma_criar_empresa(p_op uuid, p_nome text, p_admin_nome text, p_admin_email text, p_senha_hash text)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_emp uuid; v_usr uuid; v_pipe uuid; v_email text := lower(trim(p_admin_email));
    v_etapas text[] := ARRAY['Novo lead', 'Qualificado', 'Proposta', 'Negociação', 'Fechamento'];
    v_cores text[] := ARRAY['#5B7F86', '#0E4F52', '#8A6420', '#2F6B4F', '#6B3F5E'];
    v_motivos text[] := ARRAY['Preço acima do esperado', 'Parou de responder', 'Fechou com concorrente', 'Sem perfil', 'Fora de prazo'];
  BEGIN
    PERFORM plataforma_exigir_operador(p_op);
    INSERT INTO empresa (nome, modo_demo) VALUES (trim(p_nome), false) RETURNING id INTO v_emp;
    PERFORM set_config('app.empresa_id', v_emp::text, true);
    INSERT INTO usuario (empresa_id, nome, email, papel) VALUES (v_emp, trim(p_admin_nome), v_email, 'admin')
      RETURNING id INTO v_usr;
    INSERT INTO credencial (usuario_id, email, senha_hash) VALUES (v_usr, v_email, p_senha_hash);
    INSERT INTO pipeline (empresa_id, nome, padrao) VALUES (v_emp, 'Funil de vendas', true) RETURNING id INTO v_pipe;
    FOR i IN 1 .. array_length(v_etapas, 1) LOOP
      INSERT INTO etapa (empresa_id, pipeline_id, nome, ordem, cor) VALUES (v_emp, v_pipe, v_etapas[i], i, v_cores[i]);
    END LOOP;
    FOR i IN 1 .. array_length(v_motivos, 1) LOOP
      INSERT INTO motivo_perda (empresa_id, nome, ordem) VALUES (v_emp, v_motivos[i], i - 1);
    END LOOP;
    RETURN v_emp;
  END $$;

CREATE FUNCTION plataforma_bloquear_empresa(p_op uuid, p_empresa uuid, p_bloquear boolean)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    PERFORM plataforma_exigir_operador(p_op);
    IF p_bloquear AND p_empresa = (SELECT empresa_id FROM usuario WHERE id = p_op) THEN
      RAISE EXCEPTION 'A empresa da agência não pode ser bloqueada.' USING ERRCODE = 'P0422';
    END IF;
    UPDATE empresa SET bloqueada_em = CASE WHEN p_bloquear THEN coalesce(bloqueada_em, now()) END
     WHERE id = p_empresa;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Cliente não encontrado.' USING ERRCODE = 'P0404';
    END IF;
    IF p_bloquear THEN
      UPDATE acesso_suporte SET encerrado_em = now() WHERE empresa_id = p_empresa AND encerrado_em IS NULL;
      DELETE FROM sessao WHERE empresa_id = p_empresa;
    END IF;
  END $$;

-- Abre um acesso de suporte: cria (uma vez) o usuário "Suporte" da empresa,
-- registra o acesso e grava a sessão. Devolve o id do acesso.
CREATE FUNCTION plataforma_iniciar_suporte(p_op uuid, p_empresa uuid, p_token_hash text, p_expira timestamptz)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE v_sup uuid; v_acesso uuid; v_nome_op text; v_agencia text; v_bloq timestamptz;
  BEGIN
    PERFORM plataforma_exigir_operador(p_op);
    SELECT bloqueada_em INTO v_bloq FROM empresa WHERE id = p_empresa;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Cliente não encontrado.' USING ERRCODE = 'P0404';
    END IF;
    IF v_bloq IS NOT NULL THEN
      RAISE EXCEPTION 'Este cliente está bloqueado. Libere o acesso antes de entrar.' USING ERRCODE = 'P0422';
    END IF;
    IF p_empresa = (SELECT empresa_id FROM usuario WHERE id = p_op) THEN
      RAISE EXCEPTION 'Esta é a empresa da própria agência.' USING ERRCODE = 'P0422';
    END IF;
    SELECT u.nome, e.nome INTO v_nome_op, v_agencia
      FROM usuario u JOIN empresa e ON e.id = u.empresa_id WHERE u.id = p_op;

    PERFORM set_config('app.empresa_id', p_empresa::text, true);
    SELECT id INTO v_sup FROM usuario WHERE empresa_id = p_empresa AND suporte;
    IF v_sup IS NULL THEN
      INSERT INTO usuario (empresa_id, nome, email, papel, suporte, recebe_leads)
      VALUES (p_empresa, 'Suporte ' || v_agencia, 'suporte@agencia.invalid', 'admin', true, false)
      RETURNING id INTO v_sup;
    ELSE
      UPDATE usuario SET ativo = true, papel = 'admin', recebe_leads = false WHERE id = v_sup;
    END IF;

    INSERT INTO acesso_suporte (empresa_id, operador_id, operador_nome, expira_em)
    VALUES (p_empresa, p_op, v_nome_op, p_expira) RETURNING id INTO v_acesso;
    INSERT INTO sessao (token_hash, usuario_id, empresa_id, expira_em, acesso_suporte_id)
    VALUES (p_token_hash, v_sup, p_empresa, p_expira, v_acesso);
    RETURN v_acesso;
  END $$;

-- ───────────── Equipe: credenciais pelo admin da própria empresa ─────────────

-- Cria ou troca e-mail/senha de um usuário da empresa ATUAL (tenant da
-- sessão). Só um admin ativo da mesma empresa pode chamar. Ao trocar a senha
-- de outra pessoa, derruba as sessões dela.
CREATE FUNCTION equipe_definir_credencial(p_usuario uuid, p_email text, p_senha_hash text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE v_tenant uuid := tenant_atual(); v_eu uuid := usuario_atual(); v_email text := lower(trim(p_email));
  BEGIN
    IF v_tenant IS NULL OR NOT EXISTS (
         SELECT 1 FROM usuario WHERE id = v_eu AND empresa_id = v_tenant AND ativo AND papel = 'admin') THEN
      RAISE EXCEPTION 'Apenas administradores podem cuidar dos logins da equipe.' USING ERRCODE = 'P0403';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM usuario WHERE id = p_usuario AND empresa_id = v_tenant AND NOT suporte) THEN
      RAISE EXCEPTION 'Usuário não encontrado.' USING ERRCODE = 'P0404';
    END IF;
    IF p_senha_hash IS NULL THEN
      UPDATE credencial SET email = v_email, atualizado_em = now() WHERE usuario_id = p_usuario;
    ELSE
      INSERT INTO credencial (usuario_id, email, senha_hash) VALUES (p_usuario, v_email, p_senha_hash)
      ON CONFLICT (usuario_id) DO UPDATE SET email = EXCLUDED.email, senha_hash = EXCLUDED.senha_hash, atualizado_em = now();
      IF p_usuario <> v_eu THEN
        DELETE FROM sessao WHERE usuario_id = p_usuario;
      END IF;
    END IF;
  END $$;

REVOKE ALL ON FUNCTION auth_sessao_suporte(text), plataforma_eh_operador(uuid), plataforma_exigir_operador(uuid),
  plataforma_listar_empresas(uuid), plataforma_criar_empresa(uuid, text, text, text, text),
  plataforma_bloquear_empresa(uuid, uuid, boolean), plataforma_iniciar_suporte(uuid, uuid, text, timestamptz),
  equipe_definir_credencial(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_sessao_suporte(text), plataforma_eh_operador(uuid),
  plataforma_listar_empresas(uuid), plataforma_criar_empresa(uuid, text, text, text, text),
  plataforma_bloquear_empresa(uuid, uuid, boolean), plataforma_iniciar_suporte(uuid, uuid, text, timestamptz),
  equipe_definir_credencial(uuid, text, text) TO crm_app;
