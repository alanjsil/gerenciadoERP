"""Testes offline dos ajustes do Inventario no Focco (Inventario/inventario_ajustes.py): sem Oracle, com cursor falso.

Rodar: pytest tests/test_inventario_ajustes.py -q
Cobre: as regras de transferencia/acerto (funcoes puras), o plano por empresa, o historico em arquivo e as duas rotas
(GET /inventario/api/ajustes e POST /inventario/api/ajustes/executar) com conexao falsa. Nunca grava no ERP.
"""
import contextlib
import json

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from _inventario_import import ajustes

aj = ajustes()


def L(dep, sld, final, sit="CONFERIDO", terceiro=False):
    return {"dep": dep, "sld": sld, "final": final, "situacao": sit, "terceiro": terceiro}


def tra(de, para, qtd, motivo=None):
    return {"tipo": "TRA", "de": de, "para": para, "qtd": qtd, **({"motivo": motivo} if motivo else {})}


def sem_motivo(movs):
    return [{k: v for k, v in m.items() if k != "motivo"} for m in movs]


# ---- planejar_item: as regras do PCP -----------------------------------------------------------------------------

def test_sem_diferenca_nao_gera_movimento():
    p = aj.planejar_item([L("1", 10, 10), L("3", 4, 4)], "900", 50)
    assert p["movimentos"] == [] and p["semDestino"] == [] and p["bloqueio"] is None


def test_regra1_sobra_de_um_cobre_falta_do_outro():
    p = aj.planejar_item([L("1", 10, 6), L("3", 0, 4)], "900", 0)
    assert sem_motivo(p["movimentos"]) == [tra("1", "3", 4)]
    assert p["movimentos"][0]["motivo"] == "sobra cobre falta"


def test_regra2_falta_puxa_da_reserva():
    p = aj.planejar_item([L("1", 2, 5)], "900", 10)
    assert sem_motivo(p["movimentos"]) == [tra("900", "1", 3)]


def test_regra2_reserva_so_ate_o_saldo_e_o_resto_vira_acerto():
    p = aj.planejar_item([L("1", 2, 7)], "900", 2)
    assert sem_motivo(p["movimentos"]) == [tra("900", "1", 2), {"tipo": "ACE", "dep": "1", "qtd": 3.0}]


def test_regra3_falta_sem_reserva_vira_acerto_para_mais():
    p = aj.planejar_item([L("1", 0, 5)], None, 0)
    assert p["movimentos"] == [{"tipo": "ACE", "dep": "1", "qtd": 5.0}]


def test_regra4_sobra_vai_para_a_reserva():
    p = aj.planejar_item([L("1", 9, 4)], "900", 0)
    assert sem_motivo(p["movimentos"]) == [tra("1", "900", 5)]


def test_regra4_empresa_sem_reserva_so_lista_a_sobra():
    p = aj.planejar_item([L("1", 9, 4)], None, 0)
    assert p["movimentos"] == [] and p["semDestino"] == [{"dep": "1", "qtd": 5.0}]


def test_nunca_ha_acerto_para_menos():
    for linhas in ([L("1", 9, 4)], [L("1", 9, 0), L("3", 5, 1)], [L("1", 3, 0, "NAO CONTADO")]):
        p = aj.planejar_item(linhas, None, 0, incluir_nc=True)
        assert all(m["tipo"] != "ACE" for m in p["movimentos"])


def test_sobra_maior_que_falta_o_excedente_vai_para_reserva():
    p = aj.planejar_item([L("1", 10, 3), L("3", 0, 2)], "900", 0)
    assert sem_motivo(p["movimentos"]) == [tra("1", "3", 2), tra("1", "900", 5)]


def test_uma_sobra_cobre_varias_faltas_maior_primeiro():
    p = aj.planejar_item([L("1", 10, 0), L("3", 0, 3), L("4", 0, 5)], "900", 0)
    assert sem_motivo(p["movimentos"]) == [tra("1", "4", 5), tra("1", "3", 3), tra("1", "900", 2)]


def test_transferencias_vem_antes_do_acerto():
    p = aj.planejar_item([L("1", 0, 10), L("3", 4, 0)], "900", 1)
    tipos = [m["tipo"] for m in p["movimentos"]]
    assert tipos == sorted(tipos, key=lambda t: 0 if t == "TRA" else 1) and "ACE" in tipos


def test_ordem_e_arredondamento_em_3_casas():
    p = aj.planejar_item([L("1", 0.1, 0.4), L("3", 0.3, 0.0)], "900", 0)
    assert sem_motivo(p["movimentos"])[0] == tra("3", "1", 0.3)  # 0,3 (nao 0,30000000000000004)
    assert {"tipo": "ACE", "dep": "1", "qtd": 0.0} not in p["movimentos"]


def test_terceiros_nunca_entram():
    p = aj.planejar_item([L("1", 0, 5), L("7", 20, 0, terceiro=True)], "900", 0)
    assert p["terceiros"] == ["7"]
    assert p["movimentos"] == [{"tipo": "ACE", "dep": "1", "qtd": 5.0}]  # a sobra do terceiro nao cobre a falta


