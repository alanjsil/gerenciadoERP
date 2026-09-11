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


@app.get("/api/views")
async def list_views():
    # Lista as views do schema DB_USER. O texto (DDL) de cada view vem
    # truncado em 500 caracteres so para preview; o texto completo esta
    # disponivel em GET /api/view/{view_name}. Sem parametros de entrada.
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


@app.get("/api/view/{view_name}")
async def view_definition(view_name: str):
    # Retorna a definicao (DDL) completa de uma view especifica.
    # Entrada: view_name (path) - nome da view, case-insensitive (convertido
    # para maiusculo na query). 404 se a view nao existir no schema DB_USER.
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


@app.get("/api/table/{table_name}")
async def table_columns(table_name: str):
    # Retorna a estrutura (colunas, tipos, tamanho, nulabilidade, default)
    # de uma tabela do schema DB_USER.
    # Entrada: table_name (path) - nome da tabela, case-insensitive.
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


@app.get("/api/ppcp/ordens-analise-planejador")
async def ppcp_ordens_analise_planejador(data_fim: str, empresa_id: int = 1):
    """
    Portado de reports.js:ppcpOrdensAnalisePlanejador (ordens_analise_planejador.mkq,
    bloco Principal apenas - os 6 blocos de drill/impressao do original nao foram
    portados). Filtros avancados do original (planejador, materia-prima, texto livre
    de ordens) tambem ficaram de fora; mostra todas as ordens em aberto da empresa
    com entrega ate a data informada.

    Entrada: data_fim (query, obrigatorio, formato YYYY-MM-DD) e empresa_id
    (query, default 1). data_fim e' interpolado num TO_DATE via bind, entao
    formato invalido gera erro Oracle (500), nao SQL injection.
    """
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(with_cli_itens_vw("""
            SELECT O.EMPR_ID, NUM_ORDEM, O.DT_INICIAL, O.DT_FINAL, O.DT_LIBERACAO,
                   DECODE(O.IMPRESSA, 1, 'S', 0, 'N') IMPRESSA, O.QTDE, O.QTDE_PENDENTE,
                   z.itpl_cod_func, z.llc, Z.itpl_tempo_rep, z.cod_item, o.tmasc_item_id, z.item_desc_tecnica
              FROM FOCCO3I.TORDENS o
              JOIN CLI_ITENS_VW z ON (o.itpl_id = z.itpl_id)
             WHERE o.empr_id = :empresa_id
               AND o.final = 0
               AND o.dt_final <= TO_DATE(:data_fim, 'YYYY-MM-DD')
             ORDER BY o.dt_inicial
        """), {"empresa_id": empresa_id, "data_fim": data_fim})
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


