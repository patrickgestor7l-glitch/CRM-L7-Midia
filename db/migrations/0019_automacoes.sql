-- 0019 — Automações de mensagem configuráveis pelo cliente.
--
-- Um motor só para cinco tipos (decisão do Patrick, 10/12/2026: tudo opcional,
-- desligado por padrão e 100% configurável — mensagens, tempos, gatilhos e
-- quando parar):
--   lembrete_agendamento — X tempo antes de uma consulta/reunião/visita;
--                          resposta do lead pode confirmar ou pedir remarcação.
--   follow_up            — lead não respondeu: sequência de mensagens.
--   fora_horario         — mensagem que chega fora do horário de atendimento.
--   boas_vindas          — primeira mensagem de um contato novo.
--   pos_venda            — venda ganha (ou chegada numa etapa): avaliação, retorno.
--
-- Como funciona (para não "bugar"):
--   * Cada disparo é uma EXECUÇÃO (automacao_execucao) com chave única — o
--     mesmo gatilho nunca dispara duas vezes.
--   * Cada mensagem da execução vira um envio_programado comum: sai pela mesma
--     porta das mensagens agendadas (outbox, travas de honestidade, opt-out).
--   * Na hora de sair, as condições de parada são conferidas DE NOVO. Se o lead
--     respondeu, a venda foi perdida, a consulta mudou etc., a mensagem é
--     cancelada e a execução para, com o motivo anotado.
--   * Ligar uma automação não dispara para o passado: só vale para o que
--     acontecer depois de ligada (ativada_em).

CREATE TABLE automacao (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id     uuid NOT NULL REFERENCES empresa(id),
  tipo           text NOT NULL CHECK (tipo IN ('lembrete_agendamento', 'follow_up', 'fora_horario', 'boas_vindas', 'pos_venda')),
  nome           text NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 80),
  ativa          boolean NOT NULL DEFAULT false,
  ativada_em     timestamptz,
  -- Gatilho, filtros, horário, condições de parada. Validado pela aplicação
  -- (server/compartilhado/automacoes.ts) — formato versionado por tipo.
  config         jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Passos: [{ "esperaMin": 1440, "texto": "..." }, ...] (1 a 10).
  passos         jsonb NOT NULL CHECK (jsonb_typeof(passos) = 'array' AND jsonb_array_length(passos) BETWEEN 1 AND 10),
  criada_por     uuid,
  criada_em      timestamptz NOT NULL DEFAULT now(),
  atualizada_em  timestamptz NOT NULL DEFAULT now(),
  excluida_em    timestamptz,
  UNIQUE (empresa_id, id),
  FOREIGN KEY (empresa_id, criada_por) REFERENCES usuario (empresa_id, id),
  CHECK (NOT ativa OR ativada_em IS NOT NULL)
);
CREATE INDEX automacao_ativas_idx ON automacao (empresa_id, tipo) WHERE ativa AND excluida_em IS NULL;

CREATE TABLE automacao_execucao (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id       uuid NOT NULL REFERENCES empresa(id),
  automacao_id     uuid NOT NULL,
  contato_id       uuid NOT NULL,
  conversa_id      uuid,
  oportunidade_id  uuid,
  atividade_id     uuid,
  -- O que disparou (mensagem, atividade+horário, venda...). Única por automação.
  chave            text NOT NULL,
  -- Momento de referência dos tempos (horário da consulta, última mensagem, venda).
  base_em          timestamptz NOT NULL,
  estado           text NOT NULL DEFAULT 'ativa' CHECK (estado IN ('ativa', 'concluida', 'parada')),
  motivo_parada    text,
  iniciada_em      timestamptz NOT NULL DEFAULT now(),
  encerrada_em     timestamptz,
  UNIQUE (empresa_id, id),
  UNIQUE (automacao_id, chave),
  FOREIGN KEY (empresa_id, automacao_id)    REFERENCES automacao (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, contato_id)      REFERENCES contato (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, conversa_id)     REFERENCES conversa (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, oportunidade_id) REFERENCES oportunidade (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, atividade_id)    REFERENCES atividade (empresa_id, id) ON DELETE CASCADE
);
CREATE INDEX automacao_execucao_contato_idx ON automacao_execucao (empresa_id, contato_id, estado);
CREATE INDEX automacao_execucao_aut_idx ON automacao_execucao (empresa_id, automacao_id, iniciada_em DESC);

-- Mensagens das automações passam pela fila de envios programados.
ALTER TABLE envio_programado ADD COLUMN automacao_execucao_id uuid;
ALTER TABLE envio_programado ADD COLUMN passo int;
ALTER TABLE envio_programado ADD CONSTRAINT envio_programado_execucao_fk
  FOREIGN KEY (empresa_id, automacao_execucao_id) REFERENCES automacao_execucao (empresa_id, id) ON DELETE CASCADE;
ALTER TABLE envio_programado ALTER COLUMN autor_id DROP NOT NULL;
ALTER TABLE envio_programado ADD CONSTRAINT envio_programado_tem_autor
  CHECK (autor_id IS NOT NULL OR automacao_execucao_id IS NOT NULL);
CREATE INDEX envio_programado_execucao_idx ON envio_programado (empresa_id, automacao_execucao_id) WHERE automacao_execucao_id IS NOT NULL;

-- A mensagem enviada por automação diz de qual automação veio (aparece na conversa).
ALTER TABLE mensagem ADD COLUMN automacao_id uuid;
ALTER TABLE mensagem ADD CONSTRAINT mensagem_automacao_fk
  FOREIGN KEY (empresa_id, automacao_id) REFERENCES automacao (empresa_id, id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['automacao', 'automacao_execucao'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY isolamento_tenant ON %I
                      USING (empresa_id = tenant_atual())
                      WITH CHECK (empresa_id = tenant_atual())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;

-- Quais empresas têm automação ligada (cross-tenant, só ids — o resto é lido
-- dentro do tenant, como em programado_reivindicar).
CREATE FUNCTION automacao_empresas_ativas()
RETURNS TABLE (empresa_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT a.empresa_id FROM automacao a
    JOIN empresa e ON e.id = a.empresa_id
   WHERE a.ativa AND a.excluida_em IS NULL AND e.bloqueada_em IS NULL
$$;
REVOKE ALL ON FUNCTION automacao_empresas_ativas() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION automacao_empresas_ativas() TO crm_app;
