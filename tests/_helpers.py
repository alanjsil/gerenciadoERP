import json
import os
from pathlib import Path

# SNAPSHOT_PHASE controla em qual subpasta os "retratos" de cada resposta sao
# gravados. Uso pretendido: rodar a suite com SNAPSHOT_PHASE=before ANTES de
# mexer no oracle_server.py, e de novo com SNAPSHOT_PHASE=after DEPOIS do
# refactor - dai da pra comparar as duas pastas e ver se alguma coisa mudou
# de FORMATO (colunas, chaves do dict). Nao compara valor a valor de
# proposito: o banco e' o ERP ao vivo, os dados mudam sozinhos entre uma
# rodada e outra (estoque, ordens abertas, etc.), entao uma comparacao
# byte-a-byte acusaria "diferenca" o tempo todo por motivo nenhum.
SNAPSHOT_PHASE = os.environ.get("SNAPSHOT_PHASE", "before")
SNAPSHOT_DIR = Path(__file__).resolve().parent / "__snapshots__" / SNAPSHOT_PHASE


def salvar_snapshot(nome, dados):
    SNAPSHOT_DIR.mkdir(parents=True, exist_ok=True)
    caminho = SNAPSHOT_DIR / f"{nome}.json"
    caminho.write_text(
        json.dumps(dados, ensure_ascii=False, indent=2, sort_keys=True, default=str),
        encoding="utf-8",
    )


def assert_ok(response):
    assert response.status_code == 200, (
        f"{response.request.url} -> {response.status_code}: {response.text[:500]}"
    )
    return response.json()


def assert_columns_rows_count(dados, min_columns=1):
    # Confere o "contrato" comum descrito no CLAUDE.md: {"columns", "rows",
    # "count"}. count e' opcional em alguns endpoints (ver
    # fiscal/faturamento-por-produto etc.) - quando presente, tem que bater
    # com len(rows).
    assert "columns" in dados and "rows" in dados, f"faltou columns/rows: {sorted(dados.keys())}"
    assert isinstance(dados["columns"], list) and len(dados["columns"]) >= min_columns
    assert isinstance(dados["rows"], list)
    if "count" in dados:
        assert dados["count"] == len(dados["rows"])
    for linha in dados["rows"][:5]:
        assert len(linha) == len(dados["columns"]), (
            "linha com numero de campos diferente do numero de colunas"
        )
