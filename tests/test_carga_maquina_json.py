"""
Testes do fluxo de salvar o resultado da Carga Maquina em JSON (snapshot +
cenarios) e da senha em PUT /api/carga-maquina/config (chave temposPadrao).

Diferente de test_endpoints.py, estes testes escrevem em disco - por isso
redirecionam CARGA_DADOS_DIR/CONFIG_PATH para uma pasta temporaria (nunca
tocam em data/ nem em config.json reais) e nao dependem de dado do Oracle.
"""
import pytest

import oracle_server

EMPRESA = 1
OUTRA_EMPRESA = 3


@pytest.fixture(autouse=True)
def pasta_isolada(tmp_path, monkeypatch):
    monkeypatch.setattr(oracle_server, "CARGA_DADOS_DIR", tmp_path / "carga-maquina")
    monkeypatch.setattr(oracle_server, "CONFIG_PATH", tmp_path / "carga-maquina" / "config.json")
    monkeypatch.setattr(oracle_server, "CONFIG_PATH_LEGADO", tmp_path / "config_legado.json")
    monkeypatch.setattr(oracle_server, "_config_cache", {})
    return tmp_path


def _payload(n_ops=3, **extra):
    corpo = {
        "operacoes": [{"op": i, "dtInicialDate": 1700000000000 + i} for i in range(n_ops)],
        "meta": {"calculadoEm": 1700000000000},
    }
    corpo.update(extra)
    return corpo


# --------------------------------------------------------------------------
# Snapshot
# --------------------------------------------------------------------------
def test_snapshot_vazio_devolve_null(client):
    r = client.get("/api/carga-maquina/snapshot", params={"empresa_id": EMPRESA})
    assert r.status_code == 200
    assert r.json() is None


def test_snapshot_salvar_e_ler_roundtrip(client):
    corpo = _payload(5)
    r = client.put("/api/carga-maquina/snapshot", params={"empresa_id": EMPRESA}, json=corpo)
    assert r.status_code == 200
    assert r.json()["ok"] is True
    assert isinstance(r.json()["salvoNoServidorEm"], int)

    lido = client.get("/api/carga-maquina/snapshot", params={"empresa_id": EMPRESA}).json()
    assert lido["id"] == "atual"
    assert lido["operacoes"] == corpo["operacoes"]  # servidor nao interpreta o payload
    assert lido["meta"] == corpo["meta"]
    assert lido["salvoNoServidorEm"] > 0


def test_snapshot_sobrescreve_o_anterior(client):
    client.put("/api/carga-maquina/snapshot", params={"empresa_id": EMPRESA}, json=_payload(2))
    client.put("/api/carga-maquina/snapshot", params={"empresa_id": EMPRESA}, json=_payload(7))
    lido = client.get("/api/carga-maquina/snapshot", params={"empresa_id": EMPRESA}).json()
    assert len(lido["operacoes"]) == 7


def test_snapshot_exige_lista_de_operacoes(client):
    for corpo in ({}, {"operacoes": "x"}, {"operacoes": None}):
        r = client.put("/api/carga-maquina/snapshot", params={"empresa_id": EMPRESA}, json=corpo)
        assert r.status_code == 400


def test_snapshot_aceita_lista_vazia(client):
    r = client.put("/api/carga-maquina/snapshot", params={"empresa_id": EMPRESA}, json={"operacoes": []})
    assert r.status_code == 200


def test_snapshot_isolado_por_empresa(client):
    client.put("/api/carga-maquina/snapshot", params={"empresa_id": EMPRESA}, json=_payload(4))
    outra = client.get("/api/carga-maquina/snapshot", params={"empresa_id": OUTRA_EMPRESA})
    assert outra.json() is None


def test_snapshot_preserva_acentos_e_nao_deixa_tmp(client, pasta_isolada):
    corpo = _payload(1)
    corpo["meta"]["obs"] = "Produção – ação"
    client.put("/api/carga-maquina/snapshot", params={"empresa_id": EMPRESA}, json=corpo)
    lido = client.get("/api/carga-maquina/snapshot", params={"empresa_id": EMPRESA}).json()
    assert lido["meta"]["obs"] == "Produção – ação"
    pasta = pasta_isolada / "carga-maquina" / str(EMPRESA)
    assert (pasta / "snapshot.json").exists()
    assert not list(pasta.glob("*.tmp"))  # escrita atomica: tmp foi renomeado


