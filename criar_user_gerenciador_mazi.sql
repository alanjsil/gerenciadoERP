-- ============================================================================
-- CRIA UM USER ORACLE DEDICADO PARA O GERENCIADOR MAZI, SEM PRECISAR DE DBA
-- ============================================================================
--
-- Baseado na análise de oracle_server.py: a aplicação é 100% LEITURA contra o
-- Oracle (o único endpoint POST, /api/suprimentos/faltas-atualizar, grava num
-- sistema HTTP externo — FALTAS_API_URL — nunca faz INSERT/UPDATE/DELETE no
-- banco). Por isso o novo user só precisa de CREATE SESSION + SELECT/EXECUTE,
-- nada de RESOURCE, nada de DBA.
--
-- Rode este script conectado como OTIMIZA (o user do .env atual), que já tem
-- o papel DBA e o privilégio de sistema CREATE ANY SYNONYM — então consegue
-- criar o user, conceder os grants em objetos de FOCCO3I e criar os sinônimos
-- no novo schema, tudo numa sessão só. Ajuste TABLESPACE/senha antes de rodar.
--
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 1) CRIAR O USER
-- ----------------------------------------------------------------------------
-- Troque 'MUDE_ESTA_SENHA_AQUI' por uma senha forte antes de rodar.
-- DEFAULT_TABLESPACE = OTIMIZA só por espelhar o que o Otimiza usa hoje; como
-- este user não cria tabela nenhuma, não importa muito qual tablespace.

CREATE USER MAZI_APP
  IDENTIFIED BY "MUDE_ESTA_SENHA_AQUI"
  DEFAULT TABLESPACE OTIMIZA
  TEMPORARY TABLESPACE TEMP
  QUOTA 0 ON OTIMIZA;   -- não precisa criar objetos próprios, então quota 0 é
                        -- suficiente (evita o user acumular lixo sem querer)


-- ----------------------------------------------------------------------------
-- 2) PRIVILÉGIO MÍNIMO PRA CONECTAR
-- ----------------------------------------------------------------------------
-- CONNECT já contempla CREATE SESSION nas versões recentes do Oracle, mas
-- concedo explícito pra não depender de como CONNECT está definido neste banco.

GRANT CREATE SESSION TO MAZI_APP;


-- ----------------------------------------------------------------------------
-- 3) SELECT nas tabelas do FOCCO3I realmente lidas por oracle_server.py
-- ----------------------------------------------------------------------------
-- Lista extraída via grep no código (todo FOCCO3I.<TABELA> referenciado).
-- Todo o acesso do app a FOCCO3I é de leitura (SELECT), nunca escrita.

GRANT SELECT ON FOCCO3I.TALMOXARIFADOS      TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TCAD_EST_ITE        TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TCENTROS_TRAB       TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TCIDADES            TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TCLAS_FISC          TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TCLIENTES           TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TCUSTO_MEDIO        TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TDEMANDAS           TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TDESENHOS_ITEG      TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TDIVISOES_VENDAS    TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TESTABELECIMENTOS   TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TESTQ               TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TFORNECEDORES       TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TFUNCIONARIOS       TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TGRP_CLAS_ITE       TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TGRP_INVENT         TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS              TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_COMERCIAL    TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_CONTABIL     TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_CUSTOS       TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_EMPR         TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_ENGENHARIA   TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_ESTOQUE      TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_NFE          TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_NFS          TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_PDV          TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_PLANEJAMENTO TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_PLAN_CONF    TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_PLAN_FUNC    TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TITENS_SUPRIMENTOS  TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TMASC_ITEM          TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TMOTIVOS_REF        TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TMOV_ESTQ           TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TNATUREZAS_OPERACAO TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TNFS_ENTRADA        TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TNFS_SAIDA          TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TOPERACAO           TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TORDENS             TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TORDENS_CON         TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TORDENS_MOVTO       TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TORDENS_MOVTO_REF   TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TORDENS_ROT         TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TPEDC_ITEM          TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TPEDIDOS_VENDA      TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TPED_COMPRA         TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TPERFIL_ITENS       TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TPLANOS             TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TP_DB_TAB_FILHOS    TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TROTEIRO            TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TTANQUES            TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TTIPOS_NF           TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TTIPOS_NF_ENT       TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TUFS                TO MAZI_APP;
GRANT SELECT ON FOCCO3I.TUNID_MED           TO MAZI_APP;


