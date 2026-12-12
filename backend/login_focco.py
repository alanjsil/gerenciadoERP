"""Login do Focco (ERP) para as telas que GRAVAM no ERP: Consumo de Componentes e Apontamento de Ordens.

Quem abre uma dessas telas informa o usuario e a senha do FoccoERP (a mesma tela de login do portal). O servidor
confere o par chamando a funcao do proprio ERP, FOCCO3I.BR_UTL_USUARIOS.AUTENTICA(login, senha), le o cadastro em
FOCCO3I.TUSUARIOS (nome e situacao: ativo, bloqueado, vencido) e devolve um TOKEN de sessao que vale por
SESSAO_TTL_S (2 horas). As rotas que gravam recebem o token no header X-Focco-Token (nunca a senha) e usam o login
validado como o usuario gravado no ERP.

Modulo independente do Gerenciador: NAO importa oracle_server nem main (regra do projeto para arquivos de rotas).
O main.py so faz:

    import login_focco
    login_focco.registrar(app, rota_api=rota_api, log_evento=log_evento,
                          obter_conexao=lambda: _consumo_pool_obter().acquire())

e cada rota que grava chama `login_focco.exigir_sessao(x_focco_token)`, que devolve {login, nome, id, ...} ou
levanta 401.

Permissao por programa (2026-12-11): ter login valido nao basta; a rota que grava chama
`login_focco.exigir_permissao(token, PROG_...)`, que confere no cadastro do ERP se o usuario tem a TELA equivalente
(FEST0111 no Consumo, FPRD0201 no Apontamento/Estorno) e se ela nao esta como SOMENTE LEITURA. Fontes (as mesmas do
cadastro de usuarios do FoccoERP): acesso direto (TUSUARIOS_TMENUS) e acesso por grupo (TUSUARIOS_TGRPUSUS ->
TGRUPOS_USUARIOS ativo e dentro da vigencia -> TGRPUSUS_TMENUS). Regra: grava se QUALQUER origem tiver a tela sem
SOMENTE_LEITURA (a mais permissiva vence); so' com origens somente leitura => 403; sem nenhuma origem => 403; menu
TMENUS.BLOQUEADO => 403. A consulta roda a cada gravacao (revogar no ERP vale na hora) e falha FECHADA (erro => 503).

Rotas:
  POST /api/login-focco          {usuario, senha} -> {ok, token, login, nome, ttlSegundos}  (401 se nao confere)
  GET  /api/login-focco/modal    -> trecho HTML do modal (web/gerenciador/html/login-focco.html), carregado pelo front sob demanda
  GET  /api/login-focco/sessao   header X-Focco-Token -> {ok, login, nome, restanteSegundos}  (401 se expirou)
  POST /api/login-focco/sair     header X-Focco-Token -> descarta o token

Cuidados: a senha vai no CORPO do POST (nunca na URL, que o middleware loga) e nunca e' logada nem guardada; as
sessoes ficam so em memoria (reiniciar o servidor derruba todas: a tela pede o login de novo); ha trava por IP
contra tentativa em massa. O servidor fala so http: use na rede interna.
A conexao vem do pool do MAZI_CONSUMO, que precisa de EXECUTE em BR_UTL_USUARIOS e SELECT em TUSUARIOS (schema.sql).
"""
import os
import re
import secrets
import threading
import time
from collections import deque
from datetime import date

from fastapi import Header, HTTPException, Request
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

SESSAO_TTL_S = 7200  # validade do token: 2 horas, contadas do login
MAX_SESSOES = 500  # teto de sessoes em memoria (as expiradas sao descartadas antes)
MAX_FALHAS = 5  # tentativas erradas por IP ...
JANELA_FALHAS_S = 300  # ... dentro desta janela => 429

PROG_CONSUMO = "FEST0111"  # Requisicao de Itens (Planejada): Consumo de Componentes
PROG_APONTAMENTO = "FPRD0201"  # Apontamento de Operacoes da Ordem: apontar e estornar apontamento

_obter_conexao = None  # preenchido por registrar(); usado por exigir_permissao
_sessoes = {}  # token -> {"login", "nome", "id", "superUsuario", "expira" (monotonic)}
_falhas = {}  # ip -> deque de instantes (monotonic) das falhas recentes
_lock = threading.Lock()

