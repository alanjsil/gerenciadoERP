---
name: novo-endpoint
description: >
  Checklist passo a passo para adicionar uma rota GET nova em main.py (Gerenciador MAZI) e, opcionalmente, expor o resultado como um relatório novo em web/gerenciador/js/janelas/relatorios.js. Use esta skill sempre que o pedido for para criar/adicionar/expor um endpoint, uma rota de API, uma consulta nova ao Oracle, ou um relatório novo no dashboard MAZI — mesmo que o usuário não
  diga explicitamente "endpoint" ou "relatório" (ex.: "preciso ver X agrupado por Y", "cria uma tela que mostra...", "adiciona uma consulta que traz...").
  Também use ao escrever o teste pytest correspondente em tests/test_endpoints.py.
  Cobre as convenções específicas deste projeto: db_cursor(), empresa_id, montar_ctes, saldo de estoque via CTEs SLD_ESTQ*, explosão de estrutura via CLI_AUX_EP_PR, formato de retorno {columns, rows, count}, e o framework genérico de RELATORIOS no frontend.
---

# Adicionar endpoint/relatório novo (Gerenciador MAZI)

Este projeto tem dois arquivos Python: `oracle_server.py` (infra: pool, `db_cursor`, logs, `app`) e `main.py` (rotas e regras, onde se edita), com um app FastAPI na frente de um Oracle vivo (ERP
Focco3i/Otimiza), mais um frontend sem build. As convenções abaixo existem por motivos concretos
(views que podem estar `INVALID`, sessões Oracle que vazam se não fechadas, dado que muda o tempo
todo) — siga-as em vez de escrever a query "óbvia", porque a versão óbvia costuma já ter sido
tentada e ter quebrado de um jeito não óbvio. `CLAUDE.md` na raiz do repo é a fonte de verdade
completa; esta skill é o roteiro prático de como aplicá-la ao adicionar algo novo.

## Passo 0 — confirme nome de tabela/coluna antes de escrever a query

Não adivinhe nome de tabela/coluna a partir de outras queries do arquivo — elas podem já estar
desatualizadas. Se o MCP `oracle` estiver disponível na sessão, use `describe_table` (ou
`run_query` com um `SELECT` pequeno) para confirmar contra o banco real antes de escrever a query
nova. Isso é bem mais barato que escrever a rota, rodar, e só então descobrir que a coluna se chama
diferente.

## Passo 1 — escreva a rota em `main.py`

Toda rota nova segue a mesma forma. Um exemplo real do repo (`/api/estrutura/itens-sugestao`):

```python
@app.get("/api/algo/novo")
@rota_api
def algo_novo(empresa_id: int = 1, termo: str | None = None):
    with db_cursor() as (conn, cursor):
        cursor.execute("""
            SELECT ...
              FROM FOCCO3I.ALGUMA_TABELA t
             WHERE t.EMPR_ID = :empresa_id
        """, {"empresa_id": empresa_id})
        columns, rows = _linhas_com_datas_str(cursor)
        return {"columns": columns, "rows": rows, "count": len(rows)}
```

Pontos que não são opcionais:

- **`def`, nunca `async def`** — o driver `oracledb` é síncrono; como `def` o FastAPI roda a rota no
  threadpool. Dentro de `async def` a consulta bloqueia o event loop e uma query lenta trava o
  servidor inteiro para todo mundo (ver `Claude outputs/feat-plano-estabilidade-servidor-24x7.md`). O
  `@rota_api` também é síncrono e não funciona com rota `async`.

- **`@rota_api`** logo abaixo de `@app.get(...)` — padroniza o tratamento de exceção (converte em
  HTTP 500 com a mensagem, deixa `HTTPException` explícita passar direto). Toda rota nova leva essa
  decoração.
- **`with db_cursor() as (conn, cursor):`** para todo acesso ao banco — nunca abra conexão/cursor à
  mão. O `finally` do context manager fecha a conexão mesmo se `cursor.execute()` explodir no meio.
  A única exceção conhecida no repo é `ppcp_posicao_estrutura`, que fecha mais cedo de propósito
  pra liberar a sessão Oracle antes de um cálculo pesado em Python puro — não copie esse padrão a
  menos que o motivo seja o mesmo.
- **`empresa_id: int = 1`** como query param em toda rota nova, e filtre a query por ele
  (`WHERE ... EMPR_ID = :empresa_id` ou equivalente). O default `1` nunca é de fato usado em
  produção — o frontend sempre manda o valor real — mas o parâmetro precisa existir com esse nome e
  default para bater com o resto do código.
- **Datas**: use `_linhas_com_datas_str(cursor)` para pegar `columns`/`rows` já com qualquer valor
  de data convertido para string (é isso que evita datetime não-serializável no JSON de resposta).
  Se a rota monta as linhas manualmente em vez de `cursor.fetchall()` direto, aplique a mesma
  conversão à mão.
- **Formato de retorno**: `{"columns": [...], "rows": [...], "count": n}` — esse é o "contrato"
  que os testes conferem. `count` é o `len(rows)`; alguns endpoints antigos do repo omitem `count`,
  mas prefira incluir em rota nova.
