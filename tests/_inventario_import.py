"""Carrega os modulos do Inventario (pasta Inventario/) pelo caminho, sem depender de main/oracle_server.

Por que pelo caminho: existe outro arquivo com o mesmo nome (tests/inventario_rotas.py, o script que lista rotas), e um
`import inventario_rotas` pegaria o primeiro do sys.path. (A versao antiga, backend/inventario_rotas.py, foi removida.)
O oracle_server.py carrega do mesmo jeito (spec_from_file_location com o nome "inventario_portal_rotas").
"""
import importlib.util
import sys
from pathlib import Path

PASTA_INVENTARIO = Path(__file__).resolve().parent.parent / "Inventario"


def _carregar(nome: str, arquivo: str):
    if nome in sys.modules:
        return sys.modules[nome]
    if str(PASTA_INVENTARIO) not in sys.path:
        sys.path.append(str(PASTA_INVENTARIO))  # para o "from inventario_ajustes import ..." de dentro das rotas
    spec = importlib.util.spec_from_file_location(nome, PASTA_INVENTARIO / arquivo)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[nome] = mod
    spec.loader.exec_module(mod)
    return mod


def rotas():
    return _carregar("inventario_portal_rotas", "inventario_rotas.py")


def ajustes():
    return _carregar("inventario_portal_ajustes", "inventario_ajustes.py")
