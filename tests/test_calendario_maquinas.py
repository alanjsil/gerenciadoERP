"""
Testes do Calendario de Maquinas: snaps versionados (criar/acumular/excluir/migrar o ordens.json
legado), tabela de precos em JSON (validacao + senha) e a rota /dados com cursor falso
(apontamentos fora do plano). Nao dependem de dado do Oracle: a pasta de dados e' temporaria e o
banco e' substituido por um cursor falso - nunca tocam em data/ real.
"""
import contextlib
import json

import pytest

import main as srv

EMPRESA = 1
SENHA = srv.SENHA_FATURAMENTO_MENSAL
H = {"X-Senha-Faturamento": SENHA}


@pytest.fixture
def client():
    # Sem "with": nao dispara o lifespan (pool Oracle) - aqui o banco e' sempre falso.
    from starlette.testclient import TestClient
    return TestClient(srv.app)


@pytest.fixture(autouse=True)
def pasta_isolada(tmp_path, monkeypatch):
    monkeypatch.setattr(srv, "MAQUINAS_DADOS_DIR", tmp_path / "calendario-maquinas")
    return tmp_path


class CursorFalso:
    """Responde por trecho do SQL; guarda as consultas recebidas."""

    def __init__(self, respostas):
        self.respostas = respostas
        self.consultas = []
        self._rows = []

    def execute(self, sql, binds=None):
        self.consultas.append((sql, binds))
        for trecho, rows in self.respostas:
            if trecho in sql:
                self._rows = rows
                return
        self._rows = []

    def fetchall(self):
        return list(self._rows)


def _usar_cursor(monkeypatch, respostas):
    cur = CursorFalso(respostas)

    @contextlib.contextmanager
    def falso(*a, **k):
        yield (None, cur)

    monkeypatch.setattr(srv, "db_cursor", falso)
    return cur


def _ordem(oid, cod="APOLO", pend=2.0, fim="2026-11-10", gravado="2026-11-03T10:00:00"):
    return {"id": oid, "numOrdem": 100 + oid, "tipoOrdem": "OFA", "codItem": cod, "descricao": cod, "um": "UN",
            "qtde": pend, "qtdePendenteGravacao": pend, "qtdeEntregueGravacao": 0.0,
            "dtEmissao": "2026-10-20", "dtFinal": fim, "gravadoEm": gravado}


# --------------------------------------------------------------------------
# Snaps
# --------------------------------------------------------------------------
def test_snaps_vazio(client):
    r = client.get("/api/calendario-maquinas/snaps", params={"empresa_id": EMPRESA})
    assert r.status_code == 200
    assert r.json() == {"snaps": []}


def test_migra_ordens_json_legado_sem_apagar(client, pasta_isolada):
    pasta = pasta_isolada / "calendario-maquinas" / "1"
    pasta.mkdir(parents=True)
    legado = {"ordens": [_ordem(1, gravado="2026-10-26T08:57:07"), _ordem(2, gravado="2026-11-03T15:51:48")],
              "atualizadoEm": "2026-11-03T15:51:48"}
    (pasta / "ordens.json").write_text(json.dumps(legado), encoding="utf-8")

    snaps = srv.calendario_maquinas_snaps(empresa_id=EMPRESA)["snaps"]
    assert [s["id"] for s in snaps] == ["snap_legado"]
    assert snaps[0]["totalOrdens"] == 2
    assert snaps[0]["criadoEm"] == "2026-10-26T08:57:07"   # a gravacao mais antiga
    assert (pasta / "ordens.json").exists()                  # o arquivo antigo fica intacto
    # idempotente: ler de novo nao duplica nem recria
    assert len(srv.calendario_maquinas_snaps(empresa_id=EMPRESA)["snaps"]) == 1