class _Credenciais(BaseModel):
    usuario: str
    senha: str

def _limpar_expiradas(agora: float) -> None:
    # chamar com _lock
    for t in [t for t, s in _sessoes.items() if s["expira"] <= agora]:
        del _sessoes[t]

def abrir_sessao(dados: dict) -> str:
    """Cria a sessao e devolve o token. `dados` = {login, nome, id, superUsuario}."""
    token = secrets.token_urlsafe(32)
    agora = time.monotonic()
    with _lock:
        _limpar_expiradas(agora)
        while len(_sessoes) >= MAX_SESSOES:  # descarta a mais antiga
            del _sessoes[min(_sessoes, key=lambda t: _sessoes[t]["expira"])]
        _sessoes[token] = {**dados, "expira": agora + SESSAO_TTL_S}
    return token

def exigir_sessao(token) -> dict:
    """Valida o token do header X-Focco-Token; devolve a sessao ({login, nome, id, superUsuario, restanteSegundos}) ou 401."""
    if not token:
        raise HTTPException(status_code=401, detail="Faça login com seu usuário do Focco.")
    agora = time.monotonic()
    with _lock:
        s = _sessoes.get(str(token))
        if s is None or s["expira"] <= agora:
            _sessoes.pop(str(token), None)
            raise HTTPException(status_code=401, detail="Sessão expirada. Faça login novamente.")
        return {**{k: v for k, v in s.items() if k != "expira"}, "restanteSegundos": int(s["expira"] - agora)}

def _consultar_permissao(obter_conexao, usu_id, programa: str) -> list:
    """Linhas (origem 'U' direto / 'G' grupo, somente_leitura 0/1, menu_bloqueado) que dao a tela `programa` ao usuario."""
    conn = obter_conexao()
    try:
        conn.call_timeout = 15000
        cur = conn.cursor()
        cur.execute(
            """
            SELECT 'U' AS ORIGEM, NVL(x.SOMENTE_LEITURA, 0) AS RO, NVL(m.BLOQUEADO, 0) AS BLOQ
              FROM FOCCO3I.TUSUARIOS_TMENUS x
              JOIN FOCCO3I.TMENUS m ON m.ID = x.TMENUS_ID
             WHERE x.USU_ID = :usu AND UPPER(m.NOME) = :prog
            UNION ALL
            SELECT 'G', NVL(gm.SOMENTE_LEITURA, 0), NVL(m.BLOQUEADO, 0)
              FROM FOCCO3I.TUSUARIOS_TGRPUSUS g
              JOIN FOCCO3I.TGRUPOS_USUARIOS gu
                ON gu.ID = g.GRPUSU_ID AND gu.ATIVO = 1
               AND TRUNC(SYSDATE) BETWEEN NVL(gu.DATA_INICIO, TRUNC(SYSDATE)) AND NVL(gu.DATA_FIM, TRUNC(SYSDATE))
              JOIN FOCCO3I.TGRPUSUS_TMENUS gm ON gm.GRPUSU_ID = g.GRPUSU_ID
              JOIN FOCCO3I.TMENUS m ON m.ID = gm.TMENUS_ID
             WHERE g.USU_ID = :usu AND UPPER(m.NOME) = :prog
            """,
            {"usu": usu_id, "prog": programa.upper()},
        )
        return cur.fetchall()
    finally:
        try:
            conn.close()
        except Exception:
            pass

def decidir_permissao(linhas) -> dict:
    """Aplica a regra sobre as linhas de `_consultar_permissao`. Devolve {acesso, gravacao, motivo}."""
    linhas = [l for l in (linhas or [])]
    if not linhas:
        return {"acesso": False, "gravacao": False, "motivo": "sem acesso à tela"}
    if any(int(l[2] or 0) for l in linhas):
        return {"acesso": False, "gravacao": False, "motivo": "tela bloqueada no ERP"}
    gravacao = any(int(l[1] or 0) == 0 for l in linhas)
    return {"acesso": True, "gravacao": gravacao, "motivo": "" if gravacao else "tela somente leitura"}

