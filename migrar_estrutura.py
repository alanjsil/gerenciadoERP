#!/usr/bin/env python3
"""Reorganiza o repositorio Gerenciador MAZI (2026-12-07).

ANTES                              DEPOIS
  main.py + 4 modulos de rotas       backend/*.py   (oracle_server.py FICA na raiz)
  public/ (index, mobile, ordens,    web/gerenciador/  (index.html, css/, js/, html/)
           etiquetas, 404, css, js,  web/mobile/       (index.html, css/, js/)
           vendor, icons)            web/ordens/       (index.html, css/, js/)
  tablet/                            web/etiquetas/    (index.html, css/, js/)
  inventario/                        web/inventario/   (index.html, corredores.html, css/, js/)
                                     web/tablet/       (index.html, css/, js/, vendor/)
                                     web/shared/       (404.html, favicon.png, icons/, vendor/)
  <style>/<script> dentro de HTML    arquivos .css / .js de cada app

As URLs publicas NAO mudam (/css/..., /js/..., /vendor/..., /m, /tablet, /inventario, ...): o servidor passa a
procurar cada /css e /js nas pastas dos apps. Por isso o JS/CSS/HTML existente nao precisa de reescrita de caminho.

Servico NSSM, iniciar.bat e .bat de servico/ NAO mudam. Uso (na raiz do projeto, com o servico PARADO e o git sem alteracoes pendentes):
    python migrar_estrutura.py              -> so mostra o que faria (nao altera nada)
    python migrar_estrutura.py --aplicar    -> executa

Usa `git mv` quando a pasta e' um repositorio git (preserva o historico); senao, move direto.
Edicoes de texto sao feitas com checagem: se um trecho esperado nao for achado, o script PARA antes de gravar.
"""
from __future__ import annotations

import argparse
import re
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path

RAIZ = Path.cwd()
APLICAR = False
USA_GIT = False
ACOES: list[str] = []


# ----------------------------------------------------------------------------- utilidades
def log(msg: str) -> None:
    print(msg)


def mover(origem: str, destino: str) -> None:
    o, d = RAIZ / origem, RAIZ / destino
    if not o.exists():
        log(f"  (ignorado, nao existe) {origem}")
        return
    if d.exists():
        raise SystemExit(f"[ERRO] destino ja existe: {destino}")
    ACOES.append(f"mover {origem} -> {destino}")
    log(f"  mover  {origem}  ->  {destino}")
    if not APLICAR:
        return
    d.parent.mkdir(parents=True, exist_ok=True)
    if USA_GIT:
        r = subprocess.run(["git", "mv", origem, destino], cwd=RAIZ, capture_output=True, text=True)
        if r.returncode == 0:
            return
        log(f"    git mv falhou ({r.stderr.strip()}); movendo sem git")
    shutil.move(str(o), str(d))


EOL_CRLF: dict[str, bool] = {}


def ler(rel: str) -> str:
    """Le em UTF-8 normalizando CRLF -> LF (lembra qual era, para gravar de volta igual)."""
    bruto = (RAIZ / rel).read_bytes().decode("utf-8")
    EOL_CRLF[rel] = "\r\n" in bruto
    return bruto.replace("\r\n", "\n")


def gravar(rel: str, texto: str) -> None:
    if APLICAR:
        if EOL_CRLF.get(rel):
            texto = texto.replace("\n", "\r\n")
        (RAIZ / rel).write_bytes(texto.encode("utf-8"))


def trocar(texto: str, antigo: str, novo: str, arq: str, vezes: int = 1) -> str:
    n = texto.count(antigo)
    if n != vezes:
        raise SystemExit(f"[ERRO] {arq}: esperava {vezes} ocorrencia(s) de {antigo!r}, achei {n}. "
                         "O arquivo mudou desde a analise; nada foi gravado neste arquivo.")
    return texto.replace(antigo, novo)


