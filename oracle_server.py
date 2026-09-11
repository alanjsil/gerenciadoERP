# Servidor HTTP (FastAPI) que expoe consultas Oracle do schema FOCCO3I (ERP)
# via API REST e serve o front-end estatico _Gerenciador.html.
import os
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


@app.get("/", response_class=HTMLResponse)
async def root():
    # Front-end unico servido de forma estatica.
    return FileResponse("_Gerenciador.html")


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
        cursor.execute("""
            SELECT EMPR_ID, ITEMPR_ID, TMASC_ITEM_ID, COD_ITEM, ITEM_DESC_TECNICA, MASCARA,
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
        """, {"empresa_id": empresa_id})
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

    CLI_ITENS_VW e consultada direto (ver nota em ppcpAnalisePlanejamentoPrincipal em
    reports.js: a view ficou VALID apos o restore do banco).

    Entrada: data_fim (query, obrigatorio, formato YYYY-MM-DD) e empresa_id
    (query, default 1). data_fim e' interpolado num TO_DATE via bind, entao
    formato invalido gera erro Oracle (500), nao SQL injection.
    """
    try:
        conn = get_connection()
        cursor = conn.cursor()
        cursor.execute("""
            SELECT O.EMPR_ID, NUM_ORDEM, O.DT_INICIAL, O.DT_FINAL, O.DT_LIBERACAO,
                   DECODE(O.IMPRESSA, 1, 'S', 0, 'N') IMPRESSA, O.QTDE, O.QTDE_PENDENTE,
                   z.itpl_cod_func, z.llc, Z.itpl_tempo_rep, z.cod_item, o.tmasc_item_id, z.item_desc_tecnica
              FROM FOCCO3I.TORDENS o
              JOIN CLI_ITENS_VW z ON (o.itpl_id = z.itpl_id)
             WHERE o.empr_id = :empresa_id
               AND o.final = 0
               AND o.dt_final <= TO_DATE(:data_fim, 'YYYY-MM-DD')
             ORDER BY o.dt_inicial
        """, {"empresa_id": empresa_id, "data_fim": data_fim})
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