def permissao_programa(usu_id, programa: str) -> dict:
    """{acesso, gravacao, motivo} do usuario para a tela `programa` (consulta o ERP agora)."""
    if _obter_conexao is None:
        raise RuntimeError("login_focco.registrar() ainda nao foi chamado")
    return decidir_permissao(_consultar_permissao(_obter_conexao, usu_id, programa))

def exigir_permissao(token, programa: str, *, descricao: str = "") -> dict:
    """exigir_sessao + confere se o usuario pode GRAVAR na tela `programa` do ERP. 401 sem sessao; 403 sem permissao;
    503 se o cadastro de permissoes nao puder ser lido (falha fechada, nunca libera)."""
    sessao = exigir_sessao(token)
    try:
        perm = permissao_programa(sessao["id"], programa)
    except HTTPException:
        raise
    except Exception as e:
        if "ORA-00942" in str(e) or "ORA-01031" in str(e):
            erro = f"O usuário de consumo não pode ler o cadastro de permissões (grants em schema.sql): {str(e)[:160]}"
        else:
            erro = f"Não foi possível conferir a permissão no ERP: {str(e)[:160]}"
        print(f"[login_focco] permissao {programa} usuario={sessao['login']} ERRO {erro}", flush=True)
        raise HTTPException(status_code=503, detail="Não foi possível conferir sua permissão no ERP agora. Tente novamente.")
    if not (perm["acesso"] and perm["gravacao"]):
        nome = descricao or programa
        if perm["motivo"] == "tela somente leitura":
            detalhe = f"Seu usuário ({sessao['login']}) tem {nome} ({programa}) apenas como somente leitura no Focco."
        elif perm["motivo"] == "tela bloqueada no ERP":
            detalhe = f"A tela {nome} ({programa}) está bloqueada no Focco."
        else:
            detalhe = f"Seu usuário ({sessao['login']}) não tem permissão no Focco para {nome} ({programa})."
        raise HTTPException(status_code=403, detail=detalhe)
    return sessao

def _bloqueado(ip: str) -> bool:
    agora = time.monotonic()
    with _lock:
        fila = _falhas.get(ip)
        if not fila:
            return False
        while fila and agora - fila[0] > JANELA_FALHAS_S:
            fila.popleft()
        return len(fila) >= MAX_FALHAS

def _registrar_falha(ip: str) -> None:
    with _lock:
        _falhas.setdefault(ip, deque()).append(time.monotonic())

def _conferir_no_erp(obter_conexao, login: str, senha: str):
    """Devolve (codigo_do_erp, dados_do_usuario|None). dados so vem quando a senha confere."""
    conn = obter_conexao()
    try:
        conn.call_timeout = 30000
        cur = conn.cursor()
        codigo = cur.callfunc("FOCCO3I.BR_UTL_USUARIOS.AUTENTICA", str, [login, senha]) or ""
        if codigo not in ("OK_01", "OK_02"):
            return codigo, None
        cur.execute(
            "SELECT ID, LOGIN, NOME, ATIVO, NVL(USUARIO_BLOQUEADO, 0), DATA_FIM "
            "FROM FOCCO3I.TUSUARIOS WHERE UPPER(LOGIN) = :l",
            {"l": login},
        )
        linha = cur.fetchone()
        return codigo, linha
    finally:
        try:
            conn.close()
        except Exception:  # devolver ao pool nunca pode derrubar a resposta
            pass