def editar(rel: str, pares: list[tuple[str, str, int]]) -> None:
    """Aplica varias trocas num arquivo; so grava se todas casarem."""
    caminho = rel  # em modo simulacao o arquivo ainda esta no lugar antigo; o chamador passa o caminho certo
    t = ler(caminho)
    # preserva o fim de linha original (CRLF/LF)
    for antigo, novo, vezes in pares:
        t = trocar(t, antigo, novo, caminho, vezes)
    ACOES.append(f"editar {caminho}")
    log(f"  editar {caminho}  ({len(pares)} trecho(s))")
    gravar(caminho, t)


def onde(rel_novo: str, rel_antigo: str) -> str:
    """Caminho do arquivo agora: o novo se ja foi movido, o antigo na simulacao."""
    return rel_novo if APLICAR else rel_antigo


# ----------------------------------------------------------------------------- 1. mover
def fase_mover() -> None:
    log("\n== 1. Mover arquivos ==")
    # backend
    for py in ("main.py", "login_focco.py", "contratos_api.py", "inventario_rotas.py", "tablet_rotas.py"):
        mover(py, f"backend/{py}")

    # compartilhado
    mover("public/vendor", "web/shared/vendor")
    mover("public/icons", "web/shared/icons")
    mover("public/favicon.png", "web/shared/favicon.png")
    mover("public/404.html", "web/shared/404.html")

    # gerenciador (desktop)
    mover("public/index.html", "web/gerenciador/index.html")
    mover("public/html", "web/gerenciador/html")
    for css in ("gerenciador", "ordens", "apontamento", "login-focco"):
        mover(f"public/css/{css}.css", f"web/gerenciador/css/{css}.css")
    p_js = RAIZ / "public" / "js"
    if p_js.exists():
        for item in sorted(p_js.iterdir()):
            if item.name in ("mobile.js", "etiquetas.js"):
                continue
            mover(f"public/js/{item.name}", f"web/gerenciador/js/{item.name}")

    # mobile, ordens abertas, etiquetas
    mover("public/mobile.html", "web/mobile/index.html")
    mover("public/css/mobile.css", "web/mobile/css/mobile.css")
    mover("public/js/mobile.js", "web/mobile/js/mobile.js")
    mover("public/ordens.html", "web/ordens/index.html")
    mover("public/etiquetas.html", "web/etiquetas/index.html")
    mover("public/js/etiquetas.js", "web/etiquetas/js/etiquetas.js")

    # apps proprios
    mover("tablet", "web/tablet")
    mover("inventario", "web/inventario")


# ----------------------------------------------------------------------------- 2. extrair CSS/JS inline
# (arquivo html novo, antigo) -> nomes, na ordem em que aparecem, dos blocos <style>/<script> inline nao vazios.
# prefixo_url: como o HTML referencia o arquivo extraido.
INLINE = [
    # (html novo, html antigo, pasta do app, prefixo da URL, [(tipo, nome)])
    ("web/gerenciador/index.html", "public/index.html", "web/gerenciador", "/", [("script", "gerenciador-tema.js")]),
    ("web/mobile/index.html", "public/mobile.html", "web/mobile", "/", [("script", "mobile-init.js")]),
    ("web/shared/404.html", "public/404.html", "web/shared", "/",
     [("script", "pg404-tema.js"), ("style", "pg404.css"), ("script", "pg404.js")]),
    ("web/ordens/index.html", "public/ordens.html", "web/ordens", "/", [("style", "ordens-abertas.css"), ("script", "ordens-abertas.js")]),
    ("web/etiquetas/index.html", "public/etiquetas.html", "web/etiquetas", "/", [("style", "etiquetas.css")]),
    ("web/inventario/index.html", "inventario/index.html", "web/inventario", "/",
     [("style", "inventario.css"), ("script", "inventario.js")]),
    ("web/inventario/corredores.html", "inventario/corredores.html", "web/inventario", "/",
     [("style", "corredores.css"), ("script", "corredores.js")]),
    ("web/tablet/index.html", "tablet/index.html", "web/tablet", "/tablet/", [("script", "tablet-tema.js")]),
]
_RE_BLOCO = re.compile(r"<(style|script)([^>]*)>(.*?)</\1>", re.S | re.I)


