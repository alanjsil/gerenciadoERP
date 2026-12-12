"""
Perfil do Item sem OTIMIZA.CLI_PERFIL_PR (plano-remover-dependencia-otimiza.md, Fase 4 / item 2.5).

/api/perfil-item/listar e /detalhe leem direto do FOCCO3I (CTEs PRF_* em main.py).
Os testes A/B contra a procedure antiga foram removidos em 2026-12-10 (o objeto nao existe mais).

Rodar: pytest tests/test_perfil_item_sem_otimiza.py -q
"""
EMPRESA_ID = 1


def test_detalhe_item_inexistente(client):
    r = client.get("/api/perfil-item/detalhe", params={"empresa_id": EMPRESA_ID, "plano": 1, "itempr_id": -1})
    assert r.status_code == 200
    assert r.json()["parametros"]["row"] is None


def test_posicao_1_recusada(client):
    r = client.get("/api/perfil-item/listar", params={"empresa_id": EMPRESA_ID, "plano": 1, "posicao": 1})
    assert r.status_code == 400
