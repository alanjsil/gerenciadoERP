"""Gestao de Projetos (GestaoProjetos/): testes offline do backend (banco SQLite temporario, sem Oracle).

Monta um FastAPI proprio so com o router do sistema; cada teste tem banco novo. Cobre: primeiro acesso, login e
bloqueio, CSRF, usuarios e papeis, permissao por projeto (gestor/editor/leitor), revisao otimista, regras de
responsavel e de ultimo gestor/administrador, configuracao e paginas estaticas.
"""
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from starlette.testclient import TestClient

_GP = Path(__file__).resolve().parent.parent / "GestaoProjetos"
sys.path.insert(0, str(_GP))
import projetos_rotas  # noqa: E402
import projetos_seg  # noqa: E402

H = {"X-Projetos": "1"}
SENHA = "Senha#2026x"
HOJE, FIM = "2026-12-01", "2026-12-31"


@pytest.fixture()
def app_gp(tmp_path):
    app = FastAPI()
    app.include_router(projetos_rotas.criar_router_projetos(caminho_db=tmp_path / "projetos.db"))
    return app


def _cli(app, headers=H):
    return TestClient(app, headers=headers)


@pytest.fixture()
def admin(app_gp):
    c = _cli(app_gp)
    assert c.post("/api/projetos/setup", json={"nome": "Admin", "login": "admin", "senha": SENHA}).status_code == 200
    assert c.post("/api/projetos/login", json={"login": "admin", "senha": SENHA}).status_code == 200
    return c


def _usuario(admin_c, app, login, papel="usuario"):
    r = admin_c.post("/api/projetos/usuarios", json={"nome": login.title(), "login": login, "senha": SENHA, "papel": papel, "trocar_senha": False})
    assert r.status_code == 200, r.text
    c = _cli(app)
    assert c.post("/api/projetos/login", json={"login": login, "senha": SENHA}).status_code == 200
    return c, r.json()["id"]


def _projeto(c, nome="Projeto A", **extra):
    r = c.post("/api/projetos/p", json={"nome": nome, "inicio": HOJE, "fim": FIM, **extra})
    assert r.status_code == 200, r.text
    return r.json()


# ------------------------------------------------------------------ acesso
def test_primeiro_acesso_e_setup_so_uma_vez(app_gp):
    c = _cli(app_gp)
    assert c.get("/api/projetos/sessao").json()["precisa_setup"] is True
    assert c.post("/api/projetos/setup", json={"nome": "A", "login": "ana", "senha": SENHA}).status_code == 200
    s = c.get("/api/projetos/sessao").json()
    assert s["precisa_setup"] is False and s["usuario"] is None
    assert c.post("/api/projetos/setup", json={"nome": "B", "login": "bia", "senha": SENHA}).status_code == 409


def test_setup_recusa_senha_fraca_e_login_invalido(app_gp):
    c = _cli(app_gp)
    assert c.post("/api/projetos/setup", json={"nome": "A", "login": "ana", "senha": "123"}).status_code == 400
    assert c.post("/api/projetos/setup", json={"nome": "A", "login": "A B", "senha": SENHA}).status_code == 400


def test_login_errado_e_bloqueio_apos_cinco_falhas(app_gp, admin):
    c = _cli(app_gp)
    for _ in range(5):
        assert c.post("/api/projetos/login", json={"login": "admin", "senha": "errada"}).status_code == 401
    assert c.post("/api/projetos/login", json={"login": "admin", "senha": SENHA}).status_code == 429


def test_logout_encerra_a_sessao(admin):
    assert admin.get("/api/projetos/sessao").json()["usuario"]["login"] == "admin"
    assert admin.post("/api/projetos/logout").status_code == 200
    assert admin.get("/api/projetos/sessao").json()["usuario"] is None
    assert admin.get("/api/projetos/p").status_code == 401


def test_escrita_sem_header_csrf_e_recusada(app_gp, admin):
    sem = TestClient(app_gp)
    sem.cookies.update(admin.cookies)
    assert sem.post("/api/projetos/p", json={"nome": "X", "inicio": HOJE, "fim": FIM}).status_code == 403
    assert sem.get("/api/projetos/p").status_code == 200


