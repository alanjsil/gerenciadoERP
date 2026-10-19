-- Indice em FOCCO3I.TCUSTO_ESTQ para o custo corrente de /api/estoque/saldo.
--
-- SOMENTE PARA O BANCO DE TESTE (XEPDB1). Em producao a query responde bem; no
-- teste, sem indice por ITESTQ_ID, a subquery de custo faz um full scan da
-- tabela (2,8 mi linhas) para cada linha de saldo e a tela de Estoque da timeout.
-- Diagnostico de 2026-10-16 (SQL_ID f1271dhqcp7tg).
--
-- Rodar como SYSTEM (ou usuario com CREATE ANY INDEX). Reaplicar depois de
-- restore/clone do banco de teste.
-- 1) (Opcional, rodar em PRODUCAO) conferir o indice que existe la, para
--    replicar a mesma definicao aqui se for diferente desta:
-- SELECT i.INDEX_NAME, LISTAGG(c.COLUMN_NAME, ', ') WITHIN GROUP (ORDER BY c.COLUMN_POSITION) COLS
--   FROM ALL_INDEXES i
--   JOIN ALL_IND_COLUMNS c ON c.INDEX_OWNER = i.OWNER AND c.INDEX_NAME = i.INDEX_NAME
--  WHERE i.OWNER = 'FOCCO3I' AND i.TABLE_NAME = 'TCUSTO_ESTQ'
--  GROUP BY i.INDEX_NAME;
-- 2) Criar o indice. O nome e o que o proprio ERP espera: o job
--    CUSTO_MEDIO_MANUAL_MAQUINAS usa o hint INDEX_DESC(cus CUS_ESTQ_ITESTQ_DT_COMP_I),
--    entao ele existe em producao e ficou fora do clone de teste. As colunas abaixo
--    sao deduzidas do nome e das queries do job -- CONFERIR com o passo 1 em producao
--    e recriar com a definicao exata se for diferente.
--    ORA-00054 ao criar = sessao com transacao aberta na tabela (ex.: o job acima);
--    o DDL_LOCK_TIMEOUT faz o CREATE esperar a trava em vez de falhar na hora.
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
