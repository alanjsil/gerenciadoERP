"""
Testes da Origem das Demandas do MRP (GET /api/perfil-item/origem-mrp).

Tres partes (a rota explica compras planejadas, tipo=OCP, ou fabricacao planejada, tipo=OFP):
  1. Offline - _omrp_parse_of e _omrp_montar (funcao pura que infere, por item + data, a cadeia
     OCP/OFP -> OF -> ... -> produto final), com linhas sinteticas. E' aqui que se prende a regra de inferencia.
  2. Offline - _omrp_consultar com um cursor falso: confere a FORMA das consultas (regressao de desempenho:
     a busca em TORDENS tem de comparar NUM_ORDEM como numero, senao o indice unico EMPR_ID+NUM_ORDEM
     deixa de ser usado) e o cache da rota, sem tocar no Oracle.
  3. Ao vivo - a rota contra o Oracle, no plano oficial (10): contrato e invariantes (nunca valores exatos; o ERP muda sozinho).

Doc de origem: Claude outputs/funcao-relatorio-origem-mrp.md
"""
import re
from contextlib import contextmanager
from datetime import date

import pytest
from fastapi import HTTPException

import main as srv
from tests._helpers import assert_ok, salvar_snapshot

EMPRESA_ID = 1
URL = "/api/perfil-item/origem-mrp"

D_ENTREGA = date(2026, 11, 20)
D_OF_1 = date(2026, 11, 25)
D_OF_2 = date(2026, 12, 1)


def L(id_, tipo, ref, fim, qtde, itpl, cod, desc="Item", ini=None, estq=0.0):
    """Linha do plano na ordem de _omrp_montar: (ID, TIPO_ORD_DEM, REFERENCIA, DT_INICIO, DT_FIM, QTDE,
    ESTQ_PROJETADO, ITPL_ID, COD_ITEM, DESCR)."""
    return (id_, tipo, ref, ini or fim, fim, qtde, estq, itpl, cod, desc)


# =========================================================================
# 1. Offline: _omrp_parse_of / _omrp_montar
# =========================================================================

@pytest.mark.parametrize("ref,esperado", [
    ("OFA.27677621", ("OFA", "27677621")),
    ("OFM.1", ("OFM", "1")),
    ("OFP.99", ("OFP", "99")),
    ("13779.58720.4", None),      # pedido de venda
    ("OFA.", None),
    ("OFA.12x", None),
    ("OFA.²", None),         # digito unicode (isdigit() True) nao pode virar int()
    ("OFA27677621", None),
    ("", None),
    (None, None),
])
def test_parse_of(ref, esperado):
    assert srv._omrp_parse_of(ref) == esperado


def _cadeia_ate_pedido():
    # material 40.* <- OFA.111 (30.*) <- OFM.222 (maquina) <- pedido de venda
    return [
        L(100, "OCP", "9001", D_ENTREGA, 13.0, 1, "40.010.0001", "Tubo"),
        L(90, "DD", "OFA.111", D_ENTREGA, 10.0, 1, "40.010.0001", "Tubo"),
        L(200, "OFA", "111", D_OF_1, 4.0, 2, "30.010.0001", "Conjunto"),
        L(91, "DD", "OFM.222", D_OF_1, 4.0, 2, "30.010.0001", "Conjunto"),
        L(201, "OFM", "222", D_OF_2, 1.0, 3, "MAQ1", "Maquina"),
        L(92, "DC", "13779.58720.4", D_OF_2, 1.0, 3, "MAQ1", "Maquina"),
    ]


