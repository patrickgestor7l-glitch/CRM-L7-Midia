-- Migração 0007: vários funis por empresa, com etapas editáveis.
--
-- Funil e etapa apagados pela tela NÃO saem do banco: ganham a data em que
-- foram excluídos e somem das telas. Motivo: o histórico de etapa de cada
-- oportunidade (apêndice que a aplicação não pode alterar) aponta para as
-- etapas pelas quais o lead passou — "Movido para Agendado" precisa continuar
-- legível depois que "Agendado" deixar de existir.

ALTER TABLE pipeline ADD COLUMN IF NOT EXISTS excluido_em timestamptz;
ALTER TABLE pipeline ADD COLUMN IF NOT EXISTS ordem int NOT NULL DEFAULT 0;
ALTER TABLE etapa    ADD COLUMN IF NOT EXISTS excluida_em timestamptz;

-- O funil principal (onde entra o lead novo do WhatsApp) nunca é um excluído.
ALTER TABLE pipeline DROP CONSTRAINT IF EXISTS principal_nao_excluido;
ALTER TABLE pipeline ADD CONSTRAINT principal_nao_excluido CHECK (NOT (padrao AND excluido_em IS NOT NULL));

-- A ordem só precisa ser única entre as etapas que existem; as excluídas
-- guardam a posição que tinham.
ALTER TABLE etapa DROP CONSTRAINT IF EXISTS etapa_pipeline_id_ordem_key;
CREATE UNIQUE INDEX IF NOT EXISTS etapa_ordem_ativa ON etapa (pipeline_id, ordem) WHERE excluida_em IS NULL;

-- Nome de funil não se repete entre os que existem (evita dois "Botox" na lista).
CREATE UNIQUE INDEX IF NOT EXISTS pipeline_nome_ativo ON pipeline (empresa_id, lower(nome)) WHERE excluido_em IS NULL;
