"""
Testes da Analise de Estoque (/api/estoque-analise/*).

Duas partes:
  1. Offline - funcoes puras (_est_*) e a logica do cache, sem tocar no Oracle
     (a consulta pesada e' trocada por um dublê via monkeypatch).
  2. Ao vivo - as 9 rotas contra o Oracle, SEMPRE com janela de 7 dias: a janela
     padrao de 365 d varre o razao de custos inteiro (minutos). Medir o tempo da
     janela cheia e' a pendencia 9.3 de "Ações pendentes.md", nao um teste.

Doc de origem: Claude outputs/funcao-relatorio-analise-estoque.md
"""
from datetime import date, timedelta

import pytest
from fastapi import HTTPException

import oracle_server as srv
from tests._helpers import assert_columns_rows_count, assert_ok, salvar_snapshot

EMPRESA_ID = 1
URL = "/api/estoque-analise"


# =========================================================================
# 1. Offline: funcoes puras
# =========================================================================

def _item(**kw):
    """Item bruto (saida de _est_buscar_itens_brutos) com tudo zerado, sobrescrito por kw."""
    base = dict(cat="MP", grp="40.010.001", grp_desc="Grupo", cod_item="40.010.0001", dsc="Item", itestq_id=1,
                masc=0, mascara=None, q0=0.0, v0=0.0, q1=0.0, v1=0.0, q900=0.0, qbuy=0.0, vbuy=0.0, qcons=0.0,
                vcons=0.0, qven=0.0, vven=0.0, last_exit=None, last_exit0=None, last_buy=None,
                vaval90=0.0, vevit90=0.0, vaval180=0.0, vevit180=0.0)
    base.update(kw)
    return base


D0, D1 = date(2026, 1, 1), date(2026, 7, 1)  # 181 dias ~ 5,95 meses


@pytest.mark.parametrize("cod,esperado", [
    ("10.001.001", "PA"), ("30.010.001", "PE"), ("40.010.001", "MP"), ("40.020.001", "MD"),
    ("40.040.001", "EMB"), ("40.050.001", "CONS"), ("40.070.001", "CONS"), ("80.001.001", "CONS"),
    ("40.030.001", "OUT"), ("99.001", "OUT"), ("-", "OUT"), (None, "OUT"), ("", "OUT"),
])
def test_cat_py(cod, esperado):
    assert srv._est_cat_py(cod) == esperado


def test_cat_py_e_cat_sql_usam_as_mesmas_faixas():
    # Os dois devem ter as mesmas 7 classes e os mesmos prefixos - se um mudar sem o outro, os numeros divergem.
    sql = srv._est_cat_sql("x")
    for prefixo in ("10.", "30.", "40.010.", "40.020.", "40.040.", "40.050.", "40.070.", "80."):
        assert f"'{prefixo}%'" in sql
    for cat in srv.EST_COD_CATS:
        assert f"'{cat}'" in sql


@pytest.mark.parametrize("dias,faixa", [
    (None, "E_nunca"), (0, "A_0-90"), (90, "A_0-90"), (91, "B_91-180"), (180, "B_91-180"),
    (181, "C_181-365"), (365, "C_181-365"), (366, "D_+365"),
])
def test_faixa(dias, faixa):
    assert srv._est_faixa(dias) == faixa


def test_mes_inicio():
    assert srv._est_mes_inicio(date(2026, 3, 15)) == date(2026, 3, 1)
    assert srv._est_mes_inicio(date(2026, 3, 15), -2) == date(2026, 1, 1)
    assert srv._est_mes_inicio(date(2026, 1, 31), -1) == date(2025, 12, 1)
    assert srv._est_mes_inicio(date(2026, 12, 5), 1) == date(2027, 1, 1)
    assert srv._est_mes_inicio(date(2026, 10, 19), -35) == date(2023, 11, 1)


def test_parse_data():
    padrao = date(2000, 1, 1)
    assert srv._est_parse_data("", padrao) == padrao
    assert srv._est_parse_data(None, padrao) == padrao
    assert srv._est_parse_data("2026-10-19", padrao) == date(2026, 10, 19)
    assert srv._est_parse_data("2026-10-19T12:00:00", padrao) == date(2026, 10, 19)  # corta em 10 chars
    for ruim in ("19/10/2026", "2026-13-01", "abc"):
        with pytest.raises(HTTPException) as e:
            srv._est_parse_data(ruim, padrao)
        assert e.value.status_code == 400


