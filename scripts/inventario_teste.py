"""Modo de teste local do Inventário: http://localhost:1666/invteste (liga com INV_TESTE=1 no .env).

Só para desenvolvimento. Não altera a pasta Inventario: troca /invteste por /inventario na ida e o contrário na volta,
e faz o papel do Portal Corporativo gravando um passe de uso único (nível "excluir", que inclui "editar").
Só responde a pedidos da própria máquina. NUNCA ligar no servidor do portal.
"""
import os
import re
import secrets
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import quote

PREFIXO = "/invteste"
_LOCAIS = ("127.0.0.1", "::1")
_DADOS = Path(__file__).resolve().parent.parent / "data" / "invteste"
# "/inventario" das páginas vira "/invteste"; "/api/inventario/..." (app de contagem) fica como está
_RE_CORPO = re.compile(rb"(?<!/api)/inventario(?![\w.-])")


def preparar():
    """Chamar ANTES de carregar o inventario_rotas, que lê estas variáveis ao ser criado."""
    passes = _DADOS / "passes"
    passes.mkdir(parents=True, exist_ok=True)
    os.environ["PORTAL_PASSES"] = str(passes)
    os.environ["PORTAL_URL"] = PREFIXO + "/portal"
    os.environ.setdefault("INV_CHAVE_SESSAO", secrets.token_hex(32))
    os.environ.setdefault("INV_AJUSTES_ARQ", str(_DADOS / "ajustes.jsonl"))


def _novo_passe() -> str:
    codigo = secrets.token_hex(16)
    validade = (datetime.now() + timedelta(minutes=1)).strftime("%Y%m%d%H%M%S")
    texto = f"teste-local|Teste local|pcp-inventario|excluir|{validade}"
    (Path(os.environ["PORTAL_PASSES"]) / f"{codigo}.txt").write_text(texto, encoding="utf-16")
    return codigo


async def _responder(send, status, cabecalhos=(), corpo=b""):
    await send({"type": "http.response.start", "status": status,
                "headers": [*cabecalhos, (b"content-length", str(len(corpo)).encode())]})
    await send({"type": "http.response.body", "body": corpo})


class InventarioTeste:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        caminho = scope.get("path", "")
        if scope["type"] != "http" or not (caminho == PREFIXO or caminho.startswith(PREFIXO + "/")):
            return await self.app(scope, receive, send)

        cabecalhos = scope["headers"]
        cliente = (scope.get("client") or ("",))[0]
        # X-Forwarded-For = veio por um proxy (IIS), que pareceria local: recusa
        if cliente not in _LOCAIS or any(k == b"x-forwarded-for" for k, _ in cabecalhos):
            return await _responder(send, 404, corpo=b"Not Found")

        if caminho.startswith(PREFIXO + "/portal/"):  # "portal" de mentira: abre a sessão
            destino = f"{PREFIXO}/entrar?passe={quote(_novo_passe())}"
            return await _responder(send, 303, [(b"location", destino.encode())])

        interno = "/inventario" + caminho[len(PREFIXO):]
        scope = dict(scope, path=interno, raw_path=quote(interno).encode(),
                     headers=[(k, v) for k, v in cabecalhos if k != b"accept-encoding"])  # sem gzip, para reescrever
        inicio, partes = {}, []

        async def devolver(msg):
            if msg["type"] == "http.response.start":
                inicio.update(msg)
                return
            partes.append(msg.get("body", b""))
            if msg.get("more_body"):
                return
            corpo = b"".join(partes)
            tipo, saida = b"", []
            for k, v in inicio["headers"]:
                nome = k.lower()
                if nome == b"content-length":
                    continue
                if nome == b"content-type":
                    tipo = v
                elif nome == b"location" and v.startswith(b"/inventario"):
                    v = PREFIXO.encode() + v[len(b"/inventario"):]
                elif nome == b"set-cookie":
                    v = v.replace(b"Path=/inventario", b"Path=" + PREFIXO.encode())
                saida.append((k, v))
            if any(t in tipo for t in (b"text/html", b"javascript", b"json", b"text/css")):
                corpo = _RE_CORPO.sub(PREFIXO.encode(), corpo)
            await _responder(send, inicio["status"], saida, corpo)

        await self.app(scope, receive, devolver)
