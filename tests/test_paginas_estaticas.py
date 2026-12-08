"""Paginas e arquivos estaticos (estrutura web/ + backend/, 2026-12-07).

Offline: nao toca no Oracle. Cobre o roteamento das paginas, o servidor de /css e /js
(que procura nas pastas de todos os apps), /vendor, /icons, o 404, o service worker e a
integridade da reorganizacao (nenhuma referencia quebrada, nomes de css/js unicos).
"""
import re
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parent.parent
WEB = RAIZ / "web"
APPS = ("gerenciador", "mobile", "ordens", "etiquetas", "inventario", "shared")
UA_CELULAR = "Mozilla/5.0 (Linux; Android 13; Pixel) Mobile Safari/537.36"
UA_DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"

PAGINAS = [
    ("/", "Estoque"),
    ("/m", "MAZI Mobile"),
    ("/ordens", "Ordens em aberto"),
    ("/etiquetas", "Etiquetas da OF"),
    ("/tablet", "Tablet"),
]  # /inventario e /inventario/corredores ficam de fora: o painel do portal exige sessao (ver test_inventario_do_portal_*)
_RE_REF = re.compile(r'(?:src|href)="([^"#?]+)')


def _get(client, url, ua=UA_DESKTOP, **kw):
    return client.get(url, headers={"User-Agent": ua}, **kw)


# ------------------------------------------------------------------ estrutura em disco
def test_pastas_antigas_nao_existem_mais():
    # "inventario" nao entra: Inventario/ (painel do portal, carregado pelo oracle_server.py) e' legitima na raiz
    # (e o Windows nao distingue maiusculas). O front antigo dele continua em web/inventario/.
    for antiga in ("public", "tablet"):
        assert not (RAIZ / antiga).exists(), f"{antiga}/ deveria ter sido migrada para web/"


def test_nao_sobrou_modulo_duplicado_na_raiz():
    # Um .py antigo na raiz sombreia o de backend/ (main.py poe a raiz na frente do sys.path).
    for nome in ("main.py", "login_focco.py", "contratos_api.py", "tablet_rotas.py"):
        assert (RAIZ / "backend" / nome).is_file(), f"falta backend/{nome}"
        assert not (RAIZ / nome).exists(), f"{nome} sobrou na raiz e sombreia backend/{nome}"
    # o Inventario vive em Inventario/ (nao em backend/); na raiz so a pasta, nunca os .py soltos
    for nome in ("inventario_rotas.py", "inventario_ajustes.py"):
        assert (RAIZ / "Inventario" / nome).is_file(), f"falta Inventario/{nome}"
        assert not (RAIZ / nome).exists(), f"{nome} sobrou na raiz"


def test_modulos_do_backend_vem_de_backend():
    import login_focco, main, tablet_rotas
    for m in (main, login_focco, tablet_rotas):
        assert Path(m.__file__).resolve().parent == RAIZ / "backend", m.__file__


def test_nomes_css_js_unicos_entre_apps():
    vistos: dict[str, str] = {}
    for app in APPS:
        for sub in ("css", "js"):
            base = WEB / app / sub
            if not base.is_dir():
                continue
            for f in base.rglob("*"):
                if f.is_file():
                    chave = f"{sub}/{f.relative_to(base).as_posix()}"
                    assert chave not in vistos, f"{chave} existe em {vistos[chave]} e em {app}"
                    vistos[chave] = app


def test_nenhum_html_com_style_ou_script_inline_grande():
    # CSS/JS foram extraidos dos HTMLs; so sobra bloco vazio (preenchido em runtime) ou JSON/template.
    re_bloco = re.compile(r"<(style|script)([^>]*)>(.*?)</\1>", re.S | re.I)
    for html in WEB.rglob("*.html"):
        if "vendor" in html.parts:
            continue
        for m in re_bloco.finditer(html.read_text(encoding="utf-8")):
            tipo, attrs, corpo = m.group(1).lower(), m.group(2), m.group(3).strip()
            if tipo == "script" and "src=" in attrs:
                continue
            if tipo == "script" and "type=" in attrs and "javascript" not in attrs.lower():
                continue
            assert not corpo, f"{html.relative_to(RAIZ)}: <{tipo}> inline com {len(corpo)} caracteres"


# ------------------------------------------------------------------ paginas
@pytest.mark.parametrize("url,trecho", PAGINAS)
def test_pagina_abre(client, url, trecho):
    r = _get(client, url)
    assert r.status_code == 200, url
    assert "text/html" in r.headers["content-type"]
    assert trecho.lower() in r.text.lower()
    assert r.headers["cache-control"] == "no-cache"


@pytest.mark.parametrize("url", ["/inventario", "/inventario/", "/inventario/corredores"])
def test_inventario_do_portal_sem_sessao_vai_ao_portal(client, url):
    """O painel do Inventario (Inventario/, via criar_router_inventario) so abre com a sessao do portal."""
    import sys
    if "inventario_portal_rotas" not in sys.modules:
        pytest.skip("Inventario/ nao foi carregado pelo oracle_server (INV_PASTA?)")
    r = _get(client, url, follow_redirects=False)
    assert r.status_code == 303
    loc = r.headers["location"]
    assert loc.startswith("/inventario/") if url == "/inventario" else "sistema=pcp-inventario" in loc