def test_parse_mes():
    assert srv._est_parse_mes("2026-10") == (date(2026, 10, 1), date(2026, 11, 1))
    assert srv._est_parse_mes("2026-12") == (date(2026, 12, 1), date(2027, 1, 1))
    for ruim in ("", None, "2026-13", "2026-00", "2026-1", "26-10", "2026-10-01", "abcd-ef"):
        with pytest.raises(HTTPException) as e:
            srv._est_parse_mes(ruim)
        assert e.value.status_code == 400


def test_cats_param():
    assert srv._est_cats_param("") == []
    assert srv._est_cats_param(None) == []
    assert srv._est_cats_param("mp, md ,") == ["MP", "MD"]
    with pytest.raises(HTTPException) as e:
        srv._est_cats_param("MP,XYZ")
    assert e.value.status_code == 400 and "XYZ" in e.value.detail


# ---- _est_enriquecer: as regras de negocio ----

def test_enriquecer_item_parado():
    # Saldo, ultima saida ha 200 dias (> limite 180) -> parado, e parado nao conta como excesso de giro.
    it = _item(q1=10, v1=100, last_exit=D1 - timedelta(days=200))
    e = srv._est_enriquecer([it], D0, D1, cobertura=3, limite=180)[0]
    assert e["parado"] is True
    assert e["parado_v"] == 100
    assert e["dias"] == 200
    assert e["exc_giro"] == 0.0
    assert e["faixa1"] == "C_181-365"


def test_enriquecer_item_sem_saida_nunca_e_parado_com_saldo():
    e = srv._est_enriquecer([_item(q1=5, v1=50)], D0, D1, 3, 180)[0]
    assert e["parado"] is True and e["dias"] is None and e["faixa1"] == "E_nunca"
    assert e["cobertura"] == 999.0  # saldo sem consumo: cobertura "infinita"


def test_enriquecer_limite_e_inclusivo_no_valor_do_limite():
    # parado = dias > limite (estrito): exatamente 180 dias nao e parado.
    it = _item(q1=1, v1=10, last_exit=D1 - timedelta(days=180))
    assert srv._est_enriquecer([it], D0, D1, 3, 180)[0]["parado"] is False
    it = _item(q1=1, v1=10, last_exit=D1 - timedelta(days=181))
    assert srv._est_enriquecer([it], D0, D1, 3, 180)[0]["parado"] is True


def test_enriquecer_excesso_acima_da_cobertura():
    # Saidas de 60 un na janela de ~5,95 meses => ~10,08 un/mes; cobertura 3 => mantem ~30,25; saldo 100 => excesso.
    it = _item(q1=100, v1=1000, qcons=60, vcons=600, last_exit=D1 - timedelta(days=5))
    e = srv._est_enriquecer([it], D0, D1, cobertura=3, limite=180)[0]
    meses = (D1 - D0).days / 30.4375
    saida_m = 60 / meses
    assert e["saida_m"] == pytest.approx(saida_m)
    assert e["parado"] is False
    exc_q = 100 - saida_m * 3
    assert e["exc_v"] == pytest.approx(exc_q * 10.0)  # custo unitario 1000/100
    assert e["exc_giro"] == e["exc_v"]
    assert e["cobertura"] == pytest.approx(100 / saida_m)


def test_enriquecer_sem_excesso_quando_saldo_cabe_na_cobertura():
    it = _item(q1=10, v1=100, qcons=600, vcons=6000, last_exit=D1 - timedelta(days=1))
    e = srv._est_enriquecer([it], D0, D1, 3, 180)[0]
    assert e["exc_v"] == 0.0


def test_enriquecer_saldo_negativo_ou_zero_nao_gera_parado_nem_excesso():
    for q1 in (0.0, -5.0):
        e = srv._est_enriquecer([_item(q1=q1, v1=q1 * 10)], D0, D1, 3, 180)[0]
        assert e["parado"] is False and e["exc_v"] == 0.0 and e["faixa1"] is None
    assert srv._est_enriquecer([_item()], D0, D1, 3, 180)[0]["cobertura"] == 0.0


def test_enriquecer_variacao_efeito_quantidade_e_preco_fecham():
    # ef_q + ef_p == variacao total do estoque (v1 - v0), por construcao.
    for it in (_item(q0=10, v0=100, q1=15, v1=210),
               _item(q0=0, v0=0, q1=15, v1=210),
               _item(q0=10, v0=100, q1=0, v1=0),
               _item()):
        e = srv._est_enriquecer([it], D0, D1, 3, 180)[0]
        assert e["var"] == it["v1"] - it["v0"]
        assert e["ef_q"] + e["ef_p"] == pytest.approx(e["var"])


