#!/usr/bin/env python
"""Compara o FORMATO dos snapshots before/after de tests/__snapshots__/.

Uso: python comparar.py [pasta_snapshots]
Sai com 0 se o formato é idêntico, 1 se houver diferenças.

Não compara valores (o ERP muda sozinho): compara chaves de dict, lista de
`columns` (ordem importa) e o nº de campos por linha de `rows`.
"""
import json
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[3]
BASE = Path(sys.argv[1]) if len(sys.argv) > 1 else RAIZ / "tests" / "__snapshots__"


def forma(obj, limite=20):
    """Reduz um JSON ao seu 'esqueleto' de chaves."""
    if isinstance(obj, dict):
        return {k: forma(v) for k, v in obj.items()}
    if isinstance(obj, list):
        itens = obj[:limite]
        if not itens:
            return ["[]"]
        if all(isinstance(i, dict) for i in itens):
            uniao = {}
            for i in itens:
                for k, v in i.items():
                    uniao.setdefault(k, forma(v))
            return [uniao]
        if all(isinstance(i, list) for i in itens):
            return [f"linha de {len(itens[0])} campos"] if len({len(i) for i in itens}) == 1 \
                else ["linhas de tamanhos variados"]
        return ["valores"]
    return "valor"


def diff(a, b, caminho=""):
    """Gera mensagens de diferença entre dois esqueletos."""
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            sub = f"{caminho}.{k}" if caminho else k
            if k not in b:
                yield f"chave removida: {sub}"
            elif k not in a:
                yield f"chave nova: {sub}"
            else:
                yield from diff(a[k], b[k], sub)
    elif isinstance(a, list) and isinstance(b, list):
        # lista vazia de um lado só não é mudança de formato (falta de dado)
        if a and b and a[0] != "[]" and b[0] != "[]":
            yield from diff(a[0], b[0], caminho + "[]")
    elif a != b:
        yield f"{caminho or '(raiz)'}: {a!r} -> {b!r}"


def carregar(caminho):
    return json.loads(caminho.read_text(encoding="utf-8"))


def main() -> int:
    antes, depois = BASE / "before", BASE / "after"
    if not antes.is_dir() or not depois.is_dir():
        print(f"Faltam pastas before/after em {BASE}. Rode a suíte nas duas fases primeiro.")
        return 2
    arqs_a = {p.name for p in antes.glob("*.json")}
    arqs_d = {p.name for p in depois.glob("*.json")}
    problemas = 0

    for nome in sorted(arqs_a - arqs_d):
        print(f"[SÓ NO BEFORE] {nome} (teste removido, pulado ou falhou no after)")
        problemas += 1
    for nome in sorted(arqs_d - arqs_a):
        print(f"[SÓ NO AFTER]  {nome} (teste novo ou antes pulado)")
        problemas += 1

    for nome in sorted(arqs_a & arqs_d):
        a, d = carregar(antes / nome), carregar(depois / nome)
        msgs = list(diff(forma(a), forma(d)))
        if isinstance(a, dict) and isinstance(d, dict):
            if a.get("columns") != d.get("columns") and "columns" in a and "columns" in d:
                ca, cd = a["columns"], d["columns"]
                msgs.append(
                    f"columns mudou: removidas={[c for c in ca if c not in cd]} "
                    f"novas={[c for c in cd if c not in ca]} "
                    f"{'(só a ordem mudou)' if sorted(map(str, ca)) == sorted(map(str, cd)) else ''}".strip()
                )
        if msgs:
            problemas += 1
            print(f"[DIFERENTE]    {nome}")
            for m in msgs:
                print(f"    - {m}")

    total = len(arqs_a & arqs_d)
    if problemas == 0:
        print(f"OK: {total} snapshots com formato idêntico.")
        return 0
    print(f"\n{problemas} endpoint(s) com diferença de formato (de {total} comparados).")
    return 1


if __name__ == "__main__":
    sys.exit(main())
