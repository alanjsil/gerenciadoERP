# Contratos de resposta das rotas, SO para a documentacao OpenAPI (e, a partir dela, os tipos do front).
#
# Nao e' response_model: nada aqui valida, filtra ou reserializa a resposta em tempo de execucao, entao
# nao ha risco de uma rota passar a devolver 500 nem custo extra em respostas grandes. Serve para o
# `npm run gerar:tipos-api` (web/gerenciador/js/tipos/api.d.ts) enxergar o formato {columns, rows, count}.
# Modulo independente: nao importa oracle_server nem main (ver CLAUDE.md, "nenhum arquivo de rotas...").
from typing import Any

from pydantic import BaseModel, ConfigDict


class ColunasLinhas(BaseModel):
    """Contrato comum das rotas de relatorio: nomes das colunas + linhas posicionais.

    `count` falta em poucas rotas (faturamento-por-produto/mascara/detalhado) e `extra` e' permitido
    porque varias acrescentam chaves (cabecalho, total, dt_ini, dt_fim, gerado_em...).
    """

    model_config = ConfigDict(extra="allow")

    columns: list[str]
    rows: list[Any]
    count: int | None = None


# Rotas GET cujo `return` e' {"columns", "rows", ...}. Conferido a mao em main.py em 2026-12-07.
# Rota nova com esse formato: acrescente o caminho aqui (tests/test_contratos_api.py checa que ele existe).
ROTAS_COLUNAS_LINHAS = frozenset({
    "/api/ppcp/mps",
    "/api/ppcp/item-linhas-planejamento",
    "/api/ppcp/ordens-analise-planejador",
    "/api/ppcp/ordem-demandas",
    "/api/ppcp/dados-planejamento",
    "/api/fiscal/notas-entrada",
    "/api/fiscal/notas-saida",
    "/api/fiscal/faturamento-por-produto",
    "/api/fiscal/faturamento-por-mascara",
    "/api/fiscal/faturamento-detalhado",
    "/api/perfil-item/planos",
    "/api/perfil-item/listar",
    "/api/estoque/extrato-item",
    "/api/estoque/saldo",
    "/api/estoque-analise/resumo",
    "/api/estoque-analise/grupos",
    "/api/estoque-analise/itens",
    "/api/estoque-analise/compras-mensal",
    "/api/estoque-analise/compras-mes",
    "/api/estoque-analise/faturado-mes",
    "/api/estoque-analise/faturado-mensal",
})


def aplicar(app) -> None:
    """Troca `app.openapi` por uma versao que declara ColunasLinhas como resposta 200 das rotas acima."""
    original = app.openapi

    def openapi_com_contratos():
        if app.openapi_schema:
            return app.openapi_schema
        esquema = original()
        componentes = esquema.setdefault("components", {}).setdefault("schemas", {})
        componentes["ColunasLinhas"] = ColunasLinhas.model_json_schema(mode="serialization")
        for caminho in ROTAS_COLUNAS_LINHAS:
            get = esquema.get("paths", {}).get(caminho, {}).get("get")
            if not get:
                continue
            ok = get.setdefault("responses", {}).setdefault("200", {"description": "Successful Response"})
            ok["content"] = {"application/json": {"schema": {"$ref": "#/components/schemas/ColunasLinhas"}}}
        return esquema

    app.openapi = openapi_com_contratos
