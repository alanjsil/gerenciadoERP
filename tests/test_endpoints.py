"""
Smoke/regressao para todo endpoint GET de oracle_server.py, batendo no Oracle
ao vivo (todos os endpoints testados aqui sao somente-leitura). Objetivo:
servir de rede de seguranca para a reorganizacao do arquivo - roda ANTES do
refactor (SNAPSHOT_PHASE=before, o default) pra gravar um "retrato" de cada
resposta, e de novo DEPOIS (SNAPSHOT_PHASE=after) pra comparar se a forma de
alguma resposta mudou.

Rotas de escrita (PUT/POST) ficam de fora de proposito: nao e' seguro disparar
automaticamente.

Rodar com: pytest tests -q
"""
import json
import pytest
from main import SENHA_FATURAMENTO_MENSAL as SENHA
from tests._helpers import assert_columns_rows_count, assert_ok, salvar_snapshot

EMPRESA_ID = 1

def test_root(client):
    r = client.get("/")
    assert r.status_code == 200
    assert "text/html" in r.headers["content-type"]

def test_favicon(client):
    r = client.get("/favicon.png")
    assert r.status_code == 200

def test_erp_ultimo_dado(client):
    dados = assert_ok(client.get("/api/erp/ultimo-dado", params={"empresa_id": EMPRESA_ID}))
    assert set(dados) == {"ultimoDado", "diasSemDado", "alerta", "limiteDias"}
    assert dados["ultimoDado"] is not None
    assert dados["diasSemDado"] >= 0
    assert dados["alerta"] == (dados["diasSemDado"] > dados["limiteDias"])
    salvar_snapshot("erp_ultimo_dado", dados)

def test_ppcp_ordens_analise_planejador(client):
    dados = assert_ok(client.get(
        "/api/ppcp/ordens-analise-planejador",
        params={"empresa_id": EMPRESA_ID, "data_fim": "2030-12-31"},
    ))
    assert_columns_rows_count(dados)
    salvar_snapshot("ppcp_ordens_analise_planejador", dados)

def test_ppcp_analise_ordens(client):
    # janela curta (30 dias) para nao varrer todas as ordens abertas
    from datetime import date, timedelta
    fim = (date.today() + timedelta(days=30)).isoformat()
    dados = assert_ok(client.get("/api/ppcp/analise-ordens", params={"empresa_id": EMPRESA_ID, "data_fim": fim}))
    assert set(dados) == {"ordens", "count", "dataFim"}
    assert dados["count"] == len(dados["ordens"])
    ids = [o["id"] for o in dados["ordens"]]
    assert len(ids) == len(set(ids))  # sem ordem duplicada
    for o in dados["ordens"][:50]:
        assert o["sitF"] in (0, 1, 2, 3) and o["sitC"] in (0, 1, 2, 3)
        assert o["demPend"] == o["demEstoque"] + o["demOf"] + o["demFalta"]
    salvar_snapshot("ppcp_analise_ordens", {"count": dados["count"], "primeira": (dados["ordens"] or [{}])[0]})

def test_ppcp_analise_ordens_parametro_invalido(client):
    assert client.get("/api/ppcp/analise-ordens", params={"data_fim": "31/12/2030"}).status_code == 400
    assert client.get("/api/ppcp/analise-ordens", params={"impressa": "X"}).status_code == 400
    assert client.get("/api/ppcp/analise-ordens", params={"ordens": "12;abc"}).status_code == 400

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
        "NUM_NIVEL", "ID_LINHA", "ID_PAI",
    ]
    # arvore: ID_LINHA = posicao da linha; ID_PAI aponta para uma linha anterior (None na raiz)
    i_id, i_pai = dados["columns"].index("ID_LINHA"), dados["columns"].index("ID_PAI")
    for pos, linha in enumerate(dados["rows"]):
        assert linha[i_id] == pos
        assert linha[i_pai] is None or linha[i_pai] < pos
    salvar_snapshot("ppcp_posicao_estrutura", dados)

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
    dados = assert_ok(client.get(
        "/api/fiscal/faturamento-mensal",
        params={"empresa_id": EMPRESA_ID},
        headers={"X-Senha-Faturamento": "197312"},
    ))
    assert "rows" in dados and isinstance(dados["rows"], list)
    salvar_snapshot("fiscal_faturamento_mensal", dados)

