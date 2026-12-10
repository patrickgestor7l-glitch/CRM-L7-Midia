-- Migração 0010: etiquetas e campos personalizados do contato (C-06, PRD §6).
--
-- Etiquetas: marcas livres da empresa ("VIP", "Retorno", "Não incomodar"),
-- várias por contato, com filtro.
-- Campos personalizados: informações próprias de cada empresa ("Procedimento
-- de interesse", "Convênio"). Os 6 tipos do MVP. RN-CAMPO-01: nunca substituem
-- os campos centrais (etapa, valores, responsável...).

CREATE TABLE IF NOT EXISTS etiqueta (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id  uuid NOT NULL REFERENCES empresa(id),
  nome        text NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 40),
  cor         text NOT NULL DEFAULT '#64748B' CHECK (cor ~ '^#[0-9A-Fa-f]{6}$'),
  criado_em   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS etiqueta_nome_unico ON etiqueta (empresa_id, lower(nome));

CREATE TABLE IF NOT EXISTS contato_etiqueta (
  empresa_id   uuid NOT NULL,
  contato_id   uuid NOT NULL,
  etiqueta_id  uuid NOT NULL,
  criado_em    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (contato_id, etiqueta_id),
  FOREIGN KEY (empresa_id, contato_id)  REFERENCES contato (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, etiqueta_id) REFERENCES etiqueta (empresa_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS contato_etiqueta_etq_idx ON contato_etiqueta (empresa_id, etiqueta_id);

CREATE TABLE IF NOT EXISTS campo_personalizado (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id  uuid NOT NULL REFERENCES empresa(id),
  nome        text NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 60),
  tipo        text NOT NULL CHECK (tipo IN ('texto', 'numero', 'moeda', 'data', 'selecao', 'sim_nao')),
  opcoes      text[] NOT NULL DEFAULT '{}',
  ordem       int NOT NULL DEFAULT 0,
  criado_em   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id),
  CONSTRAINT selecao_tem_opcoes CHECK (tipo <> 'selecao' OR cardinality(opcoes) BETWEEN 1 AND 50)
);
CREATE UNIQUE INDEX IF NOT EXISTS campo_nome_unico ON campo_personalizado (empresa_id, lower(nome));

-- Valor guardado como texto normalizado (número "1234.5", moeda em centavos
-- "120000", data "2026-12-31", sim/não "true"/"false"). Validado pela aplicação
-- conforme o tipo; o tipo não muda depois de criado o campo.
CREATE TABLE IF NOT EXISTS contato_campo_valor (
  empresa_id     uuid NOT NULL,
  contato_id     uuid NOT NULL,
  campo_id       uuid NOT NULL,
  valor          text NOT NULL CHECK (length(valor) <= 1000),
  atualizado_em  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (contato_id, campo_id),
  FOREIGN KEY (empresa_id, contato_id) REFERENCES contato (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, campo_id)   REFERENCES campo_personalizado (empresa_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['etiqueta', 'contato_etiqueta', 'campo_personalizado', 'contato_campo_valor'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS isolamento_tenant ON %I', t);
    EXECUTE format('CREATE POLICY isolamento_tenant ON %I
                      USING (empresa_id = tenant_atual())
                      WITH CHECK (empresa_id = tenant_atual())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;