-- ----------------------------------------------------------------------------
-- 4) Objetos que moram no schema OTIMIZA e são chamados pela aplicação
-- ----------------------------------------------------------------------------
-- Functions/procedure: só EXECUTE (elas rodam com "definer's rights", ou
-- seja, com o privilégio de quem as criou — o novo user não precisa enxergar
-- as tabelas internas que elas leem por dentro).
-- Views/GTT: SELECT.

GRANT EXECUTE ON OTIMIZA.MAZ_RET_SLD_ESTQ_FC     TO MAZI_APP;
GRANT EXECUTE ON OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC  TO MAZI_APP;
GRANT EXECUTE ON OTIMIZA.CLI_AUX_EP_PR           TO MAZI_APP;
GRANT SELECT  ON OTIMIZA.CLI_AUX_EP_WK           TO MAZI_APP;  -- Global Temporary
                                                                -- Table; cada
                                                                -- sessão só
                                                                -- enxerga suas
                                                                -- próprias linhas
GRANT SELECT  ON OTIMIZA.CLI_INFS_VW             TO MAZI_APP;
GRANT SELECT  ON OTIMIZA.CLI_IPDC_VW             TO MAZI_APP;

-- NÃO incluí OTIMIZA.CLI_MONTA_FILHOS_PDV_COM_PR: ela só aparece num
-- comentário no código explicando por que NÃO é usada (quebra com
-- ORA-00904 num objeto FOCCO3I inválido) — não é chamada em runtime hoje.


-- ----------------------------------------------------------------------------
-- 5) Sinônimos privados, pra não precisar tocar em oracle_server.py
-- ----------------------------------------------------------------------------
-- No código, CLI_AUX_EP_PR, CLI_AUX_EP_WK e CLI_IPDC_VW são referenciados SEM
-- prefixo de schema (linhas ~373, ~449, ~455) — isso só resolve hoje porque a
-- conexão entra "como" OTIMIZA (schema atual = dono). Um user diferente
-- quebraria essas 3 chamadas com "ORA-00942: table or view does not exist" /
-- "PLS-00201: identifier ... must be declared". Criando o sinônimo privado no
-- schema do novo user, o SQL do app continua funcionando sem editar uma linha.

CREATE SYNONYM MAZI_APP.CLI_AUX_EP_PR FOR OTIMIZA.CLI_AUX_EP_PR;
CREATE SYNONYM MAZI_APP.CLI_AUX_EP_WK FOR OTIMIZA.CLI_AUX_EP_WK;
CREATE SYNONYM MAZI_APP.CLI_IPDC_VW   FOR OTIMIZA.CLI_IPDC_VW;


-- ============================================================================
-- O QUE FICOU DE FORA DE PROPÓSITO (e por quê)
-- ============================================================================
-- - RESOURCE / CREATE TABLE / CREATE SEQUENCE / CREATE TRIGGER / CREATE VIEW:
--   o app nunca cria objeto nenhum, só lê. OTIMIZA tem isso hoje mas não usa
--   pra rodar o Gerenciador MAZI.
-- - DBA: é o motivo do OTIMIZA "enxergar tudo" hoje sem grant fino. Um user
--   de aplicação não deveria ter isso — é acesso de administrador do banco
--   inteiro, muito além do que este app precisa.
-- - CLI_ITENS_VW e MAZ_PLANEJAMENTO_PRODUCAO_VW: não precisam de grant na
--   view em si, porque with_cli_itens_vw()/with_planejamento_vw() em
--   oracle_server.py reconstroem a definição delas como CTE a partir das
--   tabelas-base do FOCCO3I (já cobertas na seção 3), exatamente pra
--   contornar o estado INVALID da view real.
-- - Acesso a V$SESSION (usado manualmente pra diagnosticar vazamento de
--   sessão, ver CLAUDE.md): não é chamado pelo app, só por quem investiga
--   na mão — se precisar, é um grant separado (SELECT_CATALOG_ROLE ou grant
--   direto na view), não inclua no user de produção do app.


