"""Gestão de Projetos (/projetos e /api/projetos): sistema independente do Gerenciador.

Compartilha com o Gerenciador só o esquema de cores (/css/mazi-tokens.css) e a infraestrutura do oracle_server.py
(que carrega este módulo, como faz com o Inventário). Dados num SQLite próprio (dados/projetos.db), login com
conta própria e permissão por projeto (gestor / editor / leitor). Não usa o Oracle e não importa main nem oracle_server.

Rotas de API (todas com o cookie de sessão `proj_sessao`; escrita exige o header `X-Projetos: 1`):
  GET  /api/projetos/sessao | POST setup, login, logout, senha
  GET/POST /api/projetos/usuarios, PUT /usuarios/{id} (admin), GET /usuarios/opcoes, GET/PUT /config
  GET/POST /api/projetos/p, GET/PUT/DELETE /p/{id}, membros, etapas, acoes, auditoria
"""
import os
import re
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse, HTMLResponse
from pydantic import BaseModel, Field

import projetos_seg as seg
from projetos_db import Banco, agora

PASTA = Path(__file__).resolve().parent
COOKIE = "proj_sessao"
NIVEL = {"leitor": 1, "editor": 2, "gestor": 3}
STATUS_PROJ = ("planejado", "andamento", "pausado", "concluido")
STATUS_ACAO = ("aberta", "andamento", "concluida")
CONFIG_PADRAO = {"nome_sistema": "Projetos", "sessao_horas": "12", "usuarios_criam_projetos": "1", "senha_minima": "8"}
_RE_LOGIN = re.compile(r"^[a-z0-9._-]{3,40}$")
_RE_ASSET = re.compile(r'((?:src|href)=")(/projetos/(?:js|css)/[^"?#]+)(")')


# ------------------------------------------------------------------ modelos de entrada
class LoginIn(BaseModel):
    login: str = Field(max_length=80)
    senha: str = Field(max_length=200)


class SetupIn(BaseModel):
    nome: str = Field(min_length=1, max_length=120)
    login: str = Field(max_length=80)
    senha: str = Field(max_length=200)


class SenhaIn(BaseModel):
    atual: str = Field(max_length=200)
    nova: str = Field(max_length=200)


class UsuarioIn(BaseModel):
    nome: str = Field(min_length=1, max_length=120)
    login: str = Field(max_length=80)
    senha: str = Field(max_length=200)
    papel: str = "usuario"
    trocar_senha: bool = True


class UsuarioPut(BaseModel):
    nome: Optional[str] = Field(default=None, min_length=1, max_length=120)
    login: Optional[str] = Field(default=None, max_length=80)
    papel: Optional[str] = None
    ativo: Optional[bool] = None
    nova_senha: Optional[str] = Field(default=None, max_length=200)


class ConfigIn(BaseModel):
    nome_sistema: Optional[str] = Field(default=None, min_length=1, max_length=60)
    sessao_horas: Optional[int] = Field(default=None, ge=1, le=720)
    usuarios_criam_projetos: Optional[bool] = None
    senha_minima: Optional[int] = Field(default=None, ge=6, le=64)


class ProjetoIn(BaseModel):
    nome: str = Field(min_length=1, max_length=160)
    descricao: str = Field(default="", max_length=4000)
    status: str = "planejado"
    inicio: str
    fim: str
    rev: Optional[int] = None


class MembroIn(BaseModel):
    usuario_id: int
    permissao: str = "editor"
    funcao: str = Field(default="", max_length=80)


class EtapaIn(BaseModel):
    nome: str = Field(min_length=1, max_length=160)
    inicio: str
    fim: str
    progresso: int = Field(default=0, ge=0, le=100)
    resp_id: Optional[int] = None
    rev: Optional[int] = None


class AcaoIn(BaseModel):
    oque: str = Field(min_length=1, max_length=300)
    porque: str = Field(default="", max_length=2000)
    resp_id: Optional[int] = None
    prazo: str
    esforco: float = Field(default=0, ge=0, le=100000)
    status: str = "aberta"
    rev: Optional[int] = None


# ------------------------------------------------------------------ utilidades
def _data(v: str, campo: str) -> str:
    try:
        datetime.strptime(v, "%Y-%m-%d")
    except (ValueError, TypeError):
        raise HTTPException(400, f"Data inválida em {campo} (use AAAA-MM-DD).")
    return v


def _periodo(inicio: str, fim: str) -> None:
    _data(inicio, "início")
    _data(fim, "fim")
    if fim < inicio:
        raise HTTPException(400, "O fim não pode ser antes do início.")


