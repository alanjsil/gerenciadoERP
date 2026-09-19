"""
Oracle MCP Server - Grupo Mazi
================================

Servidor MCP (Model Context Protocol) que expõe, como ferramentas para o
Claude..

Este arquivo deve rodar em uma máquina com acesso de rede ao banco Oracle
(DB_HOST) e com o Oracle Instant Client instalado (mesmo client apontado
por ORACLE_LIB_DIR no .env) — normalmente o PC de casa ou da empresa, NUNCA
em um ambiente de nuvem sem rota até a rede interna.

Como rodar:
    pip install -r requirements.txt
    python oracle_mcp_server.py

O servidor usa stdio (padrão do MCP) - ele é iniciado automaticamente pelo
Claude Desktop quando configurado em claude_desktop_config.json.

Variáveis de ambiente esperadas (arquivo .env na mesma pasta):
    DB_HOST, DB_PORT, DB_SID ou DB_SERVICE_NAME, DB_USER, DB_PASS,
    ORACLE_LIB_DIR, ORACLE_CONFIG_DIR

Changelog
---------
- list_tables / table_columns / table_data agora resolvem sinônimos do
  schema DB_USER que apontam pra outro owner (ex: FOCCO3I.TFUNCIONARIOS).
  Antes, table_columns/list_tables só enxergavam objetos cujo owner é o
  próprio DB_USER e voltavam vazio pra sinônimo, mesmo table_data
  conseguindo ler os dados via SELECT * normal.
- table_data valida o nome do objeto contra o dicionário de dados antes de
  montar o SQL dinâmico (em vez de só normalizar a string), fechando a
  brecha de injeção por nome de tabela.
- Nova ferramenta run_select: SELECT/WITH ad-hoc com bind vars, pra
  join/filtro/agregação que as ferramentas fixas não cobrem - sem precisar
  portar cada relatório novo pra uma função Python. Estritamente somente
  leitura: bloqueia palavra-chave de escrita/DDL/DCL por regex E roda a
  query numa transação Oracle marcada READ ONLY (dupla trava).
- MAX_ROWS_HARD_CAP = 5000 aplicado em table_data e run_select, não importa
  o `limit` pedido.
"""

import os
import re
from contextlib import contextmanager
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Optional


# ---------------------------------------------------------------------------
# Carrega o .env (mesmo loader simples do oracle_server.py original)
# ---------------------------------------------------------------------------
def load_env(filename=".env"):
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

import oracledb  # noqa: E402

ORACLE_LIB_DIR = os.environ.get("ORACLE_LIB_DIR")
if ORACLE_LIB_DIR:
    oracledb.init_oracle_client(
        lib_dir=ORACLE_LIB_DIR,
        config_dir=os.environ.get("ORACLE_CONFIG_DIR") or None,
    )

# O pacote "mcp" mudou a API entre a v1 (FastMCP) e a v2 (MCPServer, mesma
# interface de decorators). Este import funciona com as duas versões, então
# não importa qual delas o pip instalar.
try:
    from mcp.server.fastmcp import FastMCP as MCPServer  # mcp 1.x
except ModuleNotFoundError:
    from mcp.server.mcpserver import MCPServer  # mcp 2.x  # noqa: E402

DB_HOST = os.environ["DB_HOST"]
DB_PORT = int(os.environ.get("DB_PORT", "1521"))
DB_SID = os.environ.get("DB_SID") or None
DB_SERVICE_NAME = os.environ.get("DB_SERVICE_NAME") or None
DB_USER = os.environ["DB_USER"]
DB_PASS = os.environ["DB_PASS"]

mcp = MCPServer("oracle-otimiza")


# ---------------------------------------------------------------------------
# Conexão / helpers
# ---------------------------------------------------------------------------
@contextmanager
def db_cursor():
    """Abre conexão + cursor e garante fechamento mesmo em erro."""
    if DB_SID:
        dsn = oracledb.makedsn(DB_HOST, DB_PORT, sid=DB_SID)
    else:
        dsn = oracledb.makedsn(DB_HOST, DB_PORT, service_name=DB_SERVICE_NAME)
    conn = oracledb.connect(user=DB_USER, password=DB_PASS, dsn=dsn)
    try:
        cursor = conn.cursor()
        try:
            yield cursor
        finally:
            cursor.close()
    finally:
        conn.close()


