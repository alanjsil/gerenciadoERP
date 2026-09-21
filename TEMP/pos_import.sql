-- ============================================================
-- pos_import.sql
-- Roda DEPOIS do impdp terminar.
--
-- O import (mesmo com os privilegios ja concedidos em
-- setup_ambiente.sql) costuma deixar um bom numero de objetos
-- PL/SQL como INVALID logo apos a carga, porque a ordem em que o
-- impdp cria os objetos nao segue a ordem de dependencia entre
-- FOCCO3I e OTIMIZA. Isso e' normal e se resolve so recompilando.
--
-- Rodamos DBMS_UTILITY.COMPILE_SCHEMA duas vezes por schema:
-- a 1a passada resolve a maioria; objetos que dependiam de algo
-- que so ficou valido durante essa mesma passada (dependencia em
-- cadeia) só resolvem na 2a.
--
-- Executar com:
--   sqlplus -S sys/OracleDev2026!@localhost:1521/XEPDB1 as sysdba @pos_import.sql
-- (o restaurar.ps1 ja chama isso automaticamente no final)
-- ============================================================

SET SERVEROUTPUT ON

PROMPT === Recompilando FOCCO3I (1a passada) ===
EXEC DBMS_UTILITY.COMPILE_SCHEMA('FOCCO3I', FALSE);

PROMPT === Recompilando OTIMIZA (1a passada) ===
EXEC DBMS_UTILITY.COMPILE_SCHEMA('OTIMIZA', FALSE);

PROMPT === Recompilando FOCCO3I (2a passada - dependencia em cadeia) ===
EXEC DBMS_UTILITY.COMPILE_SCHEMA('FOCCO3I', FALSE);

PROMPT === Recompilando OTIMIZA (2a passada - dependencia em cadeia) ===
EXEC DBMS_UTILITY.COMPILE_SCHEMA('OTIMIZA', FALSE);

PROMPT === Objetos que ainda ficaram INVALID (revisar manualmente se houver) ===
SELECT owner, object_type, COUNT(*) AS qtd
FROM all_objects
WHERE owner IN ('FOCCO3I','OTIMIZA') AND status = 'INVALID'
GROUP BY owner, object_type
ORDER BY owner, qtd DESC;

PROMPT
PROMPT Se sobrar algo aqui: consulte all_errors (owner/name/type) para ver
PROMPT a causa exata. Se for de novo "identificador deve ser declarado"
PROMPT / "tabela ou view nao existe" apontando pra objeto da OUTRA schema,
PROMPT falta grant -- confira se as 14 linhas GRANT do setup_ambiente.sql
PROMPT realmente rodaram (procure "Concessao bem-sucedida" no log daquele
PROMPT passo). Caso contrario, e' provavel que seja so dependencia genuina
PROMPT quebrada no dump (nao relacionada a privilegio).

EXIT SUCCESS;
