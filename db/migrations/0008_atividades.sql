-- Migração 0008: atividades e próxima ação (C-08 a C-10, PRD §8).
--
-- Retorno, ligação, reunião, consulta, visita, envio de proposta ou tarefa,
-- presa a um contato (e, quando houver, à oportunidade). O objetivo é que
-- nenhuma oportunidade seja esquecida.
--
-- RN-ATIV-03: "atrasada" NÃO é guardada — é calculada na consulta
-- (pendente com vencimento no passado). Nenhum job precisa atualizar nada.
-- RN-ATIV-04: "não compareceu" é situação própria do agendamento, não texto.

CREATE TABLE IF NOT EXISTS atividade (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id        uuid NOT NULL REFERENCES empresa(id),
  contato_id        uuid NOT NULL,
  oportunidade_id   uuid,
  tipo              text NOT NULL CHECK (tipo IN ('retorno', 'ligacao', 'reuniao', 'consulta', 'visita', 'proposta', 'tarefa')),
  titulo            text CHECK (titulo IS NULL OR length(titulo) <= 200),
  observacoes       text CHECK (observacoes IS NULL OR length(observacoes) <= 5000),
  responsavel_id    uuid,
  vence_em          timestamptz NOT NULL,
  duracao_min       int CHECK (duracao_min IS NULL OR duracao_min BETWEEN 5 AND 1440),
  estado            text NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente', 'concluida', 'cancelada')),
  -- Só para agendamentos (consulta, reunião, visita).
  situacao          text CHECK (situacao IN ('confirmado', 'realizado', 'cancelado', 'nao_compareceu')),
  concluida_em      timestamptz,
  concluida_por_id  uuid,
  criado_por_id     uuid,
  criado_em         timestamptz NOT NULL DEFAULT now(),
  atualizado_em     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id),
  FOREIGN KEY (empresa_id, contato_id)       REFERENCES contato (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, oportunidade_id)  REFERENCES oportunidade (empresa_id, id) ON DELETE CASCADE,
  FOREIGN KEY (empresa_id, responsavel_id)   REFERENCES usuario (empresa_id, id),
  FOREIGN KEY (empresa_id, concluida_por_id) REFERENCES usuario (empresa_id, id),
  FOREIGN KEY (empresa_id, criado_por_id)    REFERENCES usuario (empresa_id, id),
  CONSTRAINT situacao_so_em_agendamento CHECK (situacao IS NULL OR tipo IN ('consulta', 'reuniao', 'visita')),
  CONSTRAINT concluida_tem_data CHECK (estado <> 'concluida' OR concluida_em IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS atividade_agenda_idx ON atividade (empresa_id, estado, vence_em);
CREATE INDEX IF NOT EXISTS atividade_contato_idx ON atividade (empresa_id, contato_id);
CREATE INDEX IF NOT EXISTS atividade_op_idx ON atividade (empresa_id, oportunidade_id) WHERE estado = 'pendente';

DROP TRIGGER IF EXISTS atividade_atualizado ON atividade;
CREATE TRIGGER atividade_atualizado BEFORE UPDATE ON atividade
  FOR EACH ROW EXECUTE FUNCTION tocar_atualizado_em();

ALTER TABLE atividade ENABLE ROW LEVEL SECURITY;
ALTER TABLE atividade FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS isolamento_tenant ON atividade;
CREATE POLICY isolamento_tenant ON atividade
  USING (empresa_id = tenant_atual())
  WITH CHECK (empresa_id = tenant_atual());
GRANT SELECT, INSERT, UPDATE, DELETE ON atividade TO crm_app;