def _serialize(value):
    """Converte valores Oracle para tipos seguros em JSON."""
    if value is None:
        return None
    if isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    # LOBs e outros tipos exóticos: cai pra string
    return str(value)


def rows_as_dicts(cursor, limit_cols: Optional[list] = None):
    """Transforma o resultado de um cursor em lista de dicts {coluna: valor}."""
    columns = [d[0] for d in (cursor.description or [])]
    result = []
    for row in cursor.fetchall():
        result.append({col: _serialize(val) for col, val in zip(columns, row)})
    return result


# ---------------------------------------------------------------------------
# Segurança: somente leitura
# ---------------------------------------------------------------------------
# Teto absoluto de linhas por chamada, não importa o `limit` pedido. Existe
# pra nenhuma ferramenta (nem a genérica, nem as antigas) conseguir travar o
# processo ou estourar o contexto do Claude trazendo uma tabela inteira.
MAX_ROWS_HARD_CAP = 5000

# Qualquer uma dessas palavras em run_select derruba a chamada antes mesmo
# de ir pro banco. É a primeira camada de defesa - a segunda é a sessão
# Oracle marcada como READ ONLY logo abaixo, que é quem garante de verdade
# que nada é gravado mesmo se esse regex tiver algum furo.
_FORBIDDEN_KEYWORDS = re.compile(
    r"\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE"
    r"|EXECUTE|EXEC|CALL|COMMIT|ROLLBACK|SAVEPOINT|BEGIN|DECLARE|LOCK)\b",
    re.IGNORECASE,
)


def _validate_select(sql: str) -> str:
    """
    Garante que `sql` é um único comando SELECT (ou WITH ... SELECT) somente
    leitura. Lança ValueError com uma mensagem clara em qualquer outro caso
    - nunca deixa passar em silêncio.
    """
    cleaned = sql.strip()
    if not cleaned:
        raise ValueError("SQL vazio.")
    cleaned = cleaned.rstrip(";").strip()  # aceita um ';' final, só por educação
    if ";" in cleaned:
        raise ValueError(
            "Só é permitido um único comando por chamada (nada de ';' no meio da query)."
        )
    first_word = cleaned.split(None, 1)[0].upper() if cleaned.split(None, 1) else ""
    if first_word not in ("SELECT", "WITH"):
        raise ValueError(
            "run_select só aceita comandos que comecem com SELECT ou WITH (CTE)."
        )
    if _FORBIDDEN_KEYWORDS.search(cleaned):
        raise ValueError(
            "Comando rejeitado: contém uma palavra-chave de escrita/DDL/controle de "
            "transação. Esta ferramenta é estritamente somente-leitura."
        )
    return cleaned


def _resolve_real_object(name: str):
    """
    Confirma que `name` é uma TABLE, VIEW ou SYNONYM visível no schema
    DB_USER (Otimiza) e devolve (owner_real, nome_real, tipo) - resolvendo
    sinônimos que apontam pra outro schema (ex: TFUNCIONARIOS -> FOCCO3I).

    Importante: owner_real/nome_real sempre vêm do dicionário de dados
    (all_tables/all_views/all_synonyms), nunca da string que o usuário
    mandou. É isso que torna seguro usar esses valores dentro de um
    f-string de SQL dinâmico logo depois - não tem como injetar nada
    porque o valor final tem que bater com um objeto que realmente existe.
    """
    upper = name.upper().replace('"', "")
    with db_cursor() as cur:
        cur.execute(
            "SELECT table_owner, table_name FROM all_synonyms"
            " WHERE synonym_name = :1 AND owner = :2",
            [upper, DB_USER.upper()],
        )
        row = cur.fetchone()
        if row:
            return row[0], row[1], "SYNONYM"

        cur.execute(
            "SELECT owner, table_name FROM all_tables WHERE table_name = :1 AND owner = :2",
            [upper, DB_USER.upper()],
        )
        row = cur.fetchone()
        if row:
            return row[0], row[1], "TABLE"

        cur.execute(
            "SELECT owner, view_name FROM all_views WHERE view_name = :1 AND owner = :2",
            [upper, DB_USER.upper()],
        )
        row = cur.fetchone()
        if row:
            return row[0], row[1], "VIEW"

    raise ValueError(
        f"'{name}' não é uma tabela, view ou sinônimo visível no schema {DB_USER.upper()}."
    )


