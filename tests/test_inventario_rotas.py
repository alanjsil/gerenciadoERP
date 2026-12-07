"""Testes offline do App de Contagem de Inventario (inventario_rotas.py): sem Oracle, com cursor falso.

Rodar: pytest tests/test_inventario_rotas.py -q   (import direto do modulo, que nao depende de main/oracle_server)
"""
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

import inventario_rotas as inv


def _lanc(**kw):
    base = dict(idLocal="11111111-2222-3333-4444-555555555555", codEmpresa=1, codDeposito="3119", corredor="A1",
                codItem="30.010.1816", qtd=5, nrContagem=1, contador="Maria  Silva", dispositivo="CEL1",
                naoCadastrado=False, descDigitada=None, cancelado=False, dtRegistro="2026-12-19T08:30:00Z")
    base.update(kw)
    return inv.Lancamento(**base)


class CursorFalso:
    """Simula INV_CONTAGEM em memoria o suficiente para processar_lancamento."""
    def __init__(self, linhas=None):
        self.linhas = linhas if linhas is not None else []  # dicts com idLocal, cancelado, contador, nr, emp, dep, cor
        self.executados = []
        self._res = None

    def execute(self, sql, params=None):
        self.executados.append((sql, params))
        s = " ".join(sql.split())
        if s.startswith("SELECT CANCELADO"):
            achou = [l for l in self.linhas if l["idLocal"] == params[0]]
            self._res = (achou[0]["cancelado"],) if achou else None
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


def test_senha_do_responsavel(monkeypatch):
    monkeypatch.delenv("INVENTARIO_SENHA", raising=False)
    with pytest.raises(HTTPException) as e:
        inv.exigir_senha_responsavel("x")
    assert e.value.status_code == 503
    monkeypatch.setenv("INVENTARIO_SENHA", "abc")
    inv.exigir_senha_responsavel("abc")
    with pytest.raises(HTTPException) as e:
        inv.exigir_senha_responsavel("zzz")
    assert e.value.status_code == 401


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


def _cliente(cur, monkeypatch):
    monkeypatch.delenv("INVENTARIO_CHAVE", raising=False)
    app, conns = FastAPI(), []

    def obter():
        c = ConnFalsa(cur)
        conns.append(c)
        return c

    inv.registrar(app, rota_api=lambda f: f, log_evento=lambda *a, **k: None,
                  db_cursor=lambda: (_ for _ in ()).throw(AssertionError("leitura nao esperada")),
                  obter_conexao_escrita=obter)
    return TestClient(app), conns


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


def test_rota_nao_expoe_saldo_do_erp():
    # contagem cega (RN01): nenhuma rota do modulo le saldo/estoque do ERP
    import inspect
    fonte = inspect.getsource(inv)
    for proibido in ("SLD_ESTQ", "TESTQ", "SLD_ATUAL", "TMOV_ESTQ"):
        assert proibido not in fonte
