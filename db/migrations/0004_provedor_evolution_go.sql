-- Migração 0004: segundo provedor de WhatsApp (Evolution Go), opcional.
--
-- A Uazapi continua suportada e inalterada. Esta migração só amplia a lista de
-- provedores aceitos na coluna `provedor` para incluir 'evolution_go'. Cada
-- instância guarda o seu próprio provedor, então instâncias já existentes
-- (uazapi) seguem funcionando mesmo que o servidor passe a usar outro provedor
-- para novas conexões.
ALTER TABLE instancia_whatsapp DROP CONSTRAINT IF EXISTS instancia_whatsapp_provedor_check;
ALTER TABLE instancia_whatsapp
  ADD CONSTRAINT instancia_whatsapp_provedor_check
  CHECK (provedor IN ('uazapi', 'evolution_go', 'simulador'));
