"""
Smoke/regressao para todo endpoint GET de oracle_server.py, batendo no Oracle
ao vivo (todos os endpoints testados aqui sao somente-leitura). Objetivo:
servir de rede de seguranca para a reorganizacao do arquivo - roda ANTES do
refactor (SNAPSHOT_PHASE=before, o default) pra gravar um "retrato" de cada
resposta, e de novo DEPOIS (SNAPSHOT_PHASE=after) pra comparar se a forma de
alguma resposta mudou.

POST /api/suprimentos/faltas-atualizar fica de fora de proposito: grava num
sistema externo (fora do Oracle), nao e' seguro disparar automaticamente.

Rodar com: pytest tests -q
"""
import json

import pytest

from tests._helpers import assert_columns_rows_count, assert_ok, salvar_snapshot

EMPRESA_ID = 1


def test_root(client):
    r = client.get("/")
    assert r.status_code == 200
    assert "text/html" in r.headers["content-type"]


def test_favicon(client):
    r = client.get("/favicon.png")
    assert r.status_code == 200


def test_ppcp_ordens_analise_planejador(client):
    dados = assert_ok(client.get(
        "/api/ppcp/ordens-analise-planejador",
        params={"empresa_id": EMPRESA_ID, "data_fim": "2030-12-31"},
    ))
    assert_columns_rows_count(dados)
    salvar_snapshot("ppcp_ordens_analise_planejador", dados)


def test_ppcp_ordem_demandas(client, amostra):
    if "num_ordem_aberta" not in amostra:
        pytest.skip("nenhuma ordem aberta encontrada para montar o teste")
    dados = assert_ok(client.get(
        "/api/ppcp/ordem-demandas",
        params={"empresa_id": EMPRESA_ID, "num_ordem": amostra["num_ordem_aberta"]},
    ))
    assert "cabecalho" in dados
    assert_columns_rows_count(dados)
    salvar_snapshot("ppcp_ordem_demandas", dados)


def test_ppcp_item_linhas_planejamento(client, amostra):
    if "cod_item_mps" not in amostra:
        pytest.skip("nenhum item com linha de planejamento (MPS) encontrado")
    dados = assert_ok(client.get(
        "/api/ppcp/item-linhas-planejamento",
        params={
            "empresa_id": EMPRESA_ID,
            "cod_item": amostra["cod_item_mps"],
            "tipos": "ORD,PDC,PDV_LIB,PDV_BLQ,DEM",
        },
    ))
    assert_columns_rows_count(dados)
    salvar_snapshot("ppcp_item_linhas_planejamento", dados)


def test_ppcp_mps(client):
    dados = assert_ok(client.get("/api/ppcp/mps", params={"empresa_id": EMPRESA_ID}))
    assert_columns_rows_count(dados)
    assert "COD_ITEM" in dados["columns"]
    salvar_snapshot("ppcp_mps", dados)


def test_ppcp_planejadores(client):
    dados = assert_ok(client.get("/api/ppcp/planejadores", params={"empresa_id": EMPRESA_ID}))
    assert "rows" in dados and isinstance(dados["rows"], list)
    salvar_snapshot("ppcp_planejadores", dados)


def test_estrutura_itens_sugestao(client, amostra):
    if "termo_busca_estrutura" not in amostra:
        pytest.skip("nenhum item com estrutura cadastrada encontrado")
    dados = assert_ok(client.get(
        "/api/estrutura/itens-sugestao",
        params={"empresa_id": EMPRESA_ID, "termo": amostra["termo_busca_estrutura"]},
    ))
    assert "itens" in dados and isinstance(dados["itens"], list)
    salvar_snapshot("estrutura_itens_sugestao", dados)


def test_estrutura_mascaras_item(client, amostra):
    cod_item = amostra.get("cod_item_com_estrutura") or amostra.get("cod_item_mps")
    if not cod_item:
        pytest.skip("nenhum cod_item de amostra disponivel")
    dados = assert_ok(client.get(
        "/api/estrutura/mascaras-item",
        params={"empresa_id": EMPRESA_ID, "cod_item": cod_item},
    ))
    assert "mascaras" in dados and isinstance(dados["mascaras"], list)
    salvar_snapshot("estrutura_mascaras_item", dados)


