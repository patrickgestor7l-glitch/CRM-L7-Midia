-- Migração 0012: distribuição automática de leads (rodízio).
--
-- Decisão do Patrick (09/12/2026): rodízio entre TODOS os que recebem leads,
-- estejam ou não com o CRM aberto. Quem recebe é marcado por pessoa
-- (usuario.recebe_leads); por padrão, os atendentes. Desligada até a
-- administração ligar — nada muda para quem não usa.

ALTER TABLE usuario ADD COLUMN IF NOT EXISTS recebe_leads boolean;
UPDATE usuario SET recebe_leads = (papel = 'atendente') WHERE recebe_leads IS NULL;
ALTER TABLE usuario ALTER COLUMN recebe_leads SET NOT NULL;

-- Usuário novo: atendente entra no rodízio sozinho; administração/supervisão não.
CREATE OR REPLACE FUNCTION padrao_recebe_leads() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.recebe_leads IS NULL THEN NEW.recebe_leads := (NEW.papel = 'atendente'); END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS usuario_recebe_leads ON usuario;
CREATE TRIGGER usuario_recebe_leads BEFORE INSERT ON usuario
  FOR EACH ROW EXECUTE FUNCTION padrao_recebe_leads();

CREATE TABLE IF NOT EXISTS distribuicao_leads (
  empresa_id          uuid PRIMARY KEY REFERENCES empresa(id),
  ativa               boolean NOT NULL DEFAULT false,
  -- Último que recebeu: o próximo é o seguinte na ordem (nome, id).
  ultimo_usuario_id   uuid,
  atualizado_em       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (empresa_id, ultimo_usuario_id) REFERENCES usuario (empresa_id, id) ON DELETE SET NULL (ultimo_usuario_id)
);

ALTER TABLE distribuicao_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE distribuicao_leads FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS isolamento_tenant ON distribuicao_leads;
CREATE POLICY isolamento_tenant ON distribuicao_leads
  USING (empresa_id = tenant_atual()) WITH CHECK (empresa_id = tenant_atual());
GRANT SELECT, INSERT, UPDATE ON distribuicao_leads TO crm_app;
