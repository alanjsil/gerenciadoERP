# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

"Gerenciador MAZI" — an internal PPCP/MRP dashboard that reads live data out of a Focco3i/Otimiza
ERP running on Oracle (schema `FOCCO3I`). It's a single Python backend plus a static vanilla-JS
frontend; no build step, no framework, no test suite.

## Commands

Backend (serves the API and the static frontend together):
```bash
python oracle_server.py
```
No `requirements.txt` — dependencies are `fastapi`, `uvicorn`, `oracledb` (install manually if
missing). Reads Oracle connection settings and `SERVER_PORT` from `.env` (see `load_env()` at the
top of `oracle_server.py`). Runs with no `--reload`; **restart the process after editing
`oracle_server.py`** for changes to take effect.

Frontend: plain static files under `public/`, served by the backend at `/` — no separate dev
server, no bundler, no `npm run build`. Edit and refresh the browser.

`oracle-mcp-server/` is a separate Node/TypeScript project (its own `package.json`) — a read-only
MCP server exposing Oracle schema-inspection tools (`ping`, `list_tables`, `describe_table`,
`list_indexes`, `run_query` — SELECT/WITH only, writes rejected):
```bash
cd oracle-mcp-server
npm install
npm run build
node dist/index.js   # or registered as the "oracle-local" MCP server, see .mcp.json
```
When it's registered as an MCP tool in the session, prefer using it directly (`ping`,
`describe_table`, `run_query`) to check real table/column names or test a query against
production data instead of guessing from other queries in `oracle_server.py`.

There is no automated test suite. Validate backend changes by hitting the endpoint with curl/the
browser and, where possible, checking assumptions about table shape against the real DB via the
`oracle-local` MCP server before writing a query.

## Architecture

### Backend: one file, `oracle_server.py`

A single FastAPI app. Almost every route follows the same shape: open an Oracle connection
(`get_connection()`), run one or more read-only queries, convert dates to strings, return
`{"columns": [...], "rows": [...], "count": n}`, close the connection in a `finally` block via
`_close_db(conn)`.

Key things that aren't obvious from reading one endpoint in isolation:

- **`CLI_ITENS_VW`** is a large pre-existing Oracle view with item master/planning data (stock
  policy, lead time, lot size, `PROCEDENCIA`, etc.) joined from several `FOCCO3I.TITENS_*` tables.
  It can be in an `INVALID` state as a real DB object, so **any query that references it by name
  must be passed through `with_cli_itens_vw(sql)`**, which detects the reference via regex and
  prefixes the query with `WITH CLI_ITENS_VW AS (...)` so it resolves as a CTE instead. Because of
  this, a query that needs both `CLI_ITENS_VW` and its own `WITH`/CTE can't just prepend a second
  `WITH` (Oracle doesn't allow two top-level `WITH` clauses) — either fold your CTE into the same
  list, or do the recursive/multi-step part in Python instead (see `ppcp_posicao_estrutura` for an
  example: it walks `TCAD_EST_ITE` level-by-level in Python rather than using a recursive CTE,
  specifically to avoid this collision).
- **`MAZ_PLANEJAMENTO_PRODUCAO_VW`** is the other central view: one row per `(item, tipo)`, where
  `tipo` is `ORD` (open production order), `PDC` (open purchase order), `PDV_LIB`/`PDV_BLQ`
  (released/blocked sales order), `DEM` (component demand from another item's open order), `PV`
  (sales forecast), `NFS_MED3M` (3-month average invoiced qty). Most "position" style reports sum
  this view grouped by item, `EMPR_ID`, `TMASC_ITEM_ID`. See `MPS_calculos.md` for the full
  breakdown of how `/api/ppcp/mps` derives Estoque/Ordens/Necessidade/etc. from it — reuse those
  semantics rather than re-deriving them when adding a new planning report.
- **Stock balance** always comes from `OTIMIZA.MAZ_RET_SLD_ESTQ_FC(empr_id, item_id,
  tmasc_item_id, almox_id, flag)`, not a plain table read.
- **Multi-company (`empresa_id`)**: the ERP hosts multiple companies (1, 3, 5). Every endpoint
  takes `empresa_id: int = 1` as a query param with a default — the default is never actually
  relied on, since the frontend always sends the real value explicitly (see below). Filter every
  new query by it.
- **BOM/structure** lives in `FOCCO3I.TCAD_EST_ITE` (`PAI_ID`/`FILHO_ID` reference `TITENS.ID`, the
  base item — not the itempr/mask level, and it is *not* mask-specific: see the comment on
  `estrutura_listar`). Configurable items (`TITENS.CONFIGURADO=1`) have variants in
  `FOCCO3I.TMASC_ITEM` (`ITEMPR_ID` → `ID`/`MASCARA`); a configurable item's own stock/open-order
  numbers vary per mask (`TMASC_ITEM_ID`), but the structure under it does not.
- **`FOCCO3I.TITENS_PLANEJAMENTO.LLC`** holds the ERP's own official MRP low-level code per
  `ITEMPR_ID` (1:1, unique constraint) — prefer it over recomputing a local BOM-depth number when
  a report needs "LLC".
- **`TCAD_EST_ITE`** rows carry `DT_INI`/`DT_FIM` validity dates but none of the existing structure
  queries filter by them — that's a pre-existing gap, not something introduced recently.
- **`/api/carga-maquina/ordens`** (bulk: header + full routing + per-operation components for every
  open order) is the only endpoint that reads `FOCCO3I.TORDENS_CON` (the FK from a routing line to
  the `TDEMANDAS` rows it consumes — every other endpoint only reads `TDEMANDAS` flattened at the
  order level) and `TOPERACAO.ORIGEM` (`'I'`/`'T'`, Interno/Terceiro — other endpoints hardcode this
  field empty). See `CARGA_MAQUINA_calculos.md` before touching it.

### Frontend: no framework, "janela" (window) modules

`public/index.html` loads `main-logic.js`, `window-manager.js`, then one script per
`public/js/janelas/*.js`. Each janela is a self-contained IIFE assigned to
`window.Janelas.<nome>`, exposing `{ montar, ativar, desativar }`:
- `montar()` runs once, the first time the tab is opened (wires up DOM listeners, kicks off the
  initial data load).
- `ativar()`/`desativar()` run every time the tab is switched to/away from.

`window-manager.js` owns tab switching (`WindowManager.ativarJanela(nome)`), toggles `.janela`
visibility, and persists the last-open tab in `localStorage`. Windows: `estoque`, `ordens`,
`estrutura`, `cargamaquina`, `pdvenda`, `pdcompra`, `relatorios`, `config`.

`main-logic.js` exposes shared state as `window.Mazi`:
- `empresaId()` / `setEmpresaId()` — the selected company, backed by `localStorage`
  (`mazi_empresa_id`). **Always read the current company through this** (`window.Mazi.empresaId()`,
  usually cached once per module load into a local `EMPRESA_ID` var) rather than assuming a
  default — every fetch call must pass it as `empresa_id`. Switching company clears every
  IndexedDB store and reloads the page.
- An IndexedDB wrapper (`dbGet`/`dbPut`/`dbGetAll`/`dbSubstituirStore`/`dbCount`) over a database
  named `MaziMRP`, with one object store per data domain (`estoque`, `estrutura`, `ordens`,
  `pedidosCompra`, `pedidosVenda`, `roteiros`, `ordensVistas`, plus `cargaMaquinaConfig`/
  `cargaMaquinaSnapshot`/`cargaMaquinaCenarios` — see `CARGA_MAQUINA_calculos.md`) — this is a local
  cache of whatever the corresponding janela last loaded from the backend, not a source of truth.
- `window.MaziIndex` — in-memory `Map`s built from those stores (`construirIndices`) so one janela
  can cross-reference another's data without re-fetching (e.g. Estrutura's modal looks up open
  orders for a component via `MaziIndex.ordensPorItem`).
- `esc()`, `exportarCSV()`, `showLoading()`/`hideLoading()`.

`relatorios.js` is the largest frontend file and implements a small generic reporting framework:
each entry in its `RELATORIOS` array declares an endpoint, param definitions (`busca`, `select`,
`checkbox`, `number`, plus the bespoke `itemMascara` type used for item+mask pickers), and column
labels/grouping/status-highlighting rules; a shared renderer (`renderTabela`, `buscar`,
`montarParametros`) drives the table, sorting, and filtering for all of them. Adding a new simple
report usually means adding one object to `RELATORIOS`, not writing new rendering code.

### Data flow

Oracle (`FOCCO3I` schema) → `oracle_server.py` REST endpoint → frontend `fetch()` → for the
"bulk load" janelas (Estoque/Ordens/Estrutura/Pedidos), the result also gets written into
IndexedDB and indexed into `window.MaziIndex` for cross-janela lookups; for on-demand reports
(most of `relatorios.js`) it's rendered directly without caching.

## Other repo context

- `MPS_calculos.md` documents the `/api/ppcp/mps` formulas and the `MAZ_PLANEJAMENTO_PRODUCAO_VW`
  column semantics in detail — read it before touching MPS-adjacent planning logic.
- `CARGA_MAQUINA_calculos.md` documents the Carga Máquina module in full: the
  `/api/carga-maquina/ordens` data source, the fill-forward scheduling engine (calendar math,
  resource-lane slot search, EDD priority by `DT_FINAL`), the material-availability fixed-point
  loop, the Gantt (vis-timeline quirks, precedence/dependency arrows), and deliberate scope
  decisions (no `CLI_PERFIL_PR`, no drag-and-drop reschedule). Read it before touching
  `public/js/janelas/cargamaquina.js` or `/api/carga-maquina/ordens`.
- `AUDITORIA-*.md` are point-in-time audit snapshots from past sessions, not living docs — useful
  for history, but don't treat them as current state without checking the code.
- `.mcp.json` registers the local MCP servers for this project (`oracle-local`, `playwright`).