@app.get("/api/fiscal/notas-entrada")
async def fiscal_notas_entrada(dt_ini: str, dt_fim: str, empresa_id: int = 1, cod_item: str = None, descricao: str = None):
    """
    Portado de reports.js:fiscalNotasEntrada. Substitui CLI_INFE_VW (join
    CLI_ITENS_VW), ambas INVALID localmente por grant - mesmo join, direto nas
    tabelas base. Cobre os dois itens identicos do menu Fiscal (Nota Fiscal de
    Entrada / NF Entrada Servico).

    Filtros por codigo/descricao do item (cod_item, descricao) foram adicionados
    aqui - nao existem no .mkq original - para nao obrigar a trazer todas as NF
    do periodo de uma vez.

    Entrada: dt_ini, dt_fim (query, obrigatorios, YYYY-MM-DD), empresa_id
    (query, default 1), cod_item e descricao (query, opcionais - filtro LIKE
    case-insensitive, todos via bind).
    """
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT te.EMPR_ID, te.DT_ENT, te.NUM_NF, f.COD_FOR, f.DESCRICAO FORNECEDOR,
                   tn.NUM_ITE, it.COD_ITEM, it.DESC_TECNICA ITEM_DESC, tn.TMASC_ITEM_ID,
                   tn.QTDE, te.DT_EMIS, to2.NAT_OPER, tn.VLR_TOTAL,
                   tc2.CTA COD_CTA_CTAB, tc2.DESCRICAO DESC_CTA_CTAB,
                   tcc.COD COD_CC, tcc.DESCRICAO DESC_CC
              FROM FOCCO3I.TNFS_ENTRADA te
              JOIN FOCCO3I.TITENS_NFE tn ON tn.NFE_ID = te.ID
              JOIN FOCCO3I.TFORNECEDORES f ON te.TFOR_ID = f.ID
              JOIN FOCCO3I.TITENS_SUPRIMENTOS its ON tn.ITES_ID = its.ID
              JOIN FOCCO3I.TITENS_EMPR ite2 ON its.ITEMPR_ID = ite2.ID
              JOIN FOCCO3I.TITENS it ON ite2.ITEM_ID = it.ID
              JOIN FOCCO3I.TTIPOS_NF_ENT tne ON tn.TTP_NF_ENT_ID = tne.ID
              LEFT JOIN FOCCO3I.TNATUREZAS_OPERACAO to2 ON tne.NAOP_ID = to2.ID
              LEFT JOIN FOCCO3I.TEMP_CC tc ON tn.EMP_CC_ID = tc.ID
              LEFT JOIN FOCCO3I.TCC tcc ON tc.CC_ID = tcc.ID
              LEFT JOIN FOCCO3I.TEMP_CTA_CTAB ecc ON tn.EMP_CTA_ID = ecc.ID
              LEFT JOIN FOCCO3I.TCTA_CTAB tc2 ON ecc.CTA_CTAB_ID = tc2.CTA
             WHERE te.DT_ENT BETWEEN TO_DATE(:dt_ini, 'YYYY-MM-DD') AND TO_DATE(:dt_fim, 'YYYY-MM-DD')
               AND te.EMPR_ID = :empresa_id
               AND (:cod_item IS NULL OR UPPER(it.COD_ITEM) LIKE UPPER('%' || :cod_item || '%'))
               AND (:descricao IS NULL OR UPPER(it.DESC_TECNICA) LIKE UPPER('%' || :descricao || '%'))
             ORDER BY te.DT_ENT, te.NUM_NF, tn.NUM_ITE
        """, {
            "dt_ini": dt_ini,
            "dt_fim": dt_fim,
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
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT ID, EMPR_ID, COD_ITEM, DESC_TECNICA, COD_UNID_MED, TIPO, CONF, SIT,
                   COD_GRP_ITE, DESCRICAO, LLC, TEMPO_REP, COB_SEG, CONS_MEDIO,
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


@app.get("/api/ppcp/ordens-com-refugo")
async def ppcp_ordens_com_refugo(dt_ini: str, dt_fim: str, empresa_id: int = 1):
    """
    Portado de reports.js:ppcpOrdensComRefugo ("Analise de Ordens vs Refugos" /
    ordens_refugos.mkq). CLI_ITENS_VW existe mas pode ficar INVALID (ORA-01031,
    privilegios insuficientes) - substituido pelo mesmo join que a view faria,
    direto nas tabelas base FOCCO3I.

    Entrada: dt_ini, dt_fim (query, obrigatorios, YYYY-MM-DD), empresa_id
    (query, default 1). Mostra ordens com QTDE_REFUGO > 0 no periodo.
    """
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT ie.EMPR_ID, i.COD_ITEM, i.DESC_TECNICA ITEM_DESC_TECNICA,
                   i.CONFIGURADO ITEM_CONFIGURADO, tm.COD_UNID_MED,
                   o.NUM_ORDEM, o.DT_INICIAL, o.DT_FINAL,
                   o.QTDE, o.QTDE_PENDENTE, o.QTDE_REFUGO
              FROM FOCCO3I.TITENS i
              JOIN FOCCO3I.TITENS_EMPR ie ON i.ID = ie.ITEM_ID
              JOIN FOCCO3I.TITENS_PLANEJAMENTO ipla ON ie.ID = ipla.ITEMPR_ID
              JOIN FOCCO3I.TITENS_ESTOQUE iest ON ie.ID = iest.ITEMPR_ID
              JOIN FOCCO3I.TUNID_MED tm ON iest.UNID_MED_ID = tm.ID
              JOIN FOCCO3I.TORDENS o ON o.ITPL_ID = ipla.ID
             WHERE i.SIT = 1
               AND o.DT_FINAL BETWEEN TO_DATE(:dt_ini, 'YYYY-MM-DD') AND TO_DATE(:dt_fim, 'YYYY-MM-DD')
               AND o.QTDE_REFUGO > 0
               AND ie.EMPR_ID = :empresa_id
             ORDER BY o.DT_FINAL DESC
        """, {"empresa_id": empresa_id, "dt_ini": dt_ini, "dt_fim": dt_fim})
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


