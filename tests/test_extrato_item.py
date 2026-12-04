"""
Testes do relatorio Extrato de Item (/api/estoque/extrato-item,
/api/estoque/itens-sugestao, /api/estoque/almoxarifados). Como o resto da
suite, batem no Oracle ao vivo e conferem a FORMA da resposta e invariantes
(ordem, filtros que so reduzem o conjunto, saldo contra TESTQ) - nunca o valor
exato de uma linha, porque o ERP muda sozinho.

Doc de origem: Claude outputs/funcao-relatorio-extrato-item.md
"""
import pytest

from oracle_server import db_cursor
from tests._helpers import assert_columns_rows_count, assert_ok, salvar_snapshot

EMPRESA_ID = 1
COLUNAS = ["DT", "ESP", "DOCUMENTO", "ENT_SAI", "TIPO_MOV", "QTDE", "VLR_UNIT",
           "CUSTO_MED", "SALDO_QTDE", "SALDO_VLR", "MOV_ESTQ_ID",
           # apoio ao sinal de conversao de unidade (NF em outra unidade que o estoque)
           "NF_QTDE", "NF_QTDE_ESTQ", "NF_FATOR", "UNID_NF", "UNID_ESTQ",
           # descricao do tipo de movimento (filtro "Movimento" do front)
           "ESP_DESC"]


def _extrato(client, cod_item, **extra):
    params = {"empresa_id": EMPRESA_ID, "cod_item": cod_item, **extra}
    return assert_ok(client.get("/api/estoque/extrato-item", params=params))


def _col(dados, nome):
    i = dados["columns"].index(nome)
    return [r[i] for r in dados["rows"]]


@pytest.fixture(scope="module")
def cod_item(amostra):
    if "cod_item_extrato" not in amostra:
        pytest.skip("nenhum item com saldo/compra encontrado para montar o teste")
    return amostra["cod_item_extrato"]


@pytest.fixture(scope="module")
def base(client, cod_item):
    # Extrato completo do item (sem filtros), reaproveitado pelos testes abaixo.
    dados = _extrato(client, cod_item)
    if not dados["rows"]:
        pytest.skip(f"item {cod_item} sem movimento no razao")
    return dados


# ---- /api/estoque/extrato-item --------------------------------------------

def test_extrato_contrato(base):
    assert_columns_rows_count(base)
    assert base["columns"] == COLUNAS


def test_extrato_ordem_data_decrescente(base):
    datas = _col(base, "DT")
    assert datas == sorted(datas, reverse=True)


def test_extrato_valores_dominio(base):
    assert set(_col(base, "ENT_SAI")) <= {"E", "S"}
    assert set(_col(base, "TIPO_MOV")) <= {"E", "S", "T"}
    # TIPO_MOV so e' 'T' para as siglas de transferencia; nas demais segue ENT_SAI.
    for esp, es, tipo in zip(_col(base, "ESP"), _col(base, "ENT_SAI"), _col(base, "TIPO_MOV")):
        if esp in ("TRA", "TRL", "TRI", "TRW", "TDW"):
            assert tipo == "T"
        else:
            assert tipo == es


def test_extrato_sem_codigo_devolve_400(client):
    r = client.get("/api/estoque/extrato-item", params={"empresa_id": EMPRESA_ID, "cod_item": ""})
    assert r.status_code == 400
    r = client.get("/api/estoque/extrato-item", params={"empresa_id": EMPRESA_ID, "cod_item": "   "})
    assert r.status_code == 400


def test_extrato_item_inexistente_devolve_lista_vazia(client):
    dados = _extrato(client, "ZZ.INEXISTENTE.999")
    assert dados["rows"] == []
    assert dados["count"] == 0
    assert dados["columns"] == COLUNAS


def test_extrato_codigo_sem_diferenciar_maiusculas(client, cod_item, base):
    assert _extrato(client, cod_item.lower())["count"] == base["count"]


def test_extrato_parametros_opcionais_vazios_valem_como_ausentes(client, cod_item, base):
    dados = _extrato(client, cod_item, dt_ini="", dt_fim="", tmasc_item_id="", almox_id="")
    assert dados["count"] == base["count"]


