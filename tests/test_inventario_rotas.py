"""Testes offline do App de Contagem de Inventario (inventario_rotas.py): sem Oracle, com cursor falso.

Rodar: pytest tests/test_inventario_rotas.py -q
Testa Inventario/inventario_rotas.py (o modulo que o oracle_server.py carrega; a versao antiga em backend/ foi removida). O import e' pelo caminho (tests/_inventario_import.py); nao depende de main/oracle_server.
Rotas do painel (/inventario/api/*) exigem a sessao do portal: o teste forja o cookie assinado com INV_CHAVE_SESSAO.
"""
import base64
import contextlib
import hashlib
import hmac
import time

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from _inventario_import import rotas as _rotas

inv = _rotas()


def _norm(sql: str) -> str:
    """SQL em uma linha e sem o prefixo de schema (a versao do portal escreve MAZI_CONSUMO.INV_*)."""
    return " ".join(sql.split()).replace("MAZI_CONSUMO.", "")


def _lanc(**kw):
    base = dict(idLocal="11111111-2222-3333-4444-555555555555", codEmpresa=1, codDeposito="1", corredor="A1",
                codItem="30.010.1816", mascara="-", qtd=5, nrContagem=1, contador="Maria  Silva", dispositivo="CEL1",
                naoCadastrado=False, descDigitada=None, cancelado=False, dtRegistro="2026-12-19T08:30:00Z")
    base.update(kw)
    return inv.Lancamento(**base)


class CursorFalso:
    """Simula INV_CONTAGEM em memoria o suficiente para processar_lancamento."""
    def __init__(self, linhas=None, itens=None):
        self.linhas = linhas if linhas is not None else []  # dicts com idLocal, cancelado, contador, nr, emp, dep, cor
        self.itens = itens or {}  # (empresa, codItem) -> {mascaras} da INV_ITEM (vazio = item desconhecido do servidor)
        self.executados = []
        self._res = None

    def execute(self, sql, params=None):
        self.executados.append((sql, params))
        s = _norm(sql)
        if s.startswith("SELECT CANCELADO"):
            achou = [l for l in self.linhas if l["idLocal"] == params[0]]
            self._res = (achou[0]["cancelado"],) if achou else None
        elif s.startswith("SELECT MASCARA FROM INV_ITEM"):
            self._lista = [(m,) for m in self.itens.get((params[0], params[1]), set())]
        elif s.startswith("SELECT 1 FROM INV_CONTAGEM"):
            emp, dep, cor, ctd, nr = params
            achou = [l for l in self.linhas if (l["emp"], l["dep"], l["cor"], l["contador"], l["nr"], l["cancelado"])
                     == (emp, dep, cor, ctd, nr, "N")]
            self._res = (1,) if achou else None
        elif s.startswith("UPDATE"):
            for l in self.linhas:
                if l["idLocal"] == params[0]:
                    l["cancelado"] = "S"
        elif s.startswith("INSERT"):
            self.linhas.append(dict(idLocal=params[0], emp=params[1], dep=params[2], cor=params[3],
                                    nr=params[6], contador=params[7], cancelado=params[11]))

    def fetchone(self):
        return self._res

    def fetchall(self):
        return getattr(self, "_lista", [])


class LeituraFalsa:
    """Simula o usuario de leitura (FOCCO3I): depositos, empresas, saldo e custo."""
    def __init__(self, depositos=None, saldo=None, custo=None, falhar=False):
        self.depositos = depositos if depositos is not None else [
            (1, "1", "MATERIA PRIMA"), (1, "3", "EXPEDICAO"), (1, "10", "[INATIVO]PRE-MONTAGEM"), (1, "900", "NAO USAR")]
        self.saldo, self.custo, self.falhar, self._res = saldo or [], custo or [], falhar, []
        self.consultas = []

    def execute(self, sql, params=None):
        if self.falhar:
            raise RuntimeError("ERP fora do ar")
        s = _norm(sql)
        self.consultas.append(s)
        if "FROM FOCCO3I.TALMOXARIFADOS" in s:
            self._res = list(self.depositos)
        elif "FROM FOCCO3I.TEMPRESAS" in s:
            self._res = [(1, "MAZI MAQUINAS"), (3, "MAZI AUTOMOTIVA")]
        elif s.startswith("WITH est AS"):
            self._res = list(self.saldo)
        elif s.startswith("WITH cest AS"):
            self._res = list(self.custo)
        else:
            self._res = []

    def fetchall(self):
        return self._res


def _db_leitura(leitura):
    @contextlib.contextmanager
    def db_cursor(call_timeout_ms=None):
        yield None, leitura
    return db_cursor


@pytest.fixture(autouse=True)
def _limpa_cache_depositos():
    inv._cache_depositos.update(ts=0.0, dados=None)
    yield
    inv._cache_depositos.update(ts=0.0, dados=None)


# ---- validacao -------------------------------------------------------------------------------------------------

def test_lancamento_valido():
    assert inv.validar_lancamento(_lanc()) is None


@pytest.mark.parametrize("kw", [
    dict(idLocal="x"), dict(codEmpresa=9), dict(nrContagem=4), dict(codDeposito=" "), dict(corredor="x" * 21),
    dict(qtd=-1), dict(qtd=1.2345), dict(contador=""), dict(naoCadastrado=True, descDigitada=" "),
])
def test_lancamento_invalido(kw):
    assert inv.validar_lancamento(_lanc(**kw)) is not None


def test_qtd_zero_e_decimal_ok():
    assert inv.validar_lancamento(_lanc(qtd=0)) is None
    assert inv.validar_lancamento(_lanc(qtd=2.5)) is None


def test_normalizar_contador_e_data():
    assert inv.normalizar_contador("  maria   silva ") == "MARIA SILVA"
    d = inv.converter_data("2026-12-19T08:30:00Z")
    assert d.tzinfo is None and d.hour == 8
    d2 = inv.converter_data("2026-12-19T08:30:00-03:00")
    assert d2.tzinfo is None


