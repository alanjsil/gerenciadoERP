"""Etiquetas da OF com QR assinado (HMAC) para baixa pelo APK - testes OFFLINE.

Nao abrem conexao com o Oracle: o cliente e' criado sem "with" (nao dispara o lifespan/pool) e so exercita
caminhos que falham na validacao do QR, antes de qualquer consulta. A gravacao de consumo continua testada
so na homologacao (ver CLAUDE.md).
"""
import pytest
from fastapi import HTTPException

import main as srv


@pytest.fixture(autouse=True)
def segredo_fixo(monkeypatch):
    monkeypatch.setattr(srv, "_etq_segredo", b"segredo-de-teste")


@pytest.fixture
def client():
    from starlette.testclient import TestClient
    return TestClient(srv.app)


def test_qr_ida_e_volta():
    qr = srv._etq_qr_montar(1, 123456, "22370043")
    assert qr.startswith("MZ1|E1|D123456|O22370043|S")
    assert srv._etq_qr_ler(qr) == {"empresaId": 1, "demandaId": 123456, "numOrdem": "22370043"}
    # espacos/quebra de linha que o leitor possa acrescentar nao atrapalham
    assert srv._etq_qr_ler("  " + qr + "\n")["demandaId"] == 123456


@pytest.mark.parametrize("campo,novo", [("D123456", "D123457"), ("E1", "E3"), ("O22370043", "O22370044")])
def test_qr_alterado_e_recusado(campo, novo):
    qr = srv._etq_qr_montar(1, 123456, "22370043").replace(campo, novo)
    with pytest.raises(HTTPException) as exc:
        srv._etq_qr_ler(qr)
    assert exc.value.status_code == 400
    assert "assinatura" in exc.value.detail


def test_qr_de_outro_segredo_e_recusado(monkeypatch):
    qr = srv._etq_qr_montar(1, 10, "1")
    monkeypatch.setattr(srv, "_etq_segredo", b"outro-servidor")
    with pytest.raises(HTTPException) as exc:
        srv._etq_qr_ler(qr)
    assert exc.value.status_code == 400


@pytest.mark.parametrize("texto", ["", "40.010.0151", "MZ1|E1|D1|O1", "MZ1|E1|D1|O1|Sabc", "MZ2|E1|D1|O1|S0123456789ABCDEF"])
def test_qr_fora_do_formato(texto):
    with pytest.raises(HTTPException) as exc:
        srv._etq_qr_ler(texto)
    assert exc.value.status_code == 400
    assert "não é uma etiqueta" in exc.value.detail


def test_rota_demanda_recusa_qr_invalido(client):
    r = client.get("/api/consumo-componentes/demanda", params={"qr": "MZ1|E1|D1|O1|S0000000000000000"})
    assert r.status_code == 400
    assert "assinatura" in r.json()["detail"]


def test_consumir_recusa_demanda_diferente_do_qr(client):
    qr = srv._etq_qr_montar(1, 555, "99")
    r = client.post("/api/consumo-componentes/consumir", json={"demandaId": 556, "qtde": 1, "qr": qr},
                    headers={"X-Senha-Controle": srv.CONTROLE_ORDENS_SENHAS["almox"]})
    assert r.status_code == 400
    assert "não confere" in r.json()["detail"]


def test_senha_do_app(client):
    assert client.post("/api/consumo-componentes/senha", headers={"X-Senha-Controle": "errada"}).status_code == 401
    r = client.post("/api/consumo-componentes/senha", headers={"X-Senha-Controle": srv.CONTROLE_ORDENS_SENHAS["almox"]})
    assert r.status_code == 200 and r.json()["papel"] == "almox"


def test_segredo_gerado_e_reaproveitado(monkeypatch, tmp_path):
    monkeypatch.setattr(srv, "_etq_segredo", None)
    monkeypatch.setattr(srv, "ETIQUETA_QR_DIR", tmp_path)
    monkeypatch.delenv("ETIQUETA_QR_SEGREDO", raising=False)
    s1 = srv._etq_segredo_obter()
    assert (tmp_path / "qr_segredo.txt").read_text(encoding="utf-8").encode() == s1
    monkeypatch.setattr(srv, "_etq_segredo", None)
    assert srv._etq_segredo_obter() == s1  # releitura do arquivo, nao gera outro
