"""Suite que bate no banco de verdade (somente leitura): grants, pacotes do ERP e consulta de permissao.

Nada aqui usa mock. A fonte de verdade dos grants e' o proprio `Claude outputs/Outros Docs/schema.sql`: se alguem
acrescentar um GRANT la e esquecer de aplicar no banco, o teste correspondente falha com o nome do objeto.
Rodar: pytest "tests banco" -q
"""
import re
from pathlib import Path

import pytest

import main as srv
import login_focco

_RAIZ = Path(__file__).resolve().parent.parent
_SCHEMA = _RAIZ / "Claude outputs" / "Outros Docs" / "schema.sql"

# Pacotes/procedures do ERP que as telas que gravam chamam (receita em CLAUDE.md): se ficarem INVALID, a gravacao quebra.
_PACOTES_GRAVACAO = [
    "DB_MAN_ORDENS_MOVTO", "FOCCO3I_PRODUCAO", "DB_EST_MOV_ESTQ", "DB_MAN_DEMANDAS", "BR_UTL_USUARIOS", "FF_SESSION",
]


def _grants_do_schema(usuario: str):
    """[(privilegio, 'OWNER.OBJETO')] dos GRANT ... ON owner.obj TO <usuario> do schema.sql (ignora os de sistema)."""
    texto = _SCHEMA.read_text(encoding="utf-8")
    saida = []
    for m in re.finditer(r"^\s*GRANT\s+(.+?)\s+ON\s+([A-Z0-9_$]+\.[A-Z0-9_$]+)\s+TO\s+([A-Z0-9_]+)\s*;", texto, re.I | re.M):
        privs, obj, para = m.group(1), m.group(2).upper(), m.group(3).upper()
        if para != usuario:
            continue
        for p in privs.split(","):
            saida.append((p.strip().upper(), obj))
    return saida


def _privilegios_do_usuario(cursor):
    cursor.execute("SELECT PRIVILEGE, TABLE_SCHEMA || '.' || TABLE_NAME FROM ALL_TAB_PRIVS WHERE GRANTEE = USER")
    return {(p, o) for p, o in cursor.fetchall()}


@pytest.fixture(scope="module")
def con_consumo():
    """Conexao do usuario que GRAVA (MAZI_CONSUMO), pelo mesmo pool que as rotas usam."""
    try:
        conn = srv._consumo_pool_obter().acquire()
    except Exception as e:  # sem DB_CONSUMO_* no .env: nao ha o que testar
        pytest.skip(f"pool de consumo indisponivel: {e}")
    yield conn
    conn.close()


# --------------------------------------------------------------------------- grants

def test_schema_sql_tem_grants_para_conferir():
    assert len(_grants_do_schema("MAZI_CONSUMO")) >= 20
    assert len(_grants_do_schema("MAZI_CONSULTA")) >= 50


def test_mazi_consumo_tem_todos_os_grants_do_schema(con_consumo):
    cur = con_consumo.cursor()
    tem = _privilegios_do_usuario(cur)
    faltando = [f"{p} {o}" for p, o in _grants_do_schema("MAZI_CONSUMO") if (p, o) not in tem]
    assert not faltando, "Grants do schema.sql ausentes para MAZI_CONSUMO: " + "; ".join(faltando)


def test_mazi_consulta_tem_todos_os_grants_do_schema(client):
    with srv.db_cursor() as (conn, cur):
        tem = _privilegios_do_usuario(cur)
    faltando = [f"{p} {o}" for p, o in _grants_do_schema("MAZI_CONSULTA") if (p, o) not in tem]
    assert not faltando, "Grants do schema.sql ausentes para MAZI_CONSULTA: " + "; ".join(faltando)


# --------------------------------------------------------------------------- pacotes do ERP

def test_pacotes_de_gravacao_existem_e_estao_validos(con_consumo):
    cur = con_consumo.cursor()
    cur.execute(
        "SELECT OBJECT_NAME, OBJECT_TYPE, STATUS FROM ALL_OBJECTS "
        "WHERE OWNER = 'FOCCO3I' AND OBJECT_NAME IN (" + ",".join(f"'{n}'" for n in _PACOTES_GRAVACAO) + ") "
        "AND OBJECT_TYPE IN ('PACKAGE', 'PACKAGE BODY', 'PROCEDURE', 'FUNCTION')"
    )
    linhas = cur.fetchall()
    achados = {n for n, _, _ in linhas}
    assert achados == set(_PACOTES_GRAVACAO), f"nao enxergo: {set(_PACOTES_GRAVACAO) - achados}"
    invalidos = [f"{n} ({t})" for n, t, s in linhas if s != "VALID"]
    assert not invalidos, "Objetos INVALID (rode DBMS_UTILITY.COMPILE_SCHEMA): " + ", ".join(invalidos)


