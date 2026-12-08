#!/usr/bin/env python
"""Hook PostToolUse (Edit|Write|MultiEdit): valida o arquivo recém-editado.

- *.py  -> py_compile (um erro de sintaxe em main.py derruba o serviço inteiro).
- web/*/js/**/*.js (fora de vendor) -> ESLint (se node_modules existir) ou `node --check`.
- web/**/*.{css,html,js} (apps novos) -> scripts/checar_cores.py: cor fixa quebra a identidade visual
  (usar os tokens de web/shared/css/mazi-tokens.css; ver a skill identidade-visual).

Se a validação falhar, sai com código 2 e escreve o erro no stderr; o Claude Code
devolve essa mensagem ao Claude para ele corrigir na hora. Qualquer outra
situação (arquivo fora do projeto, extensão irrelevante, ferramenta ausente)
termina em silêncio com código 0.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]

def comandos_para(caminho: Path):
    cmds = []
    c = comando_para(caminho)
    if c:
        cmds.append(c)
    rel = caminho.relative_to(RAIZ).as_posix()
    if rel.startswith("web/") and "/vendor/" not in rel and caminho.suffix in (".css", ".html", ".js"):
        cmds.append([sys.executable, str(RAIZ / "scripts" / "checar_cores.py"), str(caminho)])
    return cmds

def comando_para(caminho: Path):
    rel = caminho.relative_to(RAIZ).as_posix()
    if caminho.suffix == ".py":
        return [sys.executable, "-m", "py_compile", str(caminho)]
    if rel.startswith("web/") and "/js/" in rel and "/vendor/" not in rel and caminho.suffix == ".js":
        nome = "eslint.cmd" if os.name == "nt" else "eslint"
        eslint = RAIZ / "node_modules" / ".bin" / nome
        if eslint.exists():
            return [str(eslint), str(caminho)]
        return ["node", "--check", str(caminho)]
    return None

def main() -> int:
    try:
        dados = json.load(sys.stdin)
    except Exception:
        return 0
    entrada = dados.get("tool_input") or {}
    bruto = entrada.get("file_path")
    if not bruto:
        return 0
    caminho = Path(bruto).resolve()
    try:
        cmds = comandos_para(caminho)
    except ValueError:  # fora do projeto
        return 0
    if not cmds or not caminho.exists():
        return 0
    for cmd in cmds:
        try:
            r = subprocess.run(
                cmd, cwd=RAIZ, capture_output=True, text=True,
                encoding="utf-8", errors="replace", timeout=60,
            )
        except (FileNotFoundError, subprocess.TimeoutExpired):
            continue
        if r.returncode != 0:
            saida = (r.stdout + r.stderr).strip()
            print(f"[hook] Falha de validação em {caminho.name}:\n{saida}", file=sys.stderr)
            return 2
    return 0

if __name__ == "__main__":
    sys.exit(main())
