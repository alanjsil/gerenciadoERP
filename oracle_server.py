# Servidor HTTP (FastAPI) que expoe consultas Oracle do schema FOCCO3I (ERP)
# via API REST e serve o front-end estatico em public/.
import os
import re
from datetime import datetime
from pathlib import Path


def load_env(filename=".env"):
    # Parser minimo de .env (evita depender do pacote python-dotenv).
    # Usa setdefault: variaveis ja definidas no ambiente do processo tem prioridade
    # sobre o que estiver no arquivo .env.
    env_path = Path(__file__).resolve().parent / filename
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip())


load_env()

import oracledb

# Modo "thick" do driver oracledb: necessario para versoes antigas do Oracle
# ou quando se precisa de recursos nao suportados pelo modo "thin" padrao.
ORACLE_LIB_DIR = os.environ.get("ORACLE_LIB_DIR")
if ORACLE_LIB_DIR:
    oracledb.init_oracle_client(
        lib_dir=ORACLE_LIB_DIR,
        config_dir=os.environ.get("ORACLE_CONFIG_DIR") or None,
    )

from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse, FileResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
import uvicorn

app = FastAPI(title="Oracle Table Explorer")

# CORS liberado para qualquer origem/metodo/header - adequado para uso
# interno/local; se este servidor for exposto fora da rede local, restringir
# allow_origins para evitar que qualquer site chame a API usando o navegador
# do usuario.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Configuracao Oracle (via .env). DB_HOST, DB_USER e DB_PASS sao obrigatorios:
# a leitura via os.environ[...] (sem default) faz o processo falhar na
# importacao do modulo se alguma delas nao estiver definida.
DB_HOST = os.environ["DB_HOST"]
DB_PORT = int(os.environ.get("DB_PORT", "1521"))
DB_SID = os.environ.get("DB_SID") or None
DB_SERVICE_NAME = os.environ.get("DB_SERVICE_NAME") or None
DB_USER = os.environ["DB_USER"]
DB_PASS = os.environ["DB_PASS"]
SERVER_PORT = int(os.environ.get("SERVER_PORT", "8000"))


def get_connection():
    # Abre uma conexao nova por chamada (sem pool); usa SID se configurado,
    # senao usa SERVICE_NAME. Cada endpoint abre/fecha sua propria conexao.
    if DB_SID:
        dsn = oracledb.makedsn(DB_HOST, DB_PORT, sid=DB_SID)
    else:
        dsn = oracledb.makedsn(DB_HOST, DB_PORT, service_name=DB_SERVICE_NAME)
    return oracledb.connect(user=DB_USER, password=DB_PASS, dsn=dsn)


def _close_db(conn):
    # Fecha a conexao Oracle SEMPRE, mesmo quando cursor.execute() (ou algo
    # depois) lanca excecao no meio do try - sem isso, cada erro de SQL/bind
    # deixava a conexao/sessao aberta pra sempre (vazamento), ate o GC do
    # Python agir em timing nao garantido. Chamado a partir de um "finally"
    # em todo endpoint; o try/except aqui dentro evita erro de double-close
    # quando o proprio corpo do endpoint ja fechou a conexao no caminho de
    # sucesso.
    if conn is not None:
        try:
            conn.close()
        except Exception:
            pass


# CLI_ITENS_VW existe no Oracle (OTIMIZA) mas pode ficar INVALID: ORA-01031
# (privilegios insuficientes) - a view faz SELECT em varias tabelas do schema
# FOCCO3I, e o grant que o usuario OTIMIZA tem sobre elas veio via ROLE, nao
# direto; Oracle exige grant direto do dono (FOCCO3I) para poder CRIAR uma
# view sobre esses objetos, mesmo que SELECT avulso funcione bem. Um restore
# do banco corrigiu isso no ambiente de teste, mas para nao depender de qual
# ambiente (TESTE/PROD) tem o grant corrigido, todo SQL que referencia
# CLI_ITENS_VW passa por with_cli_itens_vw(): o corpo da view (copiado de
# VIEW_CLI_ITENS_VW.SQL / src/cliItensVw.js) e injetado como CTE nomeada
# "CLI_ITENS_VW" na frente do SQL - o Oracle resolve a CTE antes de procurar
# o objeto real, entao a query funciona nos dois ambientes.
CLI_ITENS_VW_CTE = """CLI_ITENS_VW (EMPR_ID, ITEM_ID, COD_ITEM, ITEM_DESC_TECNICA, ITEM_DT_CAD, ITEM_SIT, ITEM_PROTOTIPO, ITEM_CONFIGURADO, ITEMPR_ID, ITESTQ_ID, ITES_ID, ITPL_ID, ITPL_FUNC_ID, ITPL_COD_FUNC, ITPL_NOME_FUNC, ITCM_ID, ITEG_ID, ITCT_ID, ITCN_ID, ITEG_DESENHO, ITEG_TP_ITEM, ITEG_TP_ESTRUTURA, ITEG_REFERENCIA, IPLA_CLAS_COD_GRP, IPLA_CLAS_DESCRICAO, ALMOX_ID, COD_ALMOX, ALMOX_DESCRICAO, COD_UNID_MED, ICON_GRP_INVENT_ID, ICON_COD_GRP_INVENT, ICON_DESCRICAO_GRP_INVENT, LLC, IPLA_TANQUE_ID, UEP, ITPL_TP_PLANEJAM, ITPL_ESTQ_SEG, ITPL_CONS_MEDIO, ITPL_TEMPO_REP, ITPL_TEMPO_SEG, ITPL_COB_SEG, FANTASMA, LOTE_MULT, LOTE_MAX, LOTE_MIN, AGRUPA_DEM, ECOMMERCE, ITCM_SIT, ISUP_GRP_CLAS_ID, TIPO_PRODUTO, PERIODO_FIRME, TP_MRP, AGRUPAMENTO, VLR_CST_MO_TERC, VLR_CST_MAT_DIR, VLR_CST_MO_DIR, VLR_CST_GGF, ICOM_COD_GRP_ITE, ICOM_CLAS_DESCRICAO, IENG_COD_GRP_ITE, IENG_CLAS_DESCRICAO, ISUP_SIT, IENG_SIT, REQUIS_CONSUMOS, PESO_LIQ, PESO_BRT, ITEMPR_ID_SIT, CAMINHO_DESENHO, ATU_ESTQ, UNID_MED_ID, NBM, ALIQ_IPI, AC_QTDE_FRAC) AS (
  SELECT
    ie.EMPR_ID,
    i.ID,
    i.COD_ITEM,
    i.DESC_TECNICA,
    i.DT_CAD,
    i.SIT,
    i.PROTOTIPO,
    i.CONFIGURADO,
    ie.ID,
    iest.ID,
    isup.ID,
    ipla.ID,
    (select func_id from FOCCO3I.titens_plan_func where id = (select min(id) from FOCCO3I.titens_plan_func f where f.itpl_id = ipla.id and f.ranking = 1)),
    (select cod_func from FOCCO3I.tfuncionarios where id = (select func_id from FOCCO3I.titens_plan_func where id = (select min(id) from FOCCO3I.titens_plan_func f where f.itpl_id = ipla.id and f.ranking = 1))),
    (select ff.nome from FOCCO3I.tfuncionarios ff where id = (select func_id from FOCCO3I.titens_plan_func where id = (select min(id) from FOCCO3I.titens_plan_func f where f.itpl_id = ipla.id and f.ranking = 1))),
    icom.ID,
    ieng.ID,
    icus.ID,
    icon.ID,
    ieng.COD_DESENHO,
    ieng.TP_ITEM,
    ieng.TP_ESTRUTURA,
    ieng.REFERENCIA,
    tci.COD_GRP_ITE,
    tci.DESCRICAO,
    iest.ALMOX_ID,
    (SELECT ax.COD_ALMOX FROM FOCCO3I.TALMOXARIFADOS ax WHERE ax.id = iest.ALMOX_ID),
    (SELECT ax.DESCRICAO FROM FOCCO3I.TALMOXARIFADOS ax WHERE ax.id = iest.ALMOX_ID),
    tm.COD_UNID_MED,
    icon.GRP_INVENT_ID,
    ti2.COD_GRP_INVENT,
    ti2.DESCRICAO,
    ipla.LLC,
    ipla.TANQUE_ID,
    IPLA.UEP,
    ipla.TP_PLANEJAM,
    ipla.ESTQ_SEG,
    ipla.CONS_MEDIO,
    ipla.TEMPO_REP,
    ipla.TEMPO_SEG,
    ipla.COB_SEG,
    ipla.fantasma,
    ipla.lote_mult,
    ipla.lote_max,
    ipla.lote_min,
    ipla.agrupa_dem,
    icom.ecommerce,
    icom.sit,
    isup.grp_clas_id,
    ieng.tipo_produto,
    (select periodo_firme from FOCCO3I.ttanques where id = ipla.TANQUE_ID),
    ipla.tp_mrp,
    ipla.agrupamento,
    icus.VLR_CST_MO_TERC,
    icus.VLR_CST_MAT_DIR,
    icus.VLR_CST_MO_DIR,
    icus.VLR_CST_GGF,
    (select COD_GRP_ITE from FOCCO3I.TGRP_CLAS_ITE g where g.id = icom.GRP_CLAS_ID),
    (select DESCRICAO from FOCCO3I.TGRP_CLAS_ITE g where g.id = icom.GRP_CLAS_ID),
    (select COD_GRP_ITE from FOCCO3I.TGRP_CLAS_ITE g where g.id = ieng.GRP_CLAS_ID),
    (select DESCRICAO from FOCCO3I.TGRP_CLAS_ITE g where g.id = ieng.GRP_CLAS_ID),
    isup.SIT,
    ieng.SIT,
    IPLA.REQUIS_CONSUMOS,
    ieng.PESO_LIQ,
    ieng.PESO_BRT,
    ie.SIT,
    (select max(d.caminho) from FOCCO3I.TDESENHOS_ITEG d where d.iteg_id = ieng.id),
    IEST.ATU_ESTQ,
    iest.UNID_MED_ID,
    (select tf.NBM from FOCCO3I.TCLAS_FISC tf where id = icon.CLAS_FISC_ID),
    (select tf.ALIQ_IPI from FOCCO3I.TCLAS_FISC tf where id = icon.CLAS_FISC_ID),
    iest.AC_QTDE_FRAC
  FROM
    FOCCO3I.TITENS i
    JOIN FOCCO3I.TITENS_EMPR ie ON (i.ID = ie.ITEM_ID)
    JOIN FOCCO3I.TITENS_ESTOQUE iest ON (ie.ID = iest.ITEMPR_ID)
    JOIN FOCCO3I.TITENS_SUPRIMENTOS isup ON (ie.ID = isup.ITEMPR_ID)
    JOIN FOCCO3I.TITENS_ENGENHARIA ieng ON (ie.ID = ieng.ITEMPR_ID)
    JOIN FOCCO3I.TITENS_COMERCIAL icom ON (ie.ID = icom.ITEMPR_ID)
    JOIN FOCCO3I.TITENS_PLANEJAMENTO ipla ON (ie.ID = ipla.ITEMPR_ID)
    JOIN FOCCO3I.TUNID_MED tm ON (iest.UNID_MED_ID = tm.id)
    JOIN FOCCO3I.TITENS_CONTABIL icon ON (ie.ID = icon.ITEMPR_ID)
    JOIN FOCCO3I.TGRP_INVENT ti2 ON (icon.GRP_INVENT_ID = ti2.ID)
    JOIN FOCCO3I.TITENS_CUSTOS icus ON (ie.ID = icus.ITEMPR_ID)
    JOIN FOCCO3I.TGRP_CLAS_ITE tci ON (ipla.GRP_CLAS_ID = tci.ID)
  WHERE
    ie.EMPR_ID in (1,3,5)
)"""