def test_enriquecer_deposito_900_proporcional_ao_custo():
    e = srv._est_enriquecer([_item(q1=10, v1=100, q900=4)], D0, D1, 3, 180)[0]
    assert e["dep900_v"] == pytest.approx(40.0)
    assert srv._est_enriquecer([_item(q1=0, v1=0, q900=4)], D0, D1, 3, 180)[0]["dep900_v"] == 0.0


def test_enriquecer_janela_curta_nao_divide_por_zero():
    # meses tem piso de 0,1 - janela de 1 dia nao pode estourar.
    e = srv._est_enriquecer([_item(q1=1, v1=1, qcons=1)], D1 - timedelta(days=1), D1, 3, 180)[0]
    assert e["saida_m"] == pytest.approx(10.0)


def test_enriquecer_nao_altera_a_lista_de_entrada():
    # O cache guarda os itens brutos e _enriquecer roda a cada request com cobertura/limite diferentes.
    it = _item(q1=10, v1=100)
    antes = dict(it)
    srv._est_enriquecer([it], D0, D1, 3, 180)
    assert it == antes


# ---- agregacao ----

def test_somar_e_resumo_tem_as_sete_classes():
    itens = srv._est_enriquecer([
        _item(cat="MP", q1=10, v1=100, v0=40, q0=4, last_exit=D1 - timedelta(days=500)),
        _item(cat="MP", itestq_id=2, q1=5, v1=50, vbuy=20, qbuy=1),
        _item(cat="PA", itestq_id=3, q1=0, v1=0),
    ], D0, D1, 3, 180)
    s = srv._est_somar([e for e in itens if e["cat"] == "MP"])
    assert s["n"] == 2 and s["est1"] == 150 and s["est0"] == 40 and s["compras"] == 20
    assert s["var"] == 110
    assert set(s["idade"]) == {"ini", "fim"}
    assert set(s["idade"]["fim"]) == set(srv.EST_FAIXAS)

    r = srv._est_linhas_resumo(itens)
    assert r["count"] == 7 and [row[0] for row in r["rows"]] == srv.EST_COD_CATS
    assert r["columns"] == srv.EST_COLS_RESUMO
    assert all(len(row) == len(r["columns"]) for row in r["rows"])
    assert r["rows"][srv.EST_COD_CATS.index("MP")][srv.EST_COLS_RESUMO.index("N_ITENS")] == 2
    # Classe sem item continua presente, zerada.
    assert r["rows"][srv.EST_COD_CATS.index("OUT")][srv.EST_COLS_RESUMO.index("EST_ATUAL")] == 0


def test_linhas_grupos_agrupa_e_ordena():
    itens = srv._est_enriquecer([
        _item(grp="40.010.002", grp_desc="B", q1=1, v1=10),
        _item(grp="40.010.001", grp_desc="A", itestq_id=2, q1=1, v1=10),
        _item(grp="40.010.001", grp_desc="A", itestq_id=3, q1=2, v1=20),
        _item(cat="PA", grp="10.001", grp_desc="Outro", itestq_id=4, q1=1, v1=1),
    ], D0, D1, 3, 180)
    r = srv._est_linhas_grupos(itens, "MP")
    assert r["columns"] == srv.EST_COLS_GRUPOS
    assert [row[0] for row in r["rows"]] == ["40.010.001", "40.010.002"]
    assert r["rows"][0][srv.EST_COLS_GRUPOS.index("N_ITENS")] == 2
    assert r["rows"][0][srv.EST_COLS_GRUPOS.index("EST_ATUAL")] == 30
    assert srv._est_linhas_grupos(itens, "EMB")["rows"] == []


def test_selecionar_itens_filtros_e_ordem():
    itens = srv._est_enriquecer([
        _item(cod_item="A", q1=5, v1=50),
        _item(cod_item="B", itestq_id=2, q1=9, v1=90, cat="MD"),
        _item(cod_item="C", itestq_id=3, q1=7, v1=70, last_exit=D1 - timedelta(days=10)),
        _item(cod_item="Z", itestq_id=4),  # tudo zero: nunca entra
        _item(cod_item="D", itestq_id=5, vbuy=5, qbuy=1),  # so compra na janela: entra
    ], D0, D1, 3, 180)
    cods = lambda sel: [e["cod_item"] for e in sel]
    assert cods(srv._est_selecionar_itens(itens, [], "", "", "fim", "v1")) == ["B", "C", "A", "D"]
    assert cods(srv._est_selecionar_itens(itens, ["MD"], "", "", "fim", "v1")) == ["B"]
    assert cods(srv._est_selecionar_itens(itens, [], "", "A_0-90", "fim", "v1")) == ["C"]
    assert cods(srv._est_selecionar_itens(itens, [], "", "E_nunca", "fim", "v1")) == ["B", "A"]
    assert srv._est_selecionar_itens(itens, [], "grupo-que-nao-existe", "", "fim", "v1") == []
    # ordem desconhecida cai no padrao v1 em vez de estourar KeyError
    assert cods(srv._est_selecionar_itens(itens, [], "", "", "fim", "xxx")) == ["B", "C", "A", "D"]