def test_montar_cadeia_completa_ate_o_pedido():
    ocps, ofs, pend = srv._omrp_montar(_cadeia_ate_pedido())
    assert pend == set()
    assert len(ocps) == 1
    o = ocps[0]
    assert (o["origem"], o["gerador"], o["qtde_dem"]) == ("OF", "OFA.111", 10.0)
    assert o["topos"] == ["DC:13779.58720.4"]
    assert (o["cod_item"], o["dt_fim"], o["dt_inicio"]) == ("40.010.0001", "2026-11-20", "2026-11-20")
    assert ofs["OFA.111"]["pais"] == [{"of": "OFM.222", "qtde": 4.0}]
    assert ofs["OFM.222"]["pais"] == [{"dem": "DC", "ref": "13779.58720.4", "qtde": 1.0}]
    assert not ofs["OFA.111"]["topo_inferido"] and not ofs["OFM.222"]["topo_inferido"]
    assert ofs["OFA.111"]["topos"] == ofs["OFM.222"]["topos"] == ["DC:13779.58720.4"]


def test_montar_ocp_sem_demanda_e_reposicao_de_estoque():
    ocps, ofs, pend = srv._omrp_montar([L(100, "OCP", "9001", D_ENTREGA, 5.0, 1, "40.030.0003")])
    o = ocps[0]
    assert (o["origem"], o["gerador"], o["dem"], o["topos"]) == ("ESTOQUE", None, None, [])
    assert ofs == {} and pend == set()


@pytest.mark.parametrize("tipo,origem", [("DC", "PEDIDO"), ("DE", "DEMANDA"), ("DP", "DEMANDA"), ("DI", "DEMANDA")])
def test_montar_demanda_que_nao_e_of(tipo, origem):
    ocps, ofs, _ = srv._omrp_montar([
        L(100, "OCP", "9001", D_ENTREGA, 5.0, 1, "40.010.0001"),
        L(90, tipo, "REF-1", D_ENTREGA, 5.0, 1, "40.010.0001"),
    ])
    o = ocps[0]
    assert o["origem"] == origem and o["gerador"] is None
    assert o["dem"] == {"tipo": tipo, "ref": "REF-1", "qtde": 5.0}
    assert o["topos"] == [f"{tipo}:REF-1"] and ofs == {}


def test_montar_so_considera_demanda_anterior_ao_ocp_na_mesma_data():
    linhas = [
        L(100, "OCP", "9001", D_ENTREGA, 5.0, 1, "40.010.0001"),
        L(101, "DD", "OFA.1", D_ENTREGA, 5.0, 1, "40.010.0001"),            # depois do OCP (ID maior): ignorada
        L(80, "DD", "OFA.2", date(2026, 11, 21), 5.0, 1, "40.010.0001"),    # outra data: ignorada
        L(81, "DD", "OFA.3", D_ENTREGA, 5.0, 2, "40.010.0002"),             # outro item: ignorada
    ]
    ocps, _, _ = srv._omrp_montar(linhas)
    assert ocps[0]["origem"] == "ESTOQUE"


def test_montar_escolhe_a_demanda_dd_mais_proxima_antes_do_ocp():
    linhas = [
        L(100, "OCP", "9001", D_ENTREGA, 5.0, 1, "40.010.0001"),
        L(80, "DD", "OFA.10", D_ENTREGA, 5.0, 1, "40.010.0001"),
        L(85, "DD", "OFA.20", D_ENTREGA, 5.0, 1, "40.010.0001"),
        L(95, "DC", "PEDIDO-1", D_ENTREGA, 5.0, 1, "40.010.0001"),          # mais proxima, mas e' DC: DD tem prioridade
    ]
    assert srv._omrp_montar(linhas)[0][0]["gerador"] == "OFA.20"
    # sem nenhuma DD, vale a candidata mais proxima de qualquer tipo
    sem_dd = [l for l in linhas if l[1] != "DD"]
    o = srv._omrp_montar(sem_dd)[0][0]
    assert (o["origem"], o["dem"]["ref"]) == ("PEDIDO", "PEDIDO-1")


