-- Migração 0015: registro de eventos de conversão (C-12) e entrega ao Meta.
--
-- RN-TRACK-01: o CRM é o registro; o Meta recebe uma CÓPIA. Falha na entrega
-- nunca afeta a venda. RN-EVT-04: chave de dedupe (empresa, oportunidade,
-- tipo, sequência) — reabrir e ganhar de novo, clicar duas vezes ou reprocessar
-- não gera conversão duplicada (a sequência só sobe por intenção deliberada).
--
-- Caminho usado (Evolution API, sem Cloud API oficial): Conversions API comum
-- com action_source "chat" e telefone com hash SHA-256. O caminho
-- "business_messaging" com ctwa_clid exige a Cloud API oficial (DEC-12,
-- camada 2) e não é usado aqui. O Meta casa o telefone com a conta da pessoa
-- quando consegue — nem toda venda será ligada a um anúncio.

CREATE TABLE IF NOT EXISTS integracao_meta (
  empresa_id      uuid PRIMARY KEY REFERENCES empresa(id),
  dataset_id      text NOT NULL CHECK (dataset_id ~ '^[0-9]{5,25}$'),
  -- Token cifrado (envelope AES-256-GCM, DEC-20). Nunca volta para a tela.
  token_cifrado   text NOT NULL,
  ativa           boolean NOT NULL DEFAULT true,
  atualizado_em   timestamptz NOT NULL DEFAULT now(),
  atualizado_por  uuid,
  FOREIGN KEY (empresa_id, atualizado_por) REFERENCES usuario (empresa_id, id)
);

CREATE TABLE IF NOT EXISTS evento_conversao (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id       uuid NOT NULL REFERENCES empresa(id),
  oportunidade_id  uuid NOT NULL,
  contato_id       uuid NOT NULL,
  tipo             text NOT NULL CHECK (tipo IN ('purchase')),
  sequencia        int NOT NULL DEFAULT 1 CHECK (sequencia >= 1),
  valor_cents      bigint,
  moeda            char(3) NOT NULL DEFAULT 'BRL',
  ocorrido_em      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id),
  UNIQUE (empresa_id, oportunidade_id, tipo, sequencia),
  FOREIGN KEY (empresa_id, oportunidade_id) REFERENCES oportunidade (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, contato_id)      REFERENCES contato (empresa_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS entrega_conversao (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id     uuid NOT NULL REFERENCES empresa(id),
  evento_id      uuid NOT NULL,
  destino        text NOT NULL CHECK (destino IN ('meta')),
  estado         text NOT NULL DEFAULT 'pendente'
                   CHECK (estado IN ('pendente', 'processando', 'enviado', 'falha', 'ignorado')),
  tentativas     int NOT NULL DEFAULT 0,
  proxima_em     timestamptz NOT NULL DEFAULT now(),
  erro           text,
  enviado_em     timestamptz,
  atualizado_em  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (evento_id, destino),
  FOREIGN KEY (empresa_id, evento_id) REFERENCES evento_conversao (empresa_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS entrega_conversao_fila_idx ON entrega_conversao (proxima_em) WHERE estado = 'pendente';
CREATE INDEX IF NOT EXISTS entrega_conversao_empresa_idx ON entrega_conversao (empresa_id, atualizado_em DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['integracao_meta', 'evento_conversao', 'entrega_conversao'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS isolamento_tenant ON %I', t);
    EXECUTE format('CREATE POLICY isolamento_tenant ON %I
                      USING (empresa_id = tenant_atual())
                      WITH CHECK (empresa_id = tenant_atual())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;

-- Venda ganha → evento (sempre) → entrega ao Meta (se a integração está ligada).
CREATE OR REPLACE FUNCTION registrar_conversao_venda() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ev uuid;
BEGIN
  IF NEW.status_comercial = 'ganho' AND (TG_OP = 'INSERT' OR OLD.status_comercial IS DISTINCT FROM 'ganho') THEN
    INSERT INTO evento_conversao (empresa_id, oportunidade_id, contato_id, tipo, sequencia, valor_cents, moeda)
    VALUES (NEW.empresa_id, NEW.id, NEW.contato_id, 'purchase', 1, NEW.valor_fechado_cents, NEW.moeda)
    ON CONFLICT (empresa_id, oportunidade_id, tipo, sequencia) DO NOTHING
    RETURNING id INTO ev;
    IF ev IS NOT NULL AND EXISTS (SELECT 1 FROM integracao_meta m WHERE m.empresa_id = NEW.empresa_id AND m.ativa) THEN
      INSERT INTO entrega_conversao (empresa_id, evento_id, destino) VALUES (NEW.empresa_id, ev, 'meta')
      ON CONFLICT (evento_id, destino) DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS registrar_conversao_venda ON oportunidade;
CREATE TRIGGER registrar_conversao_venda
  AFTER INSERT OR UPDATE OF status_comercial ON oportunidade
  FOR EACH ROW EXECUTE FUNCTION registrar_conversao_venda();

-- Reivindicação cross-tenant (mesmo padrão de envio_reivindicar).
CREATE OR REPLACE FUNCTION conversao_reivindicar(lote int)
RETURNS TABLE (id uuid, empresa_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  UPDATE entrega_conversao e SET estado = 'pendente'
   WHERE e.estado = 'processando' AND e.atualizado_em < now() - interval '5 minutes';

  RETURN QUERY
  WITH alvo AS (
    SELECT e.id FROM entrega_conversao e
     WHERE e.estado = 'pendente' AND e.proxima_em <= now()
     ORDER BY e.proxima_em
     FOR UPDATE SKIP LOCKED
     LIMIT lote
  )
  UPDATE entrega_conversao e
     SET estado = 'processando', tentativas = e.tentativas + 1, atualizado_em = now()
   WHERE e.id IN (SELECT a.id FROM alvo a)
  RETURNING e.id, e.empresa_id;
END $$;

REVOKE ALL ON FUNCTION conversao_reivindicar(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION conversao_reivindicar(int) TO crm_app;