def fase_extrair() -> None:
    log("\n== 2. Extrair <style>/<script> inline dos HTMLs ==")
    for novo, antigo, pasta, prefixo, nomes in INLINE:
        rel = onde(novo, antigo)
        texto = ler(rel)
        fila = list(nomes)
        destinos: list[tuple[str, str]] = []

        def sub(m: re.Match) -> str:
            tipo, attrs, corpo = m.group(1).lower(), m.group(2), m.group(3)
            if tipo == "script" and re.search(r"\bsrc\s*=", attrs):
                return m.group(0)
            if not corpo.strip():
                return m.group(0)  # ex.: <style id="estilo-pagina"></style> (preenchido em runtime)
            if "type=" in attrs.lower() and "javascript" not in attrs.lower() and tipo == "script":
                return m.group(0)  # JSON/template: nao mexe
            if not fila or fila[0][0] != tipo:
                raise SystemExit(f"[ERRO] {antigo}: bloco inline <{tipo}> inesperado (a ordem/qtd mudou desde a analise).")
            _, nome = fila.pop(0)
            sub_dir = "css" if tipo == "style" else "js"
            destinos.append((f"{pasta}/{sub_dir}/{nome}", textwrap.dedent(corpo).strip("\n") + "\n"))
            url = f"{prefixo}{sub_dir}/{nome}" if prefixo != "/" else f"/{sub_dir}/{nome}"
            if tipo == "style":
                return f'<link rel="stylesheet" href="{url}" />'
            return f'<script src="{url}"></script>'

        novo_texto = _RE_BLOCO.sub(sub, texto)
        if fila:
            raise SystemExit(f"[ERRO] {antigo}: nao achei os blocos inline esperados: {fila}")
        log(f"  {novo}: {len(destinos)} bloco(s) -> " + ", ".join(d.rsplit('/', 1)[1] for d, _ in destinos))
        for dest, conteudo in destinos:
            if (RAIZ / dest).exists():
                raise SystemExit(f"[ERRO] ja existe {dest}")
            ACOES.append(f"criar {dest}")
            if APLICAR:
                (RAIZ / dest).parent.mkdir(parents=True, exist_ok=True)
                (RAIZ / dest).write_text(conteudo, encoding="utf-8", newline="\n")
        gravar(rel, novo_texto)