# ---------------------------------------------------------------------------
# Ferramentas MCP
# ---------------------------------------------------------------------------
@mcp.tool()
def test_connection() -> dict:
    """Testa a conexão com o banco Oracle e retorna a versão do servidor."""
    with db_cursor() as cur:
        cur.execute("SELECT banner FROM v$version WHERE ROWNUM = 1")
        version = cur.fetchone()[0]
    return {"status": "ok", "oracle_version": version}


@mcp.tool()
def list_tables() -> dict:
    """
    Lista as tabelas do schema DB_USER (Otimiza) e os sinônimos existentes
    nesse schema que apontam pra tabelas de outros schemas (ex: FOCCO3I),
    com número de linhas e data da última análise quando disponíveis.
    `kind` diz se a linha é 'TABLE' (própria do schema) ou 'SYNONYM'
    (aponta pra outro owner - ver `resolved_owner`).
    """
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT table_name, num_rows, last_analyzed, owner AS resolved_owner, 'TABLE' AS kind
              FROM all_tables
             WHERE owner = UPPER(:owner)
            UNION ALL
            SELECT s.synonym_name, t.num_rows, t.last_analyzed, s.table_owner AS resolved_owner, 'SYNONYM' AS kind
              FROM all_synonyms s
              JOIN all_tables t
                ON t.table_name = s.table_name AND t.owner = s.table_owner
             WHERE s.owner = UPPER(:owner)
             ORDER BY 1
            """,
            {"owner": DB_USER.upper()},
        )
        tables = rows_as_dicts(cur)
    return {"tables": tables, "count": len(tables), "schema": DB_USER.upper()}


@mcp.tool()
def list_views() -> dict:
    """Lista as views do schema DB_USER (Otimiza), com os primeiros 500 caracteres do texto de cada view."""
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT view_name, text
              FROM all_views
             WHERE owner = UPPER(:1)
             ORDER BY view_name
            """,
            [DB_USER.upper()],
        )
        views = []
        for name, text in cur.fetchall():
            views.append({"name": name, "text": text[:500] if text else None})
    return {"views": views, "count": len(views), "schema": DB_USER.upper()}


@mcp.tool()
def view_definition(view_name: str) -> dict:
    """Retorna a definição SQL completa de uma view pelo nome."""
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT view_name, text
              FROM all_views
             WHERE view_name = UPPER(:1) AND owner = UPPER(:2)
            """,
            [view_name, DB_USER.upper()],
        )
        row = cur.fetchone()
    if not row:
        return {"error": f"View '{view_name}' não encontrada no schema {DB_USER.upper()}"}
    return {"name": row[0], "text": row[1]}


@mcp.tool()
def table_columns(table_name: str) -> dict:
    """
    Lista as colunas de uma tabela, view ou sinônimo (nome, tipo, tamanho,
    nullable, default). Resolve sinônimos do schema DB_USER que apontam pra
    outro schema (ex: TFUNCIONARIOS -> FOCCO3I.TFUNCIONARIOS) antes de
    descrever - antes disso voltava vazio pra qualquer sinônimo.
    """
    real_owner, real_table, kind = _resolve_real_object(table_name)
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT column_name, data_type, data_length, nullable, data_default
              FROM all_tab_columns
             WHERE table_name = :1 AND owner = :2
             ORDER BY column_id
            """,
            [real_table, real_owner],
        )
        columns = rows_as_dicts(cur)
    return {
        "table": table_name.upper(),
        "resolved": f"{real_owner}.{real_table}",
        "kind": kind,
        "columns": columns,
        "count": len(columns),
    }