def _login(v: str) -> str:
    v = (v or "").strip().lower()
    if not _RE_LOGIN.match(v):
        raise HTTPException(400, "Usuário: 3 a 40 caracteres, só letras minúsculas, números, ponto, hífen e sublinhado.")
    return v


def _escolha(v: str, validos, campo: str) -> str:
    if v not in validos:
        raise HTTPException(400, f"Valor inválido em {campo}.")
    return v


def _publico(u) -> dict:
    return {"id": u["id"], "nome": u["nome"], "login": u["login"], "papel": u["papel"], "trocar_senha": bool(u["trocar_senha"])}


def _cfg(c) -> dict:
    d = dict(CONFIG_PADRAO)
    for r in c.execute("SELECT chave, valor FROM config"):
        d[r["chave"]] = r["valor"]
    return d


def _cfg_publica(d: dict) -> dict:
    return {"nome_sistema": d["nome_sistema"], "sessao_horas": int(d["sessao_horas"]),
            "usuarios_criam_projetos": d["usuarios_criam_projetos"] == "1", "senha_minima": int(d["senha_minima"])}


def _dias(a: str, b: str) -> int:
    return (datetime.strptime(b, "%Y-%m-%d") - datetime.strptime(a, "%Y-%m-%d")).days


def _progresso(etapas) -> int:
    tot = soma = 0
    for e in etapas:
        d = max(1, _dias(e["inicio"], e["fim"]) + 1)
        tot += d
        soma += d * e["progresso"]
    return round(soma / tot) if tot else 0


def _aud(c, u, pid, entidade, eid, acao, detalhe="") -> None:
    c.execute("INSERT INTO auditoria (em, usuario_id, projeto_id, entidade, entidade_id, acao, detalhe) VALUES (?,?,?,?,?,?,?)",
              (agora(), u["id"] if u else None, pid, entidade, eid, acao, str(detalhe)[:300]))