# ---- processamento ---------------------------------------------------------------------------------------------

def test_insere_e_reenvio_e_duplicado():
    cur = CursorFalso()
    assert inv.processar_lancamento(cur, _lanc()) == ("ok", None)
    assert len(cur.linhas) == 1 and cur.linhas[0]["contador"] == "MARIA SILVA"
    assert inv.processar_lancamento(cur, _lanc()) == ("duplicado", None)  # idempotente
    assert len(cur.linhas) == 1


def test_cancelamento_marca_e_nao_apaga():
    cur = CursorFalso()
    inv.processar_lancamento(cur, _lanc())
    assert inv.processar_lancamento(cur, _lanc(cancelado=True)) == ("cancelado", None)
    assert len(cur.linhas) == 1 and cur.linhas[0]["cancelado"] == "S"
    assert inv.processar_lancamento(cur, _lanc(cancelado=True)) == ("duplicado", None)


def test_rf03_mesma_pessoa_1a_e_2a_no_corredor():
    cur = CursorFalso()
    inv.processar_lancamento(cur, _lanc())
    st, motivo = inv.processar_lancamento(cur, _lanc(idLocal="aaaaaaaa-0000-0000-0000-000000000002", nrContagem=2))
    assert st == "rejeitado" and "1ª e a 2ª" in motivo


def test_rf03_outra_pessoa_ou_outro_corredor_pode():
    cur = CursorFalso()
    inv.processar_lancamento(cur, _lanc())
    assert inv.processar_lancamento(cur, _lanc(idLocal="aaaaaaaa-0000-0000-0000-000000000002", nrContagem=2,
                                               contador="Joao"))[0] == "ok"
    assert inv.processar_lancamento(cur, _lanc(idLocal="aaaaaaaa-0000-0000-0000-000000000003", nrContagem=2,
                                               corredor="B2"))[0] == "ok"


def test_rf03_nao_vale_para_3a_nem_para_1a_cancelada():
    cur = CursorFalso()
    inv.processar_lancamento(cur, _lanc())
    assert inv.processar_lancamento(cur, _lanc(idLocal="aaaaaaaa-0000-0000-0000-000000000004", nrContagem=3))[0] == "ok"
    inv.processar_lancamento(cur, _lanc(cancelado=True))  # cancela a 1a
    assert inv.processar_lancamento(cur, _lanc(idLocal="aaaaaaaa-0000-0000-0000-000000000005", nrContagem=2))[0] == "ok"


def test_item_nao_cadastrado_grava_flag_e_descricao():
    cur = CursorFalso()
    st, _ = inv.processar_lancamento(cur, _lanc(naoCadastrado=True, descDigitada="Parafuso sem etiqueta"))
    assert st == "ok"
    ins = [p for (s, p) in cur.executados if s.lstrip().startswith("INSERT")][0]
    assert ins[9] == "S" and ins[10] == "Parafuso sem etiqueta"


def test_qtd_invalida_e_data_invalida_sao_rejeitadas():
    cur = CursorFalso()
    assert inv.processar_lancamento(cur, _lanc(qtd=-3))[0] == "rejeitado"
    assert inv.processar_lancamento(cur, _lanc(dtRegistro="ontem"))[0] == "rejeitado"
    assert cur.linhas == []


# ---- chaves ----------------------------------------------------------------------------------------------------

def test_chave_do_app_opcional(monkeypatch):
    monkeypatch.delenv("INVENTARIO_CHAVE", raising=False)
    inv.exigir_chave_app(None)  # sem chave configurada, qualquer um passa
    monkeypatch.setenv("INVENTARIO_CHAVE", "segredo")
    inv.exigir_chave_app("segredo")
    with pytest.raises(HTTPException) as e:
        inv.exigir_chave_app("errada")
    assert e.value.status_code == 401


def test_nivel_da_sessao_e_ordem():
    assert inv.NIVEIS == ("ver", "editar", "excluir")
    assert inv.ORDEM_NIVEL["ver"] < inv.ORDEM_NIVEL["editar"] < inv.ORDEM_NIVEL["excluir"]


# ---- rotas (app isolado, conexao falsa) -------------------------------------------------------------------------

class ConnFalsa:
    def __init__(self, cur):
        self._cur, self.commits, self.rollbacks, self.fechada = cur, 0, 0, False
        self.call_timeout = None

    def cursor(self):
        return self._cur

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1

    def close(self):
        self.fechada = True


CHAVE_SESSAO = "k" * 40


def _b64(s: str) -> str:
    return base64.urlsafe_b64encode(s.encode("utf-8")).decode().rstrip("=")


def cookie_sessao(nivel="editar", usuario="alan", nome="Alan", ts=None, chave=CHAVE_SESSAO):
    """Cookie `inv_sessao` como o painel assina (mesmo formato de gerar_token em criar_router_inventario)."""
    corpo = f"abc123.{_b64(nivel + '|' + str(int(ts if ts is not None else time.time())))}.{_b64(usuario + '|' + nome)}"
    return corpo + "." + hmac.new(chave.encode(), corpo.encode(), hashlib.sha256).hexdigest()


class CursorMisto:
    """Cursor unico de leitura do router: consultas ao Focco vao para `leitura`, as das tabelas INV_*/VW_INV_* para `cur`
    (na versao do portal o painel le as duas coisas pelo mesmo db_cursor; so a gravacao usa o pool de escrita)."""
    _ERP = ("FOCCO3I.", "WITH est AS", "WITH cest AS")

    def __init__(self, cur, leitura):
        self._cur, self._leitura, self._alvo = cur, leitura, None

    def execute(self, sql, *a, **k):
        s = _norm(sql)
        self._alvo = self._leitura if any(m in s for m in self._ERP) else self._cur
        return self._alvo.execute(sql, *a, **k)

    def __getattr__(self, nome):  # fetchone / fetchall / executemany... do ultimo alvo
        return getattr(self._alvo if self._alvo is not None else self._cur, nome)


class ConnLeituraFalsa:
    call_timeout = None