@pytest.mark.xfail(
    reason=(
        "Pre-existente ao refactor: o schema Oracle tem ~296 objetos INVALID "
        "(FOCCO3I.BR_MAN_ENG_ESTRUTURA, FOCCO3I.FOCCO3I_UTIL e outros na cadeia "
        "chamada por CLI_AUX_EP_PR) - precisa de DBMS_UTILITY.COMPILE_SCHEMA no "
        "banco, fora do escopo/acesso deste arquivo. Ver conversa de reorganizacao "
        "de 2026-09-17."
    ),
    strict=False,
)
def test_ppcp_posicao_estrutura(client, amostra):
    if "cod_item_com_estrutura" not in amostra:
        pytest.skip("nenhum item com estrutura cadastrada encontrado")
    dados = assert_ok(client.get(
        "/api/ppcp/posicao-estrutura",
        params={
            "empresa_id": EMPRESA_ID,
            "cod_item": amostra["cod_item_com_estrutura"],
            "quantidade": 1,
        },
    ))
    assert_columns_rows_count(dados)
    assert dados["columns"] == [
        "NUM_LLC", "COD_ITEM", "DESCRICAO", "MASCARA", "NECESSIDADE",
        "ESTOQUE", "OF", "OC", "SALDO", "TIPO_ITEM",
    ]
    salvar_snapshot("ppcp_posicao_estrutura", dados)


@pytest.mark.xfail(
    reason=(
        "Pre-existente ao refactor: mesma cadeia de objetos INVALID de "
        "test_ppcp_posicao_estrutura (ver acima)."
    ),
    strict=False,
)
def test_ppcp_posicao_itens(client, amostra):
    if "cod_item_com_estrutura" not in amostra:
        pytest.skip("nenhum item com estrutura cadastrada encontrado")
    itens = json.dumps([{"cod_item": amostra["cod_item_com_estrutura"], "quantidade": 1}])
    dados = assert_ok(client.get(
        "/api/ppcp/posicao-itens",
        params={"empresa_id": EMPRESA_ID, "itens": itens},
    ))
    assert_columns_rows_count(dados)
    salvar_snapshot("ppcp_posicao_itens", dados)


def test_fiscal_notas_entrada(client):
    dados = assert_ok(client.get("/api/fiscal/notas-entrada", params={"empresa_id": EMPRESA_ID}))
    assert_columns_rows_count(dados)
    salvar_snapshot("fiscal_notas_entrada", dados)


def test_ppcp_dados_planejamento(client):
    dados = assert_ok(client.get("/api/ppcp/dados-planejamento", params={"empresa_id": EMPRESA_ID}))
    assert_columns_rows_count(dados)
    salvar_snapshot("ppcp_dados_planejamento", dados)


def test_fiscal_notas_saida(client):
    dados = assert_ok(client.get("/api/fiscal/notas-saida", params={"empresa_id": EMPRESA_ID}))
    assert_columns_rows_count(dados)
    salvar_snapshot("fiscal_notas_saida", dados)


def test_fiscal_faturamento_mensal(client):
    dados = assert_ok(client.get("/api/fiscal/faturamento-mensal", params={"empresa_id": EMPRESA_ID}))
    assert "rows" in dados and isinstance(dados["rows"], list)
    salvar_snapshot("fiscal_faturamento_mensal", dados)


def test_fiscal_faturamento_resumo_mes(client):
    dados = assert_ok(client.get("/api/fiscal/faturamento-resumo-mes", params={"empresa_id": EMPRESA_ID}))
    for chave in ("dt_ini", "dt_fim", "produtos", "impostos", "ipi", "icms", "frete", "outras_despesas", "total"):
        assert chave in dados
    salvar_snapshot("fiscal_faturamento_resumo_mes", dados)