@mcp.tool()
def table_data(name: str, limit: int = 500) -> dict:
    """
    Retorna até `limit` (máx. 5000) linhas de uma tabela, view ou sinônimo
    visível no schema Otimiza (SELECT * ... WHERE ROWNUM <= limit).
    Resolve sinônimos pro schema real antes de consultar.
    """
    limit = max(1, min(int(limit), MAX_ROWS_HARD_CAP))
    real_owner, real_table, kind = _resolve_real_object(name)
    with db_cursor() as cur:
        # real_owner/real_table vêm do dicionário de dados (ver
        # _resolve_real_object) - nunca da string bruta do usuário - então
        # é seguro colocar direto no f-string aqui.
        cur.execute(
            f'SELECT * FROM "{real_owner}"."{real_table}" WHERE ROWNUM <= :1',
            [limit],
        )
        rows = rows_as_dicts(cur)
    return {
        "name": name.upper(),
        "resolved": f"{real_owner}.{real_table}",
        "kind": kind,
        "rows": rows,
        "count": len(rows),
    }


@mcp.tool()
def run_select(sql: str, binds: Optional[dict] = None, limit: int = 500) -> dict:
    """
    Executa UM ÚNICO comando SELECT (ou WITH ... SELECT), somente leitura,
    com bind variables nomeadas (:nome no SQL, valores em `binds`). Use pra
    joins/agregações/filtros ad-hoc que as ferramentas fixas não cobrem, em
    vez de puxar tabela inteira com table_data e filtrar em Python.

    Bloqueios (nessa ordem):
      1. só aceita SQL começando com SELECT/WITH, sem ';' no meio (um
         comando por chamada);
      2. rejeita qualquer palavra-chave de escrita/DDL/DCL/controle de
         transação (INSERT, UPDATE, DELETE, MERGE, DROP, ALTER, CREATE,
         TRUNCATE, GRANT, REVOKE, EXEC(UTE), CALL, COMMIT, ROLLBACK,
         SAVEPOINT, BEGIN, DECLARE, LOCK);
      3. a sessão Oracle usada pra rodar a query é colocada em
         TRANSACTION READ ONLY antes do SELECT - mesmo que algo escape dos
         dois filtros acima, o próprio banco recusa qualquer escrita.

    `limit` é aplicado por cima da sua query (FETCH/ROWNUM), não precisa
    escrever isso você mesmo; teto absoluto de 5000 linhas por chamada.
    Owners de FOCCO3I (ou qualquer schema que a sua trilha tenha
    privilégio de SELECT) podem ser referenciados normalmente no SQL, ex:
    "SELECT ... FROM FOCCO3I.TFUNCIONARIOS f JOIN FOCCO3I.TFUNCOES ff ON ...".
    """
    limit = max(1, min(int(limit), MAX_ROWS_HARD_CAP))
    cleaned = _validate_select(sql)
    wrapped = f"SELECT * FROM (\n{cleaned}\n) WHERE ROWNUM <= :rs_limit"

    params = dict(binds or {})
    if "rs_limit" in params:
        raise ValueError("O nome de bind 'rs_limit' é reservado.")
    params["rs_limit"] = limit

    with db_cursor() as cur:
        try:
            cur.execute("SET TRANSACTION READ ONLY")
            cur.execute(wrapped, params)
        except Exception as exc:
            return {"error": str(exc), "sql": cleaned}
        rows = rows_as_dicts(cur)

    return {
        "rows": rows,
        "count": len(rows),
        "truncated": len(rows) >= limit,
        "sql_executado": wrapped,
    }


