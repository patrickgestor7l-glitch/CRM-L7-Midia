-- Migração 0014: mensagem agendada e envio em massa (campanha).
--
-- Cada mensagem a sair no futuro é uma linha de envio_programado. No horário,
-- o worker a transforma numa mensagem comum (que segue pela outbox de sempre,
-- com todas as travas de honestidade). Nada sai direto daqui.
--
-- Ritmo do envio em massa — decisão do Patrick (09/12/2026): no máximo 10 por
-- minuto por empresa, com intervalo aleatório. Garantido em dois lugares: os
-- horários já nascem espaçados (4 a 8 s, aleatório) e a reivindicação abaixo
-- recusa passar de 10 em 60 s ou de 1 a cada 4 s, mesmo que o servidor fique
-- parado e haja atraso acumulado.

CREATE TABLE IF NOT EXISTS campanha (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id    uuid NOT NULL REFERENCES empresa(id),
  nome          text NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 80),
  texto         text NOT NULL CHECK (length(btrim(texto)) BETWEEN 1 AND 4000),
  autor_id      uuid NOT NULL,
  criada_em     timestamptz NOT NULL DEFAULT now(),
  cancelada_em  timestamptz,
  UNIQUE (empresa_id, id),
  FOREIGN KEY (empresa_id, autor_id) REFERENCES usuario (empresa_id, id)
);

CREATE TABLE IF NOT EXISTS envio_programado (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id    uuid NOT NULL REFERENCES empresa(id),
  campanha_id   uuid,
  contato_id    uuid NOT NULL,
  conversa_id   uuid,
  texto         text NOT NULL CHECK (length(btrim(texto)) BETWEEN 1 AND 4000),
  enviar_em     timestamptz NOT NULL,
  autor_id      uuid NOT NULL,
  estado        text NOT NULL DEFAULT 'pendente'
                  CHECK (estado IN ('pendente', 'processando', 'enviado', 'cancelado', 'falha')),
  mensagem_id   uuid,
  erro          text,
  tentado_em    timestamptz,
  criado_em     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (empresa_id, campanha_id) REFERENCES campanha (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, contato_id)  REFERENCES contato (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, conversa_id) REFERENCES conversa (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, autor_id)    REFERENCES usuario (empresa_id, id)
);
CREATE INDEX IF NOT EXISTS envio_programado_fila_idx ON envio_programado (enviar_em) WHERE estado = 'pendente';
CREATE INDEX IF NOT EXISTS envio_programado_ritmo_idx ON envio_programado (empresa_id, tentado_em) WHERE campanha_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS envio_programado_conversa_idx ON envio_programado (empresa_id, conversa_id, estado);
CREATE INDEX IF NOT EXISTS envio_programado_campanha_idx ON envio_programado (empresa_id, campanha_id, estado);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['campanha', 'envio_programado'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS isolamento_tenant ON %I', t);
    EXECUTE format('CREATE POLICY isolamento_tenant ON %I
                      USING (empresa_id = tenant_atual())
                      WITH CHECK (empresa_id = tenant_atual())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;

-- Reivindicação cross-tenant (mesmo padrão de envio_reivindicar): devolve só
-- id + empresa; o conteúdo é relido dentro do tenant. Mensagem agendada avulsa
-- sai na hora marcada; de campanha, no máximo 1 por empresa por chamada e só
-- dentro do ritmo.
CREATE OR REPLACE FUNCTION programado_reivindicar(lote int)
RETURNS TABLE (id uuid, empresa_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  -- Processo que caiu no meio: a transação do envio desfez tudo, pode tentar de novo.
  UPDATE envio_programado p SET estado = 'pendente'
   WHERE p.estado = 'processando' AND p.tentado_em < now() - interval '5 minutes';

  RETURN QUERY
  WITH avulsas AS (
    SELECT p.id FROM envio_programado p
     WHERE p.estado = 'pendente' AND p.campanha_id IS NULL AND p.enviar_em <= now()
     ORDER BY p.enviar_em
     FOR UPDATE SKIP LOCKED
     LIMIT lote
  ), candidatas AS (
    SELECT DISTINCT ON (p.empresa_id) p.id, p.empresa_id
      FROM envio_programado p
     WHERE p.estado = 'pendente' AND p.campanha_id IS NOT NULL AND p.enviar_em <= now()
     ORDER BY p.empresa_id, p.enviar_em
  ), de_campanha AS (
    SELECT c.id FROM candidatas c
     WHERE (SELECT count(*) FROM envio_programado q
             WHERE q.empresa_id = c.empresa_id AND q.campanha_id IS NOT NULL
               AND q.tentado_em > now() - interval '60 seconds') < 10
       AND NOT EXISTS (SELECT 1 FROM envio_programado q
             WHERE q.empresa_id = c.empresa_id AND q.campanha_id IS NOT NULL
               AND q.tentado_em > now() - interval '4 seconds')
  )
  UPDATE envio_programado p
     SET estado = 'processando', tentado_em = now()
   WHERE p.id IN (SELECT a.id FROM avulsas a UNION SELECT d.id FROM de_campanha d)
     AND p.estado = 'pendente'
  RETURNING p.id, p.empresa_id;
END $$;

REVOKE ALL ON FUNCTION programado_reivindicar(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION programado_reivindicar(int) TO crm_app;