def test_gerar_cria_snaps_novos_e_nao_acumula(client, monkeypatch):
    monkeypatch.setattr(srv, "_codigos_maquinas", lambda e: ["APOLO"])
    linhas = [(1, 101, "OFA", "APOLO", "APOLO", "UN", 2.0, 2.0, 0.0, None, None)]
    _usar_cursor(monkeypatch, [("FROM FOCCO3I.TORDENS o", linhas)])
    r1 = client.post("/api/calendario-maquinas/gerar", params={"empresa_id": EMPRESA, "nome": "Plano A"}, headers=H)
    assert r1.status_code == 200
    assert r1.json()["total"] == 1 and r1.json()["snap"]["nome"] == "Plano A"
    s1 = r1.json()["snap"]["id"]

    monkeypatch.setattr(srv.time, "time", lambda: 1900000000.0)   # id diferente do primeiro
    r2 = client.post("/api/calendario-maquinas/gerar", params={"empresa_id": EMPRESA, "nome": "Plano B"}, headers=H)
    assert r2.json()["snap"]["id"] != s1                          # snap novo, nao acumula no anterior
    nomes = {s["nome"] for s in client.get("/api/calendario-maquinas/snaps", params={"empresa_id": EMPRESA}).json()["snaps"]}
    assert nomes == {"Plano A", "Plano B"}


def test_gerar_com_snap_id_acumula_so_ordens_novas(client, monkeypatch):
    monkeypatch.setattr(srv, "_codigos_maquinas", lambda e: ["APOLO"])
    _usar_cursor(monkeypatch, [("FROM FOCCO3I.TORDENS o", [(1, 101, "OFA", "APOLO", "APOLO", "UN", 2.0, 2.0, 0.0, None, None)])])
    sid = client.post("/api/calendario-maquinas/gerar", params={"empresa_id": EMPRESA, "nome": "X"}, headers=H).json()["snap"]["id"]

    _usar_cursor(monkeypatch, [("FROM FOCCO3I.TORDENS o", [
        (1, 101, "OFA", "APOLO", "APOLO", "UN", 2.0, 1.0, 1.0, None, None),   # ja gravada: nao muda
        (2, 102, "OFA", "APOLO", "APOLO", "UN", 3.0, 3.0, 0.0, None, None),   # nova
    ])])
    r = client.post("/api/calendario-maquinas/gerar", params={"empresa_id": EMPRESA, "snap_id": sid}, headers=H)
    assert r.json()["novas"] == 1 and r.json()["total"] == 2
    snap = srv._ler_snap(EMPRESA, sid)
    assert [o["id"] for o in snap["ordens"]] == [1, 2]
    assert snap["ordens"][0]["qtdePendenteGravacao"] == 2.0   # mantem o valor da gravacao original


def test_gerar_e_excluir_exigem_senha(client):
    assert client.post("/api/calendario-maquinas/gerar", params={"empresa_id": EMPRESA}).status_code == 401
    assert client.delete("/api/calendario-maquinas/snaps/snap_1", params={"empresa_id": EMPRESA}).status_code == 401
    assert client.post("/api/calendario-maquinas/gerar", params={"empresa_id": EMPRESA},
                       headers={"X-Senha-Faturamento": "errada"}).status_code == 401


def test_excluir_snap_move_para_excluidos(client, pasta_isolada):
    pasta = pasta_isolada / "calendario-maquinas" / "1" / "snaps"
    pasta.mkdir(parents=True)
    snap = {"id": "snap_9", "nome": "Z", "criadoEm": "2026-11-01T00:00:00", "ordens": [_ordem(1)]}
    (pasta / "snap_9.json").write_text(json.dumps(snap), encoding="utf-8")
    (pasta / "_indice.json").write_text(json.dumps({"snap_9": srv._meta_snap(snap)}), encoding="utf-8")

    assert client.delete("/api/calendario-maquinas/snaps/snap_9", params={"empresa_id": EMPRESA}, headers=H).json() == {"ok": True}
    assert not (pasta / "snap_9.json").exists()
    assert len(list((pasta / "_excluidos").glob("snap_9_*.json"))) == 1
    assert client.get("/api/calendario-maquinas/snaps", params={"empresa_id": EMPRESA}).json() == {"snaps": []}


def test_id_de_snap_invalido_400(client):
    r = client.delete("/api/calendario-maquinas/snaps/..%2Fx", params={"empresa_id": EMPRESA}, headers=H)
    assert r.status_code in (400, 404)
    assert client.get("/api/calendario-maquinas/dados", params={"empresa_id": EMPRESA, "snap_id": "a b"}).status_code == 400


# --------------------------------------------------------------------------
# /dados: status, producao e apontamentos fora do plano
# --------------------------------------------------------------------------
def test_dados_sem_snap_devolve_null(client):
    assert client.get("/api/calendario-maquinas/dados", params={"empresa_id": EMPRESA}).json() is None