def test_senha_provisoria_obriga_a_troca(app_gp, admin):
    r = admin.post("/api/projetos/usuarios", json={"nome": "Novo", "login": "novo", "senha": SENHA})
    assert r.status_code == 200
    c = _cli(app_gp)
    assert c.post("/api/projetos/login", json={"login": "novo", "senha": SENHA}).json()["usuario"]["trocar_senha"] is True
    assert c.get("/api/projetos/p").status_code == 403
    assert c.post("/api/projetos/senha", json={"atual": SENHA, "nova": "outraSenha#9"}).status_code == 200
    assert c.get("/api/projetos/p").status_code == 200


def test_trocar_senha_exige_a_atual(app_gp, admin):
    assert admin.post("/api/projetos/senha", json={"atual": "errada", "nova": "outraSenha#9"}).status_code == 400
    assert admin.post("/api/projetos/senha", json={"atual": SENHA, "nova": "123"}).status_code == 400


# ------------------------------------------------------------------ usuarios
def test_so_admin_gerencia_usuarios(app_gp, admin):
    c, _ = _usuario(admin, app_gp, "bruno")
    assert c.get("/api/projetos/usuarios").status_code == 403
    assert c.post("/api/projetos/usuarios", json={"nome": "X", "login": "xis", "senha": SENHA}).status_code == 403
    assert c.get("/api/projetos/usuarios/opcoes").status_code == 200  # lista enxuta serve para escolher membros
    assert admin.get("/api/projetos/usuarios").status_code == 200


def test_login_duplicado_e_ultimo_admin(app_gp, admin):
    _usuario(admin, app_gp, "carla")
    assert admin.post("/api/projetos/usuarios", json={"nome": "Outra", "login": "CARLA", "senha": SENHA}).status_code == 409
    meu_id = [u for u in admin.get("/api/projetos/usuarios").json()["usuarios"] if u["login"] == "admin"][0]["id"]
    assert admin.put(f"/api/projetos/usuarios/{meu_id}", json={"ativo": False}).status_code == 409
    assert admin.put(f"/api/projetos/usuarios/{meu_id}", json={"papel": "usuario"}).status_code == 409


def test_desativar_usuario_derruba_a_sessao(app_gp, admin):
    c, uid = _usuario(admin, app_gp, "davi")
    assert c.get("/api/projetos/p").status_code == 200
    assert admin.put(f"/api/projetos/usuarios/{uid}", json={"ativo": False}).status_code == 200
    assert c.get("/api/projetos/p").status_code == 401
    assert _cli(app_gp).post("/api/projetos/login", json={"login": "davi", "senha": SENHA}).status_code == 401


def test_admin_redefine_senha_e_usuario_precisa_trocar(app_gp, admin):
    c, uid = _usuario(admin, app_gp, "eva")
    assert admin.put(f"/api/projetos/usuarios/{uid}", json={"nova_senha": "Provisoria#77"}).status_code == 200
    assert c.get("/api/projetos/p").status_code == 401
    c2 = _cli(app_gp)
    assert c2.post("/api/projetos/login", json={"login": "eva", "senha": "Provisoria#77"}).json()["usuario"]["trocar_senha"] is True


# ------------------------------------------------------------------ projetos e permissao
def test_projeto_so_aparece_para_membros_e_admin(app_gp, admin):
    a, _ = _usuario(admin, app_gp, "ana")
    b, _ = _usuario(admin, app_gp, "beto")
    p = _projeto(a)
    pid = p["projeto"]["id"]
    assert p["nivel"] == "gestor"
    assert [x["nome"] for x in a.get("/api/projetos/p").json()["projetos"]] == ["Projeto A"]
    assert b.get("/api/projetos/p").json()["projetos"] == []
    assert b.get(f"/api/projetos/p/{pid}").status_code == 404
    assert len(admin.get("/api/projetos/p").json()["projetos"]) == 1  # admin enxerga tudo
    assert admin.get(f"/api/projetos/p/{pid}").json()["nivel"] == "gestor"


