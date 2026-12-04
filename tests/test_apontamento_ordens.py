"""Apontamento de Ordens - testes OFFLINE (sem Oracle).

Cobrem o que e' nosso: validacao da entrada, regra de bloqueio por operacao, traducao de erros do ERP e o caminho de
gravacao com um pool/cursor FALSOS (confere os binds enviados ao bloco PL/SQL e a idempotencia por token). A gravacao
de verdade so' e' testada na homologacao (ver Claude outputs/funcao-apontamento-ordens.md).
"""
from contextlib import contextmanager
from datetime import date, datetime

import pytest
from fastapi import HTTPException

import main as srv

HOJE = date(2026, 11, 30)


def corpo(**kw):
    base = {"rotId": 676635, "qtde": 1, "funcionarioId": 3832, "data": "2026-11-30"}
    base.update(kw)
    return base


def erro_de(fn, *a, **k):
    with pytest.raises(HTTPException) as exc:
        fn(*a, **k)
    return exc.value


# ---------------------------------------------------------------- _apont_parse
def test_parse_ok_e_normalizacao():
    p = srv._apont_parse(corpo(qtde="2,5", usuario="  Ana<script> ", final=True), HOJE)
    assert p["qtde"] == 2.5 and p["refugo"] == 0 and p["final"] is True
    assert p["data"] == date(2026, 11, 30) and p["usuario"] == "Anascript"
    assert p["motivoId"] is None


@pytest.mark.parametrize("kw,trecho", [
    ({"qtde": 0}, "quantidade produzida"),
    ({"qtde": -1}, "inválido"),
    ({"qtde": "abc"}, "numérico"),
    ({"qtde": "nan"}, "inválido"),
    ({"funcionarioId": None}, "funcionário"),
    ({"rotId": None}, "rotId"),
    ({"data": "30/11/2026"}, "Data inválida"),
    ({"data": "2026-12-05"}, "futura"),
    ({"data": "2025-10-01"}, "dias no passado"),
    ({"qtde": 0, "refugo": 0}, "quantidade produzida"),
])
def test_parse_recusa(kw, trecho):
    e = erro_de(srv._apont_parse, corpo(**kw), HOJE)
    assert e.status_code == 400 and trecho in e.detail


def test_parse_refugo_exige_motivo_e_causa_e_opcional():
    assert "motivo" in erro_de(srv._apont_parse, corpo(refugo=1), HOJE).detail
    p = srv._apont_parse(corpo(refugo=1, motivoId=47), HOJE)
    assert p["motivoId"] == 47 and p["causaId"] is None
    p = srv._apont_parse(corpo(refugo=1, motivoId=47, causaId=10), HOJE)
    assert p["causaId"] == 10
    # so refugo, sem produzir nada: vale (o ERP tem apontamento so de refugo)
    assert srv._apont_parse(corpo(qtde=0, refugo=2, motivoId=47), HOJE)["refugo"] == 2


# ---------------------------------------------------------------- bloqueio / contexto
def ordem(**kw):
    o = {"id": 1, "numOrdem": 100, "tipo": "OFA", "final": 0, "qtde": 44.0, "pendente": 9.0}
    o.update(kw)
    return o


def rot(**kw):
    r = {"seq": 10, "final": 0, "apontamento": 1, "origem": "I", "descricao": "ACABAMENTO", "saldo": 9.0}
    r.update(kw)
    return r


@pytest.mark.parametrize("o,r,trecho", [
    (ordem(final=1), rot(), "OF encerrada"),
    (ordem(tipo="OFE"), rot(), "só OFA/OFM"),
    (ordem(tipo="OFP"), rot(), "só OFA/OFM"),
    (ordem(), rot(final=1), "já finalizada"),
    (ordem(), rot(origem="T"), "terceiro"),
    (ordem(), rot(apontamento=0), "sem apontamento"),
    (ordem(), rot(saldo=0), "Sem saldo"),
])
def test_bloqueio(o, r, trecho):
    assert trecho in srv._apont_bloqueio(o, r)


def test_sem_bloqueio_e_validacao_de_contexto():
    assert srv._apont_bloqueio(ordem(), rot()) == ""
    p = srv._apont_parse(corpo(qtde=9, final=True), HOJE)
    srv._apont_validar_contexto(ordem(), rot(), p)  # final com o saldo todo: ok


