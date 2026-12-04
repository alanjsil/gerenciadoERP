"""Consumo de componentes da OF (Relatorios > PPCP > Consumo de Componentes).

Testes OFFLINE: nada aqui toca o Oracle (pool de consumo falso via monkeypatch). A gravacao de verdade
so foi validada na homologacao (ver Claude outputs/funcao-consumo-componentes.md).
"""
import oracledb
import pytest
from fastapi import HTTPException

import main as srv


SENHA_PCP = srv.CONTROLE_ORDENS_SENHAS["pcp"]  # so' para o /senha do APK (_consumo_senha_ok)


def _cab(login="ALAN"):
    """Header de uma sessao valida do login do Focco (o consumo grava o login validado)."""
    return {"X-Focco-Token": srv.login_focco.abrir_sessao({"login": login, "nome": "Teste", "id": 1, "superUsuario": False})}


class _Var:
    def __init__(self, v=None):
        self.v = v

    def getvalue(self, i=0):
        return self.v


class _CursorFalso:
    def __init__(self, erro=None):
        self.erro = erro
        self.sql = None
        self.binds = None

    def var(self, tipo):
        return _Var(1)

    def execute(self, sql, binds):
        self.sql, self.binds = sql, binds
        if self.erro:
            raise self.erro


class _ConnFalsa:
    def __init__(self, erro=None):
        self.cur = _CursorFalso(erro)
        self.commits = 0
        self.rollbacks = 0
        self.fechada = False
        self.call_timeout = None

    def cursor(self):
        return self.cur

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1

    def close(self):
        self.fechada = True


class _PoolFalso:
    def __init__(self, conn):
        self.conn = conn

    def acquire(self):
        return self.conn


@pytest.fixture
def pool_falso(monkeypatch):
    def montar(erro=None):
        conn = _ConnFalsa(erro)
        monkeypatch.setattr(srv, "CONSUMO_USER", "X")
        monkeypatch.setattr(srv, "CONSUMO_PASS", "Y")
        monkeypatch.setattr(srv, "_consumo_pool_obter", lambda: _PoolFalso(conn))
        srv._consumo_tokens.clear()
        return conn

    return montar


def _erro_oracle(texto):
    return oracledb.DatabaseError(texto)


def test_limpa_msg_erp_tira_marcadores():
    msg = "ORA-20999: ¬O item X ficaria com o estoque negativo de -3.¬ ORA-06512: at ..."
    assert srv._consumo_limpa_msg_erp(msg) == "O item X ficaria com o estoque negativo de -3."


def test_traduzir_erro_codigos():
    assert srv._consumo_traduzir_erro(_erro_oracle("ORA-20004: Quantidade inválida")).status_code == 400
    assert srv._consumo_traduzir_erro(_erro_oracle("ORA-20002: OF encerrada")).status_code == 409
    assert srv._consumo_traduzir_erro(_erro_oracle("ORA-20999: ¬sem saldo¬")).status_code == 409
    assert srv._consumo_traduzir_erro(_erro_oracle("ORA-00054: busy")).status_code == 409
    assert srv._consumo_traduzir_erro(_erro_oracle("ORA-00942: table or view does not exist")).status_code == 500


def test_senha_errada_401():
    with pytest.raises(HTTPException) as e:
        srv._consumo_senha_ok("senha-errada")
    assert e.value.status_code == 401
    with pytest.raises(HTTPException):
        srv._consumo_senha_ok(None)


def test_senha_aceita_pcp_e_almox():
    assert srv._consumo_senha_ok(SENHA_PCP) == "pcp"
    assert srv._consumo_senha_ok(srv.CONTROLE_ORDENS_SENHAS["almox"]) == "almox"


def test_rota_sem_senha_401(client):
    r = client.post("/api/consumo-componentes/consumir", json={"demandaId": 1, "qtde": 1})
    assert r.status_code == 401


def test_rota_desativada_sem_usuario_503(client, monkeypatch):
    monkeypatch.setattr(srv, "CONSUMO_USER", None)
    r = client.post("/api/consumo-componentes/consumir", json={"demandaId": 1, "qtde": 1},
                    headers=_cab())
    assert r.status_code == 503