def test_dados_traz_fora_do_plano_sem_dobrar_ordem_do_snap(client, monkeypatch, pasta_isolada):
    pasta = pasta_isolada / "calendario-maquinas" / "1" / "snaps"
    pasta.mkdir(parents=True)
    snap = {"id": "snap_1", "nome": "S", "criadoEm": "2026-10-26T08:57:07", "ordens": [_ordem(1)]}
    (pasta / "snap_1.json").write_text(json.dumps(snap), encoding="utf-8")
    (pasta / "_indice.json").write_text(json.dumps({"snap_1": srv._meta_snap(snap)}), encoding="utf-8")
    monkeypatch.setattr(srv, "_codigos_maquinas", lambda e: ["APOLO"])
    from datetime import datetime as dt
    d = dt(2026, 10, 28)
    cur = _usar_cursor(monkeypatch, [
        ("SELECT ID, FINAL, TIPO_ORDEM", [(1, 1, "OFE", 2.0, 2.0, 0.0)]),
        ("SELECT r.ORDEM_ID, TRUNC(m.DT_APONT), SUM", [(1, d, 2.0)]),
        ("FROM (SELECT r.ORDEM_ID, TRUNC(m.DT_APONT) DIA", [
            (1, 101, "OFE", 1, "APOLO", "APOLO", 2.0, d, d, d, 2.0),      # esta ordem esta no snap: ignora
            (77, 200, "OFE", 1, "APOLO", "APOLO", 1.0, d, d, d, 1.0),     # fora do snap: entra
            (78, 201, "OFE", 1, "APOLO", "APOLO", 1.0, d, d, d, 0.0),     # quantidade zero: ignora
        ]),
    ])
    j = client.get("/api/calendario-maquinas/dados", params={"empresa_id": EMPRESA}).json()
    assert j["snap"]["id"] == "snap_1"
    assert j["ordens"][0]["tipoOrdemAtual"] == "OFE"
    assert [f["ordemId"] for f in j["foraDoPlano"]] == [77]
    assert j["foraDoPlano"][0]["data"] == "2026-10-28" and j["foraDoPlano"][0]["qtde"] == 1.0
    assert j["producao"] == [{"ordemId": 1, "data": "2026-10-28", "qtde": 2.0}]
    # o filtro de data parte do dia do snap
    binds = [b for (s, b) in cur.consultas if "DIA" in s and b and "desde" in b][0]
    assert binds["desde"] == dt(2026, 10, 26)


# --------------------------------------------------------------------------
# Precos
# --------------------------------------------------------------------------
def test_precos_semente_da_tabela_de_agosto(client):
    j = client.get("/api/calendario-maquinas/precos", params={"empresa_id": EMPRESA}).json()
    assert j["vigencia"] == "2026-08-13" and j["colunaReferencia"] == "avista"
    por_cod = {i["cod"]: i for i in j["itens"]}
    assert len(por_cod) == 37
    assert por_cod["APOLO"]["precos"] == {"avista": 5300.0, "p3": 5590.0, "p6": 5810.0, "p9": 6040.0, "p12": 6280.0}
    assert por_cod["MP60 MAXX"]["codErp"] == "MP60MAXX"
    assert por_cod["MP 130 TOP"]["codErp"] == "MP130"
    assert por_cod["DEHM32T 500"]["padrao"] is True and por_cod["DEHM32T 400"]["padrao"] is False
    assert por_cod["TITAN KLL"]["codErp"] is None
    for i in j["itens"]:                                   # a tabela cresce com o prazo
        p = i["precos"]
        assert p["avista"] <= p["p3"] <= p["p6"] <= p["p9"] <= p["p12"], i["cod"]


def test_precos_outra_empresa_vem_vazio(client):
    assert client.get("/api/calendario-maquinas/precos", params={"empresa_id": 3}).json()["itens"] == []


def test_precos_salvar_exige_senha(client):
    r = client.put("/api/calendario-maquinas/precos", params={"empresa_id": EMPRESA}, json={"itens": []})
    assert r.status_code == 401


