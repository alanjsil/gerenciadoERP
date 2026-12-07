-- =====================================================================================
-- inventario_migracao_01_mascara.sql - para quem JA rodou o inventario_schema.sql da v0.2 (sem MASCARA).
-- Acrescenta a coluna MASCARA em INV_ITEM e INV_CONTAGEM (os lancamentos existentes ficam com '-') e
-- recria as views por mascara. Rodar como DBA/dono; a primeira linha garante o schema certo.
-- Depois: gerar a base de novo em /inventario (a INV_ITEM antiga nao tem mascaras).
-- =====================================================================================
ALTER SESSION SET CURRENT_SCHEMA = MAZI_CONSUMO;

ALTER TABLE INV_ITEM ADD (MASCARA VARCHAR2(100) DEFAULT '-' NOT NULL);
ALTER TABLE INV_ITEM DROP CONSTRAINT PK_INV_ITEM;
ALTER TABLE INV_ITEM ADD CONSTRAINT PK_INV_ITEM PRIMARY KEY (COD_EMPRESA, COD_ITEM, MASCARA);

ALTER TABLE INV_CONTAGEM ADD (MASCARA VARCHAR2(100) DEFAULT '-' NOT NULL);
DROP INDEX IX_INV_CONT_BUSCA;
CREATE INDEX IX_INV_CONT_BUSCA
  ON INV_CONTAGEM (COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MASCARA, NR_CONTAGEM);

-- ---------------------------------------------------------------------------
-- Views de apoio (comparacao fica no Oracle; o celular nao executa regra).
-- A chave de comparacao e' empresa + deposito + SKU + MASCARA ('-' quando o item nao e' configuravel).
-- ---------------------------------------------------------------------------

-- Total por empresa + deposito + SKU + mascara + contagem (somando todos os corredores)
CREATE OR REPLACE VIEW VW_INV_TOTAL AS
SELECT COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MASCARA, NR_CONTAGEM,
       SUM(QTD) AS QTD_TOTAL
  FROM INV_CONTAGEM
 WHERE CANCELADO = 'N'
 GROUP BY COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MASCARA, NR_CONTAGEM;

-- Comparacao 1a x 2a de TODOS os itens contados (inclui os iguais)
CREATE OR REPLACE VIEW VW_INV_COMPARACAO AS
SELECT NVL(c1.COD_EMPRESA,  c2.COD_EMPRESA)  AS COD_EMPRESA,
       NVL(c1.COD_DEPOSITO, c2.COD_DEPOSITO) AS COD_DEPOSITO,
       NVL(c1.COD_ITEM,     c2.COD_ITEM)     AS COD_ITEM,
       NVL(c1.MASCARA,      c2.MASCARA)      AS MASCARA,
       NVL(c1.QTD_TOTAL, 0) AS QTD_1,
       NVL(c2.QTD_TOTAL, 0) AS QTD_2,
       NVL(c1.QTD_TOTAL, 0) - NVL(c2.QTD_TOTAL, 0) AS DIF
  FROM (SELECT * FROM VW_INV_TOTAL WHERE NR_CONTAGEM = 1) c1
  FULL OUTER JOIN
       (SELECT * FROM VW_INV_TOTAL WHERE NR_CONTAGEM = 2) c2
    ON  c1.COD_EMPRESA  = c2.COD_EMPRESA
   AND  c1.COD_DEPOSITO = c2.COD_DEPOSITO
   AND  c1.COD_ITEM     = c2.COD_ITEM
   AND  c1.MASCARA      = c2.MASCARA;

-- Divergencias 1a x 2a (RN03: lista da 3a contagem). Inclui item contado so numa das contagens.
CREATE OR REPLACE VIEW VW_INV_DIVERGENCIA AS
SELECT * FROM VW_INV_COMPARACAO WHERE DIF <> 0;

-- RF18: detalhe por corredor dos itens divergentes, para direcionar a recontagem
CREATE OR REPLACE VIEW VW_INV_DIVERGENCIA_CORREDOR AS
SELECT c.COD_EMPRESA, c.COD_DEPOSITO, c.COD_ITEM, c.MASCARA, c.CORREDOR, c.NR_CONTAGEM, c.CONTADOR,
       SUM(c.QTD) AS QTD
  FROM INV_CONTAGEM c
  JOIN VW_INV_DIVERGENCIA d
    ON d.COD_EMPRESA = c.COD_EMPRESA AND d.COD_DEPOSITO = c.COD_DEPOSITO
   AND d.COD_ITEM = c.COD_ITEM AND d.MASCARA = c.MASCARA
 WHERE c.CANCELADO = 'N'
 GROUP BY c.COD_EMPRESA, c.COD_DEPOSITO, c.COD_ITEM, c.MASCARA, c.CORREDOR, c.NR_CONTAGEM, c.CONTADOR;

-- Resultado final por deposito + SKU + mascara (RF21): 1a = 2a vale; senao vale a 3a; sem 3a fica pendente.
CREATE OR REPLACE VIEW VW_INV_FINAL AS
SELECT k.COD_EMPRESA, k.COD_DEPOSITO, k.COD_ITEM, k.MASCARA,
       k.QTD_1, k.QTD_2, k.DIF, t3.QTD_TOTAL AS QTD_3,
       CASE WHEN k.DIF = 0 THEN k.QTD_1 ELSE t3.QTD_TOTAL END AS QTD_FINAL,
       CASE WHEN k.DIF = 0 THEN 'CONFERIDO'
            WHEN t3.QTD_TOTAL IS NOT NULL THEN 'DECIDIDO NA 3A'
            ELSE 'AGUARDA 3A' END AS SITUACAO
  FROM VW_INV_COMPARACAO k
  LEFT JOIN (SELECT * FROM VW_INV_TOTAL WHERE NR_CONTAGEM = 3) t3
    ON t3.COD_EMPRESA = k.COD_EMPRESA AND t3.COD_DEPOSITO = k.COD_DEPOSITO
   AND t3.COD_ITEM = k.COD_ITEM AND t3.MASCARA = k.MASCARA;

-- Itens digitados que nao existem na base (RF07), para revisao do responsavel
CREATE OR REPLACE VIEW VW_INV_NAO_CADASTRADO AS
SELECT COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MASCARA, MAX(DESC_DIGITADA) AS DESC_DIGITADA,
       NR_CONTAGEM, SUM(QTD) AS QTD, COUNT(*) AS LANCAMENTOS
  FROM INV_CONTAGEM
 WHERE NAO_CADASTRADO = 'S' AND CANCELADO = 'N'
 GROUP BY COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MASCARA, NR_CONTAGEM;