def test_montar_topo_inferido_so_para_subconjunto_30_sem_pai():
    # OFA de subconjunto (30.*) sem demanda na mesma data de fim -> "pai nao identificado"
    sub = [L(100, "OCP", "1", D_ENTREGA, 1.0, 1, "40.010.0001"), L(90, "DD", "OFA.5", D_ENTREGA, 1.0, 1, "40.010.0001"),
           L(200, "OFA", "5", D_OF_1, 1.0, 2, "30.010.0005"),
           L(70, "DD", "OFM.9", date(2026, 12, 24), 1.0, 2, "30.010.0005")]   # demanda existe, mas em outra data
    ocps, ofs, _ = srv._omrp_montar(sub)
    assert ofs["OFA.5"]["topo_inferido"] is True
    assert ocps[0]["topos"] == ["OFA.5"]
    # OFA de produto final (sem "30.") sem pai e' topo legitimo
    final = [L(100, "OCP", "1", D_ENTREGA, 1.0, 1, "40.010.0001"), L(90, "DD", "OFA.6", D_ENTREGA, 1.0, 1, "40.010.0001"),
             L(200, "OFA", "6", D_OF_1, 1.0, 2, "SHM20T")]
    assert srv._omrp_montar(final)[1]["OFA.6"]["topo_inferido"] is False
    # OFM sem pai e' sempre o topo (maquina)
    maq = [L(100, "OCP", "1", D_ENTREGA, 1.0, 1, "40.010.0001"), L(90, "DD", "OFM.7", D_ENTREGA, 1.0, 1, "40.010.0001"),
           L(200, "OFM", "7", D_OF_1, 1.0, 2, "30.010.0007")]
    assert srv._omrp_montar(maq)[1]["OFM.7"]["topo_inferido"] is False


def test_montar_of_com_dois_pais_gera_dois_topos():
    linhas = [
        L(100, "OCP", "1", D_ENTREGA, 1.0, 1, "40.010.0001"), L(90, "DD", "OFA.5", D_ENTREGA, 1.0, 1, "40.010.0001"),
        L(200, "OFA", "5", D_OF_1, 2.0, 2, "30.010.0005"),
        L(91, "DD", "OFM.6", D_OF_1, 1.0, 2, "30.010.0005"), L(92, "DD", "OFM.7", D_OF_1, 1.0, 2, "30.010.0005"),
        L(201, "OFM", "6", D_OF_2, 1.0, 3, "MAQ1"), L(202, "OFM", "7", D_OF_2, 1.0, 4, "MAQ2"),
    ]
    ocps, ofs, _ = srv._omrp_montar(linhas)
    assert [p["of"] for p in ofs["OFA.5"]["pais"]] == ["OFM.6", "OFM.7"]
    assert ocps[0]["topos"] == ["OFM.6", "OFM.7"]


def test_montar_ciclo_nao_trava():
    linhas = [
        L(100, "OCP", "1", D_ENTREGA, 1.0, 1, "40.010.0001"), L(90, "DD", "OFA.1", D_ENTREGA, 1.0, 1, "40.010.0001"),
        L(200, "OFA", "1", D_OF_1, 1.0, 2, "30.010.0001"), L(91, "DD", "OFA.2", D_OF_1, 1.0, 2, "30.010.0001"),
        L(201, "OFA", "2", D_OF_2, 1.0, 3, "30.010.0002"), L(92, "DD", "OFA.1", D_OF_2, 1.0, 3, "30.010.0002"),
    ]
    ocps, ofs, _ = srv._omrp_montar(linhas)
    assert set(ofs) == {"OFA.1", "OFA.2"}
    assert ocps[0]["gerador"] == "OFA.1"


