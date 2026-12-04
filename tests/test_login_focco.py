"""Login do Focco (login_focco.py): contrato offline, sem Oracle (a conferencia no ERP e' trocada por um falso)."""
import time
from datetime import datetime, timedelta

import pytest

import login_focco as lf
import main as srv  # registra as rotas em oracle_server.app (inclui /api/login-focco)


class _Cur:
    def __init__(self, codigo, linha):
        self.codigo, self.linha = codigo, linha

    def callfunc(self, nome, tipo, args):
        assert nome == "FOCCO3I.BR_UTL_USUARIOS.AUTENTICA"
        return self.codigo

    def execute(self, sql, binds=None):
        self.binds = binds

    def fetchone(self):
        return self.linha


class _Conn:
    def __init__(self, cur):
        self.cur, self.fechada = cur, False

    def cursor(self):
        return self.cur

    def close(self):
        self.fechada = True


@pytest.fixture(autouse=True)
def _limpo():
    lf._sessoes.clear()
    lf._falhas.clear()
    yield
    lf._sessoes.clear()
    lf._falhas.clear()


def _usar(monkeypatch, codigo="OK_02", linha=(7, "ALAN", "Alan Teste", 1, 0, None)):
    conn = _Conn(_Cur(codigo, linha))
    monkeypatch.setattr(lf, "_conferir_no_erp", lambda obter, l, s: (codigo, linha if codigo in ("OK_01", "OK_02") else None))
    return conn


def test_login_ok_devolve_token_e_sessao_vale(client, monkeypatch):
    _usar(monkeypatch)
    r = client.post("/api/login-focco", json={"usuario": " alan ", "senha": "x"})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["ok"] and j["login"] == "ALAN" and j["ttlSegundos"] == 7200 and j["token"]
    s = client.get("/api/login-focco/sessao", headers={"X-Focco-Token": j["token"]})
    assert s.status_code == 200 and s.json()["login"] == "ALAN"
    assert 7000 < s.json()["restanteSegundos"] <= 7200


def test_senha_errada_401_mensagem_unica(client, monkeypatch):
    _usar(monkeypatch, codigo="ERRO_02")
    r = client.post("/api/login-focco", json={"usuario": "alan", "senha": "x"})
    assert r.status_code == 401 and r.json()["detail"] == "Usuário ou senha incorretos."


@pytest.mark.parametrize("linha,trecho", [
    ((7, "ALAN", "A", 0, 0, None), "inativo"),
    ((7, "ALAN", "A", 1, 1, None), "bloqueado"),
    ((7, "ALAN", "A", 1, 0, datetime.now() - timedelta(days=2)), "vencido"),
])
def test_usuario_inativo_bloqueado_ou_vencido_403(client, monkeypatch, linha, trecho):
    _usar(monkeypatch, linha=linha)
    r = client.post("/api/login-focco", json={"usuario": "alan", "senha": "x"})
    assert r.status_code == 403 and trecho in r.json()["detail"]


def test_entrada_invalida_400(client):
    assert client.post("/api/login-focco", json={"usuario": "", "senha": "x"}).status_code == 400
    assert client.post("/api/login-focco", json={"usuario": "a", "senha": ""}).status_code == 400
    assert client.post("/api/login-focco", json={"usuario": "a" * 30, "senha": "x"}).status_code == 400


def test_excesso_de_falhas_429(client, monkeypatch):
    _usar(monkeypatch, codigo="ERRO_02")
    for _ in range(lf.MAX_FALHAS):
        assert client.post("/api/login-focco", json={"usuario": "alan", "senha": "x"}).status_code == 401
    assert client.post("/api/login-focco", json={"usuario": "alan", "senha": "x"}).status_code == 429


def test_sem_grant_503(client, monkeypatch):
    def _erro(obter, l, s):
        raise Exception("ORA-00942: table or view does not exist")
    monkeypatch.setattr(lf, "_conferir_no_erp", _erro)
    assert client.post("/api/login-focco", json={"usuario": "alan", "senha": "x"}).status_code == 503


def test_sessao_expira_e_sair_descarta(client):
    t = lf.abrir_sessao({"login": "ALAN", "nome": "A", "id": 1, "superUsuario": False})
    assert lf.exigir_sessao(t)["login"] == "ALAN"
    lf._sessoes[t]["expira"] = time.monotonic() - 1
    assert client.get("/api/login-focco/sessao", headers={"X-Focco-Token": t}).status_code == 401
    t2 = lf.abrir_sessao({"login": "ALAN", "nome": "A", "id": 1, "superUsuario": False})
    assert client.post("/api/login-focco/sair", headers={"X-Focco-Token": t2}).status_code == 200
    assert client.get("/api/login-focco/sessao", headers={"X-Focco-Token": t2}).status_code == 401


def test_sem_token_401(client):
    assert client.get("/api/login-focco/sessao").status_code == 401


def test_modal_html_servido(client):
    r = client.get("/api/login-focco/modal")
    assert r.status_code == 200 and "focco-formLogin" in r.text
