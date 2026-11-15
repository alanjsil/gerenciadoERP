"""Recebimento de Material (/api/recebimento/*): lista de chegadas por item de pedido, em JSON
(grava num diretorio temporario; nao toca no Oracle nem no ERP)."""
import pytest

import main as srv

SENHA = {"X-Senha-Recebimento": "841284"}  # Eduardo (provisorio, ver RECEB_USUARIOS)
URL = "/api/recebimento/recebimento"


@pytest.fixture(autouse=True)
def _dir_temp(tmp_path, monkeypatch):
    monkeypatch.setattr(srv, "RECEB_DIR", tmp_path / "recebimento")


def _corpo(**extra):
    base = {"pedidoId": 10, "numItem": 1, "flag": "chegou", "qtd": "10", "dtChegada": "2026-11-09", "nf": "123",
            "transportadora": "Rodonaves", "obs": "ok", "usuario": "Ana", "numPedido": "P10", "fornecedor": "ACME",
            "codigo": "1.1", "descricao": "Barra", "unidade": "KG", "qtdeBase": 20}
    base.update(extra)
    return base


def _marc(client, empresa_id=1):
    return client.get("/api/recebimento/marcacoes", params={"empresa_id": empresa_id}).json()["marcacoes"]


def test_login_devolve_usuario(client):
    assert client.get("/api/recebimento/login", headers={"X-Senha-Recebimento": "853330"}).json()["usuario"] == "Josue"
    assert client.get("/api/recebimento/login", headers=SENHA).json()["usuario"] == "Eduardo"
    assert client.get("/api/recebimento/login", headers={"X-Senha-Recebimento": "000000"}).status_code == 401
    assert client.get("/api/recebimento/login").status_code == 401


def test_gravar_exige_senha(client):
    assert client.put(URL, json=_corpo()).status_code == 401
    assert client.put(URL, json=_corpo(), headers={"X-Senha-Recebimento": "x"}).status_code == 401
    assert client.delete(URL, params={"pedido_id": 10, "num_item": 1, "rec_id": "a"}).status_code == 401
    assert client.post("/api/recebimento/marcar-enviado", json={"itens": [{"chave": "10:1", "recId": "a"}]}).status_code == 401


def test_chegadas_parciais_somam_sem_sobrescrever(client):
    # 10 hoje + 5 amanha = 15 de 20: duas chegadas, base de 20 preservada.
    client.put(URL, json=_corpo(), headers=SENHA)
    item = client.put(URL, json=_corpo(qtd="5", dtChegada="2026-11-10", qtdeBase=999), headers=SENHA).json()["marcacao"]
    assert [r["qtd"] for r in item["recebimentos"]] == [10.0, 5.0]
    assert item["qtdeBase"] == 20
    assert item["recebimentos"][0]["usuario"] == "Ana"
    assert _marc(client)["10:1"]["recebimentos"][1]["dtChegada"] == "2026-11-10"


def test_usuario_vazio_cai_no_dono_da_senha(client):
    r = client.put(URL, json=_corpo(usuario=""), headers=SENHA).json()["marcacao"]["recebimentos"][0]
    assert r["usuario"] == "Eduardo" and r["login"] == "Eduardo"


def test_validacoes(client):
    assert client.put(URL, json=_corpo(flag="parcial"), headers=SENHA).status_code == 400
    assert client.put(URL, json=_corpo(qtd="0"), headers=SENHA).status_code == 400
    assert client.put(URL, json=_corpo(qtd="-1"), headers=SENHA).status_code == 400
    assert client.put(URL, json=_corpo(dtChegada="09/11/2026"), headers=SENHA).status_code == 400
    assert client.put(URL, json=_corpo(pedidoId="abc"), headers=SENHA).status_code == 400
    assert client.put(URL, json=_corpo(recId="inexistente"), headers=SENHA).status_code == 404


def test_corrigir_zera_enviado_e_excluir(client):
    item = client.put(URL, json=_corpo(), headers=SENHA).json()["marcacao"]
    rec_id = item["recebimentos"][0]["id"]
    client.post("/api/recebimento/marcar-enviado", json={"itens": [{"chave": "10:1", "recId": rec_id}]}, headers=SENHA)
    assert _marc(client)["10:1"]["recebimentos"][0]["enviadoEm"]
    client.put(URL, json=_corpo(recId=rec_id, qtd="12"), headers=SENHA)
    rec = _marc(client)["10:1"]["recebimentos"][0]
    assert rec["qtd"] == 12.0 and rec["enviadoEm"] is None
    r = client.delete(URL, params={"pedido_id": 10, "num_item": 1, "rec_id": rec_id}, headers=SENHA)
    assert r.status_code == 200 and r.json()["marcacao"] is None
    assert _marc(client) == {}


def test_marcar_enviado_so_as_informadas(client):
    client.put(URL, json=_corpo(), headers=SENHA)
    item = client.put(URL, json=_corpo(qtd="5"), headers=SENHA).json()["marcacao"]
    primeira = item["recebimentos"][0]["id"]
    assert client.post("/api/recebimento/marcar-enviado", json={}, headers=SENHA).status_code == 400
    r = client.post("/api/recebimento/marcar-enviado", json={"itens": [{"chave": "10:1", "recId": primeira}, {"chave": "9:9", "recId": "x"}]}, headers=SENHA)
    assert r.json()["marcadas"] == 1
    recs = _marc(client)["10:1"]["recebimentos"]
    assert recs[0]["enviadoEm"] and not recs[1]["enviadoEm"]


def test_empresas_separadas(client):
    client.put(URL, json=_corpo(), headers=SENHA, params={"empresa_id": 1})
    assert _marc(client, 3) == {}


def test_migra_formato_antigo(client):
    import json
    arq = srv._receb_arquivo(1)
    arq.parent.mkdir(parents=True, exist_ok=True)
    arq.write_text(json.dumps({"7:2": {"pedidoId": 7, "numItem": 2, "flag": "parcial", "qtdRecebida": 3, "dtChegada": "2026-11-05",
                                       "qtdePedida": 8, "numPedido": "P7", "usuario": "Ana", "enviadoEm": None}}))
    item = _marc(client)["7:2"]
    assert item["qtdeBase"] == 8 and item["recebimentos"][0]["flag"] == "chegou" and item["recebimentos"][0]["qtd"] == 3
