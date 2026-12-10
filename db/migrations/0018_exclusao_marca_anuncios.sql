-- 0018 — Excluir cliente, marca do cliente e painel de anúncios do Meta.
--
--   * plataforma_excluir_empresa — apaga DE VERDADE um cliente da agência e
--     tudo dele (contatos, conversas, logins...). Trava dupla: o cliente
--     precisa estar bloqueado antes e o nome tem de ser digitado igual. Fica só
--     um registro mínimo em empresa_excluida (nome, quando, quem), sem dado de
--     contato nenhum.
--   * empresa_marca — nome exibido, cor principal e logotipo de cada empresa
--     (o CRM com "a cara" do cliente). Isolado pelo RLS como o resto.
--   * integracao_meta_anuncios — conta de anúncios + token (cifrado, DEC-20)
--     para o painel de anúncios. Os números NÃO são guardados: o CRM pergunta
--     ao Meta na hora e segura alguns minutos em memória.

-- ───────────── Exclusão de cliente ─────────────

CREATE TABLE empresa_excluida (
  empresa_id    uuid PRIMARY KEY,
  nome          text NOT NULL,
  criada_em     timestamptz,
  excluida_em   timestamptz NOT NULL DEFAULT now(),
  excluida_por  uuid,
  operador_nome text
);
REVOKE ALL ON empresa_excluida FROM PUBLIC;
-- Registro só da plataforma: nenhuma empresa lê (crm_app nem tem acesso).
ALTER TABLE empresa_excluida ENABLE ROW LEVEL SECURITY;
ALTER TABLE empresa_excluida FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_tenant ON empresa_excluida USING (false) WITH CHECK (false);

CREATE FUNCTION plataforma_excluir_empresa(p_op uuid, p_empresa uuid, p_confirmacao text)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_nome text; v_bloq timestamptz; v_criada timestamptz; v_op_nome text;
    v_tab text; v_n bigint; v_pendentes int; v_andou boolean; v_voltas int := 0;
  BEGIN
    PERFORM plataforma_exigir_operador(p_op);
    SELECT nome, bloqueada_em, criado_em INTO v_nome, v_bloq, v_criada FROM empresa WHERE id = p_empresa;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Cliente não encontrado.' USING ERRCODE = 'P0404';
    END IF;
    IF p_empresa = (SELECT empresa_id FROM usuario WHERE id = p_op) THEN
      RAISE EXCEPTION 'A empresa da agência não pode ser excluída.' USING ERRCODE = 'P0422';
    END IF;
    IF v_bloq IS NULL THEN
      RAISE EXCEPTION 'Bloqueie o cliente antes de excluir.' USING ERRCODE = 'P0422';
    END IF;
    IF lower(btrim(coalesce(p_confirmacao, ''))) <> lower(btrim(v_nome)) THEN
      RAISE EXCEPTION 'O nome digitado não confere com o nome do cliente.' USING ERRCODE = 'P0422';
    END IF;
    SELECT nome INTO v_op_nome FROM usuario WHERE id = p_op;

    PERFORM set_config('app.empresa_id', p_empresa::text, true);
    -- Apaga de toda tabela que tem empresa_id. A ordem certa (filhos antes dos
    -- pais) é achada tentando: o que ainda é referenciado fica para a próxima
    -- volta. Assim uma tabela nova no futuro entra sozinha na exclusão.
    LOOP
      v_voltas := v_voltas + 1;
      v_pendentes := 0;
      v_andou := false;
      FOR v_tab IN
        SELECT c.relname
          FROM pg_attribute a
          JOIN pg_class c ON c.oid = a.attrelid
          JOIN pg_namespace ns ON ns.oid = c.relnamespace
         WHERE ns.nspname = 'public' AND c.relkind = 'r' AND a.attname = 'empresa_id'
           AND NOT a.attisdropped AND c.relname NOT IN ('empresa', 'empresa_excluida')
         ORDER BY c.relname
      LOOP
        BEGIN
          EXECUTE format('DELETE FROM %I WHERE empresa_id = $1', v_tab) USING p_empresa;
          GET DIAGNOSTICS v_n = ROW_COUNT;
          IF v_n > 0 THEN v_andou := true; END IF;
        EXCEPTION WHEN foreign_key_violation THEN
          v_pendentes := v_pendentes + 1;
        END;
      END LOOP;
      EXIT WHEN v_pendentes = 0;
      IF NOT v_andou OR v_voltas > 30 THEN
        RAISE EXCEPTION 'Não foi possível apagar todos os dados deste cliente. Nada foi apagado.' USING ERRCODE = 'P0422';
      END IF;
    END LOOP;

    DELETE FROM empresa WHERE id = p_empresa;
    INSERT INTO empresa_excluida (empresa_id, nome, criada_em, excluida_por, operador_nome)
    VALUES (p_empresa, v_nome, v_criada, p_op, v_op_nome);
  END $$;

REVOKE ALL ON FUNCTION plataforma_excluir_empresa(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION plataforma_excluir_empresa(uuid, uuid, text) TO crm_app;

-- ───────────── Marca do cliente ─────────────

CREATE TABLE empresa_marca (
  empresa_id     uuid PRIMARY KEY REFERENCES empresa(id),
  nome_exibicao  text CHECK (nome_exibicao IS NULL OR length(btrim(nome_exibicao)) BETWEEN 1 AND 60),
  subtitulo      text CHECK (subtitulo IS NULL OR length(btrim(subtitulo)) BETWEEN 1 AND 60),
  cor            text CHECK (cor IS NULL OR cor ~ '^#[0-9a-fA-F]{6}$'),
  logo           bytea CHECK (logo IS NULL OR octet_length(logo) <= 300000),
  logo_mime      text CHECK (logo_mime IS NULL OR logo_mime IN ('image/png', 'image/jpeg', 'image/webp', 'image/svg+xml')),
  atualizado_em  timestamptz NOT NULL DEFAULT now(),
  CHECK ((logo IS NULL) = (logo_mime IS NULL))
);
ALTER TABLE empresa_marca ENABLE ROW LEVEL SECURITY;
ALTER TABLE empresa_marca FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_tenant ON empresa_marca
  USING (empresa_id = tenant_atual()) WITH CHECK (empresa_id = tenant_atual());
GRANT SELECT, INSERT, UPDATE, DELETE ON empresa_marca TO crm_app;

-- ───────────── Painel de anúncios do Meta ─────────────

CREATE TABLE integracao_meta_anuncios (
  empresa_id      uuid PRIMARY KEY REFERENCES empresa(id),
  conta_id        text NOT NULL CHECK (conta_id ~ '^act_[0-9]{5,25}$'),
  -- Token cifrado (AES-256-GCM, DEC-20). NULL = usa o mesmo token da
  -- integração "Avisar vendas ao Meta". Nunca volta para a tela.
  token_cifrado   text,
  atualizado_em   timestamptz NOT NULL DEFAULT now(),
  atualizado_por  uuid,
  FOREIGN KEY (empresa_id, atualizado_por) REFERENCES usuario (empresa_id, id)
);
ALTER TABLE integracao_meta_anuncios ENABLE ROW LEVEL SECURITY;
ALTER TABLE integracao_meta_anuncios FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_tenant ON integracao_meta_anuncios
  USING (empresa_id = tenant_atual()) WITH CHECK (empresa_id = tenant_atual());
GRANT SELECT, INSERT, UPDATE, DELETE ON integracao_meta_anuncios TO crm_app;