def test_montar_limita_a_profundidade():
    n = srv._OMRP_MAX_NIVEIS + 5
    linhas = [L(1000, "OCP", "1", D_ENTREGA, 1.0, 0, "40.010.0001"), L(900, "DD", "OFA.1", D_ENTREGA, 1.0, 0, "40.010.0001")]
    for k in range(1, n + 1):
        fim = date(2026, 12, 1 + k) if k < 28 else date(2027, 1, k - 27)
        linhas.append(L(2000 + k, "OFA", str(k), fim, 1.0, k, f"30.010.{k:04d}"))
        if k < n:
            linhas.append(L(1500 + k, "DD", f"OFA.{k + 1}", fim, 1.0, k, f"30.010.{k:04d}"))
    _, ofs, _ = srv._omrp_montar(linhas)
    assert len(ofs) == srv._OMRP_MAX_NIVEIS + 1


def test_montar_of_citada_fora_do_plano_vira_pendente_e_extras_resolve():
    linhas = [L(100, "OCP", "1", D_ENTREGA, 1.0, 1, "40.010.0001"), L(90, "DD", "OFA.999", D_ENTREGA, 1.0, 1, "40.010.0001")]
    ocps, ofs, pend = srv._omrp_montar(linhas)
    assert pend == {"999"} and ofs["OFA.999"]["cod"] is None
    extras = {"999": {"tipo": "OFM", "cod": "MAQ9", "desc": "Maquina", "qtde": 2.0, "dt_fim": D_OF_1}}
    ocps, ofs, pend = srv._omrp_montar(linhas, extras)
    assert pend == set()
    # o tipo vem de TORDENS (OFM), nao da referencia da demanda (OFA)
    assert ocps[0]["gerador"] == "OFM.999"
    assert (ofs["OFM.999"]["cod"], ofs["OFM.999"]["dt_fim"]) == ("MAQ9", "2026-11-25")
    assert ofs["OFM.999"]["topos"] == ["OFM.999"]


def _linhas_ofp():
    return [
        L(200, "OFP", "111", D_OF_1, 4.0, 2, "30.010.0001", "Conjunto"),         # pai OF (maquina) -> pedido
        L(91, "DD", "OFM.222", D_OF_1, 4.0, 2, "30.010.0001", "Conjunto"),
        L(201, "OFM", "222", D_OF_2, 1.0, 3, "MAQ1", "Maquina"),
        L(92, "DC", "13779.58720.4", D_OF_2, 1.0, 3, "MAQ1", "Maquina"),
        L(210, "OFP", "333", D_OF_1, 2.0, 6, "30.010.0006", "Sem demanda"),      # sem demanda na data: estoque
        L(211, "OFP", "444", D_OF_1, 1.0, 7, "30.010.0007", "So pedido"),        # so pedido de venda
        L(95, "DC", "PV-1", D_OF_1, 1.0, 7, "30.010.0007", "So pedido"),
        L(220, "OFP", "555", D_OF_1, 1.0, 8, "30.010.0008", "Dois pais"),        # duas OFs consomem
        L(96, "DD", "OFM.222", D_OF_1, 1.0, 8, "30.010.0008", "Dois pais"),
        L(97, "DD", "OFM.223", D_OF_1, 1.0, 8, "30.010.0008", "Dois pais"),
        L(202, "OFM", "223", D_OF_2, 1.0, 9, "MAQ2", "Maquina 2"),
        L(500, "OCP", "9001", D_ENTREGA, 1.0, 10, "40.010.0001"),                # OCP nao e' assunto em tipo=OFP
    ]


def test_montar_ofp_como_assunto():
    itens, ofs, pend = srv._omrp_montar(_linhas_ofp(), None, "OFP")
    assert pend == set()
    assert [i["chave"] for i in itens] == ["OFP.111", "OFP.333", "OFP.444", "OFP.555"]   # a OCP ficou de fora
    i111, i333, i444, i555 = itens
    assert (i111["origem"], i111["gerador"], i111["qtde_dem"], i111["ref"]) == ("OF", "OFM.222", 4.0, "111")
    assert i111["topos"] == ["DC:13779.58720.4"]
    assert (i333["origem"], i333["gerador"], i333["dem"], i333["topos"]) == ("ESTOQUE", None, None, [])
    assert i444["origem"] == "PEDIDO" and i444["dem"] == {"tipo": "DC", "ref": "PV-1", "qtde": 1.0}
    assert i444["topos"] == ["DC:PV-1"]
    assert [p["of"] for p in ofs["OFP.555"]["pais"]] == ["OFM.222", "OFM.223"]
    assert i555["gerador"] == "OFM.222" and i555["topos"] == ["DC:13779.58720.4", "OFM.223"]


