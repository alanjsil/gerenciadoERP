"""Inventario das rotas registradas no app (sem Oracle).

Uso (na raiz do projeto):
    python tests/inventario_rotas.py > inventario-antes.txt
    ... mudar o codigo ...
    python tests/inventario_rotas.py > inventario-depois.txt
    diff inventario-antes.txt inventario-depois.txt   # esperado: nenhuma diferenca

Importa oracle_server com variaveis dummy: o pool so e criado no lifespan, que o import
nao dispara. Nao grava o modulo de origem de proposito: mover a rota de arquivo nao
muda o inventario. Ver Claude outputs/feat-plano-modularizar-oracle-server.md (secao 7.1).
"""
import inspect
import os
import sys
from pathlib import Path

for k, v in (("DB_HOST", "x"), ("DB_USER", "x"), ("DB_PASS", "x")):
    os.environ.setdefault(k, v)
_RAIZ = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_RAIZ))
sys.path.insert(0, str(_RAIZ / "backend"))

try:
    import main  # noqa: F401,E402  (layout novo: main.py registra as rotas em oracle_server.app)
except ModuleNotFoundError as e:
    if e.name != "main":
        raise
from oracle_server import app  # noqa: E402

def achatar(rotas, prefixo=""):
    # FastAPI recente guarda include_router como um no (_IncludedRouter) em vez de copiar as
    # rotas para app.routes; desce neles. Versoes antigas ja devolvem a lista achatada.
    for r in rotas:
        interno = getattr(r, "original_router", None)
        if interno is not None:
            ctx = getattr(r, "include_context", None)
            pref = prefixo + (getattr(ctx, "prefix", "") or "")
            yield from achatar(interno.routes, pref)
        else:
            yield prefixo, r


linhas = []
for pref, r in achatar(app.routes):
    metodos = ",".join(sorted(getattr(r, "methods", None) or [])) or "-"
    caminho = pref + (getattr(r, "path", None) or getattr(r, "path_format", "?"))
    fn = getattr(r, "endpoint", None)
    nome = getattr(fn, "__name__", type(r).__name__)
    eh_async = "async" if fn is not None and inspect.iscoroutinefunction(fn) else "sync"
    linhas.append(f"{metodos:<12} {caminho:<55} {nome:<45} {eh_async}")
print(f"# total={len(linhas)}")
for ln in sorted(linhas):
    print(ln)