# ----------------------------------------------------------------------------- 3. editar o backend
def fase_backend() -> None:
    log("\n== 3. Ajustar o backend (caminhos) ==")
    b = lambda nome: onde(f"backend/{nome}", nome)

    # oracle_server.py FICA NA RAIZ (outros apps, como o Painel de Metas, dependem dele). Unica mudanca: ao iniciar,
    # enxerga backend/ para achar o main.py. .env, logs/ e a busca da pasta de metas continuam relativos a raiz.
    editar("oracle_server.py", [
        ('    sys.modules.setdefault("oracle_server", sys.modules["__main__"])\n    import main  # noqa: F401  (registra rotas e estaticos em app)',
         '    sys.modules.setdefault("oracle_server", sys.modules["__main__"])\n'
         '    sys.path.insert(0, str(Path(__file__).resolve().parent / "backend"))  # main.py e demais rotas moram em backend/\n'
         '    import main  # noqa: F401  (registra rotas e estaticos em app)', 1),
    ])

    # main.py: data/ na raiz + estaticos em web/
    t = ler(b("main.py"))
    n_data = t.count('Path(__file__).resolve().parent / "data"')
    if n_data < 5:
        raise SystemExit(f"[ERRO] main.py: esperava >=5 usos de data/, achei {n_data}")
    t = t.replace('Path(__file__).resolve().parent / "data"', 'RAIZ_PROJETO / "data"')
    t = trocar(t, "from oracle_server import (", "import sys\nsys.path.insert(0, str(Path(__file__).resolve().parent.parent))  # oracle_server.py fica na raiz\nfrom oracle_server import (", "main.py", 1)

    bloco_antigo = t[t.index('@app.get("/favicon.png")'):t.index('#region Rotas: raiz, mobile e pg404')]
    bloco_novo = '''@app.get("/favicon.png")
def favicon():
    return FileResponse(str(_WEB / "shared" / "favicon.png"))

# Cache dos arquivos estaticos no navegador:
_CACHE_IMUTAVEL = "public, max-age=31536000, immutable"

# Front-end em web/<app>/ (gerenciador, mobile, ordens, etiquetas, inventario) + web/shared/ (vendor, icons, 404, favicon).
# As URLs continuam /css/..., /js/..., /vendor/..., /icons/...: cada /css e /js e' procurado nas pastas dos apps
# (nomes de arquivo ficam unicos entre os apps; migrar_estrutura.py conferiu). tablet/ tem as proprias rotas (tablet_rotas.py).
_APPS_WEB = ("gerenciador", "mobile", "ordens", "etiquetas", "inventario", "shared")

def _raizes_web(sub: str) -> list[str]:
    return [str(_WEB / app / sub) for app in _APPS_WEB if (_WEB / app / sub).is_dir()]

def _achar_asset(rel: str):
    # rel = "js/x.js" ou "css/x.css" -> caminho real no disco (ou None)
    sub, _, resto = rel.partition("/")
    for raiz in _raizes_web(sub):
        p = os.path.join(raiz, resto)
        if os.path.isfile(p):
            return p
    return None

class _StaticComCache(StaticFiles):
    def __init__(self, *args, imutavel: bool = False, raizes: list[str] | None = None, **kwargs):
        self._imutavel = imutavel
        if raizes:
            # varias pastas atras do mesmo prefixo (a primeira que tiver o arquivo responde)
            super().__init__(directory=raizes[0], **kwargs)
            self.all_directories = list(raizes)
        else:
            super().__init__(*args, **kwargs)

    def file_response(self, *args, **kwargs):
        resp = super().file_response(*args, **kwargs)
        scope = kwargs.get("scope") if "scope" in kwargs else (args[2] if len(args) > 2 else {})
        qs = (scope or {}).get("query_string", b"") or b""
        if self._imutavel or b"v=" in qs:
            resp.headers["Cache-Control"] = _CACHE_IMUTAVEL
        else:
            resp.headers["Cache-Control"] = "no-cache"
        return resp

_RE_ASSET_HTML = re.compile(r'((?:src|href)=")(/?(?:js|css)/[^"?#]+)(")')

def _html_versionado(caminho) -> str:
    # Le o HTML e acrescenta "?v=<mtime>" em cada js/... e css/... local.
    # Custa ~1 ms por chamada (um regex + um stat por arquivo), por isso nao
    # tem cache em memoria: assim uma edicao vale no proximo F5, sem reiniciar.
    html = Path(caminho).read_text(encoding="utf-8")

    def _trocar(m):
        real = _achar_asset(m.group(2).lstrip("/"))
        if not real:
            return m.group(0)
        return f"{m.group(1)}{m.group(2)}?v={int(os.path.getmtime(real))}{m.group(3)}"

    return _RE_ASSET_HTML.sub(_trocar, html)

def _pagina(caminho) -> HTMLResponse:
    # HTML sempre revalidado (no-cache): e' ele que aponta para as versoes
    # novas dos .js/.css.
    return HTMLResponse(_html_versionado(caminho), headers={"Cache-Control": "no-cache"})

app.mount("/icons", _StaticComCache(directory=str(_WEB / "shared" / "icons")), name="icons")
app.mount("/css", _StaticComCache(raizes=_raizes_web("css")), name="css")
app.mount("/js", _StaticComCache(raizes=_raizes_web("js")), name="js")
app.mount("/vendor", _StaticComCache(directory=str(_WEB / "shared" / "vendor"), imutavel=True), name="vendor")
#endregion

'''
    t = t.replace(bloco_antigo, bloco_novo)
    # constantes de caminho: logo antes da regiao de estaticos
    t = trocar(t, '#region Arquivos estáticos\n',
               '#region Arquivos estáticos\n'
               '_WEB = RAIZ_PROJETO / "web"\n', "main.py", 1)
    # RAIZ_PROJETO precisa existir antes do primeiro uso (CONFIG_PATH, no topo): define apos o ultimo import do topo
    primeiro_uso = t.index('RAIZ_PROJETO / "data"')
    # insere logo antes da linha que usa pela 1a vez, em vez de adivinhar o fim dos imports
    ini_linha = t.rfind("\n", 0, primeiro_uso) + 1
    t = t[:ini_linha] + 'RAIZ_PROJETO = Path(__file__).resolve().parent.parent  # backend/ fica um nivel abaixo da raiz (data/, logs/, .env, web/)\n' + t[ini_linha:]
    for ant, nov, k in [
        ('_pagina("public/index.html")', '_pagina(_WEB / "gerenciador" / "index.html")', 2),
        ('_pagina("public/mobile.html")', '_pagina(_WEB / "mobile" / "index.html")', 2),
        ('_pagina("public/ordens.html")', '_pagina(_WEB / "ordens" / "index.html")', 1),
        ('_pagina("public/etiquetas.html")', '_pagina(_WEB / "etiquetas" / "index.html")', 1),
        ('FileResponse("public/404.html", status_code=404)', 'FileResponse(str(_WEB / "shared" / "404.html"), status_code=404)', 1),
        ('front em tablet/, fora de public/', 'front em web/tablet/', 1),
        ('de public/404.html.', 'de web/shared/404.html.', 1),
        ('estatica a partir de public/.', 'estatica a partir de web/.', 1),
        ('(public/mobile.html.', '(web/mobile/index.html.', 1),
    ]:
        t = trocar(t, ant, nov, "main.py", k)
    ACOES.append("editar main.py (data/, estaticos, rotas)")
    log(f"  editar {b('main.py')}  (data/, estaticos multi-pasta, rotas das paginas)")
    gravar(b("main.py"), t)

    editar(b("tablet_rotas.py"), [
        ('PASTA = Path(__file__).resolve().parent / "tablet"', 'PASTA = Path(__file__).resolve().parent.parent / "web" / "tablet"', 1),
        ('`tablet/`, fora de `public/`', '`web/tablet/`', 1),
    ])
    editar(b("inventario_rotas.py"), [
        ('PASTA = Path(__file__).resolve().parent / "inventario"', 'PASTA = Path(__file__).resolve().parent.parent / "web" / "inventario"', 1),
    ])
    editar(b("contratos_api.py"), [("(public/js/tipos/api.d.ts)", "(web/gerenciador/js/tipos/api.d.ts)", 1)])
    editar(b("login_focco.py"), [
        ('os.path.join(os.path.dirname(os.path.abspath(__file__)), "public", "html", "login-focco.html")',
         'os.path.join(os.path.dirname(os.path.abspath(__file__)), os.pardir, "web", "gerenciador", "html", "login-focco.html")', 1),
        ('(public/html/login-focco.html)', '(web/gerenciador/html/login-focco.html)', 1),
    ])


