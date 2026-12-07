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
    BR_UTL_USUARIOS e SELECT em TUSUARIOS (o chamador a fecha/devolve ao pool: aqui o `close()` e' chamado)."""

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
        token = abrir_sessao({"login": usu_login, "nome": nome, "id": usu_id, "superUsuario": super_usuario})
        log_evento(f"Login Focco OK usuario={usu_login} codigo={codigo} ip={ip}", ip="servidor")
        return {"ok": True, "token": token, "login": usu_login, "nome": nome, "superUsuario": super_usuario,
                "ttlSegundos": SESSAO_TTL_S}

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