def test_selecionar_itens_ordem_por_compras_poe_o_comprador_primeiro():
    itens = srv._est_enriquecer([_item(cod_item="A", q1=5, v1=50), _item(cod_item="D", itestq_id=5, vbuy=5, qbuy=1)],
                                D0, D1, 3, 180)
    assert srv._est_selecionar_itens(itens, [], "", "", "fim", "compras")[0]["cod_item"] == "D"


def test_item_linha_tem_uma_celula_por_coluna():
    e = srv._est_enriquecer([_item(q1=3, v1=30, last_exit=D1)], D0, D1, 3, 180)[0]
    assert len(srv._est_item_linha(e)) == len(srv.EST_COLS_ITENS_API)


def test_serie_item_36_meses_e_saldo_carregado():
    d1 = date(2026, 10, 19)
    mov = [
        {"dt": "2026-08-10", "sigla": "NFE", "es": "E", "qtde": 10.0, "v": 100.0, "sq": 10.0, "sv": 100.0},
        {"dt": "2026-08-20", "sigla": "REP", "es": "S", "qtde": 3.0, "v": 30.0, "sq": 7.0, "sv": 70.0},
        {"dt": "2026-10-02", "sigla": "NFS", "es": "S", "qtde": 2.0, "v": 20.0, "sq": 5.0, "sv": 50.0},
        {"dt": "2026-10-03", "sigla": "TRA", "es": "E", "qtde": 1.0, "v": 10.0, "sq": 6.0, "sv": 60.0},
        {"dt": "2026-10-04", "sigla": "AJS", "es": "S", "qtde": 4.0, "v": 40.0, "sq": 2.0, "sv": 20.0},
    ]
    r = srv._est_serie_item(mov, q_ant=1.0, d1=d1)
    assert r["count"] == 36 and r["rows"][0][0] == "2023-11" and r["rows"][-1][0] == "2026-10"
    por_mes = {row[0]: row for row in r["rows"]}
    cols = r["columns"]
    ago, out = por_mes["2026-08"], por_mes["2026-10"]
    assert ago[cols.index("COMPRAS")] == 10 and ago[cols.index("CONSUMO")] == 3 and ago[cols.index("SALDO")] == 7
    assert out[cols.index("VENDAS")] == 2 and out[cols.index("OUTRAS_E")] == 1 and out[cols.index("OUTRAS_S")] == 4
    assert out[cols.index("SALDO")] == 2
    # Mes sem movimento carrega o saldo do mes anterior; antes do primeiro movimento vale o saldo anterior.
    assert por_mes["2026-09"][cols.index("SALDO")] == 7
    assert por_mes["2023-11"][cols.index("SALDO")] == 1


def test_pivot_compras_zera_classes_sem_compra_e_marca_mes_parcial():
    r = srv._est_pivot_compras(["2026-09", "2026-10"], [("2026-09", "MP", 100.0), ("2026-10", "PA", 5.5)], "2026-10")
    assert r["columns"] == ["MES"] + srv.EST_COD_CATS + ["PARCIAL"]
    assert r["rows"][0][:2] == ["2026-09", 100.0] and r["rows"][0][-1] == 0
    assert r["rows"][1][r["columns"].index("PA")] == 5.5
    assert r["rows"][1][-1] == 1
    assert r["count"] == 2


# ---- validacao de parametros (levanta 400 antes de qualquer consulta pesada) ----

@pytest.fixture
def sem_oracle(monkeypatch):
    """Falha o teste se algo tentar ir ao banco - valida que o 400 sai antes."""
    def _nao_deveria(*a, **k):
        raise AssertionError("tocou no Oracle antes de validar os parametros")
    monkeypatch.setattr(srv, "_est_buscar_ultimo_lancamento", _nao_deveria)
    monkeypatch.setattr(srv, "_est_buscar_itens_brutos", _nao_deveria)


@pytest.mark.parametrize("cobertura,limite", [(0, 180), (-1, 180), (float("nan"), 180), (float("inf"), 180), (3, 0), (3, -5)])
def test_contexto_rejeita_cobertura_e_limite_invalidos(sem_oracle, cobertura, limite):
    with pytest.raises(HTTPException) as e:
        srv._est_contexto(EMPRESA_ID, "", "", cobertura, limite)
    assert e.value.status_code == 400