# ----------------------------------------------------------------------------- 4. testes, scripts, docs
def fase_resto() -> None:
    log("\n== 4. Testes, .bat e documentacao ==")
    # testes: precisam enxergar oracle_server.py (raiz) e backend/
    for arq in ("tests/conftest.py", "tests/inventario_rotas.py"):
        editar(arq, [("sys.path.insert(0, str(Path(__file__).resolve().parent.parent))",
                      "_RAIZ = Path(__file__).resolve().parent.parent\nsys.path.insert(0, str(_RAIZ))\nsys.path.insert(0, str(_RAIZ / \"backend\"))", 1)])
    # iniciar.bat, servico/*.bat e o servico NSSM NAO mudam: oracle_server.py continua na raiz.

    # CLAUDE.md: acrescenta o mapa da nova estrutura logo apos o primeiro titulo
    mapa = '''
> **Estrutura de pastas (reorganizada em 2026-12-07)** — onde o texto abaixo diz `main.py`, `login_focco.py`,
> `tablet_rotas.py`, `inventario_rotas.py` ou `contratos_api.py`, leia `backend/<arquivo>`; onde diz `public/...`, veja a tabela.
> `oracle_server.py` **continua na raiz** (outros apps, como o Painel de Metas, dependem dele) e é o ponto de entrada: `python oracle_server.py`
> (o serviço NSSM e o `iniciar.bat` não mudam). `.env`, `data/`, `logs/`, `tests/`, `servico/` também ficam na raiz.
>
> | Antes | Agora |
> |---|---|
> | `public/index.html`, `public/css/{gerenciador,ordens,apontamento,login-focco}.css`, `public/js/**` (menos mobile/etiquetas), `public/html/` | `web/gerenciador/` |
> | `public/mobile.html`, `css/mobile.css`, `js/mobile.js` | `web/mobile/` |
> | `public/ordens.html` | `web/ordens/` |
> | `public/etiquetas.html`, `js/etiquetas.js` | `web/etiquetas/` |
> | `inventario/` | `web/inventario/` |
> | `tablet/` | `web/tablet/` |
> | `public/vendor/`, `public/icons/`, `favicon.png`, `404.html` | `web/shared/` |
>
> As URLs não mudaram (`/css/`, `/js/`, `/vendor/`, `/m`, `/tablet`, `/inventario`...): o servidor procura cada `/css/x` e `/js/x` nas pastas dos
> apps (`_raizes_web` em `main.py`), então **nome de arquivo .css/.js deve ser único entre os apps**. CSS/JS que estavam inline nos HTMLs agora são
> arquivos (`inventario.css/js`, `corredores.css/js`, `ordens-abertas.css/js`, `etiquetas.css`, `pg404*.{css,js}`, `*-tema.js`, `mobile-init.js`).
'''
    if not (RAIZ / "CLAUDE.md").exists():
        log("  (CLAUDE.md nao encontrado; pulei)")
        return
    cm = ler("CLAUDE.md")
    marca = "## O que é isto"
    if marca in cm and "Estrutura de pastas (reorganizada" not in cm:
        cm = cm.replace(marca, mapa.lstrip("\n") + "\n" + marca, 1)
        ACOES.append("editar CLAUDE.md")
        log("  editar CLAUDE.md  (mapa da nova estrutura)")
        gravar("CLAUDE.md", cm)


