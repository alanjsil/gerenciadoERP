"""Gera web/gerenciador/js/tipos/api.d.ts a partir do OpenAPI do FastAPI (nao abre conexao com o Oracle)."""
import json, sys, pathlib
raiz = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(raiz))
sys.path.insert(0, str(raiz / "backend"))  # main.py e demais rotas moram em backend/
import main  # registra as rotas em oracle_server.app
from oracle_server import app
destino = pathlib.Path(sys.argv[1])
destino.write_text(json.dumps(app.openapi(), ensure_ascii=False), encoding="utf-8")
print(len(app.openapi()["paths"]), "rotas")
