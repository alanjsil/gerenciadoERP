-- =====================================================================================
-- Inventario 12/2026 - DESVIO "2a contagem copiada da 1a" (SDD - App de Contagem de Inventario, secao 7.1).
-- Rodar como DBA (ou MAZI_CONSUMO), PRIMEIRO na homologacao, e ANTES de reiniciar o servico com o codigo novo:
-- o painel novo le a coluna COPIADA_2 e falha (ORA-00904) se as views ainda forem as antigas.
-- So troca views (CREATE OR REPLACE): nao apaga nem altera dado. Os GRANTs existentes continuam valendo.
--
-- Regra: item com 1a e sem nenhum lancamento valido de 2a no deposito (empresa + deposito + SKU + mascara) tem a 2a
-- copiada da 1a (COPIADA_2 = 'S') e fecha como CONFERIDO. Com 2a lancada vale a 2a real; divergindo, aceite manual.
--
-- Para VOLTAR a regra antiga (3 contagens): rodar de novo os mesmos 4 blocos da versao anterior do schema.sql
-- (ou do historico do git), sem a coluna COPIADA_2 - e voltar o codigo junto.
-- =====================================================================================

CREATE OR REPLACE VIEW MAZI_CONSUMO.VW_INV_COMPARACAO AS
SELECT NVL(c1.COD_EMPRESA,  c2.COD_EMPRESA)  AS COD_EMPRESA,
       NVL(c1.COD_DEPOSITO, c2.COD_DEPOSITO) AS COD_DEPOSITO,
       NVL(c1.COD_ITEM,     c2.COD_ITEM)     AS COD_ITEM,
       NVL(c1.MASCARA,      c2.MASCARA)      AS MASCARA,
       NVL(c1.QTD_TOTAL, 0) AS QTD_1,
       CASE WHEN c2.QTD_TOTAL IS NULL THEN c1.QTD_TOTAL ELSE c2.QTD_TOTAL END AS QTD_2,
       CASE WHEN c2.QTD_TOTAL IS NULL THEN 0 ELSE NVL(c1.QTD_TOTAL, 0) - c2.QTD_TOTAL END AS DIF,
       CASE WHEN c2.QTD_TOTAL IS NULL THEN 'S' ELSE 'N' END AS COPIADA_2
  FROM (SELECT * FROM MAZI_CONSUMO.VW_INV_TOTAL WHERE NR_CONTAGEM = 1) c1
  FULL OUTER JOIN
       (SELECT * FROM MAZI_CONSUMO.VW_INV_TOTAL WHERE NR_CONTAGEM = 2) c2
    ON  c1.COD_EMPRESA  = c2.COD_EMPRESA
   AND  c1.COD_DEPOSITO = c2.COD_DEPOSITO
   AND  c1.COD_ITEM     = c2.COD_ITEM
   AND  c1.MASCARA      = c2.MASCARA;

-- VW_INV_DIVERGENCIA e' SELECT * da comparacao: recriar para pegar a coluna nova (item copiado nunca entra: DIF = 0).
CREATE OR REPLACE VIEW MAZI_CONSUMO.VW_INV_DIVERGENCIA AS
SELECT * FROM MAZI_CONSUMO.VW_INV_COMPARACAO WHERE DIF <> 0;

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
       a.MOTIVO AS MOTIVO_ACEITE,
       k.COPIADA_2
  FROM MAZI_CONSUMO.VW_INV_COMPARACAO k
  LEFT JOIN (SELECT * FROM MAZI_CONSUMO.VW_INV_TOTAL WHERE NR_CONTAGEM = 3) t3
    ON t3.COD_EMPRESA = k.COD_EMPRESA AND t3.COD_DEPOSITO = k.COD_DEPOSITO
   AND t3.COD_ITEM = k.COD_ITEM AND t3.MASCARA = k.MASCARA
  LEFT JOIN MAZI_CONSUMO.INV_ACEITE a
    ON a.COD_EMPRESA = k.COD_EMPRESA AND a.COD_DEPOSITO = k.COD_DEPOSITO
   AND a.COD_ITEM = k.COD_ITEM AND a.MASCARA = k.MASCARA;

CREATE OR REPLACE VIEW MAZI_CONSUMO.VW_INV_ERP AS
SELECT x.*,
       x.SLD_ERP * x.CUSTO AS VLR_ERP,
       x.DIF_QTD * x.CUSTO AS DIF_VLR
  FROM (SELECT NVL(f.COD_EMPRESA,  s.COD_EMPRESA)  AS COD_EMPRESA,
               NVL(f.COD_DEPOSITO, s.COD_DEPOSITO) AS COD_DEPOSITO,
               NVL(f.COD_ITEM,     s.COD_ITEM)     AS COD_ITEM,
               NVL(f.MASCARA,      s.MASCARA)      AS MASCARA,
               NVL(s.SLD_ERP, 0)                   AS SLD_ERP,
               f.QTD_1, f.QTD_2, f.QTD_3, f.QTD_FINAL,
               NVL(f.SITUACAO, 'NAO CONTADO')      AS SITUACAO,
               f.COPIADA_2,
               NVL(i.CUSTO, 0)                     AS CUSTO,
               CASE WHEN f.QTD_FINAL IS NULL THEN NULL ELSE f.QTD_FINAL - NVL(s.SLD_ERP, 0) END AS DIF_QTD
          FROM MAZI_CONSUMO.VW_INV_FINAL f
          FULL OUTER JOIN MAZI_CONSUMO.INV_SALDO s
            ON  s.COD_EMPRESA  = f.COD_EMPRESA  AND s.COD_DEPOSITO = f.COD_DEPOSITO
           AND  s.COD_ITEM     = f.COD_ITEM     AND s.MASCARA      = f.MASCARA
          LEFT JOIN MAZI_CONSUMO.INV_ITEM i
            ON  i.COD_EMPRESA = NVL(f.COD_EMPRESA, s.COD_EMPRESA)
           AND  i.COD_ITEM    = NVL(f.COD_ITEM,    s.COD_ITEM)
           AND  i.MASCARA     = NVL(f.MASCARA,     s.MASCARA)) x;

-- Conferencia rapida depois de rodar (deve listar as 4 views VALID e trazer a contagem de itens so com a 1a):
SELECT OBJECT_NAME, STATUS FROM ALL_OBJECTS
 WHERE OWNER = 'MAZI_CONSUMO' AND OBJECT_NAME IN ('VW_INV_COMPARACAO', 'VW_INV_DIVERGENCIA', 'VW_INV_DIVERGENCIA_CORREDOR',
                                                  'VW_INV_FINAL', 'VW_INV_ERP');
SELECT COPIADA_2, SITUACAO, COUNT(*) FROM MAZI_CONSUMO.VW_INV_FINAL GROUP BY COPIADA_2, SITUACAO ORDER BY 1, 2;
