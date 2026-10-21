-- Indice em FOCCO3I.TCUSTO_ESTQ para o custo corrente de /api/estoque/saldo.
--
ALTER SESSION
SET
  DDL_LOCK_TIMEOUT = 900;

CREATE INDEX FOCCO3I.CUS_ESTQ_ITESTQ_DT_COMP_I ON FOCCO3I.TCUSTO_ESTQ (ITESTQ_ID, DT, EMPR_ID, TMASC_ITEM_ID);

-- 3) Atualizar estatisticas da tabela para o otimizador passar a usar o indice
BEGIN DBMS_STATS.GATHER_TABLE_STATS (ownname => 'FOCCO3I', tabname => 'TCUSTO_ESTQ', cascade => TRUE);

END;

/
-- Para desfazer:
-- DROP INDEX FOCCO3I.CUS_ESTQ_ITESTQ_DT_COMP_I;
