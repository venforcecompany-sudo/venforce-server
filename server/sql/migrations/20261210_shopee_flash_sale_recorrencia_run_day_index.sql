-- server/sql/migrations/20261210_shopee_flash_sale_recorrencia_run_day_index.sql
-- Recorrência Shopee — converte uq_sfsr_exec_run_day de UNIQUE para índice de
-- CONSULTA não único, mantendo o MESMO nome físico legado e TODAS as linhas.
--
-- Motivo: a regra nova admite mais de uma tentativa de execução no mesmo dia
-- civil da recorrência (retry cadenciado/reconciliação). A unicidade
-- (recorrencia_id, dia_execucao) deixou de ser invariante, mas o índice
-- continua útil para consultar as tentativas da recorrência no dia.
--
-- Segurança:
--   - roda DEPOIS do baseline 20261208_shopee_flash_sale_recorrencia.sql, na
--     mesma trilha serializada (mesmo advisory lock do ensure) e com marcador
--     de versão próprio;
--   - tabela-base ausente NÃO é no-op silencioso: RAISE EXCEPTION aborta a
--     transação e o marcador delta não é gravado (falha visível no boot);
--   - preserva o nome físico uq_sfsr_exec_run_day para que o
--     `CREATE UNIQUE INDEX IF NOT EXISTS` do baseline, se reaplicado, encontre
--     o índice existente e não tente recriá-lo (sem colisão de auditoria);
--   - guarda de catálogo: índice ainda UNIQUE → derruba e recria não único;
--     índice já NÃO único → no-op verdadeiro (nada é derrubado);
--   - drift: se a tabela existe e o índice diário está AUSENTE (por exemplo,
--     baseline marcado mas índice removido à mão), cria o índice NÃO único com
--     o nome legado — impede que um ensure antigo o recrie como UNIQUE;
--   - DROP+CREATE na MESMA transação (atômico para leitores). Nenhuma linha é
--     lida, alterada ou removida;
--   - uq_sfsr_exec_shop_day (guarda loja+dia) NÃO é tocado.
--
-- Rollback: voltar a exigir unicidade só depois de auditar duplicatas reais em
-- (recorrencia_id, dia_execucao); enquanto elas existirem o índice único
-- falha. Rollback operacional preferido: manter este estado com o worker OFF.

DO $$
DECLARE
  v_index REGCLASS;
  v_indisunique BOOLEAN;
BEGIN
  IF to_regclass('shopee_flash_sale_recorrencia_execucoes') IS NULL THEN
    RAISE EXCEPTION
      'delta uq_sfsr_exec_run_day: tabela shopee_flash_sale_recorrencia_execucoes ausente; aplique o baseline 20261208 antes';
  END IF;

  SELECT i.indexrelid::regclass, i.indisunique
    INTO v_index, v_indisunique
    FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
   WHERE i.indrelid = to_regclass('shopee_flash_sale_recorrencia_execucoes')
     AND idx.relname = 'uq_sfsr_exec_run_day'
     AND idx.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = i.indrelid);

  IF v_index IS NOT NULL AND v_indisunique IS NOT TRUE THEN
    RETURN;
  END IF;

  IF v_index IS NOT NULL THEN
    EXECUTE format('DROP INDEX %s', v_index);
  END IF;

  CREATE INDEX uq_sfsr_exec_run_day
    ON shopee_flash_sale_recorrencia_execucoes (recorrencia_id, dia_execucao);
END
$$;