def test_procedure_de_estrutura_do_mrp_valida(client):
    with srv.db_cursor() as (conn, cur):
        cur.execute("SELECT STATUS FROM ALL_OBJECTS WHERE OWNER = 'OTIMIZA' AND OBJECT_NAME = 'CLI_AUX_EP_PR' AND OBJECT_TYPE = 'PROCEDURE'")
        row = cur.fetchone()
    assert row, "OTIMIZA.CLI_AUX_EP_PR nao existe/nao visivel"
    assert row[0] == "VALID"


# --------------------------------------------------------------------------- permissao por programa (login_focco)

@pytest.mark.parametrize("programa", [login_focco.PROG_CONSUMO, login_focco.PROG_APONTAMENTO])
def test_telas_de_gravacao_existem_em_tmenus(con_consumo, programa):
    cur = con_consumo.cursor()
    cur.execute("SELECT COUNT(*) FROM FOCCO3I.TMENUS WHERE UPPER(NOME) = :p", {"p": programa})
    assert cur.fetchone()[0] >= 1, f"programa {programa} nao existe em TMENUS: a conferencia de permissao negaria todo mundo"


@pytest.mark.parametrize("programa", [login_focco.PROG_CONSUMO, login_focco.PROG_APONTAMENTO])
def test_consulta_de_permissao_roda_no_banco_real(programa):
    """A consulta de verdade (sem mock) executa com o usuario de consumo e devolve linhas no formato esperado."""
    obter = lambda: srv._consumo_pool_obter().acquire()  # noqa: E731
    conn = obter()
    try:
        cur = conn.cursor()
        cur.execute("SELECT ID FROM FOCCO3I.TUSUARIOS WHERE ROWNUM <= 50")
        ids = [r[0] for r in cur.fetchall()]
    finally:
        conn.close()
    assert ids, "TUSUARIOS vazia"
    algum_com_acesso = False
    for usu_id in ids:
        linhas = login_focco._consultar_permissao(obter, usu_id, programa)
        for origem, ro, bloq in linhas:
            assert origem in ("U", "G")
            assert int(ro or 0) in (0, 1)
            assert int(bloq or 0) in (0, 1)
        d = login_focco.decidir_permissao(linhas)
        assert set(d) == {"acesso", "gravacao", "motivo"}
        algum_com_acesso = algum_com_acesso or d["acesso"]
    if not algum_com_acesso:
        pytest.skip(f"nenhum dos 50 primeiros usuarios tem {programa}: query rodou, mas nao deu para ver um caso positivo")


def test_usuario_inexistente_nao_tem_permissao():
    obter = lambda: srv._consumo_pool_obter().acquire()  # noqa: E731
    for programa in (login_focco.PROG_CONSUMO, login_focco.PROG_APONTAMENTO):
        d = login_focco.decidir_permissao(login_focco._consultar_permissao(obter, -1, programa))
        assert d["acesso"] is False and d["gravacao"] is False


def test_rota_de_gravacao_nega_com_token_invalido_sem_tocar_no_banco(client):
    """Sem sessao: 401 (e nao 503), ou seja, a checagem de permissao nem chega a consultar o ERP."""
    r = client.post("/api/apontamento/apontar", json={}, headers={"X-Focco-Token": "inventado"})
    assert r.status_code == 401
    r = client.post("/api/consumo-componentes/consumir", json={}, headers={"X-Focco-Token": "inventado"})
    assert r.status_code == 401


def test_rota_de_gravacao_com_sessao_valida_confere_permissao_real(client):
    """Sessao simulada de um usuario que NAO existe no ERP: a permissao real (sem mock) tem de dar 403, nunca 503 (grant
    faltando) nem 200. E' o teste que acusa o ORA-00942 de grant ausente."""
    token = login_focco.abrir_sessao({"login": "INEXISTENTE", "nome": "Teste", "id": -1, "superUsuario": False})
    h = {"X-Focco-Token": token}
    corpo_apont = {"ordem": 1, "operacao": 1, "boas": 1}
    r = client.post("/api/apontamento/apontar", json=corpo_apont, headers=h)
    assert r.status_code == 403, r.text
    r = client.post("/api/consumo-componentes/consumir", json={"demandaId": 1, "qtde": 1}, headers=h)
    assert r.status_code == 403, r.text
    r = client.post("/api/apontamento/estornar", json={"movtoId": 1}, headers=h)
    assert r.status_code == 403, r.text
