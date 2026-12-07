---
name: snapshot-compare
description: Compara o FORMATO das respostas da API antes/depois de uma mudança ou refactor em main.py ou oracle_server.py, usando SNAPSHOT_PHASE=before/after da suíte pytest e o script comparar.py. Use quando o usuário pedir "confere se o refactor mudou algum endpoint", "compara before/after" ou antes de mexer em rotas existentes.
---

# Comparar snapshots before/after

A suíte (`tests/`) grava o retrato de cada resposta em `tests/__snapshots__/<fase>/`. Esta skill
automatiza o fluxo descrito no `CLAUDE.md`: só **forma** importa (chaves, `columns`, nº de campos
por linha), nunca o valor — o ERP muda o tempo todo.

## Fluxo

1. **Antes de editar** `main.py` / `oracle_server.py`:

   ```powershell
   $env:SNAPSHOT_PHASE='before'; pytest tests -q
   ```

   Se o usuário já editou, avise que o "before" não é mais confiável (a menos que exista uma
   rodada anterior ainda válida em `tests/__snapshots__/before/`).

2. Faça a mudança (se for testar via HTTP real, reinicie o serviço — skill `reiniciar-servico`).

3. **Depois**:

   ```powershell
   $env:SNAPSHOT_PHASE='after'; pytest tests -q
   ```

4. Compare:

   ```powershell
   python .claude\skills\snapshot-compare\comparar.py
   ```

   Código de saída 0 = formato idêntico; 1 = há diferenças.

## Como ler o resultado

O script lista, por endpoint (nome do arquivo de snapshot): chaves adicionadas/removidas,
`columns` alteradas (a ordem importa — o frontend lê por posição), número de campos por linha
diferente, e snapshots que existem só em uma das fases (teste novo, removido ou que virou `skip`).

Para cada diferença, decida com o usuário: foi intencional? Se sim, ajuste o teste e o frontend
em `web/gerenciador/js/` que consome a rota; se não, é regressão — conserte a rota. Relate também quantos
testes passaram/falharam/foram pulados em cada fase (a skill `testes` tem as armadilhas conhecidas).