def test_fiscal_faturamento_por_produto(client):
    dados = assert_ok(client.get("/api/fiscal/faturamento-por-produto", params={"empresa_id": EMPRESA_ID}))
    assert "columns" in dados and "rows" in dados
    salvar_snapshot("fiscal_faturamento_por_produto", dados)


def test_fiscal_faturamento_por_produto_order_by_invalido(client):
    r = client.get(
        "/api/fiscal/faturamento-por-produto",
        params={"empresa_id": EMPRESA_ID, "order_by": "invalido"},
    )
    assert r.status_code == 400


def test_fiscal_faturamento_por_mascara(client):
    dados = assert_ok(client.get("/api/fiscal/faturamento-por-mascara", params={"empresa_id": EMPRESA_ID}))
    assert "columns" in dados and "rows" in dados
    salvar_snapshot("fiscal_faturamento_por_mascara", dados)


def test_fiscal_faturamento_detalhado(client):
    dados = assert_ok(client.get("/api/fiscal/faturamento-detalhado", params={"empresa_id": EMPRESA_ID}))
    assert "columns" in dados and "rows" in dados
    salvar_snapshot("fiscal_faturamento_detalhado", dados)


def test_perfil_item_planos(client):
    dados = assert_ok(client.get("/api/perfil-item/planos", params={"empresa_id": EMPRESA_ID}))
    assert_columns_rows_count(dados)
    salvar_snapshot("perfil_item_planos", dados)


def test_perfil_item_listar(client, amostra):
    if "plano_id" not in amostra:
        pytest.skip("nenhum plano de MRP encontrado")
    dados = assert_ok(client.get(
        "/api/perfil-item/listar",
        params={"empresa_id": EMPRESA_ID, "plano": amostra["plano_id"]},
    ))
    assert_columns_rows_count(dados)
    salvar_snapshot("perfil_item_listar", dados)


def test_perfil_item_detalhe(client, amostra):
    if "itempr_id_perfil" not in amostra:
        pytest.skip("nenhum item de perfil (plano + item) encontrado")
    dados = assert_ok(client.get(
        "/api/perfil-item/detalhe",
        params={
            "empresa_id": EMPRESA_ID,
            "itempr_id": amostra["itempr_id_perfil"],
            "plano": amostra["plano_id"],
            "tmasc_item_id": amostra["tmasc_item_id_perfil"],
        },
    ))
    for chave in ("parametros", "dados", "resumo", "estoque"):
        assert chave in dados and "columns" in dados[chave]
    salvar_snapshot("perfil_item_detalhe", dados)


def test_estoque_saldo(client):
    dados = assert_ok(client.get("/api/estoque/saldo", params={"empresa_id": EMPRESA_ID}))
    assert_columns_rows_count(dados)
    salvar_snapshot("estoque_saldo", dados)


def test_pedidos_venda_listar(client):
    dados = assert_ok(client.get("/api/pedidos-venda/listar", params={"empresa_id": EMPRESA_ID}))
    assert "pedidos" in dados and isinstance(dados["pedidos"], list)
    assert dados["count"] == len(dados["pedidos"])
    salvar_snapshot("pedidos_venda_listar", dados)


def test_suprimentos_faltas_listar(client):
    r = client.get("/api/suprimentos/faltas-listar", params={"empresa_id": EMPRESA_ID})
    if r.status_code == 502:
        pytest.skip("Lista de Faltas (sistema externo) inacessivel a partir deste ambiente")
    dados = assert_ok(r)
    assert_columns_rows_count(dados)
    salvar_snapshot("suprimentos_faltas_listar", dados)


def test_pedidos_compra_listar(client):
    dados = assert_ok(client.get("/api/pedidos-compra/listar", params={"empresa_id": EMPRESA_ID}))
    assert "pedidos" in dados and isinstance(dados["pedidos"], list)
    assert dados["count"] == len(dados["pedidos"])
    salvar_snapshot("pedidos_compra_listar", dados)


