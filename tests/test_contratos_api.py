"""Contratos de resposta (contratos_api.py): so documentacao OpenAPI, nada em runtime. Offline."""
import contratos_api
import main  # noqa: F401  (registra as rotas e aplica os contratos)
from oracle_server import app


def _esquema():
    app.openapi_schema = None  # forca a regeracao com a versao que declara os contratos
    return app.openapi()


def test_todas_as_rotas_listadas_existem():
    caminhos = _esquema()["paths"]
    faltando = sorted(c for c in contratos_api.ROTAS_COLUNAS_LINHAS if c not in caminhos or "get" not in caminhos[c])
    assert not faltando, f"rotas em ROTAS_COLUNAS_LINHAS que nao existem mais: {faltando}"


def test_resposta_200_aponta_para_colunas_linhas():
    esq = _esquema()
    for caminho in contratos_api.ROTAS_COLUNAS_LINHAS:
        ref = esq["paths"][caminho]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
        assert ref == {"$ref": "#/components/schemas/ColunasLinhas"}, caminho
    schema = esq["components"]["schemas"]["ColunasLinhas"]
    assert set(schema["required"]) == {"columns", "rows"}


def test_nao_virou_response_model():
    # Garante que nenhuma rota passou a validar/filtrar a resposta em runtime por causa deste modulo.
    for r in app.routes:
        if getattr(r, "path", None) in contratos_api.ROTAS_COLUNAS_LINHAS:
            assert getattr(r, "response_model", None) is None, r.path
