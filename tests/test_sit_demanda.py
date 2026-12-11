"""
Testes do porte de OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC (ramo por demanda) para Python
em /api/ppcp/ordem-demandas (plano-remover-dependencia-otimiza.md, Fase 3 / item 2.4).

Regra pura, offline (_sit_demanda_ind, _ind_com_roteiro, _mensagem_sit_demanda).
O A/B contra a funcao antiga foi removido em 2026-12-10 (o objeto nao existe mais).

Rodar: pytest tests/test_sit_demanda.py -q
"""
from main import _ind_com_roteiro, _mensagem_sit_demanda, _sit_demanda_ind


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