def test_montar_tipo_ocp_ignora_ofp_como_assunto_mas_usa_na_cadeia():
    itens, ofs, _ = srv._omrp_montar(_linhas_ofp(), None, "OCP")
    assert [i["ref"] for i in itens] == ["9001"] and itens[0]["origem"] == "ESTOQUE"
    # a OFP continua sendo no da cadeia quando uma OCP depende dela
    linhas = [L(100, "OCP", "1", D_ENTREGA, 1.0, 1, "40.010.0001"), L(90, "DD", "OFP.111", D_ENTREGA, 1.0, 1, "40.010.0001")] + _linhas_ofp()[:4]
    itens, ofs, _ = srv._omrp_montar(linhas)
    assert itens[0]["gerador"] == "OFP.111" and itens[0]["topos"] == ["DC:13779.58720.4"]
    assert ofs["OFP.111"]["pais"] == [{"of": "OFM.222", "qtde": 4.0}]


def test_montar_ofp_de_of_fora_do_plano_resolve_com_extras():
    linhas = [L(200, "OFP", "111", D_OF_1, 4.0, 2, "30.010.0001"), L(91, "DD", "OFA.999", D_OF_1, 4.0, 2, "30.010.0001")]
    _, _, pend = srv._omrp_montar(linhas, None, "OFP")
    assert pend == {"999"}
    extras = {"999": {"tipo": "OFM", "cod": "MAQ9", "desc": "Maquina", "qtde": 2.0, "dt_fim": D_OF_2}}
    itens, ofs, pend = srv._omrp_montar(linhas, extras, "OFP")
    assert pend == set() and itens[0]["gerador"] == "OFM.999" and ofs["OFM.999"]["cod"] == "MAQ9"


# =========================================================================
# 2. Offline: consultas e cache (cursor falso)
# =========================================================================

class _CursorFalso:
    def __init__(self, respostas):
        self.respostas = list(respostas)
        self.chamadas = []
        self.arraysize = 0
        self._atual = []

    def execute(self, sql, binds=None):
        self.chamadas.append((sql, binds))
        self._atual = self.respostas.pop(0)

    def fetchall(self):
        return self._atual


def _usar_cursor(monkeypatch, cursor):
    @contextmanager
    def falso(*a, **k):
        yield None, cursor
    monkeypatch.setattr(srv, "db_cursor", falso)


def test_consultar_busca_ofs_externas_com_num_ordem_numerico(monkeypatch):
    linhas = [L(100, "OCP", "1", D_ENTREGA, 1.0, 1, "40.010.0001"), L(90, "DD", "OFA.999", D_ENTREGA, 1.0, 1, "40.010.0001")]
    cur = _CursorFalso([
        linhas,                                                              # 1. linhas do plano
        [("OFA", 999, "30.010.0009", "Conjunto", 5.0, D_OF_1)],              # 2. TORDENS (NUM_ORDEM volta numerico)
        [(1, "40.010", "KG")],                                               # 3. classe e UM
    ])
    _usar_cursor(monkeypatch, cur)
    ocps, ofs, n = srv._omrp_consultar(10, EMPRESA_ID)

    assert n == 2 and len(cur.chamadas) == 3
    sql, binds = cur.chamadas[1]
    assert "FOCCO3I.TORDENS" in sql
    # regressao de desempenho: NUM_ORDEM e' NUMBER com indice unico (EMPR_ID, NUM_ORDEM). Nada de TO_CHAR na coluna do WHERE.
    assert not re.search(r"TO_CHAR\s*\(\s*o\.NUM_ORDEM\s*\)\s+IN", sql, re.I)
    assert re.search(r"o\.EMPR_ID\s*=\s*:empresa_id\s+AND\s+o\.NUM_ORDEM\s+IN\s*\(\s*:n0\s*\)", sql, re.I)
    assert binds == {"empresa_id": EMPRESA_ID, "n0": 999} and type(binds["n0"]) is int

    assert ofs["OFA.999"]["cod"] == "30.010.0009" and ofs["OFA.999"]["dt_fim"] == "2026-11-25"
    assert (ocps[0]["classe"], ocps[0]["um"]) == ("40.010", "KG")


