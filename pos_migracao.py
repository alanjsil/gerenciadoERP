#!/usr/bin/env python3
"""Acabamento depois do migrar_estrutura.py: (1) corrige referencias a public/ em .claude/ (o hook pos_edicao.py
precisa disso para continuar validando o JS), (2) remove as pastas vazias que sobraram. Rodar na raiz: python pos_migracao.py"""
import os, re, shutil, sys
from pathlib import Path

RAIZ = Path.cwd()
if not (RAIZ / "web").is_dir() or not (RAIZ / "backend").is_dir():
    sys.exit("[ERRO] rode na raiz do projeto, depois do migrar_estrutura.py (web/ e backend/ nao encontrados).")

# ---- 1. .claude/
HOOK = RAIZ / ".claude" / "hooks" / "pos_edicao.py"
if HOOK.exists():
    t = HOOK.read_bytes().decode("utf-8"); crlf = "\r\n" in t; t = t.replace("\r\n", "\n")
    if 'rel.startswith("public/js/")' in t:
        t = t.replace('rel.startswith("public/js/") and caminho.suffix == ".js":',
                      'rel.startswith("web/") and "/js/" in rel and "/vendor/" not in rel and caminho.suffix == ".js":')
        t = t.replace("- public/js/**/*.js -> ESLint", "- web/*/js/**/*.js (fora de vendor) -> ESLint")
        HOOK.write_bytes((t.replace("\n", "\r\n") if crlf else t).encode("utf-8"))
        print("hook corrigido: .claude/hooks/pos_edicao.py")
    else:
        print("hook: ja estava ajustado (ou mudou); confira a linha 'rel.startswith' em .claude/hooks/pos_edicao.py")

TROCAS = [  # do mais especifico para o geral
    ("public/js/janelas/", "web/gerenciador/js/janelas/"),
    ("public/js/mobile.js", "web/mobile/js/mobile.js"),
    ("public/js/etiquetas.js", "web/etiquetas/js/etiquetas.js"),
    ("public/js/", "web/gerenciador/js/"),
    ("public/css/mobile.css", "web/mobile/css/mobile.css"),
    ("public/css/", "web/gerenciador/css/"),
    ("public/mobile.html", "web/mobile/index.html"),
    ("public/index.html", "web/gerenciador/index.html"),
    ("public/ordens.html", "web/ordens/index.html"),
    ("public/etiquetas.html", "web/etiquetas/index.html"),
    ("public/404.html", "web/shared/404.html"),
    ("public/vendor/", "web/shared/vendor/"),
    ("`public/`", "`web/`"),
    ("public/", "web/"),
]
alterados = 0
for f in (RAIZ / ".claude").rglob("*"):
    if not f.is_file() or f.suffix.lower() not in {".md", ".json", ".py", ".txt"} or f == HOOK:
        continue
    if "worktrees" in f.parts or f.name.endswith("-workspace"):
        continue
    try:
        bruto = f.read_bytes().decode("utf-8")
    except UnicodeDecodeError:
        continue
    novo = bruto
    for a, b in TROCAS:
        novo = novo.replace(a, b)
    if novo != bruto:
        f.write_bytes(novo.encode("utf-8")); alterados += 1
        print("atualizado:", f.relative_to(RAIZ))
print(f"{alterados} arquivo(s) em .claude/ atualizado(s).")

# ---- 2. pastas vazias que sobraram
for nome in ("public", "tablet", "inventario"):
    p = RAIZ / nome
    if not p.exists():
        continue
    arquivos = [x for x in p.rglob("*") if x.is_file()]
    if arquivos:
        print(f"[AVISO] {nome}/ ainda tem {len(arquivos)} arquivo(s), ex.: {arquivos[0].relative_to(RAIZ)} - nao removi.")
        continue
    try:
        shutil.rmtree(p)
        print(f"removida pasta vazia: {nome}/")
    except OSError as e:
        print(f"[AVISO] nao consegui remover {nome}/ ({e}). Feche terminais/VS Code/Explorer abertos nela e apague a pasta a mao: ela esta vazia.")
