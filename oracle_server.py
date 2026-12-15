#region IMPORTS
import os
import re
import sys
import time
import uuid
import logging
import uvicorn
import oracledb
import threading
import traceback
import contextvars
import urllib.parse
import importlib.util
from pathlib import Path
import zipfile as _et_zip
from functools import wraps
from typing import Any, cast
import xml.etree.ElementTree as _et_xml
from datetime import datetime, timedelta
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi import FastAPI, HTTPException, Request
from contextlib import contextmanager, asynccontextmanager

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

os.system("")
load_env()
#endregion

#region Variáveis globais
DB_HOST = os.environ["DB_HOST"]
DB_PASS = os.environ["DB_PASS"]
DB_USER = os.environ["DB_USER"]
DB_SID = os.environ.get("DB_SID") or None
DB_PORT = int(os.environ.get("DB_PORT", "1521"))
ORACLE_LIB_DIR = os.environ.get("ORACLE_LIB_DIR")
DB_SERVICE_NAME = os.environ.get("DB_SERVICE_NAME")
DB_POOL_MIN = int(os.environ.get("DB_POOL_MIN", "1"))
DB_POOL_MAX = int(os.environ.get("DB_POOL_MAX", "20"))
SERVER_PORT = int(os.environ.get("SERVER_PORT", "8000"))
DB_EXPIRE_TIME_MIN = int(os.environ.get("DB_EXPIRE_TIME_MIN", "1"))
DB_CALL_TIMEOUT_MS = int(os.environ.get("DB_CALL_TIMEOUT_MS", "180000"))
DB_POOL_IDLE_TIMEOUT_S = int(os.environ.get("DB_POOL_IDLE_TIMEOUT_S", "300"))
DB_POOL_MAX_LIFETIME_S = int(os.environ.get("DB_POOL_MAX_LIFETIME_S", "3600"))
DB_POOL_PING_INTERVAL_S = int(os.environ.get("DB_POOL_PING_INTERVAL_S", "30"))
DB_POOL_PING_TIMEOUT_MS = int(os.environ.get("DB_POOL_PING_TIMEOUT_MS", "5000"))
DB_POOL_WAIT_TIMEOUT_MS = int(os.environ.get("DB_POOL_WAIT_TIMEOUT_MS", "30000"))
#endregion

#region Logs
LOG_DIR = Path(__file__).resolve().parent / "logs"
LOG_DIR.mkdir(parents=True, exist_ok=True)
MAX_LOG_LINHAS = 1000
LOG_ERROS = "erros"

_ip_atual = contextvars.ContextVar("_ip_atual", default="desconhecido")
_req_id = contextvars.ContextVar("_req_id", default=None)
_log_locks_lock = threading.Lock()
_log_locks = {}
_log_contagens = {}

def _lock_do_log(ip_seguro):
    with _log_locks_lock:
        lock = _log_locks.get(ip_seguro)
        if lock is None:
            lock = threading.Lock()
            _log_locks[ip_seguro] = lock
        return lock

def _sanitizar_ip(ip):
    return re.sub(r"[^A-Za-z0-9._-]", "_", ip or "desconhecido")

def _contar_linhas(caminho):
    if not caminho.exists():
        return 0
    with caminho.open("r", encoding="utf-8") as f:
        return sum(1 for _ in f)

def _gravar_log(nome_arquivo, linha):
    nome_seguro = _sanitizar_ip(nome_arquivo)
    caminho = LOG_DIR / f"{nome_seguro}.log"
    with _lock_do_log(nome_seguro):
        contagem = _log_contagens.get(nome_seguro)
        if contagem is None:
            contagem = _contar_linhas(caminho)
        if contagem >= MAX_LOG_LINHAS:
            indice = 1
            while caminho.with_name(f"{caminho.name}.{indice}").exists():
                indice += 1
            caminho.rename(caminho.with_name(f"{caminho.name}.{indice}"))
            contagem = 0
        with caminho.open("a", encoding="utf-8") as f:
            f.write(linha)
        _log_contagens[nome_seguro] = contagem + linha.count("\n")