def test_consultar_ofp_busca_classe_pelo_tipo_e_remove_campo_interno(monkeypatch):
    cur = _CursorFalso([_linhas_ofp(), [(2, "30.010", "UN"), (6, "30.010", "UN")]])
    _usar_cursor(monkeypatch, cur)
    itens, ofs, n = srv._omrp_consultar(10, EMPRESA_ID, "OFP")
    assert n == len(_linhas_ofp()) and len(cur.chamadas) == 2          # nenhuma OF externa: sem consulta a TORDENS
    assert cur.chamadas[1][1] == {"plano": 10, "empresa_id": EMPRESA_ID, "tipo": "OFP"}
    assert [i["chave"] for i in itens][:2] == ["OFP.111", "OFP.333"]
    assert (itens[0]["classe"], itens[0]["um"]) == ("30.010", "UN") and (itens[2]["classe"], itens[2]["um"]) == (None, None)
    assert all("_itpl" not in i for i in itens)


def test_consultar_divide_ofs_externas_em_lotes_de_500(monkeypatch):
    n = 1200
    linhas = []
    for i in range(1, n + 1):
        linhas.append(L(10000 + i, "OCP", str(i), D_ENTREGA, 1.0, i, f"40.010.{i:04d}"))
        linhas.append(L(i, "DD", f"OFA.{5000 + i}", D_ENTREGA, 1.0, i, f"40.010.{i:04d}"))
    cur = _CursorFalso([linhas, [], [], [], []])        # linhas, 3 lotes (500+500+200) sem retorno, classes
    _usar_cursor(monkeypatch, cur)
    srv._omrp_consultar(10, EMPRESA_ID)
    lotes = [c for c in cur.chamadas if "TORDENS" in c[0]]
    assert [len(b) - 1 for _, b in lotes] == [500, 500, 200]
    assert all(type(v) is int for _, b in lotes for k, v in b.items() if k != "empresa_id")
    assert sorted(v for _, b in lotes for k, v in b.items() if k != "empresa_id") == list(range(5001, 5001 + n))


def test_consultar_sem_ofs_externas_nao_consulta_tordens(monkeypatch):
    cur = _CursorFalso([_cadeia_ate_pedido(), [(1, "40.010", "KG")]])
    _usar_cursor(monkeypatch, cur)
    ocps, ofs, _ = srv._omrp_consultar(10, EMPRESA_ID)
    assert not any("TORDENS" in c[0] for c in cur.chamadas)
    assert ocps[0]["gerador"] == "OFA.111"
    assert cur.chamadas[0][1] == {"plano": 10, "empresa_id": EMPRESA_ID}


@pytest.fixture
def cache_limpo():
    srv._omrp_cache.clear()
    yield
    srv._omrp_cache.clear()


def _consultar_falso(monkeypatch):
    chamadas = []

    def falso(plano, empresa_id, tipo="OCP"):
        chamadas.append((plano, empresa_id, tipo))
        return [{"id": 1, "topos": []}], {}, 7
    monkeypatch.setattr(srv, "_omrp_consultar", falso)
    return chamadas