def test_fiscal_faturamento_resumo_mes(client):
    dados = assert_ok(client.get(
        "/api/fiscal/faturamento-resumo-mes",
        params={"empresa_id": EMPRESA_ID},
        headers={"X-Senha-Faturamento": SENHA},
    ))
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

def test_pedidos_compra_listar(client):
    dados = assert_ok(client.get("/api/pedidos-compra/listar", params={"empresa_id": EMPRESA_ID}))
    assert "pedidos" in dados and isinstance(dados["pedidos"], list)
    assert dados["count"] == len(dados["pedidos"])
    # vinculo com ordem de terceiro (industrializacao): campo sempre presente no item
    # (None quando nao ha vinculo ou quando falta o grant de TORDENS_TERC)
    assert isinstance(dados["vinculoTerceiro"], bool)
    for ped in dados["pedidos"]:
        for it in ped["itens"]:
            assert "ordemTerceiro" in it
            # conversao de unidade (pedido x estoque): qtdeEstq None quando o ERP nao preencheu
            assert "qtdeEstq" in it and "unidadeEstq" in it
            if it["ordemTerceiro"]:
                assert {"numOrdem", "ofNum", "ofTipo", "ofCodItem", "ofAberta"} <= set(it["ordemTerceiro"])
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
    assert isinstance(dados["ordem"]["terceiros"], list)
    for t in dados["ordem"]["terceiros"]:
        assert {"numOrdem", "qtde", "seq", "descOperacao", "pedidos"} <= set(t)
    salvar_snapshot("ordens_producao_detalhe", dados)

def test_carga_maquina_ordens(client):
    dados = assert_ok(client.get(
        "/api/carga-maquina/ordens",
        params={"empresa_id": EMPRESA_ID},
        headers={"X-Senha-Faturamento": SENHA},
    ))
    assert "ordens" in dados and isinstance(dados["ordens"], list)
    assert dados["count"] == len(dados["ordens"])
    salvar_snapshot("carga_maquina_ordens", dados)

def test_carga_maquina_config(client):
    # So' o GET: e' leitura pura (nao bate no Oracle, le config.json em disco).
    # O PUT fica de fora de proposito, como as demais rotas de escrita - rodar
    # a suite gravaria dado de teste por cima da config real compartilhada
    # que o time usa na Carga Maquina.
    dados = assert_ok(client.get("/api/carga-maquina/config"))
    assert isinstance(dados, dict)

def test_estrutura_listar(client):
    dados = assert_ok(client.get("/api/estrutura/listar", params={"empresa_id": EMPRESA_ID}))
    assert "produtos" in dados and isinstance(dados["produtos"], list)
    assert dados["count"] == len(dados["produtos"])
    assert "regrasMascara" in dados
    # campos internos (_vinculoId etc.) nao podem vazar para o cliente
    for p in dados["produtos"]:
        for c in p["componentes"]:
            assert not any(k.startswith("_") for k in c), c
    salvar_snapshot("estrutura_listar", dados)