# =========================================================================
# 2. Offline: cache (consulta pesada trocada por dublê)
# =========================================================================

@pytest.fixture
def cache_limpo(monkeypatch):
    chamadas = []

    def falso(empresa_id, d0, d1):
        chamadas.append((empresa_id, d0, d1))
        return [_item(q1=1, v1=1)]

    monkeypatch.setattr(srv, "_est_buscar_itens_brutos", falso)
    monkeypatch.setattr(srv, "_est_cache", {})
    monkeypatch.setattr(srv, "_est_chave_locks", {})
    return chamadas


def test_cache_reaproveita_na_mesma_chave(cache_limpo):
    a = srv._est_itens_cache(1, D0, D1)
    b = srv._est_itens_cache(1, D0, D1)
    assert a is b and len(cache_limpo) == 1


def test_cache_chave_inclui_empresa_e_datas(cache_limpo):
    srv._est_itens_cache(1, D0, D1)
    srv._est_itens_cache(3, D0, D1)
    srv._est_itens_cache(1, D0, D1 + timedelta(days=1))
    srv._est_itens_cache(1, D0 - timedelta(days=1), D1)
    assert len(cache_limpo) == 4


def test_cache_forcar_refaz_a_consulta(cache_limpo):
    srv._est_itens_cache(1, D0, D1)
    novo = srv._est_itens_cache(1, D0, D1, forcar=True)
    assert len(cache_limpo) == 2 and srv._est_cache[(1, D0, D1)] is novo


def test_cache_expira_pelo_ttl(cache_limpo, monkeypatch):
    srv._est_itens_cache(1, D0, D1)
    monkeypatch.setattr(srv, "ESTOQUE_ANALISE_CACHE_TTL_S", 0)
    srv._est_itens_cache(1, D0, D1)
    assert len(cache_limpo) == 2


def test_cache_limita_numero_de_chaves_descartando_a_mais_antiga(cache_limpo):
    for i in range(srv.EST_CACHE_MAX_CHAVES + 2):
        srv._est_itens_cache(1, D0, D1 + timedelta(days=i))
        srv._est_cache[(1, D0, D1 + timedelta(days=i))]["ts"] = 1000 + i  # ordem de idade deterministica
    assert len(srv._est_cache) == srv.EST_CACHE_MAX_CHAVES
    assert (1, D0, D1) not in srv._est_cache  # a mais antiga saiu
    assert (1, D0, D1 + timedelta(days=srv.EST_CACHE_MAX_CHAVES + 1)) in srv._est_cache
    assert set(srv._est_chave_locks) <= set(srv._est_cache) | {(1, D0, D1 + timedelta(days=srv.EST_CACHE_MAX_CHAVES + 1))}


def test_cache_cobertura_e_limite_nao_refazem_a_consulta_pesada(cache_limpo, monkeypatch):
    monkeypatch.setattr(srv, "_est_buscar_ultimo_lancamento", lambda emp: D1)
    srv._est_contexto(1, "", "", 3, 180)
    srv._est_contexto(1, "", "", 6, 90)
    assert len(cache_limpo) == 1


def test_cache_consultas_concorrentes_da_mesma_chave_rodam_uma_vez(cache_limpo):
    import threading, time as _t
    original = srv._est_buscar_itens_brutos

    def lento(empresa_id, d0, d1):
        _t.sleep(0.2)
        return original(empresa_id, d0, d1)

    srv._est_buscar_itens_brutos = lento
    try:
        ts = [threading.Thread(target=srv._est_itens_cache, args=(1, D0, D1)) for _ in range(5)]
        [t.start() for t in ts]
        [t.join() for t in ts]
    finally:
        srv._est_buscar_itens_brutos = original
    assert len(cache_limpo) == 1


def test_contexto_data_inicial_nao_anterior_a_final_devolve_400(cache_limpo, monkeypatch):
    monkeypatch.setattr(srv, "_est_buscar_ultimo_lancamento", lambda emp: D1)
    for ini, fim in (("2026-07-01", "2026-07-01"), ("2026-08-01", "2026-07-01")):
        with pytest.raises(HTTPException) as e:
            srv._est_contexto(1, ini, fim, 3, 180)
        assert e.value.status_code == 400
    assert cache_limpo == []


def test_contexto_empresa_sem_lancamentos_devolve_404(cache_limpo, monkeypatch):
    monkeypatch.setattr(srv, "_est_buscar_ultimo_lancamento", lambda emp: None)
    with pytest.raises(HTTPException) as e:
        srv._est_contexto(99, "", "", 3, 180)
    assert e.value.status_code == 404