def test_leitor_so_le_editor_edita_etapas_e_acoes_gestor_edita_tudo(app_gp, admin):
    a, _ = _usuario(admin, app_gp, "ana")
    b, bid = _usuario(admin, app_gp, "beto")
    pid = _projeto(a)["projeto"]["id"]
    assert a.post(f"/api/projetos/p/{pid}/membros", json={"usuario_id": bid, "permissao": "leitor", "funcao": "Apoio"}).status_code == 200
    et = {"nome": "Etapa 1", "inicio": HOJE, "fim": FIM, "progresso": 10}
    ac = {"oque": "Fazer X", "prazo": FIM}
    assert b.get(f"/api/projetos/p/{pid}").json()["nivel"] == "leitor"
    assert b.post(f"/api/projetos/p/{pid}/etapas", json=et).status_code == 403
    assert b.post(f"/api/projetos/p/{pid}/acoes", json=ac).status_code == 403
    assert a.put(f"/api/projetos/p/{pid}/membros/{bid}", json={"usuario_id": bid, "permissao": "editor"}).status_code == 200
    assert b.post(f"/api/projetos/p/{pid}/etapas", json=et).status_code == 200
    assert b.post(f"/api/projetos/p/{pid}/acoes", json=ac).status_code == 200
    d = b.get(f"/api/projetos/p/{pid}").json()
    assert b.put(f"/api/projetos/p/{pid}", json={"nome": "Novo nome", "inicio": HOJE, "fim": FIM, "rev": d["projeto"]["rev"]}).status_code == 403
    assert b.post(f"/api/projetos/p/{pid}/membros", json={"usuario_id": bid, "permissao": "gestor"}).status_code == 403
    assert b.delete(f"/api/projetos/p/{pid}").status_code == 403


def test_revisao_otimista_recusa_alteracao_sobre_versao_velha(app_gp, admin):
    a, _ = _usuario(admin, app_gp, "ana")
    d = _projeto(a)
    pid, rev = d["projeto"]["id"], d["projeto"]["rev"]
    corpo = {"nome": "Renomeado", "inicio": HOJE, "fim": FIM, "rev": rev}
    r = a.put(f"/api/projetos/p/{pid}", json=corpo)
    assert r.status_code == 200 and r.json()["projeto"]["rev"] == rev + 1
    assert a.put(f"/api/projetos/p/{pid}", json=corpo).status_code == 409  # mesma rev de novo
    assert a.put(f"/api/projetos/p/{pid}", json={**corpo, "rev": None}).status_code == 400

    e = a.post(f"/api/projetos/p/{pid}/etapas", json={"nome": "E", "inicio": HOJE, "fim": FIM}).json()["etapas"][0]
    corpo_e = {"nome": "E", "inicio": HOJE, "fim": FIM, "progresso": 50, "rev": e["rev"]}
    assert a.put(f"/api/projetos/p/{pid}/etapas/{e['id']}", json=corpo_e).status_code == 200
    assert a.put(f"/api/projetos/p/{pid}/etapas/{e['id']}", json=corpo_e).status_code == 409


def test_responsavel_precisa_ser_membro_e_sai_junto_com_o_membro(app_gp, admin):
    a, aid = _usuario(admin, app_gp, "ana")
    _, cid = _usuario(admin, app_gp, "caio")
    pid = _projeto(a)["projeto"]["id"]
    assert a.post(f"/api/projetos/p/{pid}/acoes", json={"oque": "Y", "prazo": FIM, "resp_id": cid}).status_code == 400
    a.post(f"/api/projetos/p/{pid}/membros", json={"usuario_id": cid, "permissao": "editor"})
    d = a.post(f"/api/projetos/p/{pid}/acoes", json={"oque": "Y", "prazo": FIM, "resp_id": cid}).json()
    assert d["acoes"][0]["resp_id"] == cid
    d = a.delete(f"/api/projetos/p/{pid}/membros/{cid}").json()
    assert d["acoes"][0]["resp_id"] is None


def test_projeto_precisa_de_ao_menos_um_gestor(app_gp, admin):
    a, aid = _usuario(admin, app_gp, "ana")
    pid = _projeto(a)["projeto"]["id"]
    assert a.delete(f"/api/projetos/p/{pid}/membros/{aid}").status_code == 409
    assert a.put(f"/api/projetos/p/{pid}/membros/{aid}", json={"usuario_id": aid, "permissao": "leitor"}).status_code == 409


