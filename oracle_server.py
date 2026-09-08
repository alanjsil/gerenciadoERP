import os
from pathlib import Path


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

import oracledb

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

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Configuracao Oracle (via .env)
DB_HOST = os.environ["DB_HOST"]
DB_PORT = int(os.environ.get("DB_PORT", "1521"))
DB_SID = os.environ.get("DB_SID") or None
DB_SERVICE_NAME = os.environ.get("DB_SERVICE_NAME") or None
DB_USER = os.environ["DB_USER"]
DB_PASS = os.environ["DB_PASS"]
SERVER_PORT = int(os.environ.get("SERVER_PORT", "8000"))


def get_connection():
    if DB_SID:
        dsn = oracledb.makedsn(DB_HOST, DB_PORT, sid=DB_SID)
    else:
        dsn = oracledb.makedsn(DB_HOST, DB_PORT, service_name=DB_SERVICE_NAME)
    return oracledb.connect(user=DB_USER, password=DB_PASS, dsn=dsn)


@app.get("/", response_class=HTMLResponse)
async def root():
    return FileResponse("index.html")


@app.get("/api/tables")
async def list_tables():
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


@app.get("/api/test")
async def test_connection():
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
    uvicorn.run(app, host="0.0.0.0", port=SERVER_PORT)