def test_inventario_do_portal_tem_as_paginas_em_disco():
    for nome in ("index.html", "corredores.html", "favicon.png"):
        assert (RAIZ / "Inventario" / "paginas" / nome).is_file(), nome


@pytest.mark.parametrize("url,_", PAGINAS)
def test_referencias_da_pagina_existem(client, url, _):
    """Todo src/href local de cada pagina responde 200 (css, js, vendor, icons, favicon)."""
    html = _get(client, url).text
    for ref in set(_RE_REF.findall(html)):
        if ref.startswith(("http", "mailto", "javascript", "data:")):
            continue
        if not ref.startswith("/"):
            ref = "/" + ref  # paginas servidas na raiz usam caminho relativo a "/"
        r = _get(client, ref)
        assert r.status_code == 200, f"{url} -> {ref} devolveu {r.status_code}"


def test_html_ganha_versao_por_mtime_nos_js_css(client):
    html = _get(client, "/").text
    assert re.search(r'src="/?js/[^"]+\.js\?v=\d+"', html)
    assert re.search(r'href="/?css/[^"]+\.css\?v=\d+"', html)


def test_celular_na_raiz_recebe_mobile(client):
    r = _get(client, "/", ua=UA_CELULAR)
    assert "MAZI Mobile" in r.text


def test_celular_com_cookie_forcar_desktop_recebe_desktop(client):
    r = client.get("/", headers={"User-Agent": UA_CELULAR}, cookies={"mazi_forcar_desktop": "1"})
    assert "Estoque" in r.text and "MAZI Mobile" not in r.text


def test_desktop_na_raiz_recebe_gerenciador(client):
    assert "MAZI Mobile" not in _get(client, "/").text


# ------------------------------------------------------------------ /css, /js, /vendor, /icons, favicon
@pytest.mark.parametrize("app", APPS)
def test_cada_css_e_js_dos_apps_e_servido(client, app):
    for sub in ("css", "js"):
        base = WEB / app / sub
        if not base.is_dir():
            continue
        for f in base.rglob("*"):
            if f.is_file():
                rel = f.relative_to(base).as_posix()
                if "vendor" in f.parts and app != "shared":
                    continue
                r = client.get(f"/{sub}/{rel}")
                assert r.status_code == 200, f"/{sub}/{rel} ({app})"
                assert r.headers["cache-control"] == "no-cache"


def test_asset_com_v_e_cache_imutavel(client):
    r = client.get("/css/gerenciador.css?v=123")
    assert r.status_code == 200
    assert "immutable" in r.headers["cache-control"]


def test_vendor_e_imutavel(client):
    arq = next((WEB / "shared" / "vendor").rglob("*.js"))
    rel = arq.relative_to(WEB / "shared" / "vendor").as_posix()
    r = client.get(f"/vendor/{rel}")
    assert r.status_code == 200
    assert "immutable" in r.headers["cache-control"]


def test_icons_e_favicon(client):
    ic = next(p for p in (WEB / "shared" / "icons").rglob("*") if p.is_file())
    assert client.get(f"/icons/{ic.relative_to(WEB / 'shared' / 'icons').as_posix()}").status_code == 200
    r = client.get("/favicon.png")
    assert r.status_code == 200 and r.headers["content-type"].startswith("image/png")


def test_asset_inexistente_404(client):
    assert client.get("/js/nao-existe-xyz.js").status_code == 404
    assert client.get("/css/nao-existe-xyz.css").status_code == 404


def test_path_traversal_bloqueado(client):
    for u in ("/js/../../oracle_server.py", "/css/..%2f..%2f.env", "/vendor/../../../.env"):
        r = client.get(u)
        assert r.status_code in (400, 404), u
        assert "DB_PASS" not in r.text


# ------------------------------------------------------------------ tablet
def test_tablet_assets_proprios(client):
    for u in ("/tablet/css/tablet.css", "/tablet/js/app.js", "/tablet/js/api.js", "/tablet/js/tablet-tema.js"):
        assert client.get(u).status_code == 200, u
    vue = next((WEB / "tablet" / "vendor").rglob("vue*.js")).relative_to(WEB / "tablet").as_posix()
    r = client.get(f"/tablet/{vue}")
    assert r.status_code == 200 and "immutable" in r.headers["cache-control"]


# ------------------------------------------------------------------ 404, sw.js, pagina de login do Focco
def test_pagina_404_html_e_api_json(client):
    r = _get(client, "/rota-que-nao-existe")
    assert r.status_code == 404 and "text/html" in r.headers["content-type"]
    assert "não encontrada" in r.text.lower()
    r = client.get("/api/rota-que-nao-existe")
    assert r.status_code == 404


def test_sw_kill_switch(client):
    r = client.get("/sw.js")
    assert r.status_code == 200 and "javascript" in r.headers["content-type"]


def test_html_do_login_focco_existe_no_caminho_usado_pelo_backend():
    import login_focco
    esperado = RAIZ / "web" / "gerenciador" / "html" / "login-focco.html"
    assert esperado.is_file()
    # o modulo monta o caminho com os.pardir; confere que resolve para o mesmo arquivo
    candidatos = [v for v in vars(login_focco).values() if isinstance(v, str) and v.endswith("login-focco.html")]
    for c in candidatos:
        assert Path(c).resolve() == esperado.resolve()


def test_dados_ficam_na_raiz():
    import main
    assert main.RAIZ_PROJETO == RAIZ
    assert (RAIZ / ".env").exists()