def test_contexto_recusa_acima_do_saldo_e_bloqueada():
    p = srv._apont_parse(corpo(qtde=8, refugo=2, motivoId=1), HOJE)
    e = erro_de(srv._apont_validar_contexto, ordem(), rot(), p)
    assert e.status_code == 400 and "maior que o saldo" in e.detail
    e = erro_de(srv._apont_validar_contexto, ordem(final=1), rot(), srv._apont_parse(corpo(), HOJE))
    assert e.status_code == 409


def test_final_parcial_bloqueado_por_padrao_e_liberado_por_flag(monkeypatch):
    p = srv._apont_parse(corpo(qtde=1, final=True), HOJE)
    e = erro_de(srv._apont_validar_contexto, ordem(), rot(), p)
    assert e.status_code == 400 and "FINAL" in e.detail
    monkeypatch.setattr(srv, "APONT_PERMITE_FINAL_PARCIAL", True)
    srv._apont_validar_contexto(ordem(), rot(), p)  # liberado para testar na homologacao
    # parcial sem "final" nunca foi problema
    monkeypatch.setattr(srv, "APONT_PERMITE_FINAL_PARCIAL", False)
    srv._apont_validar_contexto(ordem(), rot(), srv._apont_parse(corpo(qtde=1), HOJE))


# ---------------------------------------------------------------- traducao de erros
class ErroOra(Exception):
    pass


@pytest.mark.parametrize("msg,status,trecho", [
    ("DPY-4024: call timeout of 45000 ms exceeded", 504, "nada foi gravado"),
    ("ORA-03156: OCI call timed out", 504, "nada foi gravado"),
    ("ORA-20012: A OF já foi encerrada.\nORA-06512: em line 12", 409, "encerrada"),
    ("ORA-20011: Operação de outra empresa.", 400, "outra empresa"),
    ("ORA-20017: Erro ao baixar", 409, "Erro ao baixar"),
    ("ORA-01403: dados não encontrados", 404, "já tenha sido estornado"),
    ("ORA-06550: line 1\nPLS-00201: identifier 'FOCCO3I.X' must be declared", 500, "schema.sql"),
    ("ORA-20999: ¬Erro de estoque NEGATIVO: O item 30.010.1473 ficará com o estoque negativo de -1,00000.¬", 409, "estoque NEGATIVO"),
    ("ORA-20999: ¬O mês 10/2025 está fechado para movimentações.¬", 409, "fechado"),
])
def test_traducao_de_erros(msg, status, trecho):
    e = srv._apont_traduzir_erro(ErroOra(msg))
    assert e.status_code == status and trecho in e.detail


# ---------------------------------------------------------------- rotas (sem banco)
SENHA = None


@pytest.fixture
def client():
    from starlette.testclient import TestClient
    return TestClient(srv.app)  # sem "with": nao dispara o lifespan (pool Oracle)


@pytest.fixture
def cab_senha():
    return {"X-Focco-Token": srv.login_focco.abrir_sessao({"login": "ANA", "nome": "Ana Teste", "id": 1, "superUsuario": False})}


def test_rotas_exigem_login_focco(client):
    assert client.post("/api/apontamento/apontar", json=corpo()).status_code == 401
    assert client.post("/api/apontamento/apontar", json=corpo(), headers={"X-Focco-Token": "errado"}).status_code == 401
    assert client.post("/api/apontamento/estornar", json={"movtoId": 1}).status_code == 401


def test_rotas_validam_entrada_antes_de_tocar_no_banco(client, cab_senha):
    r = client.post("/api/apontamento/apontar", json=corpo(qtde=0), headers=cab_senha)
    assert r.status_code == 400 and "quantidade" in r.json()["detail"]
    r = client.post("/api/apontamento/estornar", json={}, headers=cab_senha)
    assert r.status_code == 400
    assert client.get("/api/apontamento/ordem", params={"num_ordem": "abc def"}).status_code == 400


class FakeVar:
    def __init__(self):
        self.v = None

    def getvalue(self, i=0):
        return self.v