def test_contexto_padrao_usa_um_ano_ate_o_ultimo_lancamento(cache_limpo, monkeypatch):
    monkeypatch.setattr(srv, "_est_buscar_ultimo_lancamento", lambda emp: D1)
    d0, d1, c, itens = srv._est_contexto(1, "", "", 3, 180)
    assert d1 == D1 and d0 == D1 - timedelta(days=365)


# =========================================================================
# 3. Ao vivo: as 9 rotas (janela de 7 dias)
# =========================================================================

@pytest.fixture(scope="module")
def janela(amostra):
    if "est_dt_fim" not in amostra:
        pytest.skip("empresa sem lancamentos no razao de estoque")
    return {"dt_ini": amostra["est_dt_ini"], "dt_fim": amostra["est_dt_fim"]}


def test_live_config(client):
    dados = assert_ok(client.get(f"{URL}/config", params={"empresa_id": EMPRESA_ID}))
    assert set(dados) == {"dt_ini", "dt_fim", "cobertura", "limite"}
    assert dados["cobertura"] == 3 and dados["limite"] == 180
    if dados["dt_fim"]:
        assert date.fromisoformat(dados["dt_fim"]) - date.fromisoformat(dados["dt_ini"]) == timedelta(days=365)
    salvar_snapshot("estoque_analise_config", dados)


def test_live_resumo(client, janela):
    dados = assert_ok(client.get(f"{URL}/resumo", params={"empresa_id": EMPRESA_ID, **janela}))
    assert_columns_rows_count(dados)
    assert dados["columns"] == srv.EST_COLS_RESUMO
    assert [r[0] for r in dados["rows"]] == srv.EST_COD_CATS
    for chave in ("dt_ini", "dt_fim", "cobertura", "limite", "gerado_em", "n_itens"):
        assert chave in dados
    assert dados["dt_ini"] == janela["dt_ini"] and dados["dt_fim"] == janela["dt_fim"]
    salvar_snapshot("estoque_analise_resumo", dados)


def test_live_resumo_segunda_chamada_vem_do_cache(client, janela):
    p = {"empresa_id": EMPRESA_ID, **janela}
    a = assert_ok(client.get(f"{URL}/resumo", params=p))
    b = assert_ok(client.get(f"{URL}/resumo", params={**p, "cobertura": 6, "limite": 90}))
    assert a["gerado_em"] == b["gerado_em"]  # mesma carga pesada; so cobertura/limite mudaram
    c = assert_ok(client.get(f"{URL}/resumo", params={**p, "atualizar": 1}))
    assert c["gerado_em"] >= b["gerado_em"]
    assert c["n_itens"] == a["n_itens"]


@pytest.mark.parametrize("params,motivo", [
    ({"cobertura": 0}, "cobertura zero"),
    ({"cobertura": -2}, "cobertura negativa"),
    ({"limite": 0}, "limite zero"),
    ({"dt_ini": "19/10/2026"}, "data em formato errado"),
    ({"dt_fim": "2026-13-45"}, "data impossivel"),
])
def test_live_resumo_parametros_invalidos_devolvem_400(client, params, motivo):
    r = client.get(f"{URL}/resumo", params={"empresa_id": EMPRESA_ID, **params})
    assert r.status_code == 400, motivo


def test_live_resumo_data_inicial_depois_da_final_devolve_400(client, janela):
    r = client.get(f"{URL}/resumo", params={"empresa_id": EMPRESA_ID, "dt_ini": janela["dt_fim"], "dt_fim": janela["dt_ini"]})
    assert r.status_code == 400


def test_live_grupos(client, janela):
    dados = assert_ok(client.get(f"{URL}/grupos", params={"empresa_id": EMPRESA_ID, "cat": "MP", **janela}))
    assert_columns_rows_count(dados)
    assert dados["columns"] == srv.EST_COLS_GRUPOS
    assert all((r[0] or "").startswith("40.010.") for r in dados["rows"])
    salvar_snapshot("estoque_analise_grupos", dados)


@pytest.mark.parametrize("cat", ["", "MP,MD", "XYZ"])
def test_live_grupos_exige_exatamente_uma_classe_valida(client, janela, cat):
    r = client.get(f"{URL}/grupos", params={"empresa_id": EMPRESA_ID, "cat": cat, **janela})
    assert r.status_code == 400


def test_live_grupos_sem_param_cat_devolve_422(client):
    assert client.get(f"{URL}/grupos", params={"empresa_id": EMPRESA_ID}).status_code == 422