def test_snapshot_corrompido_vira_null(client, pasta_isolada):
    pasta = pasta_isolada / "carga-maquina" / str(EMPRESA)
    pasta.mkdir(parents=True)
    (pasta / "snapshot.json").write_text("{ nao e json", encoding="utf-8")
    r = client.get("/api/carga-maquina/snapshot", params={"empresa_id": EMPRESA})
    assert r.status_code == 200
    assert r.json() is None


# --------------------------------------------------------------------------
# Cenarios
# --------------------------------------------------------------------------
def _cenario(nome="Cenário base", criado=1700000000000, n_ops=3):
    return _payload(n_ops, nome=nome, criadoEm=criado, totalOperacoes=n_ops)


def test_cenarios_lista_vazia(client):
    r = client.get("/api/carga-maquina/cenarios", params={"empresa_id": EMPRESA})
    assert r.status_code == 200
    assert r.json() == []


def test_cenario_salvar_listar_obter(client):
    r = client.put("/api/carga-maquina/cenarios/c1", params={"empresa_id": EMPRESA}, json=_cenario())
    assert r.status_code == 200 and r.json() == {"ok": True}

    lista = client.get("/api/carga-maquina/cenarios", params={"empresa_id": EMPRESA}).json()
    assert lista == [{"id": "c1", "nome": "Cenário base", "criadoEm": 1700000000000, "totalOperacoes": 3}]
    assert "operacoes" not in lista[0]  # listagem so traz metadados

    cheio = client.get("/api/carga-maquina/cenarios/c1", params={"empresa_id": EMPRESA}).json()
    assert cheio["id"] == "c1"
    assert len(cheio["operacoes"]) == 3


def test_cenarios_ordenados_do_mais_novo_para_o_mais_antigo(client):
    for cid, criado in (("a", 100), ("b", 300), ("c", 200)):
        client.put(f"/api/carga-maquina/cenarios/{cid}", params={"empresa_id": EMPRESA}, json=_cenario(criado=criado))
    ids = [c["id"] for c in client.get("/api/carga-maquina/cenarios", params={"empresa_id": EMPRESA}).json()]
    assert ids == ["b", "c", "a"]


def test_cenario_regravar_mesmo_id_atualiza_indice(client):
    client.put("/api/carga-maquina/cenarios/c1", params={"empresa_id": EMPRESA}, json=_cenario(nome="v1"))
    client.put("/api/carga-maquina/cenarios/c1", params={"empresa_id": EMPRESA}, json=_cenario(nome="v2", n_ops=9))
    lista = client.get("/api/carga-maquina/cenarios", params={"empresa_id": EMPRESA}).json()
    assert len(lista) == 1
    assert lista[0]["nome"] == "v2" and lista[0]["totalOperacoes"] == 9


def test_cenario_total_operacoes_default_e_tamanho_da_lista(client):
    corpo = {"nome": "sem total", "criadoEm": 1, "operacoes": [{}, {}]}
    client.put("/api/carga-maquina/cenarios/c1", params={"empresa_id": EMPRESA}, json=corpo)
    lista = client.get("/api/carga-maquina/cenarios", params={"empresa_id": EMPRESA}).json()
    assert lista[0]["totalOperacoes"] == 2


def test_cenario_exige_nome_e_operacoes(client):
    p = {"empresa_id": EMPRESA}
    assert client.put("/api/carga-maquina/cenarios/c1", params=p, json={"operacoes": []}).status_code == 400
    assert client.put("/api/carga-maquina/cenarios/c1", params=p, json={"nome": "x"}).status_code == 400
    assert client.put("/api/carga-maquina/cenarios/c1", params=p, json={"nome": "x", "operacoes": 1}).status_code == 400


def test_cenario_inexistente_404(client):
    r = client.get("/api/carga-maquina/cenarios/nao_existe", params={"empresa_id": EMPRESA})
    assert r.status_code == 404


def test_cenario_isolado_por_empresa(client):
    client.put("/api/carga-maquina/cenarios/c1", params={"empresa_id": EMPRESA}, json=_cenario())
    assert client.get("/api/carga-maquina/cenarios", params={"empresa_id": OUTRA_EMPRESA}).json() == []
    r = client.get("/api/carga-maquina/cenarios/c1", params={"empresa_id": OUTRA_EMPRESA})
    assert r.status_code == 404


