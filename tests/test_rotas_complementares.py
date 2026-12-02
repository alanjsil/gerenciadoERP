"""Rotas que nao tinham nenhum teste: /api/health, /api/empresas, /api/ppcp/relatorio-financeiro,
/api/perfil-item/origem-demandas, /api/ordens-producao/abertas-emissao, /api/apontamento/funcionarios e
/refugo-opcoes, /api/etiquetas/ordem e /api/etiqueta-pcp|comercial/item.

Parte ao vivo: so leitura, confere a FORMA da resposta (o ERP muda o tempo todo).
Parte offline: cursor falso, para travar regras de calculo/validacao que o dado vivo nao garante."""
import json
from contextlib import contextmanager

import pytest

import main as srv
import oracle_server as osrv
from conftest import EMPRESA_ID
from _helpers import assert_ok


class FakeCursor:
    """Responde cada execute() com o resultado escolhido por `escolher(sql)` (lista de linhas)."""

    def __init__(self, escolher):
        self.escolher = escolher
        self.sqls = []
        self._rows = []

    def execute(self, sql, binds=None):
        self.sqls.append(sql)
        self._rows = list(self.escolher(sql))

    def fetchall(self):
        return self._rows

    def fetchone(self):
        return self._rows[0] if self._rows else None


def _falso(monkeypatch, modulo, escolher):
    cur = FakeCursor(escolher)

    @contextmanager
    def fake_db_cursor(*a, **k):
        yield None, cur

    monkeypatch.setattr(modulo, "db_cursor", fake_db_cursor)
    return cur


# ------------------------------------------------------------------ /api/health e /api/empresas
def test_health_responde_200_com_pool(client):
    j = assert_ok(client.get("/api/health"))
    assert j["ok"] is True and j["oracle_ms"] >= 0
    assert set(j["pool"]) == {"abertas", "em_uso", "max"}


def test_health_devolve_503_quando_o_banco_nao_responde(client, monkeypatch):
    def quebra(*a, **k):
        raise RuntimeError("banco fora")

    monkeypatch.setattr(osrv, "get_connection", quebra)
    r = client.get("/api/health")
    assert r.status_code == 503 and r.json()["ok"] is False and "banco fora" in r.json()["erro"]


def test_empresas_lista_so_1_3_5(client):
    j = assert_ok(client.get("/api/empresas"))
    assert isinstance(j, list) and j, "lista crua (nao segue {columns, rows, count})"
    assert {e["id"] for e in j} <= {1, 3, 5} and EMPRESA_ID in {e["id"] for e in j}
    assert all(isinstance(e["nome"], str) and e["nome"] for e in j)
    assert [e["id"] for e in j] == sorted(e["id"] for e in j)


# ------------------------------------------------------------------ relatorio financeiro
def test_financeiro_json_invalido_devolve_400(client):
    assert client.get("/api/ppcp/relatorio-financeiro", params={"itens_raiz": "{nao e json"}).status_code == 400
    assert client.get("/api/ppcp/relatorio-financeiro", params={"itens_falta": "x"}).status_code == 400


def test_financeiro_listas_vazias_nao_tocam_no_banco(client, monkeypatch):
    cur = _falso(monkeypatch, srv, lambda sql: [])
    j = assert_ok(client.get("/api/ppcp/relatorio-financeiro", params={"empresa_id": EMPRESA_ID}))
    assert j == {"maquinas": [], "faturamento_total": 0.0, "fornecedores": [], "custo_mp_total": 0.0, "sem_preco": []}
    assert cur.sqls == []


def test_agrupar_quantidades_soma_duplicados_e_ignora_lixo():
    ag = srv._agrupar_quantidades(
        [{"cod_item": " A ", "quantidade": 2}, {"cod_item": "A", "quantidade": "3"}, {"cod_item": "", "quantidade": 9},
         {"cod_item": "B", "quantidade": "xx"}, None, {"quantidade": 1}], "quantidade")
    assert ag == {"A": 5.0}
    assert srv._agrupar_quantidades("nao e lista", "quantidade") == {}