def test_live_itens(client, janela):
    dados = assert_ok(client.get(f"{URL}/itens", params={"empresa_id": EMPRESA_ID, "max": 50, **janela}))
    assert_columns_rows_count(dados)
    assert dados["columns"] == srv.EST_COLS_ITENS_API
    assert dados["count"] <= 50 and dados["total"] >= dados["count"]
    salvar_snapshot("estoque_analise_itens", dados)


def test_live_itens_ordem_decrescente_por_estoque(client, janela):
    dados = assert_ok(client.get(f"{URL}/itens", params={"empresa_id": EMPRESA_ID, "ordem": "v1", "max": 100, **janela}))
    v = [r[dados["columns"].index("EST_ATUAL")] for r in dados["rows"]]
    assert v == sorted(v, reverse=True)


def test_live_itens_filtro_de_classe_e_max(client, janela):
    dados = assert_ok(client.get(f"{URL}/itens", params={"empresa_id": EMPRESA_ID, "cat": "MP,MD", "max": 10, **janela}))
    assert dados["count"] <= 10
    assert {r[dados["columns"].index("CAT")] for r in dados["rows"]} <= {"MP", "MD"}


def test_live_itens_max_e_limitado_entre_1_e_5000(client, janela):
    um = assert_ok(client.get(f"{URL}/itens", params={"empresa_id": EMPRESA_ID, "max": 0, **janela}))
    assert um["count"] <= 1
    assert assert_ok(client.get(f"{URL}/itens", params={"empresa_id": EMPRESA_ID, "max": 999999, **janela}))["count"] <= 5000


def test_live_itens_classe_invalida_devolve_400(client, janela):
    assert client.get(f"{URL}/itens", params={"empresa_id": EMPRESA_ID, "cat": "XYZ", **janela}).status_code == 400


def test_live_itens_faixa_filtra(client, janela):
    dados = assert_ok(client.get(f"{URL}/itens", params={"empresa_id": EMPRESA_ID, "faixa": "E_nunca", "max": 200, **janela}))
    assert {r[dados["columns"].index("FAIXA")] for r in dados["rows"]} <= {"E_nunca"}


def test_live_item(client, amostra, janela):
    if "itestq_id" not in amostra:
        pytest.skip("nenhum item de amostra na janela")
    dados = assert_ok(client.get(f"{URL}/item", params={
        "empresa_id": EMPRESA_ID, "itestq_id": amostra["itestq_id"], "masc": amostra["itestq_masc"], **janela}))
    assert set(dados) == {"item", "serie", "depositos", "lancamentos"}
    for secao in dados.values():
        assert_columns_rows_count(secao, min_columns=1)
    assert dados["item"]["columns"] == srv.EST_COLS_ITENS_API
    assert dados["item"]["count"] == 1  # o item da amostra veio da propria listagem
    assert dados["item"]["rows"][0][srv.EST_COLS_ITENS_API.index("ID")] == amostra["itestq_id"]
    assert dados["serie"]["count"] == 36
    assert dados["lancamentos"]["count"] <= 150
    datas = [r[0] for r in dados["lancamentos"]["rows"]]
    assert datas == sorted(datas, reverse=True)  # lancamentos: do mais recente para o mais antigo
    salvar_snapshot("estoque_analise_item", dados)


def test_live_item_inexistente_devolve_secoes_vazias(client, janela):
    dados = assert_ok(client.get(f"{URL}/item", params={"empresa_id": EMPRESA_ID, "itestq_id": 999999999, **janela}))
    assert dados["item"]["rows"] == [] and dados["item"]["count"] == 0
    assert dados["lancamentos"]["rows"] == [] and dados["depositos"]["rows"] == []
    assert dados["serie"]["count"] == 36 and all(r[-1] == 0 for r in dados["serie"]["rows"])


def test_live_item_sem_itestq_id_devolve_422(client):
    assert client.get(f"{URL}/item", params={"empresa_id": EMPRESA_ID}).status_code == 422


def test_live_compras_mensal(client):
    dados = assert_ok(client.get(f"{URL}/compras-mensal", params={"empresa_id": EMPRESA_ID, "meses": 3}))
    assert_columns_rows_count(dados)
    assert dados["columns"] == ["MES"] + srv.EST_COD_CATS + ["PARCIAL"]
    assert dados["count"] == 3
    meses = [r[0] for r in dados["rows"]]
    assert meses == sorted(meses) and meses[-1] == date.today().strftime("%Y-%m")
    assert [r[-1] for r in dados["rows"]] == [0, 0, 1]  # so o mes corrente e' parcial
    salvar_snapshot("estoque_analise_compras_mensal", dados)