@mcp.tool()
def tordens_bkp(limit: int = 1000) -> dict:
    """
    Consulta TORDENS_BKP (somente leitura, nada é salvo no banco) com os filtros:
    TIPO_ORDEM <> 'OFE', EMPR_ID = 1, DT_EMISSAO > 01/01/2026.
    """
    schema = DB_USER.upper()
    with db_cursor() as cur:
        cur.execute(
            f"""
            SELECT *
              FROM "{schema}"."TORDENS_BKP"
             WHERE TIPO_ORDEM <> 'OFE'
               AND EMPR_ID = 1
               AND DT_EMISSAO > TO_DATE('01/01/2026', 'DD/MM/YYYY')
               AND ROWNUM <= :1
             ORDER BY DT_EMISSAO DESC
            """,
            [limit],
        )
        rows = rows_as_dicts(cur)
    return {"rows": rows, "count": len(rows)}


@mcp.tool()
def ppcp_analise_planejamento_principal(empresa_id: int = 1) -> dict:
    """
    Análise de planejamento principal (portado de reports.js /
    analise_planejamento.mkq, bloco Principal). Traz estoque projetado,
    sugestão de produção e demanda por item da empresa informada.
    """
    with db_cursor() as cur:
        cur.execute(
            """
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
            """,
            {"empresa_id": empresa_id},
        )
        rows = rows_as_dicts(cur)
    return {"rows": rows, "count": len(rows)}