@app.get("/api/contabil/relatorio-nf")
async def contabil_relatorio_nf(tipo: str, dt_ini: str, dt_fim: str, empresa_id: int = 1, cfop: str = None):
    """
    Portado de reports.js:contabilRelatorioNf. tipo="entrada" usa o join de NF
    de entrada; qualquer outro valor (ex. "saida") usa o join de NF de saida,
    replicando o if/else do original.

    Entrada: tipo (query, obrigatorio), dt_ini, dt_fim (query, obrigatorios,
    YYYY-MM-DD), empresa_id (query, default 1), cfop (query, opcional - filtra
    NAT_OPER exato quando informado).
    """
    try:
        conn = get_connection()
        cursor = conn.cursor()
        if tipo == "entrada":
            cursor.execute("""
                SELECT a.NUM_NF, a.DT_EMIS, a.DT_ENT, it.COD_ITEM, it.DESC_TECNICA ITEM_DESC,
                       e.NAT_OPER, d.COD_TP_NF,
                       b.VLR_CONTABIL, b.BASE_CALC_ICMS,
                       b.VLR_ICMS + NVL(b.VLR_ICMS_FRETE, 0) VLR_ICMS,
                       b.BASE_CALC_PIS, b.VLR_PIS,
                       b.VLR_IPI + NVL(b.VLR_IPI_FRETE, 0) VLR_IPI, b.VLR_COFINS,
                       inv.COD_GRP_INVENT, inv.DESCRICAO GRP_INVENT_DESC
                  FROM TNFS_ENTRADA a
                  JOIN TITENS_NFE b ON a.ID = b.NFE_ID
                  JOIN TITENS_SUPRIMENTOS ie ON b.ITES_ID = ie.ID
                  JOIN TTIPOS_NF_ENT d ON d.ID = b.TTP_NF_ENT_ID
                  JOIN TNATUREZAS_OPERACAO e ON e.ID = d.NAOP_ID
                  JOIN TITENS_EMPR ite ON ie.ITEMPR_ID = ite.ID
                  JOIN TITENS_CONTABIL ic ON ie.ITEMPR_ID = ic.ITEMPR_ID
                  JOIN TITENS it ON it.ID = ite.ITEM_ID
                  JOIN TGRP_INVENT inv ON ic.GRP_INVENT_ID = inv.ID
                 WHERE a.DT_ENT BETWEEN TO_DATE(:dt_ini, 'YYYY-MM-DD') AND TO_DATE(:dt_fim, 'YYYY-MM-DD')
                   AND a.CANCELADA = 0
                   AND a.EMPR_ID = :empresa_id
                   AND d.COD_TP_NF <> '5039'
                   AND (:cfop IS NULL OR e.NAT_OPER = :cfop)
                 ORDER BY a.DT_ENT, a.NUM_NF
            """, {"dt_ini": dt_ini, "dt_fim": dt_fim, "empresa_id": empresa_id, "cfop": cfop or None})
        else:
            cursor.execute("""
                SELECT ts.NUM_NF, ts.DT_EMIS, t4.COD_ITEM, t4.DESC_TECNICA ITEM_DESC,
                       to2.NAT_OPER, tn2.COD_TP_NF,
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
                   AND ts.DT_EMIS BETWEEN TO_DATE(:dt_ini, 'YYYY-MM-DD') AND TO_DATE(:dt_fim, 'YYYY-MM-DD')
                   AND ts.EMPR_ID = :empresa_id
                   AND (:cfop IS NULL OR to2.NAT_OPER = :cfop)
                 ORDER BY ts.DT_EMIS, ts.NUM_NF
            """, {"dt_ini": dt_ini, "dt_fim": dt_fim, "empresa_id": empresa_id, "cfop": cfop or None})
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