def test_deposito_reserva_nao_e_contado():
    p = aj.planejar_item([L("900", 5, 0), L("1", 0, 2)], "900", 5)
    assert sem_motivo(p["movimentos"]) == [tra("900", "1", 2)]


def test_aguarda_3a_contagem_bloqueia_o_item():
    p = aj.planejar_item([L("1", 0, 5), L("3", 4, None, "AGUARDA 3A")], "900", 9)
    assert p["movimentos"] == [] and "aguarda a 3ª contagem" in p["bloqueio"] and "3" in p["bloqueio"]


def test_nao_contado_so_entra_se_pedido():
    linhas = [L("1", 6, None, "NAO CONTADO")]
    assert aj.planejar_item(linhas, "900", 0)["movimentos"] == []
    p = aj.planejar_item(linhas, "900", 0, incluir_nc=True)
    assert sem_motivo(p["movimentos"]) == [tra("1", "900", 6)]  # final 0: o saldo todo e' sobra


def test_situacoes_nao_finais_sao_ignoradas():
    assert aj.planejar_item([L("1", 0, 5, "EM CONTAGEM"), L("3", 0, 5, "DIVERGENTE")], "900", 9)["movimentos"] == []
    for sit in aj.SITUACOES_FINAIS:
        assert aj.planejar_item([L("1", 0, 5, sit)], None, 0)["movimentos"] == [{"tipo": "ACE", "dep": "1", "qtd": 5.0}]


def test_final_vazio_numa_situacao_final_e_ignorado():
    assert aj.planejar_item([L("1", 0, None, "CONFERIDO")], "900", 9)["movimentos"] == []


def test_saldo_da_reserva_negativo_ou_nulo_nao_puxa():
    for sr in (None, -3, 0):
        p = aj.planejar_item([L("1", 0, 4)], "900", sr)
        assert p["movimentos"] == [{"tipo": "ACE", "dep": "1", "qtd": 4.0}]


def test_soma_dos_movimentos_fecha_com_a_diferenca():
    # conservacao: o que entra nos almoxarifados contados (TRA de fora + ACE) = o que a contagem pede a mais, e o que
    # sai deles = o que sobrou
    linhas = [L("1", 10, 4), L("3", 2, 9), L("4", 0, 1)]
    p = aj.planejar_item(linhas, "900", 3)
    entra = {d: 0.0 for d in ("1", "3", "4")}
    sai = dict(entra)
    for m in p["movimentos"]:
        if m["tipo"] == "ACE":
            entra[m["dep"]] += m["qtd"]
        else:
            if m["para"] in entra:
                entra[m["para"]] += m["qtd"]
            if m["de"] in sai:
                sai[m["de"]] += m["qtd"]
    assert entra == {"1": 0.0, "3": 7.0, "4": 1.0} and sai == {"1": 6.0, "3": 0.0, "4": 0.0}


# ---- almox_terceiro / limpar_erro_oracle -------------------------------------------------------------------------

@pytest.mark.parametrize("tp,desc,esperado", [
    ("E", "QUALQUER", True), ("e", None, True), (" E ", "", True), ("I", "ALMOX TERCEIROS", True),
    ("I", "terceiro - x", True), ("I", "MATERIA PRIMA", False), (None, None, False), ("", "", False),
])
def test_almox_terceiro(tp, desc, esperado):
    assert aj.almox_terceiro(tp, desc) is esperado


def test_limpar_erro_oracle():
    assert aj.limpar_erro_oracle("ORA-20999: x ¬Saldo   insuficiente\nno almox¬ ORA-06512") == "Saldo insuficiente no almox"
    assert aj.limpar_erro_oracle("ORA-00942: tabela ou view nao existe\nlinha 2") == "tabela ou view nao existe"
    assert aj.limpar_erro_oracle("") == "erro desconhecido"
    assert aj.limpar_erro_oracle(None) == "erro desconhecido"
    assert len(aj.limpar_erro_oracle("x" * 1000)) == 300


# ---- montar_plano ------------------------------------------------------------------------------------------------

ALMOX = {"1": ("I", "MATERIA PRIMA"), "3": ("I", "EXPEDICAO"), "7": ("E", "TERC"), "900": ("I", "NAO USAR")}


def linha_inv(dep, cod, masc, sld, final, sit="CONFERIDO", desc="PARAFUSO"):
    return (dep, cod, masc, sld, final, sit, desc)


def test_montar_plano_basico_e_ordenado():
    plano = aj.montar_plano(1, [linha_inv("1", "B", None, 0, 4), linha_inv("1", "A", "-", 9, 4)], ALMOX, {}, set())
    assert [p["codItem"] for p in plano] == ["A", "B"]
    b = plano[1]
    assert b["mascara"] == "-" and b["reserva"] == "900" and b["empresa"] == 1
    assert b["movimentos"] == [{"tipo": "ACE", "dep": "1", "qtd": 4.0}]
    assert plano[0]["movimentos"][0]["para"] == "900"
    assert plano[0]["jaAjustado"] is False and plano[0]["bloqueio"] is None