def criar_router_projetos(db_cursor=None, log_evento=None, rota_api=None, caminho_db=None):
    """Mesma assinatura do Inventário (db_cursor/rota_api são aceitos mas não usados: o banco é o SQLite próprio)."""
    caminho = caminho_db or os.environ.get("GP_DB") or (PASTA / "dados" / "projetos.db")
    banco = Banco(caminho)
    limite = seg.LimiteTentativas()
    hash_falso = seg.hash_senha("senha-de-mentira")  # iguala o tempo de resposta de usuário inexistente

    def _log(msg, erro=False):
        if log_evento:
            try:
                log_evento(f"[projetos] {msg}", ip="projetos", erro=erro)
            except Exception:
                pass

    # ---------------- sessão / permissão
    def _sessao(request: Request):
        tok = request.cookies.get(COOKIE)
        if not tok:
            return None
        with banco.leitura() as c:
            r = c.execute(
                "SELECT u.id, u.nome, u.login, u.papel, u.trocar_senha FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id "
                "WHERE s.token_hash = ? AND s.expira_em > ? AND u.ativo = 1", (seg.hash_token(tok), agora())).fetchone()
        return dict(r) if r else None

    def exigir_csrf(request: Request):
        if request.method not in ("GET", "HEAD", "OPTIONS") and request.headers.get("x-projetos") != "1":
            raise HTTPException(403, "Requisição recusada.")

    def usuario_atual(request: Request):
        u = _sessao(request)
        if not u:
            raise HTTPException(401, "Entre para continuar.")
        if u["trocar_senha"] and request.url.path not in ("/api/projetos/senha", "/api/projetos/logout"):
            raise HTTPException(403, "Troque sua senha antes de continuar.")
        return u

    def so_admin(u=Depends(usuario_atual)):
        if u["papel"] != "admin":
            raise HTTPException(403, "Só o administrador pode fazer isso.")
        return u

    def _nivel(c, u, pid) -> int:
        if u["papel"] == "admin":
            return 3
        r = c.execute("SELECT permissao FROM membros WHERE projeto_id = ? AND usuario_id = ?", (pid, u["id"])).fetchone()
        return NIVEL.get(r["permissao"], 0) if r else 0

    def _exigir(c, u, pid, minimo):
        p = c.execute("SELECT * FROM projetos WHERE id = ? AND excluido_em IS NULL", (pid,)).fetchone()
        n = _nivel(c, u, pid) if p else 0
        if not p or n == 0:
            raise HTTPException(404, "Projeto não encontrado.")
        if n < minimo:
            raise HTTPException(403, "Você não tem permissão para esta ação.")
        return p, n

    def _resp_ok(c, pid, resp_id):
        if resp_id is None:
            return None
        if not c.execute("SELECT 1 FROM membros WHERE projeto_id = ? AND usuario_id = ?", (pid, resp_id)).fetchone():
            raise HTTPException(400, "O responsável precisa ser membro do projeto.")
        return resp_id

    def _rev_ok(rowcount):
        if rowcount == 0:
            raise HTTPException(409, "Este item foi alterado por outra pessoa. Recarregue a página e tente de novo.")

    router = APIRouter(dependencies=[Depends(exigir_csrf)])

    # ================================================================== acesso (sessão, setup, login, senha)
    @router.get("/api/projetos/sessao")
    def sessao(request: Request):
        with banco.leitura() as c:
            ha_usuarios = c.execute("SELECT 1 FROM usuarios LIMIT 1").fetchone() is not None
            cfg = _cfg_publica(_cfg(c))
        return {"precisa_setup": not ha_usuarios, "usuario": _sessao(request), "config": cfg}

    @router.post("/api/projetos/setup")
    def setup(d: SetupIn):
        """Primeiro acesso: cria o administrador. Só funciona enquanto não existe nenhum usuário."""
        login = _login(d.login)
        with banco.escrita() as c:
            if c.execute("SELECT 1 FROM usuarios LIMIT 1").fetchone():
                raise HTTPException(409, "O sistema já foi configurado.")
            erro = seg.validar_senha(d.senha, int(_cfg(c)["senha_minima"]))
            if erro:
                raise HTTPException(400, erro)
            c.execute("INSERT INTO usuarios (nome, login, senha_hash, papel, criado_em) VALUES (?,?,?,?,?)",
                      (d.nome.strip(), login, seg.hash_senha(d.senha), "admin", agora()))
        _log(f"administrador inicial criado: {login}")
        return {"ok": True}

    @router.post("/api/projetos/login")
    def login(d: LoginIn, request: Request, response: Response):
        ip = request.client.host if request.client else "?"
        chave = f"{d.login.strip().lower()}|{ip}"
        if limite.bloqueado(chave):
            raise HTTPException(429, "Muitas tentativas. Aguarde alguns minutos e tente de novo.")
        with banco.leitura() as c:
            u = c.execute("SELECT * FROM usuarios WHERE login = ?", (d.login.strip().lower(),)).fetchone()
        ok = seg.confere_senha(d.senha, u["senha_hash"] if u else hash_falso) and bool(u) and bool(u["ativo"])
        if not ok:
            limite.falhou(chave)
            _log(f"login recusado: {d.login.strip().lower()} ({ip})")
            raise HTTPException(401, "Usuário ou senha inválidos.")
        limite.zerar(chave)
        with banco.escrita() as c:
            horas = int(_cfg(c)["sessao_horas"])
            tok = seg.novo_token()
            c.execute("DELETE FROM sessoes WHERE expira_em < ?", (agora(),))
            c.execute("INSERT INTO sessoes (token_hash, usuario_id, criado_em, expira_em, ip) VALUES (?,?,?,?,?)",
                      (seg.hash_token(tok), u["id"], agora(), (datetime.now() + timedelta(hours=horas)).isoformat(timespec="seconds"), ip))
            c.execute("UPDATE usuarios SET ultimo_acesso = ? WHERE id = ?", (agora(), u["id"]))
        response.set_cookie(COOKIE, tok, max_age=horas * 3600, httponly=True, samesite="lax", path="/")
        return {"usuario": _publico(u)}

    @router.post("/api/projetos/logout")
    def logout(request: Request, response: Response):
        tok = request.cookies.get(COOKIE)
        if tok:
            with banco.escrita() as c:
                c.execute("DELETE FROM sessoes WHERE token_hash = ?", (seg.hash_token(tok),))
        response.delete_cookie(COOKIE, path="/")
        return {"ok": True}

    @router.post("/api/projetos/senha")
    def trocar_senha(d: SenhaIn, request: Request, u=Depends(usuario_atual)):
        with banco.escrita() as c:
            r = c.execute("SELECT senha_hash FROM usuarios WHERE id = ?", (u["id"],)).fetchone()
            if not seg.confere_senha(d.atual, r["senha_hash"]):
                raise HTTPException(400, "A senha atual está incorreta.")
            erro = seg.validar_senha(d.nova, int(_cfg(c)["senha_minima"]))
            if erro:
                raise HTTPException(400, erro)
            c.execute("UPDATE usuarios SET senha_hash = ?, trocar_senha = 0 WHERE id = ?", (seg.hash_senha(d.nova), u["id"]))
            c.execute("DELETE FROM sessoes WHERE usuario_id = ? AND token_hash <> ?",
                      (u["id"], seg.hash_token(request.cookies.get(COOKIE, ""))))
        return {"ok": True}

    # ================================================================== usuários (administrador)
    @router.get("/api/projetos/usuarios")
    def usuarios_listar(u=Depends(so_admin)):
        with banco.leitura() as c:
            rows = c.execute("SELECT id, nome, login, papel, ativo, trocar_senha, criado_em, ultimo_acesso FROM usuarios ORDER BY nome COLLATE NOCASE").fetchall()
        return {"usuarios": [dict(r) for r in rows]}

    @router.get("/api/projetos/usuarios/opcoes")
    def usuarios_opcoes(u=Depends(usuario_atual)):
        """Lista enxuta (id, nome, login) para escolher membros; qualquer usuário logado pode ver."""
        with banco.leitura() as c:
            rows = c.execute("SELECT id, nome, login FROM usuarios WHERE ativo = 1 ORDER BY nome COLLATE NOCASE").fetchall()
        return {"usuarios": [dict(r) for r in rows]}

    @router.post("/api/projetos/usuarios")
    def usuarios_criar(d: UsuarioIn, u=Depends(so_admin)):
        login = _login(d.login)
        _escolha(d.papel, ("admin", "usuario"), "papel")
        with banco.escrita() as c:
            erro = seg.validar_senha(d.senha, int(_cfg(c)["senha_minima"]))
            if erro:
                raise HTTPException(400, erro)
            if c.execute("SELECT 1 FROM usuarios WHERE login = ?", (login,)).fetchone():
                raise HTTPException(409, "Já existe um usuário com esse login.")
            cur = c.execute("INSERT INTO usuarios (nome, login, senha_hash, papel, trocar_senha, criado_em) VALUES (?,?,?,?,?,?)",
                            (d.nome.strip(), login, seg.hash_senha(d.senha), d.papel, 1 if d.trocar_senha else 0, agora()))
            _aud(c, u, None, "usuario", cur.lastrowid, "criar", login)
        return {"id": cur.lastrowid}

    @router.put("/api/projetos/usuarios/{uid}")
    def usuarios_editar(uid: int, d: UsuarioPut, u=Depends(so_admin)):
        with banco.escrita() as c:
            alvo = c.execute("SELECT * FROM usuarios WHERE id = ?", (uid,)).fetchone()
            if not alvo:
                raise HTTPException(404, "Usuário não encontrado.")
            novo_papel = _escolha(d.papel, ("admin", "usuario"), "papel") if d.papel is not None else alvo["papel"]
            novo_ativo = int(d.ativo) if d.ativo is not None else alvo["ativo"]
            if alvo["papel"] == "admin" and alvo["ativo"] and (novo_papel != "admin" or not novo_ativo):
                outros = c.execute("SELECT COUNT(*) FROM usuarios WHERE papel = 'admin' AND ativo = 1 AND id <> ?", (uid,)).fetchone()[0]
                if outros == 0:
                    raise HTTPException(409, "Precisa existir pelo menos um administrador ativo.")
            login = _login(d.login) if d.login is not None else alvo["login"]
            if login != alvo["login"] and c.execute("SELECT 1 FROM usuarios WHERE login = ? AND id <> ?", (login, uid)).fetchone():
                raise HTTPException(409, "Já existe um usuário com esse login.")
            nome = d.nome.strip() if d.nome is not None else alvo["nome"]
            c.execute("UPDATE usuarios SET nome = ?, login = ?, papel = ?, ativo = ? WHERE id = ?", (nome, login, novo_papel, novo_ativo, uid))
            encerrar = not novo_ativo
            if d.nova_senha:
                erro = seg.validar_senha(d.nova_senha, int(_cfg(c)["senha_minima"]))
                if erro:
                    raise HTTPException(400, erro)
                c.execute("UPDATE usuarios SET senha_hash = ?, trocar_senha = 1 WHERE id = ?", (seg.hash_senha(d.nova_senha), uid))
                encerrar = True
            if encerrar:
                c.execute("DELETE FROM sessoes WHERE usuario_id = ?", (uid,))
            _aud(c, u, None, "usuario", uid, "editar", login + (" (senha redefinida)" if d.nova_senha else ""))
        return {"ok": True}

    # ================================================================== configurações
    @router.get("/api/projetos/config")
    def config_ler(u=Depends(usuario_atual)):
        with banco.leitura() as c:
            return _cfg_publica(_cfg(c))

    @router.put("/api/projetos/config")
    def config_gravar(d: ConfigIn, u=Depends(so_admin)):
        novos = {}
        if d.nome_sistema is not None:
            novos["nome_sistema"] = d.nome_sistema.strip()
        if d.sessao_horas is not None:
            novos["sessao_horas"] = str(d.sessao_horas)
        if d.usuarios_criam_projetos is not None:
            novos["usuarios_criam_projetos"] = "1" if d.usuarios_criam_projetos else "0"
        if d.senha_minima is not None:
            novos["senha_minima"] = str(d.senha_minima)
        with banco.escrita() as c:
            for k, v in novos.items():
                c.execute("INSERT INTO config (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor", (k, v))
            _aud(c, u, None, "config", None, "editar", ", ".join(novos))
            return _cfg_publica(_cfg(c))

    # ================================================================== projetos
    nome_nivel = {3: "gestor", 2: "editor", 1: "leitor"}

    def _detalhe(c, u, pid):
        p, n = _exigir(c, u, pid, 1)
        proj = {k: p[k] for k in ("id", "nome", "descricao", "status", "inicio", "fim", "criado_em", "atualizado_em", "rev")}
        membros = c.execute(
            "SELECT m.usuario_id, us.nome, us.login, us.ativo, m.permissao, m.funcao FROM membros m JOIN usuarios us ON us.id = m.usuario_id "
            "WHERE m.projeto_id = ? ORDER BY us.nome COLLATE NOCASE", (pid,)).fetchall()
        etapas = c.execute("SELECT id, nome, inicio, fim, progresso, resp_id, rev FROM etapas WHERE projeto_id = ? ORDER BY inicio, id", (pid,)).fetchall()
        acoes = c.execute("SELECT id, oque, porque, resp_id, prazo, esforco, status, rev FROM acoes WHERE projeto_id = ? ORDER BY prazo, id", (pid,)).fetchall()
        return {"projeto": proj, "nivel": nome_nivel[n], "membros": [dict(x) for x in membros],
                "etapas": [dict(x) for x in etapas], "acoes": [dict(x) for x in acoes]}

    @router.get("/api/projetos/p")
    def projetos_listar(u=Depends(usuario_atual)):
        hoje = datetime.now().strftime("%Y-%m-%d")
        with banco.leitura() as c:
            if u["papel"] == "admin":
                projs = c.execute("SELECT * FROM projetos WHERE excluido_em IS NULL ORDER BY nome COLLATE NOCASE").fetchall()
                meus = {}
            else:
                projs = c.execute("SELECT p.* FROM projetos p JOIN membros m ON m.projeto_id = p.id AND m.usuario_id = ? "
                                  "WHERE p.excluido_em IS NULL ORDER BY p.nome COLLATE NOCASE", (u["id"],)).fetchall()
                meus = {r["projeto_id"]: r["permissao"] for r in c.execute("SELECT projeto_id, permissao FROM membros WHERE usuario_id = ?", (u["id"],))}
            etapas, acoes, membros = {}, {}, {}
            for r in c.execute("SELECT projeto_id, inicio, fim, progresso FROM etapas"):
                etapas.setdefault(r["projeto_id"], []).append(r)
            for r in c.execute("SELECT projeto_id, status, prazo FROM acoes"):
                acoes.setdefault(r["projeto_id"], []).append(r)
            for r in c.execute("SELECT m.projeto_id, us.id, us.nome FROM membros m JOIN usuarios us ON us.id = m.usuario_id ORDER BY us.nome COLLATE NOCASE"):
                membros.setdefault(r["projeto_id"], []).append({"id": r["id"], "nome": r["nome"]})
        saida = []
        for p in projs:
            a = acoes.get(p["id"], [])
            abertas = [x for x in a if x["status"] != "concluida"]
            saida.append({
                "id": p["id"], "nome": p["nome"], "descricao": p["descricao"], "status": p["status"], "inicio": p["inicio"], "fim": p["fim"],
                "progresso": _progresso(etapas.get(p["id"], [])), "acoes_abertas": len(abertas),
                "acoes_atrasadas": len([x for x in abertas if x["prazo"] < hoje]),
                "membros": membros.get(p["id"], [])[:6], "nivel": meus.get(p["id"], "gestor") if u["papel"] != "admin" else "gestor"})
        return {"projetos": saida}

    @router.post("/api/projetos/p")
    def projeto_criar(d: ProjetoIn, u=Depends(usuario_atual)):
        _escolha(d.status, STATUS_PROJ, "status")
        _periodo(d.inicio, d.fim)
        with banco.escrita() as c:
            if u["papel"] != "admin" and _cfg(c)["usuarios_criam_projetos"] != "1":
                raise HTTPException(403, "A criação de projetos está restrita aos administradores.")
            ts = agora()
            cur = c.execute("INSERT INTO projetos (nome, descricao, status, inicio, fim, criado_por, criado_em, atualizado_em) VALUES (?,?,?,?,?,?,?,?)",
                            (d.nome.strip(), d.descricao.strip(), d.status, d.inicio, d.fim, u["id"], ts, ts))
            pid = cur.lastrowid
            c.execute("INSERT INTO membros (projeto_id, usuario_id, permissao, funcao) VALUES (?,?,?,?)", (pid, u["id"], "gestor", "Responsável pelo projeto"))
            _aud(c, u, pid, "projeto", pid, "criar", d.nome)
            return _detalhe(c, u, pid)

    @router.get("/api/projetos/p/{pid}")
    def projeto_ler(pid: int, u=Depends(usuario_atual)):
        with banco.leitura() as c:
            return _detalhe(c, u, pid)

    @router.put("/api/projetos/p/{pid}")
    def projeto_editar(pid: int, d: ProjetoIn, u=Depends(usuario_atual)):
        if d.rev is None:
            raise HTTPException(400, "Informe a revisão (rev) do projeto.")
        _escolha(d.status, STATUS_PROJ, "status")
        _periodo(d.inicio, d.fim)
        with banco.escrita() as c:
            _exigir(c, u, pid, 3)
            cur = c.execute("UPDATE projetos SET nome = ?, descricao = ?, status = ?, inicio = ?, fim = ?, atualizado_em = ?, rev = rev + 1 "
                            "WHERE id = ? AND rev = ?", (d.nome.strip(), d.descricao.strip(), d.status, d.inicio, d.fim, agora(), pid, d.rev))
            _rev_ok(cur.rowcount)
            _aud(c, u, pid, "projeto", pid, "editar", d.nome)
            return _detalhe(c, u, pid)

    @router.delete("/api/projetos/p/{pid}")
    def projeto_excluir(pid: int, u=Depends(usuario_atual)):
        with banco.escrita() as c:
            p, _ = _exigir(c, u, pid, 3)
            c.execute("UPDATE projetos SET excluido_em = ?, rev = rev + 1 WHERE id = ?", (agora(), pid))
            _aud(c, u, pid, "projeto", pid, "excluir", p["nome"])
        return {"ok": True}

    @router.get("/api/projetos/p/{pid}/auditoria")
    def projeto_auditoria(pid: int, u=Depends(usuario_atual)):
        with banco.leitura() as c:
            _exigir(c, u, pid, 3)
            rows = c.execute("SELECT a.id, a.em, us.nome AS usuario, a.entidade, a.entidade_id, a.acao, a.detalhe FROM auditoria a "
                             "LEFT JOIN usuarios us ON us.id = a.usuario_id WHERE a.projeto_id = ? ORDER BY a.id DESC LIMIT 200", (pid,)).fetchall()
        return {"eventos": [dict(r) for r in rows]}

    # ---------------- membros (permissão por projeto)
    def _sobra_gestor(c, pid, ignorar_uid) -> bool:
        return c.execute("SELECT 1 FROM membros m JOIN usuarios us ON us.id = m.usuario_id WHERE m.projeto_id = ? AND m.permissao = 'gestor' "
                         "AND m.usuario_id <> ? AND us.ativo = 1", (pid, ignorar_uid)).fetchone() is not None

    @router.post("/api/projetos/p/{pid}/membros")
    def membro_adicionar(pid: int, d: MembroIn, u=Depends(usuario_atual)):
        _escolha(d.permissao, NIVEL, "permissão")
        with banco.escrita() as c:
            _exigir(c, u, pid, 3)
            alvo = c.execute("SELECT id, nome FROM usuarios WHERE id = ? AND ativo = 1", (d.usuario_id,)).fetchone()
            if not alvo:
                raise HTTPException(404, "Usuário não encontrado ou inativo.")
            if c.execute("SELECT 1 FROM membros WHERE projeto_id = ? AND usuario_id = ?", (pid, d.usuario_id)).fetchone():
                raise HTTPException(409, "Essa pessoa já é membro do projeto.")
            c.execute("INSERT INTO membros (projeto_id, usuario_id, permissao, funcao) VALUES (?,?,?,?)", (pid, d.usuario_id, d.permissao, d.funcao.strip()))
            _aud(c, u, pid, "membro", d.usuario_id, "adicionar", f"{alvo['nome']} ({d.permissao})")
            return _detalhe(c, u, pid)

    @router.put("/api/projetos/p/{pid}/membros/{uid}")
    def membro_editar(pid: int, uid: int, d: MembroIn, u=Depends(usuario_atual)):
        _escolha(d.permissao, NIVEL, "permissão")
        with banco.escrita() as c:
            _exigir(c, u, pid, 3)
            atual = c.execute("SELECT permissao FROM membros WHERE projeto_id = ? AND usuario_id = ?", (pid, uid)).fetchone()
            if not atual:
                raise HTTPException(404, "Membro não encontrado.")
            if atual["permissao"] == "gestor" and d.permissao != "gestor" and not _sobra_gestor(c, pid, uid):
                raise HTTPException(409, "O projeto precisa ter pelo menos um gestor.")
            c.execute("UPDATE membros SET permissao = ?, funcao = ? WHERE projeto_id = ? AND usuario_id = ?", (d.permissao, d.funcao.strip(), pid, uid))
            _aud(c, u, pid, "membro", uid, "editar", d.permissao)
            return _detalhe(c, u, pid)

    @router.delete("/api/projetos/p/{pid}/membros/{uid}")
    def membro_remover(pid: int, uid: int, u=Depends(usuario_atual)):
        with banco.escrita() as c:
            _exigir(c, u, pid, 3)
            atual = c.execute("SELECT permissao FROM membros WHERE projeto_id = ? AND usuario_id = ?", (pid, uid)).fetchone()
            if not atual:
                raise HTTPException(404, "Membro não encontrado.")
            if atual["permissao"] == "gestor" and not _sobra_gestor(c, pid, uid):
                raise HTTPException(409, "O projeto precisa ter pelo menos um gestor.")
            c.execute("DELETE FROM membros WHERE projeto_id = ? AND usuario_id = ?", (pid, uid))
            c.execute("UPDATE etapas SET resp_id = NULL, rev = rev + 1 WHERE projeto_id = ? AND resp_id = ?", (pid, uid))
            c.execute("UPDATE acoes SET resp_id = NULL, rev = rev + 1 WHERE projeto_id = ? AND resp_id = ?", (pid, uid))
            _aud(c, u, pid, "membro", uid, "remover")
            return _detalhe(c, u, pid)

    # ---------------- etapas
    @router.post("/api/projetos/p/{pid}/etapas")
    def etapa_criar(pid: int, d: EtapaIn, u=Depends(usuario_atual)):
        _periodo(d.inicio, d.fim)
        with banco.escrita() as c:
            _exigir(c, u, pid, 2)
            resp = _resp_ok(c, pid, d.resp_id)
            cur = c.execute("INSERT INTO etapas (projeto_id, nome, inicio, fim, progresso, resp_id) VALUES (?,?,?,?,?,?)",
                            (pid, d.nome.strip(), d.inicio, d.fim, d.progresso, resp))
            c.execute("UPDATE projetos SET atualizado_em = ? WHERE id = ?", (agora(), pid))
            _aud(c, u, pid, "etapa", cur.lastrowid, "criar", d.nome)
            return _detalhe(c, u, pid)

    @router.put("/api/projetos/p/{pid}/etapas/{eid}")
    def etapa_editar(pid: int, eid: int, d: EtapaIn, u=Depends(usuario_atual)):
        if d.rev is None:
            raise HTTPException(400, "Informe a revisão (rev) da etapa.")
        _periodo(d.inicio, d.fim)
        with banco.escrita() as c:
            _exigir(c, u, pid, 2)
            resp = _resp_ok(c, pid, d.resp_id)
            if not c.execute("SELECT 1 FROM etapas WHERE id = ? AND projeto_id = ?", (eid, pid)).fetchone():
                raise HTTPException(404, "Etapa não encontrada.")
            cur = c.execute("UPDATE etapas SET nome = ?, inicio = ?, fim = ?, progresso = ?, resp_id = ?, rev = rev + 1 WHERE id = ? AND projeto_id = ? AND rev = ?",
                            (d.nome.strip(), d.inicio, d.fim, d.progresso, resp, eid, pid, d.rev))
            _rev_ok(cur.rowcount)
            c.execute("UPDATE projetos SET atualizado_em = ? WHERE id = ?", (agora(), pid))
            _aud(c, u, pid, "etapa", eid, "editar", f"{d.nome} ({d.progresso}%)")
            return _detalhe(c, u, pid)

    @router.delete("/api/projetos/p/{pid}/etapas/{eid}")
    def etapa_excluir(pid: int, eid: int, u=Depends(usuario_atual)):
        with banco.escrita() as c:
            _exigir(c, u, pid, 2)
            r = c.execute("SELECT nome FROM etapas WHERE id = ? AND projeto_id = ?", (eid, pid)).fetchone()
            if not r:
                raise HTTPException(404, "Etapa não encontrada.")
            c.execute("DELETE FROM etapas WHERE id = ?", (eid,))
            _aud(c, u, pid, "etapa", eid, "excluir", r["nome"])
            return _detalhe(c, u, pid)

    # ---------------- ações
    @router.post("/api/projetos/p/{pid}/acoes")
    def acao_criar(pid: int, d: AcaoIn, u=Depends(usuario_atual)):
        _data(d.prazo, "prazo")
        _escolha(d.status, STATUS_ACAO, "status")
        with banco.escrita() as c:
            _exigir(c, u, pid, 2)
            resp = _resp_ok(c, pid, d.resp_id)
            cur = c.execute("INSERT INTO acoes (projeto_id, oque, porque, resp_id, prazo, esforco, status, criado_em) VALUES (?,?,?,?,?,?,?,?)",
                            (pid, d.oque.strip(), d.porque.strip(), resp, d.prazo, d.esforco, d.status, agora()))
            c.execute("UPDATE projetos SET atualizado_em = ? WHERE id = ?", (agora(), pid))
            _aud(c, u, pid, "acao", cur.lastrowid, "criar", d.oque)
            return _detalhe(c, u, pid)

    @router.put("/api/projetos/p/{pid}/acoes/{aid}")
    def acao_editar(pid: int, aid: int, d: AcaoIn, u=Depends(usuario_atual)):
        if d.rev is None:
            raise HTTPException(400, "Informe a revisão (rev) da ação.")
        _data(d.prazo, "prazo")
        _escolha(d.status, STATUS_ACAO, "status")
        with banco.escrita() as c:
            _exigir(c, u, pid, 2)
            resp = _resp_ok(c, pid, d.resp_id)
            if not c.execute("SELECT 1 FROM acoes WHERE id = ? AND projeto_id = ?", (aid, pid)).fetchone():
                raise HTTPException(404, "Ação não encontrada.")
            cur = c.execute("UPDATE acoes SET oque = ?, porque = ?, resp_id = ?, prazo = ?, esforco = ?, status = ?, rev = rev + 1 "
                            "WHERE id = ? AND projeto_id = ? AND rev = ?", (d.oque.strip(), d.porque.strip(), resp, d.prazo, d.esforco, d.status, aid, pid, d.rev))
            _rev_ok(cur.rowcount)
            c.execute("UPDATE projetos SET atualizado_em = ? WHERE id = ?", (agora(), pid))
            _aud(c, u, pid, "acao", aid, "editar", f"{d.oque} [{d.status}]")
            return _detalhe(c, u, pid)

    @router.delete("/api/projetos/p/{pid}/acoes/{aid}")
    def acao_excluir(pid: int, aid: int, u=Depends(usuario_atual)):
        with banco.escrita() as c:
            _exigir(c, u, pid, 2)
            r = c.execute("SELECT oque FROM acoes WHERE id = ? AND projeto_id = ?", (aid, pid)).fetchone()
            if not r:
                raise HTTPException(404, "Ação não encontrada.")
            c.execute("DELETE FROM acoes WHERE id = ?", (aid,))
            _aud(c, u, pid, "acao", aid, "excluir", r["oque"])
            return _detalhe(c, u, pid)

    # ================================================================== páginas (HTML, CSS e JS da pasta paginas/)
    def _html() -> str:
        html = (PASTA / "paginas" / "index.html").read_text(encoding="utf-8")

        def trocar(m):
            arq = PASTA / "paginas" / m.group(2).replace("/projetos/", "", 1)
            return f"{m.group(1)}{m.group(2)}?v={int(arq.stat().st_mtime)}{m.group(3)}" if arq.is_file() else m.group(0)
        return _RE_ASSET.sub(trocar, html)

    @router.get("/projetos", response_class=HTMLResponse, include_in_schema=False)
    @router.get("/projetos/", response_class=HTMLResponse, include_in_schema=False)
    def pagina():
        return HTMLResponse(_html(), headers={"Cache-Control": "no-cache"})

    def _estatico(sub: str, nome: str, tipo: str):
        arq = PASTA / "paginas" / sub / nome
        if Path(nome).name != nome or arq.suffix != "." + sub or not arq.is_file():
            raise HTTPException(404, "Arquivo não encontrado.")
        return FileResponse(arq, media_type=tipo, headers={"Cache-Control": "public, max-age=31536000, immutable"})

    @router.get("/projetos/css/{nome}", include_in_schema=False)
    def estatico_css(nome: str):
        return _estatico("css", nome, "text/css")

    @router.get("/projetos/js/{nome}", include_in_schema=False)
    def estatico_js(nome: str):
        return _estatico("js", nome, "application/javascript")

    _log(f"carregado (banco {caminho})")
    return router