@app.get("/api/financeiro/nf-entrada-sem-estoque")
async def financeiro_nf_entrada_sem_estoque(dt_ini: str, dt_fim: str, empresa_id: int = 1):
    """
    Portado de reports.js:financeiroNfEntradaSemEstoque. NF de entrada cujo
    tipo nao movimenta estoque (ESTOQUE = 'NB'), nas naturezas de operacao
    1101/1102/2101/2102.

    Entrada: dt_ini, dt_fim (query, obrigatorios, YYYY-MM-DD), empresa_id
    (query, default 1).
    """
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT tn.COD_TP_NF, nop.NAT_OPER, nfe.NUM_NF, nfe.DT_ENT,
                   fo.COD_FOR, fo.DESCRICAO FORNECEDOR, its.COD_ITEM, ite.DESC_TECNICA ITEM_DESC
              FROM TNFS_ENTRADA nfe, TITENS_NFE it, TITENS_SUPRIMENTOS its, TITENS ite,
                   TITENS_EMPR iemp, TFORNECEDORES fo, TTIPOS_NF_ENT tn, TNATUREZAS_OPERACAO nop
             WHERE nfe.ID = it.NFE_ID
               AND fo.ID = nfe.TFOR_ID
               AND it.ITES_ID = its.ID
               AND its.ITEMPR_ID = iemp.ID
               AND iemp.ITEM_ID = ite.ID
               AND tn.ID = it.TTP_NF_ENT_ID
               AND nop.ID = tn.NAOP_ID
               AND tn.ESTOQUE = 'NB'
               AND nop.NAT_OPER IN (1101, 1102, 2101, 2102)
               AND nfe.EMPR_ID = :empresa_id
               AND nfe.DT_ENT BETWEEN TO_DATE(:dt_ini, 'YYYY-MM-DD') AND TO_DATE(:dt_fim, 'YYYY-MM-DD')
             ORDER BY nfe.DT_ENT
        """, {"empresa_id": empresa_id, "dt_ini": dt_ini, "dt_fim": dt_fim})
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


@app.get("/api/suprimentos/contratos")
async def suprimentos_contratos(empresa_id: int = 1, exibir_encerrados: bool = False):
    """
    Portado de reports.js:suprimentosContratos. Lista contratos de fornecedor;
    por padrao mostra so os vigentes (sem DT_ENCERRAMENTO ou ainda nao vencidos).

    Entrada: empresa_id (query, default 1), exibir_encerrados (query, default
    false - quando true, inclui tambem contratos ja encerrados).
    """
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT c.EMPR_ID, f.COD_FOR || ' - ' || f.DESCRICAO FORNECEDOR, c.COD_CONTRATO,
                   DECODE(c.STATUS_PEDIDO, 'AT', 'Atendido', 'Pendente') ST_PEDIDO,
                   DECODE(c.STATUS_NOTA_FISCAL, 'RP', 'Recebido Parcial', 'P', 'Pendente', c.STATUS_NOTA_FISCAL) ST_NF,
                   c.DT_ABERTURA, c.DT_VALIDADE, c.DT_ENCERRAMENTO,
                   (SELECT SUM(ci.QTDE * ci.PRECO_UNITARIO) FROM TCONTRATOS_ITEM ci WHERE ci.TCTR_ID = c.ID) VLR_TOTAL,
                   (SELECT SUM(ci.QTDE_SALDO_RECEB * ci.PRECO_UNITARIO) FROM TCONTRATOS_ITEM ci WHERE ci.TCTR_ID = c.ID) VLR_RECEBER
              FROM TCONTRATOS c
              JOIN TFORNECEDORES f ON c.FORN_ID = f.ID
             WHERE c.EMPR_ID = :empresa_id
               AND (
                 c.DT_ENCERRAMENTO IS NULL
                 OR c.DT_ENCERRAMENTO > SYSDATE
                 OR (:exibir_encerrados = 1 AND c.DT_ENCERRAMENTO <= SYSDATE)
               )
             ORDER BY c.EMPR_ID, c.COD_CONTRATO
        """, {"empresa_id": empresa_id, "exibir_encerrados": 1 if exibir_encerrados else 0})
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