@pytest.mark.parametrize("corpo", [{"qtde": 1}, {"demandaId": "abc", "qtde": 1}, {"demandaId": 1, "qtde": 0},
                                   {"demandaId": 1, "qtde": -2}, {"demandaId": 1, "qtde": "x"}])
def test_rota_corpo_invalido_400(client, corpo):
    r = client.post("/api/consumo-componentes/consumir", json=corpo, headers=_cab())
    assert r.status_code == 400


def test_rota_sucesso_comita_e_devolve_conexao(client, pool_falso):
    conn = pool_falso()
    r = client.post("/api/consumo-componentes/consumir", json={"demandaId": 7, "qtde": "2,5"},
                    headers=_cab())
    assert r.status_code == 200, r.text
    assert r.json()["ok"] is True
    assert conn.commits == 1 and conn.rollbacks == 0 and conn.fechada
    assert conn.cur.binds["qtde"] == 2.5
    assert conn.cur.binds["usuario"] == "ALAN"


def test_rota_erro_do_erp_faz_rollback_e_409(client, pool_falso):
    conn = pool_falso(_erro_oracle("ORA-20999: ¬O item X ficaria com o estoque negativo de -3.¬"))
    r = client.post("/api/consumo-componentes/consumir", json={"demandaId": 7, "qtde": 1},
                    headers=_cab())
    assert r.status_code == 409
    assert "estoque negativo" in r.json()["detail"]
    assert conn.commits == 0 and conn.rollbacks == 1 and conn.fechada


def test_token_repetido_nao_grava_duas_vezes(client, pool_falso):
    conn = pool_falso()
    h = _cab()
    corpo = {"demandaId": 7, "qtde": 1, "token": "abc123"}
    r1 = client.post("/api/consumo-componentes/consumir", json=corpo, headers=h)
    r2 = client.post("/api/consumo-componentes/consumir", json=corpo, headers=h)
    assert r1.status_code == 200 and r2.status_code == 200
    assert r2.json().get("repetido") is True
    assert conn.commits == 1


def test_token_invalido_401(client):
    r = client.post("/api/consumo-componentes/consumir", json={"demandaId": 1, "qtde": 1},
                    headers={"X-Focco-Token": "inventado"})
    assert r.status_code == 401


def test_sugestao_termo_curto_nao_consulta(client):
    r = client.get("/api/consumo-componentes/ordens-sugestao", params={"termo": "2", "empresa_id": 1})
    assert r.status_code == 200 and r.json() == {"itens": []}


def test_sugestao_numero_vira_faixas_sem_to_char(monkeypatch):
    from contextlib import contextmanager

    visto = {}

    class Cur:
        def execute(self, sql, binds):
            visto["sql"], visto["binds"] = sql, binds

        def fetchall(self):
            return [(22520771, "OFA", "30.010.1306", "ITEM TESTE")]

    @contextmanager
    def cursor_falso(*a, **k):
        yield None, Cur()

    monkeypatch.setattr(srv, "db_cursor", cursor_falso)
    r = srv.consumo_componentes_ordens_sugestao(termo="225", empresa_id=1)
    assert r["itens"][0]["numOrdem"] == 22520771
    assert "TO_CHAR" not in visto["sql"].upper()
    assert visto["binds"]["lo8"] == 22500000 and visto["binds"]["hi8"] == 22599999
    assert visto["binds"]["lo6"] == 225000 and visto["binds"]["hi6"] == 225999


def test_sugestao_por_codigo_de_item(monkeypatch):
    from contextlib import contextmanager

    visto = {}

    class Cur:
        def execute(self, sql, binds):
            visto["binds"] = binds

        def fetchall(self):
            return []

    @contextmanager
    def cursor_falso(*a, **k):
        yield None, Cur()

    monkeypatch.setattr(srv, "db_cursor", cursor_falso)
    srv.consumo_componentes_ordens_sugestao(termo="30.010", empresa_id=1)
    assert visto["binds"]["cod"] == "30.010%"


def test_listar_numero_invalido_400(client):
    r = client.get("/api/consumo-componentes/ordem", params={"num_ordem": "a b;c", "empresa_id": 1})
    assert r.status_code == 400