@pytest.mark.parametrize("cid", ["a b", "a.b", "x" * 65, "%2e%2e", "a$b", "_indice"])
def test_cenario_id_invalido_400(client, cid):
    p = {"empresa_id": EMPRESA}
    assert client.put(f"/api/carga-maquina/cenarios/{cid}", params=p, json=_cenario()).status_code == 400
    assert client.get(f"/api/carga-maquina/cenarios/{cid}", params=p).status_code == 400
    assert client.delete(f"/api/carga-maquina/cenarios/{cid}", params=p).status_code == 400


def test_cenario_path_traversal_nao_escreve_fora(client, pasta_isolada):
    p = {"empresa_id": EMPRESA}
    r = client.put("/api/carga-maquina/cenarios/..%2F..%2Fescapou", params=p, json=_cenario())
    assert r.status_code in (400, 404)
    assert not list(pasta_isolada.rglob("escapou*"))


def test_cenario_excluir_move_para_lixeira(client, pasta_isolada):
    p = {"empresa_id": EMPRESA}
    client.put("/api/carga-maquina/cenarios/c1", params=p, json=_cenario())
    client.put("/api/carga-maquina/cenarios/c2", params=p, json=_cenario(nome="outro"))

    r = client.delete("/api/carga-maquina/cenarios/c1", params=p)
    assert r.status_code == 200 and r.json() == {"ok": True}

    assert client.get("/api/carga-maquina/cenarios/c1", params=p).status_code == 404
    assert [c["id"] for c in client.get("/api/carga-maquina/cenarios", params=p).json()] == ["c2"]

    lixeira = pasta_isolada / "carga-maquina" / str(EMPRESA) / "cenarios" / "_excluidos"
    assert len(list(lixeira.glob("c1_*.json"))) == 1  # arquivo preservado, nao apagado


def test_cenario_excluir_inexistente_e_idempotente(client):
    r = client.delete("/api/carga-maquina/cenarios/nao_existe", params={"empresa_id": EMPRESA})
    assert r.status_code == 200


# --------------------------------------------------------------------------
# Senha para salvar tempos padrao (PUT /api/carga-maquina/config)
# --------------------------------------------------------------------------
SENHA = oracle_server.SENHA_FATURAMENTO_MENSAL


def test_config_tempos_sem_senha_401(client):
    r = client.put("/api/carga-maquina/config", json={"chave": "temposPadrao", "valor": {"X": 1}})
    assert r.status_code == 401
    assert "temposPadrao" not in client.get("/api/carga-maquina/config").json()


def test_config_tempos_senha_errada_401(client):
    r = client.put(
        "/api/carga-maquina/config",
        json={"chave": "temposPadrao", "valor": {"X": 1}},
        headers={"X-Senha-Faturamento": "errada"},
    )
    assert r.status_code == 401
    assert "temposPadrao" not in client.get("/api/carga-maquina/config").json()


def test_config_tempos_senha_correta_grava(client, pasta_isolada):
    r = client.put(
        "/api/carga-maquina/config",
        json={"chave": "temposPadrao", "valor": {"X": 1}},
        headers={"X-Senha-Faturamento": SENHA},
    )
    assert r.status_code == 200
    assert client.get("/api/carga-maquina/config").json()["temposPadrao"] == {"X": 1}
    assert (pasta_isolada / "carga-maquina" / "config.json").exists()


def test_config_outras_chaves_continuam_sem_senha(client):
    for chave in ("turnos", "feriados", "recursosCentros"):
        r = client.put("/api/carga-maquina/config", json={"chave": chave, "valor": []})
        assert r.status_code == 200, chave


def test_config_sem_chave_400(client):
    assert client.put("/api/carga-maquina/config", json={"valor": 1}).status_code == 400


def test_config_migra_arquivo_legado_da_raiz(pasta_isolada):
    import json
    oracle_server.CONFIG_PATH_LEGADO.write_text(json.dumps({"turnos": [1, 2]}), encoding="utf-8")
    assert not oracle_server.CONFIG_PATH.exists()
    assert oracle_server._load_config() == {"turnos": [1, 2]}
    assert json.loads(oracle_server.CONFIG_PATH.read_text(encoding="utf-8")) == {"turnos": [1, 2]}
    assert oracle_server.CONFIG_PATH_LEGADO.exists()  # nao apaga o antigo


def test_config_novo_local_tem_prioridade_sobre_legado(pasta_isolada):
    import json
    oracle_server.CONFIG_PATH_LEGADO.write_text(json.dumps({"a": 1}), encoding="utf-8")
    oracle_server._save_config({"b": 2})
    assert oracle_server._load_config() == {"b": 2}
