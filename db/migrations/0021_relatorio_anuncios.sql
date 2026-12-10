-- 0021 — Relatório semanal de anúncios enviado ao grupo do cliente no WhatsApp.
--
-- A agência gera o relatório dos últimos 7 dias no painel de anúncios, edita
-- se quiser e manda para o grupo do cliente. A mensagem SAI DO NÚMERO DA
-- AGÊNCIA (decisão do Patrick), por isso aqui só fica, por cliente, QUAL grupo
-- recebe — o identificador do grupo no WhatsApp (…@g.us), não é segredo.

CREATE TABLE relatorio_anuncios_grupo (
  empresa_id       uuid PRIMARY KEY REFERENCES empresa(id),
  grupo_jid        text NOT NULL CHECK (grupo_jid ~ '^[0-9]{6,40}(-[0-9]{6,20})?@g\.us$'),
  grupo_nome       text CHECK (grupo_nome IS NULL OR length(grupo_nome) <= 200),
  atualizado_em    timestamptz NOT NULL DEFAULT now(),
  ultimo_envio_em  timestamptz
);
ALTER TABLE relatorio_anuncios_grupo ENABLE ROW LEVEL SECURITY;
ALTER TABLE relatorio_anuncios_grupo FORCE ROW LEVEL SECURITY;
CREATE POLICY isolamento_tenant ON relatorio_anuncios_grupo
  USING (empresa_id = tenant_atual()) WITH CHECK (empresa_id = tenant_atual());
GRANT SELECT, INSERT, UPDATE, DELETE ON relatorio_anuncios_grupo TO crm_app;
