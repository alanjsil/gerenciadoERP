"""
Testes do porte de OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC (ramo por demanda) para Python
em /api/ppcp/ordem-demandas (plano-remover-dependencia-otimiza.md, Fase 3 / item 2.4).

- Parte offline: regra pura (_sit_demanda_ind, _ind_com_roteiro, _mensagem_sit_demanda).
- Parte ao vivo: compara a resposta do endpoint (Python) com a mesma consulta
  chamando a funcao do OTIMIZA, em varias ordens abertas. O A/B precisa do
  EXECUTE na funcao (o MAZI_CONSULTA ainda o tem ate a Fase 6); sem ele, pula.

Rodar: pytest tests/test_sit_demanda.py -q
"""
from collections import Counter

import pytest

import main
from main import _ind_com_roteiro, _mensagem_sit_demanda, _sit_demanda_ind, db_cursor

EMPRESA_ID = 1


# ---------------------------------------------------------------- offline
def test_regra_saldo_cobre():
    assert _sit_demanda_ind(10, 10, 0, None) == 1
    assert _sit_demanda_ind(10, 25, 0, None) == 1


def test_regra_sem_ordem_suficiente():
    # falta 6; OFs abertas somam 5 -> 3
    assert _sit_demanda_ind(10, 4, 5, 777) == 3
    assert _sit_demanda_ind(10, 0, 0, None) == 3


def test_regra_of_cobre_devolve_maior_id():
    # falta 6; OFs somam 6 (ou mais) -> ID da OF
    assert _sit_demanda_ind(10, 4, 6, 777) == 777
    assert _sit_demanda_ind(10, 0, 50, 123) == 123


def test_troca_pelo_roteiro_final():
    assert _ind_com_roteiro(777, {777: -9001}) == -9001
    assert _ind_com_roteiro(777, {}) == 777          # sem roteiro final: mantem a OF
    assert _ind_com_roteiro(1, {1: -5}) == 1          # so' IND > 3 e' trocado
    assert _ind_com_roteiro(3, {3: -5}) == 3
    assert _ind_com_roteiro(-1, {}) == -1


def test_mensagens():
    assert _mensagem_sit_demanda(-1, {}, {}) is None
    assert _mensagem_sit_demanda(0, {}, {}) == "Requisitada"
    assert _mensagem_sit_demanda(1, {}, {}) == "Em estoque"
    assert _mensagem_sit_demanda(3, {}, {}) == "Sem ordem"
    assert _mensagem_sit_demanda(4, {}, {}) == "Em trânsito"
    assert _mensagem_sit_demanda(9, {}, {}) == "Item comprado"
    assert _mensagem_sit_demanda(777, {777: "12345"}, {}) == "Em produção na OF 12345 (sem apontamento)"
    assert _mensagem_sit_demanda(-9001, {}, {9001: ("12345", "10", "CORTE")}) == "Em produção na OF 12345 (10-CORTE)"
    # sem linha encontrada: o Oracle devolvia "Em produção " (concatenacao com NULL)
    assert _mensagem_sit_demanda(777, {}, {}) == "Em produção "


# ---------------------------------------------------------------- ao vivo (A/B)
# Referencia = comportamento antigo: a funcao OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC chamada
# demanda a demanda + o mesmo CASE de MENSAGEM que existia no SQL da rota. (Embutir a
# funcao na query grande, como a rota fazia, chega a passar de 3 min em algumas ordens -
# o porte em Python responde essas em ~0,6 s; por isso o A/B chama a funcao isolada.)
SQL_DEMANDAS = """
    SELECT I.COD_ITEM, ENG.TP_ITEM, D.ID,
           CASE WHEN D.FINAL = 0 AND D.QTDE_PENDENTE > 0 THEN 1 ELSE 0 END ABERTA
      FROM FOCCO3I.TDEMANDAS D, FOCCO3I.TITENS_PLANEJAMENTO P, FOCCO3I.TITENS_EMPR IE,
           FOCCO3I.TITENS I, FOCCO3I.TITENS_ENGENHARIA ENG
     WHERE D.ORDEM_ID = :ordem_id AND P.ID = D.ITPL_ID AND IE.ID = P.ITEMPR_ID
       AND I.ID = IE.ITEM_ID AND ENG.ITEMPR_ID = IE.ID
     ORDER BY ENG.TP_ITEM, I.COD_ITEM, D.ID
"""