def test_montar_plano_usa_saldo_da_reserva_por_item_e_mascara():
    plano = aj.montar_plano(1, [linha_inv("1", "A", "X", 0, 5)], ALMOX, {("A", "X"): 5.0, ("A", "-"): 99}, set())
    assert plano[0]["saldoReserva"] == 5.0
    assert [m["tipo"] for m in plano[0]["movimentos"]] == ["TRA"] and plano[0]["movimentos"][0]["de"] == "900"


def test_montar_plano_reserva_inexistente_no_cadastro_vira_sem_reserva():
    almox = {k: v for k, v in ALMOX.items() if k != "900"}
    plano = aj.montar_plano(1, [linha_inv("1", "A", "-", 9, 4)], almox, {}, set())
    assert plano[0]["reserva"] is None and plano[0]["semDestino"] == [{"dep": "1", "qtd": 5.0}]


def test_montar_plano_empresa_5_nao_tem_reserva():
    plano = aj.montar_plano(5, [linha_inv("1", "A", "-", 0, 3)], ALMOX, {}, set())
    assert plano[0]["reserva"] is None and plano[0]["movimentos"] == [{"tipo": "ACE", "dep": "1", "qtd": 3.0}]


def test_montar_plano_empresa_3_usa_reserva_100():
    almox = {"1": ("I", "X"), "100": ("I", "NAO USAR")}
    plano = aj.montar_plano(3, [linha_inv("1", "A", "-", 9, 4)], almox, {}, set())
    assert plano[0]["reserva"] == "100" and plano[0]["movimentos"][0]["para"] == "100"


def test_montar_plano_terceiros_ficam_fora_das_linhas():
    plano = aj.montar_plano(1, [linha_inv("1", "A", "-", 0, 3), linha_inv("7", "A", "-", 8, 0)], ALMOX, {}, set())
    assert [l["dep"] for l in plano[0]["linhas"]] == ["1"] and plano[0]["terceiros"] == ["7"]


def test_montar_plano_ja_ajustado_marcado_mas_listado():
    plano = aj.montar_plano(1, [linha_inv("1", "A", "-", 9, 4)], ALMOX, {}, {("A", "-")})
    assert plano[0]["jaAjustado"] is True


def test_montar_plano_bloqueado_so_aparece_com_diferenca_decidida():
    com_dif = [linha_inv("1", "A", "-", 9, 4), linha_inv("3", "A", "-", 2, None, "AGUARDA 3A")]
    sem_dif = [linha_inv("1", "B", "-", 5, 5), linha_inv("3", "B", "-", 2, None, "AGUARDA 3A")]
    plano = aj.montar_plano(1, com_dif + sem_dif, ALMOX, {}, set())
    assert [p["codItem"] for p in plano] == ["A"] and "3ª contagem" in plano[0]["bloqueio"] and plano[0]["movimentos"] == []


def test_montar_plano_nao_contados_so_com_flag():
    linhas = [linha_inv("1", "A", "-", 6, None, "NAO CONTADO")]
    assert aj.montar_plano(1, linhas, ALMOX, {}, set()) == []
    assert aj.montar_plano(1, linhas, ALMOX, {}, set(), incluir_nc=True)[0]["movimentos"][0]["qtd"] == 6.0


def test_montar_plano_item_sem_diferenca_nao_aparece_e_descricao_vem_da_primeira_nao_vazia():
    assert aj.montar_plano(1, [linha_inv("1", "A", "-", 5, 5)], ALMOX, {}, set()) == []
    plano = aj.montar_plano(1, [linha_inv("1", "A", "-", 0, 1, desc=None), linha_inv("3", "A", "-", 0, 1, desc="DESC")],
                            ALMOX, {}, set())
    assert plano[0]["descricao"] == "DESC"


def test_montar_plano_deposito_com_espaco_e_numero():
    plano = aj.montar_plano(1, [linha_inv(1, "A", "-", 0, 2)], {"1": ("I", "X")}, {}, set())
    assert plano[0]["movimentos"][0]["dep"] == "1"


# ---- historico ---------------------------------------------------------------------------------------------------

@pytest.fixture
def arq_hist(tmp_path, monkeypatch):
    f = tmp_path / "sub" / "ajustes.jsonl"
    monkeypatch.setenv("INV_AJUSTES_ARQ", str(f))
    return f


def reg(cod="A", masc="-", sit="OK", quando="2026-12-09 10:00:00", banco="F3ITES", empresa=1):
    return {"quando": quando, "empresa": empresa, "codItem": cod, "mascara": masc, "situacao": sit, "banco": banco}


def test_historico_vazio_e_grava_e_le(arq_hist):
    assert aj.ler_historico() == []
    aj.gravar_historico([reg("A"), reg("B", empresa=3)])
    aj.gravar_historico([reg("C")])
    assert arq_hist.exists()
    assert [r["codItem"] for r in aj.ler_historico()] == ["A", "B", "C"]
    assert [r["codItem"] for r in aj.ler_historico(3)] == ["B"]