@pytest.mark.parametrize("pedido", [0, -5])
def test_live_compras_mensal_piso_de_1_mes(client, pedido):
    # O teto de 36 meses varre o razao inteiro; ele e' validado em faturado-mensal (mais leve).
    dados = assert_ok(client.get(f"{URL}/compras-mensal", params={"empresa_id": EMPRESA_ID, "meses": pedido}))
    assert dados["count"] == 1


def test_live_compras_mes(client):
    mes = date.today().strftime("%Y-%m")
    dados = assert_ok(client.get(f"{URL}/compras-mes", params={"empresa_id": EMPRESA_ID, "mes": mes}))
    assert_columns_rows_count(dados)
    assert dados["columns"] == ["CLASSE", "GRUPO", "GRUPO_DESC", "COD_ITEM", "DESCRICAO", "QTDE", "VALOR", "LANCAMENTOS"]
    for r in dados["rows"]:
        assert r[0] in srv.EST_COD_CATS and r[0] == srv._est_cat_py(r[1])
    salvar_snapshot("estoque_analise_compras_mes", dados)


@pytest.mark.parametrize("rota", ["compras-mes", "faturado-mes"])
@pytest.mark.parametrize("mes", ["", "2026-13", "2026-1", "202610", "abc", "2026-10-01"])
def test_live_mes_invalido_devolve_400(client, rota, mes):
    r = client.get(f"{URL}/{rota}", params={"empresa_id": EMPRESA_ID, "mes": mes})
    assert r.status_code == 400


@pytest.mark.parametrize("rota", ["compras-mes", "faturado-mes"])
def test_live_mes_obrigatorio(client, rota):
    assert client.get(f"{URL}/{rota}", params={"empresa_id": EMPRESA_ID}).status_code == 422


def test_live_faturado_mensal(client):
    dados = assert_ok(client.get(f"{URL}/faturado-mensal", params={"empresa_id": EMPRESA_ID, "meses": 3}))
    assert_columns_rows_count(dados)
    assert dados["columns"] == ["MES", "VALOR"] and dados["count"] == 3
    meses = [r[0] for r in dados["rows"]]
    assert meses == sorted(meses) and meses[-1] == date.today().strftime("%Y-%m")
    assert all(isinstance(r[1], (int, float)) for r in dados["rows"])
    salvar_snapshot("estoque_analise_faturado_mensal", dados)


def test_live_faturado_mensal_limita_meses(client):
    assert assert_ok(client.get(f"{URL}/faturado-mensal", params={"empresa_id": EMPRESA_ID, "meses": 0}))["count"] == 1
    assert assert_ok(client.get(f"{URL}/faturado-mensal", params={"empresa_id": EMPRESA_ID, "meses": 999}))["count"] == 36


def test_live_faturado_mes(client):
    mes = date.today().strftime("%Y-%m")
    dados = assert_ok(client.get(f"{URL}/faturado-mes", params={"empresa_id": EMPRESA_ID, "mes": mes}))
    assert_columns_rows_count(dados)
    assert dados["columns"] == ["COD_CLI", "CLIENTE", "NUM_NF", "DT_EMIS", "VALOR"]
    datas = [r[3] for r in dados["rows"]]
    assert all(d.startswith(mes) for d in datas) and datas == sorted(datas)
    salvar_snapshot("estoque_analise_faturado_mes", dados)


def test_live_faturado_mes_bate_com_faturado_mensal(client):
    # Mesma definicao (VLR_CONTABIL, SIT_NF <> 'C', RECEITA = 1): o total do drill-down = barra do mes.
    mes = date.today().strftime("%Y-%m")
    detalhe = assert_ok(client.get(f"{URL}/faturado-mes", params={"empresa_id": EMPRESA_ID, "mes": mes}))
    mensal = assert_ok(client.get(f"{URL}/faturado-mensal", params={"empresa_id": EMPRESA_ID, "meses": 1}))
    total = sum(r[4] for r in detalhe["rows"])
    assert mensal["rows"][-1][1] == pytest.approx(total, abs=0.05 * max(1, detalhe["count"]))


def test_live_faturado_e_aberto_sem_senha(client):
    # Decisao do usuario: estas duas rotas nao pedem senha (diferente de /api/fiscal/faturamento-mensal).
    mes = date.today().strftime("%Y-%m")
    assert client.get(f"{URL}/faturado-mes", params={"empresa_id": EMPRESA_ID, "mes": mes}).status_code == 200
    assert client.get(f"{URL}/faturado-mensal", params={"empresa_id": EMPRESA_ID, "meses": 1}).status_code == 200