CLI_ITENS_VW_RE = re.compile(r"\bCLI_ITENS_VW\b", re.IGNORECASE)


def with_cli_itens_vw(sql):
    # Prefixa "WITH CLI_ITENS_VW AS (...)" quando o SQL referencia a view,
    # para que ela resolva via CTE em vez do objeto real (que pode estar INVALID).
    if not CLI_ITENS_VW_RE.search(sql):
        return sql
    return f"WITH {CLI_ITENS_VW_CTE}\n{sql}"


@app.get("/", response_class=HTMLResponse)
async def root():
    # Front-end (HTML/CSS/JS) servido de forma estatica a partir de public/.
    return FileResponse("public/index.html")


app.mount("/css", StaticFiles(directory="public/css"), name="css")
app.mount("/js", StaticFiles(directory="public/js"), name="js")


@app.get("/api/tables")
async def list_tables():
    # Lista as tabelas do schema DB_USER (dicionario de dados ALL_TABLES).
    # Sem parametros de entrada.
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT table_name, num_rows, last_analyzed
            FROM all_tables
            WHERE owner = UPPER(:1)
            ORDER BY table_name
        """, [DB_USER.upper()])
        tables = [
            {"name": row[0], "rows": row[1], "last_analyzed": str(row[2]) if row[2] else None}
            for row in cursor.fetchall()
        ]
        cursor.close()
        conn.close()
        return {"tables": tables, "count": len(tables), "schema": DB_USER.upper()}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/views")
async def list_views():
    # Lista as views do schema DB_USER. O texto (DDL) de cada view vem
    # truncado em 500 caracteres so para preview; o texto completo esta
    # disponivel em GET /api/view/{view_name}. Sem parametros de entrada.
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT view_name, text
            FROM all_views
            WHERE owner = UPPER(:1)
            ORDER BY view_name
        """, [DB_USER.upper()])
        views = [
            {"name": row[0], "text": row[1][:500] if row[1] else None}
            for row in cursor.fetchall()
        ]
        cursor.close()
        conn.close()
        return {"views": views, "count": len(views), "schema": DB_USER.upper()}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/view/{view_name}")