SQL_MENSAGEM_LEGADA = """
    SELECT CASE WHEN :ind = -1 THEN NULL
                WHEN :ind = 0 THEN 'Requisitada'
                WHEN :ind = 4 THEN 'Em trânsito'
                WHEN :ind = 1 THEN 'Em estoque'
                WHEN :ind = 3 THEN 'Sem ordem'
                WHEN :ind = 9 THEN 'Item comprado'
                ELSE 'Em produção ' ||
                     CASE WHEN :ind > 0 THEN
                         (SELECT 'na OF ' || NUM_ORDEM || ' (sem apontamento)' FROM FOCCO3I.TORDENS WHERE ID = :ind)
                     ELSE
                         (SELECT 'na OF ' || NUM_ORDEM || ' (' || OP.COD_OPERACAO || '-' || OP.DESCRICAO || ')'
                            FROM FOCCO3I.TORDENS O, FOCCO3I.TORDENS_ROT R, FOCCO3I.TOPERACAO OP
                           WHERE R.ID = -:ind AND O.ID = R.ORDEM_ID AND OP.ID = R.OPERACAO_ID)
                     END
           END FROM DUAL
"""

N_ORDENS = 150


def _ordens_amostra(cursor):
    # Ordens abertas com demanda, espalhadas pelo ID (nao so' as primeiras).
    cursor.execute("""
        SELECT NUM_ORDEM, ID FROM (
            SELECT O.NUM_ORDEM, O.ID, ROW_NUMBER() OVER (ORDER BY O.ID) RN, COUNT(*) OVER () TOT
              FROM FOCCO3I.TORDENS O
             WHERE O.EMPR_ID = :e AND O.FINAL = 0
               AND EXISTS (SELECT 1 FROM FOCCO3I.TDEMANDAS D WHERE D.ORDEM_ID = O.ID)
        ) WHERE MOD(RN, GREATEST(1, CEIL(TOT / :n))) = 0
    """, {"e": EMPRESA_ID, "n": N_ORDENS})
    return [(r[0], r[1]) for r in cursor.fetchall()]


def _legado(cursor, ordem_id):
    # [(COD_ITEM, MENSAGEM)] na ordem da rota, pelo comportamento antigo.
    cursor.execute(SQL_DEMANDAS, {"ordem_id": ordem_id})
    demandas = cursor.fetchall()
    saida = []
    for cod_item, tp_item, dem_id, aberta in demandas:
        if aberta:
            cursor.execute("SELECT OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC(NULL, :d, :tp) FROM DUAL",
                           {"d": dem_id, "tp": tp_item})
            ind = cursor.fetchone()[0]
        else:
            ind = -1
        cursor.execute(SQL_MENSAGEM_LEGADA, {"ind": ind})
        saida.append((cod_item, cursor.fetchone()[0], ind))
    return saida


def test_ab_endpoint_vs_funcao_oracle(client):
    with db_cursor() as (conn, cursor):
        ordens = _ordens_amostra(cursor)
        try:
            cursor.execute("SELECT OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC(NULL, -1, 'F') FROM DUAL")
        except Exception as e:  # sem EXECUTE na funcao do OTIMIZA: nao da' pra comparar
            pytest.skip(f"funcao do OTIMIZA indisponivel para o A/B: {e}")
    if not ordens:
        pytest.skip("nenhuma ordem aberta com demanda")

    divergencias, demandas_total, tipos = [], 0, Counter()
    for num, ordem_id in ordens:
        r = client.get("/api/ppcp/ordem-demandas", params={"empresa_id": EMPRESA_ID, "num_ordem": num})
        assert r.status_code == 200, (num, r.text)
        novo = r.json()
        assert novo["columns"][-1] == "MENSAGEM"
        with db_cursor() as (conn, cursor):
            velho = _legado(cursor, ordem_id)
        demandas_total += len(velho)
        for _cod, _msg, ind in velho:
            tipos["roteiro(<-1)" if ind < -1 else "OF(>3)" if ind > 3 else str(ind)] += 1
        a = [(row[0], row[-1]) for row in novo["rows"]]
        b = [(cod, msg) for cod, msg, _ind in velho]
        if a != b:
            divergencias.append((num, [x for x in zip(a, b) if x[0] != x[1]][:3]))

    print(f"\nA/B: {len(ordens)} ordens, {demandas_total} demandas; IND por tipo: {dict(tipos)}")
    assert not divergencias, f"{len(divergencias)} ordem(ns) divergem, ex.: {divergencias[:3]}"
