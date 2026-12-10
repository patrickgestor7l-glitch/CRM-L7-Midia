-- 0020 — Sincronização das atividades com o Google Agenda (uma via: CRM → Google).
--
-- Cada pessoa conecta a PRÓPRIA conta Google (OAuth). As atividades em que ela
-- é responsável viram eventos na agenda principal dela; mudou no CRM, muda lá;
-- cancelada ou apagada, some de lá. O token de atualização fica cifrado
-- (DEC-20) e nunca volta para a tela.

CREATE TABLE google_agenda_conexao (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id             uuid NOT NULL REFERENCES empresa(id),
  usuario_id             uuid NOT NULL,
  email                  text,
  refresh_token_cifrado  text NOT NULL,
  calendario_id          text NOT NULL DEFAULT 'primary',
  conectado_em           timestamptz NOT NULL DEFAULT now(),
  ultima_sync_em         timestamptz,
  ultimo_erro            text,
  ultimo_erro_em         timestamptz,
  UNIQUE (empresa_id, usuario_id),
  FOREIGN KEY (empresa_id, usuario_id) REFERENCES usuario (empresa_id, id) ON DELETE CASCADE
);

-- Código de uso único da ida ao Google. O retorno do Google chega SEM o cookie
-- de sessão (SameSite=Strict), então é este código que diz quem conectou.
CREATE TABLE google_oauth_estado (
  estado      text PRIMARY KEY CHECK (length(estado) >= 40),
  empresa_id  uuid NOT NULL REFERENCES empresa(id),
  usuario_id  uuid NOT NULL,
  criado_em   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (empresa_id, usuario_id) REFERENCES usuario (empresa_id, id) ON DELETE CASCADE
);

-- Qual evento do Google corresponde a qual atividade, na agenda de quem.
-- Sem chave estrangeira para a atividade de propósito: atividade apagada
-- precisa continuar aqui até o evento ser tirado da agenda.
CREATE TABLE atividade_google (
  empresa_id     uuid NOT NULL REFERENCES empresa(id),
  atividade_id   uuid NOT NULL,
  usuario_id     uuid NOT NULL,
  evento_id      text NOT NULL,
  versao         timestamptz NOT NULL,
  PRIMARY KEY (atividade_id, usuario_id),
  FOREIGN KEY (empresa_id, usuario_id) REFERENCES usuario (empresa_id, id) ON DELETE CASCADE
);
CREATE INDEX atividade_google_usuario_idx ON atividade_google (empresa_id, usuario_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['google_agenda_conexao', 'google_oauth_estado', 'atividade_google'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY isolamento_tenant ON %I
      USING (empresa_id = tenant_atual()) WITH CHECK (empresa_id = tenant_atual())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;

-- Retorno do Google: troca o código pelo dono (empresa + pessoa) e o apaga.
-- Vale 15 minutos e uma vez só.
CREATE FUNCTION google_oauth_consumir_estado(p_estado text)
RETURNS TABLE (empresa_id uuid, usuario_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH usado AS (DELETE FROM google_oauth_estado g WHERE g.estado = p_estado RETURNING g.*)
  SELECT u.empresa_id, u.usuario_id FROM usado u WHERE u.criado_em > now() - interval '15 minutes'
$$;

-- Quem tem agenda conectada (cross-tenant, só ids), para o worker.
CREATE FUNCTION google_agenda_conexoes()
RETURNS TABLE (empresa_id uuid, usuario_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT g.empresa_id, g.usuario_id FROM google_agenda_conexao g
    JOIN empresa e ON e.id = g.empresa_id
   WHERE e.bloqueada_em IS NULL
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['google_oauth_consumir_estado(text)', 'google_agenda_conexoes()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO crm_app', f);
  END LOOP;
END $$;
