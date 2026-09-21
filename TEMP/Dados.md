# Restauração do Backup Oracle - F3I Pro

## Tabelas excluídas (por tamanho)

| Tabela                | Tamanho | Descrição                               |
| :-------------------- | :-----: | :-------------------------------------- |
| F3I_LOG_TPERFIL_ITENS | 5,46 GB | Log de alterações de itens              |
| TNFS_ELETRONICA       | 2,02 GB | Nota fiscal de serviço eletrônica (XML) |
| TNFE                  | 1,54 GB | Nota fiscal eletrônica (dados)          |
| TXML_CONS_NF_DEST     | 0,67 GB | XML de consulta NF destinatário         |
| THIST_ITENS_CUSTOS    | 0,65 GB | Histórico de custos                     |
| TATUALIZACAO_LOG      | 0,58 GB | Log de atualizações do sistema          |
| TCLAS_TAB_IBPT        | 0,49 GB | Tabela de classificação tributária      |
| TITE_CST_HIST_FILHO   | 0,42 GB | Histórico de custo de itens             |
| TNFE_LOTE             | 0,26 GB | Lote de notas fiscais eletrônicas       |
| TXML_HIST_MANIF_DEST  | 0,20 GB | Histórico de manifestação de XML        |
| W_BLOQUETOS_BAR       |    —    | (sem dados)                             |
| TMOV_ESTQ             |    —    | (sem dados)                             |
| TSLD_CTA_CTAB         |    —    | (sem dados)                             |

## Senhas

| Schema   | Senha            |
| :------- | :--------------- |
| FOCCO3I  | `Focco3i2026`    |
| OTIMIZA  | `Otimiza2026`    |
| RHMETA   | `Rhmeta_2026#`   |
| FOCCOSMF | `Foccosmf_2026#` |

> **Senha mestre:** `OracleDev2026!`

Serviço
> xepdb1.localdomain

## 1. Extraia o backup

Arquivo: `backup-export-full_f3ipro`

Extraia para, por exemplo:

```
C:\oracle-backup
```

## 2. Conectar como `SYS` no SQL Developer

Crie uma conexão:

```
Username: SYS
Password: OracleDev2026!
Role:     SYSDBA
```

Execute para criar o diretório:

```sql
CREATE OR REPLACE DIRECTORY BACKUP_DIR AS 'C:\oracle-backup';
GRANT READ, WRITE ON DIRECTORY BACKUP_DIR TO SYSTEM;
```

## 3. Conectar como `SYSTEM`

```
Hostname: localhost
Port:     1521
Service:  XEPDB1
Username: SYSTEM
Password: OracleDev2026!
```

Confirme o diretório:

```sql
SELECT DIRECTORY_NAME, DIRECTORY_PATH
FROM DBA_DIRECTORIES
WHERE DIRECTORY_NAME = 'BACKUP_DIR';
```

Esperado:

```
BACKUP_DIR  C:\oracle-backup
```

## 4. Criar os usuários

Conectado como `SYS / SYSDBA` no `XEPDB1`, execute:

```sql
CREATE USER FOCCO3I IDENTIFIED BY Focco3i2026;
GRANT CONNECT, RESOURCE TO FOCCO3I;
ALTER USER FOCCO3I QUOTA UNLIMITED ON USERS;

CREATE USER OTIMIZA IDENTIFIED BY Otimiza2026;
GRANT CONNECT, RESOURCE TO OTIMIZA;
ALTER USER OTIMIZA QUOTA UNLIMITED ON USERS;
```

## 4.1 Criar os tablespace