def log_evento(mensagem, ip=None, erro=False):
    ip = ip or _ip_atual.get()
    req_id = _req_id.get()
    prefixo = f"{datetime.now().isoformat(timespec='milliseconds')}"
    if req_id:
        prefixo += f" [{req_id}]"
    corpo = str(mensagem).rstrip("\n").replace("\n", "\n    ")
    _gravar_log(ip, f"{prefixo} {corpo}\n")
    if erro:
        _gravar_log(LOG_ERROS, f"{prefixo} ({ip}) {corpo}\n")
        print(f"{prefixo} ({ip}) {corpo}", file=sys.stderr, flush=True)

def log_excecao(contexto, exc):
    detalhe = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    log_evento(f"ERRO {contexto}: {type(exc).__name__}: {exc}\n{detalhe}", erro=True)
#endregion

#region Oracle (pool e conexões)
if ORACLE_LIB_DIR:
    oracledb.init_oracle_client(
        lib_dir=ORACLE_LIB_DIR,
        config_dir=os.environ.get("ORACLE_CONFIG_DIR") or None,
    )

_pool: oracledb.ConnectionPool | None = None

def _build_dsn() -> str:
    if DB_SID:
        dsn = oracledb.makedsn(DB_HOST, DB_PORT, sid=DB_SID)
    elif DB_SERVICE_NAME:
        dsn = oracledb.makedsn(DB_HOST, DB_PORT, service_name=DB_SERVICE_NAME)
    else:
        raise ValueError("É necessário definir DB_SID ou DB_SERVICE_NAME")
    extras = "(TRANSPORT_CONNECT_TIMEOUT=10)"
    if DB_EXPIRE_TIME_MIN > 0:
        extras = f"(EXPIRE_TIME={DB_EXPIRE_TIME_MIN})" + extras
    return dsn.replace("(DESCRIPTION=", "(DESCRIPTION=" + extras, 1)

ao_iniciar = []

@asynccontextmanager
async def lifespan(app: FastAPI):
    global _pool
    base = dict(user=DB_USER, password=DB_PASS, dsn=_build_dsn(),
                min=DB_POOL_MIN, max=DB_POOL_MAX, increment=1)
    resiliencia = dict(
        getmode=oracledb.POOL_GETMODE_TIMEDWAIT,
        wait_timeout=DB_POOL_WAIT_TIMEOUT_MS,
        ping_interval=DB_POOL_PING_INTERVAL_S,
        ping_timeout=DB_POOL_PING_TIMEOUT_MS,
        timeout=DB_POOL_IDLE_TIMEOUT_S,
        max_lifetime_session=DB_POOL_MAX_LIFETIME_S,
    )
    try:
        _pool = oracledb.create_pool(**base, **resiliencia)
    except TypeError as e:
        log_evento(f"create_pool sem ping_timeout ({e})", ip="servidor", erro=True)
        resiliencia.pop("ping_timeout", None)
        _pool = oracledb.create_pool(**base, **resiliencia)
    log_evento(
        f"Pool Oracle criado (min={DB_POOL_MIN}, max={DB_POOL_MAX}, "
        f"ping={DB_POOL_PING_INTERVAL_S}s, ocioso={DB_POOL_IDLE_TIMEOUT_S}s, "
        f"vida={DB_POOL_MAX_LIFETIME_S}s, espera={DB_POOL_WAIT_TIMEOUT_MS}ms, "
        f"call_timeout={DB_CALL_TIMEOUT_MS}ms, expire_time={DB_EXPIRE_TIME_MIN}min)",
        ip="servidor",
    )

    for _gancho in ao_iniciar:
        _gancho()
    yield
    _pool.close()
    log_evento("Pool Oracle encerrado", ip="servidor")

def get_connection(call_timeout_ms=None):
    if _pool is None:
        raise RuntimeError("Pool Oracle não inicializado")
    conn = _pool.acquire()
    conn.call_timeout = DB_CALL_TIMEOUT_MS if call_timeout_ms is None else call_timeout_ms
    return conn

def _close_db(conn):
    if conn is not None:
        try:
            conn.close()
        except Exception:
            pass

@contextmanager
def db_cursor(call_timeout_ms=None):
    try:
        conn = get_connection(call_timeout_ms)
    except Exception as e:
        log_excecao(f"ao conectar no Oracle ({DB_USER}@{DB_HOST})", e)
        raise
    log_evento("Conexao Oracle aberta")
    inicio = time.monotonic()
    try:
        yield conn, conn.cursor()
    finally:
        _close_db(conn)
        log_evento(f"Conexao Oracle fechada ({(time.monotonic() - inicio) * 1000:.0f}ms)")
