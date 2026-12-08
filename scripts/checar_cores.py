"""Acusa cor fixa (hex/rgb) em CSS/HTML/JS de web/ fora dos arquivos de tokens: a identidade visual vem de web/shared/css/mazi-tokens.css."""
import re, sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent / "web"
IGNORAR = {"vendor", "tablet", "gerenciador", "mobile"}  # libs, e apps que são a própria fonte dos tokens ou têm tema próprio
ARQUIVOS_LIBERADOS = {"mazi-tokens.css", "gerenciador.css", "mobile.css", "pg404.css", "etiquetas.css", "corredores.css"}  # tokens/legado/impressão
PADRAO = re.compile(r"#[0-9a-fA-F]{3,8}\b|\brgba?\(")
achados = 0
# sem argumento: varre web/ inteira; com caminhos: só esses arquivos (usado pelo hook de pós-edição)
alvos = [Path(a).resolve() for a in sys.argv[1:]] or RAIZ.rglob("*")
for p in alvos:
    if not p.is_file() or RAIZ not in p.parents:
        continue
    if p.suffix not in {".css", ".html", ".js"} or IGNORAR & set(p.relative_to(RAIZ).parts) or p.name in ARQUIVOS_LIBERADOS:
        continue
    for n, linha in enumerate(p.read_text(encoding="utf8", errors="ignore").splitlines(), 1):
        if PADRAO.search(linha) and len(linha) < 400:
            print(f"{p.relative_to(RAIZ)}:{n}: {linha.strip()[:110]}")
            achados += 1
print(f"\n{achados} ocorrência(s) de cor fixa" if achados else "ok: sem cor fixa")
sys.exit(1 if achados else 0)
