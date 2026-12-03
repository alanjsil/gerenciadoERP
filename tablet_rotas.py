"""Tela de apontamento para tablet (rota /tablet).

Modulo independente do Gerenciador: o front (HTML/CSS/JS + Vue) mora na pasta
`tablet/`, fora de `public/`. O main.py so faz:

    import tablet_rotas
    tablet_rotas.registrar(app)

Este arquivo NAO importa oracle_server nem main (regra do projeto para arquivos
de rotas). Por enquanto os dados sao de demonstracao, mantidos em memoria; quando
for ligar ao ERP, receba `db_cursor` por parametro em `registrar`.
"""
import os
import re
import threading
from datetime import datetime
from pathlib import Path

from fastapi import HTTPException
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

PASTA = Path(__file__).resolve().parent / "tablet"

# Estados da maquina. `cor` e' usada no banner e na barrinha do botao.
ESTADOS = {
    "producao": {"rotulo": "PRODUÇÃO", "cor": "#4cc46a"},
    "setup": {"rotulo": "SETUP", "cor": "#ffc245"},
    "parada": {"rotulo": "PARADA", "cor": "#f0524f"},
}

_lock = threading.Lock()
_estado = {
    "maquina": {"codigo": "401", "nome": "CORTE - LASER BYSTRONIC"},
    "situacao": "setup",
    "indicadores": [
        {"id": "disp", "rotulo": "Disp.", "valor": 90, "cor": "#ffc245"},
        {"id": "qualid", "rotulo": "Qualid.", "valor": 95, "cor": "#7bcf8a"},
        {"id": "efic", "rotulo": "Efic.", "valor": 95, "cor": "#7bcf8a"},
        {"id": "oee", "rotulo": "OEE", "valor": 81, "cor": "#7bcf8a"},
    ],
    "nesting": "2594",
    "produzido": 1,
    "planejado": 8,
    "informacao": "",
    "operador": "Danilo",
    "atualizado_em": datetime.now(),
    "versao_tela": "TLT100",
}


class Acao(BaseModel):
    acao: str
    operador: str | None = None


def _serializar() -> dict:
    e = _estado
    return {
        **{k: v for k, v in e.items() if k != "atualizado_em"},
        "situacaoRotulo": ESTADOS[e["situacao"]]["rotulo"],
        "situacaoCor": ESTADOS[e["situacao"]]["cor"],
        "estados": ESTADOS,
        "atualizadoEm": e["atualizado_em"].strftime("%d/%m/%Y %H:%M:%S"),
        "agora": datetime.now().strftime("%H:%M:%S"),
    }


_RE_ASSET = re.compile(r'((?:src|href)=")(/tablet/[^"?#]+)(")')


def _html_versionado() -> str:
    # Acrescenta ?v=<mtime> aos css/js locais, como o _html_versionado do main.py.
    html = (PASTA / "index.html").read_text(encoding="utf-8")

    def _trocar(m):
        try:
            v = int(os.path.getmtime(PASTA / m.group(2).removeprefix("/tablet/")))
        except OSError:
            return m.group(0)
        return f"{m.group(1)}{m.group(2)}?v={v}{m.group(3)}"

    return _RE_ASSET.sub(_trocar, html)


class _Estatico(StaticFiles):
    def __init__(self, *args, imutavel: bool = False, **kwargs):
        self._imutavel = imutavel
        super().__init__(*args, **kwargs)

    def file_response(self, *args, **kwargs):
        resp = super().file_response(*args, **kwargs)
        scope = kwargs.get("scope") if "scope" in kwargs else (args[2] if len(args) > 2 else {})
        qs = (scope or {}).get("query_string", b"") or b""
        longo = self._imutavel or b"v=" in qs
        resp.headers["Cache-Control"] = "public, max-age=31536000, immutable" if longo else "no-cache"
        return resp


def registrar(app) -> None:
    for sub, imutavel in (("css", False), ("js", False), ("vendor", True)):
        app.mount(f"/tablet/{sub}", _Estatico(directory=PASTA / sub, imutavel=imutavel), name=f"tablet-{sub}")

    @app.get("/tablet", response_class=HTMLResponse)
    def pagina_tablet():
        return HTMLResponse(_html_versionado(), headers={"Cache-Control": "no-cache"})

    @app.get("/api/tablet/estado")
    def tablet_estado():
        with _lock:
            return _serializar()

    @app.post("/api/tablet/acao")
    def tablet_acao(corpo: Acao):
        with _lock:
            if corpo.acao in ESTADOS:
                _estado["situacao"] = corpo.acao
            elif corpo.acao == "trocar_operador":
                nome = (corpo.operador or "").strip()
                if not nome:
                    raise HTTPException(400, "Informe o operador.")
                _estado["operador"] = nome[:40]
            else:
                # Demais botoes ainda sao so' layout (sem regra de negocio).
                raise HTTPException(501, "Ação ainda não implementada.")
            _estado["atualizado_em"] = datetime.now()
            return _serializar()