```sql
CREATE TABLESPACE F3I_DATA
DATAFILE 'C:\APP\ALAN_\PRODUCT\21C\ORADATA\XE\XEPDB1\f3i_data01.dbf'
SIZE 500M
AUTOEXTEND ON
NEXT 100M
MAXSIZE 10G
EXTENT MANAGEMENT LOCAL
SEGMENT SPACE MANAGEMENT AUTO;

CREATE TABLESPACE F3I_INDEX
DATAFILE 'C:\APP\ALAN_\PRODUCT\21C\ORADATA\XE\XEPDB1\f3i_index01.dbf'
SIZE 300M
AUTOEXTEND ON
NEXT 100M
MAXSIZE 3G
EXTENT MANAGEMENT LOCAL
SEGMENT SPACE MANAGEMENT AUTO;

CREATE TABLESPACE F3I_LOG
DATAFILE 'C:\APP\ALAN_\PRODUCT\21C\ORADATA\XE\XEPDB1\f3i_log01.dbf'
SIZE 200M
AUTOEXTEND ON
NEXT 100M
MAXSIZE 2G
EXTENT MANAGEMENT LOCAL
SEGMENT SPACE MANAGEMENT AUTO;

CREATE TABLESPACE F3I_USER_DATA
DATAFILE 'C:\APP\ALAN_\PRODUCT\21C\ORADATA\XE\XEPDB1\f3i_user_data01.dbf'
SIZE 200M
AUTOEXTEND ON
NEXT 100M
MAXSIZE 2G
EXTENT MANAGEMENT LOCAL
SEGMENT SPACE MANAGEMENT AUTO;

CREATE TABLESPACE F3I_USER_INDEX
DATAFILE 'C:\APP\ALAN_\PRODUCT\21C\ORADATA\XE\XEPDB1\f3i_user_index01.dbf'
SIZE 100M
AUTOEXTEND ON
NEXT 50M
MAXSIZE 1G
EXTENT MANAGEMENT LOCAL
SEGMENT SPACE MANAGEMENT AUTO;

CREATE TABLESPACE F3I_BACKUP
DATAFILE 'C:\APP\ALAN_\PRODUCT\21C\ORADATA\XE\XEPDB1\f3i_backup01.dbf'
SIZE 100M
AUTOEXTEND ON
NEXT 50M
MAXSIZE 1G
EXTENT MANAGEMENT LOCAL
SEGMENT SPACE MANAGEMENT AUTO;

CREATE TABLESPACE OTIMIZA
DATAFILE 'C:\APP\ALAN_\PRODUCT\21C\ORADATA\XE\XEPDB1\otimiza01.dbf'
SIZE 100M
AUTOEXTEND ON
NEXT 50M
MAXSIZE 1G
EXTENT MANAGEMENT LOCAL
SEGMENT SPACE MANAGEMENT AUTO;
```

### **Se precisar conferir o local:**

```sql
SELECT FILE_NAME
FROM DBA_DATA_FILES
WHERE TABLESPACE_NAME IN ('SYSTEM', 'SYSAUX');
```

### Depois dos tablespaces, rode:

```sql
ALTER USER FOCCO3I
DEFAULT TABLESPACE F3I_DATA
QUOTA UNLIMITED ON F3I_DATA
QUOTA UNLIMITED ON F3I_INDEX
QUOTA UNLIMITED ON F3I_LOG
QUOTA UNLIMITED ON F3I_USER_DATA
QUOTA UNLIMITED ON F3I_USER_INDEX
QUOTA UNLIMITED ON F3I_BACKUP;

ALTER USER OTIMIZA
DEFAULT TABLESPACE OTIMIZA
QUOTA UNLIMITED ON OTIMIZA;
```

## 5. Criar o arquivo de parâmetros

Crie o arquivo `import.par`:

```
DIRECTORY=BACKUP_DIR
DUMPFILE=exp_full_f3ipro.dmp
LOGFILE=restore_f3ipro_2.log
SCHEMAS=FOCCO3I,OTIMIZA
EXCLUDE=INDEX
# EXCLUDE=GRANT: evita ORA-01917 se o dump trouxer grants para usuarios/
# roles que nao existem neste ambiente. Os privilegios entre FOCCO3I e
# OTIMIZA sao concedidos manualmente na etapa 4 abaixo (ou automaticamente
# pelo setup_ambiente.sql, se estiver usando o restaurar.ps1).
EXCLUDE=GRANT
EXCLUDE=TABLE:"='F3I_LOG_TPERFIL_ITENS'"
EXCLUDE=TABLE:"='TNFS_ELETRONICA'"
EXCLUDE=TABLE:"='TNFE'"
EXCLUDE=TABLE:"='TXML_CONS_NF_DEST'"
EXCLUDE=TABLE:"='THIST_ITENS_CUSTOS'"
EXCLUDE=TABLE:"='TATUALIZACAO_LOG'"
EXCLUDE=TABLE:"='TCLAS_TAB_IBPT'"
EXCLUDE=TABLE:"='TITE_CST_HIST_FILHO'"
EXCLUDE=TABLE:"='TNFE_LOTE'"
EXCLUDE=TABLE:"='W_BLOQUETOS_BAR'"
EXCLUDE=TABLE:"='TMOV_ESTQ'"
EXCLUDE=TABLE:"='TSLD_CTA_CTAB '"
```

## 6. Executar a importação

```bash
impdp system/OracleDev2026!@localhost:1521/XEPDB1 PARFILE=C:\oracle-backup\import.par
```

## 7. IMPORTANTE — Grants entre schemas + recompilar (evita procedures quebradas)

O `EXCLUDE=GRANT` do passo 5 significa que **nenhum privilégio entre
FOCCO3I e OTIMIZA volta pelo import**. Toda procedure/function/view de um
schema que chama algo do outro (ex.: `OTIMIZA.CLI_AUX_EP_PR` chamando
`FOCCO3I.CLI_SEL_FILHOS_FC`) fica **INVALID** logo depois do import, com
erros do tipo:

```
PLS-00201: o identificador 'FOCCO3I.TP_DB_TAB_FILHOS' deve ser declarado
ORA-00904: identificador inválido
```

Rode isto **logo depois do impdp** (conectado como `SYS`/`SYSDBA`, ambiente
de teste — grants amplos, sem granularidade por objeto):

```sql
alter session set container=XEPDB1;

GRANT EXECUTE ANY PROCEDURE TO FOCCO3I;
GRANT EXECUTE ANY TYPE      TO FOCCO3I;
GRANT SELECT ANY TABLE      TO FOCCO3I;
GRANT INSERT ANY TABLE      TO FOCCO3I;
GRANT UPDATE ANY TABLE      TO FOCCO3I;
GRANT DELETE ANY TABLE      TO FOCCO3I;
GRANT SELECT ANY DICTIONARY TO FOCCO3I;

GRANT EXECUTE ANY PROCEDURE TO OTIMIZA;
GRANT EXECUTE ANY TYPE      TO OTIMIZA;
GRANT SELECT ANY TABLE      TO OTIMIZA;
GRANT INSERT ANY TABLE      TO OTIMIZA;
GRANT UPDATE ANY TABLE      TO OTIMIZA;
GRANT DELETE ANY TABLE      TO OTIMIZA;
GRANT SELECT ANY DICTIONARY TO OTIMIZA;

-- Recompilar (2 passadas por causa de dependencia em cadeia)
EXEC DBMS_UTILITY.COMPILE_SCHEMA('FOCCO3I', FALSE);
EXEC DBMS_UTILITY.COMPILE_SCHEMA('OTIMIZA', FALSE);
EXEC DBMS_UTILITY.COMPILE_SCHEMA('FOCCO3I', FALSE);
EXEC DBMS_UTILITY.COMPILE_SCHEMA('OTIMIZA', FALSE);

-- Conferir o que sobrou (deve ser pouco ou nada)
SELECT owner, object_type, COUNT(*)
FROM all_objects
WHERE owner IN ('FOCCO3I','OTIMIZA') AND status='INVALID'
GROUP BY owner, object_type
ORDER BY owner, 3 DESC;
```

> **Se estiver usando `restaurar.ps1`**: isso já é automático — os grants
> estão em `setup_ambiente.sql` (rodam antes do impdp) e a recompilação em
> `pos_import.sql` (roda logo depois do impdp). Não precisa fazer nada manual.

---

# OPÇÕES ÚTEIS

## LIMPEZA (se necessario)

```sql
DROP USER FOCCO3I CASCADE;
DROP USER OTIMIZA CASCADE;
DROP TABLESPACE F3I_DATA INCLUDING CONTENTS AND DATAFILES;
DROP TABLESPACE F3I_INDEX INCLUDING CONTENTS AND DATAFILES;
DROP TABLESPACE F3I_LOG INCLUDING CONTENTS AND DATAFILES;
DROP TABLESPACE F3I_USER_DATA INCLUDING CONTENTS AND DATAFILES;
DROP TABLESPACE F3I_USER_INDEX INCLUDING CONTENTS AND DATAFILES;
DROP TABLESPACE F3I_BACKUP INCLUDING CONTENTS AND DATAFILES;
DROP TABLESPACE OTIMIZA INCLUDING CONTENTS AND DATAFILES;
```

## Matar o processo

> impdp system/OracleDev2026!@localhost:1521/XEPDB1 ATTACH=

No prompt:

> KILL_JOB

Depois:

> yes

## Conceder acesso

> Isso concede acesso tabela por tabela (FOCCO3I → OTIMIZA). Se o problema
> for objeto PL/SQL (procedure/function/type) ficando INVALID após um
> import, use os `GRANT ... ANY ...` da seção **7** acima em vez disso —
> resolve nos dois sentidos de uma vez e não precisa rodar de novo a cada
> tabela nova.

```sql
BEGIN
   FOR t IN (SELECT table_name FROM all_tables WHERE owner = 'FOCCO3I') LOOP
      EXECUTE IMMEDIATE 'GRANT SELECT, INSERT, UPDATE, DELETE ON FOCCO3I.' || t.table_name || ' TO OTIMIZA';
   END LOOP;
END;
/
```

## Alterar senha de user

> ALTER USER FOCCO3I IDENTIFIED BY NovaSenha123;

## Listar espaço

```sql
SELECT
    t.table_name AS "Tabela",
    t.num_rows AS "Qtd_Linhas",
    ROUND(SUM(s.bytes) / 1024 / 1024, 2) AS "Tamanho_MB"
FROM user_tables t
JOIN user_segments s
    ON t.table_name = s.segment_name
WHERE s.segment_type IN (
    'TABLE',
    'TABLE PARTITION',
    'TABLE SUBPARTITION'
)
GROUP BY
    t.table_name,
    t.num_rows
ORDER BY
    3 DESC;
```