def test_historico_ignora_linha_corrompida_e_guarda_acentos(arq_hist):
    aj.gravar_historico([{**reg("A"), "mensagem": "já ajustado"}])
    with arq_hist.open("a", encoding="utf-8") as f:
        f.write("{isto nao e json\n")
    aj.gravar_historico([reg("B")])
    h = aj.ler_historico()
    assert [r["codItem"] for r in h] == ["A", "B"] and h[0]["mensagem"] == "já ajustado"
    assert "já ajustado" in arq_hist.read_text(encoding="utf-8")  # ensure_ascii=False


def test_arquivo_historico_padrao(monkeypatch):
    monkeypatch.delenv("INV_AJUSTES_ARQ", raising=False)
    assert aj.arquivo_historico().name == "ajustes.jsonl"


def test_ajustados_desde():
    h = [reg("A"), reg("B", sit="ERRO"), reg("C", banco="XEPDB1"), reg("D", quando="2026-12-01 08:00:00"),
         reg("E", banco="f3ites"), reg("F", masc="X")]
    assert aj.ajustados_desde(h, "F3ITES", "2026-12-08 00:00:00") == {("A", "-"), ("E", "-"), ("F", "X")}
    assert ("D", "-") in aj.ajustados_desde(h, "F3ITES", None)
    assert aj.ajustados_desde(h, "XEPDB1", None) == {("C", "-")}
    assert aj.ajustados_desde([], "F3ITES", None) == set()


# ---- rotas -------------------------------------------------------------------------------------------------------

class Var:
    def __init__(self):
        self.valor = None

    def getvalue(self):
        return self.valor


class CursorAj:
    """Responde as consultas do plano e registra os PL/SQL de gravacao. `falhar_em`: (codItem) que estoura no DO_INSERT."""
    def __init__(self, cfg):
        self.cfg, self._res = cfg, []
        self.plsql, self.chamadas, self.contexto = [], [], None

    def execute(self, sql, params=None):
        s = " ".join(sql.split())
        self.contexto = s
        if "FROM MAZI_CONSUMO.VW_INV_ERP" in s:
            self._res = [tuple(l) for l in self.cfg["linhas"]]
        elif "MAX(DT_CONGELADO)" in s:
            self._res = [(self.cfg["congelado"],)]
        elif s.startswith("WITH est AS"):  # antes do TALMOXARIFADOS: a consulta do saldo tem um subselect nele
            self._res = [tuple(r) for r in self.cfg.get("saldo_res", [])]
        elif "FROM FOCCO3I.TALMOXARIFADOS" in s:
            self._res = [tuple(a) for a in self.cfg["almox"]]
        elif "FROM MAZI_CONSUMO.INV_CONTAGEM" in s:
            self._res = [tuple(r) for r in self.cfg.get("contagens", [])]
        elif "m.DT_SIST > TO_DATE" in s:  # movimentos depois do congelamento (padrao: nenhum)
            self._res = [tuple(r) for r in self.cfg.get("mov_apos", [])]
        elif "COUNT(*) FROM DUAL WHERE EXISTS" in s:  # o item ja teve algum movimento no Focco? (padrao: sim)
            self._res = [(self.cfg.get("tem_movimento", 1),)]
        elif "MAX(m.LCTO)" in s:  # ja existe movimento de INVENTARIO depois do congelamento? (padrao: nao)
            self._res = [(self.cfg.get("lcto_ja_no_focco"),)]
        elif "SYS_CONTEXT" in s:
            self._res = [(self.cfg.get("banco", "F3ITES"),)]
        elif "FROM FOCCO3I.TITENS_EMPR ie" in s:
            self._res = self.cfg.get("ids", {}).get(params["cod"], [(10, 20)])
        elif "FROM FOCCO3I.TMASC_ITEM" in s:
            self._res = self.cfg.get("masc", [(77,)])
        elif s.startswith("DECLARE"):
            kind = "TRA" if "TMVES_ID := 112" in s else "ACE"
            if self.cfg.get("falhar_cod") and self.cfg.get("falhar_cod") == self.cfg.get("_cod_atual"):
                import oracledb
                raise oracledb.DatabaseError("ORA-20999: ¬Saldo insuficiente no almoxarifado¬")
            self.plsql.append((kind, dict(params)))
            params["lcto"].valor = 1000 + len(self.plsql)
        else:
            raise AssertionError("SQL inesperado: " + s[:120])

    def callproc(self, nome, args):
        self.chamadas.append((nome, args))

    def var(self, _tipo):
        return Var()

    def fetchall(self):
        return self._res

    def fetchone(self):
        return self._res[0] if self._res else None


class ConnAj:
    def __init__(self, cur):
        self._cur, self.commits, self.rollbacks, self.fechada, self.call_timeout = cur, 0, 0, False, None

    def cursor(self):
        return self._cur

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1

    def close(self):
        self.fechada = True


ALMOX_ROWS = [("1", "I", "MATERIA PRIMA", 101), ("3", "I", "EXPEDICAO", 103), ("7", "E", "TERC", 107),
              ("900", "I", "NAO USAR", 900)]
# A: sobra em 1, falta em 3 -> uma transferencia; B: falta em 1 -> puxa 2 da reserva e 1 de acerto
LINHAS = [("1", "A", "-", 10, 6, "CONFERIDO", "ITEM A"), ("3", "A", "-", 0, 4, "CONFERIDO", "ITEM A"),
          ("1", "B", "-", 0, 3, "CONFERIDO", "ITEM B")]


