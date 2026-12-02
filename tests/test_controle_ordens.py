"""Controle de Ordens (PCP/Almoxarife): marcas compartilhadas em JSON (/api/controle-ordens/*).
Grava num diretorio temporario; a consulta ao Oracle da limpeza e' substituida por um conjunto fixo."""
from datetime import date

import pytest

import main as srv

PCP = {"X-Senha-Controle": srv.CONTROLE_ORDENS_SENHAS["pcp"]}
ALMOX = {"X-Senha-Controle": srv.CONTROLE_ORDENS_SENHAS["almox"]}


@pytest.fixture(autouse=True)
def _dir_temp(tmp_path, monkeypatch):
    monkeypatch.setattr(srv, "CONTROLE_ORDENS_DIR", tmp_path / "controle")


def _url(num="100"):
    return f"/api/controle-ordens/{num}"


def _lista(client, emp=1):
    return client.get("/api/controle-ordens", params={"empresa_id": emp}).json()["ordens"]


def test_marcar_exige_a_senha_do_proprio_papel(client):
    body = {"marcado": True}
    assert client.put(_url(), params={"papel": "pcp"}, json=body).status_code == 401
    assert client.put(_url(), params={"papel": "pcp"}, json=body, headers={"X-Senha-Controle": "x"}).status_code == 401
    # a senha do almoxarife nao marca como PCP (e vice-versa)
    assert client.put(_url(), params={"papel": "pcp"}, json=body, headers=ALMOX).status_code == 401
    assert client.put(_url(), params={"papel": "almox"}, json=body, headers=PCP).status_code == 401
    assert _lista(client) == {}


def test_validacoes_de_entrada(client):
    assert client.put(_url(), params={"papel": "chefe"}, json={"marcado": True}, headers=PCP).status_code == 400
    assert client.put(_url("ab cd"), params={"papel": "pcp"}, json={"marcado": True}, headers=PCP).status_code == 400
    assert client.put(_url(), params={"papel": "pcp"}, json={}, headers=PCP).status_code == 400
    assert client.put(_url(), params={"papel": "pcp"}, json={"marcado": "sim"}, headers=PCP).status_code == 400


def test_marcar_desmarcar_e_ordem_sem_marca_some_do_arquivo(client):
    r = client.put(_url(), params={"papel": "pcp"}, json={"marcado": True}, headers=PCP)
    assert r.status_code == 200 and "em" in r.json()["registro"]["pcp"]
    client.put(_url(), params={"papel": "almox"}, json={"marcado": True}, headers=ALMOX)
    assert set(_lista(client)["100"]) == {"pcp", "almox"}

    client.put(_url(), params={"papel": "pcp"}, json={"marcado": False}, headers=PCP)
    assert set(_lista(client)["100"]) == {"almox"}
    r = client.put(_url(), params={"papel": "almox"}, json={"marcado": False}, headers=ALMOX)
    assert r.json()["registro"] is None and _lista(client) == {}


def test_empresas_nao_se_misturam(client):
    client.put(_url(), params={"papel": "pcp", "empresa_id": 3}, json={"marcado": True}, headers=PCP)
    assert "100" in _lista(client, 3) and _lista(client, 1) == {}


def test_limpar_exige_senha_do_pcp(client):
    assert client.post("/api/controle-ordens/limpar").status_code == 401
    assert client.post("/api/controle-ordens/limpar", headers=ALMOX).status_code == 401


def test_limpar_remove_so_as_encerradas(client, monkeypatch):
    for n in ("1", "2", "3"):
        client.put(_url(n), params={"papel": "pcp"}, json={"marcado": True}, headers=PCP)
    monkeypatch.setattr(srv, "_numeros_ordens_abertas", lambda emp: {"1", "3"})
    r = client.post("/api/controle-ordens/limpar", headers=PCP)
    assert r.status_code == 200 and r.json() == {"removidas": ["2"], "mantidas": 2}
    assert set(_lista(client)) == {"1", "3"}


def test_limpar_aborta_se_a_consulta_voltar_vazia(client, monkeypatch):
    # consulta vazia = provavel falha, nao "zero ordens abertas": nao pode apagar as marcas de todo mundo
    client.put(_url("1"), params={"papel": "pcp"}, json={"marcado": True}, headers=PCP)
    monkeypatch.setattr(srv, "_numeros_ordens_abertas", lambda emp: set())
    assert client.post("/api/controle-ordens/limpar", headers=PCP).status_code == 500
    assert set(_lista(client)) == {"1"}


@pytest.mark.parametrize("hoje,ultima,esperado", [
    (date(2026, 11, 30), None, True),                          # segunda, nunca limpou
    (date(2026, 12, 2), None, False),                          # quarta, nunca limpou: espera a segunda
    (date(2026, 11, 30), "2026-11-30", False),                 # ja limpou hoje
    (date(2026, 11, 30), "2026-11-23", True),                  # segunda, ultima faz 7 dias
    (date(2026, 12, 2), "2026-11-25", True),                   # servidor desligado na segunda: 7+ dias
    (date(2026, 12, 2), "2026-11-30", False),                  # quarta, limpou na segunda
    (date(2026, 11, 30), "lixo", True),                        # data ilegivel = como se nunca tivesse limpado
])
def test_limpeza_vencida(monkeypatch, hoje, ultima, esperado):
    class DataFixa(date):
        @classmethod
        def today(cls):
            return hoje

    monkeypatch.setattr(srv, "date", DataFixa)
    assert srv._limpeza_controle_vencida(ultima) is esperado
