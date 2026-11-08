# Infraestrutura do Gerenciador MAZI: conexao Oracle (pool, db_cursor), logs, app FastAPI,
# middlewares, rota_api e /api/health. Estavel e reutilizavel: nao tem regra de negocio.
# As rotas e consultas do Gerenciador moram em main.py (que importa este arquivo).
# Funcoes externas (ex.: painel de metas) recebem db_cursor/log_evento por parametro.
# Ver Claude outputs/plano-modularizar-oracle-server.md.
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
import urllib.request
import zipfile as _et_zip
import xml.etree.ElementTree as _et_xml
from pathlib import Path
from functools import wraps
from typing import Any, cast
from datetime import datetime, timedelta
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from contextlib import contextmanager, asynccontextmanager
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
#endregion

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

os.system("") # Habilitar as cores ANSI no terminal do Windows
load_env()

#region Variáveis globais
DB_HOST = os.environ["DB_HOST"]
DB_PASS = os.environ["DB_PASS"]
DB_USER = os.environ["DB_USER"]
DB_SID = os.environ.get("DB_SID") or None
DB_PORT = int(os.environ.get("DB_PORT", "1521"))
ORACLE_LIB_DIR = os.environ.get("ORACLE_LIB_DIR")
DB_SERVICE_NAME = os.environ.get("DB_SERVICE_NAME")
SERVER_PORT = int(os.environ.get("SERVER_PORT", "8000"))

# Resiliencia do pool Oracle (ver lifespan/get_connection e
# Claude outputs/plano-estabilidade-servidor-24x7.md). Todos ajustaveis pelo
# .env sem editar o codigo; os defaults são pensados pra um servidor que fica
# ocioso por horas (noite/fim de semana) e precisa responder de novo sem ser
# reiniciado.
DB_POOL_MIN = int(os.environ.get("DB_POOL_MIN", "1"))
DB_POOL_MAX = int(os.environ.get("DB_POOL_MAX", "20"))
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
    # Nomes de arquivo no Windows não aceitam ":" (presente em IPv6 tipo
    # "::1") - troca qualquer caractere fora de [A-Za-z0-9._-] por "_".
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
    # erro=True: alem do arquivo do IP, grava em logs/erros.log e imprime no
    # console. Mensagem com varias linhas (ex.: traceback) tem as linhas de
    # continuacao indentadas, pra não se confundir com uma linha de evento.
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
    # Registra o tipo, a mensagem e o traceback completo de uma excecao.
    detalhe = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    log_evento(f"ERRO {contexto}: {type(exc).__name__}: {exc}\n{detalhe}", erro=True)
#endregion

#region Oracle (pool e conexões)
if ORACLE_LIB_DIR:
# Modo "thick" do driver oracledb: necessario para versoes antigas do Oracle
# ou quando se precisa de recursos não suportados pelo modo "thin" padrão.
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

# Funcoes sem argumento que o main.py registra (ao_iniciar.append(f)) e o lifespan executa
# depois que o pool sobe - assim o nucleo nao precisa conhecer as rotinas do Gerenciador.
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
        # Versao antiga do oracledb sem algum parametro (ex.: ping_timeout so
        # existe a partir da 2.3): sobe sem ele em vez de nao subir.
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
    # call_timeout e' por conexão e a conexão volta pro pool reaproveitada:
    # seta SEMPRE (inclusive o default), pra um valor curto usado por uma
    # rota (ex.: /api/health) não "vazar" pra próxima requisição.
    conn.call_timeout = DB_CALL_TIMEOUT_MS if call_timeout_ms is None else call_timeout_ms
    return conn

def _close_db(conn):
    # Fecha a conexão Oracle SEMPRE, mesmo quando cursor.execute() (ou algo
    # depois) lanca excecao no meio do try - sem isso, cada erro de SQL/bind
    # deixava a conexão/sessão aberta pra sempre (vazamento), ate o GC do
    # Python agir em timing não garantido. Chamado a partir de um "finally"
    # em todo endpoint; o try/except aqui dentro evita erro de double-close
    # quando o proprio corpo do endpoint ja fechou a conexão no caminho de
    # sucesso.
    if conn is not None:
        try:
            conn.close()
        except Exception:
            pass

@contextmanager
def db_cursor(call_timeout_ms=None):
    # Helper para gerenciar conexão e cursor, garantindo o fechamento da conexão.
    # call_timeout_ms: limite por ida-e-volta ao banco (default DB_CALL_TIMEOUT_MS).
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
    # CORS liberado para qualquer origem/metodo/header - adequado para uso
    # interno/local; se este servidor for exposto fora da rede local, restringir
    # allow_origins para evitar que qualquer site chame a API usando o navegador
    # do usuario.
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Compressao gzip de toda resposta acima de 1 KB (HTML/JS/CSS e o JSON da API).
# Com internet lenta e' o que mais pesa: o JSON de estoque/estrutura e o
# index.html caem para ~20-30% do tamanho original.
app.add_middleware(GZipMiddleware, minimum_size=1000, compresslevel=6)

