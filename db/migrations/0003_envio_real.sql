-- Migração 0003: envio real de mensagens pela interface.
--
-- Até aqui a interface só registrava nota interna ou resposta SIMULADA — o
-- CHECK interface_sem_envio_real garantia que nada se passasse por enviado de
-- verdade. Agora o CRM envia de fato pelo WhatsApp (via Uazapi), mas a
-- honestidade continua garantida NO BANCO: uma mensagem da interface que não é
-- nota nem simulada só pode existir se de fato entrou no pipeline de envio
-- real (tem envio_estado). "Enviado" nunca é um campo que a interface escreve
-- à toa — é o desfecho de um despacho que realmente aconteceu.

-- ─────────────── Outbox durável (a própria linha da mensagem) ───────────────
-- A mensagem é persistida ANTES de qualquer chamada externa. Se o processo cair
-- no meio, a linha pendente sobrevive e o worker a despacha ao voltar.
ALTER TABLE mensagem
  ADD COLUMN IF NOT EXISTS envio_estado     text
    CHECK (envio_estado IN ('pendente', 'enviando', 'enviado', 'falha')),
  ADD COLUMN IF NOT EXISTS envio_tentativas int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS envio_erro       text,
  ADD COLUMN IF NOT EXISTS envio_proxima_em timestamptz;

-- ─────────────── Troca da trava de honestidade ───────────────
ALTER TABLE mensagem DROP CONSTRAINT IF EXISTS interface_sem_envio_real;

-- Uma mensagem da interface é: nota interna, OU simulada, OU uma saída real que
-- passou pela outbox (envio_estado preenchido). Não há quarta opção.
ALTER TABLE mensagem
  ADD CONSTRAINT interface_real_tem_envio CHECK (
    origem <> 'interface' OR nota_interna OR simulada OR envio_estado IS NOT NULL);

-- envio_estado só existe para saída real registrada pela interface: nunca numa
-- mensagem recebida (webhook), simulada, nota, ou de entrada.
ALTER TABLE mensagem
  ADD CONSTRAINT envio_estado_so_saida_real CHECK (
    envio_estado IS NULL
    OR (origem = 'interface' AND direcao = 'saida' AND simulada = false AND nota_interna = false));

-- Índice do worker: pega os prontos para despacho, em ordem de chegada.
CREATE INDEX IF NOT EXISTS mensagem_envio_fila_idx
  ON mensagem (envio_proxima_em)
  WHERE envio_estado = 'pendente';

-- ─────────────── Reivindicação cross-tenant (SECURITY DEFINER) ───────────────
-- O worker roda como crm_app (sem BYPASSRLS) e precisa varrer a fila de TODAS
-- as empresas. Mesmo padrão de resolver_instancia/auth_*: função dona do schema
-- (crm_owner, BYPASSRLS) que expõe só o necessário. Retorna apenas id +
-- empresa_id; o conteúdo e o token são relidos já dentro do tenant correto.
--
-- FOR UPDATE SKIP LOCKED permite mais de um worker sem despachar a mesma
-- mensagem duas vezes. A marcação 'enviando' é o lock lógico entre ciclos.
CREATE OR REPLACE FUNCTION envio_reivindicar(lote int)
RETURNS TABLE (id uuid, empresa_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE mensagem
     SET envio_estado = 'enviando', atualizado_em = now()
   WHERE id IN (
     SELECT m.id FROM mensagem m
      WHERE m.envio_estado = 'pendente'
        AND (m.envio_proxima_em IS NULL OR m.envio_proxima_em <= now())
      ORDER BY m.criado_em
      FOR UPDATE SKIP LOCKED
      LIMIT lote)
  RETURNING mensagem.id, mensagem.empresa_id;
$$;

-- Recupera despachos que ficaram presos em 'enviando' (ex.: processo caiu no
-- meio do envio). Volta para 'pendente' para nova tentativa. Idempotente.
CREATE OR REPLACE FUNCTION envio_recuperar_travados(minutos int)
RETURNS int
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH r AS (
    UPDATE mensagem
       SET envio_estado = 'pendente', atualizado_em = now()
     WHERE envio_estado = 'enviando'
       AND atualizado_em < now() - make_interval(mins => minutos)
    RETURNING 1)
  SELECT count(*)::int FROM r;
$$;

REVOKE ALL ON FUNCTION envio_reivindicar(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION envio_recuperar_travados(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION envio_reivindicar(int) TO crm_app;
GRANT EXECUTE ON FUNCTION envio_recuperar_travados(int) TO crm_app;
