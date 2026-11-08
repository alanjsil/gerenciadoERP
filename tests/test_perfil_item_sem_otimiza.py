"""
Perfil do Item sem OTIMIZA.CLI_PERFIL_PR (plano-remover-dependencia-otimiza.md, Fase 4 / item 2.5).

/api/perfil-item/listar e /detalhe agora leem direto do FOCCO3I (CTEs PRF_* em main.py).
Estes testes comparam o resultado novo com o da procedure antiga (CLI_PERFIL_PR + GTT
CLI_PERFIL_WK), chamada aqui so' como REFERENCIA. O A/B precisa do EXECUTE na procedure
(o MAZI_CONSULTA ainda o tem ate a Fase 6); sem ele, pula.

Obs.: a procedure antiga grava e comita em OTIMIZA.OTM_MENSAGEM (e' justamente o que a
rota nova deixou de fazer); chama-la no teste faz o mesmo que a rota antiga fazia a cada abertura.

Rodar: pytest tests/test_perfil_item_sem_otimiza.py -q -s
"""
from collections import Counter
from datetime import datetime

import pytest

from main import db_cursor

EMPRESA_ID = 1
HORIZONTE = datetime(2999, 1, 1)
N_DETALHES_POR_PLANO = 12


def _planos(client):
    r = client.get("/api/perfil-item/planos", params={"empresa_id": EMPRESA_ID})
    assert r.status_code == 200
    return [row[0] for row in r.json()["rows"]]


def _proc_legada(cursor, plano, tipo_item="X", llc=-1, descricao="", estoq=1, item=None, horizonte=HORIZONTE):
    sessao = cursor.execute("SELECT SYS_CONTEXT('USERENV','SESSIONID') FROM DUAL").fetchone()[0]
    cursor.execute(
        "begin CLI_PERFIL_PR(:sessao, :e, :plano, :tp, '0', '0', 'MRP', :llc, :d, 0, :estoq, :item, :h); end;",
        {"sessao": sessao, "e": EMPRESA_ID, "plano": plano, "tp": tipo_item, "llc": str(llc),
         "d": descricao, "estoq": estoq, "item": item, "h": horizonte})


def _legado_listar(cursor, plano, **kw):
    _proc_legada(cursor, plano, **kw)
    cursor.execute("""
        SELECT X.LLC, X.COD_ITEM, X.DESC_ITEM,
               (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = X.TMASC_ITEM_ID) MASCARA,
               (SELECT TCI.COD_GRP_ITE FROM FOCCO3I.TITENS_SUPRIMENTOS S
                  JOIN FOCCO3I.TGRP_CLAS_ITE TCI ON S.GRP_CLAS_ID = TCI.ID
                 WHERE S.ITEMPR_ID = X.ITEMPR_ID) CLASSE,
               X.ITEMPR_ID, X.TMASC_ITEM_ID
          FROM CLI_PERFIL_WK X WHERE X.ID > 0 ORDER BY X.LLC, X.DESC_ITEM
    """)
    return [list(r) for r in cursor.fetchall()]


