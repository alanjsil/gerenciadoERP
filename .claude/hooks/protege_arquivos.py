#!/usr/bin/env python
"""Hook PreToolUse (Edit|Write|MultiEdit): bloqueia edição de arquivos sensíveis.

- .env / .env.*        -> credenciais do Oracle (nunca editar por aqui).
- package-lock.json    -> gerado pelo npm; só muda via `npm install`.

Sai com código 2 (bloqueia) e explica o motivo ao Claude via stderr.
"""
import json
import sys
from pathlib import Path

BLOQUEADOS = {
    "package-lock.json": "gerado pelo npm; use `npm install` em vez de editar à mão.",
}


def motivo(nome: str):
    if nome == ".env" or nome.startswith(".env."):
        return "contém credenciais do Oracle; peça ao usuário para editar."
    return BLOQUEADOS.get(nome)


def main() -> int:
    try:
        dados = json.load(sys.stdin)
    except Exception:
        return 0
    bruto = (dados.get("tool_input") or {}).get("file_path")
    if not bruto:
        return 0
    nome = Path(bruto).name
    razao = motivo(nome)
    if razao:
        print(f"[hook] Edição de {nome} bloqueada: {razao}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