def test_financeiro_calculo_com_lote_minimo_multiplo_e_sem_preco(client, monkeypatch):
    def escolher(sql):
        if "TNFS_SAIDA" in sql:        # ultima NF de saida: COD, DESC, DT_NF, PRECO_UNIT
            return [("M1", "Maquina 1", "2026-01-01", 100.0)]
        if "LOTE_MIN" in sql:          # planejamento: COD, UM_ID, UM, LOTE_MIN, LOTE_MULT
            return [("C1", 1, "KG", 10, 4), ("C2", 1, "UN", 0, 0)]
        # ultima NF de entrada: COD, DESC, FORNECEDOR, PRECO_UNIT (NF), DT_NF, UM_NF, PRECO_UM_ESTOQUE
        return [("C1", "Chapa", "FORN A", 10.0, "2026-02-01", "KG", 2.0)]

    _falso(monkeypatch, srv, escolher)
    raiz = [{"cod_item": "M1", "quantidade": 2}, {"cod_item": "M1", "quantidade": 3}, {"cod_item": "SEM_NF", "quantidade": 1}]
    falta = [{"cod_item": "C1", "saldo_negativo": 7}, {"cod_item": "C2", "saldo_negativo": 3}]
    j = assert_ok(client.get("/api/ppcp/relatorio-financeiro", params={
        "empresa_id": EMPRESA_ID, "itens_raiz": json.dumps(raiz), "itens_falta": json.dumps(falta)}))

    m1 = next(m for m in j["maquinas"] if m["cod_item"] == "M1")
    assert m1["quantidade"] == 5 and m1["valor_total"] == 500.0 and m1["dt_ultima_nf"] == "2026-01-01"
    sem_nf = next(m for m in j["maquinas"] if m["cod_item"] == "SEM_NF")
    assert sem_nf["preco_unit"] is None and sem_nf["valor_total"] == 0.0
    assert j["faturamento_total"] == 500.0

    # C1: falta 7 -> lote minimo 10 -> multiplo de 4 sobe para 12 -> 12 x 2,00 = 24
    (forn,) = j["fornecedores"]
    c1 = forn["itens"][0]
    assert forn["fornecedor"] == "FORN A" and c1["qtde_comprar"] == 12 and c1["valor_total"] == 24.0
    assert forn["subtotal"] == 24.0 and j["custo_mp_total"] == 24.0
    # C2 nao tem NF de entrada: vai para sem_preco, sem entrar no custo
    assert [s["cod_item"] for s in j["sem_preco"]] == ["C2"] and j["sem_preco"][0]["qtde_comprar"] == 3


def test_financeiro_ao_vivo_tem_o_contrato(client, amostra):
    cod = amostra.get("cod_item_mps")
    if not cod:
        pytest.skip("sem item de amostra")
    j = assert_ok(client.get("/api/ppcp/relatorio-financeiro", params={
        "empresa_id": EMPRESA_ID,
        "itens_raiz": json.dumps([{"cod_item": cod, "quantidade": 1}]),
        "itens_falta": json.dumps([{"cod_item": cod, "saldo_negativo": 1}])}))
    assert set(j) == {"maquinas", "faturamento_total", "fornecedores", "custo_mp_total", "sem_preco"}
    assert j["maquinas"][0]["cod_item"] == cod


# ------------------------------------------------------------------ origem das demandas (linha do tempo)
def test_origem_demandas_sem_referencia_valida_devolve_vazio(client):
    for refs in ("", "lixo", "OFA.abc", ",,"):
        assert assert_ok(client.get("/api/perfil-item/origem-demandas", params={"refs": refs, "plano": 1})) == {"itens": {}}


def test_origem_demandas_limita_a_200_referencias(client, monkeypatch):
    cur = _falso(monkeypatch, srv, lambda sql: [])
    refs = ",".join(f"OFA.{n}" for n in range(1, 301))
    assert_ok(client.get("/api/perfil-item/origem-demandas", params={"refs": refs, "plano": 1}))
    assert len(cur.sqls) == 2  # uma consulta em TORDENS e outra em TPERFIL_ITENS, nunca uma por referencia