def test_precos_salvar_e_ler_roundtrip(client):
    corpo = {"vigencia": "2026-12-01", "colunaReferencia": "p3", "itens": [
        {"cod": "APOLO", "codErp": "APOLO", "descricao": "Sacador", "ipi": 0, "ncm": "84798999", "padrao": False,
         "precos": {"avista": "5500.50", "p3": 5800, "p6": None, "p9": None, "p12": None}},
    ]}
    r = client.put("/api/calendario-maquinas/precos", params={"empresa_id": EMPRESA}, json=corpo, headers=H)
    assert r.status_code == 200
    lido = client.get("/api/calendario-maquinas/precos", params={"empresa_id": EMPRESA}).json()
    assert lido["colunaReferencia"] == "p3" and lido["vigencia"] == "2026-12-01"
    assert lido["itens"][0]["precos"]["avista"] == 5500.5 and lido["itens"][0]["precos"]["p6"] is None
    assert lido["atualizadoEm"]


@pytest.mark.parametrize("item,trecho", [
    ({"cod": "", "precos": {"avista": 1}}, "código"),
    ({"cod": "A", "precos": {"avista": -1}}, "inválido"),
    ({"cod": "A", "precos": {"avista": "abc"}}, "inválido"),
    ({"cod": "A", "precos": {"avista": "nan"}}, "inválido"),
    ({"cod": "A", "precos": {"p3": 1}}, "referência"),
])
def test_precos_validacao(client, item, trecho):
    r = client.put("/api/calendario-maquinas/precos", params={"empresa_id": EMPRESA}, json={"itens": [item]}, headers=H)
    assert r.status_code == 400 and trecho in r.json()["detail"]


def test_precos_codigo_repetido_e_coluna_invalida(client):
    dois = {"itens": [{"cod": "A", "precos": {"avista": 1}}, {"cod": "A", "precos": {"avista": 2}}]}
    assert client.put("/api/calendario-maquinas/precos", params={"empresa_id": EMPRESA}, json=dois, headers=H).status_code == 400
    ruim = {"colunaReferencia": "xx", "itens": []}
    assert client.put("/api/calendario-maquinas/precos", params={"empresa_id": EMPRESA}, json=ruim, headers=H).status_code == 400


def test_precos_so_uma_variante_padrao_por_codigo_erp():
    dado = srv._normalizar_precos({"itens": [
        {"cod": "DEHM32T 400", "codErp": "DEHM32T", "padrao": True, "precos": {"avista": 1}},
        {"cod": "DEHM32T 500", "codErp": "DEHM32T", "padrao": True, "precos": {"avista": 2}},
    ]})
    assert [i["padrao"] for i in dado["itens"]] == [True, False]


# --------------------------------------------------------------------------
# Posicao das maquinas (grade Estoque / OF / Vendas / Desejado / Projecao, por mascara)
# --------------------------------------------------------------------------
RESP_MOV = "GROUP BY civ.COD_ITEM, x.TMASC_ITEM_ID"
RESP_EST = "AND s.S_ALMOX_ID = :almox_id"
RESP_DESC = "SELECT DISTINCT COD_ITEM, ITEM_DESC_TECNICA"


def _posicao(client, monkeypatch, codigos, mov, est, desc):
    monkeypatch.setattr(srv, "_codigos_maquinas", lambda e: codigos)
    cur = _usar_cursor(monkeypatch, [(RESP_MOV, mov), (RESP_EST, est), (RESP_DESC, desc)])
    r = client.get("/api/calendario-maquinas/posicao", params={"empresa_id": EMPRESA, "almox_id": 3120})
    return r.json(), cur