#endregion

#region App e middlewares
app = FastAPI(title="Gerenciador", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.add_middleware(GZipMiddleware, minimum_size=1000, compresslevel=6)

@app.middleware("http")
async def _log_requisicoes(request: Request, call_next):
    ip = request.client.host if request.client else "desconhecido"
    if request.url.path == "/api/health":
        inicio = time.monotonic()
        response = await call_next(request)
        if response.status_code != 200:
            log_evento(
                f"HTTP GET /api/health -> {response.status_code} "
                f"({(time.monotonic() - inicio) * 1000:.0f}ms)",
                ip=ip, erro=True,
            )
        return response
    token = _ip_atual.set(ip)
    token_req = _req_id.set(cast(Any, uuid.uuid4().hex[:6]))
    rota = request.url.path
    if request.url.query:
        rota += "?" + urllib.parse.unquote_plus(request.url.query)
    log_evento(f"HTTP {request.method} {rota} (recebida)", ip=ip)
    inicio = time.monotonic()
    try:
        try:
            response = await call_next(request)
        except Exception as e:
            log_excecao(f"não tratado em {request.method} {rota}", e)
            raise
        duracao_ms = (time.monotonic() - inicio) * 1000
        log_evento(
            f"HTTP {request.method} {rota} -> {response.status_code} ({duracao_ms:.0f}ms)",
            ip=ip,
            erro=response.status_code >= 500,
        )
        return response
    finally:
        _req_id.reset(token_req)
        _ip_atual.reset(token)

logger = logging.getLogger("api.performance")
if not logger.handlers:
    _h = logging.StreamHandler()
    _h.setFormatter(logging.Formatter("%(asctime)s [%(name)s] %(message)s"))
    logger.addHandler(_h)
    logger.setLevel(logging.INFO)
    logger.propagate = False

@app.middleware("http")
async def performance_monitor(request: Request, call_next):
    if request.url.path == "/api/health":
        return await call_next(request)

    start = time.perf_counter()

    try:
        response = await call_next(request)

        elapsed_ms = (time.perf_counter() - start) * 1000

        response.headers["X-Process-Time"] = f"{elapsed_ms:.2f}ms"

        logger.info(
            "%s %s | Status: %s | Time: %.2f ms",
            request.method,
            request.url.path,
            response.status_code,
            elapsed_ms
        )

        return response

    except Exception:
        elapsed_ms = (time.perf_counter() - start) * 1000

        logger.exception(
            "%s %s | ERROR | Time: %.2f ms",
            request.method,
            request.url.path,
            elapsed_ms
        )

        raise
#endregion

#region Helpers
def rota_api(func):
    @wraps(func)
    def wrapper(*args, **kwargs):
        try:
            return func(*args, **kwargs)
        except HTTPException as e:
            if e.status_code >= 500:
                log_evento(f"ERRO em {func.__name__}: HTTP {e.status_code}: {e.detail}", erro=True)
            raise
        except Exception as e:
            log_excecao(f"em {func.__name__}", e)
            raise HTTPException(status_code=500, detail=str(e))
    return wrapper

def _linhas_com_datas_str(cursor):
    columns = [d[0] for d in (cursor.description or [])]
    rows = [list(row) for row in cursor.fetchall()]

    for row in rows:
        for i, val in enumerate(row):
            if val is not None and hasattr(val, "isoformat"):
                row[i] = str(val)

    return columns, rows

def _fmt_data_br(dt):
    # Formata uma data no padrão brasileiro.
    return dt.strftime("%d/%m/%Y") if dt is not None else ""

def _ts_ms(dt):
    if dt is None:
        return None

    d = datetime(dt.year, dt.month, dt.day)
    try:
        return int(d.timestamp() * 1000)
    except (OSError, OverflowError, ValueError):
        offset = datetime.now().astimezone().utcoffset() or timedelta(0)
        return int((d - datetime(1970, 1, 1) - offset).total_seconds() * 1000)
#endregion

#region Health check
@app.get("/api/health")
def health():
    inicio = time.monotonic()
    pool = {
        "abertas": getattr(_pool, "opened", None),
        "em_uso": getattr(_pool, "busy", None),
        "max": getattr(_pool, "max", None),
    }
    conn = None
    try:
        conn = get_connection(call_timeout_ms=5000)
        with conn.cursor() as cursor:
            cursor.execute("SELECT 1 FROM DUAL")
            cursor.fetchone()
    except Exception as e:
        return JSONResponse(
            status_code=503,
            content={"ok": False, "erro": f"{type(e).__name__}: {e}", "pool": pool},
        )
    finally:
        _close_db(conn)
    return {
        "ok": True,
        "oracle_ms": round((time.monotonic() - inicio) * 1000),
        "pool": pool,
        "hora": datetime.now().isoformat(timespec="seconds"),
    }
#endregion

#region Painel de Metas dos Representantes.
def _achar_pasta_metas():
    _aqui = Path(__file__).resolve().parent
    _cands = []
    if os.environ.get("METAS_PASTA"):
        _cands.append(Path(os.environ["METAS_PASTA"].strip().strip('"')))
    _cands += [p / "Comercial" / "painel_metas" for p in _aqui.parents]
    _cands.append(_aqui)
    for _p in _cands:
        if (_p / "painel_metas_rotas.py").exists():
            return _p
    return None

_pasta_metas = _achar_pasta_metas()
if _pasta_metas is None:
    log_evento("[metas] painel_metas_rotas.py não encontrado (ajuste METAS_PASTA no .env) - /metas desativado",
               ip="servidor", erro=True)
else:
    try:
        sys.path.insert(0, str(_pasta_metas))
        from painel_metas_rotas import criar_router_metas
        app.include_router(criar_router_metas(db_cursor, log_evento))
        log_evento(f"[metas] painel carregado de {_pasta_metas}", ip="servidor")
    except Exception as _e:
        log_evento(f"[metas] falha ao carregar o painel de {_pasta_metas}: {type(_e).__name__}: {_e}"
                   " - /metas desativado", ip="servidor", erro=True)
#endregion

#region Inventario (/inventario e /api/inventario) - projeto separado, ver Inventario/LEIA-ME.txt
def _achar_pasta_inv():
    _aqui = Path(__file__).resolve().parent
    _cands = []
    if os.environ.get("INV_PASTA"):
        _cands.append(Path(os.environ["INV_PASTA"].strip().strip('"')))
    _cands.append(_aqui / "Inventario")
    _cands += [p / "Pcp" / "Inventario" for p in _aqui.parents]
    for _p in _cands:
        if (_p / "inventario_rotas.py").exists():
            return _p
    return None

_pasta_inv = _achar_pasta_inv()
if _pasta_inv is None:
    log_evento("[inventario] inventario_rotas.py não encontrado (ajuste INV_PASTA no .env) - /inventario desativado",
               ip="servidor", erro=True)
else:
    try:
        _inv_teste = os.environ.get("INV_TESTE") == "1"  # só em desenvolvimento: ver inventario_teste.py
        if _inv_teste:
            sys.path.append(str(Path(__file__).resolve().parent / "scripts"))
            import inventario_teste
            inventario_teste.preparar()
        sys.path.append(str(_pasta_inv))  # para o "import inventario_ajustes"
        # carrega pelo caminho e com outro nome: tests/ também tem um inventario_rotas.py (lista de rotas, não é o módulo)
        _spec = importlib.util.spec_from_file_location("inventario_portal_rotas", _pasta_inv / "inventario_rotas.py")
        _mod_inv = importlib.util.module_from_spec(_spec)
        sys.modules[_spec.name] = _mod_inv
        _spec.loader.exec_module(_mod_inv)
        app.include_router(_mod_inv.criar_router_inventario(db_cursor, log_evento, rota_api))
        if _inv_teste:
            app.add_middleware(inventario_teste.InventarioTeste)
            log_evento("[inventario] MODO TESTE ligado: /invteste (só nesta máquina)", ip="servidor")
        log_evento(f"[inventario] Inventario carregado de {_pasta_inv}", ip="servidor")
    except Exception as _e:
        log_evento(f"[inventario] falha ao carregar Inventario de {_pasta_inv}: {type(_e).__name__}: {_e}"
                   " - /inventario desativado", ip="servidor", erro=True)
#endregion

#region Gestao de Projetos (/projetos e /api/projetos) - sistema independente, ver GestaoProjetos/projetos_rotas.py
# Banco SQLite proprio e login proprio; do Gerenciador usa so este arquivo (app, log) e o esquema de cores.
def _achar_pasta_gp():
    _aqui = Path(__file__).resolve().parent
    _cands = []
    if os.environ.get("GP_PASTA"):
        _cands.append(Path(os.environ["GP_PASTA"].strip().strip('"')))
    _cands.append(_aqui / "GestaoProjetos")
    for _p in _cands:
        if (_p / "projetos_rotas.py").exists():
            return _p
    return None

_pasta_gp = _achar_pasta_gp()
if _pasta_gp is None:
    log_evento("[projetos] GestaoProjetos/projetos_rotas.py nao encontrado (ajuste GP_PASTA no .env) - /projetos desativado",
               ip="servidor", erro=True)
else:
    try:
        sys.path.append(str(_pasta_gp))  # para o "import projetos_seg / projetos_db"
        _spec_gp = importlib.util.spec_from_file_location("gestao_projetos_rotas", _pasta_gp / "projetos_rotas.py")
        _mod_gp = importlib.util.module_from_spec(_spec_gp)
        sys.modules[_spec_gp.name] = _mod_gp
        _spec_gp.loader.exec_module(_mod_gp)
        app.include_router(_mod_gp.criar_router_projetos(db_cursor, log_evento, rota_api))
        log_evento(f"[projetos] GestaoProjetos carregado de {_pasta_gp}", ip="servidor")
    except Exception as _e:
        log_evento(f"[projetos] falha ao carregar GestaoProjetos de {_pasta_gp}: {type(_e).__name__}: {_e}"
                   " - /projetos desativado", ip="servidor", erro=True)
#endregion

#region Etiqueta PCP
ETIQUETA_EMPR_ID = int(os.environ.get("ETIQUETA_EMPR_ID", "3"))

_ET_NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
          "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
          "pr": "http://schemas.openxmlformats.org/package/2006/relationships"}