def test_origem_demandas_junta_ordem_real_e_planejada(client, monkeypatch):
    def escolher(sql):
        if "TPERFIL_ITENS" in sql:
            return [("OFP", "999", 7, "30.010.1", "Subconjunto", None)]
        return [("OFA", "111", 5, "10.001", "Maquina", 42)]

    _falso(monkeypatch, srv, escolher)
    j = assert_ok(client.get("/api/perfil-item/origem-demandas", params={"refs": "OFA.111,OFP.999", "plano": 10}))
    assert j["itens"]["OFA.111"] == {"itempr_id": 5, "cod_item": "10.001", "descricao": "Maquina", "tmasc_item_id": 42}
    assert j["itens"]["OFP.999"]["tmasc_item_id"] == 0  # sem mascara vira 0


def test_origem_demandas_ao_vivo(client, amostra):
    num = amostra.get("num_ordem_aberta")
    if not num or "plano_id" not in amostra:
        pytest.skip("sem ordem/plano de amostra")
    j = assert_ok(client.get("/api/perfil-item/origem-demandas",
                             params={"refs": f"OFA.{num},OFM.{num}", "plano": amostra["plano_id"], "empresa_id": EMPRESA_ID}))
    for ref, v in j["itens"].items():
        assert ref.endswith(f".{num}") and {"itempr_id", "cod_item", "descricao", "tmasc_item_id"} <= set(v)


# ------------------------------------------------------------------ pagina /ordens
def test_abertas_emissao_forma_e_filtro(client):
    j = assert_ok(client.get("/api/ordens-producao/abertas-emissao", params={"empresa_id": EMPRESA_ID}))
    assert j["count"] == len(j["ordens"])
    for o in j["ordens"][:50]:
        assert o["tipoOrdem"] in ("OFA", "OFM")
        assert {"numOrdem", "codItem", "dtEmissao", "hrEmissao", "emissaoIso", "usuario", "usuarioCompleto"} <= set(o)
        assert " (" not in o["usuario"]  # so o nome, o texto inteiro fica em usuarioCompleto


def test_abertas_emissao_extrai_o_nome_do_usuario(client, monkeypatch):
    linha = (1, "OFA", "10.001", None, "01/12/2026", "08:30:00", "2026-12-01T08:30:00", "ALAN (MAZI27) / pcp2 / MAZI\\MAZI27")
    _falso(monkeypatch, srv, lambda sql: [linha])
    o = assert_ok(client.get("/api/ordens-producao/abertas-emissao"))["ordens"][0]
    assert o["usuario"] == "ALAN" and o["usuarioCompleto"].startswith("ALAN (MAZI27)") and o["descricao"] == ""


# ------------------------------------------------------------------ apontamento: listas de apoio
def test_apontamento_funcionarios(client):
    j = assert_ok(client.get("/api/apontamento/funcionarios", params={"empresa_id": EMPRESA_ID}))
    assert isinstance(j["itens"], list)
    for f in j["itens"][:20]:
        assert set(f) == {"id", "cod", "nome"}
    nomes = [f["nome"] or "" for f in j["itens"]]
    plan = [i for i, n in enumerate(nomes) if n.startswith("PLANEJADOR")]
    if plan:  # cadastros "PLANEJADOR ..." nao sao operadores: vao por ultimo
        assert plan == list(range(len(nomes) - len(plan), len(nomes)))


def test_apontamento_refugo_opcoes(client):
    j = assert_ok(client.get("/api/apontamento/refugo-opcoes", params={"empresa_id": EMPRESA_ID}))
    assert set(j) == {"motivos", "causas"}
    for lista in j.values():
        for x in lista[:20]:
            assert set(x) == {"id", "cod", "descricao"}


# ------------------------------------------------------------------ etiquetas da OF
def test_etiquetas_ordem_valida_o_numero(client):
    assert client.get("/api/etiquetas/ordem", params={"num_ordem": "abc def"}).status_code == 400
    assert client.get("/api/etiquetas/ordem", params={"num_ordem": "99999999999", "empresa_id": EMPRESA_ID}).status_code == 404


def test_etiquetas_ordem_ao_vivo_gera_qr_assinado_valido(client, amostra):
    num = amostra.get("num_ordem_aberta")
    if not num:
        pytest.skip("sem ordem de amostra")
    j = assert_ok(client.get("/api/etiquetas/ordem", params={"num_ordem": str(num), "empresa_id": EMPRESA_ID}))
    assert j["count"] == len(j["itens"]) and str(j["cabecalho"]["numOrdem"]) == str(num)
    for it in j["itens"]:
        q = srv._etq_qr_ler(it["qr"])  # a assinatura confere com o segredo do servidor
        assert q == {"empresaId": EMPRESA_ID, "demandaId": it["demandaId"], "numOrdem": str(num)}


