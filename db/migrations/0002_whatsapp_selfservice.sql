-- Migração 0002: colunas para integração self-service com Uazapi.
-- Cada empresa pode criar, conectar e desconectar sua instância WhatsApp
-- diretamente pelo CRM, sem intervenção manual.

ALTER TABLE instancia_whatsapp
  ADD COLUMN IF NOT EXISTS status_conexao text NOT NULL DEFAULT 'desconectado'
    CHECK (status_conexao IN ('desconectado', 'conectando', 'conectado', 'hibernado')),
  ADD COLUMN IF NOT EXISTS jid text,
  ADD COLUMN IF NOT EXISTS webhook_configurado boolean NOT NULL DEFAULT false;

-- Atualizar estado das instâncias simulador já existentes: elas não precisam
-- de conexão WhatsApp real, então ficam "conectado" por definição.
UPDATE instancia_whatsapp
   SET status_conexao = 'conectado'
 WHERE provedor = 'simulador';

-- Permitir que o estado 'desconhecido' (antigo default) continue válido nas
-- instâncias legadas até migração manual.
ALTER TABLE instancia_whatsapp
  DROP CONSTRAINT IF EXISTS instancia_whatsapp_estado_check;

ALTER TABLE instancia_whatsapp
  ADD CONSTRAINT instancia_whatsapp_estado_check
    CHECK (estado IN ('ativa', 'desativada', 'desconhecido', 'simulado'));