def _legado_detalhe(cursor, plano, itempr_id, masc, estoq=1):
    _proc_legada(cursor, plano, estoq=estoq, item=f"{itempr_id}#{masc}", horizonte=None)
    b = {"i": itempr_id, "m": masc}
    cursor.execute("""
        SELECT COD_ITEM, DESC_ITEM, UNID_MED, TP_PLAN, TEMPO_REP, TEMPO_SEG, AGRUPAMENTO, COB_SEG,
               CONSUMO_MEDIO, ESTQ_SEG, LOTE_MIN, LOTE_MULT, ESTOQUE_INICIAL
          FROM CLI_PERFIL_WK WHERE ID > 0 AND ITEMPR_ID = :i AND NVL(TMASC_ITEM_ID, 0) = :m""", b)
    par = cursor.fetchone()
    cursor.execute("""
        SELECT TIPO, REFERENCIA, DT_INI, DT_FIM, QUANTIDADE,
               SUM(EP) OVER (ORDER BY ORDKEY, ID, TIPO) ESTQ_PROJ, REPLACE(MENSAGEM, ' para', '') MENSAGEM
          FROM (SELECT 0 ID, CAST(NULL AS VARCHAR2(3)) TIPO, 'SALDO INICIAL' REFERENCIA,
                       CAST(NULL AS DATE) DT_INI, CAST(NULL AS DATE) DT_FIM, SYSDATE - 100000 ORDKEY,
                       CAST(NULL AS NUMBER) QUANTIDADE, ESTOQUE_INICIAL EP, CAST(NULL AS VARCHAR2(4000)) MENSAGEM
                  FROM CLI_PERFIL_WK WHERE ID > 0 AND ITEMPR_ID = :i AND NVL(TMASC_ITEM_ID, 0) = :m
                UNION ALL
                SELECT ID, TP_PLAN, COD_ITEM, DT_INI, DT_FIM, DT_FIM, ESTQ_SEG,
                       CASE WHEN TP_PLAN LIKE 'D%' THEN -1 ELSE 1 END * ESTQ_SEG, DESC_ITEM
                  FROM CLI_PERFIL_WK WHERE ID < 0 AND ITEMPR_ID = :i AND NVL(TMASC_ITEM_ID, 0) = :m)
         ORDER BY ORDKEY, ID, TIPO""", b)
    dados = [list(r) for r in cursor.fetchall()]
    cursor.execute("""
        SELECT SUBSTR(NATUREZA, 4) NATUREZA, SUM(QTDE) QUANTIDADE FROM (
            SELECT '01.SALDO INICIAL' NATUREZA, ESTOQUE_INICIAL QTDE FROM CLI_PERFIL_WK
             WHERE ID > 0 AND ITEMPR_ID = :i AND NVL(TMASC_ITEM_ID, 0) = :m
            UNION ALL
            SELECT CASE WHEN TP_PLAN = 'DD' THEN '02.DEMANDAS DD' WHEN TP_PLAN = 'DC' THEN '02.DEMANDAS DC'
                        WHEN TP_PLAN = 'DP' THEN '02.DEMANDAS DP' WHEN TP_PLAN = 'DIF' THEN '02.DEMANDAS DIF'
                        WHEN TP_PLAN = 'DIP' THEN '02.DEMANDAS DIP' WHEN TP_PLAN = 'DE' THEN '02.DEMANDAS DE'
                        WHEN TP_PLAN LIKE 'D%' THEN '02.DEMANDAS' WHEN TP_PLAN LIKE 'O%P' THEN '04.ORDENS PLANEJADAS'
                        ELSE '03.ORDENS LIBERADAS/FIRMES' END NATUREZA, ESTQ_SEG QTDE
              FROM CLI_PERFIL_WK WHERE ID < 0 AND ITEMPR_ID = :i AND NVL(TMASC_ITEM_ID, 0) = :m)
         GROUP BY NATUREZA ORDER BY NATUREZA""", b)
    resumo = [list(r) for r in cursor.fetchall()]
    return (list(par) if par else None), dados, resumo


def _norm_valor(v):
    # 0 e 0.0 sao o mesmo numero (a GTT devolvia int, a coluna de TMRP_PAR_ITENS devolve float).
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return repr(float(v))
    return str(v) if v is not None else None


def _norm_linhas(linhas):
    return [tuple(_norm_valor(v) for v in l) for l in linhas]


@pytest.fixture(scope="module")
def legado_disponivel():
    with db_cursor() as (conn, cursor):
        try:
            _proc_legada(cursor, 0)
        except Exception as e:  # sem EXECUTE na procedure do OTIMIZA: nao da' pra comparar
            if "ORA-06550" in str(e) or "PLS-00201" in str(e) or "ORA-00942" in str(e) or "ORA-01031" in str(e):
                pytest.skip(f"procedure do OTIMIZA indisponivel para o A/B: {e}")
            # plano 0 inexistente roda sem erro; qualquer outro erro e' real
            raise


