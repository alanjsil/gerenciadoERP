-- =====================================================================================================================
-- MIGRATION: aceite manual de divergencia (inventario) - 2026-12-07
-- Para bancos que JA tem as tabelas do inventario (INV_ITEM, INV_SALDO, INV_CONTAGEM e as views VW_INV_*).
-- Em instalacao nova NAO rodar: o schema.sql ja traz tudo isto.
--
-- O que muda:
--   1) tabela nova MAZI_CONSUMO.INV_ACEITE (decisao do responsavel: quantidade final sem fazer a 3a contagem)
--   2) view MAZI_CONSUMO.VW_INV_FINAL recriada: ganha a situacao 'ACEITO' e a coluna MOTIVO_ACEITE
--      (VW_INV_ERP e as demais views continuam validas, nenhuma coluna existente mudou)
--
-- Rodar como MAZI_CONSUMO (ou usuario com CREATE TABLE/VIEW nesse schema), nesta ordem: a view depende da tabela.
-- Depois, reiniciar o servico para as rotas /api/inventario/aceite e /aceite/desfazer valerem:
--   nssm restart GerenciadorMazi
--
-- Ja aplicado em: base de TESTE, em 2026-12-07.  Producao: pendente.
-- =====================================================================================================================

-- 1) Tabela de aceites (uma linha por deposito + item + mascara; apagar a linha desfaz o aceite)
CREATE TABLE MAZI_CONSUMO.INV_ACEITE (
  COD_EMPRESA  NUMBER(4)     NOT NULL,
  COD_DEPOSITO VARCHAR2(10)  NOT NULL,
  COD_ITEM     VARCHAR2(30)  NOT NULL,
  MASCARA      VARCHAR2(100) DEFAULT '-' NOT NULL,
  QTD          NUMBER(15,3)  NOT NULL,
  MOTIVO       VARCHAR2(200),
  DT_ACEITE    TIMESTAMP     DEFAULT SYSTIMESTAMP NOT NULL,
  CONSTRAINT PK_INV_ACEITE PRIMARY KEY (COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MASCARA)
);

-- 2) View do resultado final: 1a = 2a vale; senao vale o aceite manual, ou a 3a; sem nenhum dos dois fica pendente.
--    SITUACAO: CONFERIDO | ACEITO | DECIDIDO NA 3A | AGUARDA 3A
CREATE OR REPLACE VIEW MAZI_CONSUMO.VW_INV_FINAL AS
SELECT k.COD_EMPRESA, k.COD_DEPOSITO, k.COD_ITEM, k.MASCARA,
       k.QTD_1, k.QTD_2, k.DIF, t3.QTD_TOTAL AS QTD_3,
       CASE WHEN k.DIF = 0 THEN k.QTD_1
            WHEN a.QTD IS NOT NULL THEN a.QTD
            ELSE t3.QTD_TOTAL END AS QTD_FINAL,
       CASE WHEN k.DIF = 0 THEN 'CONFERIDO'
            WHEN a.QTD IS NOT NULL THEN 'ACEITO'
            WHEN t3.QTD_TOTAL IS NOT NULL THEN 'DECIDIDO NA 3A'
            ELSE 'AGUARDA 3A' END AS SITUACAO,
       a.MOTIVO AS MOTIVO_ACEITE
  FROM MAZI_CONSUMO.VW_INV_COMPARACAO k
  LEFT JOIN (SELECT * FROM MAZI_CONSUMO.VW_INV_TOTAL WHERE NR_CONTAGEM = 3) t3
    ON t3.COD_EMPRESA = k.COD_EMPRESA AND t3.COD_DEPOSITO = k.COD_DEPOSITO
   AND t3.COD_ITEM = k.COD_ITEM AND t3.MASCARA = k.MASCARA
  LEFT JOIN MAZI_CONSUMO.INV_ACEITE a
    ON a.COD_EMPRESA = k.COD_EMPRESA AND a.COD_DEPOSITO = k.COD_DEPOSITO
   AND a.COD_ITEM = k.COD_ITEM AND a.MASCARA = k.MASCARA;

-- Conferencia (deve listar CONFERIDO / AGUARDA 3A / DECIDIDO NA 3A, e ACEITO depois do primeiro aceite):
-- SELECT SITUACAO, COUNT(*) FROM MAZI_CONSUMO.VW_INV_FINAL GROUP BY SITUACAO ORDER BY 1;

-- ---------------------------------------------------------------------------------------------------------------------
-- DESFAZER ESTA MIGRATION (volta ao comportamento anterior; perde os aceites gravados):
--   1. rodar de novo o CREATE OR REPLACE VIEW MAZI_CONSUMO.VW_INV_FINAL da versao anterior (sem INV_ACEITE, sem
--      MOTIVO_ACEITE) - ver historico do schema.sql no git;
--   2. DROP TABLE MAZI_CONSUMO.INV_ACEITE;
-- ---------------------------------------------------------------------------------------------------------------------