# ------------------------------------------------------------------ etiquetas PCP / Loja do Mecanico
@pytest.mark.parametrize("ean,ok", [
    ("4006381333931", True),     # digito verificador certo
    ("4006381333932", False),    # digito errado
    ("400638133393", False),     # 12 digitos
    ("40063813339X1", False),
    ("", False), (None, False),
])
def test_ean13_valido(ean, ok):
    assert osrv._et_ean_valido(ean) is ok
    assert bool(osrv._elm_ean(ean)) is ok


def test_elm_ean_limpa_caracteres_nao_numericos():
    assert osrv._elm_ean(" 4006-381 333 931 ") == "4006381333931"


def test_etiqueta_pcp_item_exige_codigo(client):
    rota = "/api/etiqueta-pcp/item"
    assert client.get(rota).status_code == 400
    assert client.get(rota, params={"codigo": "   "}).status_code == 400


def test_etiqueta_pcp_item_inexistente_nao_e_erro_http(client):
    j = assert_ok(client.get("/api/etiqueta-pcp/item", params={"codigo": "ZZZ.NAO.EXISTE.999"}))
    assert j["ok"] is False and "erro" in j and j["codigo"] == "ZZZ.NAO.EXISTE.999"


# NOTA: /api/etiqueta-comercial/item (Etiqueta Loja do Mecanico) pertence ao portal de etiquetas / projeto de
# Metas, nao a este projeto: o usuario da aplicacao daqui nao tem SELECT em FOCCO3I.TCAD_COD_BARRA (ORA-00942
# ao vivo), entao ela nao e testada neste repositorio.


def test_etiqueta_pcp_item_cadastrado_usa_a_planilha(client, monkeypatch):
    _falso(monkeypatch, osrv, lambda sql: [("10.001", " Maquina ", 1)])
    monkeypatch.setattr(osrv, "_et_eans", lambda: ("CODIGOS.xlsx", {"10.001": "4006381333931"}))
    j = assert_ok(client.get("/api/etiqueta-pcp/item", params={"codigo": "10.001"}))
    assert j["ok"] and j["descricao"] == "Maquina" and j["ean"] == "4006381333931" and j["aviso"] == ""

    monkeypatch.setattr(osrv, "_et_eans", lambda: ("CODIGOS.xlsx", {"10.001": "4006381333932"}))  # EAN invalido
    j = assert_ok(client.get("/api/etiqueta-pcp/item", params={"codigo": "10.001"}))
    assert j["ean"] == "" and "inválido" in j["aviso"]

    monkeypatch.setattr(osrv, "_et_eans", lambda: ("CODIGOS.xlsx", {}))
    assert "sem código de barras" in assert_ok(client.get("/api/etiqueta-pcp/item", params={"codigo": "10.001"}))["aviso"]

    monkeypatch.setattr(osrv, "_et_eans", lambda: (None, {}))
    assert "não encontrada" in assert_ok(client.get("/api/etiqueta-pcp/item", params={"codigo": "10.001"}))["aviso"]


def test_etiqueta_pcp_item_inativo_e_fora_da_empresa(client, monkeypatch):
    monkeypatch.setattr(osrv, "_et_eans", lambda: ("CODIGOS.xlsx", {"10.001": "4006381333931"}))
    _falso(monkeypatch, osrv, lambda sql: [("10.001", "Maquina", 0)])
    j = assert_ok(client.get("/api/etiqueta-pcp/item", params={"codigo": "10.001"}))
    assert j["ok"] and j["ativo"] is False and "inativo" in j["aviso"]

    _falso(monkeypatch, osrv, lambda sql: [("10.001", "Maquina", None)])  # existe no Focco, nao na empresa
    j = assert_ok(client.get("/api/etiqueta-pcp/item", params={"codigo": "10.001"}))
    assert j["ok"] is False and "não está cadastrado" in j["erro"]