- **Se a query referenciar `CLI_ITENS_VW`**: envolva a string SQL com `montar_ctes(sql)` antes
  de passar para `cursor.execute`. Essa view pode estar `INVALID` como objeto real do Oracle; a
  função detecta a referência via regex e reescreve a query como uma CTE (`WITH CLI_ITENS_VW
AS (...)`) que não depende do objeto compilado. Procure por `montar_ctes(` em
  `main.py` para ver usos reais; forma:
  ```python
  cursor.execute(montar_ctes("""
      SELECT DISTINCT civ.COD_ITEM, civ.ITEM_DESC_TECNICA
        FROM CLI_ITENS_VW civ
       WHERE civ.EMPR_ID = :empresa_id
  """), {"empresa_id": empresa_id})
  ```
- **Se a query referenciar `MAZ_PLANEJAMENTO_PRODUCAO_VW`**: use o mesmo `montar_ctes(sql)` — ele já inclui
  a CTE de `CLI_ITENS_VW` por dentro (a CTE de planejamento faz `JOIN` com ela, e o Oracle não
  aceita dois `WITH` de nível superior na mesma query). Chame-o uma única vez por query; nunca
  empilhe duas chamadas.
- **Saldo de estoque**: via as CTEs `SLD_ESTQ` / `SLD_ESTQ_TOT` / `SLD_ESTQ_MASC` (registradas em
  `_CTES_VIEWS`, resolvidas por `montar_ctes`) — não chame mais `OTIMIZA.MAZ_RET_SLD_ESTQ_FC` (rodava
  uma consulta por linha). Exigem o bind `:empresa_id`. Item sem máscara (`TMASC_ITEM_ID` nulo) usa
  `LEFT JOIN SLD_ESTQ_TOT` (`T_EMPR_ID`, `T_ITEM_ID`, `T_QTDE`); com máscara, `LEFT JOIN SLD_ESTQ_MASC`
  (`M_EMPR_ID`, `M_ITEM_ID`, `M_TMASC_ITEM_ID`, `M_QTDE`); por almoxarifado, `SLD_ESTQ`
  (`S_ALMOX_ID`, `S_QTDE`). Em query agrupada, inclua `T_QTDE`/`M_QTDE` no `GROUP BY`. Modelos:
  `ppcp_mps` e `_buscar_posicao_agregada`.
- **Explosão de estrutura/BOM**: se a rota nova precisa nettar necessidade a partir de uma
  árvore de componentes, reaproveite `_montar_estrutura_via_ep` (que chama a procedure
  `OTIMIZA.CLI_AUX_EP_PR` / GTT `OTIMIZA.CLI_AUX_EP_WK`) em vez de escrever uma nova BFS manual
  sobre `FOCCO3I.TCAD_EST_ITE` — essa BFS manual já existiu no repo e foi substituída de propósito
  (ver `Claude outputs/feat-migracao-cli-aux-ep-pr-concluida.md`). Cada nó é identificado pela dupla `(item_id,
tmasc_item_id)`.
- **Relatório de "posição"** (soma de estoque/ordens/necessidade por item): se o que você está
  construindo é mais um relatório desse tipo, releia `função-MPS-calculos.md` antes de rederivar a
  semântica de `MAZ_PLANEJAMENTO_PRODUCAO_VW` do zero — o `/api/ppcp/mps` já documenta como
  Estoque/Ordens/Necessidade são derivados dela por `tipo` (`ORD`, `PDC`, `PDV_LIB`/`PDV_BLQ`,
  `DEM`, `PV`, `NFS_MED3M`).
- **Global Temporary Table**: se a rota usar GTT (hoje só `OTIMIZA.CLI_AUX_EP_WK`; o Perfil do Item não usa mais GTT), garanta
  que a própria requisição trunca ou filtra o conteúdo — o pool reaproveita a sessão Oracle e a GTT é
  `ON COMMIT PRESERVE ROWS`.
- **`/api/health`** é a exceção: não usa `db_cursor()` nem `@rota_api` de propósito (watchdog do
  serviço). Rota nova comum não segue esse caminho.
- **Nunca dispare automaticamente uma rota de escrita** (`POST` que grava no ERP) ao testar — bata
  só nos efeitos de leitura primeiro; escrita em sistema externo exige confirmação do usuário.

Depois de editar `main.py`, **reinicie o processo** (`python oracle_server.py`) — ele roda
sem `--reload`, então a mudança não pega sozinha.

## Passo 2 — escreva o teste em `tests/test_endpoints.py`

Todo endpoint GET relevante leva um `test_*` correspondente. O padrão do arquivo:

```python
def test_algo_novo(client, amostra):
    if "cod_item_com_estrutura" not in amostra:
        pytest.skip("amostra sem item com estrutura")
    resp = client.get("/api/algo/novo", params={
        "empresa_id": EMPRESA_ID,
        "termo": amostra["cod_item_com_estrutura"],
    })
    dados = assert_ok(resp)
    assert_columns_rows_count(dados)
    salvar_snapshot("algo_novo", dados)
```

