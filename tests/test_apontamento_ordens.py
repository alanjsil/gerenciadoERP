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


def test_final_parcial_bloqueado_e_liberado_conforme_a_flag(monkeypatch):
    monkeypatch.setattr(srv, "APONT_PERMITE_FINAL_PARCIAL", False)  # não depender do .env
    p = srv._apont_parse(corpo(qtde=1, final=True), HOJE)
    e = erro_de(srv._apont_validar_contexto, ordem(), rot(), p)
    assert e.status_code == 400 and "FINAL" in e.detail
    monkeypatch.setattr(srv, "APONT_PERMITE_FINAL_PARCIAL", True)
    srv._apont_validar_contexto(ordem(), rot(), p)  # liberado (padrao)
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
        # O.ID, NUM_ORDEM, TIPO, FINAL, QTDE, QTDE_PENDENTE, R.SEQ, R.FINAL, R.APONTAMENTO, ORIGEM, DESCRICAO
        return (1, 670943, "OFA", 0, 44, 9, 10, 0, 1, "I", "ACABAMENTO")

    def fetchall(self):
        # roteiro: R.ID, SEQ, DESCRICAO, OBRIGATORIO, APONTAMENTO, FINAL, BOAS, REFUGO, N (saldo = 44 - 35 = 9)
        return [(676635, 10, "ACABAMENTO", 1, 1, 0, 35, 0, 1)]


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


def op(rot_id, seq, boas=0, refugo=0, final=0, n=None, obrigatorio=1, apontamento=1):
    return {"rotId": rot_id, "seq": seq, "descricao": f"OP{seq}", "obrigatorio": obrigatorio, "apontamento": apontamento,
            "final": final, "boas": float(boas), "refugo": float(refugo), "n": (1 if boas or refugo else 0) if n is None else n}


@pytest.mark.parametrize("qtde,roteiro,saldo,restante", [
    # uma operacao so'
    (44, [op(1, 10, boas=35)], 9, 9),
    (44, [op(1, 10, boas=50)], 0, 0),                                            # nunca negativo
    # OF 26404693 (homologacao, 2026-12-10): 10 e 20 finalizadas com 5 de 10 -> a 30 aceita 5, nao 10
    (10, [op(1, 10, boas=5, final=1), op(2, 20, boas=5, final=1), op(3, 30)], 5, 5),
    (10, [op(1, 10, boas=5, final=1), op(2, 20)], 5, 5),
    # anterior parcial SEM final: libera so' o que ela produziu, mas ainda falta o lote todo
    (10, [op(1, 10, boas=5), op(2, 20)], 5, 10),
    (10, [op(1, 10, boas=5), op(2, 20, boas=3)], 2, 7),
    # anterior sem nada apontado: nada liberado
    (10, [op(1, 10), op(2, 20)], 0, 10),
    # refugo anterior sai do lote (OF 27679610)
    (300, [op(1, 10, boas=200, refugo=100, final=1), op(2, 20)], 200, 200),
    # operacao opcional ou sem apontamento nao limita a seguinte
    (10, [op(1, 10, obrigatorio=0), op(2, 20)], 10, 10),
    (10, [op(1, 10, apontamento=0), op(2, 20)], 10, 10),
    (10, [op(1, 10, boas=5, final=1), op(2, 20, apontamento=0), op(3, 30)], 5, 5),
    # finalizada sem nenhum apontamento: nao ha' quantidade para limitar
    (10, [op(1, 10, final=1), op(2, 20)], 10, 10),
    # operacao ja finalizada nao tem saldo
    (10, [op(1, 10, boas=5, final=1)], 0, 0),
])
def test_saldo_da_operacao(qtde, roteiro, saldo, restante):
    r = srv._apont_saldos(qtde, roteiro)[roteiro[-1]["rotId"]]
    assert (r["saldo"], r["restante"]) == (saldo, restante)


def test_caso_da_homologacao_recusa_10_na_ultima_operacao():
    roteiro = [op(1, 10, boas=5, final=1), op(2, 20, boas=5, final=1), op(3, 30)]
    r = {"final": 0, "origem": "I", "apontamento": 1, **srv._apont_saldos(10, roteiro)[3]}
    e = erro_de(srv._apont_validar_contexto, ordem(), r, {"qtde": 10, "refugo": 0, "final": True})
    assert e.status_code == 400 and "maior que o saldo" in e.detail
    srv._apont_validar_contexto(ordem(), r, {"qtde": 5, "refugo": 0, "final": True})


def test_final_com_anterior_ainda_aberta_e_final_parcial(monkeypatch):
    monkeypatch.setattr(srv, "APONT_PERMITE_FINAL_PARCIAL", False)
    r = {"final": 0, "origem": "I", "apontamento": 1, **srv._apont_saldos(10, [op(1, 10, boas=5), op(2, 20)])[2]}
    e = erro_de(srv._apont_validar_contexto, ordem(), r, {"qtde": 5, "refugo": 0, "final": True})
    assert e.status_code == 400 and "FINAL" in e.detail
    r0 = {"final": 0, "origem": "I", "apontamento": 1, **srv._apont_saldos(10, [op(1, 10), op(2, 20)])[2]}
    assert "Aguardando a operação anterior (10 OP10)" in srv._apont_bloqueio(ordem(), r0)


def test_apontar_final_parcial_respeita_a_flag(monkeypatch):
    ordem = {"final": 0, "tipo": "OFA"}
    rot = {"final": 0, "origem": "I", "apontamento": 1, "saldo": 9.0}
    monkeypatch.setattr(srv, "APONT_PERMITE_FINAL_PARCIAL", False)
    with pytest.raises(srv.HTTPException) as e:
        srv._apont_validar_contexto(ordem, rot, {"qtde": 5, "refugo": 0, "final": True})
    assert e.value.status_code == 400 and "bloqueado neste servidor" in e.value.detail
    srv._apont_validar_contexto(ordem, rot, {"qtde": 9, "refugo": 0, "final": True})          # total: passa
    srv._apont_validar_contexto(ordem, rot, {"qtde": 5, "refugo": 0, "final": False})         # parcial sem Final: passa
    monkeypatch.setattr(srv, "APONT_PERMITE_FINAL_PARCIAL", True)
    srv._apont_validar_contexto(ordem, rot, {"qtde": 5, "refugo": 0, "final": True})          # liberado (padrao)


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
