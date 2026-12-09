-- Migração 0005: Evolution API (v2) como provedor de WhatsApp, opcional.
--
-- Acrescenta 'evolution_api' à lista de provedores aceitos. Uazapi e Evolution Go
-- seguem como estavam; cada instância guarda o seu próprio provedor.
ALTER TABLE instancia_whatsapp DROP CONSTRAINT IF EXISTS instancia_whatsapp_provedor_check;
ALTER TABLE instancia_whatsapp
  ADD CONSTRAINT instancia_whatsapp_provedor_check
  CHECK (provedor IN ('uazapi', 'evolution_go', 'evolution_api', 'simulador'));
