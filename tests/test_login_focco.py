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


# ---------- permissao por programa (2026-12-11) ----------

def _sessao(id_=7):
    return lf.abrir_sessao({"login": "ALAN", "nome": "A", "id": id_, "superUsuario": False})


@pytest.mark.parametrize("linhas,acesso,gravacao", [
    ([], False, False),                                  # sem a tela
    ([("U", 0, 0)], True, True),                         # direto, com gravacao
    ([("G", 0, 0)], True, True),                         # por grupo, com gravacao
    ([("U", 1, 0)], True, False),                        # so' leitura
    ([("U", 1, 0), ("G", 1, 0)], True, False),           # todas as origens so' leitura
    ([("U", 1, 0), ("G", 0, 0)], True, True),            # conflito: a mais permissiva vence (ex.: ALAN em FEST0111)
    ([("G", 0, 1)], False, False),                       # menu bloqueado no ERP
    ([(None, None, None)], True, True),                  # NULL = 0
])
def test_decidir_permissao(linhas, acesso, gravacao):
    r = lf.decidir_permissao(linhas)
    assert (r["acesso"], r["gravacao"]) == (acesso, gravacao)


def test_exigir_permissao_libera_e_devolve_sessao(monkeypatch):
    monkeypatch.setattr(lf, "_consultar_permissao", lambda o, u, p: [("G", 0, 0)])
    monkeypatch.setattr(lf, "_obter_conexao", lambda: None)
    s = lf.exigir_permissao(_sessao(), lf.PROG_APONTAMENTO)
    assert s["login"] == "ALAN"


@pytest.mark.parametrize("linhas,trecho", [
    ([], "não tem permissão"),
    ([("U", 1, 0)], "somente leitura"),
    ([("U", 0, 1)], "bloqueada"),
])
def test_exigir_permissao_nega_403(monkeypatch, linhas, trecho):
    monkeypatch.setattr(lf, "_consultar_permissao", lambda o, u, p: linhas)
    monkeypatch.setattr(lf, "_obter_conexao", lambda: None)
    with pytest.raises(lf.HTTPException) as e:
        lf.exigir_permissao(_sessao(), lf.PROG_CONSUMO, descricao="Requisição de Itens")
    assert e.value.status_code == 403 and trecho in e.value.detail and "FEST0111" in e.value.detail


def test_exigir_permissao_sem_token_401():
    with pytest.raises(lf.HTTPException) as e:
        lf.exigir_permissao(None, lf.PROG_CONSUMO)
    assert e.value.status_code == 401


def test_exigir_permissao_falha_fechada_503(monkeypatch):
    def _erro(o, u, p):
        raise Exception("ORA-00942: table or view does not exist")
    monkeypatch.setattr(lf, "_consultar_permissao", _erro)
    monkeypatch.setattr(lf, "_obter_conexao", lambda: None)
    with pytest.raises(lf.HTTPException) as e:
        lf.exigir_permissao(_sessao(), lf.PROG_APONTAMENTO)
    assert e.value.status_code == 503


def test_login_devolve_permissoes(client, monkeypatch):
    _usar(monkeypatch)
    monkeypatch.setattr(lf, "_consultar_permissao", lambda o, u, p: [("U", 1, 0)] if p == lf.PROG_CONSUMO else [("G", 0, 0)])
    r = client.post("/api/login-focco", json={"usuario": "alan", "senha": "x"})
    assert r.status_code == 200
    assert r.json()["permissoes"] == {
        "FEST0111": {"acesso": True, "gravacao": False},
        "FPRD0201": {"acesso": True, "gravacao": True},
    }


def test_rotas_que_gravam_negam_sem_permissao(client, monkeypatch):
    monkeypatch.setattr(lf, "_consultar_permissao", lambda o, u, p: [])
    monkeypatch.setattr(lf, "_obter_conexao", lambda: None)
    h = {"X-Focco-Token": _sessao()}
    assert client.post("/api/consumo-componentes/consumir", json={"demandaId": 1, "qtde": 1}, headers=h).status_code == 403
    assert client.post("/api/apontamento/apontar", json={"rotId": 1, "qtde": 1}, headers=h).status_code == 403
    assert client.post("/api/apontamento/estornar", json={"movtoId": 1}, headers=h).status_code == 403