@app.middleware("http")
async def _log_requisicoes(request: Request, call_next):
    # Registra cada requisição HTTP no log da sessão, se o processo cair
    # ou travar no meio de uma query, a linha "recebida" fica no log mesmo sem
    # a linha de conclusao - sem ela, uma requisição que nunca termina so
    # deixava "conexão Oracle aberta" no log, sem indicar qual rota travou.
    # A query string entra na linha (ex.: cod_item/tmasc_item_id) pra dar pra
    # reproduzir a chamada exata que falhou.
    ip = request.client.host if request.client else "desconhecido"
    if request.url.path == "/api/health":
        # O watchdog (servico/watchdog.ps1) chama /api/health a cada minuto:
        # logar cada chamada encheria logs/127.0.0.1.log (1440 linhas/dia,
        # girando o arquivo toda hora). So' loga quando NAO der 200.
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
            # Excecao que escapou de rota sem @rota_api (vira 500 generico).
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

# Monitor de performance: mede o tempo total de cada requisição, devolve no
# header X-Process-Time e loga no logger "api.performance".
# O logging do Python não está configurado neste projeto (só o uvicorn configura
# os loggers dele), então sem handler próprio o logger.info nunca apareceria.
logger = logging.getLogger("api.performance")
if not logger.handlers:
    _h = logging.StreamHandler()
    _h.setFormatter(logging.Formatter("%(asctime)s [%(name)s] %(message)s"))
    logger.addHandler(_h)
    logger.setLevel(logging.INFO)
    logger.propagate = False

# Registrado POR ÚLTIMO de propósito: no Starlette o último middleware
# adicionado fica mais externo, então o tempo medido inclui os demais
# (log de requisições, GZip e CORS).
@app.middleware("http")
async def performance_monitor(request: Request, call_next):
    # O watchdog chama /api/health a cada minuto: não polui o log com isso.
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
    # Helper para tratamento padronizado de exceções das rotas: o cliente
    # recebe só a mensagem (detail), o traceback completo vai pro log.
    # Wrapper SINCRONO de proposito: as rotas sao "def" (nao "async def")
    # para o FastAPI executa-las no threadpool. O driver oracledb e' sincrono;
    # dentro de "async def" cada consulta bloqueava o event loop e uma query
    # lenta/pendurada congelava o servidor inteiro, inclusive arquivos
    # estaticos (ver Claude outputs/plano-estabilidade-servidor-24x7.md).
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
    # Converte valores de data retornados pelo Oracle para string.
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
    # Converte uma data para timestamp Unix em milissegundos.
    if dt is None:
        return None

    d = datetime(dt.year, dt.month, dt.day)
    try:
        return int(d.timestamp() * 1000)
    except (OSError, OverflowError, ValueError):
        # No Windows, timestamp() falha para datas antes de 1970 (ex.: 01/01/1900 do ERP).
        # Calcula pela diferença ao epoch, aplicando o fuso local atual.
        offset = datetime.now().astimezone().utcoffset() or timedelta(0)
        return int((d - datetime(1970, 1, 1) - offset).total_seconds() * 1000)
#endregion

#region Health check
@app.get("/api/health")
def health():
    # Health check para o watchdog (servico/watchdog.ps1) e para conferencia
    # manual: 200 = processo respondendo E Oracle respondendo; 503 = processo
    # vivo mas o banco nao respondeu. Como e' "def" roda no threadpool, entao
    # continua respondendo mesmo com outra rota ocupada numa query pesada.
    # Sem @rota_api de proposito (nao queremos traceback no erros.log a cada
    # minuto se o banco cair; o middleware ja registra o != 200).
    inicio = time.monotonic()
    pool = {
        "abertas": getattr(_pool, "opened", None),
        "em_uso": getattr(_pool, "busy", None),
        "max": getattr(_pool, "max", None),
    }
    # get_connection() direto (nao db_cursor) pra nao gravar "conexão Oracle
    # aberta/fechada" no log a cada minuto; o fechamento continua garantido.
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

#region Painel de Metas dos Representantes (/metas) - projeto separado, ver painel_metas_rotas.py
# Se nao achar, o Gerenciador sobe normalmente e so o /metas fica desativado (ver logs/erros.log).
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

#region Etiqueta PCP - rota /api/etiqueta-pcp/item, usada por C:\sites\portal\PcP\EtiquetaPCP\index.html
# A planilha e relida sozinha quando o arquivo muda (nao precisa reiniciar o servico).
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

#region Etiqueta Loja do Mecanico - rota /api/etiqueta-comercial/item, usada por C:\sites\portal\Comercial\EtiquetaLojaMecanico\index.html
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
    # "python oracle_server.py" continua sendo um ponto de entrada valido (NSSM, iniciar.bat).
    # Como aqui este arquivo e' o __main__, registramos o alias "oracle_server" ANTES de importar o
    # main: sem isso o "from oracle_server import ..." do main carregaria o arquivo uma segunda vez
    # (segundo app, segundo pool).
    sys.modules.setdefault("oracle_server", sys.modules["__main__"])
    import main  # noqa: F401  (registra rotas e estaticos em app)
    iniciar()
#endregion