@pytest.fixture
def ambiente(monkeypatch, tmp_path):
    """App com as rotas de ajustes, usuario de leitura e gravacao falsos. Devolve (cliente, cfg, estado)."""
    import oracledb
    for k in ("INV_AJUSTE_DSN", "INV_AJUSTE_BANCO", "INV_AJUSTE_FONTE_TESTE"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("INV_AJUSTES_ARQ", str(tmp_path / "ajustes.jsonl"))
    cfg = {"linhas": list(LINHAS), "almox": ALMOX_ROWS, "congelado": "2026-12-08 07:00:00",
           "saldo_res": [("B", "-", 2.0)], "banco": "F3ITES"}
    estado = {"sessoes": [], "conexoes": [], "conectou_com": [], "logs": [], "nivel": "editar"}

    def exigir_sessao(req, nivel="ver"):
        estado["sessoes"].append(nivel)
        if estado["nivel"] is None:
            raise HTTPException(status_code=403, detail="sessao")
        if nivel == "editar" and estado["nivel"] != "editar":
            raise HTTPException(status_code=403, detail="so consulta")
        return {"usuario": "alan", "nome": "Alan", "nivel": estado["nivel"]}

    def leitura(_ms=None):
        c = ConnAj(CursorAj(cfg))
        estado["conexoes"].append(c)
        return c

    def conectar(user, password, dsn):
        estado["conectou_com"].append((user, password, dsn))
        if password == "errada":
            raise oracledb.DatabaseError("ORA-01017: invalid username/password")
        if password == "fora":
            raise oracledb.DatabaseError("ORA-12541: TNS:no listener")
        c = ConnAj(CursorAj(cfg))
        estado["ex"] = c
        return c

    monkeypatch.setattr(oracledb, "connect", conectar)
    app = FastAPI()
    aj.registrar_rotas_ajustes(app, exigir_sessao=exigir_sessao, obter_conexao_leitura=leitura,
                               dsn_padrao=lambda: "host:1521/padrao",
                               log=lambda msg, **k: estado["logs"].append(msg), cab={"Cache-Control": "no-store"},
                               empresas_validas=(1, 3, 5))
    return TestClient(app), cfg, estado


def pedido(itens=None, **kw):
    base = {"empresa": 1, "itens": [{"codItem": "A", "mascara": "-"}] if itens is None else itens, "naoContados": False,
            "usuario": "meu_usuario", "senha": "segredo"}
    base.update(kw)
    return base


def test_rota_plano_devolve_itens_e_historico(ambiente):
    cli, _cfg, estado = ambiente
    r = cli.get("/inventario/api/ajustes", params={"empresa": 1})
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    j = r.json()
    assert j["banco"] == "F3ITES" and j["reserva"] == "900" and j["congeladoEm"] == "2026-12-08 07:00:00"
    por = {i["codItem"]: i for i in j["itens"]}
    assert por["A"]["movimentos"] == [{"tipo": "TRA", "de": "1", "para": "3", "qtd": 4.0, "motivo": "sobra cobre falta"}]
    assert [(m["tipo"], m.get("de"), m["qtd"]) for m in por["B"]["movimentos"]] == [("TRA", "900", 2.0), ("ACE", None, 1.0)]
    assert j["historico"] == [] and estado["sessoes"] == ["editar"]
    assert all(c.fechada for c in estado["conexoes"])  # devolve a conexao de leitura


def test_rota_plano_exige_editar_e_empresa_valida(ambiente):
    cli, _cfg, estado = ambiente
    assert cli.get("/inventario/api/ajustes", params={"empresa": 9}).status_code == 400
    estado["nivel"] = "ver"
    assert cli.get("/inventario/api/ajustes", params={"empresa": 1}).status_code == 403
    estado["nivel"] = None
    assert cli.get("/inventario/api/ajustes", params={"empresa": 1}).status_code == 403


def test_rota_plano_nao_contados_so_com_parametro(ambiente):
    cli, cfg, _ = ambiente
    cfg["linhas"] = [("1", "C", "-", 5, None, "NAO CONTADO", "ITEM C")]
    assert cli.get("/inventario/api/ajustes", params={"empresa": 1}).json()["itens"] == []
    itens = cli.get("/inventario/api/ajustes", params={"empresa": 1, "naoContados": 1}).json()["itens"]
    assert itens[0]["movimentos"][0]["para"] == "900"


def test_rota_plano_banco_esperado_do_env_prevalece(ambiente, monkeypatch):
    cli, _cfg, _ = ambiente
    # o env e' lido a cada chamada: INV_AJUSTE_BANCO manda no nome mostrado e no historico
    monkeypatch.setenv("INV_AJUSTE_BANCO", "xepdb1")
    assert cli.get("/inventario/api/ajustes", params={"empresa": 1}).json()["banco"] == "XEPDB1"


def test_rota_plano_esconde_item_ja_ajustado_depois_do_congelamento(ambiente):
    cli, _cfg, _ = ambiente
    aj.gravar_historico([reg("A", quando="2026-12-08 09:00:00")])
    por = {i["codItem"]: i for i in cli.get("/inventario/api/ajustes", params={"empresa": 1}).json()["itens"]}
    assert por["A"]["jaAjustado"] is True and por["B"]["jaAjustado"] is False
    aj.gravar_historico([reg("B", quando="2026-12-07 09:00:00")])  # antes do congelamento: nao conta
    por = {i["codItem"]: i for i in cli.get("/inventario/api/ajustes", params={"empresa": 1}).json()["itens"]}
    assert por["B"]["jaAjustado"] is False


def test_executar_grava_transferencia_e_acerto_e_registra_historico(ambiente):
    cli, _cfg, estado = ambiente
    r = cli.post("/inventario/api/ajustes/executar",
                 json=pedido([{"codItem": "A", "mascara": "-"}, {"codItem": "B", "mascara": "-"}]))
    assert r.status_code == 200
    j = r.json()
    assert j["banco"] == "F3ITES" and j["resumo"] == {"OK": 2, "ERRO": 0, "IGNORADO": 0}
    ex = estado["ex"]
    assert ex.commits == 2 and ex.rollbacks == 0 and ex.fechada  # um commit por item
    cur = ex._cur
    assert cur.chamadas == [("FOCCO3I.FF_SESSION.SET_FORM", ["INVENTARIO"])]
    assert [k for k, _ in cur.plsql] == ["TRA", "TRA", "ACE"]
    tra_a, tra_b, ace_b = (p for _, p in cur.plsql)
    assert (tra_a["orig"], tra_a["dest"], tra_a["qtd"]) == (101, 103, 4.0)
    assert (tra_b["orig"], tra_b["dest"], tra_b["qtd"]) == (900, 101, 2.0)
    assert (ace_b["dest"], ace_b["qtd"]) == (101, 1.0)
    assert tra_a["emp"] == 1 and tra_a["itestq"] == 10 and tra_a["masc"] is None
    assert tra_a["usuario"] == "alan (portal)" and tra_a["obs"] == "INVENTARIO DEZEMBRO 2026"
    assert [m["lcto"] for m in j["resultados"][0]["movimentos"]] == [1001]
    # historico gravado (e usado como protecao contra lancar de novo)
    h = aj.ler_historico(1)
    assert [(x["codItem"], x["situacao"], x["usuarioBanco"], x["usuarioPortal"]) for x in h] == [
        ("A", "OK", "MEU_USUARIO", "alan"), ("B", "OK", "MEU_USUARIO", "alan")]
    assert "segredo" not in json.dumps(h)  # a senha nunca e' guardada
    r2 = cli.post("/inventario/api/ajustes/executar", json=pedido()).json()
    assert r2["resumo"] == {"OK": 0, "ERRO": 0, "IGNORADO": 1}
    assert "Já ajustado" in r2["resultados"][0]["mensagem"]


def test_executar_usa_dsn_do_env_e_confere_o_banco(ambiente, monkeypatch):
    cli, _cfg, estado = ambiente
    cli.post("/inventario/api/ajustes/executar", json=pedido())
    assert estado["conectou_com"][0] == ("meu_usuario", "segredo", "host:1521/padrao")
    monkeypatch.setenv("INV_AJUSTE_DSN", "teste:1521/F3ITES")
    monkeypatch.setenv("INV_AJUSTE_BANCO", "XEPDB1")
    r = cli.post("/inventario/api/ajustes/executar", json=pedido())
    assert estado["conectou_com"][-1][2] == "teste:1521/F3ITES"
    assert r.status_code == 409 and "XEPDB1" in r.json()["detail"] and "Nada foi gravado" in r.json()["detail"]
    assert estado["ex"].commits == 0 and estado["ex"].fechada and estado["ex"]._cur.plsql == []


def test_executar_banco_esperado_igual_grava(ambiente, monkeypatch):
    cli, cfg, _ = ambiente
    monkeypatch.setenv("INV_AJUSTE_BANCO", "xepdb1")
    cfg["banco"] = "XEPDB1"
    assert cli.post("/inventario/api/ajustes/executar", json=pedido()).json()["resumo"]["OK"] == 1


def test_executar_senha_do_banco_errada_ou_banco_fora(ambiente):
    cli, _cfg, estado = ambiente
    r = cli.post("/inventario/api/ajustes/executar", json=pedido(senha="errada"))
    assert r.status_code == 400 and "inválidos" in r.json()["detail"]
    r = cli.post("/inventario/api/ajustes/executar", json=pedido(senha="fora"))
    assert r.status_code == 503 and "Não foi possível conectar" in r.json()["detail"]
    assert all("errada" not in m and "fora" not in m for m in estado["logs"])  # log sem senha
    assert aj.ler_historico() == []


def test_executar_item_com_erro_nao_derruba_os_outros_e_faz_rollback(ambiente):
    cli, cfg, estado = ambiente
    original = CursorAj.execute

    def execute(self, sql, params=None):
        if params and isinstance(params, dict) and "cod" in params:
            self.cfg["_cod_atual"] = params["cod"]
        return original(self, sql, params)

    CursorAj.execute = execute
    try:
        cfg["falhar_cod"] = "A"
        j = cli.post("/inventario/api/ajustes/executar",
                     json=pedido([{"codItem": "A", "mascara": "-"}, {"codItem": "B", "mascara": "-"}])).json()
    finally:
        CursorAj.execute = original
    assert j["resumo"] == {"OK": 1, "ERRO": 1, "IGNORADO": 0}
    assert j["resultados"][0]["situacao"] == "ERRO" and j["resultados"][0]["mensagem"] == "Saldo insuficiente no almoxarifado"
    assert j["resultados"][0]["movimentos"] == []
    ex = estado["ex"]
    assert ex.rollbacks == 1 and ex.commits == 1
    h = {x["codItem"]: x["situacao"] for x in aj.ler_historico()}
    assert h == {"A": "ERRO", "B": "OK"}
    # item com ERRO nao entra em "ja ajustado": pode tentar de novo
    assert ("A", "-") not in aj.ajustados_desde(aj.ler_historico(), "F3ITES", "2026-12-08 07:00:00")


def test_executar_ignora_o_que_nao_esta_no_plano_bloqueado_ou_sem_destino(ambiente, monkeypatch):
    cli, cfg, estado = ambiente
    cfg["linhas"] = LINHAS + [("1", "D", "-", 5, 5, "CONFERIDO", "SEM DIF"),
                              ("1", "E", "-", 9, 4, "CONFERIDO", "BLOQ"), ("3", "E", "-", 1, None, "AGUARDA 3A", "BLOQ")]
    j = cli.post("/inventario/api/ajustes/executar", json=pedido([
        {"codItem": "D", "mascara": "-"},        # sem diferenca: nao esta no plano
        {"codItem": "E", "mascara": "-"},        # bloqueado
        {"codItem": "ZZ", "mascara": "-"},       # nem existe
    ])).json()
    msgs = [r["mensagem"] for r in j["resultados"]]
    assert [r["situacao"] for r in j["resultados"]] == ["IGNORADO"] * 3
    assert "Sem ajuste a fazer" in msgs[0] and msgs[1].startswith("Bloqueado:") and "Sem ajuste a fazer" in msgs[2]
    assert estado["ex"].commits == 0 and estado["ex"]._cur.plsql == []
    # empresa sem reserva: so sobra -> "Só sobra sem almoxarifado reserva"
    cfg["linhas"] = [("1", "S", "-", 9, 4, "CONFERIDO", "SOBRA")]
    cfg["almox"] = [a for a in ALMOX_ROWS if a[0] != "900"]
    j = cli.post("/inventario/api/ajustes/executar", json=pedido([{"codItem": "S", "mascara": "-"}])).json()
    assert j["resultados"][0]["situacao"] == "IGNORADO" and "sem almoxarifado reserva" in j["resultados"][0]["mensagem"]


def test_executar_item_nao_encontrado_ou_duplicado_no_focco(ambiente):
    cli, cfg, _ = ambiente
    cfg["ids"] = {"A": [], "B": [(1, 2), (3, 4)]}
    j = cli.post("/inventario/api/ajustes/executar",
                 json=pedido([{"codItem": "A", "mascara": "-"}, {"codItem": "B", "mascara": "-"}])).json()
    assert [(r["situacao"], r["mensagem"]) for r in j["resultados"]] == [
        ("ERRO", "item não encontrado no Focco"), ("ERRO", "item com mais de um cadastro de estoque")]


def test_executar_mascara_resolve_id_ou_erra(ambiente):
    cli, cfg, estado = ambiente
    cfg["linhas"] = [("1", "M", "COR X", 10, 6, "CONFERIDO", "M"), ("3", "M", "COR X", 0, 4, "CONFERIDO", "M")]
    j = cli.post("/inventario/api/ajustes/executar", json=pedido([{"codItem": "M", "mascara": "COR X"}])).json()
    assert j["resumo"]["OK"] == 1 and estado["ex"]._cur.plsql[0][1]["masc"] == 77
    cfg["masc"] = []
    aj.arquivo_historico().unlink()  # esquece o ajuste anterior para tentar de novo
    j = cli.post("/inventario/api/ajustes/executar", json=pedido([{"codItem": "M", "mascara": "COR X"}])).json()
    assert j["resultados"][0]["situacao"] == "ERRO" and "máscara COR X não encontrada" in j["resultados"][0]["mensagem"]


def test_executar_almoxarifado_que_nao_existe_no_banco_de_gravacao(ambiente):
    cli, cfg, estado = ambiente
    original = CursorAj.execute

    def execute(self, sql, params=None):
        original(self, sql, params)
        if "FROM FOCCO3I.TALMOXARIFADOS" in " ".join(sql.split()) and self is estado["ex"]._cur:
            self._res = [a for a in self._res if a[0] != "3"]  # o banco de teste nao tem o 3

    CursorAj.execute = execute
    try:
        j = cli.post("/inventario/api/ajustes/executar", json=pedido()).json()
    finally:
        CursorAj.execute = original
    assert j["resultados"][0]["situacao"] == "ERRO" and "não existe no Focco" in j["resultados"][0]["mensagem"]
    assert estado["ex"].rollbacks == 1


def test_executar_validacoes_do_pedido(ambiente):
    cli, _cfg, estado = ambiente
    assert cli.post("/inventario/api/ajustes/executar", json=pedido(empresa=9)).status_code == 400
    assert cli.post("/inventario/api/ajustes/executar", json=pedido(itens=[])).status_code == 422
    assert cli.post("/inventario/api/ajustes/executar",
                    json=pedido(itens=[{"codItem": str(i)} for i in range(aj.MAX_ITENS_EXECUCAO + 1)])).status_code == 422
    assert cli.post("/inventario/api/ajustes/executar", json=pedido(usuario="")).status_code == 422
    assert cli.post("/inventario/api/ajustes/executar", json=pedido(senha="")).status_code == 422
    assert estado["conectou_com"] == []  # nada disso chega a abrir conexao
    estado["nivel"] = "ver"
    assert cli.post("/inventario/api/ajustes/executar", json=pedido()).status_code == 403
    assert estado["conectou_com"] == []


def test_executar_mascara_padrao_quando_omitida(ambiente):
    cli, _cfg, _ = ambiente
    j = cli.post("/inventario/api/ajustes/executar", json=pedido([{"codItem": " A "}])).json()
    assert j["resultados"][0]["codItem"] == "A" and j["resultados"][0]["mascara"] == "-" and j["resumo"]["OK"] == 1


def test_executar_so_uma_execucao_por_vez(ambiente, monkeypatch):
    import threading
    import oracledb
    cli, _cfg, _estado = ambiente
    entrou, soltar = threading.Event(), threading.Event()
    original = oracledb.connect

    def lento(user, password, dsn):
        entrou.set()
        soltar.wait(5)
        return original(user, password, dsn)

    monkeypatch.setattr(oracledb, "connect", lento)
    resposta = {}
    t = threading.Thread(target=lambda: resposta.update(r=cli.post("/inventario/api/ajustes/executar", json=pedido())))
    t.start()
    assert entrou.wait(5)
    r2 = cli.post("/inventario/api/ajustes/executar", json=pedido())
    assert r2.status_code == 409 and "em andamento" in r2.json()["detail"]
    soltar.set()
    t.join(5)
    assert resposta["r"].status_code == 200
    # a trava foi liberada: nova execucao e' aceita (so IGNORADO, ja ajustado)
    assert cli.post("/inventario/api/ajustes/executar", json=pedido()).status_code == 200


# ---- movimento no Focco depois do congelamento -------------------------------------------------------------------

def mov(quando, almox_id=101, es="E", qtd=10, doc="NF123"):
    return (quando, es, qtd, doc, "FISCAL", almox_id)


CONTAGEM_A = [("A", "-", "2026-12-08 09:00:00", "2026-12-08 11:00:00")]


@pytest.mark.parametrize("quando,esperado", [("2026-12-08 08:00:00", "ANTES"), ("2026-12-08 10:00:00", "DURANTE"),
                                             ("2026-12-08 12:00:00", "DEPOIS")])
def test_classificar_movimento(quando, esperado):
    assert aj.classificar_movimento(quando, "2026-12-08 09:00:00", "2026-12-08 11:00:00") == esperado
    assert aj.classificar_movimento(quando, None, None) == "SEM CONTAGEM"


@pytest.mark.parametrize("quando,bloqueia", [("2026-12-08 08:00:00", True), ("2026-12-08 10:00:00", True),
                                             ("2026-12-08 12:00:00", False)])
def test_movimento_bloqueia_ate_o_fim_da_contagem_e_nao_grava(ambiente, quando, bloqueia):
    cli, cfg, estado = ambiente
    cfg["contagens"], cfg["mov_apos"] = CONTAGEM_A, [mov(quando)]
    item = {i["codItem"]: i for i in cli.get("/inventario/api/ajustes", params={"empresa": 1}).json()["itens"]}["A"]
    assert bool(item["bloqueio"]) is bloqueia
    assert item["movAposCongelamento"][0]["dep"] == "1" and item["movAposCongelamento"][0]["doc"] == "NF123"
    r = cli.post("/inventario/api/ajustes/executar", json=pedido()).json()
    assert r["resumo"]["IGNORADO" if bloqueia else "OK"] == 1
    assert bool(estado["ex"]._cur.plsql) is not bloqueia


def test_item_sem_contagem_com_movimento_fica_bloqueado(ambiente):
    cli, cfg, _ = ambiente
    cfg["mov_apos"] = [mov("2026-12-08 08:00:00")]
    assert all(i["bloqueio"] for i in cli.get("/inventario/api/ajustes", params={"empresa": 1}).json()["itens"])


def test_movimento_so_na_reserva_ou_em_terceiro_nao_bloqueia(ambiente):
    cli, cfg, _ = ambiente
    cfg["mov_apos"] = [mov("2026-12-08 08:00:00", 900), mov("2026-12-08 08:00:00", 107)]
    assert not any(i["bloqueio"] for i in cli.get("/inventario/api/ajustes", params={"empresa": 1}).json()["itens"])
