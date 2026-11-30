-- Consumo de componentes da OF: usuario de escrita MAZI_CONSUMO (script separado; o mesmo bloco esta no fim de criar_user_gerenciador_mazi.sql)

-- =====================================================================================
-- Usuario de ESCRITA: consumo de componentes da OF (Relatorios > PPCP > Consumo de Componentes)
-- Espelha a FEST0111 do ERP: grava a requisicao planejada (TMOV_ESTQ, TMVES_ID 110) e atualiza a
-- demanda (TDEMANDAS) chamando os pacotes oficiais do ERP - nao faz INSERT/UPDATE direto em tabela.
-- Reaproveita a senha do MAZI_CONSULTA (decisao do usuario). Rodar como DBA/dono do FOCCO3I.
-- Se faltar algum grant, o erro aparece no teste em homologacao (ORA-00942 / ORA-06550).
-- As triggers de TMOV_ESTQ/TDEMANDAS rodam com o direito do dono, nao precisam de grant aqui.
-- =====================================================================================
CREATE USER MAZI_CONSUMO IDENTIFIED BY "***SENHA-REMOVIDA***"
  DEFAULT TABLESPACE OTIMIZA TEMPORARY TABLESPACE TEMP QUOTA 0 ON OTIMIZA;

GRANT CREATE SESSION TO MAZI_CONSUMO;

-- Pacotes de persistencia do ERP (o corpo e' ofuscado; so a especificacao e' legivel)
GRANT EXECUTE ON FOCCO3I.DB_EST_MOV_ESTQ  TO MAZI_CONSUMO;   -- DO_INSERT (movimento de estoque)
GRANT EXECUTE ON FOCCO3I.DB_MAN_DEMANDAS  TO MAZI_CONSUMO;   -- DO_LOCK / LOAD / DO_UPDATE (demanda)

-- Sequences usadas pelo bloco (o pacote nao gera ID nem LCTO)
GRANT SELECT ON FOCCO3I.SEQ_ID_TMOV_ESTQ   TO MAZI_CONSUMO;
GRANT SELECT ON FOCCO3I.SEQ_LCTO_MOV_ESTQ  TO MAZI_CONSUMO;

-- Leitura (TMOV_ESTQ%ROWTYPE, TDEMANDAS%ROWTYPE e validacoes do bloco)
GRANT SELECT ON FOCCO3I.TORDENS             TO MAZI_CONSUMO;
GRANT SELECT ON FOCCO3I.TDEMANDAS           TO MAZI_CONSUMO;
GRANT SELECT ON FOCCO3I.TITENS_ESTOQUE      TO MAZI_CONSUMO;
GRANT SELECT ON FOCCO3I.TITENS_PLANEJAMENTO TO MAZI_CONSUMO;
GRANT SELECT ON FOCCO3I.TMOV_ESTQ           TO MAZI_CONSUMO;
GRANT SELECT ON FOCCO3I.TCUSTO_ESTQ         TO MAZI_CONSUMO;
GRANT SELECT ON FOCCO3I.TESTQ               TO MAZI_CONSUMO;