def test_posicao_por_mascara_e_projecao(client, monkeypatch):
    j, cur = _posicao(
        client, monkeypatch, ["APOLO", "ESTM24", "FANTASMA"],
        mov=[("APOLO", None, None, 5.0, 2.0), ("ESTM24", 10, "INT", 4.0, 1.0), ("ESTM24", 11, "EXT", None, 3.0)],
        est=[("APOLO", None, None, 3.0), ("ESTM24", 10, "INT", 6.0)],
        desc=[("APOLO", "Sacador"), ("ESTM24", "Sacador de Tambor")])
    assert j["almoxId"] == 3120
    apolo, estm, fant = j["maquinas"]
    # item sem mascara: uma linha so (tmascId 0); projecao = 3 + 5 - 2 - 0
    assert apolo["mascaras"] == [{"tmascId": 0, "mascara": None, "estoque": 3.0, "ofAberta": 5.0, "vendas": 2.0,
                                  "desejado": 0.0, "projecao": 6.0}]
    assert apolo["projecao"] == 6.0 and apolo["descricao"] == "Sacador"
    # configuravel: uma linha por mascara e o total da maquina e a soma delas
    assert [m["mascara"] for m in estm["mascaras"]] == ["EXT", "INT"]
    ext, intr = estm["mascaras"]
    assert (ext["estoque"], ext["ofAberta"], ext["vendas"], ext["projecao"]) == (0.0, 0.0, 3.0, -3.0)
    assert (intr["estoque"], intr["ofAberta"], intr["vendas"], intr["projecao"]) == (6.0, 4.0, 1.0, 9.0)
    assert estm["estoque"] == 6.0 and estm["vendas"] == 4.0 and estm["projecao"] == 6.0
    # nao existe no ERP: zerado e sem descricao
    assert fant["descricao"] is None and fant["projecao"] == 0.0
    # o deposito entra como bind so na consulta de estoque
    sql_est, binds_est = [(s_, b) for (s_, b) in cur.consultas if RESP_EST in s_][0]
    assert binds_est["almox_id"] == 3120


def test_posicao_sem_maquinas(client, monkeypatch):
    j, _ = _posicao(client, monkeypatch, [], [], [], [])
    assert j["maquinas"] == []


def test_posicao_exige_deposito(client):
    assert client.get("/api/calendario-maquinas/posicao", params={"empresa_id": EMPRESA}).status_code == 422


def test_desejado_exige_senha_e_valida(client, monkeypatch):
    monkeypatch.setattr(srv, "_codigos_maquinas", lambda e: ["APOLO"])
    corpo = {"itens": [{"cod": "APOLO", "tmascId": 0, "qtde": 5}]}
    url = "/api/calendario-maquinas/desejado"
    assert client.put(url, params={"empresa_id": EMPRESA}, json=corpo).status_code == 401
    for ruim in ({"cod": "OUTRA", "qtde": 1}, {"cod": "APOLO", "qtde": -1}, {"cod": "APOLO", "qtde": "abc"}):
        r = client.put(url, params={"empresa_id": EMPRESA}, headers=H, json={"itens": [ruim]})
        assert r.status_code == 400, ruim
    # infinito (o cliente de teste nao serializa; vai como JSON cru)
    r = client.put(url, params={"empresa_id": EMPRESA}, headers={**H, "Content-Type": "application/json"},
                   content='{"itens": [{"cod": "APOLO", "qtde": Infinity}]}')
    assert r.status_code == 400
    assert client.put(url, params={"empresa_id": EMPRESA}, headers=H, json={"itens": []}).status_code == 400


def test_desejado_grava_entra_na_projecao_e_zerar_remove(client, monkeypatch):
    url = "/api/calendario-maquinas/desejado"
    monkeypatch.setattr(srv, "_codigos_maquinas", lambda e: ["ESTM24"])
    r = client.put(url, params={"empresa_id": EMPRESA}, headers=H,
                   json={"itens": [{"cod": "ESTM24", "tmascId": 10, "mascara": "INT", "qtde": 8}]})
    assert r.status_code == 200
    mov = [("ESTM24", 10, "INT", 4.0, 1.0)]
    est = [("ESTM24", 10, "INT", 6.0)]
    j, _ = _posicao(client, monkeypatch, ["ESTM24"], mov, est, [("ESTM24", "X")])
    l = j["maquinas"][0]["mascaras"][0]
    assert l["desejado"] == 8.0 and l["projecao"] == 6 + 4 - 1 - 8      # 1.0 = dentro do planejado
    # qtde vazia remove a linha
    r = client.put(url, params={"empresa_id": EMPRESA}, headers=H,
                   json={"itens": [{"cod": "ESTM24", "tmascId": 10, "qtde": None}]})
    assert r.status_code == 200
    j, _ = _posicao(client, monkeypatch, ["ESTM24"], mov, est, [("ESTM24", "X")])
    assert j["maquinas"][0]["mascaras"][0]["desejado"] == 0.0