def test_estrutura_listar_respeita_regra_de_mascara(client):
    # Regressao do bug de 2026-10-22: o 30.010.2108 (canhao com giro) aparecia em
    # todas as mascaras da MP60MAXX. Pela regra do ERP (TEST_CONF_VAR) ele so entra
    # nas mascaras "CANHAO COM GIRO", e o 30.010.1426 so nas "CANHAO NORMAL".
    dados = assert_ok(client.get("/api/estrutura/listar", params={"empresa_id": EMPRESA_ID}))
    if not dados.get("regrasMascara"):
        pytest.skip("usuario do app sem SELECT nas tabelas de regra (TEST_CONF_VAR etc.)")
    variantes = [p for p in dados["produtos"] if p["codigo"] == "MP60MAXX" and p["mascara"]]
    if not variantes:
        pytest.skip("MP60MAXX sem mascaras ativas nesta base")
    for p in variantes:
        codigos = {c["codigo"] for c in p["componentes"]}
        if "COM GIRO" in p["mascara"]:
            assert "30.010.2108" in codigos, p["mascara"]
        elif "CANHAO NORMAL" in p["mascara"]:
            assert "30.010.2108" not in codigos, p["mascara"]

def test_avaliar_regras_vinculo_e_ou_sequencial():
    # Offline: a CONDICAO de cada regra a liga as anteriores (a da 1a nao conta) e a
    # quantidade e a da primeira regra que casou - mesmo resultado da funcao do ERP
    # MAN_PLA_SELECIONA_FILHOS_ITEM (caso real: MP130 -> 40.020.0417).
    from main import _avaliar_regras_vinculo

    def regra(ordem, cond, tcarac, tvars, qtde):
        return {"ordem": ordem, "id": ordem, "condicao": cond, "tcarac": tcarac,
                "tvars": set(tvars), "qtde": qtde}

    regras = [regra(10, "E", 1, [10], 1), regra(20, "O", 2, [20], 2), regra(30, "O", 2, [21], 3)]
    assert _avaliar_regras_vinculo(regras, {1: {11}, 2: {21}}) == (True, 3)
    assert _avaliar_regras_vinculo(regras, {1: {10}, 2: {99}}) == (True, 1)
    assert _avaliar_regras_vinculo(regras, {1: {11}, 2: {99}}) == (False, None)
    assert _avaliar_regras_vinculo([regra(10, "E", 1, [10], 5)], {}) == (False, None)

def test_roteiros_listar(client):
    dados = assert_ok(client.get("/api/roteiros/listar", params={"empresa_id": EMPRESA_ID}))
    assert "roteiros" in dados and isinstance(dados["roteiros"], list)
    assert dados["count"] == len(dados["roteiros"])
    salvar_snapshot("roteiros_listar", dados)

def test_calendario_maquinas_dados(client):
    # So leitura: o POST /gerar fica de fora porque grava em data/ (mesma regra das
    # demais rotas de escrita). Sem gravacao ainda, a rota devolve null.
    dados = assert_ok(client.get("/api/calendario-maquinas/dados", params={"empresa_id": EMPRESA_ID}))
    if dados is None:
        pytest.skip("Calendario de Maquinas ainda sem ordens gravadas.")
    assert isinstance(dados["ordens"], list) and isinstance(dados["producao"], list)
    for o in dados["ordens"]:
        assert {"id", "numOrdem", "codItem", "qtdePendenteGravacao", "dtEmissao", "gravadoEm"} <= o.keys()
    salvar_snapshot("calendario_maquinas_dados", dados)

def test_calendario_maquinas_itens(client):
    dados = assert_ok(client.get("/api/calendario-maquinas/itens", params={"empresa_id": EMPRESA_ID}))
    assert isinstance(dados["itens"], list)
    for i in dados["itens"]:
        assert {"cod", "descricao"} <= i.keys()
    salvar_snapshot("calendario_maquinas_itens", dados)

def test_calendario_maquinas_escrita_exige_senha(client):
    # Sem senha nada e gravado: 401 antes de tocar no disco.
    r = client.put("/api/calendario-maquinas/itens", params={"empresa_id": EMPRESA_ID}, json={"itens": []})
    assert r.status_code == 401
    r = client.post("/api/calendario-maquinas/gerar", params={"empresa_id": EMPRESA_ID})
    assert r.status_code == 401
