-- =====================================================================================
-- inventario_schema.sql - App de Contagem de Inventario (SDD v0.2)
-- Rodar como DBA/dono, PRIMEIRO na homologacao. Objetos criados no schema do MAZI_CONSUMO
-- (usuario de escrita do Gerenciador, DB_CONSUMO_USER do .env). Oracle 12c.
-- Depois de validado, copiar este conteudo para o final do schema.sql.
-- =====================================================================================

-- O MAZI_CONSUMO foi criado com QUOTA 0 ON OTIMIZA: sem quota ele nao consegue criar/gravar tabelas.
ALTER USER MAZI_CONSUMO QUOTA UNLIMITED ON OTIMIZA;
GRANT CREATE TABLE, CREATE VIEW TO MAZI_CONSUMO;
-- (rodar os CREATE abaixo conectado como MAZI_CONSUMO, ou prefixar com MAZI_CONSUMO. se for DBA)

-- Base de itens enviada ao app (so referencia; NAO tem saldo)
CREATE TABLE INV_ITEM (
  COD_EMPRESA   NUMBER(4)      NOT NULL,
  COD_ITEM      VARCHAR2(30)   NOT NULL,
  DESCRICAO     VARCHAR2(200)  NOT NULL,
  UNIDADE       VARCHAR2(10),
  CONSTRAINT PK_INV_ITEM PRIMARY KEY (COD_EMPRESA, COD_ITEM)
);

-- Registros de contagem (append-only; cancelar = marcar CANCELADO, nunca apagar)
CREATE TABLE INV_CONTAGEM (
  ID              NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ID_LOCAL        VARCHAR2(36)   NOT NULL,          -- UUID gerado no celular (idempotencia)
  COD_EMPRESA     NUMBER(4)      NOT NULL,
  COD_DEPOSITO    VARCHAR2(10)   NOT NULL,
  CORREDOR        VARCHAR2(20)   NOT NULL,
  COD_ITEM        VARCHAR2(30)   NOT NULL,
  QTD             NUMBER(15,3)   NOT NULL,
  NR_CONTAGEM     NUMBER(1)      NOT NULL CHECK (NR_CONTAGEM IN (1,2,3)),
  CONTADOR        VARCHAR2(60)   NOT NULL,          -- sempre em maiusculas, sem espacos nas pontas
  DISPOSITIVO     VARCHAR2(40),
  NAO_CADASTRADO  CHAR(1)        DEFAULT 'N' NOT NULL CHECK (NAO_CADASTRADO IN ('S','N')),  -- RF07
  DESC_DIGITADA   VARCHAR2(200),                    -- descricao informada pelo contador (item nao cadastrado)
  CANCELADO       CHAR(1)        DEFAULT 'N' NOT NULL CHECK (CANCELADO IN ('S','N')),
  DT_CANCELAMENTO TIMESTAMP,
  DT_REGISTRO     TIMESTAMP      NOT NULL,          -- relogio do celular
  DT_SYNC         TIMESTAMP      DEFAULT SYSTIMESTAMP NOT NULL,
  CONSTRAINT UQ_INV_CONTAGEM_LOCAL UNIQUE (ID_LOCAL)
);

CREATE INDEX IX_INV_CONT_BUSCA
  ON INV_CONTAGEM (COD_EMPRESA, COD_DEPOSITO, COD_ITEM, NR_CONTAGEM);
CREATE INDEX IX_INV_CONT_CORREDOR
  ON INV_CONTAGEM (COD_EMPRESA, COD_DEPOSITO, CORREDOR, NR_CONTAGEM, CONTADOR);

-- ---------------------------------------------------------------------------
-- Views de apoio (comparacao fica no Oracle; o celular nao executa regra)
-- ---------------------------------------------------------------------------

-- Total por empresa + deposito + SKU + contagem (somando todos os corredores)
CREATE OR REPLACE VIEW VW_INV_TOTAL AS
SELECT COD_EMPRESA, COD_DEPOSITO, COD_ITEM, NR_CONTAGEM,
       SUM(QTD) AS QTD_TOTAL
  FROM INV_CONTAGEM
 WHERE CANCELADO = 'N'
 GROUP BY COD_EMPRESA, COD_DEPOSITO, COD_ITEM, NR_CONTAGEM;

