-- =====================================================================================
-- Apontamento de Ordens (Relatorios > PPCP > Apontamento de Ordens): grants extras para o usuario de
-- ESCRITA que ja existe (MAZI_CONSUMO, criado por criar_user_consumo_mazi.sql). Rodar como DBA/dono do FOCCO3I.
-- A tela NAO faz INSERT/UPDATE nas tabelas de producao: chama os pacotes oficiais do ERP
--   DB_MAN_ORDENS_MOVTO.DO_INSERT          -> grava o apontamento (TORDENS_MOVTO)
--   FOCCO3I_PRODUCAO.INCLUI_BAIXA_AUTOMATICA_APONT -> baixa componentes (TMOV_ESTQ 110) e da entrada do produto (103)
--   FOCCO3I_PRODUCAO.EXCLUI_BAIXA_AUTOMATICA        -> estorno (desfaz as movimentacoes e apaga o apontamento)
-- O unico INSERT direto e' em TORDENS_MOVTO_REF (motivo/causa do refugo), como a FPRD0201 do ERP faz.
-- Se faltar algum grant o erro aparece no teste (ORA-00942 / ORA-06550 / PLS-00201).
-- =====================================================================================

-- ---------- usuario de LEITURA (MAZI_CONSULTA): lista de causas de refugo da tela ----------
-- (as demais tabelas lidas pela tela - TORDENS_MOVTO, TORDENS_ROT, TFUNCIONARIOS, TMOTIVOS_REF... - ja estavam
--  em criar_user_gerenciador_mazi.sql)
GRANT SELECT ON FOCCO3I.TCAUSAS_REFUGO TO MAZI_CONSULTA;

-- ---------- usuario de ESCRITA (MAZI_CONSUMO) ----------
-- Pacotes oficiais (corpo ofuscado; so a especificacao e' legivel)
GRANT EXECUTE ON FOCCO3I.DB_MAN_ORDENS_MOVTO TO MAZI_CONSUMO;
GRANT EXECUTE ON FOCCO3I.FOCCO3I_PRODUCAO    TO MAZI_CONSUMO;

-- Sequences do bloco (o DO_INSERT nao gera o ID do apontamento nem o do refugo)
GRANT SELECT ON FOCCO3I.SEQ_ID_TORDENS_MOVTO     TO MAZI_CONSUMO;
GRANT SELECT ON FOCCO3I.SEQ_ID_TORDENS_MOVTO_REF TO MAZI_CONSUMO;

-- TORDENS_MOVTO%ROWTYPE + validacoes do bloco + estorno
GRANT SELECT ON FOCCO3I.TORDENS_MOVTO TO MAZI_CONSUMO;
GRANT SELECT ON FOCCO3I.TORDENS_ROT   TO MAZI_CONSUMO;
GRANT SELECT ON FOCCO3I.TOPERACAO     TO MAZI_CONSUMO;
GRANT SELECT ON FOCCO3I.TFUNCIONARIOS TO MAZI_CONSUMO;

-- Motivo e causa do refugo
GRANT SELECT, INSERT ON FOCCO3I.TORDENS_MOVTO_REF TO MAZI_CONSUMO;