class PoolFalso:
    def __init__(self, fabrica):
        self._fabrica = fabrica

    def acquire(self):
        return self._fabrica()


def _cliente(cur, monkeypatch, leitura=None, nivel="editar"):
    """App isolado com o router real do Inventario. nivel=None -> sem cookie de sessao."""
    import oracledb
    for k in ("INVENTARIO_CHAVE", "METAS_DB_USER", "METAS_DB_PASS", "INV_LEITURA_USER", "INV_LEITURA_PASS",
              "INV_DB_USER", "INV_DB_PASS", "FECHAMENTO_CHAVE_SESSAO"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("INV_CHAVE_SESSAO", CHAVE_SESSAO)
    monkeypatch.setenv("DB_CONSUMO_USER", "u")
    monkeypatch.setenv("DB_CONSUMO_PASSWORD", "p")
    leitura = leitura or LeituraFalsa()
    conns = []

    def obter():
        c = ConnFalsa(cur)
        conns.append(c)
        return c

    monkeypatch.setattr(oracledb, "create_pool", lambda **kw: PoolFalso(obter))
    app = FastAPI()
    misto = CursorMisto(cur, leitura)

    @contextlib.contextmanager
    def db_cursor(call_timeout_ms=None):
        yield ConnLeituraFalsa(), misto

    app.include_router(inv.criar_router_inventario(db_cursor, log_evento=lambda *a, **k: None, rota_api=lambda f: f))
    cli = TestClient(app, follow_redirects=False)
    if nivel:
        cli.cookies.set("inv_sessao", cookie_sessao(nivel), path="/inventario")
    return cli, conns


def test_rota_sync_lote_mistura_resultados(monkeypatch):
    cur = CursorFalso()
    cli, conns = _cliente(cur, monkeypatch)
    ok = _lanc().model_dump()
    ruim = _lanc(idLocal="bbbbbbbb-0000-0000-0000-000000000009", qtd=-1).model_dump()
    r = cli.post("/api/inventario/sync", json={"lancamentos": [ok, ruim, ok]})
    assert r.status_code == 200
    st = [x["status"] for x in r.json()["resultados"]]
    assert st == ["ok", "rejeitado", "duplicado"]
    assert conns[0].commits == 1 and conns[0].fechada


def test_rota_sync_lote_grande_413(monkeypatch):
    cli, _ = _cliente(CursorFalso(), monkeypatch)
    item = _lanc().model_dump()
    r = cli.post("/api/inventario/sync", json={"lancamentos": [item] * (inv.MAX_LOTE_SYNC + 1)})
    assert r.status_code == 413


def test_rotas_do_app_nao_expoem_saldo_nem_custo(monkeypatch):
    # contagem cega (RN01): o que vai para o celular (itens, depositos, resposta do sync) nao leva saldo nem custo
    class CursorItens:
        def execute(self, sql, params=None):
            self.sql = " ".join(sql.split())
        def fetchall(self):
            return [("30.010.1816", "-", "PARAFUSO", "UN")]
    cli, _ = _cliente(CursorItens(), monkeypatch)
    itens = cli.get("/api/inventario/itens", params={"empresa_id": 1}).json()
    assert set(itens["itens"][0]) == {"codItem", "mascara", "descricao", "unidade"}
    deps = cli.get("/api/inventario/depositos", params={"empresa_id": 1}).json()
    assert all(set(d) == {"codigo", "descricao"} for d in deps)
    r = cli.post("/api/inventario/sync", json={"lancamentos": [_lanc().model_dump()]})
    assert all(set(x) <= {"idLocal", "status", "motivo"} for x in r.json()["resultados"])
    import inspect
    fonte = inspect.getsource(inv.criar_router_inventario)
    trecho = fonte[fonte.index('"SELECT COD_ITEM, MASCARA, DESCRICAO, UNIDADE FROM MAZI_CONSUMO.INV_ITEM'):][:140]
    assert "CUSTO" not in trecho and "SLD_ERP" not in trecho


# ---- depositos reais ---------------------------------------------------------------------------------------------

@pytest.mark.parametrize("desc,esperado", [
    ("MATERIA PRIMA E COMPONENTES", True), ("[INATIVO]PRÉ-MONTAGEM", False), ("[INATIVO] X", False),
    ("INATIVO - MAZI MAQUINAS ELABORAÇÃO", False), ("NAO USAR", False), ("nao usar", False), (None, True),
])
def test_deposito_ativo(desc, esperado):
    assert inv.deposito_ativo(desc) is esperado


def test_ler_depositos_so_ativos_e_cache():
    leitura = LeituraFalsa()
    d = inv.ler_depositos(_db_leitura(leitura))
    assert d[1] == {"1": "MATERIA PRIMA", "3": "EXPEDICAO"} and d[3] == {} and d[5] == {}
    inv.ler_depositos(_db_leitura(leitura))
    assert len(leitura.consultas) == 1  # segunda chamada veio do cache


def test_ler_depositos_erp_fora_usa_ultima_lista_boa_ou_503():
    with pytest.raises(HTTPException) as e:
        inv.ler_depositos(_db_leitura(LeituraFalsa(falhar=True)))
    assert e.value.status_code == 503
    inv.ler_depositos(_db_leitura(LeituraFalsa()))
    inv._cache_depositos["ts"] = 0.0  # expira
    assert inv.ler_depositos(_db_leitura(LeituraFalsa(falhar=True)))[1]["1"] == "MATERIA PRIMA"


def test_rota_depositos_ordem_numerica(monkeypatch):
    leitura = LeituraFalsa(depositos=[(1, "10", "B"), (1, "2", "A"), (1, "100", "C"), (1, "1", "D")])
    cli, _ = _cliente(CursorFalso(), monkeypatch, leitura)
    r = cli.get("/api/inventario/depositos", params={"empresa_id": 1}).json()
    assert [d["codigo"] for d in r] == ["1", "2", "10", "100"]
    assert cli.get("/api/inventario/depositos", params={"empresa_id": 9}).status_code == 400


def test_sync_recusa_deposito_que_nao_existe_no_erp(monkeypatch):
    cur = CursorFalso()
    cli, _ = _cliente(cur, monkeypatch)
    lote = [_lanc(idLocal="aaaaaaaa-0000-0000-0000-00000000000%d" % i, codDeposito=d).model_dump()
            for i, d in enumerate(["1", "01", "001", "10", "3"], 1)]
    r = cli.post("/api/inventario/sync", json={"lancamentos": lote}).json()["resultados"]
    assert [x["status"] for x in r] == ["ok", "rejeitado", "rejeitado", "rejeitado", "ok"]  # 10 e' [INATIVO]
    assert "não existe" in r[1]["motivo"]


def test_cancelar_nao_depende_de_deposito_valido():
    cur = CursorFalso(linhas=[dict(idLocal="11111111-2222-3333-4444-555555555555", cancelado="N", contador="X",
                                   nr=1, emp=1, dep="01", cor="A1")])
    st, _ = inv.processar_lancamento(cur, _lanc(codDeposito="01", cancelado=True), {1: {"1": "X"}})
    assert st == "cancelado"


# ---- saldo/custo do ERP e acuracidade ---------------------------------------------------------------------------

def test_montar_saldo_e_custo():
    saldo, custo = inv.montar_saldo_e_custo(
        [("A", "-", "1", 5, "MATERIA PRIMA"), ("A", "-", "1", 2.5, "MATERIA PRIMA"),   # duplicidade soma
         ("A", "-", "3", 4, "EXPEDICAO"), ("B", "X", "1", 3, "MP"),
         ("C", "-", "10", 9, "[INATIVO]X"),                                           # deposito inativo fora
         ("D", "-", "1", 1, "MP"), ("D", "-", "1", -1, "MP")],                        # soma zero some
        [("A", "-", 2, 3.0), ("A", "-", 1, 5.0), ("A", "-", 1, 7.0), ("B", "X", 3, 1.5)])
    assert saldo == {("A", "-", "1"): 7.5, ("A", "-", "3"): 4.0, ("B", "X", "1"): 3.0}
    assert custo == {("A", "-"): 7.0, ("B", "X"): 1.5}  # PRI menor vence; na mesma fonte, o maior


def test_calcular_kpis():
    k = inv.calcular_kpis([
        dict(itensErp=10, valorErp=1000, avaliados=8, iguais=6, sobraVlr=20, faltaVlr=-30, valorErpAvaliado=800,
             aguarda3=1, naoContados=2, naoContadosVlr=200),
        dict(itensErp=5, valorErp=500, avaliados=2, iguais=2, sobraVlr=0, faltaVlr=0, valorErpAvaliado=100,
             aguarda3=0, naoContados=0, naoContadosVlr=0)])
    assert k["avaliados"] == 10 and k["iguais"] == 8 and k["acuracidadeItens"] == 80.0
    assert k["difLiquidaVlr"] == -10.0 and k["difAbsolutaVlr"] == 50.0
    assert k["acuracidadeValor"] == round(100 * (1 - 50 / 900), 2)
    assert k["valorErp"] == 1500.0 and k["naoContados"] == 2


def test_calcular_kpis_sem_base_nao_divide_por_zero():
    k = inv.calcular_kpis([])
    assert k["acuracidadeItens"] is None and k["acuracidadeValor"] is None


def test_acuracidade_valor_nunca_fica_negativa():
    k = inv.calcular_kpis([dict(avaliados=1, iguais=0, sobraVlr=500, faltaVlr=0, valorErpAvaliado=100)])
    assert k["acuracidadeValor"] == 0.0


class CursorCongelar:
    def __init__(self, itens_na_base=10):
        self.itens, self.executados, self.lotes, self._res = itens_na_base, [], [], None

    def execute(self, sql, params=None):
        self.executados.append(_norm(sql))
        self._res = (self.itens,)

    def executemany(self, sql, dados):
        self.lotes.append((_norm(sql), list(dados)))

    def fetchone(self):
        return self._res


def test_congelar_exige_sessao_com_nivel_editar(monkeypatch):
    sem, conns = _cliente(CursorCongelar(), monkeypatch, nivel=None)
    assert sem.post("/inventario/api/saldo/congelar", json={}).status_code == 403
    ver, conns2 = _cliente(CursorCongelar(), monkeypatch, nivel="ver")
    r = ver.post("/inventario/api/saldo/congelar", json={})
    assert r.status_code == 403 and 'nível "editar"' in r.json()["detail"]
    assert conns == [] and conns2 == []


def test_congelar_exige_base_gerada(monkeypatch):
    cur = CursorCongelar(itens_na_base=0)
    cli, conns = _cliente(cur, monkeypatch)
    r = cli.post("/inventario/api/saldo/congelar", json={"empresas": [1]})
    assert r.status_code == 409 and "base" in r.json()["detail"]
    assert conns[0].rollbacks == 1 and conns[0].commits == 0 and cur.lotes == []


def test_congelar_grava_saldo_e_custo(monkeypatch):
    cur = CursorCongelar()
    leitura = LeituraFalsa(saldo=[("A", "-", "1", 7, "MP"), ("B", "-", "1", 3, "MP")], custo=[("A", "-", 1, 2.5)])
    cli, conns = _cliente(cur, monkeypatch, leitura)
    r = cli.post("/inventario/api/saldo/congelar", json={"empresas": [1]})
    assert r.status_code == 200
    assert r.json()["saldoPorEmpresa"]["1"] == {"linhas": 2, "depositos": 1, "itens": 2, "semCusto": 1}
    assert conns[0].commits == 1
    assert any(e.startswith("DELETE FROM INV_SALDO") for e in cur.executados)
    sqls = [l[0] for l in cur.lotes]
    assert any(x.startswith("INSERT INTO INV_SALDO") for x in sqls) and any(x.startswith("UPDATE INV_ITEM SET CUSTO") for x in sqls)


# ---- painel com saldo congelado ----------------------------------------------------------------------------------

class CursorPainel:
    """Responde so o suficiente para o painel; cada consulta devolve linhas conforme um trecho do SQL."""
    def __init__(self, com_saldo=True):
        self.com_saldo, self._res, self.sqls = com_saldo, [], []

    def execute(self, sql, params=None):
        s = _norm(sql)
        self.sqls.append(s)
        self._res = []
        if "FROM INV_SALDO s GROUP BY" in s and self.com_saldo:
            self._res = [(1, 3, None, 2)]
        elif "FROM VW_INV_ERP WHERE COD_EMPRESA IN" in s and "GROUP BY COD_EMPRESA, COD_DEPOSITO" in s:
            self._res = [(1, "1", 10, 1000, 8, 6, 20, -30, 800, 1, 2, 200)]
        elif s.startswith("SELECT COUNT(*) FROM INV_CONTAGEM"):
            self._res = [(0,)]

    def fetchall(self):
        return self._res

    def fetchone(self):
        return self._res[0] if self._res else (0,)


def test_painel_sem_saldo_congelado_nao_consulta_a_view_do_erp(monkeypatch):
    cur = CursorPainel(com_saldo=False)
    cli, _ = _cliente(cur, monkeypatch)
    r = cli.get("/inventario/api/painel").json()
    assert r["kpis"]["total"] is None and r["porDeposito"] == [] and r["saldo"] == []
    assert not any("VW_INV_ERP" in s for s in cur.sqls)
    assert r["empresas"][0] == {"id": 1, "nome": "MAZI MAQUINAS"}
    assert {"empresa": 1, "codigo": "1", "descricao": "MATERIA PRIMA"} in r["depositos"]


def test_painel_com_saldo_calcula_acuracidade_e_diferenca(monkeypatch):
    cur = CursorPainel()
    cli, _ = _cliente(cur, monkeypatch)
    r = cli.get("/inventario/api/painel").json()
    t = r["kpis"]["total"]
    assert t["acuracidadeItens"] == 75.0 and t["difLiquidaVlr"] == -10.0 and t["difAbsolutaVlr"] == 50.0
    assert t["acuracidadeValor"] == round(100 * (1 - 50 / 800), 2)
    assert r["kpis"]["porEmpresa"][0]["empresa"] == 1
    assert r["porDeposito"][0]["acuracidadeItens"] == 75.0


def test_painel_segue_sem_nomes_se_o_erp_nao_responde(monkeypatch):
    cli, _ = _cliente(CursorPainel(), monkeypatch, LeituraFalsa(falhar=True))
    r = cli.get("/inventario/api/painel")
    assert r.status_code == 200 and r.json()["empresas"] == [] and r.json()["depositos"] == []


# ---- mascara ---------------------------------------------------------------------------------------------------

MASC = {(1, "MP60MAXX"): {"CANHAO COM GIRO", "CANHAO SEM GIRO"}}


def test_mascara_padrao_e_normalizacao():
    assert inv.normalizar_mascara(None) == "-" and inv.normalizar_mascara("  ") == "-"
    assert inv.normalizar_mascara(" CANHAO COM GIRO ") == "CANHAO COM GIRO"
    assert inv.Lancamento(**{**_lanc().model_dump(), "mascara": "-"}).mascara == "-"


def test_mascara_longa_demais_e_rejeitada():
    assert inv.validar_lancamento(_lanc(mascara="x" * 101)) is not None


def test_item_configuravel_exige_mascara():
    cur = CursorFalso(itens=MASC)
    st, motivo = inv.processar_lancamento(cur, _lanc(codItem="MP60MAXX", mascara="-"))
    assert st == "rejeitado" and "configurável" in motivo and cur.linhas == []


def test_item_configuravel_com_mascara_valida_grava_a_mascara():
    cur = CursorFalso(itens=MASC)
    assert inv.processar_lancamento(cur, _lanc(codItem="MP60MAXX", mascara="CANHAO COM GIRO"))[0] == "ok"
    ins = [p for (s, p) in cur.executados if s.lstrip().startswith("INSERT")][0]
    assert ins[14] == "CANHAO COM GIRO"


def test_item_configuravel_com_mascara_inexistente_e_rejeitado():
    cur = CursorFalso(itens=MASC)
    st, motivo = inv.processar_lancamento(cur, _lanc(codItem="MP60MAXX", mascara="OUTRA"))
    assert st == "rejeitado" and "inexistente" in motivo


def test_item_comum_nao_aceita_mascara():
    cur = CursorFalso(itens={(1, "30.010.1816"): {"-"}})
    st, motivo = inv.processar_lancamento(cur, _lanc(mascara="QUALQUER"))
    assert st == "rejeitado" and "não tem máscara" in motivo
    assert inv.processar_lancamento(CursorFalso(itens={(1, "30.010.1816"): {"-"}}), _lanc())[0] == "ok"


def test_item_desconhecido_do_servidor_e_aceito():
    # base regerada depois do download no celular: nao perde contagem
    assert inv.processar_lancamento(CursorFalso(), _lanc(codItem="NOVO", mascara="X"))[0] == "ok"


def test_nao_cadastrado_e_cancelamento_nao_conferem_mascara():
    cur = CursorFalso(itens=MASC)
    assert inv.processar_lancamento(cur, _lanc(codItem="MP60MAXX", naoCadastrado=True, descDigitada="x"))[0] == "ok"
    cur2 = CursorFalso(itens=MASC)
    assert inv.processar_lancamento(cur2, _lanc(idLocal="cccccccc-0000-0000-0000-000000000001",
                                                codItem="MP60MAXX", cancelado=True))[0] == "ok"


# ---- painel e pagina --------------------------------------------------------------------------------------------

def test_painel_exige_sessao_valida(monkeypatch):
    cli, conns = _cliente(CursorPainel(), monkeypatch, nivel=None)
    assert cli.get("/inventario/api/painel").status_code == 403
    for cookie in (cookie_sessao(chave="x" * 40),                      # assinatura de outra chave
                   cookie_sessao(ts=time.time() - 9 * 3600),           # vencida (sessao de 8 h)
                   cookie_sessao("root"),                              # nivel que nao existe
                   "lixo"):
        cli.cookies.set("inv_sessao", cookie, path="/inventario")
        assert cli.get("/inventario/api/painel").status_code == 403
    assert conns == []
    cli.cookies.set("inv_sessao", cookie_sessao("ver"), path="/inventario")
    assert cli.get("/inventario/api/painel").status_code == 200  # "ver" basta para o painel


def test_sem_chave_de_sessao_o_painel_fica_bloqueado(monkeypatch):
    cli, _ = _cliente(CursorPainel(), monkeypatch)
    # recria o router sem INV_CHAVE_SESSAO: nenhum cookie vale
    monkeypatch.delenv("INV_CHAVE_SESSAO")
    app = FastAPI()
    app.include_router(inv.criar_router_inventario(_db_leitura(LeituraFalsa()), log_evento=lambda *a, **k: None,
                                                   rota_api=lambda f: f))
    c2 = TestClient(app, follow_redirects=False)
    c2.cookies.set("inv_sessao", cookie_sessao("excluir"), path="/inventario")
    assert c2.get("/inventario/api/painel").status_code == 403


def test_eu_informa_nivel_e_se_grava(monkeypatch):
    cli, _ = _cliente(CursorPainel(), monkeypatch, nivel="ver")
    r = cli.get("/inventario/api/eu").json()
    assert r == {"usuario": "alan", "nome": "Alan", "nivel": "ver", "editar": False, "excluir": False, "gravacao": True}


def test_pagina_sem_sessao_vai_ao_portal(monkeypatch):
    cli, _ = _cliente(CursorPainel(), monkeypatch, nivel=None)
    r = cli.get("/inventario/")
    assert r.status_code == 303 and "pcp-inventario" in r.headers["location"]


def test_entrar_com_passe_invalido_recusa(monkeypatch):
    cli, _ = _cliente(CursorPainel(), monkeypatch, nivel=None)
    assert cli.get("/inventario/entrar", params={"passe": "x"}).status_code == 403


def test_pagina_inventario_serve_o_html(monkeypatch):
    assert (inv.PASTA / "index.html").exists() and (inv.PASTA / "corredores.html").exists()
    cli, _ = _cliente(CursorPainel(), monkeypatch)
    r = cli.get("/inventario/")
    assert r.status_code == 200 and "<html" in r.text.lower()


# ---- exportacao completa (CSV para lancar no ERP) --------------------------------------------------------------------
def test_classificar_exportacao_status():
    c = inv.classificar_exportacao
    assert c("CONFERIDO", 0, False, True) == ("CERTO", "1ª = 2ª")
    assert c("CONFERIDO", 3, False, True) == ("ERRADO", "1ª = 2ª")
    assert c("DECIDIDO NA 3A", -2, False, True) == ("ERRADO", "3ª contagem")
    assert c("ACEITO", 0, False, True) == ("CERTO", "Aceito manual")
    assert c("AGUARDA 3A", None, False, True) == ("AGUARDA DECISAO", "")  # desvio 12/2026: aceite manual ou 3a
    assert c("NAO CONTADO", None, False, True) == ("NAO CONTADO", "")
    assert c("CONFERIDO", 0, True, True)[0] == "NAO CADASTRADO"  # item fora da base: o status manda
    assert c("CONFERIDO", 0, False, False)[0] == "SEM SALDO ERP"  # empresa sem saldo congelado: nao julga certo/errado


def test_montar_linhas_exportacao():
    CABECALHO_EXPORTACAO, montar_linhas_exportacao = inv.CABECALHO_EXPORTACAO, inv.montar_linhas_exportacao
    # (emp, dep, cod, masc, desc, unid, nao_cad, sld, q1, q2, q3, final, dif, custo, vlr_erp, dif_vlr, situacao, motivo)
    linhas = [
        (1, "1", "A", "-", "Item A", "UN", "N", 10, 10, 10, None, 10, 0, 1.5, 15, 0, "CONFERIDO", None),
        (1, "1", "B", "-", "Item B", "UN", "N", 4, 5, 3, None, None, None, 2.25, 9, None, "AGUARDA 3A", None),
        (1, "19", "C", "M1", "Item C", "UN", "N", 7, None, None, None, None, None, 2, 14, None, "NAO CONTADO", None),
        (1, "19", "D", "-", "Digitado", None, "S", 0, 5, 5, None, 5, 5, 0, 0, 0, "CONFERIDO", None),
        (1, "19", "E", "-", "Item E", "UN", "N", 8, 8, 9, None, 9, 1, 1.1, 8.8, 1.1, "ACEITO", "contei de novo"),
    ]
    tab = montar_linhas_exportacao(linhas, {1})
    assert len(tab) == 5 and all(len(l) == len(CABECALHO_EXPORTACAO) for l in tab)
    por_cod = {l[2]: dict(zip(CABECALHO_EXPORTACAO, l)) for l in tab}
    a = por_cod["A"]
    assert a["Status"] == "CERTO" and a["Quantidade final"] == 10 and a["Custo"] == 1.5 and a["Máscara"] == ""
    b = por_cod["B"]
    assert b["Status"] == "AGUARDA DECISAO" and b["Quantidade final"] is None and b["Diferença (final − ERP)"] is None  # pendente
    c = por_cod["C"]  # nao contado = nao encontrado: final 0, a diferenca e' o saldo inteiro (qtd e R$)
    assert c["Status"] == "NAO CONTADO" and c["Máscara"] == "M1" and c["Quantidade final"] == 0
    assert c["Diferença (final − ERP)"] == -7 and c["Diferença R$"] == -14
    d = por_cod["D"]
    assert d["Status"] == "NAO CADASTRADO" and d["Quantidade final"] == 5
    e = por_cod["E"]
    assert e["Origem do resultado"] == "Aceito manual" and e["Motivo do aceite"] == "contei de novo"


# ---- desvio 12/2026: 2a contagem copiada da 1a ------------------------------------------------------------------
def test_classificar_exportacao_so_1a_copiada():
    c = inv.classificar_exportacao
    assert c("CONFERIDO", 0, False, True, True) == ("CERTO", "Só 1ª (2ª copiada)")
    assert c("CONFERIDO", -2, False, True, True) == ("ERRADO", "Só 1ª (2ª copiada)")
    assert c("CONFERIDO", 0, False, True, False) == ("CERTO", "1ª = 2ª")
    assert c("CONFERIDO", 0, False, False, True) == ("SEM SALDO ERP", "Só 1ª (2ª copiada)")


def test_montar_linhas_exportacao_com_coluna_copiada():
    cab = inv.CABECALHO_EXPORTACAO
    linhas = [
        (1, "1", "A", "-", "Item A", "UN", "N", 10, 8, 8, None, 8, -2, 1.5, 15, -3, "CONFERIDO", None, "S"),
        (1, "1", "B", "-", "Item B", "UN", "N", 5, 5, 5, None, 5, 0, 1, 5, 0, "CONFERIDO", None, "N"),
        (1, "1", "C", "-", "Item C", "UN", "N", 5, 5, 3, None, None, None, 1, 5, None, "AGUARDA 3A", None, "N"),
    ]
    por_cod = {l[2]: dict(zip(cab, l)) for l in inv.montar_linhas_exportacao(linhas, {1})}
    assert por_cod["A"]["Origem do resultado"] == "Só 1ª (2ª copiada)" and por_cod["A"]["Status"] == "ERRADO"
    assert por_cod["A"]["2ª contagem"] == 8 and por_cod["A"]["Quantidade final"] == 8
    assert por_cod["B"]["Origem do resultado"] == "1ª = 2ª"
    assert por_cod["C"]["Status"] == "AGUARDA DECISAO" and por_cod["C"]["Quantidade final"] is None


def test_sql_exportacao_le_a_coluna_copiada_por_ultimo():
    s = _norm(inv.SQL_EXPORTACAO)
    assert "e.COPIADA_2 FROM VW_INV_ERP e" in s


class CursorAceite:
    """Responde a leitura da VW_INV_COMPARACAO do aceite com (DIF, COPIADA_2) e registra o MERGE."""
    def __init__(self, linha):
        self.linha, self.sqls = linha, []

    def execute(self, sql, params=None):
        self.sqls.append(_norm(sql))

    def fetchone(self):
        return self.linha


ACEITE = {"empresa": 1, "deposito": "1", "codItem": "A", "mascara": "-", "qtd": 7, "motivo": "conferido no local"}


def test_aceite_recusa_item_so_com_a_1a(monkeypatch):
    cur = CursorAceite((0, "S"))
    cli, conns = _cliente(cur, monkeypatch)
    r = cli.post("/inventario/api/aceite", json=ACEITE)
    assert r.status_code == 409 and "só tem a 1ª" in r.json()["detail"]
    assert not any(x.startswith("MERGE") for x in cur.sqls) and conns[0].commits == 0
    assert "COPIADA_2" in cur.sqls[0]


def test_aceite_de_divergencia_real_grava(monkeypatch):
    cur = CursorAceite((3, "N"))
    cli, conns = _cliente(cur, monkeypatch)
    r = cli.post("/inventario/api/aceite", json=ACEITE)
    assert r.status_code == 200 and any(x.startswith("MERGE INTO INV_ACEITE") for x in cur.sqls)
    assert conns[0].commits == 1


def test_aceite_recusa_quando_1a_e_2a_conferem(monkeypatch):
    cli, _ = _cliente(CursorAceite((0, "N")), monkeypatch)
    r = cli.post("/inventario/api/aceite", json=ACEITE)
    assert r.status_code == 409 and "já conferem" in r.json()["detail"]


# ---- nao contados ------------------------------------------------------------------------------------------------

class CursorNaoContados:
    def __init__(self, linhas=()):
        self.linhas, self.chamadas = list(linhas), []

    def execute(self, sql, params=None):
        self.chamadas.append((_norm(sql), params))

    def fetchall(self):
        return self.linhas


def test_nao_contados_filtra_no_banco_e_nao_corta(monkeypatch):
    linha = (1, "19", "CSC12T", "-", 1, 1895.3, 1895.3, "SACADOR")
    cur = CursorNaoContados([linha] * 450)
    cli, _ = _cliente(cur, monkeypatch, nivel="ver")
    r = cli.get("/inventario/api/nao-contados?empresa=1&deposito=19")
    assert r.status_code == 200 and len(r.json()["itens"]) == 450
    assert r.json()["itens"][0]["deposito"] == "19"
    sql, binds = cur.chamadas[-1]
    assert binds == {"emp": 1, "dep": "19"} and "ROWNUM" not in sql
    assert "e.COD_EMPRESA = :emp" in sql and "e.COD_DEPOSITO = :dep" in sql


def test_nao_contados_sem_filtro_traz_todas_as_empresas(monkeypatch):
    cur = CursorNaoContados()
    cli, _ = _cliente(cur, monkeypatch)
    assert cli.get("/inventario/api/nao-contados").json() == {"itens": []}
    assert cur.chamadas[-1][1] == {}


def test_nao_contados_valida_filtro_e_exige_sessao(monkeypatch):
    cli, _ = _cliente(CursorNaoContados(), monkeypatch)
    assert cli.get("/inventario/api/nao-contados?empresa=9").status_code == 422
    assert cli.get("/inventario/api/nao-contados?deposito=19").status_code == 422
    sem, conns = _cliente(CursorNaoContados(), monkeypatch, nivel=None)
    assert sem.get("/inventario/api/nao-contados").status_code == 403 and conns == []


# ---- edicao de lancamento (quantidade / deposito) ---------------------------------------------------------------
@pytest.mark.parametrize("args,esperado", [
    (("1", 100, "1", 90, None), [("1", 90)]),                 # corrige a quantidade
    (("1", 100, "3", 30, 70), [("3", 30), ("1", 70)]),        # move uma parte
    (("1", 100, "3", 90, 0), [("3", 90)]),                    # move tudo, ja corrigindo
])
def test_planejar_edicao(args, esperado):
    assert inv.planejar_edicao(*args) == esperado


@pytest.mark.parametrize("args", [
    ("1", 100, "1", 100, None),     # nada mudou
    ("1", 100, "1", 60, 40),        # dividir sem trocar de deposito
    ("1", 100, "3", 0, 100),        # mover zero
    ("1", 100, "3", 30, None),      # mover sem dizer o que fica
    ("1", 100, "1", 1.0001, None),  # casas demais
])
def test_planejar_edicao_recusa(args):
    with pytest.raises(ValueError):
        inv.planejar_edicao(*args)


class CursorEdicao:
    """Um lancamento na INV_CONTAGEM; registra o que a rota de edicao grava. Sem saldo congelado (nada ajustado)."""
    def __init__(self, cancelado="N", congelado=None):
        self.cancelado, self.congelado = cancelado, congelado
        self.executados, self.rowcount, self._res = [], 0, None

    def execute(self, sql, params=None):
        s = _norm(sql)
        self.executados.append((s, params))
        self.rowcount = 0
        if s.startswith("SELECT COD_EMPRESA, COD_DEPOSITO, CORREDOR"):
            self._res = (1, "1", "A1", "30.010.1816", "-", 100, 1, "MARIA", "CEL1", "N", None, self.cancelado,
                         "2026-12-19 08:30:00")
        elif s.startswith("SELECT TO_CHAR(MAX(DT_CONGELADO)"):
            self._res = (self.congelado,)
        elif s.startswith("DELETE FROM INV_ACEITE"):
            self.rowcount = 1 if params[1] == "1" else 0

    def fetchone(self):
        return self._res

    def sqls(self, inicio):
        return [p for s, p in self.executados if s.startswith(inicio)]


def _editar(cli, **kw):
    corpo = dict(idLocal="11111111-2222-3333-4444-555555555555", deposito="3", qtd=30, resto=70, motivo="misturado")
    corpo.update(kw)
    return cli.post("/inventario/api/lancamento/editar", json=corpo)


def test_editar_move_parte_cancela_original_e_registra(monkeypatch, tmp_path):
    monkeypatch.setenv("INV_EDICOES_ARQ", str(tmp_path / "edicoes.jsonl"))
    cur = CursorEdicao()
    cli, conns = _cliente(cur, monkeypatch)
    r = _editar(cli)
    assert r.status_code == 200, r.text
    assert r.json()["aceitesDesfeitos"] == ["1"]
    assert len(cur.sqls("UPDATE INV_CONTAGEM SET CANCELADO")) == 1
    novas = cur.sqls("INSERT INTO INV_CONTAGEM")
    assert [(p[2], p[5]) for p in novas] == [("3", 30), ("1", 70)]
    # mantem corredor, contador, aparelho e a data da contagem
    assert all((p[3], p[7], p[8], p[13]) == ("A1", "MARIA", "CEL1", "2026-12-19 08:30:00") for p in novas)
    assert [p[1] for p in cur.sqls("DELETE FROM INV_ACEITE")] == ["1", "3"]
    ed = inv.ler_edicoes()[0]
    assert (ed["usuario"], ed["motivo"], ed["original"]["qtd"]) == ("alan", "misturado", 100.0)


@pytest.mark.parametrize("kw,codigo", [
    (dict(motivo="   "), 400),
    (dict(deposito="999"), 400),                 # nao existe no ERP
    (dict(deposito="10"), 400),                  # inativo
    (dict(deposito="1", qtd=100, resto=None), 400),
])
def test_editar_recusas_nao_gravam(monkeypatch, tmp_path, kw, codigo):
    monkeypatch.setenv("INV_EDICOES_ARQ", str(tmp_path / "edicoes.jsonl"))
    cur = CursorEdicao()
    cli, _ = _cliente(cur, monkeypatch)
    assert _editar(cli, **kw).status_code == codigo
    assert not cur.sqls("INSERT") and not cur.sqls("UPDATE")


def test_editar_lancamento_ja_cancelado_409(monkeypatch):
    cur = CursorEdicao(cancelado="S")
    cli, _ = _cliente(cur, monkeypatch)
    assert _editar(cli).status_code == 409
    assert not cur.sqls("INSERT")


def test_editar_item_ja_ajustado_no_focco_409(monkeypatch, tmp_path):
    hist = tmp_path / "ajustes.jsonl"
    hist.write_text('{"empresa": 1, "codItem": "30.010.1816", "mascara": "-", "situacao": "OK", "banco": "F3I", '
                    '"quando": "2026-12-24 10:00:00"}\n', encoding="utf-8")
    monkeypatch.setenv("INV_AJUSTES_ARQ", str(hist))
    monkeypatch.setenv("INV_AJUSTE_BANCO", "F3I")
    monkeypatch.setenv("INV_EDICOES_ARQ", str(tmp_path / "edicoes.jsonl"))
    cur = CursorEdicao(congelado="2026-12-18 18:00:00")
    cli, _ = _cliente(cur, monkeypatch)
    r = _editar(cli)
    assert r.status_code == 409 and "ajustado" in r.json()["detail"]
    assert not cur.sqls("INSERT") and not cur.sqls("UPDATE")


def test_editar_sem_historico_nao_grava(monkeypatch, tmp_path):
    arq = tmp_path / "arquivo"
    arq.write_text("x")
    monkeypatch.setenv("INV_EDICOES_ARQ", str(arq / "edicoes.jsonl"))  # pasta impossivel
    cur = CursorEdicao()
    cli, conns = _cliente(cur, monkeypatch)
    assert _editar(cli).status_code == 500
    assert conns[-1].commits == 0


def test_editar_exige_nivel_editar(monkeypatch):
    cli, _ = _cliente(CursorEdicao(), monkeypatch, nivel="ver")
    assert _editar(cli).status_code == 403
