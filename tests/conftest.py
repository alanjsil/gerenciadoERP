import sys
from pathlib import Path

import pytest
from starlette.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from oracle_server import app  # noqa: E402

EMPRESA_ID = 1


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

    return dados