def test_validacoes_de_data_status_e_progresso(app_gp, admin):
    a, _ = _usuario(admin, app_gp, "ana")
    assert a.post("/api/projetos/p", json={"nome": "X", "inicio": "2026-13-40", "fim": FIM}).status_code == 400
    assert a.post("/api/projetos/p", json={"nome": "X", "inicio": FIM, "fim": HOJE}).status_code == 400
    assert a.post("/api/projetos/p", json={"nome": "X", "inicio": HOJE, "fim": FIM, "status": "nada"}).status_code == 400
    pid = _projeto(a)["projeto"]["id"]
    assert a.post(f"/api/projetos/p/{pid}/etapas", json={"nome": "E", "inicio": HOJE, "fim": FIM, "progresso": 150}).status_code == 422
    assert a.post(f"/api/projetos/p/{pid}/acoes", json={"oque": "Z", "prazo": FIM, "status": "x"}).status_code == 400


def test_excluir_projeto_e_auditoria(app_gp, admin):
    a, _ = _usuario(admin, app_gp, "ana")
    pid = _projeto(a)["projeto"]["id"]
    a.post(f"/api/projetos/p/{pid}/acoes", json={"oque": "W", "prazo": FIM})
    ev = a.get(f"/api/projetos/p/{pid}/auditoria").json()["eventos"]
    assert {(e["entidade"], e["acao"]) for e in ev} >= {("projeto", "criar"), ("acao", "criar")}
    assert a.delete(f"/api/projetos/p/{pid}").status_code == 200
    assert a.get("/api/projetos/p").json()["projetos"] == []
    assert a.get(f"/api/projetos/p/{pid}").status_code == 404


def test_resumo_da_lista_calcula_progresso_e_atrasos(app_gp, admin):
    a, _ = _usuario(admin, app_gp, "ana")
    pid = _projeto(a)["projeto"]["id"]
    a.post(f"/api/projetos/p/{pid}/etapas", json={"nome": "E1", "inicio": "2026-12-01", "fim": "2026-12-10", "progresso": 100})
    a.post(f"/api/projetos/p/{pid}/etapas", json={"nome": "E2", "inicio": "2026-12-11", "fim": "2026-12-20", "progresso": 0})
    a.post(f"/api/projetos/p/{pid}/acoes", json={"oque": "Velha", "prazo": "2020-01-01"})
    a.post(f"/api/projetos/p/{pid}/acoes", json={"oque": "Feita", "prazo": "2020-01-01", "status": "concluida"})
    r = a.get("/api/projetos/p").json()["projetos"][0]
    assert r["progresso"] == 50 and r["acoes_abertas"] == 1 and r["acoes_atrasadas"] == 1


# ------------------------------------------------------------------ configuracao
def test_config_restringe_criacao_de_projetos(app_gp, admin):
    a, _ = _usuario(admin, app_gp, "ana")
    assert a.put("/api/projetos/config", json={"usuarios_criam_projetos": False}).status_code == 403
    assert admin.put("/api/projetos/config", json={"usuarios_criam_projetos": False, "nome_sistema": "Obras"}).json()["nome_sistema"] == "Obras"
    assert a.post("/api/projetos/p", json={"nome": "X", "inicio": HOJE, "fim": FIM}).status_code == 403
    assert admin.post("/api/projetos/p", json={"nome": "X", "inicio": HOJE, "fim": FIM}).status_code == 200
    assert a.get("/api/projetos/sessao").json()["config"]["usuarios_criam_projetos"] is False


# ------------------------------------------------------------------ seguranca (unidade) e paginas
def test_hash_de_senha_nao_guarda_texto_puro():
    h = projetos_seg.hash_senha("MinhaSenha#1")
    assert "MinhaSenha" not in h and h.startswith("scrypt$")
    assert projetos_seg.confere_senha("MinhaSenha#1", h) and not projetos_seg.confere_senha("outra", h)
    assert not projetos_seg.confere_senha("x", "lixo")
    assert projetos_seg.validar_senha("12345678") is not None and projetos_seg.validar_senha("abc") is not None
    assert projetos_seg.validar_senha("Boa#Senha1") is None


def test_pagina_e_arquivos_estaticos(app_gp):
    c = TestClient(app_gp)
    r = c.get("/projetos")
    assert r.status_code == 200 and "Projetos" in r.text and "no-cache" in r.headers["cache-control"]
    assert c.get("/projetos/").status_code == 200
    import re
    for url in re.findall(r'(?:src|href)="(/projetos/[^"]+)"', r.text):
        assert c.get(url).status_code == 200, url
    assert "?v=" in r.text  # versionado pelo mtime
    assert c.get("/projetos/js/../projetos_rotas.py").status_code == 404
    assert c.get("/projetos/js/nao_existe.js").status_code == 404