def test_ab_listar(client, legado_disponivel):
    casos = [
        dict(),                                  # defaults da tela
        dict(estoq=0),
        dict(tipo_item="F"),
        dict(tipo_item="C", estoq=0),
        dict(llc=0),
        dict(llc=2),
        dict(descricao="PARAFUSO"),
        dict(descricao="%"),
        dict(descricao="o'brien"),               # aspas: quebraria o SQL dinamico antigo; aqui so' nao deve achar nada
    ]
    total_itens, divergencias = 0, []
    for plano in _planos(client):
        for kw in casos:
            if kw.get("descricao") == "o'brien":
                r = client.get("/api/perfil-item/listar", params={"empresa_id": EMPRESA_ID, "plano": plano, **kw})
                assert r.status_code == 200 and r.json()["count"] == 0
                continue
            r = client.get("/api/perfil-item/listar", params={"empresa_id": EMPRESA_ID, "plano": plano, **kw})
            assert r.status_code == 200, (plano, kw, r.text)
            novo = r.json()
            assert novo["columns"] == ["LLC", "COD_ITEM", "DESC_ITEM", "MASCARA", "CLASSE", "ITEMPR_ID", "TMASC_ITEM_ID"]
            with db_cursor() as (conn, cursor):
                velho = _legado_listar(cursor, plano, **kw)
            total_itens += len(velho)
            if Counter(_norm_linhas(novo["rows"])) != Counter(_norm_linhas(velho)):
                a, b = Counter(_norm_linhas(novo["rows"])), Counter(_norm_linhas(velho))
                divergencias.append((plano, kw, len(novo["rows"]), len(velho),
                                     list((a - b).items())[:2], list((b - a).items())[:2]))
            else:
                # mesma ordem de LLC/DESC_ITEM da procedure (desempate por linha pode variar)
                assert [(x[0], x[2]) for x in novo["rows"]] == [(x[0], x[2]) for x in velho], (plano, kw)
    print(f"\nA/B listar: {total_itens} linhas comparadas (planos x filtros)")
    assert not divergencias, divergencias[:3]


def test_ab_detalhe(client, legado_disponivel):
    divergencias, comparados, com_masc, com_evt = [], 0, 0, 0
    for plano in _planos(client):
        r = client.get("/api/perfil-item/listar", params={"empresa_id": EMPRESA_ID, "plano": plano})
        rows = r.json()["rows"]
        if not rows:
            continue
        passo = max(1, len(rows) // N_DETALHES_POR_PLANO)
        amostra = rows[::passo][:N_DETALHES_POR_PLANO]
        # garante alguns com mascara
        amostra += [x for x in rows if x[6]][:3]
        for linha in amostra:
            itempr_id, masc = linha[5], linha[6] or 0
            for estoq in (1, 0):
                r = client.get("/api/perfil-item/detalhe", params={
                    "empresa_id": EMPRESA_ID, "plano": plano, "itempr_id": itempr_id,
                    "tmasc_item_id": masc, "estoq": estoq})
                assert r.status_code == 200, (plano, itempr_id, masc, r.text)
                novo = r.json()
                with db_cursor() as (conn, cursor):
                    par, dados, resumo = _legado_detalhe(cursor, plano, itempr_id, masc, estoq)
                comparados += 1
                com_masc += 1 if masc else 0
                com_evt += 1 if len(dados) > 1 else 0
                ok = (
                    _norm_linhas([novo["parametros"]["row"]]) == _norm_linhas([par]) if par else novo["parametros"]["row"] is None
                ) and _norm_linhas(novo["dados"]["rows"]) == _norm_linhas(dados) \
                  and _norm_linhas(novo["resumo"]["rows"]) == _norm_linhas(resumo)
                if not ok:
                    divergencias.append((plano, itempr_id, masc, estoq, novo["parametros"]["row"], par,
                                         novo["dados"]["rows"][:2], dados[:2]))
    print(f"\nA/B detalhe: {comparados} itens/estoq comparados ({com_masc} com mascara, {com_evt} com eventos)")
    assert comparados > 0
    assert not divergencias, divergencias[:2]


def test_detalhe_item_inexistente(client):
    r = client.get("/api/perfil-item/detalhe", params={"empresa_id": EMPRESA_ID, "plano": 1, "itempr_id": -1})
    assert r.status_code == 200
    assert r.json()["parametros"]["row"] is None


def test_posicao_1_recusada(client):
    r = client.get("/api/perfil-item/listar", params={"empresa_id": EMPRESA_ID, "plano": 1, "posicao": 1})
    assert r.status_code == 400