-- Comparacao 1a x 2a de TODOS os itens contados (inclui os iguais)
CREATE OR REPLACE VIEW VW_INV_COMPARACAO AS
SELECT NVL(c1.COD_EMPRESA,  c2.COD_EMPRESA)  AS COD_EMPRESA,
       NVL(c1.COD_DEPOSITO, c2.COD_DEPOSITO) AS COD_DEPOSITO,
       NVL(c1.COD_ITEM,     c2.COD_ITEM)     AS COD_ITEM,
       NVL(c1.QTD_TOTAL, 0) AS QTD_1,
       NVL(c2.QTD_TOTAL, 0) AS QTD_2,
       NVL(c1.QTD_TOTAL, 0) - NVL(c2.QTD_TOTAL, 0) AS DIF
  FROM (SELECT * FROM VW_INV_TOTAL WHERE NR_CONTAGEM = 1) c1
  FULL OUTER JOIN
       (SELECT * FROM VW_INV_TOTAL WHERE NR_CONTAGEM = 2) c2
    ON  c1.COD_EMPRESA  = c2.COD_EMPRESA
   AND  c1.COD_DEPOSITO = c2.COD_DEPOSITO
   AND  c1.COD_ITEM     = c2.COD_ITEM;

-- Divergencias 1a x 2a (RN03: lista da 3a contagem). Inclui item contado so numa das contagens.
CREATE OR REPLACE VIEW VW_INV_DIVERGENCIA AS
SELECT * FROM VW_INV_COMPARACAO WHERE DIF <> 0;

-- RF18: detalhe por corredor dos itens divergentes, para direcionar a recontagem
CREATE OR REPLACE VIEW VW_INV_DIVERGENCIA_CORREDOR AS
SELECT c.COD_EMPRESA, c.COD_DEPOSITO, c.COD_ITEM, c.CORREDOR, c.NR_CONTAGEM, c.CONTADOR,
       SUM(c.QTD) AS QTD
  FROM INV_CONTAGEM c
  JOIN VW_INV_DIVERGENCIA d
    ON d.COD_EMPRESA = c.COD_EMPRESA AND d.COD_DEPOSITO = c.COD_DEPOSITO AND d.COD_ITEM = c.COD_ITEM
 WHERE c.CANCELADO = 'N'
 GROUP BY c.COD_EMPRESA, c.COD_DEPOSITO, c.COD_ITEM, c.CORREDOR, c.NR_CONTAGEM, c.CONTADOR;

-- Resultado final por deposito + SKU (RF21): 1a = 2a vale; senao vale a 3a; sem 3a fica pendente.
CREATE OR REPLACE VIEW VW_INV_FINAL AS
SELECT k.COD_EMPRESA, k.COD_DEPOSITO, k.COD_ITEM,
       k.QTD_1, k.QTD_2, t3.QTD_TOTAL AS QTD_3,
       CASE WHEN k.DIF = 0 THEN k.QTD_1 ELSE t3.QTD_TOTAL END AS QTD_FINAL,
       CASE WHEN k.DIF = 0 THEN 'CONFERIDO'
            WHEN t3.QTD_TOTAL IS NOT NULL THEN 'DECIDIDO NA 3A'
            ELSE 'AGUARDA 3A' END AS SITUACAO
  FROM VW_INV_COMPARACAO k
  LEFT JOIN (SELECT * FROM VW_INV_TOTAL WHERE NR_CONTAGEM = 3) t3
    ON t3.COD_EMPRESA = k.COD_EMPRESA AND t3.COD_DEPOSITO = k.COD_DEPOSITO AND t3.COD_ITEM = k.COD_ITEM;

-- Itens digitados que nao existem na base (RF07), para revisao do responsavel
CREATE OR REPLACE VIEW VW_INV_NAO_CADASTRADO AS
SELECT COD_EMPRESA, COD_DEPOSITO, COD_ITEM, MAX(DESC_DIGITADA) AS DESC_DIGITADA,
       NR_CONTAGEM, SUM(QTD) AS QTD, COUNT(*) AS LANCAMENTOS
  FROM INV_CONTAGEM
 WHERE NAO_CADASTRADO = 'S' AND CANCELADO = 'N'
 GROUP BY COD_EMPRESA, COD_DEPOSITO, COD_ITEM, NR_CONTAGEM;
