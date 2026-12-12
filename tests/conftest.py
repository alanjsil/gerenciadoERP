import sys
from datetime import date, timedelta
from pathlib import Path

import pytest
from starlette.testclient import TestClient

_RAIZ = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_RAIZ))
sys.path.insert(0, str(_RAIZ / "backend"))
import importlib  # noqa: E402

importlib.import_module("main")  # registra as rotas em oracle_server.app
from oracle_server import app  # noqa: E402

EMPRESA_ID = 1


@pytest.fixture(autouse=True)
def _permissao_focco_liberada(monkeypatch):
    """As rotas que gravam conferem a permissao do usuario no cadastro do ERP (login_focco.exigir_permissao). Nos testes
    com sessao simulada isso bateria no banco (e falharia em 503); aqui a consulta devolve "tela liberada". Os testes de
    permissao (test_login_focco.py) sobrescrevem `_consultar_permissao` com o proprio monkeypatch."""
    import login_focco
    monkeypatch.setattr(login_focco, "_consultar_permissao", lambda obter, usu_id, prog: [("G", 0, 0)])
    monkeypatch.setattr(login_focco, "_obter_conexao", lambda: None)


@pytest.fixture(scope="session")
def client():
    with TestClient(app, base_url="http://testserver") as c:
        yield c


@pytest.fixture(scope="session")
def amostra(client):
    """
    Descobre valores REAIS (cod_item, num_ordem, plano...) chamando os
    proprios endpoints de listagem, em vez de fixar IDs manualmente - isso
    aqui bate no ERP ao vivo, entao qualquer ID fixado a mao ficaria
    obsoleto sozinho conforme ordens fecham/estoque muda. Cada chave e'
    populada de forma best-effort; testes que dependem de uma chave ausente
    fazem pytest.skip (ver tests/test_endpoints.py).
    """
    dados = {}

    r = client.get("/api/estrutura/listar", params={"empresa_id": EMPRESA_ID})
    if r.status_code == 200:
        produtos = r.json().get("produtos") or []
        if produtos:
            dados["cod_item_com_estrutura"] = produtos[0]["codigo"]
            dados["termo_busca_estrutura"] = produtos[0]["codigo"][:3]

    r = client.get("/api/ppcp/mps", params={"empresa_id": EMPRESA_ID})
    if r.status_code == 200:
        corpo = r.json()
        cols, rows = corpo.get("columns") or [], corpo.get("rows") or []
        if rows and "COD_ITEM" in cols:
            dados["cod_item_mps"] = rows[0][cols.index("COD_ITEM")]

    r = client.get("/api/ordens-producao/listar", params={"empresa_id": EMPRESA_ID})
    if r.status_code == 200:
        ordens = r.json().get("ordens") or []
        if ordens:
            dados["num_ordem_aberta"] = ordens[0]["numOrdem"]

    r = client.get("/api/perfil-item/planos", params={"empresa_id": EMPRESA_ID})
    if r.status_code == 200:
        corpo = r.json()
        cols, rows = corpo.get("columns") or [], corpo.get("rows") or []
        if rows and "ID" in cols:
            dados["plano_id"] = rows[0][cols.index("ID")]

    if "plano_id" in dados:
        r = client.get(
            "/api/perfil-item/listar",
            params={"empresa_id": EMPRESA_ID, "plano": dados["plano_id"]},
        )
        if r.status_code == 200:
            corpo = r.json()
            cols, rows = corpo.get("columns") or [], corpo.get("rows") or []
            if rows and "ITEMPR_ID" in cols:
                dados["itempr_id_perfil"] = rows[0][cols.index("ITEMPR_ID")]
                dados["tmasc_item_id_perfil"] = rows[0][cols.index("TMASC_ITEM_ID")] or 0

    # Analise de Estoque / Extrato de Item: um item com saldo ou compra numa janela
    # curta (7 dias, a consulta pesada com 365 d fica de fora da fixture). Prefere
    # item sem mascara (masc 0) porque o teste de saldo contra TESTQ so vale pra ele.
    r = client.get("/api/estoque-analise/config", params={"empresa_id": EMPRESA_ID})
    if r.status_code == 200 and r.json().get("dt_fim"):
        dt_fim = r.json()["dt_fim"]
        dados["est_dt_fim"] = dt_fim
        dados["est_dt_ini"] = (date.fromisoformat(dt_fim) - timedelta(days=7)).isoformat()
        r = client.get(
            "/api/estoque-analise/itens",
            params={"empresa_id": EMPRESA_ID, "dt_ini": dados["est_dt_ini"], "dt_fim": dt_fim, "max": 200},
        )
        if r.status_code == 200:
            corpo = r.json()
            cols, rows = corpo.get("columns") or [], corpo.get("rows") or []
            if rows:
                lin = next((x for x in rows if x[cols.index("MASC_ID")] == 0), rows[0])
                dados["itestq_id"] = lin[cols.index("ID")]
                dados["itestq_masc"] = lin[cols.index("MASC_ID")]
                dados["cod_item_extrato"] = lin[cols.index("COD_ITEM")]

    r = client.get("/api/estoque/almoxarifados", params={"empresa_id": EMPRESA_ID})
    if r.status_code == 200 and r.json().get("almoxarifados"):
        dados["almox_id"] = r.json()["almoxarifados"][0]["id"]

    return dados