@app.get("/api/ppcp/visao-cadastro-itens")
async def ppcp_visao_cadastro_itens(empresa_id: int = 1):
    """
    Portado de reports.js:ppcpVisaoCadastroItens ("Visao do Cadastro de
    Itens"). O menu original (ppcp.myo, item A.1) apontava para
    itens_analise.mkq, que nao existe em lugar nenhum do export - referencia
    morta. Substituido por dados_planejamento_v2.mkq ("Listagem de Itens"), a
    unica tela do modulo com escopo equivalente (cadastro + config de mascara
    via CLI_CONF_ITENS_VW / CLI_ITENS_VW); a edicao em massa do original fica
    de fora (tela de escrita, fora do escopo de uma replica de leitura).

    Entrada: empresa_id (query, default 1).
    """
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(with_cli_itens_vw("""
            SELECT ID, EMPR_ID, COD_ITEM, DESC_TECNICA, TMASC_ITEM_ID, COD_UNID_MED, TP_ITEM, CONF,
                   LLC, CONS_MEDIO, TEMPO_REP, TEMPO_SEG, COB_SEG, ESTQ_SEG, LOTE_MIN, LOTE_MAX,
                   LOTE_MULT, AGRUPAMENTO, PLANEJADOR
              FROM (
                SELECT -TMASC_ITEM_ID ID, EMPR_ID, COD_ITEM, DESC_TECNICA, TMASC_ITEM_ID,
                       IC.COD_UNID_MED, IC.TP_ITEM, 1 CONF, IC.LLC,
                       IC.CONS_MEDIO, IC.TEMPO_REP, IC.TEMPO_SEG, IC.COB_SEG, IC.ESTQ_SEG,
                       IC.LOTE_MIN, IC.LOTE_MAX, IC.LOTE_MULT, 0 AGRUPAMENTO,
                       COD_FUNC || ' ' || NOME_FUNC PLANEJADOR
                  FROM CLI_CONF_ITENS_VW IC
                 WHERE ITEM_SIT = 1 AND EMPR_ID = :empresa_id
                UNION ALL
                SELECT ITEMPR_ID, EMPR_ID, COD_ITEM, ITEM_DESC_TECNICA, NULL,
                       COD_UNID_MED, ITEG_TP_ITEM, ITEM_CONFIGURADO, LLC,
                       ITPL_CONS_MEDIO, ITPL_TEMPO_REP, ITPL_TEMPO_SEG, ITPL_COB_SEG, ITPL_ESTQ_SEG,
                       LOTE_MIN, LOTE_MAX, LOTE_MULT, AGRUPAMENTO,
                       ITPL_COD_FUNC || ' ' || ITPL_NOME_FUNC
                  FROM CLI_ITENS_VW
                 WHERE ITEM_SIT = 1 AND EMPR_ID = :empresa_id
              )
             ORDER BY COD_ITEM, TMASC_ITEM_ID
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


@app.get("/api/ppcp/ordens-demandas-diferentes-estrutura")
async def ppcp_ordens_demandas_diferentes_estrutura(dt_ini: str, dt_fim: str, empresa_id: int = 1):
    """
    Portado de reports.js:ppcpOrdensDemandasDiferentesEstrutura
    (ordens_demandas_diferentes_est.mkq) - bloco unico, leitura direta.

    AVISO - endpoint sabidamente quebrado em runtime: FOCCO3I.
    MAN_PLA_SELECIONA_FILHOS_ITEM (usada abaixo) chama em cadeia
    FOCCO3I.FOCCO3I_UTIL (package body), que fica INVALID - mesmo pacote
    quebrado que ja derruba parte do Cockpit. E' codigo do proprio schema
    FOCCO3I, fora do alcance deste projeto corrigir sem acesso de DBA daquele
    schema; a query em si esta correta e volta a funcionar assim que
    FOCCO3I_UTIL for corrigido por quem for dono do schema.

    Entrada: dt_ini, dt_fim (query, obrigatorios, YYYY-MM-DD), empresa_id
    (query, default 1).
    """
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(with_cli_itens_vw("""
            SELECT * FROM (
              SELECT EMPR_ID, NUM_ORDEM, COD_ITEM_ORD, ITEM_DESC_TECNICA_ORD, QTDE, QTDE_ENTREGUE,
                     QTDE_REFUGO, COD_ITEM_DEM, ITEM_DESC_TECNICA_DEM, COD_UNID_MED,
                     QTDE_REQUIS, QTDE_EST, QTDE_EST_TOT, QTDE_EST_TOT - QTDE_REQUIS DIFERENCA
                FROM (
                  SELECT o.EMPR_ID, o.NUM_ORDEM,
                         civo.COD_ITEM COD_ITEM_ORD, civo.ITEM_DESC_TECNICA ITEM_DESC_TECNICA_ORD,
                         civd.COD_ITEM COD_ITEM_DEM, civd.ITEM_DESC_TECNICA ITEM_DESC_TECNICA_DEM,
                         o.QTDE, o.QTDE_ENTREGUE,
                         DECODE(d.TIPO_DEMANDA, 'DV', -1, 1) * d.QTDE_REQUIS QTDE_REQUIS,
                         est.QTDE * o.QTDE_ENTREGUE QTDE_EST_TOT,
                         est.QTDE QTDE_EST,
                         o.QTDE_REFUGO, civd.COD_UNID_MED
                    FROM FOCCO3I.TORDENS o
                    JOIN FOCCO3I.TDEMANDAS d ON o.ID = d.ORDEM_ID
                    JOIN CLI_ITENS_VW civd ON civd.ITPL_ID = d.ITPL_ID
                    JOIN CLI_ITENS_VW civo ON civo.ITPL_ID = o.ITPL_ID
                    FULL OUTER JOIN TABLE(CAST(
                           FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM(civo.ITEMPR_ID, o.TMASC_ITEM_ID, SYSDATE, 1, NULL)
                           AS FOCCO3I.TP_DB_TAB_FILHOS
                         )) est ON est.ITEMPR_ID = civd.ITEMPR_ID AND NVL(est.TMASC_ITEM_ID, 0) = NVL(d.TMASC_ITEM_ID, 0)
                   WHERE o.DT_FINAL BETWEEN TO_DATE(:dt_ini, 'YYYY-MM-DD') AND TO_DATE(:dt_fim, 'YYYY-MM-DD')
                     AND o.QTDE_ENTREGUE > 0
                     AND o.EMPR_ID = :empresa_id
                     AND o.FINAL = 1
                )
            )
           WHERE ROUND(QTDE_REQUIS, 2) != ROUND(QTDE_EST_TOT, 2)
           ORDER BY EMPR_ID, NUM_ORDEM, COD_ITEM_ORD
        """), {"empresa_id": empresa_id, "dt_ini": dt_ini, "dt_fim": dt_fim})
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


ANALISE_PLANEJAMENTO_TIPOS = {"PV", "PDV_LIB", "PDV_BLQ", "DEM", "ORD", "ORD_ENT", "PDC", "NFS_MED3M", "NFS_MES"}


@app.get("/api/ppcp/analise-planejamento-drill")
async def ppcp_analise_planejamento_drill(itempr_id: int, tipo: str, tmasc_item_id: int = None):
    """
    Portado de reports.js:ppcpAnalisePlanejamentoDrill - detalhamento (drill)
    de uma das colunas de quantidade do relatorio "Analise de Planejamento
    (Principal)" (PV, PDV_LIB, PDV_BLQ, DEM, ORD, ORD_ENT, PDC, NFS_MED3M,
    NFS_MES) para um item/mascara especifico.

    Entrada: itempr_id (query, obrigatorio - o ITEMPR_ID retornado pelo
    relatorio Principal), tipo (query, obrigatorio - um dos valores acima),
    tmasc_item_id (query, opcional).
    """
    if tipo not in ANALISE_PLANEJAMENTO_TIPOS:
        raise HTTPException(status_code=400, detail="tipo_invalido")
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute(with_cli_itens_vw("""
            SELECT civ.EMPR_ID, civ.COD_ITEM, civ.ITEM_DESC_TECNICA, x.TMASC_ITEM_ID,
                   x.DETALHE1, x.DETALHE2, x.QTDE
              FROM MAZ_PLANEJAMENTO_PRODUCAO_VW x
              JOIN CLI_ITENS_VW civ ON x.ITEMPR_ID = civ.ITEMPR_ID
             WHERE x.TIPO = :tipo
               AND x.ITEMPR_ID = :itempr_id
               AND NVL(x.TMASC_ITEM_ID, 0) = NVL(:tmasc_item_id, 0)
        """), {"itempr_id": itempr_id, "tmasc_item_id": tmasc_item_id, "tipo": tipo})
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if val is not None and hasattr(val, "isoformat"):
                    row[i] = str(val)
        return {"columns": col_desc, "rows": rows, "count": len(rows)}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/ppcp/ordens-analise-entrega")
async def ppcp_ordens_analise_entrega(tipo_analise: str = "entregues", empresa_id: int = 1, data_ini: str = None, data_fim: str = None):
    """
    Portado de reports.js:ppcpOrdensAnaliseEntrega. tipo_analise="atrasadas"
    lista ordens em aberto com entrega ja vencida (QTDE_PENDENTE > 0, sem
    filtro de periodo); qualquer outro valor lista movimentos de entrega de
    producao (EPP/PPE) no periodo data_ini/data_fim.

    Entrada: tipo_analise (query, default "entregues"), empresa_id (query,
    default 1), data_ini/data_fim (query, obrigatorios apenas quando
    tipo_analise != "atrasadas", formato YYYY-MM-DD).
    """
    try:
        conn = get_connection()
        cursor = conn.cursor()
        if tipo_analise == "atrasadas":
            cursor.execute(with_cli_itens_vw("""
                SELECT o.EMPR_ID, NUM_ORDEM, O.DT_INICIAL, O.DT_FINAL, O.QTDE, O.QTDE_PENDENTE,
                       z.itpl_cod_func, z.llc, Z.itpl_tempo_rep, z.cod_item, z.item_desc_tecnica
                  FROM focco3i.tordens o
                  JOIN cli_itens_vw z ON (o.itpl_id = z.itpl_id)
                 WHERE o.empr_id = :empresa_id
                   AND o.final = 0
                   AND o.QTDE_PENDENTE > 0
                   AND o.DT_FINAL <= TRUNC(SYSDATE)
                 ORDER BY o.dt_final
            """), {"empresa_id": empresa_id})
        else:
            if not data_ini or not data_fim:
                raise HTTPException(status_code=400, detail="data_ini e data_fim sao obrigatorios quando tipo_analise != 'atrasadas'")
            cursor.execute(with_cli_itens_vw("""
                SELECT o.EMPR_ID, NUM_ORDEM, O.DT_INICIAL, O.DT_FINAL, O.DT_LIBERACAO,
                       O.QTDE, O.QTDE_PENDENTE, z.itpl_cod_func, Z.itpl_tempo_rep,
                       z.cod_item, o.tmasc_item_id, z.item_desc_tecnica,
                       me.QTDE * DECODE(ENT_SAI, 'S', -1, 1) ENTREGA_QTDE
                  FROM tmov_estq me
                  JOIN TORDENS o ON (me.ORDEM_ID = o.id)
                  JOIN cli_itens_vw z ON (o.itpl_id = z.itpl_id)
                 WHERE me.DT BETWEEN TO_DATE(:data_ini, 'YYYY-MM-DD') AND TO_DATE(:data_fim, 'YYYY-MM-DD')
                   AND o.empr_id = :empresa_id
                   AND me.TMVES_ID IN (SELECT ID FROM TTP_MOV_ESTQ WHERE SIGLA IN ('EPP', 'PPE'))
                 ORDER BY o.DT_FINAL
            """), {"empresa_id": empresa_id, "data_ini": data_ini, "data_fim": data_fim})
        col_desc = [d[0] for d in (cursor.description or [])]
        rows = [list(row) for row in cursor.fetchall()]
        cursor.close()
        conn.close()
        for row in rows:
            for i, val in enumerate(row):
                if val is not None and hasattr(val, "isoformat"):
                    row[i] = str(val)
        return {"columns": col_desc, "rows": rows, "count": len(rows)}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/perfil-item/planos")
async def perfil_item_planos(empresa_id: int = 1):
    """
    Portado de perfilItem.js:listarPlanos. Lista os planos de MRP
    (FOCCO3I.TPLANOS) de uma empresa - usado para alimentar o seletor de
    "Plano" da tela de Perfil do Item.

    Entrada: empresa_id (query, default 1).
    """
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


@app.get("/api/perfil-item/listar")
async def perfil_item_listar(
    empresa_id: int,
    plano: int,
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
            SELECT X.ID, X.LLC, X.COD_ITEM, X.TMASC_ITEM_ID, X.DESC_ITEM, X.ITEMPR_ID,
                   (SELECT TCI.COD_GRP_ITE FROM FOCCO3I.TITENS_SUPRIMENTOS S
                      JOIN FOCCO3I.TGRP_CLAS_ITE TCI ON S.GRP_CLAS_ID = TCI.ID
                     WHERE S.ITEMPR_ID = X.ITEMPR_ID) CLASSE
              FROM CLI_PERFIL_WK X WHERE X.ID > 0 ORDER BY X.LLC, X.DESC_ITEM
        """)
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


@app.get("/api/test")
async def test_connection():
    # Healthcheck: testa a conexao com o Oracle e retorna a versao do banco.
    # Sem parametros de entrada.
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


if __name__ == "__main__":
    print("Iniciando Oracle Table Explorer...")
    print(f"Conectando em {DB_USER}@{DB_HOST}:{DB_PORT}/{DB_SID or DB_SERVICE_NAME}")
    # host="0.0.0.0": escuta em todas as interfaces de rede, nao so localhost.
    uvicorn.run(app, host="0.0.0.0", port=SERVER_PORT)
