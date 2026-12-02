"""Análise de Ordens: regra de semáforo F/C (offline, sem Oracle). A regra foi conferida contra
OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC em 12 ordens reais (F e C idênticos)."""
import main as srv


def test_sit_demanda():
    assert srv._sit_demanda_ordem(10, 10, 0) == 1      # estoque cobre exatamente
    assert srv._sit_demanda_ordem(10, 4, 6) == 2       # OFs cobrem o que falta
    assert srv._sit_demanda_ordem(10, 4, 5) == 3       # nem estoque nem OFs
    assert srv._sit_demanda_ordem(10, 0, 0) == 3


def test_resumir_sem_demanda():
    r = srv._resumir_ordem_fc([], {})
    assert (r["F"], r["C"], r["pend"]) == (0, 0, 0)


def test_resumir_maior_situacao_por_tipo_e_contagens():
    demandas = [
        ("F", 1, None, 5, 10),   # estoque cobre -> 1
        ("F", 2, None, 5, 0),    # OF cobre -> 2
        ("C", 3, None, 5, 0),    # nada cobre -> 3
        ("C", 4, None, 5, 9),    # estoque cobre -> 1
        ("M", 5, None, 5, 0),    # tipo fora de F/C: ignorado
    ]
    r = srv._resumir_ordem_fc(demandas, {2: {None: 5}})
    assert (r["F"], r["C"]) == (2, 3)
    assert (r["pend"], r["estoque"], r["of"], r["falta"]) == (4, 2, 1, 1)


def test_mascara_casa_of_so_da_mesma_mascara():
    ofs = {7: {100: 50, 200: 50}}
    com = srv._resumir_ordem_fc([("F", 7, 100, 40, 0)], ofs)
    assert com["F"] == 2
    outra = srv._resumir_ordem_fc([("F", 7, 300, 40, 0)], ofs)
    assert outra["F"] == 3
    sem_masc = srv._resumir_ordem_fc([("F", 7, None, 90, 0)], ofs)  # soma todas as OFs do item
    assert sem_masc["F"] == 2