def registrar(app, *, rota_api, log_evento, obter_conexao) -> None:
    """Registra as rotas de login. `obter_conexao()` devolve uma conexao Oracle do usuario com EXECUTE em
    BR_UTL_USUARIOS e SELECT em TUSUARIOS (o chamador a fecha/devolve ao pool: aqui o `close()` e' chamado).
    A mesma conexao le' o cadastro de permissoes (SELECT em TMENUS, TUSUARIOS_TMENUS, TUSUARIOS_TGRPUSUS,
    TGRUPOS_USUARIOS, TGRPUSUS_TMENUS; ver schema.sql)."""
    global _obter_conexao
    _obter_conexao = obter_conexao

    @app.post("/api/login-focco")
    @rota_api
    def login_focco(corpo: _Credenciais, request: Request):
        ip = request.client.host if request.client else "?"
        login = re.sub(r"[^\w.\-]", "", corpo.usuario.strip()).upper()
        if not login or not corpo.senha:
            raise HTTPException(status_code=400, detail="Informe usuário e senha.")
        if len(login) > 20 or len(corpo.senha) > 100:  # tamanhos de TUSUARIOS.LOGIN / SENHA
            raise HTTPException(status_code=400, detail="Usuário ou senha com tamanho inválido.")
        if _bloqueado(ip):
            log_evento(f"Login Focco BLOQUEADO (excesso de falhas) ip={ip} usuario={login}", erro=True)
            raise HTTPException(status_code=429, detail="Muitas tentativas. Aguarde alguns minutos.")

        try:
            codigo, linha = _conferir_no_erp(obter_conexao, login, corpo.senha)
        except Exception as e:
            if "ORA-00942" in str(e) or "PLS-00201" in str(e):
                log_evento(f"Login Focco: o usuario de consumo nao tem grant (schema.sql): {str(e)[:200]}", erro=True)
                raise HTTPException(
                    status_code=503,
                    detail="O usuário de consumo não tem permissão para conferir o login (EXECUTE em BR_UTL_USUARIOS / SELECT em TUSUARIOS, ver schema.sql).",
                )
            raise
        if codigo not in ("OK_01", "OK_02") or linha is None:
            _registrar_falha(ip)
            log_evento(f"Login Focco RECUSADO usuario={login} codigo={codigo or 'vazio'} ip={ip}", erro=True)
            # mensagem unica: nao diz se foi o usuario ou a senha que errou
            raise HTTPException(status_code=401, detail="Usuário ou senha incorretos.")

        usu_id, usu_login, nome, ativo, bloqueado, data_fim = linha
        motivo = ""
        if not ativo:
            motivo = "Usuário inativo no Focco."
        elif bloqueado:
            motivo = "Usuário bloqueado no Focco."
        elif data_fim is not None and data_fim.date() < date.today():
            motivo = "Usuário vencido no Focco."
        if motivo:
            log_evento(f"Login Focco NEGADO usuario={login} motivo={motivo} ip={ip}", erro=True)
            raise HTTPException(status_code=403, detail=motivo)

        super_usuario = codigo == "OK_01"
        permissoes = {}
        for prog in (PROG_CONSUMO, PROG_APONTAMENTO):  # informativo p/ a tela; a gravacao confere de novo
            try:
                p = permissao_programa(usu_id, prog)
                permissoes[prog] = {"acesso": p["acesso"], "gravacao": p["gravacao"]}
            except Exception:
                permissoes[prog] = None  # nao deu para conferir: a tela nao esconde nada, a rota decide
        token = abrir_sessao({"login": usu_login, "nome": nome, "id": usu_id, "superUsuario": super_usuario})
        log_evento(f"Login Focco OK usuario={usu_login} codigo={codigo} ip={ip}", ip="servidor")
        return {"ok": True, "token": token, "login": usu_login, "nome": nome, "superUsuario": super_usuario,
                "permissoes": permissoes, "ttlSegundos": SESSAO_TTL_S}

    @app.get("/api/login-focco/modal", response_class=HTMLResponse)
    def login_focco_modal():
        caminho = os.path.join(os.path.dirname(os.path.abspath(__file__)), os.pardir, "web", "gerenciador", "html", "login-focco.html")
        with open(caminho, encoding="utf-8") as f:
            return HTMLResponse(f.read(), headers={"Cache-Control": "no-cache"})

    @app.get("/api/login-focco/sessao")
    @rota_api
    def login_focco_sessao(x_focco_token: str | None = Header(default=None)):
        s = exigir_sessao(x_focco_token)
        return {"ok": True, "login": s["login"], "nome": s["nome"], "restanteSegundos": s["restanteSegundos"]}

    @app.post("/api/login-focco/sair")
    @rota_api
    def login_focco_sair(x_focco_token: str | None = Header(default=None)):
        if x_focco_token:
            with _lock:
                _sessoes.pop(str(x_focco_token), None)
        return {"ok": True}
