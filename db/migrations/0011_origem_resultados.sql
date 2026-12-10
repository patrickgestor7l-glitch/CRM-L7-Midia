-- Migração 0011: origem do lead e painel de resultados.
--
-- 1. contato.fonte — "De onde veio", preenchido pela equipe (Instagram,
--    Indicação...). Não confundir com contato.origem, que é técnico (como o
--    registro entrou no CRM: whatsapp, importacao, cadastro_manual, simulador).
-- 2. oportunidade.encerrada_em — quando virou ganho/perdido. Gravado por
--    gatilho, não pelo código, para nenhum caminho esquecer. Reabrir limpa.
-- 3. origem_do_lead(contato) — a origem exibida e usada no painel:
--    anúncio identificado no WhatsApp (RN-TRACK-02: só com identificador real
--    vindo do provedor, nunca deduzido) > o que a equipe preencheu > o canal.

ALTER TABLE contato ADD COLUMN IF NOT EXISTS fonte text
  CHECK (fonte IS NULL OR length(btrim(fonte)) BETWEEN 1 AND 60);

ALTER TABLE oportunidade ADD COLUMN IF NOT EXISTS encerrada_em timestamptz;

CREATE OR REPLACE FUNCTION marcar_encerramento_oportunidade() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status_comercial IS DISTINCT FROM OLD.status_comercial THEN
    NEW.encerrada_em := CASE WHEN NEW.status_comercial = 'em_aberto' THEN NULL ELSE now() END;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS oportunidade_encerramento ON oportunidade;
CREATE TRIGGER oportunidade_encerramento
  BEFORE INSERT OR UPDATE OF status_comercial ON oportunidade
  FOR EACH ROW EXECUTE FUNCTION marcar_encerramento_oportunidade();

-- Encerradas antes desta migração: a última mudança de status registrada na
-- auditoria; sem registro, a última atualização.
UPDATE oportunidade o
   SET encerrada_em = coalesce(
         (SELECT max(a.ocorrido_em) FROM log_auditoria a
           WHERE a.entidade = 'oportunidade' AND a.entidade_id = o.id AND a.valor_novo ? 'status_comercial'),
         o.atualizado_em)
 WHERE o.status_comercial <> 'em_aberto' AND o.encerrada_em IS NULL;

CREATE INDEX IF NOT EXISTS oportunidade_encerrada_idx ON oportunidade (empresa_id, encerrada_em);
CREATE INDEX IF NOT EXISTS oportunidade_criada_idx ON oportunidade (empresa_id, criada_em);
CREATE INDEX IF NOT EXISTS atribuicao_contato_idx ON atribuicao (empresa_id, contato_id, capturado_em);

-- SECURITY INVOKER (padrão): roda com as permissões e o RLS de quem chama.
CREATE OR REPLACE FUNCTION origem_do_lead(p_contato uuid) RETURNS text
  LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT 'Anúncio: ' || coalesce(nullif(btrim(a.headline), ''), a.source_id, 'sem título')
       FROM atribuicao a
      WHERE a.contato_id = p_contato
        AND (a.ctwa_clid IS NOT NULL OR a.source_id IS NOT NULL OR a.headline IS NOT NULL OR a.source_url IS NOT NULL)
      ORDER BY a.capturado_em
      LIMIT 1),
    (SELECT btrim(ct.fonte) FROM contato ct WHERE ct.id = p_contato AND ct.fonte IS NOT NULL),
    (SELECT CASE ct.origem
              WHEN 'whatsapp'        THEN 'WhatsApp (origem não informada)'
              WHEN 'simulador'       THEN 'Simulação'
              WHEN 'importacao'      THEN 'Planilha importada'
              WHEN 'cadastro_manual' THEN 'Cadastro manual'
              ELSE 'Não informada' END
       FROM contato ct WHERE ct.id = p_contato),
    'Não informada');
$$;

-- A auditoria do contato passa a registrar também a mudança de "De onde veio".
CREATE OR REPLACE FUNCTION registrar_auditoria_contato() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  campos text[] := ARRAY['nome','telefone_e164','email','observacoes','opt_out','fonte'];
  c text;
  antes jsonb := '{}'::jsonb;
  depois jsonb := '{}'::jsonb;
BEGIN
  FOREACH c IN ARRAY campos LOOP
    IF to_jsonb(OLD) -> c IS DISTINCT FROM to_jsonb(NEW) -> c THEN
      antes  := antes  || jsonb_build_object(c, to_jsonb(OLD) -> c);
      depois := depois || jsonb_build_object(c, to_jsonb(NEW) -> c);
    END IF;
  END LOOP;
  IF depois <> '{}'::jsonb THEN
    INSERT INTO log_auditoria (empresa_id, usuario_id, entidade, entidade_id, acao, valor_anterior, valor_novo)
    VALUES (NEW.empresa_id, usuario_atual(), 'contato', NEW.id, 'alterado', antes, depois);
  END IF;
  RETURN NEW;
END $$;