def test_ordens_producao_listar(client):
    dados = assert_ok(client.get("/api/ordens-producao/listar", params={"empresa_id": EMPRESA_ID}))
    assert "ordens" in dados and isinstance(dados["ordens"], list)
    assert dados["count"] == len(dados["ordens"])
    salvar_snapshot("ordens_producao_listar", dados)


def test_ordens_producao_detalhe(client, amostra):
    if "num_ordem_aberta" not in amostra:
        pytest.skip("nenhuma ordem aberta encontrada para montar o teste")
    dados = assert_ok(client.get(
        "/api/ordens-producao/detalhe",
        params={"empresa_id": EMPRESA_ID, "num_ordem": amostra["num_ordem_aberta"]},
    ))
    assert "ordem" in dados
    salvar_snapshot("ordens_producao_detalhe", dados)


def test_carga_maquina_ordens(client):
    dados = assert_ok(client.get("/api/carga-maquina/ordens", params={"empresa_id": EMPRESA_ID}))
    assert "ordens" in dados and isinstance(dados["ordens"], list)
    assert dados["count"] == len(dados["ordens"])
    salvar_snapshot("carga_maquina_ordens", dados)


def test_carga_maquina_config(client):
    # So' o GET: e' leitura pura (nao bate no Oracle, le config.json em disco).
    # O PUT fica de fora de proposito, como o POST de faltas-atualizar - rodar
    # a suite gravaria dado de teste por cima da config real compartilhada
    # que o time usa na Carga Maquina/Plano-Alvo.
    dados = assert_ok(client.get("/api/carga-maquina/config"))
    assert isinstance(dados, dict)


def test_estrutura_listar(client):
    dados = assert_ok(client.get("/api/estrutura/listar", params={"empresa_id": EMPRESA_ID}))
    assert "produtos" in dados and isinstance(dados["produtos"], list)
    assert dados["count"] == len(dados["produtos"])
    salvar_snapshot("estrutura_listar", dados)


def test_roteiros_listar(client):
    dados = assert_ok(client.get("/api/roteiros/listar", params={"empresa_id": EMPRESA_ID}))
    assert "roteiros" in dados and isinstance(dados["roteiros"], list)
    assert dados["count"] == len(dados["roteiros"])
    salvar_snapshot("roteiros_listar", dados)


@pytest.mark.xfail(
    reason=(
        "Pre-existente: mesma cadeia de objetos INVALID de test_ppcp_posicao_estrutura "
        "(_montar_estrutura_via_ep -> CLI_AUX_EP_PR -> FOCCO3I.BR_MAN_ENG_ESTRUTURA -> "
        "FOCCO3I.FOCCO3I_UTIL) - ver acima."
    ),
    strict=False,
)
def test_plano_alvo_dados(client, amostra):
    if "cod_item_com_estrutura" not in amostra:
        pytest.skip("nenhum item com estrutura cadastrada encontrado")
    itens = json.dumps([{"cod_item": amostra["cod_item_com_estrutura"]}])
    dados = assert_ok(client.get(
        "/api/plano-alvo/dados",
        params={"empresa_id": EMPRESA_ID, "itens": itens},
    ))
    assert "raizes" in dados and isinstance(dados["raizes"], list)
    assert dados["count"] == len(dados["raizes"])
    assert "naoEncontrados" in dados
    if dados["raizes"]:
        raiz = dados["raizes"][0]
        assert set(["chave", "codItem", "itemId", "itemprId", "tmascItemId", "descricao", "roteiro", "arvore"]) <= set(raiz.keys())
        assert isinstance(raiz["roteiro"], list)
        assert set(["nos", "arestas"]) <= set(raiz["arvore"].keys())
    salvar_snapshot("plano_alvo_dados", dados)


def test_plano_alvo_dados_item_invalido(client):
    itens = json.dumps([{"cod_item": "XPTO-INEXISTENTE-9999"}])
    resp = client.get("/api/plano-alvo/dados", params={"empresa_id": EMPRESA_ID, "itens": itens})
    assert resp.status_code == 404