-- ============================================================================
-- TESTE RÁPIDO (rode conectado como MAZI_APP, senha definida acima)
-- ============================================================================
-- SELECT COUNT(*) FROM FOCCO3I.TITENS;
-- SELECT OTIMIZA.MAZ_RET_SLD_ESTQ_FC(1, <item_id_valido>, NULL, NULL, 1) FROM DUAL;
-- BEGIN CLI_AUX_EP_PR(<itempr_id_valido>, <masc_id>, SYSDATE, 'ITENS_ESTR', 1); END;
-- SELECT * FROM CLI_AUX_EP_WK WHERE ROWNUM <= 5;


-- ============================================================================
-- 6) CORREÇÃO: objetos que o levantamento original (seção 3/4) deixou de fora
-- ============================================================================
-- Descoberto rodando o app de verdade com MAZI_APP como user do .env:
-- /api/ppcp/mps, /api/ppcp/posicao-itens e /api/perfil-item/listar davam 500.
-- Causa: MAZ_PLANEJAMENTO_PRODUCAO_VW_CTE (dentro de with_planejamento_vw, em
-- oracle_server.py) referencia CLI_IPDV_VW e TPREV_VENDAS sem prefixo de
-- schema; /api/ppcp/mps também referencia CLI_CONF_ITENS_VW (parâmetros de
-- MRP por máscara de item configurável) sem prefixo; e /api/perfil-item/*
-- chama a procedure CLI_PERFIL_PR e lê a GTT que ela povoa, CLI_PERFIL_WK,
-- também sem prefixo. Nenhum desses 5 objetos tinha grant nem sinônimo pro
-- MAZI_APP. Rode isto conectado como OTIMIZA, igual ao resto do script.

GRANT SELECT  ON OTIMIZA.CLI_IPDV_VW        TO MAZI_APP;
GRANT SELECT  ON FOCCO3I.TPREV_VENDAS       TO MAZI_APP;
GRANT SELECT  ON OTIMIZA.CLI_CONF_ITENS_VW  TO MAZI_APP;
GRANT EXECUTE ON OTIMIZA.CLI_PERFIL_PR      TO MAZI_APP;
GRANT SELECT  ON OTIMIZA.CLI_PERFIL_WK      TO MAZI_APP;  -- Global Temporary
                                                            -- Table; cada
                                                            -- sessão só
                                                            -- enxerga suas
                                                            -- próprias linhas

CREATE SYNONYM MAZI_APP.CLI_IPDV_VW       FOR OTIMIZA.CLI_IPDV_VW;
CREATE SYNONYM MAZI_APP.TPREV_VENDAS      FOR FOCCO3I.TPREV_VENDAS;
CREATE SYNONYM MAZI_APP.CLI_CONF_ITENS_VW FOR OTIMIZA.CLI_CONF_ITENS_VW;
CREATE SYNONYM MAZI_APP.CLI_PERFIL_PR     FOR OTIMIZA.CLI_PERFIL_PR;
CREATE SYNONYM MAZI_APP.CLI_PERFIL_WK     FOR OTIMIZA.CLI_PERFIL_WK;
CREATE SYNONYM MAZI_APP.TORDENS   FOR FOCCO3I.TORDENS;
CREATE SYNONYM MAZI_APP.TDEMANDAS FOR FOCCO3I.TDEMANDAS;