_et_cache = {"arq": None, "mtime": None, "eans": {}}
_et_lock = threading.Lock()

def _et_arquivo_xlsx():
    if os.environ.get("ETIQUETA_CODIGOS_XLSX"):
        return Path(os.environ["ETIQUETA_CODIGOS_XLSX"].strip().strip('"'))
    for p in Path(__file__).resolve().parents:
        for c in (p / "PcP" / "EtiquetaPCP" / "CODIGOS.xlsx", p / "PcP" / "CODIGOS.xlsx"):
            if c.exists():
                return c
    return None

def _et_ler_xlsx(caminho):
    # Le a 1a planilha do .xlsx so com a biblioteca padrao (zip + xml), sem openpyxl.
    with _et_zip.ZipFile(caminho) as z:
        nomes = set(z.namelist())
        textos = []
        if "xl/sharedStrings.xml" in nomes:
            for si in _et_xml.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", _ET_NS):
                textos.append("".join(t.text or "" for t in si.iter("{%s}t" % _ET_NS["m"])))
        wb = _et_xml.fromstring(z.read("xl/workbook.xml"))
        rid = wb.find("m:sheets/m:sheet", _ET_NS).get("{%s}id" % _ET_NS["r"])
        alvo = "worksheets/sheet1.xml"
        for rel in _et_xml.fromstring(z.read("xl/_rels/workbook.xml.rels")).findall("pr:Relationship", _ET_NS):
            if rel.get("Id") == rid:
                alvo = rel.get("Target")
        alvo = alvo.lstrip("/")
        alvo = alvo if alvo.startswith("xl/") else "xl/" + alvo
        folha = _et_xml.fromstring(z.read(alvo))
    linhas = []
    for row in folha.iter("{%s}row" % _ET_NS["m"]):
        valores = {}
        for c in row.findall("m:c", _ET_NS):
            col = re.sub(r"\d", "", c.get("r", ""))
            tipo, v = c.get("t"), c.find("m:v", _ET_NS)
            if tipo == "s" and v is not None:
                val = textos[int(v.text)]
            elif tipo == "inlineStr":
                val = "".join(t.text or "" for t in c.iter("{%s}t" % _ET_NS["m"]))
            elif v is not None:
                val = v.text or ""
                try:   # EAN gravado como numero no Excel (ex.: 7.898587503990E12)
                    f = float(val)
                    if f == int(f):
                        val = str(int(f))
                except ValueError:
                    pass
            else:
                val = ""
            valores[col] = str(val).replace("\xa0", " ").strip()
        linhas.append(valores)
    if not linhas:
        return {}
    cab = {v.upper(): k for k, v in linhas[0].items()}
    col_cod, col_ean = cab.get("CODIGO"), cab.get("COD_BARRAS")
    if not col_cod or not col_ean:
        raise ValueError("planilha sem as colunas CODIGO e COD_BARRAS na 1a linha")
    eans = {}
    for l in linhas[1:]:
        cod = l.get(col_cod, "").upper()
        if cod:
            eans[cod] = re.sub(r"\D", "", l.get(col_ean, ""))
    return eans