# ----------------------------------------------------------------------------- 5. verificacao
def fase_verificar() -> None:
    log("\n== 5. Verificacao ==")
    web = RAIZ / "web"
    if not APLICAR:
        log("  (simulacao: verificacao so roda com --aplicar)")
        return
    apps = ("gerenciador", "mobile", "ordens", "etiquetas", "inventario", "shared")
    # nomes unicos entre apps (css/js)
    vistos: dict[str, str] = {}
    problemas = 0
    for app in apps:
        for sub in ("css", "js"):
            base = web / app / sub
            if not base.is_dir():
                continue
            for f in base.rglob("*"):
                if f.is_file():
                    chave = f"{sub}/{f.relative_to(base).as_posix()}"
                    if chave in vistos:
                        log(f"  [CONFLITO] {chave} existe em {vistos[chave]} e {app}")
                        problemas += 1
                    vistos[chave] = app

    def existe(url: str) -> bool:
        url = url.lstrip("/")
        sub, _, resto = url.partition("/")
        if sub in ("css", "js"):
            return any((web / a / sub / resto).is_file() for a in apps)
        if sub in ("vendor", "icons"):
            return (web / "shared" / sub / resto).is_file()
        if url == "favicon.png":
            return (web / "shared" / "favicon.png").is_file()
        return True

    re_ref = re.compile(r'(?:src|href)="([^"#?]+)')
    for html in web.rglob("*.html"):
        if "vendor" in html.parts:
            continue
        rel = html.relative_to(web).parts[0]
        for ref in re_ref.findall(html.read_text(encoding="utf-8")):
            if ref.startswith(("http", "mailto", "javascript", "data:")):
                continue
            if rel == "tablet" and ref.startswith("/tablet/"):
                if not (web / "tablet" / ref[len("/tablet/"):]).is_file():
                    log(f"  [FALTA] {html.relative_to(RAIZ)} -> {ref}")
                    problemas += 1
                continue
            if re.match(r"^/?(css|js|vendor|icons)/|^/?favicon\.png$", ref) and not existe(ref):
                log(f"  [FALTA] {html.relative_to(RAIZ)} -> {ref}")
                problemas += 1

    # sintaxe dos .py
    r = subprocess.run([sys.executable, "-m", "compileall", "-q", "backend", "tests", "oracle_server.py"], cwd=RAIZ, capture_output=True, text=True)
    if r.returncode != 0:
        log("  [ERRO de sintaxe em .py]\n" + r.stdout + r.stderr)
        problemas += 1

    # sobras de caminhos antigos em texto (nao corrigidas automaticamente: so aviso)
    log("\n  Referencias a caminhos antigos que talvez precisem de ajuste manual:")
    padroes = re.compile(r'public[/\\]|"public"|[\'"`]tablet[/\\]|[\'"`]inventario[/\\]')
    pulados = {".git", "node_modules", "vendor", "logs", "data", "backups", "__pycache__", ".pytest_cache", "nssm-2.24"}
    achou = 0
    for f in RAIZ.rglob("*"):
        if not f.is_file() or any(p in pulados for p in f.parts):
            continue
        if f.suffix.lower() not in {".py", ".js", ".json", ".bat", ".ps1", ".md", ".html", ".css", ".code-workspace", ".ignore", ".clean", ".yml", ".yaml", ".toml", ".cfg"}:
            continue
        if f.name == "CLAUDE.md" or "Claude outputs" in f.parts:
            continue  # docs historicos: o mapa novo esta no topo do CLAUDE.md
        try:
            linhas = f.read_text(encoding="utf-8").splitlines()
        except (UnicodeDecodeError, OSError):
            continue
        for i, ln in enumerate(linhas, 1):
            if padroes.search(ln) and "migrar_estrutura" not in ln:
                achou += 1
                if achou <= 60:
                    log(f"    {f.relative_to(RAIZ)}:{i}: {ln.strip()[:130]}")
    if achou > 60:
        log(f"    ... e mais {achou - 60}")
    if not achou:
        log("    (nenhuma)")

    # limpeza de pastas vazias
    for pasta in ("public", "tablet", "inventario"):
        p = RAIZ / pasta
        if p.exists():
            for sub in sorted(p.rglob("*"), reverse=True):
                if sub.is_dir() and not any(sub.iterdir()):
                    sub.rmdir()
            if not any(p.iterdir()):
                p.rmdir()
                log(f"  pasta vazia removida: {pasta}/")
            else:
                log(f"  [AVISO] {pasta}/ ainda tem arquivos: {[x.name for x in p.iterdir()][:8]}")
    log(f"\n  Problemas encontrados: {problemas}")