async def view_definition(view_name: str):
    # Retorna a definicao (DDL) completa de uma view especifica.
    # Entrada: view_name (path) - nome da view, case-insensitive (convertido
    # para maiusculo na query). 404 se a view nao existir no schema DB_USER.
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT view_name, text
            FROM all_views
            WHERE view_name = UPPER(:1) AND owner = UPPER(:2)
        """, [view_name, DB_USER.upper()])
        row = cursor.fetchone()
        cursor.close()
        conn.close()
        if not row:
            raise HTTPException(status_code=404, detail="View not found")
        return {"name": row[0], "text": row[1]}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/table/{table_name}")
async def table_columns(table_name: str):
    # Retorna a estrutura (colunas, tipos, tamanho, nulabilidade, default)
    # de uma tabela do schema DB_USER.
    # Entrada: table_name (path) - nome da tabela, case-insensitive.
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT column_name, data_type, data_length, nullable, data_default
            FROM all_tab_columns
            WHERE table_name = UPPER(:1) AND owner = UPPER(:2)
            ORDER BY column_id
        """, [table_name, DB_USER.upper()])
        columns = [
            {
                "name": row[0],
                "type": row[1],
                "length": row[2],
                "nullable": row[3],
                "default": row[4],
            }
            for row in cursor.fetchall()
        ]
        cursor.close()
        conn.close()
        return {"table": table_name.upper(), "columns": columns, "count": len(columns)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/data/{name}")
async def table_data(name: str, limit: int = 500):
    # Dump generico das primeiras `limit` linhas de qualquer tabela/view do
    # schema DB_USER. Entrada: name (path, nome da tabela/view) e limit (query,
    # default 500).
    #
    # ATENCAO - SQL INJECTION: `safe_name` so remove aspas duplas de `name`;
    # o valor continua interpolado direto na string SQL (f-string), entao
    # qualquer outro caractere/keyword SQL passa. Isso permite tanto ler
    # qualquer tabela do schema (nao ha checagem contra all_tables) quanto,
    # dependendo do que o driver aceitar em uma unica execucao, injetar SQL
    # arbitrario. `limit` e' passado via bind (:1) e portanto e' seguro; o
    # problema e so o `name`. Se este endpoint for exposto fora de uma rede
    # confiavel, validar `safe_name` contra a lista de tabelas/views reais
    # (ex.: consultando all_tables/all_views) antes de monta a query.
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        safe_name = name.upper().replace('"', '')
        cursor.execute(f'SELECT * FROM "{DB_USER.upper()}"."{safe_name}" WHERE ROWNUM <= :1', [limit])
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if hasattr(val, 'isoformat'):
                    row[i] = str(val)
                elif val is None:
                    row[i] = None
                else:
                    try:
                        row[i] = str(val)
                    except:
                        row[i] = str(val)
        return {"columns": col_desc, "rows": rows, "count": len(rows), "name": safe_name}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/tordens-bkp")
async def tordens_bkp(limit: int = 1000):
    """
    Consulta inline (nao salva nada no banco) na tabela TORDENS_BKP com os filtros:
      - TIPO_ORDEM <> 'OFE'
      - EMPR_ID = 1
      - DT_EMISSAO > 01/01/2026

    Entrada: limit (query, default 1000). Filtros de EMPR_ID e datas sao fixos
    no codigo, nao vem da requisicao.
    """
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(f"""
            SELECT *
            FROM "{DB_USER.upper()}"."TORDENS_BKP"
            WHERE TIPO_ORDEM <> 'OFE'
              AND EMPR_ID = 1
              AND DT_EMISSAO > TO_DATE('01/01/2026', 'DD/MM/YYYY')
              AND ROWNUM <= :1
            ORDER BY DT_EMISSAO DESC
        """, [limit])
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if val is None:
                    row[i] = None
                elif hasattr(val, 'isoformat'):
                    row[i] = str(val)
                else:
                    row[i] = str(val)
        return {"columns": col_desc, "rows": rows, "count": len(rows)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/ppcp/analise-planejamento-principal")
async def ppcp_analise_planejamento_principal(empresa_id: int = 1):
    """
    Portado de reports.js:ppcpAnalisePlanejamentoPrincipal (analise_planejamento.mkq,
    bloco Principal). Os almoxarifados de "disponivel p/ venda" e "assistencia tecnica"
    sao fixos por empresa no original (join hardcoded 1/3/5) - mantido identico.

    Entrada: empresa_id (query, default 1). Calcula estoque projetado e
    sugestao de producao/compra por item, cruzando saldo em estoque, ordens
    em aberto, pedidos de venda e demanda.
    """
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(with_cli_itens_vw("""
            SELECT COD_ITEM, ITEM_DESC_TECNICA, MASCARA,
                    NVL(EST_VENDA, 0) + NVL(ORD, 0) - NVL(PDV_LIB, 0) ESTQ_PROJ_INI,
                    CASE WHEN NVL(PV, 0) > NVL(PDV_LIB, 0)
                         THEN NVL(PV, 0) - NVL(ORD_ENT, 0) - (NVL(EST_VENDA, 0) + NVL(ORD, 0) - NVL(PDV_LIB, 0))
                         ELSE (NVL(EST_VENDA, 0) + NVL(ORD, 0) - NVL(PDV_LIB, 0)) * -1 END SUG_PROD,
                    ITEG_TP_ITEM, COD_UNID_MED,
                    PV, ORD_ENT, PDV_LIB, DEM,
                    DECODE(EST_VENDA, 0, NULL, EST_VENDA) EST_VENDA,
                    DECODE(EST_AT, 0, NULL, EST_AT) EST_AT,
                    ORD, DECODE(PDC, 0, NULL, PDC) PDC,
                    (GREATEST(NVL(PV, 0), NVL(PDV_LIB, 0)) + NVL(DEM, 0)) - (NVL(EST_VENDA, 0) + NVL(ORD, 0) + NVL(PDC, 0)) PRODUZIR,
                    NFS_MES, NFS_MED3M, PDV_BLQ
               FROM (
                 SELECT x.EMPR_ID, civ.COD_ITEM, civ.ITEM_DESC_TECNICA, x.TMASC_ITEM_ID,
                        (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = x.TMASC_ITEM_ID) MASCARA,
                        civ.ITEG_TP_ITEM, civ.COD_UNID_MED, x.ITEMPR_ID,
                        SUM(CASE WHEN tipo = 'PV' THEN qtde END) PV,
                        SUM(CASE WHEN tipo = 'PDV_LIB' THEN qtde END) PDV_LIB,
                        SUM(CASE WHEN tipo = 'DEM' THEN qtde END) DEM,
                        OTIMIZA.MAZ_RET_SLD_ESTQ_FC(x.EMPR_ID, civ.ITEM_ID, x.TMASC_ITEM_ID, ax_disp_venda.ax) EST_VENDA,
                        OTIMIZA.MAZ_RET_SLD_ESTQ_FC(x.EMPR_ID, civ.ITEM_ID, x.TMASC_ITEM_ID, ax_at.ax) EST_AT,
                        SUM(CASE WHEN tipo = 'ORD' THEN qtde END) ORD,
                        SUM(CASE WHEN tipo = 'ORD_ENT' THEN qtde END) ORD_ENT,
                        SUM(CASE WHEN tipo = 'PDC' THEN qtde END) PDC,
                        SUM(CASE WHEN tipo = 'NFS_MED3M' THEN qtde END) NFS_MED3M,
                        SUM(CASE WHEN tipo = 'PDV_BLQ' THEN qtde END) PDV_BLQ,
                        SUM(CASE WHEN tipo = 'NFS_MES' THEN qtde END) NFS_MES
                   FROM MAZ_PLANEJAMENTO_PRODUCAO_VW x
                   JOIN CLI_ITENS_VW civ ON x.ITEMPR_ID = civ.ITEMPR_ID
                   JOIN (SELECT '513,3119,3120,3628' ax, 1 empr_id FROM DUAL UNION ALL
                         SELECT '631' ax, 3 empr_id FROM DUAL UNION ALL
                         SELECT '769' ax, 5 empr_id FROM DUAL) ax_disp_venda ON x.EMPR_ID = ax_disp_venda.empr_id
                   JOIN (SELECT '657,1689' ax, 1 empr_id FROM DUAL UNION ALL
                         SELECT '632,1690' ax, 3 empr_id FROM DUAL UNION ALL
                         SELECT '1809' ax, 5 empr_id FROM DUAL) ax_at ON x.EMPR_ID = ax_at.empr_id
                  WHERE x.EMPR_ID = :empresa_id
                  GROUP BY x.EMPR_ID, civ.ITEM_ID, x.TMASC_ITEM_ID, civ.COD_ITEM, civ.ITEM_DESC_TECNICA,
                           civ.ITEG_TP_ITEM, civ.COD_UNID_MED, x.ITEMPR_ID, ax_disp_venda.ax, ax_at.ax
               )
              ORDER BY COD_ITEM
        """), {"empresa_id": empresa_id})
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if val is not None and hasattr(val, "isoformat"):
                    row[i] = str(val)
        return {"columns": col_desc, "rows": rows, "count": len(rows)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/ppcp/ordens-analise-planejador")
async def ppcp_ordens_analise_planejador(data_fim: str, empresa_id: int = 1, planejador: str = None):
    """
    Portado de reports.js:ppcpOrdensAnalisePlanejador (ordens_analise_planejador.mkq,
    bloco Principal apenas - os 6 blocos de drill/impressao do original nao foram
    portados). Filtro avancado de planejador do original foi adicionado (materia-prima
    e texto livre de ordens continuam de fora); mostra todas as ordens em aberto da
    empresa com entrega ate a data informada.

    Entrada: data_fim (query, obrigatorio, formato YYYY-MM-DD), empresa_id
    (query, default 1) e planejador (query, opcional - filtra por ITPL_COD_FUNC).
    data_fim e' interpolado num TO_DATE via bind, entao formato invalido gera
    erro Oracle (500), nao SQL injection.
    """
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(with_cli_itens_vw("""
            SELECT z.cod_item, z.item_desc_tecnica,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = o.tmasc_item_id) MASCARA,
                   z.itpl_cod_func,
                   NUM_ORDEM, O.DT_INICIAL, O.DT_FINAL, O.DT_LIBERACAO,
                   DECODE(O.IMPRESSA, 1, 'S', 0, 'N') IMPRESSA, O.QTDE, O.QTDE_PENDENTE,
                   z.llc, Z.itpl_tempo_rep
              FROM FOCCO3I.TORDENS o
              JOIN CLI_ITENS_VW z ON (o.itpl_id = z.itpl_id)
             WHERE o.empr_id = :empresa_id
               AND o.final = 0
               AND o.dt_final <= TO_DATE(:data_fim, 'YYYY-MM-DD')
               AND (:planejador IS NULL OR z.itpl_cod_func = :planejador)
             ORDER BY o.dt_inicial
        """), {"empresa_id": empresa_id, "data_fim": data_fim, "planejador": planejador or None})
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if val is not None and hasattr(val, "isoformat"):
                    row[i] = str(val)
        return {"columns": col_desc, "rows": rows, "count": len(rows)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/ppcp/ordem-demandas")
async def ppcp_ordem_demandas(num_ordem: str, empresa_id: int = 1):
    """
    Detalhamento das demandas (componentes) de UMA ordem de fabricacao aberta -
    portado de reports.js/ordens_analise_planejador.mkq, bloco "DRILL DEMANDAS"
    (no OTM original, abria ao clicar numa ordem do relatorio "Ordens em
    Aberto (Analise do Planejador)"). Usado pelo modal de detalhe da mesma
    tela em relatorios.js.

    Le a demanda JA EXPLODIDA em FOCCO3I.TDEMANDAS (uma linha por componente
    da ordem, gravada pelo core do ERP quando a ordem foi criada/planejada) -
    este endpoint nao recalcula a explosao da estrutura, so exibe o que ja
    esta gravado.

    Para cada componente retorna tipo (Comprado/Fabricado/Terceirizado), qtde
    total/pendente, saldo em estoque (e se esse saldo e insuficiente pra
    pendencia) e uma mensagem de situacao (em estoque, sem ordem, em producao
    em qual OF/operacao, requisitada, em transito ou item comprado) -
    replicando a logica de MAZ_RET_SIT_DEM_ORD_FC do .mkq original.

    Simplificacoes assumidas em relacao ao .mkq original: nao inclui o
    indicador de cor (coluna "Sin" - so fazia sentido no grid do OTM) nem o
    horario do ultimo apontamento (HORA_INICIO de TORDENS_MOVTO) junto da
    mensagem "em producao" - a mensagem ainda diz em qual OF/operacao, so sem
    o timestamp exato.

    Entrada: num_ordem (query, obrigatorio - o NUM_ORDEM da ordem, nao o ID
    interno) e empresa_id (query, default 1). 404 se nao existir ordem aberta
    (FINAL=0) com esse NUM_ORDEM para essa empresa.
    """
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(with_cli_itens_vw("""
            SELECT O.ID, O.NUM_ORDEM, z.COD_ITEM, z.ITEM_DESC_TECNICA,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = O.TMASC_ITEM_ID) MASCARA,
                   O.DT_INICIAL, O.DT_FINAL, O.QTDE, O.QTDE_PENDENTE
              FROM FOCCO3I.TORDENS O
              JOIN CLI_ITENS_VW z ON (O.ITPL_ID = z.ITPL_ID)
             WHERE O.NUM_ORDEM = :num_ordem
               AND O.EMPR_ID = :empresa_id
               AND O.FINAL = 0
        """), {"num_ordem": num_ordem, "empresa_id": empresa_id})
        cab = cursor.fetchone()
        if not cab:
            raise HTTPException(status_code=404, detail="Ordem aberta nao encontrada para essa empresa/numero.")
        ordem_id = cab[0]
        cabecalho = {
            "id": cab[0],
            "num_ordem": cab[1],
            "cod_item": cab[2],
            "item_desc_tecnica": cab[3],
            "mascara": cab[4],
            "dt_inicial": str(cab[5]) if cab[5] else None,
            "dt_final": str(cab[6]) if cab[6] else None,
            "qtde": cab[7],
            "qtde_pendente": cab[8],
        }

        cursor.execute("""
            SELECT COD_ITEM, TMASC_ITEM_ID, DESC_TECNICA, TP_ITEM, QTDE, QTDE_PENDENTE,
                   CASE WHEN OTIMIZA.MAZ_RET_SLD_ESTQ_FC(EMPR_ID, ITEM_ID, TMASC_ITEM_ID, NULL, 1) < QTDE_PENDENTE
                        THEN 'INSUFICIENTE' ELSE 'OK' END SITUACAO_ESTOQUE,
                   OTIMIZA.MAZ_RET_SLD_ESTQ_FC(EMPR_ID, ITEM_ID, TMASC_ITEM_ID, NULL, 1) ESTOQUE_ATUAL,
                   (SELECT tm.COD_UNID_MED
                      FROM FOCCO3I.TITENS_ESTOQUE te JOIN FOCCO3I.TUNID_MED tm ON (te.UNID_MED_ID = tm.ID)
                     WHERE te.ITEMPR_ID = x.ITEMPR_ID) UM,
                   CASE WHEN IND = -1 THEN NULL
                        WHEN IND = 0 THEN 'Requisitada'
                        WHEN IND = 4 THEN 'Em trânsito'
                        WHEN IND = 1 THEN 'Em estoque'
                        WHEN IND = 3 THEN 'Sem ordem'
                        WHEN IND = 9 THEN 'Item comprado'
                        ELSE 'Em produção ' ||
                             CASE WHEN IND > 0 THEN
                                 (SELECT 'na OF ' || NUM_ORDEM || ' (sem apontamento)' FROM FOCCO3I.TORDENS WHERE ID = IND)
                             ELSE
                                 (SELECT 'na OF ' || NUM_ORDEM || ' (' || OP.COD_OPERACAO || '-' || OP.DESCRICAO || ')'
                                    FROM FOCCO3I.TORDENS O, FOCCO3I.TORDENS_ROT R, FOCCO3I.TOPERACAO OP
                                   WHERE R.ID = -IND AND O.ID = R.ORDEM_ID AND OP.ID = R.OPERACAO_ID)
                             END
                   END MENSAGEM
              FROM (
                SELECT
                    I.COD_ITEM, D.TMASC_ITEM_ID, I.DESC_TECNICA, D.FINAL, D.QTDE_PENDENTE, D.QTDE,
                    ENG.TP_ITEM, IE.EMPR_ID, IE.ITEM_ID, P.ITEMPR_ID,
                    CASE WHEN D.FINAL = 0 AND D.QTDE_PENDENTE > 0
                         THEN OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC(NULL, D.ID, ENG.TP_ITEM)
                         ELSE -1 END IND,
                    D.ID
                FROM FOCCO3I.TDEMANDAS D, FOCCO3I.TITENS_PLANEJAMENTO P, FOCCO3I.TITENS_EMPR IE,
                     FOCCO3I.TITENS I, FOCCO3I.TITENS_ENGENHARIA ENG
               WHERE D.ORDEM_ID = :ordem_id
                 AND P.ID = D.ITPL_ID
                 AND IE.ID = P.ITEMPR_ID
                 AND I.ID = IE.ITEM_ID
                 AND ENG.ITEMPR_ID = IE.ID
              ) x
             ORDER BY TP_ITEM, COD_ITEM
        """, {"ordem_id": ordem_id})
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if val is not None and hasattr(val, "isoformat"):
                    row[i] = str(val)
        return {"cabecalho": cabecalho, "columns": col_desc, "rows": rows, "count": len(rows)}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/ppcp/mps")
async def ppcp_mps(empresa_id: int = 1):
    """
    MPS - Plano Mestre de Producao, visao consolidada por item. Relatorio NOVO
    (nao e' porte de nenhum .mkq do OTM) - foi pedido para replicar, com os
    dados do FOCCO3I/OTIMIZA, uma tela equivalente de outro sistema (Soprano/
    Nesher) que o usuario tem em paralelo. Reaproveita a mesma fonte de dados
    de ppcp_analise_planejamento_principal (MAZ_PLANEJAMENTO_PRODUCAO_VW) e os
    campos de politica de planejamento ja expostos por CLI_ITENS_VW (tempo de
    reposicao, lote minimo/multiplo, estoque/cobertura de seguranca).

    Como o layout original e' de um sistema de terceiros (sem acesso ao codigo/
    formulas dele), as colunas abaixo foram definidas com regras proprias,
    documentadas aqui para poderem ser ajustadas depois:
      - Estoque: saldo atual em todos os almoxarifados (MAZ_RET_SLD_ESTQ_FC).
      - Ordens: soma do QTDE_PENDENTE das ordens de fabricacao ABERTAS (FINAL=0,
        tipo 'ORD' na view) MAIS o saldo em aberto de pedidos de compra (tipo
        'PDC' na view, mesma origem de CLI_IPDC_VW/FOCCO3I.TPED_COMPRA+
        TPEDC_ITEM usada em OTM/queries/cli/sup/Pedidos_Compra*.mkq). Um item
        de procedencia COMPRADA normalmente so tem pedido de compra (nao tem
        ordem de fabricacao) e um FABRICADO normalmente so tem ordem de
        fabricacao - por isso soma os dois em vez de escolher um: cobre os
        dois casos sem precisar checar o tipo do item.
      - Pedidos Venda: soma dos pedidos de venda liberados + bloqueados (so
        para exibicao); a projecao/necessidade abaixo usa SO o liberado
        (mesma logica de ppcp_analise_planejamento_principal - pedido
        bloqueado nao e' demanda firme).
      - Previsao: previsao de vendas do mes corrente (TPREV_VENDAS).
      - Med Venda: NAO e' recalculada a partir do faturamento - e' o parametro
        TITENS_PLANEJAMENTO.CONS_MEDIO (consumo medio) que o planejador
        mantem cadastrado.
      - TR / L Min / Estoque Politica: tempo de reposicao, lote minimo e
        estoque de seguranca, todos cadastrados em TITENS_PLANEJAMENTO.
        L Econ: assumido como o LOTE_MULT (lote multiplo) cadastrado - o
        layout original nao deixa claro se "L Econ" e' outro campo; ajustar
        aqui se for diferente.
      - Dias Politica: FIXO em 30 para todos os itens por enquanto (valor de
        exercicio - o dado cadastrado ITPL_COB_SEG nao esta confiavel/
        calibrado ainda). E' so exibicao, nao entra em nenhuma formula
        abaixo (quem entra na formula e' o Estoque Politica, cadastrado
        separadamente). Ajustar aqui quando a cobertura de seguranca em
        dias for revisada por item.
      - Projecao de Estoque (Quantidade): Estoque + Ordens (ja somando ordem de
        fabricacao + pedido de compra, ver acima) - MAIOR(Previsao, Pedido
        Venda Liberado) - mesma formula do ESTQ_PROJ_INI do relatorio de
        Analise de Planejamento. Dias: a projecao convertida em dias de
        consumo, assumindo Med Venda como consumo MENSAL (Quantidade*30/Med
        Venda).
      - Nec Producao: falta liquida sem lote (mesma formula do PRODUZIR do
        relatorio de Analise de Planejamento, agora usando o Ordens ja
        combinado acima), zerada quando negativa. Nec Prod Politica: Nec
        Producao ajustada pela politica de lote (arredonda para o Lote
        Minimo e, acima dele, para multiplos do Lote Multiplo), garantindo
        tambem cobrir o Estoque Politica quando a projecao ficar abaixo dele
        mesmo sem falta bruta.
      - Plano de Producao (Quant/LP): Quant = Nec Prod Politica (sugestao, NAO
        e' uma ordem de producao ja liberada/gravada). LP = data sugerida de
        liberacao = hoje + Tempo de Reposicao - aproximacao simples, nao
        considera calendario de fabrica/feriados.

    Removidos de uma versao anterior deste relatorio, por nao fazerem sentido
    ainda: Categoria (classificacao do item) e Tend (tendencia de consumo).

    So retorna itens com alguma posicao diferente de zero (estoque, ordem,
    pedido de venda, previsao ou necessidade de producao), para nao poluir a
    tela com itens totalmente parados.

    Entrada: empresa_id (query, default 1).
    """
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(with_cli_itens_vw("""
            SELECT COD_ITEM, ITEM_DESC_TECNICA,
                   ESTOQUE, ORDENS, PEDIDOS_VENDA, PREVISAO, MED_VENDA,
                   TR, L_MIN, L_ECON, DIAS_POLITICA, ESTOQUE_POLITICA,
                   PROJ_QTDE,
                   CASE WHEN MED_VENDA IS NULL OR MED_VENDA = 0 THEN NULL
                        ELSE ROUND(PROJ_QTDE * 30 / MED_VENDA) END PROJ_DURAR_DIAS,
                   NEC_PRODUCAO,
                   CASE WHEN NEC_COM_SEGURANCA <= 0 THEN 0
                        WHEN NEC_COM_SEGURANCA <= NVL(L_MIN, 0) THEN NVL(L_MIN, 0)
                        WHEN NVL(L_ECON, 0) = 0 THEN CEIL(NEC_COM_SEGURANCA)
                        ELSE NVL(L_MIN, 0) + CEIL((NEC_COM_SEGURANCA - NVL(L_MIN, 0)) / L_ECON) * L_ECON
                   END NEC_PROD_POLITICA,
                   TRUNC(SYSDATE) + NVL(TR, 0) LP_SUGERIDO
              FROM (
                SELECT d.*,
                       GREATEST(NEC_PRODUCAO, NVL(ESTOQUE_POLITICA, 0) - PROJ_QTDE, 0) NEC_COM_SEGURANCA
                  FROM (
                    SELECT c.*,
                           NVL(ESTOQUE, 0) + NVL(ORDENS, 0) - GREATEST(NVL(PREVISAO, 0), NVL(PDV_LIB_NET, 0)) PROJ_QTDE,
                           GREATEST(0, (GREATEST(NVL(PREVISAO, 0), NVL(PDV_LIB_NET, 0)) + NVL(DEM, 0))
                                       - (NVL(ESTOQUE, 0) + NVL(ORDENS, 0))) NEC_PRODUCAO
                      FROM (
                        SELECT civ.COD_ITEM, civ.ITEM_DESC_TECNICA,
                               OTIMIZA.MAZ_RET_SLD_ESTQ_FC(x.EMPR_ID, civ.ITEM_ID, x.TMASC_ITEM_ID, NULL, 1) ESTOQUE,
                               NVL(SUM(CASE WHEN tipo = 'ORD' THEN qtde END), 0)
                                 + NVL(SUM(CASE WHEN tipo = 'PDC' THEN qtde END), 0) ORDENS,
                               SUM(CASE WHEN tipo IN ('PDV_LIB', 'PDV_BLQ') THEN qtde END) PEDIDOS_VENDA,
                               SUM(CASE WHEN tipo = 'PDV_LIB' THEN qtde END) PDV_LIB_NET,
                               SUM(CASE WHEN tipo = 'PV' THEN qtde END) PREVISAO,
                               SUM(CASE WHEN tipo = 'DEM' THEN qtde END) DEM,
                               civ.ITPL_CONS_MEDIO MED_VENDA,
                               civ.ITPL_TEMPO_REP TR,
                               civ.LOTE_MIN L_MIN,
                               civ.LOTE_MULT L_ECON,
                               30 DIAS_POLITICA,
                               civ.ITPL_ESTQ_SEG ESTOQUE_POLITICA
                          FROM MAZ_PLANEJAMENTO_PRODUCAO_VW x
                          JOIN CLI_ITENS_VW civ ON (x.ITEMPR_ID = civ.ITEMPR_ID)
                         WHERE x.EMPR_ID = :empresa_id
                         GROUP BY civ.COD_ITEM, civ.ITEM_DESC_TECNICA,
                                  x.EMPR_ID, civ.ITEM_ID, x.TMASC_ITEM_ID, civ.ITPL_CONS_MEDIO,
                                  civ.ITPL_TEMPO_REP, civ.LOTE_MIN, civ.LOTE_MULT,
                                  civ.ITPL_ESTQ_SEG
                      ) c
                  ) d
              )
             WHERE NVL(ESTOQUE, 0) != 0 OR NVL(ORDENS, 0) != 0 OR NVL(PEDIDOS_VENDA, 0) != 0
                OR NVL(PREVISAO, 0) != 0 OR NVL(NEC_PRODUCAO, 0) != 0
             ORDER BY COD_ITEM
        """), {"empresa_id": empresa_id})
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if val is not None and hasattr(val, "isoformat"):
                    row[i] = str(val)
        return {"columns": col_desc, "rows": rows, "count": len(rows)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/ppcp/planejadores")
async def ppcp_planejadores(empresa_id: int = 1):
    """
    Lista de planejadores (ITPL_COD_FUNC/ITPL_NOME_FUNC) distintos em
    CLI_ITENS_VW, usada para popular o filtro de planejador do relatorio
    Ordens em Aberto (Analise do Planejador).

    Entrada: empresa_id (query, default 1).
    """
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(with_cli_itens_vw("""
            SELECT DISTINCT ITPL_COD_FUNC, ITPL_NOME_FUNC
              FROM CLI_ITENS_VW
             WHERE EMPR_ID = :empresa_id AND ITPL_COD_FUNC IS NOT NULL
             ORDER BY ITPL_NOME_FUNC
        """), {"empresa_id": empresa_id})
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        return {"rows": rows}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/fiscal/notas-entrada")
async def fiscal_notas_entrada(empresa_id: int = 1, cod_item: str = None, descricao: str = None, dt_ini: str = None, dt_fim: str = None):
    """
    Portado de reports.js:fiscalNotasEntrada. Substitui CLI_INFE_VW (join
    CLI_ITENS_VW), ambas INVALID localmente por grant - mesmo join, direto nas
    tabelas base. Cobre os dois itens identicos do menu Fiscal (Nota Fiscal de
    Entrada / NF Entrada Servico).

    Filtro por codigo do item (cod_item) e periodo (dt_ini/dt_fim) foram
    adicionados aqui - nao existem no .mkq original. Todos opcionais e
    combinaveis (ex.: so item, so periodo, ou os dois - "item X no periodo Y").
    Sem nenhum filtro, traz todo o historico da empresa.

    Entrada: empresa_id (query, default 1), cod_item e descricao (query,
    opcionais - filtro LIKE case-insensitive) e dt_ini/dt_fim (query,
    opcionais, YYYY-MM-DD - filtram por DT_ENT quando informados).
    """
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT it.COD_ITEM, it.DESC_TECNICA ITEM_DESC,
                   te.DT_ENT, te.NUM_NF, f.DESCRICAO FORNECEDOR,
                   tn.NUM_ITE, tn.QTDE, te.DT_EMIS, tn.VLR_TOTAL
              FROM FOCCO3I.TNFS_ENTRADA te
              JOIN FOCCO3I.TITENS_NFE tn ON tn.NFE_ID = te.ID
              JOIN FOCCO3I.TFORNECEDORES f ON te.TFOR_ID = f.ID
              JOIN FOCCO3I.TITENS_SUPRIMENTOS its ON tn.ITES_ID = its.ID
              JOIN FOCCO3I.TITENS_EMPR ite2 ON its.ITEMPR_ID = ite2.ID
              JOIN FOCCO3I.TITENS it ON ite2.ITEM_ID = it.ID
              JOIN FOCCO3I.TTIPOS_NF_ENT tne ON tn.TTP_NF_ENT_ID = tne.ID
             WHERE te.EMPR_ID = :empresa_id
               AND (:dt_ini IS NULL OR te.DT_ENT >= TO_DATE(:dt_ini, 'YYYY-MM-DD'))
               AND (:dt_fim IS NULL OR te.DT_ENT <= TO_DATE(:dt_fim, 'YYYY-MM-DD'))
               AND (:cod_item IS NULL OR UPPER(it.COD_ITEM) LIKE UPPER('%' || :cod_item || '%'))
               AND (:descricao IS NULL OR UPPER(it.DESC_TECNICA) LIKE UPPER('%' || :descricao || '%'))
             ORDER BY te.DT_ENT, te.NUM_NF, tn.NUM_ITE
        """, {
            "dt_ini": dt_ini or None,
            "dt_fim": dt_fim or None,
            "empresa_id": empresa_id,
            "cod_item": cod_item or None,
            "descricao": descricao or None,
        })
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if val is not None and hasattr(val, "isoformat"):
                    row[i] = str(val)
        return {"columns": col_desc, "rows": rows, "count": len(rows)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/ppcp/dados-planejamento")
async def ppcp_dados_planejamento(empresa_id: int = 1, cod_item: str = None, descricao: str = None):
    """
    Portado de reports.js:ppcpDadosPlanejamento (dados_planejamento_v2.mkq,
    "Listagem de Itens"). O parametro somenteAtivos do original ficou fixo em
    ativos (i.sit = 1) - nao exposto na tela.

    Filtros por codigo/descricao do item (cod_item, descricao) foram adicionados
    aqui - nao existem no .mkq original - para nao obrigar a trazer o cadastro
    inteiro da empresa de uma vez.

    Entrada: empresa_id (query, default 1), cod_item e descricao (query,
    opcionais - filtro LIKE case-insensitive, via bind).
    """
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT COD_ITEM, DESC_TECNICA, COD_UNID_MED, TIPO, CONF, SIT,
                   COD_GRP_ITE, DESCRICAO, TEMPO_REP, COB_SEG, CONS_MEDIO,
                   ESTQ_SEG, LOTE_MIN, LOTE_MAX, LOTE_MULT, AGRUPAMENTO
              FROM (
                SELECT P.ID, IE.EMPR_ID, I.COD_ITEM, IE.ID ITEMPR_ID, I.DESC_TECNICA, UM.COD_UNID_MED,
                       DECODE(eng.TP_ITEM, 'C', 'Comprado', 'F', 'Fabricado', 'T', 'Terceirizado') TIPO,
                       DECODE(i.CONFIGURADO, 1, 'Sim', 'Não') CONF,
                       CASE WHEN i.sit + ie.sit < 2 THEN 'Inativo' ELSE 'Ativo' END SIT,
                       G.COD_GRP_ITE, G.DESCRICAO, P.LLC, P.TEMPO_REP, P.COB_SEG, P.CONS_MEDIO,
                       P.ESTQ_SEG, P.LOTE_MIN, P.LOTE_MAX, P.LOTE_MULT, P.AGRUPAMENTO
                  FROM FOCCO3I.titens i, FOCCO3I.titens_empr ie, FOCCO3I.titens_planejamento p,
                       FOCCO3I.titens_engenharia eng, FOCCO3I.tgrp_clas_ite g, FOCCO3I.tunid_med um,
                       FOCCO3I.titens_estoque est
                 WHERE i.id = ie.item_id
                   AND p.itempr_id = ie.id
                   AND eng.ITEMPR_ID = ie.id
                   AND g.id = p.GRP_CLAS_ID
                   AND est.ITEMPR_ID = ie.id
                   AND um.id = est.UNID_MED_ID
                   AND i.CONFIGURADO = 0
                   AND ie.empr_id = :empresa_id
                   AND i.sit = 1
                   AND (:cod_item IS NULL OR UPPER(i.COD_ITEM) LIKE UPPER('%' || :cod_item || '%'))
                   AND (:descricao IS NULL OR UPPER(i.DESC_TECNICA) LIKE UPPER('%' || :descricao || '%'))
              ) x
             ORDER BY COD_ITEM
        """, {
            "empresa_id": empresa_id,
            "cod_item": cod_item or None,
            "descricao": descricao or None,
        })
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if val is not None and hasattr(val, "isoformat"):
                    row[i] = str(val)
        return {"columns": col_desc, "rows": rows, "count": len(rows)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/fiscal/notas-saida")
async def fiscal_notas_saida(empresa_id: int = 1, cod_item: str = None, descricao: str = None, dt_ini: str = None, dt_fim: str = None):
    """
    Par simetrico de /api/fiscal/notas-entrada, para NF de saida - reaproveita
    o join que antes vivia em contabil_relatorio_nf (ramo tipo != "entrada"),
    so que sem o parametro tipo (esta rota so cobre saida) e com os mesmos
    filtros opcionais/combinaveis de item e periodo do par de entrada.

    Entrada: empresa_id (query, default 1), cod_item e descricao (query,
    opcionais - filtro LIKE case-insensitive) e dt_ini/dt_fim (query,
    opcionais, YYYY-MM-DD - filtram por DT_EMIS quando informados).
    """
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT t4.COD_ITEM, t4.DESC_TECNICA ITEM_DESC,
                   ts.DT_EMIS, ts.NUM_NF,
                   tn.VLR_CONTABIL, tn.BASE_ICMS, tn.VLR_ICMS,
                   tn.BASE_PIS, tn.VLR_PIS, tn.VLR_COFINS
              FROM FOCCO3I.TNFS_SAIDA ts
              JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
              JOIN FOCCO3I.TITENS_COMERCIAL tc ON tn.ITCM_ID = tc.ID
              JOIN FOCCO3I.TTIPOS_NF tn2 ON tn.TPNF_ID = tn2.ID
              JOIN FOCCO3I.TNATUREZAS_OPERACAO to2 ON tn2.NAOP_ID = to2.ID
              JOIN FOCCO3I.TITENS_EMPR te ON tc.ITEMPR_ID = te.ID
              JOIN FOCCO3I.TITENS t4 ON te.ITEM_ID = t4.ID
             WHERE ts.DT_CANC IS NULL
               AND ts.EMPR_ID = :empresa_id
               AND (:dt_ini IS NULL OR ts.DT_EMIS >= TO_DATE(:dt_ini, 'YYYY-MM-DD'))
               AND (:dt_fim IS NULL OR ts.DT_EMIS <= TO_DATE(:dt_fim, 'YYYY-MM-DD'))
               AND (:cod_item IS NULL OR UPPER(t4.COD_ITEM) LIKE UPPER('%' || :cod_item || '%'))
               AND (:descricao IS NULL OR UPPER(t4.DESC_TECNICA) LIKE UPPER('%' || :descricao || '%'))
             ORDER BY ts.DT_EMIS, ts.NUM_NF
        """, {
            "dt_ini": dt_ini or None,
            "dt_fim": dt_fim or None,
            "empresa_id": empresa_id,
            "cod_item": cod_item or None,
            "descricao": descricao or None,
        })
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if val is not None and hasattr(val, "isoformat"):
                    row[i] = str(val)
        return {"columns": col_desc, "rows": rows, "count": len(rows)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


# Codigo de item sempre fora dos rankings do dashboard de Faturamento (nao
# representa venda de produto de verdade - distorce tanto o total por valor
# quanto, principalmente, o total por quantidade).
COD_ITEM_EXCLUIDO_FATURAMENTO = "30.010.0737"

# Definicao "oficial" de faturamento usada no Acompanhamento de Faturamento
# (src/comercial.js, antes da migracao pra Python): so NF de tipo receita
# (TTIPOS_NF.RECEITA = 1), nao cancelada (SIT_NF <> 'C', nao DT_CANC IS NULL),
# e o valor liquido de descontos/PIS/COFINS de zona franca - nao VLR_CONTABIL
# bruto. Usada nos tres endpoints de /api/fiscal/faturamento-* pra bater com
# o numero que o financeiro/comercial ja considera "faturamento".
FATURAMENTO_VALOR_SQL = "(tn.VLR_LIQ - NVL(tn.VLR_DESC, 0) - NVL(tn.VLR_DESC_ZF, 0) - NVL(tn.VLR_PIS_ZF, 0) - NVL(tn.VLR_COFINS_ZF, 0))"
FATURAMENTO_JOIN_TIPO_NF = "JOIN FOCCO3I.TTIPOS_NF tp ON tp.ID = tn.TPNF_ID"
FATURAMENTO_FILTRO_RECEITA = "ts.SIT_NF <> 'C' AND tp.RECEITA = 1"


def primeiro_dia_meses_atras(quantidade):
    # "Primeiro dia do mes que comecou ha `quantidade` meses" - usado para
    # calcular a janela padrao (ultimos 12 meses) do dashboard de Faturamento
    # sem depender de bibliotecas externas de data.
    agora = datetime.now()
    mes_total = agora.month - 1 - quantidade
    ano = agora.year + mes_total // 12
    mes = mes_total % 12 + 1
    return datetime(ano, mes, 1).strftime("%Y-%m-%d")


@app.get("/api/fiscal/faturamento-mensal")
async def fiscal_faturamento_mensal(empresa_id: int = 1):
    """
    Faturamento (definicao oficial - ver FATURAMENTO_VALOR_SQL) de NF de
    saida agrupado por mes, nos ultimos 12 meses (incluindo o mes atual) -
    alimenta o grafico de barras horizontais do dashboard de Faturamento.
    Meses sem NF simplesmente nao aparecem no resultado; o front-end
    preenche com zero.

    Entrada: empresa_id (query, default 1).
    """
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(f"""
            SELECT TO_CHAR(ts.DT_EMIS, 'YYYY-MM') MES, SUM({FATURAMENTO_VALOR_SQL}) VLR_TOTAL
              FROM FOCCO3I.TNFS_SAIDA ts
              JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
              {FATURAMENTO_JOIN_TIPO_NF}
             WHERE {FATURAMENTO_FILTRO_RECEITA}
               AND ts.EMPR_ID = :empresa_id
               AND ts.DT_EMIS >= ADD_MONTHS(TRUNC(SYSDATE, 'MM'), -11)
             GROUP BY TO_CHAR(ts.DT_EMIS, 'YYYY-MM')
             ORDER BY MES
        """, {"empresa_id": empresa_id})
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        return {"rows": rows}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/fiscal/faturamento-por-produto")
async def fiscal_faturamento_por_produto(empresa_id: int = 1, dt_ini: str = None, dt_fim: str = None, order_by: str = "valor", limit: int = 15):
    """
    Faturamento (definicao oficial - ver FATURAMENTO_VALOR_SQL) de NF de
    saida agrupado por produto (COD_ITEM/DESC_TECNICA), somando o valor e
    QTDE no periodo - alimenta os dois graficos de barras verticais (top
    produtos por valor e por quantidade) do dashboard de Faturamento. Sem
    dt_ini/dt_fim, usa a mesma janela dos ultimos 12 meses do grafico
    mensal. Exclui sempre COD_ITEM_EXCLUIDO_FATURAMENTO (nao e produto de
    verdade, distorce o ranking).

    Entrada: empresa_id (query, default 1), dt_ini/dt_fim (query, opcionais,
    YYYY-MM-DD), order_by ("valor" ou "qtde", default "valor" - define o
    ranking usado para cortar em limit) e limit (query, default 15).
    """
    if order_by not in ("valor", "qtde"):
        raise HTTPException(status_code=400, detail="order_by_invalido")
    dt_ini_efetivo = dt_ini or primeiro_dia_meses_atras(11)
    dt_fim_efetivo = dt_fim or datetime.now().strftime("%Y-%m-%d")
    order_col = "VLR_TOTAL" if order_by == "valor" else "QTDE_TOTAL"
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(f"""
            SELECT COD_ITEM, ITEM_DESC, VLR_TOTAL, QTDE_TOTAL FROM (
              SELECT t4.COD_ITEM, t4.DESC_TECNICA ITEM_DESC,
                     SUM({FATURAMENTO_VALOR_SQL}) VLR_TOTAL, SUM(tn.QTDE) QTDE_TOTAL
                FROM FOCCO3I.TNFS_SAIDA ts
                JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
                {FATURAMENTO_JOIN_TIPO_NF}
                JOIN FOCCO3I.TITENS_COMERCIAL tc ON tn.ITCM_ID = tc.ID
                JOIN FOCCO3I.TITENS_EMPR te ON tc.ITEMPR_ID = te.ID
                JOIN FOCCO3I.TITENS t4 ON te.ITEM_ID = t4.ID
               WHERE {FATURAMENTO_FILTRO_RECEITA}
                 AND ts.EMPR_ID = :empresa_id
                 AND ts.DT_EMIS >= TO_DATE(:dt_ini, 'YYYY-MM-DD')
                 AND ts.DT_EMIS <= TO_DATE(:dt_fim, 'YYYY-MM-DD')
                 AND t4.COD_ITEM <> :cod_item_excluido
               GROUP BY t4.COD_ITEM, t4.DESC_TECNICA
               ORDER BY {order_col} DESC
            )
             WHERE ROWNUM <= :limit
        """, {
            "empresa_id": empresa_id,
            "dt_ini": dt_ini_efetivo,
            "dt_fim": dt_fim_efetivo,
            "limit": limit,
            "cod_item_excluido": COD_ITEM_EXCLUIDO_FATURAMENTO,
        })
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        return {"columns": col_desc, "rows": rows}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/fiscal/faturamento-por-mascara")
async def fiscal_faturamento_por_mascara(empresa_id: int = 1, dt_ini: str = None, dt_fim: str = None, order_by: str = "valor", limit: int = 15):
    """
    Faturamento (definicao oficial - ver FATURAMENTO_VALOR_SQL) de NF de
    saida agrupado por COD_ITEM + mascara (TMASC_ITEM_ID em TITENS_NFS,
    resolvida via TMASC_ITEM) - cada barra e' uma combinacao item+mascara
    (a mesma peca pode sair por mascaras/moldes diferentes). O rotulo
    (LABEL) traz "COD_ITEM - MASCARA", sem a descricao do item (fica curto
    demais pra caber 15 barras). Alimenta o segundo par de graficos (por
    valor e por quantidade) do dashboard de Faturamento, abaixo dos
    graficos por produto. Linhas sem mascara viram "(Sem máscara)". Exclui
    sempre COD_ITEM_EXCLUIDO_FATURAMENTO (nao e produto de verdade, distorce
    o ranking).

    Entrada: empresa_id (query, default 1), dt_ini/dt_fim (query, opcionais,
    YYYY-MM-DD - sem eles, usa os ultimos 12 meses), order_by ("valor" ou
    "qtde", default "valor") e limit (query, default 15).
    """
    if order_by not in ("valor", "qtde"):
        raise HTTPException(status_code=400, detail="order_by_invalido")
    dt_ini_efetivo = dt_ini or primeiro_dia_meses_atras(11)
    dt_fim_efetivo = dt_fim or datetime.now().strftime("%Y-%m-%d")
    order_col = "VLR_TOTAL" if order_by == "valor" else "QTDE_TOTAL"
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(f"""
            SELECT LABEL, VLR_TOTAL, QTDE_TOTAL FROM (
              SELECT t4.COD_ITEM || ' - ' || NVL(mt.MASCARA, '(Sem máscara)') LABEL,
                     SUM({FATURAMENTO_VALOR_SQL}) VLR_TOTAL, SUM(tn.QTDE) QTDE_TOTAL
                FROM FOCCO3I.TNFS_SAIDA ts
                JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
                {FATURAMENTO_JOIN_TIPO_NF}
                JOIN FOCCO3I.TITENS_COMERCIAL tc ON tn.ITCM_ID = tc.ID
                JOIN FOCCO3I.TITENS_EMPR te ON tc.ITEMPR_ID = te.ID
                JOIN FOCCO3I.TITENS t4 ON te.ITEM_ID = t4.ID
                LEFT JOIN FOCCO3I.TMASC_ITEM mt ON mt.ID = tn.TMASC_ITEM_ID
               WHERE {FATURAMENTO_FILTRO_RECEITA}
                 AND ts.EMPR_ID = :empresa_id
                 AND ts.DT_EMIS >= TO_DATE(:dt_ini, 'YYYY-MM-DD')
                 AND ts.DT_EMIS <= TO_DATE(:dt_fim, 'YYYY-MM-DD')
                 AND t4.COD_ITEM <> :cod_item_excluido
               GROUP BY t4.COD_ITEM, NVL(mt.MASCARA, '(Sem máscara)')
               ORDER BY {order_col} DESC
            )
             WHERE ROWNUM <= :limit
        """, {
            "empresa_id": empresa_id,
            "dt_ini": dt_ini_efetivo,
            "dt_fim": dt_fim_efetivo,
            "limit": limit,
            "cod_item_excluido": COD_ITEM_EXCLUIDO_FATURAMENTO,
        })
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        return {"columns": col_desc, "rows": rows}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/fiscal/faturamento-detalhado")
async def fiscal_faturamento_detalhado(empresa_id: int = 1, dt_ini: str = None, dt_fim: str = None):
    """
    Faturamento (definicao oficial - ver FATURAMENTO_VALOR_SQL) de NF de saida,
    linha a linha (sem agregar) - usado pela exportacao CSV "Faturamento" da
    tela de Configuracoes. Traz item, cliente, mascara e o detalhamento de
    valores (bruto/desconto/liquido/impostos/contabil), nao so o total oficial.
    Sem dt_ini/dt_fim, usa a mesma janela dos ultimos 12 meses do dashboard.
    Exclui sempre COD_ITEM_EXCLUIDO_FATURAMENTO.

    Entrada: empresa_id (query, default 1), dt_ini/dt_fim (query, opcionais,
    YYYY-MM-DD).
    """
    dt_ini_efetivo = dt_ini or primeiro_dia_meses_atras(11)
    dt_fim_efetivo = dt_fim or datetime.now().strftime("%Y-%m-%d")
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(f"""
            SELECT ts.NUM_NF, ts.DT_EMIS,
                   cli.COD_CLI, cli.DESCRICAO CLIENTE,
                   t4.COD_ITEM, t4.DESC_TECNICA ITEM_DESC,
                   NVL(mt.MASCARA, '(Sem máscara)') MASCARA,
                   tn.QTDE, tn.PRECO_UNIT, tn.VLR_BRUTO, tn.VLR_DESC, tn.VLR_LIQ,
                   tn.VLR_ICMS, tn.VLR_IPI, tn.VLR_PIS, tn.VLR_COFINS, tn.VLR_CONTABIL,
                   {FATURAMENTO_VALOR_SQL} VALOR_FATURAMENTO
              FROM FOCCO3I.TNFS_SAIDA ts
              JOIN FOCCO3I.TITENS_NFS tn ON ts.ID = tn.NFS_ID
              {FATURAMENTO_JOIN_TIPO_NF}
              JOIN FOCCO3I.TITENS_COMERCIAL tc ON tn.ITCM_ID = tc.ID
              JOIN FOCCO3I.TITENS_EMPR te ON tc.ITEMPR_ID = te.ID
              JOIN FOCCO3I.TITENS t4 ON te.ITEM_ID = t4.ID
              JOIN FOCCO3I.TCLIENTES cli ON cli.ID = ts.CLI_ID
              LEFT JOIN FOCCO3I.TMASC_ITEM mt ON mt.ID = tn.TMASC_ITEM_ID
             WHERE {FATURAMENTO_FILTRO_RECEITA}
               AND ts.EMPR_ID = :empresa_id
               AND ts.DT_EMIS >= TO_DATE(:dt_ini, 'YYYY-MM-DD')
               AND ts.DT_EMIS <= TO_DATE(:dt_fim, 'YYYY-MM-DD')
               AND t4.COD_ITEM <> :cod_item_excluido
             ORDER BY ts.DT_EMIS, cli.DESCRICAO, t4.COD_ITEM
        """, {
            "empresa_id": empresa_id,
            "dt_ini": dt_ini_efetivo,
            "dt_fim": dt_fim_efetivo,
            "cod_item_excluido": COD_ITEM_EXCLUIDO_FATURAMENTO,
        })
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if val is not None and hasattr(val, "isoformat"):
                    row[i] = str(val)
        return {"columns": col_desc, "rows": rows}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/perfil-item/planos")
async def perfil_item_planos(empresa_id: int = 1):
    """
    Portado de perfilItem.js:listarPlanos. Lista os planos de MRP
    (FOCCO3I.TPLANOS) de uma empresa - usado para alimentar o seletor de
    "Plano" da tela de Perfil do Item.

    Entrada: empresa_id (query, default 1).
    """
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT ID, COD_PLANO, DESCRICAO
              FROM FOCCO3I.TPLANOS
             WHERE EMPR_ID = :empresa_id
             ORDER BY COD_PLANO
        """, {"empresa_id": empresa_id})
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        return {"columns": col_desc, "rows": rows, "count": len(rows)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/perfil-item/listar")
async def perfil_item_listar(
    plano: int,
    empresa_id: int = 1,
    tipo_item: str = "X",
    llc: int = 0,
    descricao: str = "",
    posicao: int = 0,
    estoq: int = 1,
):
    """
    Portado de perfilItem.js:listarPerfilItens (con_perfil.MKQ / CLI_PERFIL_PR).

    CLI_PERFIL_PR grava em CLI_PERFIL_WK, uma GLOBAL TEMPORARY TABLE
    (SYS$SESSION) - so existe dentro da MESMA conexao Oracle que a populou.
    Por isso, diferente dos outros endpoints, a conexao aqui chama a procedure
    E le o resultado antes de fechar (mesma logica de withConnection em
    perfilItem.js/db.js).

    Simplificacoes assumidas (iguais as de perfilItem.js): filtros de
    Planejador/Agrupamento/Tipo de Planejamento fixados em "todos" ('0','0',
    'MRP') - o original monta esses combos a partir de FOCCO3I.TFUNCIONARIOS e
    TGRP_CLAS_ITE, fora do escopo desta primeira versao; horizonte fixado em
    2999-01-01 (sem filtro real de data, igual ao original).

    O bloco DADOS do .mkq (detalhe/timeline de um item especifico, funcao
    detalharPerfilItem em perfilItem.js) NAO foi portado - e' uma tela
    diferente (dashboard de um item, nao uma tabela), fora do escopo desta
    leva de relatorios genericos.

    Entrada: empresa_id, plano (query, obrigatorios), tipo_item (query,
    default "X"), llc (query, default 0), descricao (query, filtro textual do
    proprio CLI_PERFIL_PR, default vazio), posicao (query, default 0), estoq
    (query, default 1).
    """
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        sessao = cursor.execute("SELECT SYS_CONTEXT('USERENV','SESSIONID') S FROM DUAL").fetchone()[0]
        cursor.execute(
            "begin CLI_PERFIL_PR(:sessao, :empresa_id, :plano, :tipo_item, '0', '0', 'MRP', :llc, :descricao, :posicao, :estoq, null, :horizonte); end;",
            {
                "sessao": sessao,
                "empresa_id": empresa_id,
                "plano": plano,
                "tipo_item": tipo_item,
                "llc": str(llc),
                "descricao": descricao,
                "posicao": posicao,
                "estoq": estoq,
                "horizonte": datetime(2999, 1, 1),
            },
        )
        cursor.execute("""
            SELECT X.LLC, X.COD_ITEM, X.DESC_ITEM,
                   (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = X.TMASC_ITEM_ID) MASCARA,
                   (SELECT TCI.COD_GRP_ITE FROM FOCCO3I.TITENS_SUPRIMENTOS S
                      JOIN FOCCO3I.TGRP_CLAS_ITE TCI ON S.GRP_CLAS_ID = TCI.ID
                     WHERE S.ITEMPR_ID = X.ITEMPR_ID) CLASSE
              FROM CLI_PERFIL_WK X WHERE X.ID > 0 ORDER BY X.LLC, X.DESC_ITEM
        """)
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        # Commit so depois de ja termos lido as linhas da GTT pra memoria (Python):
        # se CLI_PERFIL_PR gravar algo em tabela permanente (log/auditoria), sem
        # este commit isso seria descartado por rollback implicito no conn.close()
        # logo abaixo, silenciosamente. Fazer isso ANTES do fetchall (ou com a GTT
        # declarada ON COMMIT DELETE ROWS) apagaria os dados antes de le-los -
        # por isso o commit vem depois, nao antes.
        conn.commit()
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if val is not None and hasattr(val, "isoformat"):
                    row[i] = str(val)
        return {"columns": col_desc, "rows": rows, "count": len(rows)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


@app.get("/api/test")
async def test_connection():
    # Healthcheck: testa a conexao com o Oracle e retorna a versao do banco.
    # Sem parametros de entrada.
    conn = None
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("SELECT banner FROM v$version WHERE ROWNUM = 1")
        version = cursor.fetchone()[0]
        cursor.close()
        conn.close()
        return {"status": "ok", "oracle_version": version}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        _close_db(conn)


if __name__ == "__main__":
    print("Iniciando Oracle Table Explorer...")
    print(f"Conectando em {DB_USER}@{DB_HOST}:{DB_PORT}/{DB_SID or DB_SERVICE_NAME}")
    # host="0.0.0.0": escuta em todas as interfaces de rede, nao so localhost.
    uvicorn.run(app, host="0.0.0.0", port=SERVER_PORT)