def test_rota_cache_por_plano_e_empresa(monkeypatch, cache_limpo):
    chamadas = _consultar_falso(monkeypatch)
    a = srv.perfil_item_origem_mrp(plano=10, empresa_id=1)
    b = srv.perfil_item_origem_mrp(plano=10, empresa_id=1)
    assert a is b and chamadas == [(10, 1, "OCP")]
    assert (a["plano"], a["tipo"], a["count"], a["linhas_plano"]) == (10, "OCP", 1, 7)
    srv.perfil_item_origem_mrp(plano=11, empresa_id=1)
    srv.perfil_item_origem_mrp(plano=10, empresa_id=3)
    srv.perfil_item_origem_mrp(plano=10, empresa_id=1, tipo="ofp")      # tipo em minusculas e' aceito e tem cache proprio
    assert chamadas == [(10, 1, "OCP"), (11, 1, "OCP"), (10, 3, "OCP"), (10, 1, "OFP")]
    assert srv.perfil_item_origem_mrp(plano=10, empresa_id=1, tipo="OFP")["tipo"] == "OFP" and len(chamadas) == 4


def test_rota_tipo_invalido_da_400(monkeypatch, cache_limpo):
    chamadas = _consultar_falso(monkeypatch)
    with pytest.raises(HTTPException) as e:
        srv.perfil_item_origem_mrp(plano=10, empresa_id=1, tipo="OCL")
    assert e.value.status_code == 400 and chamadas == []


def test_rota_forcar_ignora_o_cache(monkeypatch, cache_limpo):
    chamadas = _consultar_falso(monkeypatch)
    srv.perfil_item_origem_mrp(plano=10, empresa_id=1)
    srv.perfil_item_origem_mrp(plano=10, empresa_id=1, forcar=1)
    assert chamadas == [(10, 1, "OCP"), (10, 1, "OCP")]


def test_rota_cache_expira(monkeypatch, cache_limpo):
    chamadas = _consultar_falso(monkeypatch)
    monkeypatch.setattr(srv, "_OMRP_TTL_S", 0)
    srv.perfil_item_origem_mrp(plano=10, empresa_id=1)
    srv.perfil_item_origem_mrp(plano=10, empresa_id=1)
    assert len(chamadas) == 2


# =========================================================================
# 3. Ao vivo: contrato e invariantes da rota
# =========================================================================

PLANO_OFICIAL = 10        # plano oficial de MRP da empresa (decisao do usuario); pequeno (~4,8 mil linhas)
ORIGENS = {"OF", "PEDIDO", "DEMANDA", "ESTOQUE"}
CAMPOS_ITEM = {"id", "ref", "chave", "cod_item", "descricao", "qtde", "dt_inicio", "dt_fim", "estq_projetado", "origem",
               "gerador", "dem", "topos", "classe", "um"}
CAMPOS_OF = {"tipo", "num", "cod", "desc", "qtde", "dt_fim", "pais", "topos", "topo_inferido"}
ISO = re.compile(r"^\d{4}-\d{2}-\d{2}$")


@pytest.fixture(scope="module", params=["OCP", "OFP"])
def origem(request, client):
    # Uma chamada por tipo, reaproveitada pelos testes do modulo.
    return assert_ok(client.get(URL, params={"plano": PLANO_OFICIAL, "empresa_id": EMPRESA_ID, "tipo": request.param}))


def test_origem_contrato(origem):
    assert set(origem) == {"plano", "tipo", "gerado_em", "linhas_plano", "count", "itens", "ofs"}
    assert origem["plano"] == PLANO_OFICIAL and origem["tipo"] in ("OCP", "OFP")
    assert origem["count"] == len(origem["itens"])
    assert isinstance(origem["ofs"], dict) and origem["linhas_plano"] >= origem["count"]
    salvar_snapshot("origem_mrp_forma_" + origem["tipo"].lower(), {
        "raiz": sorted(origem),
        "item": sorted(origem["itens"][0]) if origem["itens"] else [],
        "of": sorted(next(iter(origem["ofs"].values()))) if origem["ofs"] else [],
    })