```sql
SELECT
    s.segment_name AS "Tabela",
    ROUND(SUM(s.bytes) / 1024 / 1024, 2) AS "Tamanho_MB"
FROM user_segments s
WHERE s.segment_type IN (
    'TABLE',
    'TABLE PARTITION',
    'TABLE SUBPARTITION'
)
GROUP BY s.segment_name
ORDER BY SUM(s.bytes) DESC;
```

## Apagar todas as tabelas de LOG

```sql
BEGIN
  FOR t IN (
    SELECT table_name
    FROM user_tables
    WHERE table_name LIKE '%\_LOG\_%' ESCAPE '\'
  ) LOOP
    EXECUTE IMMEDIATE 'DROP TABLE "' || t.table_name || '" CASCADE CONSTRAINTS';
  END LOOP;
END;
/

```

## LIMPANDO

```sql
TRUNCATE TABLE TNFE_LOG;
```

```sql
DECLARE
    v_sql VARCHAR2(4000);
BEGIN
    FOR r IN (
        SELECT table_name, column_name, segment_name
        FROM user_lobs
        WHERE segment_name IN (
            'SYS_LOB0000119429C00011$$',
            'SYS_LOB0000118864C00011$$'
        )
    ) LOOP

        DBMS_OUTPUT.PUT_LINE(
            'ZERANDO: ' || r.table_name || '.' || r.column_name
        );

        v_sql :=
            'UPDATE "' || r.table_name ||
            '" SET "' || r.column_name || '" = NULL';

        EXECUTE IMMEDIATE v_sql;

        COMMIT;

        DBMS_OUTPUT.PUT_LINE(
            'COMPACTANDO: ' || r.table_name || '.' || r.column_name
        );

        v_sql :=
            'ALTER TABLE "' || r.table_name ||
            '" MODIFY LOB ("' || r.column_name ||
            '") (SHRINK SPACE)';

        BEGIN
            EXECUTE IMMEDIATE v_sql;
        EXCEPTION
            WHEN OTHERS THEN
                DBMS_OUTPUT.PUT_LINE(
                    'ERRO NO SHRINK: ' || SQLERRM
                );
        END;

    END LOOP;
END;
/
```

```sql
BEGIN
    FOR r IN (
        SELECT table_name
        FROM user_tables
    ) LOOP
        BEGIN
            EXECUTE IMMEDIATE
                'ALTER TABLE "' || r.table_name ||
                '" ENABLE ROW MOVEMENT';

            EXECUTE IMMEDIATE
                'ALTER TABLE "' || r.table_name ||
                '" SHRINK SPACE CASCADE';

            DBMS_OUTPUT.PUT_LINE(
                'OK: ' || r.table_name
            );

        EXCEPTION
            WHEN OTHERS THEN
                DBMS_OUTPUT.PUT_LINE(
                    'IGNORADA: ' || r.table_name ||
                    ' -> ' || SQLERRM
                );
        END;
    END LOOP;
END;
/
```

```sql
BEGIN
    FOR r IN (
        SELECT table_name, column_name
        FROM user_lobs
    ) LOOP
        BEGIN
            EXECUTE IMMEDIATE
                'ALTER TABLE "' || r.table_name ||
                '" MODIFY LOB ("' || r.column_name ||
                '") (SHRINK SPACE)';

            DBMS_OUTPUT.PUT_LINE(
                'LOB OK: ' ||
                r.table_name || '.' || r.column_name
            );

        EXCEPTION
            WHEN OTHERS THEN
                DBMS_OUTPUT.PUT_LINE(
                    'LOB IGNORADO: ' ||
                    r.table_name || '.' ||
                    r.column_name || ' -> ' ||
                    SQLERRM
                );
        END;
    END LOOP;
END;
/
```

```sql
SELECT
    owner,
    table_name,
    column_name,
    segment_name
FROM dba_lobs
WHERE segment_name IN (
    'SYS_LOB0000119429C00011$$',
    'SYS_LOB0000118864C00011$$'
);

UPDATE TF3I_MAIL
SET CORPO1 = NULL;

UPDATE TXML_HIST_MANIF_DEST
SET XML_ENVIO = NULL;

COMMIT;


ALTER TABLE TF3I_MAIL
MODIFY LOB (CORPO1) (SHRINK SPACE);

ALTER TABLE TXML_HIST_MANIF_DEST
MODIFY LOB (XML_ENVIO) (SHRINK SPACE);
```

```sql
TRUNCATE TABLE TNFE_LOG;
```

```sql
TRUNCATE TABLE TNFE_LOG;
```

```sql
TRUNCATE TABLE TNFE_LOG;
```