class FakeCursorEscrita:
    def __init__(self, log):
        self.log = log
        self.ult = ""

    def var(self, tipo):
        return FakeVar()

    def execute(self, sql, binds=None):
        self.ult = sql
        self.log.append((sql, binds))
        if "o_movto_id" in (binds or {}):
            binds["o_movto_id"].v = 685400
            binds["o_lcto"].v = 4493100

    def fetchone(self):
        return (36.0, 8.0, 0)


class FakeConn:
    def __init__(self, log):
        self.log = log
        self.call_timeout = None
        self.commits = 0
        self.fechada = False

    def cursor(self):
        return FakeCursorEscrita(self.log)

    def commit(self):
        self.commits += 1

    def rollback(self):
        pass

    def close(self):
        self.fechada = True


class FakePool:
    def __init__(self):
        self.log = []
        self.conn = FakeConn(self.log)

    def acquire(self):
        return self.conn

    def drop(self, conn):
        pass


class FakeCursorLeitura:
    def execute(self, sql, binds=None):
        pass

    def fetchone(self):
        # O.ID, NUM_ORDEM, TIPO, FINAL, QTDE, QTDE_PENDENTE, R.SEQ, R.FINAL, R.APONTAMENTO, ORIGEM, DESCRICAO, APONTADO,
        # REFUGO DAS OPERACOES ANTERIORES (0 aqui: saldo = 44 - 0 - 35 = 9)
        return (1, 670943, "OFA", 0, 44, 9, 10, 0, 1, "I", "ACABAMENTO", 35, 0)


@contextmanager
def fake_db_cursor(*a, **k):
    yield None, FakeCursorLeitura()


def test_apontar_grava_com_os_binds_certos_e_e_idempotente(client, cab_senha, monkeypatch):
    pool = FakePool()
    monkeypatch.setattr(srv, "_consumo_pool_obter", lambda: pool)
    monkeypatch.setattr(srv, "db_cursor", fake_db_cursor)
    srv._apont_tokens.clear()
    hoje = date.today().isoformat()
    corpo_ok = corpo(qtde=9, refugo=0, final=True, data=hoje, usuario="Ana", token="tok-1")

    r = client.post("/api/apontamento/apontar", json=corpo_ok, headers=cab_senha)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["ok"] and j["movtoId"] == 685400 and j["lcto"] == 4493100
    assert j["ordem"] == {"qtdeEntregue": 36.0, "qtdePendente": 8.0, "final": 0}

    sql, binds = pool.log[0]
    assert "DB_MAN_ORDENS_MOVTO.DO_INSERT" in sql and "INCLUI_BAIXA_AUTOMATICA_APONT" in sql
    assert binds["rot_id"] == 676635 and binds["qtde"] == 9 and binds["eh_final"] == 1 and binds["func_id"] == 3832
    assert binds["usuario"] == "MAZI_APONT-ANA" and isinstance(binds["dt"], datetime)
    assert binds["empresa_id"] == 1 and binds["motivo_id"] is None
    assert pool.conn.call_timeout == srv.APONT_CALL_TIMEOUT_MS and pool.conn.commits == 1 and pool.conn.fechada

    # o mesmo token (duplo clique / reenvio apos erro de rede) devolve a resposta sem gravar de novo
    n = len(pool.log)
    r2 = client.post("/api/apontamento/apontar", json=corpo_ok, headers=cab_senha)
    assert r2.status_code == 200 and r2.json()["repetido"] is True and len(pool.log) == n


def test_apontar_recusa_acima_do_saldo_sem_gravar(client, cab_senha, monkeypatch):
    pool = FakePool()
    monkeypatch.setattr(srv, "_consumo_pool_obter", lambda: pool)
    monkeypatch.setattr(srv, "db_cursor", fake_db_cursor)
    r = client.post("/api/apontamento/apontar", json=corpo(qtde=10, data=date.today().isoformat()), headers=cab_senha)  # saldo = 44-35 = 9
    assert r.status_code == 400 and "saldo" in r.json()["detail"]
    assert pool.log == []