def test_origem_itens(origem):
    if not origem["itens"]:
        pytest.skip(f"plano {PLANO_OFICIAL} sem {origem['tipo']}")
    ids = [o["id"] for o in origem["itens"]]
    assert len(ids) == len(set(ids))
    for o in origem["itens"]:
        assert CAMPOS_ITEM <= set(o), sorted(CAMPOS_ITEM - set(o))
        assert "_itpl" not in o and o["origem"] in ORIGENS
        assert ISO.match(o["dt_fim"]) and (o["dt_inicio"] is None or ISO.match(o["dt_inicio"]))
        if origem["tipo"] == "OFP":
            assert o["chave"] == f"OFP.{o['ref']}" and o["chave"] in origem["ofs"]
        else:
            assert o["chave"] is None
        if o["origem"] == "OF":
            assert o["gerador"] in origem["ofs"] and o["topos"]
        elif o["origem"] == "ESTOQUE":
            assert o["gerador"] is None and o["dem"] is None and o["topos"] == []
        else:
            assert o["gerador"] is None and o["dem"]["tipo"] in srv._OMRP_TIPOS_DEM
            if origem["tipo"] == "OCP":
                assert o["topos"] == [f"{o['dem']['tipo']}:{o['dem']['ref'] or ''}"]


def test_origem_ofs_e_topos(origem):
    ofs = origem["ofs"]
    for chave, o in ofs.items():
        assert CAMPOS_OF <= set(o), sorted(CAMPOS_OF - set(o))
        assert chave == f"{o['tipo']}.{o['num']}" and o["tipo"] in srv._OMRP_TIPOS_OF
        assert isinstance(o["topo_inferido"], bool)
        for p in o["pais"]:
            assert ("of" in p) != ("dem" in p)
            if "of" in p:
                assert p["of"] in ofs and p["of"] != chave
    for o in origem["itens"]:
        for t in o["topos"]:
            assert ":" in t or t in ofs, f"topo {t!r} nao e demanda nem OF conhecida"


def test_origem_segunda_chamada_vem_do_cache(client, origem):
    de_novo = assert_ok(client.get(URL, params={"plano": PLANO_OFICIAL, "empresa_id": EMPRESA_ID, "tipo": origem["tipo"]}))
    assert de_novo["gerado_em"] == origem["gerado_em"]


def test_origem_ofp_cobre_todas_as_ofp_do_plano(client):
    # count de OFP == linhas OFP do plano (conferido direto na tabela)
    from oracle_server import db_cursor
    with db_cursor() as (conn, cursor):
        cursor.execute("SELECT COUNT(*) FROM FOCCO3I.TPERFIL_ITENS WHERE PLANO_ID = :p AND EMPR_ID = :e AND TIPO_ORD_DEM = 'OFP'",
                       {"p": PLANO_OFICIAL, "e": EMPRESA_ID})
        esperado = cursor.fetchone()[0]
    d = assert_ok(client.get(URL, params={"plano": PLANO_OFICIAL, "empresa_id": EMPRESA_ID, "tipo": "OFP"}))
    assert d["count"] == esperado


def test_origem_plano_inexistente_devolve_vazio(client):
    d = assert_ok(client.get(URL, params={"plano": 999999999, "empresa_id": EMPRESA_ID}))
    assert (d["count"], d["itens"], d["ofs"], d["linhas_plano"]) == (0, [], {}, 0)


def test_origem_parametros_invalidos(client):
    assert client.get(URL, params={"empresa_id": EMPRESA_ID}).status_code == 422
    assert client.get(URL, params={"plano": "abc"}).status_code == 422
    assert client.get(URL, params={"plano": PLANO_OFICIAL, "tipo": "OCL"}).status_code == 400