def _et_eans():
    arq = _et_arquivo_xlsx()
    if arq is None or not arq.exists():
        return None, {}
    mtime = arq.stat().st_mtime
    with _et_lock:
        if _et_cache["arq"] != str(arq) or _et_cache["mtime"] != mtime:
            _et_cache.update(arq=str(arq), mtime=mtime, eans=_et_ler_xlsx(arq))
            log_evento(f"[etiqueta] {len(_et_cache['eans'])} codigos de barras lidos de {arq}", ip="servidor")
        return arq, _et_cache["eans"]

def _et_ean_valido(ean):
    if not re.fullmatch(r"\d{13}", ean or ""):
        return False
    d = [int(c) for c in ean]
    return (10 - sum(d[i] * (3 if i % 2 else 1) for i in range(12)) % 10) % 10 == d[12]

@app.get("/api/etiqueta-pcp/item")
@rota_api
def etiqueta_pcp_item(codigo: str = ""):
    cod = (codigo or "").strip().upper()
    if not cod:
        raise HTTPException(status_code=400, detail="Informe o código do item.")
    with db_cursor() as (conn, cursor):
        cursor.execute("""
            SELECT i.COD_ITEM, i.DESC_TECNICA, ie.SIT
              FROM FOCCO3I.TITENS i
              LEFT JOIN FOCCO3I.TITENS_EMPR ie ON ie.ITEM_ID = i.ID AND ie.EMPR_ID = :empr
             WHERE i.COD_ITEM = :cod""", {"cod": cod, "empr": ETIQUETA_EMPR_ID})
        r = cursor.fetchone()
    if not r:
        return {"ok": False, "codigo": cod, "erro": "Item não encontrado no Focco."}
    if r[2] is None:
        return {"ok": False, "codigo": r[0], "erro": "Item existe no Focco, mas não está cadastrado na Mazi Automotiva."}
    resp = {"ok": True, "codigo": r[0], "descricao": (r[1] or "").strip(), "ativo": r[2] == 1, "ean": "", "aviso": ""}
    try:
        arq, eans = _et_eans()
    except Exception as e:
        log_excecao("[etiqueta] ao ler CODIGOS.xlsx", e)
        resp["aviso"] = f"Não foi possível ler a planilha de códigos de barras: {e}"
        return resp
    if arq is None:
        resp["aviso"] = "Planilha CODIGOS.xlsx não encontrada na pasta PcP\\EtiquetaPCP do servidor."
    elif r[0] not in eans:
        resp["aviso"] = "Item sem código de barras na planilha CODIGOS.xlsx."
    elif not _et_ean_valido(eans[r[0]]):
        resp["aviso"] = f"Código de barras inválido na planilha ({eans[r[0]]})."
    else:
        resp["ean"] = eans[r[0]]
    if not resp["ativo"]:
        resp["aviso"] = (resp["aviso"] + " " if resp["aviso"] else "") + "Atenção: item inativo na Mazi Automotiva."
    return resp