- Use a fixture `amostra` (em `tests/conftest.py`) para pegar um ID/código real descoberto ao vivo
  no banco — nunca fixe um ID à mão (ordens fecham, estoque muda, o valor fixado ficaria obsoleto
  sozinho). Se a chave que você precisa ainda não existe em `amostra`, adicione a descoberta dela lá
  em vez de inventar um valor.
- Se o teste depende de uma chave de `amostra` que pode não existir (ex.: nenhum item com estrutura
  no banco agora), faça `pytest.skip(...)` em vez de deixar o teste falhar.
- `assert_ok(resp)` confere status 200 e devolve o JSON; `assert_columns_rows_count(dados)` confere
  o contrato `{"columns", "rows", "count"}` do Passo 1 — não confira valor de linha específico, o
  ERP está sempre mudando.
- Não escreva teste para uma rota de escrita (`POST` que grava no ERP).

Rode a suíte com `pytest tests -q`. Se a mudança for um refactor de rota existente (não uma rota
nova), rode a suíte inteira com `SNAPSHOT_PHASE=before` antes de mexer e `SNAPSHOT_PHASE=after`
depois, e compare as duas pastas em `tests/__snapshots__/` para confirmar que o formato da resposta
não mudou.

## Passo 3 (opcional) — exponha como relatório em `relatorios.js`

Só faça este passo se o pedido for para o resultado aparecer como um relatório navegável na aba
"Relatórios" do dashboard (parâmetros de busca, tabela ordenável, export CSV) — muitos endpoints
novos são consumidos por outra janela específica em vez disso, e nesse caso este passo não se
aplica.

`relatorios.js` já resolve `empresa_id` sozinho: a função genérica `buscar(rel)` sempre acrescenta
`empresa_id=EMPRESA_ID` (lido de `window.Mazi.empresaId()` uma vez no topo do arquivo) na query
string antes de chamar `window.Mazi.fetchComTimeout`. Um relatório novo **não precisa** montar essa
parte manualmente — só declare os parâmetros específicos dele. Exemplo real do array `RELATORIOS`:

```javascript
{
  id: "algoNovo",
  grupo: "Fiscal", // ou o grupo relevante já existente na lista
  label: "Algo Novo",
  endpoint: "/api/algo/novo",
  params: [
    { nome: "termo", label: "Buscar por termo...", tipo: "busca" },
    { nome: "dt_ini", label: "De", tipo: "date", padrao: "1900-01-01" },
    { nome: "dt_fim", label: "Até", tipo: "date" },
  ],
  buscarAoAbrir: false,
  colunasLabels: {
    COD_ITEM: "Código",
    ITEM_DESC: "Descrição",
  },
},
```

- Tipos de parâmetro disponíveis: `busca` (texto livre), `select`, `checkbox`, `number`, `date`, e
  `itemMascara` (o seletor combinado item+máscara já usado pelos relatórios de estrutura/posição —
  reaproveite-o em vez de montar um seletor de item novo do zero).
- `colunasLabels` mapeia nome de coluna do SQL (maiúsculo, como vem de `cursor.description`) para o
  rótulo exibido na tabela — sem isso a coluna aparece com o nome cru do banco.
- Ganchos opcionais da entrada de `RELATORIOS` (modelo: Extrato de Item, `funcao-relatorio-extrato-item.md`):
  `endpointSugestoes` (endpoint de autocomplete do `itemMascara`; default `/api/estrutura/itens-sugestao`),
  `linhaClasseFn(linha, colunas)` (classe CSS por linha), `colunasTexto` (colunas que não devem ser
  formatadas como número) e `colunasMoeda` (colunas formatadas como R$).
- Não escreva uma função de renderização nova: o `renderTabela`/`buscar`/`montarParametros`
  compartilhado já cobre ordenação, filtro e export CSV para qualquer entrada de `RELATORIOS`. Relatório
  que precisa de UI muito diferente (Análise de Estoque, que abre o painel `window.RelatorioEstoque`
  em `relatorios-estoque.js`; Carga Máquina, com Gantt) é a exceção, não o padrão.

## Passo 4 — valide antes de considerar terminado

- `node --check web/gerenciador/js/janelas/relatorios.js` (ou o arquivo que você editou) pega erro de
  sintaxe antes de recarregar o navegador — rode sempre que tocar em JS.
- `pytest tests -q` para rodar a suíte inteira, incluindo o teste novo.
- Bata na rota nova com curl ou pelo navegador com um caso real (não só o teste automatizado) —
  a suíte confere forma da resposta, não se o dado faz sentido de negócio.
- Se a rota nova é candidata a vazar sessão Oracle (ex.: caminho de erro que pula o `finally`), o
  teste real é contar sessões abertas direto no banco: `SELECT COUNT(*) FROM v$session WHERE
UPPER(username) = UPPER('PPCP_MAZI_CONSULTA')` (o `DB_USER` do `.env`) antes e depois de forçar
  erros de propósito. Com o pool o baseline não é 0 (1 a 20); vazamento é a contagem crescer e não
  voltar ao mínimo depois da rajada.
