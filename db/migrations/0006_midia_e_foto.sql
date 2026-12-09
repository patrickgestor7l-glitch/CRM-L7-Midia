-- Migração 0006: mídia (imagem, áudio, vídeo, documento) e foto de perfil.
--
-- Decisão do produto (10/12/2026): o CRM NÃO guarda os arquivos de mídia.
-- Guarda só os metadados e a REFERÊNCIA da mensagem no provedor; o arquivo é
-- buscado na hora em que alguém abre a conversa (com uma cópia temporária que
-- se apaga sozinha). A única coisa binária que fica é a miniatura que o próprio
-- WhatsApp manda junto com fotos e vídeos — poucos KB, para a conversa sempre
-- ter uma prévia mesmo quando o arquivo original não estiver mais disponível.

ALTER TABLE mensagem
  ADD COLUMN IF NOT EXISTS midia_tipo text
    CHECK (midia_tipo IN ('imagem', 'audio', 'video', 'documento', 'figurinha')),
  ADD COLUMN IF NOT EXISTS midia_mime       text,
  ADD COLUMN IF NOT EXISTS midia_nome       text,
  ADD COLUMN IF NOT EXISTS midia_bytes      bigint,
  ADD COLUMN IF NOT EXISTS midia_duracao_s  int,
  -- Miniatura JPEG do próprio WhatsApp. Limite físico: nunca vira depósito de arquivo.
  ADD COLUMN IF NOT EXISTS midia_miniatura  bytea
    CHECK (midia_miniatura IS NULL OR octet_length(midia_miniatura) <= 65536),
  -- Referência para buscar o arquivo no provedor (chave da mensagem), não o arquivo.
  ADD COLUMN IF NOT EXISTS midia_ref        jsonb;

-- Arquivo que o atendente anexou, guardado SÓ até o envio ser concluído (ou
-- falhar de vez). O worker apaga a linha logo depois: é uma fila, não um acervo.
CREATE TABLE IF NOT EXISTS mensagem_anexo_envio (
  mensagem_id  uuid PRIMARY KEY,
  empresa_id   uuid NOT NULL,
  conteudo     bytea NOT NULL CHECK (octet_length(conteudo) <= 16 * 1024 * 1024),
  criado_em    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (empresa_id, mensagem_id) REFERENCES mensagem (empresa_id, id) ON DELETE CASCADE
);

-- Foto de perfil: só o ENDEREÇO informado pelo provedor e quando foi conferido.
-- Fica fora da tabela contato para não mexer no "atualizado em" nem na
-- auditoria do contato a cada conferência.
CREATE TABLE IF NOT EXISTS contato_foto (
  contato_id     uuid PRIMARY KEY,
  empresa_id     uuid NOT NULL,
  url            text,
  verificado_em  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (empresa_id, contato_id) REFERENCES contato (empresa_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mensagem_anexo_envio', 'contato_foto'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY isolamento_tenant ON %I
                      USING (empresa_id = tenant_atual())
                      WITH CHECK (empresa_id = tenant_atual())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;

-- "Marcar como lida" sem responder: tira a conversa de "aguardando resposta".
-- Uma nova mensagem do contato limpa a marca (volta a aguardar).
ALTER TABLE conversa ADD COLUMN IF NOT EXISTS lida_em timestamptz;