def main() -> None:
    global APLICAR, USA_GIT, RAIZ
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--aplicar", action="store_true", help="executa (sem isto, so simula)")
    ap.add_argument("--raiz", default=".", help="raiz do projeto (padrao: pasta atual)")
    args = ap.parse_args()
    APLICAR = args.aplicar
    RAIZ = Path(args.raiz).resolve()
    for esperado in ("main.py", "public/index.html", "oracle_server.py"):
        if not (RAIZ / esperado).exists():
            raise SystemExit(f"[ERRO] rode na raiz do projeto (nao achei {esperado}); ja foi migrado?")
    if (RAIZ / "backend").exists() or (RAIZ / "web").exists():
        raise SystemExit("[ERRO] backend/ ou web/ ja existe: a migracao parece ja ter sido feita.")
    USA_GIT = (RAIZ / ".git").exists() and shutil.which("git") is not None
    log(f"Raiz: {RAIZ}\nModo: {'APLICAR' if APLICAR else 'SIMULACAO (nada sera alterado)'} | git mv: {USA_GIT}")
    if APLICAR and USA_GIT:
        r = subprocess.run(["git", "status", "--porcelain"], cwd=RAIZ, capture_output=True, text=True)
        if r.stdout.strip():
            log("[AVISO] ha alteracoes nao commitadas no git; recomendo commitar antes para poder desfazer com `git reset --hard`.")

    # Em simulacao as edicoes leem os arquivos nos lugares antigos; em aplicar, depois de mover.
    if APLICAR:
        fase_mover()
        fase_extrair()
        fase_backend()
        fase_resto()
    else:
        fase_mover()
        fase_extrair()
        fase_backend()
        fase_resto()
    fase_verificar()
    log("\nConcluido." if APLICAR else "\nSimulacao ok. Rode com --aplicar para executar.")


if __name__ == "__main__":
    main()
