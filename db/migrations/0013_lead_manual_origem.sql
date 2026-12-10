-- Migração 0013: "Novo lead" (origem técnica 'lead_manual') aparece como
-- "Cadastro manual" na origem do lead, e não como "Não informada".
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
              WHEN 'lead_manual'     THEN 'Cadastro manual'
              ELSE 'Não informada' END
       FROM contato ct WHERE ct.id = p_contato),
    'Não informada');
$$;