def test_extrato_filtro_de_datas(client, cod_item, base):
    # DT volta como "AAAA-MM-DD HH:MM:SS"; o filtro aceita so "AAAA-MM-DD".
    datas = [d[:10] for d in _col(base, "DT")]
    dia = datas[len(datas) // 2]  # uma data que existe de verdade no meio do historico
    so_dia = _extrato(client, cod_item, dt_ini=dia, dt_fim=dia)
    assert so_dia["count"] >= 1
    assert {d[:10] for d in _col(so_dia, "DT")} == {dia}
    assert so_dia["count"] == datas.count(dia)

    a_partir = _extrato(client, cod_item, dt_ini=dia)
    assert a_partir["count"] == sum(1 for d in datas if d >= dia)
    ate = _extrato(client, cod_item, dt_fim=dia)
    assert ate["count"] == sum(1 for d in datas if d <= dia)


@pytest.mark.parametrize("campo", ["dt_ini", "dt_fim"])
def test_extrato_data_invalida_devolve_400(client, cod_item, campo):
    r = client.get("/api/estoque/extrato-item",
                   params={"empresa_id": EMPRESA_ID, "cod_item": cod_item, campo: "19/10/2026"})
    assert r.status_code == 400


def test_extrato_periodo_sem_movimento(client, cod_item):
    dados = _extrato(client, cod_item, dt_ini="1900-01-01", dt_fim="1900-01-02")
    assert dados["count"] == 0


def test_extrato_filtro_mascara_so_reduz(client, cod_item, base, amostra):
    # Mascara inexistente nao pode devolver nada; a mascara real (se o item tiver) so reduz.
    assert _extrato(client, cod_item, tmasc_item_id=999999999)["count"] == 0
    masc = amostra.get("itestq_masc")
    if masc:
        assert _extrato(client, cod_item, tmasc_item_id=masc)["count"] <= base["count"]


def _almox_do_item(itestq_id):
    # Um deposito onde o item realmente tem saldo registrado.
    with db_cursor() as (conn, cursor):
        cursor.execute(
            "SELECT ALMOX_ID FROM FOCCO3I.TESTQ WHERE ITESTQ_ID = :it AND EMPR_ID = :emp "
            "AND SLD_ATUAL <> 0 FETCH FIRST 1 ROWS ONLY",
            {"it": itestq_id, "emp": EMPRESA_ID},
        )
        r = cursor.fetchone()
        return r[0] if r else None


def test_extrato_filtro_deposito(client, cod_item, base, amostra):
    # Deposito inexistente: vazio. Deposito real: so reduz o conjunto e mantem o contrato.
    assert _extrato(client, cod_item, almox_id=999999999)["count"] == 0
    almox = _almox_do_item(amostra["itestq_id"]) or amostra.get("almox_id")
    if almox is None:
        pytest.skip("sem deposito de amostra")
    dados = _extrato(client, cod_item, almox_id=almox)
    assert_columns_rows_count(dados)
    assert dados["count"] <= base["count"]


def test_extrato_saldo_do_ultimo_movimento_bate_com_testq(base, amostra):
    # Item sem mascara, sem filtro: o SALDO_QTDE da linha mais recente (a primeira, ordem
    # decrescente) tem que ser o saldo atual do ERP = soma do ultimo ANO_MES de TESTQ por
    # deposito+lote (mesma regra do relatorio original, conferido a mao no item 30.010.0584).
    if amostra.get("itestq_masc"):
        pytest.skip("item de amostra tem mascara; a conferencia vale so para item sem mascara")
    with db_cursor() as (conn, cursor):
        cursor.execute("""
            SELECT NVL(SUM(SLD_ATUAL), 0) FROM (
              SELECT e.SLD_ATUAL,
                     ROW_NUMBER() OVER (PARTITION BY e.ALMOX_ID, NVL(e.ITE_LOTE_ID, 0)
                                        ORDER BY e.ANO_MES DESC, e.ID DESC) rn
                FROM FOCCO3I.TESTQ e
               WHERE e.EMPR_ID = :emp AND e.ITESTQ_ID = :it AND e.TMASC_ITEM_ID IS NULL)
             WHERE rn = 1
        """, {"emp": EMPRESA_ID, "it": amostra["itestq_id"]})
        saldo_testq = float(cursor.fetchone()[0])
    saldo_extrato = float(_col(base, "SALDO_QTDE")[0])
    assert saldo_extrato == pytest.approx(saldo_testq, abs=0.01), (
        f"extrato={saldo_extrato} TESTQ={saldo_testq} (se o ERP gravou agora, rode de novo)"
    )


def test_extrato_snapshot(base):
    salvar_snapshot("estoque_extrato_item", base)


# ---- /api/estoque/itens-sugestao ------------------------------------------

def test_itens_sugestao_prefixo(client, cod_item):
    termo = cod_item[:5]
    dados = assert_ok(client.get("/api/estoque/itens-sugestao", params={"empresa_id": EMPRESA_ID, "termo": termo}))
    itens = dados["itens"]
    assert 1 <= len(itens) <= 15
    for it in itens:
        assert set(it) == {"cod_item", "descricao"}
        assert it["cod_item"].upper().startswith(termo.upper())
    assert [i["cod_item"] for i in itens] == sorted(i["cod_item"] for i in itens)
    salvar_snapshot("estoque_itens_sugestao", dados)


def test_itens_sugestao_termo_curto_devolve_vazio(client):
    for termo in ("", " ", "3", " 3 "):
        dados = assert_ok(client.get("/api/estoque/itens-sugestao", params={"empresa_id": EMPRESA_ID, "termo": termo}))
        assert dados == {"itens": []}


def test_itens_sugestao_sem_resultado(client):
    dados = assert_ok(client.get("/api/estoque/itens-sugestao", params={"empresa_id": EMPRESA_ID, "termo": "ZZ.INEXISTENTE"}))
    assert dados == {"itens": []}


def test_itens_sugestao_aceita_codigo_exato_em_minusculas(client, cod_item):
    dados = assert_ok(client.get("/api/estoque/itens-sugestao", params={"empresa_id": EMPRESA_ID, "termo": cod_item.lower()}))
    assert cod_item in [i["cod_item"] for i in dados["itens"]]


# ---- /api/estoque/almoxarifados -------------------------------------------

def test_almoxarifados(client):
    dados = assert_ok(client.get("/api/estoque/almoxarifados", params={"empresa_id": EMPRESA_ID}))
    almox = dados["almoxarifados"]
    assert almox, "empresa sem deposito cadastrado"
    for a in almox:
        assert set(a) == {"id", "cod", "descricao"}
        assert isinstance(a["id"], int)
    assert len({a["id"] for a in almox}) == len(almox)
    salvar_snapshot("estoque_almoxarifados", dados)


def test_almoxarifados_so_com_movimento_do_item(client, cod_item):
    todos = assert_ok(client.get("/api/estoque/almoxarifados", params={"empresa_id": EMPRESA_ID}))["almoxarifados"]
    do_item = assert_ok(client.get("/api/estoque/almoxarifados", params={"empresa_id": EMPRESA_ID, "cod_item": cod_item}))["almoxarifados"]
    assert {a["id"] for a in do_item} <= {a["id"] for a in todos}
    for a in do_item:
        assert set(a) == {"id", "cod", "descricao"}


def test_almoxarifados_item_inexistente_vazio(client):
    dados = assert_ok(client.get("/api/estoque/almoxarifados", params={"empresa_id": EMPRESA_ID, "cod_item": "ZZ.INEXISTENTE"}))
    assert dados == {"almoxarifados": []}


# ---- /api/estoque/extrato-item/movimento (modal "Dados do Movimento") ------

CHAVES_MOVIMENTO = {"data_movto", "data_sistema", "usuario", "usuario_completo", "empresa", "lancamento",
                    "especie", "qtde", "custo_movto", "custo_medio", "lote", "obs", "origem", "destino"}


def test_movimento_contrato(client, base):
    mov_id = _col(base, "MOV_ESTQ_ID")[0]
    dados = assert_ok(client.get("/api/estoque/extrato-item/movimento",
                                 params={"empresa_id": EMPRESA_ID, "mov_estq_id": mov_id}))
    mov = dados["movimento"]
    assert set(mov) == CHAVES_MOVIMENTO
    assert mov["lancamento"] is not None
    # a data do movimento tem de ser a mesma da linha do extrato (DD/MM/AAAA x AAAA-MM-DD)
    aaaa, mm, dd = _col(base, "DT")[0][:10].split("-")
    assert mov["data_movto"] == f"{dd}/{mm}/{aaaa}"
    # "usuario" e' o trecho antes do primeiro " / " do texto completo
    if mov["usuario_completo"]:
        assert mov["usuario_completo"].startswith(mov["usuario"])


def test_movimento_inexistente_devolve_404(client):
    r = client.get("/api/estoque/extrato-item/movimento", params={"empresa_id": EMPRESA_ID, "mov_estq_id": 0})
    assert r.status_code == 404
