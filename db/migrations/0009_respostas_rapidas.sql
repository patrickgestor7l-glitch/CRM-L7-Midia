-- Migração 0009: respostas rápidas (I-09).
--
-- Mensagens prontas da empresa (preço, endereço, como agendar...), inseridas
-- na caixa de entrada digitando "/atalho". Aceitam variáveis como {{nome}},
-- trocadas na tela antes de enviar. Só texto: nada de arquivo guardado aqui.

CREATE TABLE IF NOT EXISTS resposta_rapida (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id     uuid NOT NULL REFERENCES empresa(id),
  atalho         text NOT NULL CHECK (atalho ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  titulo         text NOT NULL CHECK (length(btrim(titulo)) BETWEEN 1 AND 80),
  texto          text NOT NULL CHECK (length(btrim(texto)) BETWEEN 1 AND 4000),
  criado_por_id  uuid,
  criado_em      timestamptz NOT NULL DEFAULT now(),
  atualizado_em  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id),
  UNIQUE (empresa_id, atalho),
  FOREIGN KEY (empresa_id, criado_por_id) REFERENCES usuario (empresa_id, id)
);

DROP TRIGGER IF EXISTS resposta_rapida_atualizado ON resposta_rapida;
CREATE TRIGGER resposta_rapida_atualizado BEFORE UPDATE ON resposta_rapida
  FOR EACH ROW EXECUTE FUNCTION tocar_atualizado_em();

ALTER TABLE resposta_rapida ENABLE ROW LEVEL SECURITY;
ALTER TABLE resposta_rapida FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS isolamento_tenant ON resposta_rapida;
CREATE POLICY isolamento_tenant ON resposta_rapida
  USING (empresa_id = tenant_atual())
  WITH CHECK (empresa_id = tenant_atual());
GRANT SELECT, INSERT, UPDATE, DELETE ON resposta_rapida TO crm_app;
