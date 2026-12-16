"""Validacao (2026-12-15) do S1/S6 (historico por item, parada em falha) e da camada 2 (conferencia no Focco).
Reaproveita o ambiente falso de test_inventario_ajustes.py (offline)."""
import json

import pytest

from test_inventario_ajustes import ambiente, pedido, mov, CONTAGEM_A, aj  # noqa: F401

DOIS = [{"codItem": "A", "mascara": "-"}, {"codItem": "B", "mascara": "-"}]


def test_s1_historico_gravado_logo_apos_cada_commit(ambiente, monkeypatch):
    cli, _cfg, estado = ambiente
    ordem = []
    orig = aj.gravar_historico
    monkeypatch.setattr(aj, "gravar_historico", lambda regs: (ordem.append(("hist", regs[0]["codItem"],
                        estado["ex"].commits)), orig(regs)))
    cli.post("/inventario/api/ajustes/executar", json=pedido(DOIS))
    # o historico de A foi gravado quando so 1 commit existia; o de B, com 2 (ou seja, item a item)
    assert ordem == [("hist", "A", 1), ("hist", "B", 2)]


def test_s1_falha_do_historico_para_os_itens_seguintes(ambiente, monkeypatch):
    cli, _cfg, estado = ambiente
    def falha(_):
        raise OSError("disco cheio")
    monkeypatch.setattr(aj, "gravar_historico", falha)
    j = cli.post("/inventario/api/ajustes/executar", json=pedido(DOIS)).json()
    assert estado["ex"].commits == 1                      # B nao foi gravado no Focco
    assert j["resultados"][0]["situacao"] == "OK" and "histórico" in j["resultados"][0]["mensagem"]
    assert j["resultados"][1]["situacao"] == "IGNORADO" and "Não processado" in j["resultados"][1]["mensagem"]


def test_s6_rollback_que_falha_para_os_itens_seguintes(ambiente):
    import oracledb
    from test_inventario_ajustes import ConnAj, CursorAj
    cli, cfg, estado = ambiente
    cfg["falhar_cod"] = "A"
    orig_exec, orig_rb = CursorAj.execute, ConnAj.rollback

    def execute(self, sql, params=None):
        if params and isinstance(params, dict) and "cod" in params:
            self.cfg["_cod_atual"] = params["cod"]
        return orig_exec(self, sql, params)

    def rb(self):
        raise oracledb.DatabaseError("DPY-4024: connection closed")
    CursorAj.execute, ConnAj.rollback = execute, rb
    try:
        j = cli.post("/inventario/api/ajustes/executar", json=pedido(DOIS)).json()
    finally:
        CursorAj.execute, ConnAj.rollback = orig_exec, orig_rb
    assert [r["situacao"] for r in j["resultados"]] == ["ERRO", "IGNORADO"]
    assert "conexão" in j["resultados"][1]["mensagem"] and estado["ex"].commits == 0
    assert [x["codItem"] for x in aj.ler_historico()] == ["A"]   # B nao foi tocado: nao entra no historico


def test_camada2_item_ja_lancado_no_focco_nao_grava_de_novo_mesmo_sem_historico(ambiente):
    cli, cfg, estado = ambiente
    cfg["lcto_ja_no_focco"] = 555                         # historico vazio, mas o Focco ja tem NRO_DOC INVENTARIO
    j = cli.post("/inventario/api/ajustes/executar", json=pedido(DOIS)).json()
    assert j["resumo"] == {"OK": 0, "ERRO": 0, "IGNORADO": 2}
    assert "555" in j["resultados"][0]["mensagem"] and not estado["ex"]._cur.plsql
    item = cli.get("/inventario/api/ajustes", params={"empresa": 1}).json()["itens"][0]
    assert item["jaAjustado"] is True and item["lctoFocco"] == 555


def test_item_repetido_no_pedido_so_vale_uma_vez(ambiente):
    cli, _cfg, estado = ambiente
    j = cli.post("/inventario/api/ajustes/executar", json=pedido([{"codItem": "A"}, {"codItem": "A"}])).json()
    assert len(j["resultados"]) == 1 and estado["ex"].commits == 1


def test_sem_movimento_no_focco_tira_acerto_mas_mantem_transferencia(ambiente):
    cli, cfg, estado = ambiente
    cfg["tem_movimento"] = 0
    j = cli.post("/inventario/api/ajustes/executar", json=pedido(DOIS)).json()
    plsql = [k for k, _ in estado["ex"]._cur.plsql]
    assert "ACE" not in plsql and "TRA" in plsql


# ---- cenario: movimento lancado DEPOIS do congelamento -----------------------------------------------------------------
def _item(cli, cod="A"):
    return {i["codItem"]: i for i in cli.get("/inventario/api/ajustes", params={"empresa": 1}).json()["itens"]}[cod]


def test_nota_retroativa_lancada_durante_a_contagem_bloqueia(ambiente):
    # a nota tem DT antiga, mas DT_SIST (hora do lancamento) caiu entre a 1a e a ultima contagem
    cli, cfg, estado = ambiente
    cfg["contagens"], cfg["mov_apos"] = CONTAGEM_A, [mov("2026-12-08 10:30:00")]
    it = _item(cli)
    assert "movimento depois do congelamento" in it["bloqueio"] and it["movAposCongelamento"][0]["momento"] == "DURANTE"
    assert cli.post("/inventario/api/ajustes/executar", json=pedido()).json()["resumo"]["IGNORADO"] == 1
    assert not estado["ex"]._cur.plsql


def test_nota_antes_da_primeira_contagem_bloqueia(ambiente):
    cli, cfg, _ = ambiente
    cfg["contagens"], cfg["mov_apos"] = CONTAGEM_A, [mov("2026-12-08 07:30:00")]
    assert _item(cli)["movAposCongelamento"][0]["momento"] == "ANTES" and _item(cli)["bloqueio"]


def test_movimento_so_depois_da_ultima_contagem_apenas_lista(ambiente):
    cli, cfg, _ = ambiente
    cfg["contagens"], cfg["mov_apos"] = CONTAGEM_A, [mov("2026-12-08 15:00:00")]
    it = _item(cli)
    assert not it["bloqueio"] and it["movAposCongelamento"][0]["momento"] == "DEPOIS"


def test_um_movimento_depois_nao_libera_outro_durante(ambiente):
    cli, cfg, _ = ambiente
    cfg["contagens"], cfg["mov_apos"] = CONTAGEM_A, [mov("2026-12-08 15:00:00"), mov("2026-12-08 10:00:00")]
    assert _item(cli)["bloqueio"]


def test_sql_mov_apos_filtra_por_dt_sist_e_nao_por_dt():
    s = " ".join(aj.SQL_MOV_APOS.split())
    assert "m.DT_SIST > TO_DATE" in s and "m.DT >" not in s and "m.DT >=" not in s
    assert "NRO_DOC, ' ') <> 'INVENTARIO'" in s          # o proprio ajuste do portal nao conta como movimento externo


def test_movimento_do_proprio_portal_nao_aparece_no_sql_mas_e_pego_pela_camada2():
    assert "NRO_DOC = 'INVENTARIO'" in " ".join(aj.SQL_JA_NO_FOCCO.split())