#endregion

#region Etiqueta Loja do Mecanico
ETIQUETA_COM_EMPR_ID = int(os.environ.get("ETIQUETA_COM_EMPR_ID", "1"))

def _elm_ean(valor):
    ean = re.sub(r"\D", "", valor or "")
    if not re.fullmatch(r"\d{13}", ean):
        return ""
    d = [int(c) for c in ean]
    return ean if (10 - sum(d[i] * (3 if i % 2 else 1) for i in range(12)) % 10) % 10 == d[12] else ""

@app.get("/api/etiqueta-comercial/item")
@rota_api
def etiqueta_comercial_item(codigo: str = ""):
    cod = (codigo or "").strip().upper()
    if not cod:
        raise HTTPException(status_code=400, detail="Informe o código do item.")
    with db_cursor() as (conn, cursor):
        cursor.execute("""
            SELECT i.COD_ITEM, i.DESC_TECNICA, ie.SIT, ie.ID,
                   (SELECT MIN(TRIM(b.COD_BARRA)) KEEP (DENSE_RANK FIRST ORDER BY b.RANKING NULLS LAST, b.ID)
                      FROM FOCCO3I.TCAD_COD_BARRA b
                     WHERE b.ITEMPR_ID = ie.ID AND b.TMASC_ITEM_ID IS NULL) COD_BARRA
              FROM FOCCO3I.TITENS i
              LEFT JOIN FOCCO3I.TITENS_EMPR ie ON ie.ITEM_ID = i.ID AND ie.EMPR_ID = :empr
             WHERE i.COD_ITEM = :cod""", {"cod": cod, "empr": ETIQUETA_COM_EMPR_ID})
        r = cursor.fetchone()
        if not r:
            return {"ok": False, "codigo": cod, "erro": "Item não encontrado no Focco."}
        if r[2] is None:
            return {"ok": False, "codigo": r[0], "erro": "Item existe no Focco, mas não está cadastrado na Mazi Máquinas."}
        cursor.execute("""
            SELECT m.ID, m.MASCARA,
                   (SELECT MIN(TRIM(b.COD_BARRA)) KEEP (DENSE_RANK FIRST ORDER BY b.RANKING NULLS LAST, b.ID)
                      FROM FOCCO3I.TCAD_COD_BARRA b
                     WHERE b.ITEMPR_ID = m.ITEMPR_ID AND b.TMASC_ITEM_ID = m.ID) COD_BARRA
              FROM FOCCO3I.TMASC_ITEM m
             WHERE m.ITEMPR_ID = :itempr AND m.SIT = 1 AND NVL(m.TEMPORARIA, 0) = 0
             ORDER BY m.MASCARA""", {"itempr": r[3]})
        configs = [{"id": c[0], "mascara": (c[1] or "").strip(),
                    "texto": " ".join(p.strip() for p in (c[1] or "").split("#") if p.strip()),
                    "ean": _elm_ean(c[2]), "ean_bruto": (c[2] or "").strip()}
                   for c in cursor.fetchall()]
    resp = {"ok": True, "codigo": r[0], "descricao": (r[1] or "").strip(), "ativo": r[2] == 1,
            "configurado": bool(configs), "configs": configs, "ean": _elm_ean(r[4]), "aviso": ""}
    if configs and not any(c["ean"] for c in configs):
        resp["aviso"] = "Nenhum configurado deste item tem código de barras no Focco (aba Engenharia)."
    elif not configs and not resp["ean"]:
        resp["aviso"] = "Item sem código de barras no Focco (aba Engenharia do cadastro)."
    if not resp["ativo"]:
        resp["aviso"] = (resp["aviso"] + " " if resp["aviso"] else "") + "Atenção: item inativo na Mazi Máquinas."
    return resp
#endregion

#region Execucao
def iniciar():
    print("Iniciando Gerenciador...")
    print(f"Conectando em {DB_USER}@{DB_HOST}:{DB_PORT}/{DB_SID or DB_SERVICE_NAME}")
    log_evento(
        f"Servidor iniciado - {DB_USER}@{DB_HOST}:{DB_PORT}/{DB_SID or DB_SERVICE_NAME}, porta {SERVER_PORT}",
        ip="servidor",
    )
    # host="0.0.0.0": escuta em todas as interfaces de rede, não so localhost.
    uvicorn.run(app, host="0.0.0.0", port=SERVER_PORT)

if __name__ == "__main__":
    sys.modules.setdefault("oracle_server", sys.modules["__main__"])
    sys.path.insert(0, str(Path(__file__).resolve().parent / "backend"))  # main.py e demais rotas moram em backend/
    import main  # noqa: F401  (registra rotas e estaticos em app)
    iniciar()
#endregion