@pytest.mark.parametrize("qtde,ref_ant,apontado,saldo", [
    (44, 0, 35, 9),      # sem refugo
    (44, 4, 35, 5),      # o refugo das operacoes anteriores sai do lote (sem isso a OF com refugo nunca fecha)
    (44, 0, 50, 0),      # nunca negativo
])
def test_saldo_da_operacao_desconta_refugo_anterior(qtde, ref_ant, apontado, saldo):
    class Cur:
        def execute(self, sql, binds=None):
            pass

        def fetchone(self):
            return (1, 670943, "OFA", 0, qtde, 9, 20, 0, 1, "I", "ACABAMENTO", apontado, ref_ant)

    ordem, rot = srv._apont_ler_contexto(Cur(), 1, 1)
    assert rot["saldo"] == saldo and rot["refugoAnterior"] == ref_ant


def test_apontar_final_parcial_e_bloqueado_por_padrao(monkeypatch):
    ordem = {"final": 0, "tipo": "OFA"}
    rot = {"final": 0, "origem": "I", "apontamento": 1, "saldo": 9.0}
    monkeypatch.setattr(srv, "APONT_PERMITE_FINAL_PARCIAL", False)
    with pytest.raises(srv.HTTPException) as e:
        srv._apont_validar_contexto(ordem, rot, {"qtde": 5, "refugo": 0, "final": True})
    assert e.value.status_code == 400 and "travou" in e.value.detail
    srv._apont_validar_contexto(ordem, rot, {"qtde": 9, "refugo": 0, "final": True})          # total: passa
    srv._apont_validar_contexto(ordem, rot, {"qtde": 5, "refugo": 0, "final": False})         # parcial sem Final: passa
    monkeypatch.setattr(srv, "APONT_PERMITE_FINAL_PARCIAL", True)
    srv._apont_validar_contexto(ordem, rot, {"qtde": 5, "refugo": 0, "final": True})          # liberado pelo .env


@pytest.mark.parametrize("ordem,rot", [
    ({"final": 1, "tipo": "OFA"}, {"final": 0, "origem": "I", "apontamento": 1, "saldo": 9}),
    ({"final": 0, "tipo": "OFE"}, {"final": 0, "origem": "I", "apontamento": 1, "saldo": 9}),
    ({"final": 0, "tipo": "OFA"}, {"final": 1, "origem": "I", "apontamento": 1, "saldo": 9}),
    ({"final": 0, "tipo": "OFA"}, {"final": 0, "origem": "T", "apontamento": 1, "saldo": 9}),
    ({"final": 0, "tipo": "OFA"}, {"final": 0, "origem": "I", "apontamento": 0, "saldo": 9}),
    ({"final": 0, "tipo": "OFA"}, {"final": 0, "origem": "I", "apontamento": 1, "saldo": 0}),
])
def test_bloqueios_de_apontamento_devolvem_409(ordem, rot):
    with pytest.raises(srv.HTTPException) as e:
        srv._apont_validar_contexto(ordem, rot, {"qtde": 1, "refugo": 0, "final": False})
    assert e.value.status_code == 409


def test_estornar_so_da_tela_por_padrao_e_confere_remocao(client, cab_senha, monkeypatch):
    pool = FakePool()
    monkeypatch.setattr(srv, "_consumo_pool_obter", lambda: pool)

    class CursorEstorno(FakeCursorEscrita):
        def fetchone(self):
            return (0,)  # o apontamento nao existe mais depois do estorno

    pool.conn.cursor = lambda: CursorEstorno(pool.log)
    r = client.post("/api/apontamento/estornar", json={"movtoId": 685393, "usuario": "Ana"}, headers=cab_senha)
    assert r.status_code == 200 and r.json() == {"ok": True, "movtoId": 685393}
    sql, binds = pool.log[0]
    assert "EXCLUI_BAIXA_AUTOMATICA" in sql and binds["so_da_tela"] == 1 and binds["prefixo"] == "MAZI_APONT-"

    class CursorAindaExiste(FakeCursorEscrita):
        def fetchone(self):
            return (1,)

    pool.conn.cursor = lambda: CursorAindaExiste(pool.log)
    r = client.post("/api/apontamento/estornar", json={"movtoId": 685393}, headers=cab_senha)
    assert r.status_code == 409 and "não removeu" in r.json()["detail"]