@mcp.tool()
def ppcp_ordens_analise_planejador(data_fim: str, empresa_id: int = 1) -> dict:
    """
    Ordens em aberto da empresa com entrega até `data_fim` (formato YYYY-MM-DD).
    Portado de reports.js / ordens_analise_planejador.mkq, bloco Principal.
    """
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT O.EMPR_ID, NUM_ORDEM, O.DT_INICIAL, O.DT_FINAL, O.DT_LIBERACAO,
                   DECODE(O.IMPRESSA, 1, 'S', 0, 'N') IMPRESSA, O.QTDE, O.QTDE_PENDENTE,
                   z.itpl_cod_func, z.llc, Z.itpl_tempo_rep, z.cod_item, o.tmasc_item_id, z.item_desc_tecnica
              FROM FOCCO3I.TORDENS o
              JOIN CLI_ITENS_VW z ON (o.itpl_id = z.itpl_id)
             WHERE o.empr_id = :empresa_id
               AND o.final = 0
               AND o.dt_final <= TO_DATE(:data_fim, 'YYYY-MM-DD')
             ORDER BY o.dt_inicial
            """,
            {"empresa_id": empresa_id, "data_fim": data_fim},
        )
        rows = rows_as_dicts(cur)
    return {"rows": rows, "count": len(rows)}


@mcp.tool()
def fiscal_notas_entrada(
    dt_ini: str,
    dt_fim: str,
    empresa_id: int = 1,
    cod_item: Optional[str] = None,
    descricao: Optional[str] = None,
) -> dict:
    """
    Notas fiscais de entrada entre dt_ini e dt_fim (YYYY-MM-DD), com filtro
    opcional por código ou descrição do item. Portado de reports.js /
    fiscalNotasEntrada.
    """
    with db_cursor() as cur:
        cur.execute(
            """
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
            """,
            {
                "dt_ini": dt_ini,
                "dt_fim": dt_fim,
                "empresa_id": empresa_id,
                "cod_item": cod_item or None,
                "descricao": descricao or None,
            },
        )
        rows = rows_as_dicts(cur)
    return {"rows": rows, "count": len(rows)}


@mcp.tool()
def ppcp_dados_planejamento(
    empresa_id: int = 1,
    cod_item: Optional[str] = None,
    descricao: Optional[str] = None,
) -> dict:
    """
    Cadastro de itens ativos e não configurados, com parâmetros de
    planejamento (LLC, tempo de reposição, lote min/max, etc). Portado de
    reports.js / dados_planejamento_v2.mkq, "Listagem de Itens".
    """
    with db_cursor() as cur:
        cur.execute(
            """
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
            """,
            {
                "empresa_id": empresa_id,
                "cod_item": cod_item or None,
                "descricao": descricao or None,
            },
        )
        rows = rows_as_dicts(cur)
    return {"rows": rows, "count": len(rows)}


@mcp.tool()
def estoque_saldo(empresa_id: int = 1, incluir_900: bool = False) -> dict:
    """
    Saldo de estoque valorizado por depósito (almoxarifado) - mesma lógica
    do script standalone estoque_saldo.py / endpoint antigo
    /api/estoque/saldo. Traz custo médio (com fallback pro custo médio do
    mês corrente quando não há TCUSTO_MEDIO daquele mês), saldo atual e o
    último ANO_MES fechado por almoxarifado/item/máscara.

    Por padrão o almoxarifado 900 é excluído (mesmo comportamento do
    script original); `incluir_900=True` inclui ele no cálculo.

    Devolve tanto as linhas cruas (`rows`, uma por item/almoxarifado)
    quanto um resumo já agregado por almoxarifado (`resumo`, com
    qtd_itens/saldo_total/valor_total) e o total geral (`valor_total_geral`)
    - equivalente às duas tabelas que o script imprimia no terminal.
    """
    filtro_900 = "" if incluir_900 else "AND ax.COD_ALMOX <> '900'"
    sql = f"""
        SELECT ie.COD_ITEM, it.DESC_TECNICA, um.COD_UNID_MED,
               NVL(tc.CUSTO_MED, estq.CUSTO_MED) CUSTO_MED, estq.SLD_ATUAL,
               ax.COD_ALMOX, ax.DESCRICAO DES_ALMOX,
               estq.TMASC_ITEM_ID, tm.MASCARA
          FROM FOCCO3I.TESTQ estq
          JOIN FOCCO3I.TITENS_ESTOQUE ie ON ie.ID = estq.ITESTQ_ID
          JOIN FOCCO3I.TITENS_EMPR iempr ON iempr.ID = ie.ITEMPR_ID
          JOIN FOCCO3I.TITENS it ON it.ID = iempr.ITEM_ID
          JOIN FOCCO3I.TALMOXARIFADOS ax ON ax.ID = estq.ALMOX_ID
          LEFT JOIN FOCCO3I.TUNID_MED um ON um.ID = NVL(estq.UNID_MED_ID, ie.UNID_MED_ID)
          LEFT JOIN FOCCO3I.TMASC_ITEM tm ON tm.ID = estq.TMASC_ITEM_ID
          LEFT JOIN FOCCO3I.TCUSTO_MEDIO tc ON tc.ITESTQ_ID = estq.ITESTQ_ID
            AND tc.EMPR_ID = estq.EMPR_ID
            AND NVL(tc.TMASC_ITEM_ID, 0) = NVL(estq.TMASC_ITEM_ID, 0)
            AND tc.ANO_MES = (
                  SELECT MAX(y.ANO_MES)
                    FROM FOCCO3I.TCUSTO_MEDIO y
                   WHERE y.ITESTQ_ID = estq.ITESTQ_ID
                     AND y.EMPR_ID = estq.EMPR_ID
                     AND NVL(y.TMASC_ITEM_ID, 0) = NVL(estq.TMASC_ITEM_ID, 0)
                )
         WHERE estq.EMPR_ID = :empresa_id
           AND estq.SLD_ATUAL <> 0
           {filtro_900}
           AND estq.ANO_MES = (
                 SELECT MAX(x.ANO_MES)
                   FROM FOCCO3I.TESTQ x
                  WHERE x.ALMOX_ID = estq.ALMOX_ID
                    AND x.ITESTQ_ID = estq.ITESTQ_ID
                    AND NVL(x.TMASC_ITEM_ID, 0) = NVL(estq.TMASC_ITEM_ID, 0)
                )
         ORDER BY ie.COD_ITEM, ax.COD_ALMOX
    """
    with db_cursor() as cur:
        cur.execute(sql, {"empresa_id": empresa_id})
        rows = rows_as_dicts(cur)

    resumo_por_almox = {}
    ordem_almox = []
    for r in rows:
        cod_almox = r["COD_ALMOX"]
        if cod_almox not in resumo_por_almox:
            resumo_por_almox[cod_almox] = {
                "cod_almox": cod_almox,
                "des_almox": r["DES_ALMOX"],
                "qtd_itens": 0,
                "saldo_total": 0.0,
                "valor_total": 0.0,
            }
            ordem_almox.append(cod_almox)
        custo = float(r["CUSTO_MED"] or 0)
        saldo = float(r["SLD_ATUAL"] or 0)
        agr = resumo_por_almox[cod_almox]
        agr["qtd_itens"] += 1
        agr["saldo_total"] += saldo
        agr["valor_total"] += custo * saldo

    resumo = sorted(resumo_por_almox.values(), key=lambda a: a["cod_almox"] or "")
    valor_total_geral = sum(a["valor_total"] for a in resumo)

    return {
        "empresa_id": empresa_id,
        "incluiu_almox_900": incluir_900,
        "rows": rows,
        "count": len(rows),
        "resumo": resumo,
        "valor_total_geral": round(valor_total_geral, 2),
    }
    
    # Adicionar ao oracle_mcp_server.py, junto das outras ferramentas @mcp.tool().
# Requer os mesmos helpers já existentes no arquivo: db_cursor, rows_as_dicts.

TP_UTILIZACAO_MAP = {"C": "Consumo", "I": "Imobilizado", "M": "Industrialização"}


@mcp.tool()
def pedidos_compra_pendentes(
    empresa_id: int = 1,
    cod_item: Optional[str] = None,
    limit: int = 1000,
) -> dict:
    """
    Pedidos de compra com itens ainda pendentes de atendimento
    (QTDE - QTDE_ATENDIDA - QTDE_CANC > 0), agrupados por pedido, com
    fornecedor, cidade/UF e a lista de itens pendentes de cada um.

    Substitui o antigo fluxo de upload manual do XML do relatório de
    pedidos de compra. Tabelas: FOCCO3I.TPED_COMPRA (cabeçalho) e
    TPEDC_ITEM (itens); o caminho até o código do item passa por
    TITENS_SUPRIMENTOS -> TITENS_EMPR -> TITENS (TPEDC_ITEM.ITEM_ID NAO
    aponta direto pra TITENS.ID).

    `cod_item` (opcional, aceita parcial/LIKE) filtra só os pedidos que
    tenham aquele item pendente - útil pra cruzar com uma lista de faltas.

    Escopo: só entram itens com saldo pendente > 0, igual o parser antigo
    do XML fazia no cliente. TIPO (OCL/OCS) não é filtrado - os dois são
    ordens de compra reais nessa tabela (sem equivalente a orçamento).
    """
    limit = max(1, min(int(limit), MAX_ROWS_HARD_CAP))
    with db_cursor() as cur:
        cur.execute(
            """
            SELECT pc.ID AS PED_ID, pc.COD_PEDC, pc.DT_EMIS, pc.OBSERVACAO,
                   f.DESCRICAO AS FORNECEDOR, f.ENDERECO, f.BAIRRO,
                   cid.CIDADE, ufs.UF,
                   pc.POSICAO AS PED_POSICAO, pc.TIPO,
                   pc.TOT_BRUTO AS PED_TOT_BRUTO,
                   pc.TOT_LIQUIDO AS PED_TOT_LIQUIDO,
                   pc.TOT_LIQUIDO_IPI AS PED_TOT_LIQUIDO_IPI,
                   ip.SEQ_IT, i.COD_ITEM, i.DESC_TECNICA, um.COD_UNID_MED,
                   ip.OBS AS ITEM_OBS, ip.QTDE, ip.QTDE_ATENDIDA, ip.QTDE_CANC,
                   ip.DT_ENTREGA, ip.PRECO_UNITARIO,
                   ip.TOT_BRUTO AS ITEM_TOT_BRUTO,
                   ip.TOT_LIQUIDO AS ITEM_TOT_LIQUIDO,
                   ip.TOT_LIQUIDO_IPI AS ITEM_TOT_LIQUIDO_IPI,
                   ip.POSICAO AS ITEM_POSICAO, ip.TP_UTILIZACAO
              FROM FOCCO3I.TPED_COMPRA pc
              JOIN FOCCO3I.TFORNECEDORES f ON f.ID = pc.TFOR_ID
              LEFT JOIN FOCCO3I.TCIDADES cid ON cid.ID = f.CID_ID
              LEFT JOIN FOCCO3I.TUFS ufs ON ufs.ID = cid.UF_ID
              JOIN FOCCO3I.TPEDC_ITEM ip ON ip.TPEDC_ID = pc.ID
              JOIN FOCCO3I.TITENS_SUPRIMENTOS isup ON isup.ID = ip.ITEM_ID
              JOIN FOCCO3I.TITENS_EMPR iempr ON iempr.ID = isup.ITEMPR_ID
              JOIN FOCCO3I.TITENS i ON i.ID = iempr.ITEM_ID
              LEFT JOIN FOCCO3I.TUNID_MED um ON um.ID = ip.UNID_MED_ID
             WHERE pc.EMPR_ID = :empresa_id
               AND (ip.QTDE - NVL(ip.QTDE_ATENDIDA, 0) - NVL(ip.QTDE_CANC, 0)) > 0
               AND (:cod_item IS NULL OR UPPER(i.COD_ITEM) LIKE UPPER('%' || :cod_item || '%'))
               AND ROWNUM <= :limit
             ORDER BY pc.ID, ip.SEQ_IT
            """,
            {
                "empresa_id": empresa_id,
                "cod_item": cod_item or None,
                "limit": limit,
            },
        )
        rows = rows_as_dicts(cur)

    pedidos = {}
    ordem = []
    for r in rows:
        pc_id = r["PED_ID"]
        ped = pedidos.get(pc_id)
        if ped is None:
            ped = {
                "id": str(pc_id),
                "numPedido": r["COD_PEDC"],
                "dtEmissao": r["DT_EMIS"],
                "fornecedor": r["FORNECEDOR"] or "",
                "endForn": r["ENDERECO"] or "",
                "bairroForn": r["BAIRRO"] or "",
                "cidadeForn": r["CIDADE"] or "",
                "ufForn": r["UF"] or "",
                "obs": r["OBSERVACAO"] or "",
                "posicao": r["PED_POSICAO"],
                "tipo": r["TIPO"] or "",
                "vlrBruto": float(r["PED_TOT_BRUTO"] or 0),
                "vlrLiquido": float(r["PED_TOT_LIQUIDO"] or 0),
                "vlrLiqIpi": float(r["PED_TOT_LIQUIDO_IPI"] or 0),
                "itens": [],
            }
            pedidos[pc_id] = ped
            ordem.append(ped)
        ped["itens"].append({
            "numItem": r["SEQ_IT"],
            "codigo": r["COD_ITEM"],
            "descricao": r["DESC_TECNICA"],
            "obs": r["ITEM_OBS"] or "",
            "qtde": float(r["QTDE"] or 0),
            "qtdAtendida": float(r["QTDE_ATENDIDA"] or 0),
            "qtdCancelada": float(r["QTDE_CANC"] or 0),
            "qtdPendente": float(r["QTDE"] or 0) - float(r["QTDE_ATENDIDA"] or 0) - float(r["QTDE_CANC"] or 0),
            "dtEntrega": r["DT_ENTREGA"],
            "precoUnit": float(r["PRECO_UNITARIO"] or 0),
            "vlrBrt": float(r["ITEM_TOT_BRUTO"] or 0),
            "vlrLiq": float(r["ITEM_TOT_LIQUIDO"] or 0),
            "vlrLiqIpi": float(r["ITEM_TOT_LIQUIDO_IPI"] or 0),
            "unidade": r["COD_UNID_MED"] or "",
            "posicao": r["ITEM_POSICAO"],
            "tpUtilizacao": TP_UTILIZACAO_MAP.get(r["TP_UTILIZACAO"], r["TP_UTILIZACAO"]),
        })

    for ped in ordem:
        ped["totalItens"] = len(ped["itens"])

    return {"pedidos": ordem, "count": len(ordem)}


if __name__ == "__main__":
    mcp.run(transport="stdio")