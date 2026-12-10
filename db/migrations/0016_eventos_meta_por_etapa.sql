-- Migração 0016: eventos do Meta configuráveis, ligados às etapas do funil.
--
-- Adaptado do rastreamento do sistema antigo (vivid-revenue-view, meta-capi):
-- lá os eventos eram fixos no código (Schedule, ReuniaoRealizada, LeadPerdido…),
-- disparados UMA VEZ por lead quando ele chegava àquela etapa OU A UMA MAIS
-- ADIANTE (max_stage_rank). Aqui as mesmas regras viram cadastro da empresa:
-- nome do evento + gatilho (etapa / ganho / perdido) + valor.
--
-- A venda ganha continua indo como "Purchase" automaticamente (0015); por isso
-- nenhuma regra pode se chamar Purchase.

CREATE TABLE IF NOT EXISTS regra_evento_meta (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id    uuid NOT NULL REFERENCES empresa(id),
  nome_evento   text NOT NULL CHECK (nome_evento ~ '^[A-Za-z][A-Za-z0-9_]{1,39}$' AND lower(nome_evento) <> 'purchase'),
  gatilho       text NOT NULL CHECK (gatilho IN ('etapa', 'ganho', 'perdido')),
  -- Só para gatilho 'etapa': dispara ao chegar nesta etapa ou numa mais adiante do mesmo funil.
  etapa_id      uuid,
  valor_modo    text NOT NULL DEFAULT 'nenhum' CHECK (valor_modo IN ('nenhum', 'fixo', 'oportunidade')),
  valor_cents   bigint CHECK (valor_cents >= 0),
  ativa         boolean NOT NULL DEFAULT true,
  criada_em     timestamptz NOT NULL DEFAULT now(),
  excluida_em   timestamptz,
  UNIQUE (empresa_id, id),
  FOREIGN KEY (empresa_id, etapa_id) REFERENCES etapa (empresa_id, id),
  CHECK ((gatilho = 'etapa') = (etapa_id IS NOT NULL)),
  CHECK (valor_modo <> 'fixo' OR valor_cents IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS regra_evento_meta_empresa_idx ON regra_evento_meta (empresa_id) WHERE excluida_em IS NULL;

ALTER TABLE regra_evento_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE regra_evento_meta FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS isolamento_tenant ON regra_evento_meta;
CREATE POLICY isolamento_tenant ON regra_evento_meta
  USING (empresa_id = tenant_atual()) WITH CHECK (empresa_id = tenant_atual());
GRANT SELECT, INSERT, UPDATE, DELETE ON regra_evento_meta TO crm_app;

-- Evento de regra: guarda o nome no momento do disparo (renomear a regra depois
-- não muda o que já foi para o Meta). Uma vez por oportunidade e regra.
ALTER TABLE evento_conversao ADD COLUMN IF NOT EXISTS regra_id uuid;
ALTER TABLE evento_conversao ADD COLUMN IF NOT EXISTS nome_evento text;
ALTER TABLE evento_conversao DROP CONSTRAINT IF EXISTS evento_conversao_tipo_check;
ALTER TABLE evento_conversao ADD CONSTRAINT evento_conversao_tipo_check CHECK (tipo IN ('purchase', 'regra'));
ALTER TABLE evento_conversao DROP CONSTRAINT IF EXISTS evento_conversao_regra_coerente;
ALTER TABLE evento_conversao ADD CONSTRAINT evento_conversao_regra_coerente
  CHECK ((tipo = 'regra') = (regra_id IS NOT NULL AND nome_evento IS NOT NULL));
ALTER TABLE evento_conversao DROP CONSTRAINT IF EXISTS evento_conversao_regra_fk;
ALTER TABLE evento_conversao ADD CONSTRAINT evento_conversao_regra_fk
  FOREIGN KEY (empresa_id, regra_id) REFERENCES regra_evento_meta (empresa_id, id);
-- A chave de dedupe da venda (0015) passa a valer só para a venda; eventos de
-- regra têm a própria (uma vez por oportunidade e regra).
ALTER TABLE evento_conversao DROP CONSTRAINT IF EXISTS evento_conversao_empresa_id_oportunidade_id_tipo_sequencia_key;
CREATE UNIQUE INDEX IF NOT EXISTS evento_conversao_dedupe_venda
  ON evento_conversao (empresa_id, oportunidade_id, tipo, sequencia) WHERE tipo = 'purchase';

CREATE OR REPLACE FUNCTION registrar_conversao_venda() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ev uuid;
BEGIN
  IF NEW.status_comercial = 'ganho' AND (TG_OP = 'INSERT' OR OLD.status_comercial IS DISTINCT FROM 'ganho') THEN
    INSERT INTO evento_conversao (empresa_id, oportunidade_id, contato_id, tipo, sequencia, valor_cents, moeda)
    VALUES (NEW.empresa_id, NEW.id, NEW.contato_id, 'purchase', 1, NEW.valor_fechado_cents, NEW.moeda)
    ON CONFLICT (empresa_id, oportunidade_id, tipo, sequencia) WHERE tipo = 'purchase' DO NOTHING
    RETURNING id INTO ev;
    IF ev IS NOT NULL AND EXISTS (SELECT 1 FROM integracao_meta m WHERE m.empresa_id = NEW.empresa_id AND m.ativa) THEN
      INSERT INTO entrega_conversao (empresa_id, evento_id, destino) VALUES (NEW.empresa_id, ev, 'meta')
      ON CONFLICT (evento_id, destino) DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS evento_conversao_uma_vez_por_regra
  ON evento_conversao (empresa_id, oportunidade_id, regra_id) WHERE regra_id IS NOT NULL;

CREATE OR REPLACE FUNCTION disparar_regras_meta() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r record;
  ev uuid;
  ordem_atual int;
  integra boolean;
BEGIN
  SELECT ordem INTO ordem_atual FROM etapa WHERE id = NEW.etapa_id;
  integra := EXISTS (SELECT 1 FROM integracao_meta m WHERE m.empresa_id = NEW.empresa_id AND m.ativa);

  FOR r IN
    SELECT g.* FROM regra_evento_meta g
     LEFT JOIN etapa e ON e.id = g.etapa_id
     WHERE g.empresa_id = NEW.empresa_id AND g.ativa AND g.excluida_em IS NULL
       AND (
         (g.gatilho = 'etapa' AND e.pipeline_id = NEW.pipeline_id AND e.ordem <= ordem_atual
            AND (TG_OP = 'INSERT' OR OLD.etapa_id IS DISTINCT FROM NEW.etapa_id OR OLD.pipeline_id IS DISTINCT FROM NEW.pipeline_id))
         OR (g.gatilho = 'ganho'   AND NEW.status_comercial = 'ganho'
            AND (TG_OP = 'INSERT' OR OLD.status_comercial IS DISTINCT FROM 'ganho'))
         OR (g.gatilho = 'perdido' AND NEW.status_comercial = 'perdido'
            AND (TG_OP = 'INSERT' OR OLD.status_comercial IS DISTINCT FROM 'perdido'))
       )
  LOOP
    ev := NULL;
    INSERT INTO evento_conversao (empresa_id, oportunidade_id, contato_id, tipo, regra_id, nome_evento, valor_cents, moeda)
    VALUES (NEW.empresa_id, NEW.id, NEW.contato_id, 'regra', r.id, r.nome_evento,
            CASE r.valor_modo
              WHEN 'fixo' THEN r.valor_cents
              WHEN 'oportunidade' THEN coalesce(NEW.valor_fechado_cents, NEW.valor_proposta_cents, NEW.valor_estimado_cents)
            END,
            NEW.moeda)
    ON CONFLICT (empresa_id, oportunidade_id, regra_id) WHERE regra_id IS NOT NULL DO NOTHING
    RETURNING id INTO ev;
    IF ev IS NOT NULL AND integra THEN
      INSERT INTO entrega_conversao (empresa_id, evento_id, destino) VALUES (NEW.empresa_id, ev, 'meta')
      ON CONFLICT (evento_id, destino) DO NOTHING;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS disparar_regras_meta ON oportunidade;
CREATE TRIGGER disparar_regras_meta
  AFTER INSERT OR UPDATE OF etapa_id, pipeline_id, status_comercial ON oportunidade
  FOR EACH ROW EXECUTE FUNCTION disparar_regras_meta();
