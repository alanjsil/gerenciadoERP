# Auditoria: memory leak, conexão/cursor Oracle sem close, requisição sem timeout

> **Revisão de status — 2026-09-30:** A parte de frontend (`fetchComTimeout`) é histórica e segue válida e 100% adotada; a parte de backend está **desatualizada**: o servidor passou a usar um pool de conexões Oracle, o que muda a forma de validar "vazamento de sessão" descrita aqui e na auditoria de 2026-09-11.
>
> - `fetchComTimeout` com `AbortController` — **corrigido e mantido**: `public/js/main-logic.js:38-56`, exposto em `window.Mazi` (`main-logic.js:317`). O único `fetch(` cru em todo `public/js/` é o interno do próprio wrapper (`main-logic.js:53`) — confirmado por grep. Os arquivos criados depois desta auditoria (`public/js/carga-comum.js`, `public/js/janelas/planoalvo.js`) já nasceram usando o wrapper.
> - "Não há pool de conexões (`oracledb.SessionPool`)" — **obsoleto**: o commit `8734edc` adicionou `oracledb.create_pool(min=2, max=20, increment=1)` num handler `lifespan` (`oracle_server.py:177-192`). `get_connection()` (`oracle_server.py:262-265`) agora é só `_pool.acquire()`, e `conn.close()`/`_close_db()` **devolvem a conexão ao pool** em vez de encerrar a sessão Oracle.
> - Conclusão "nenhum vazamento de conexão/cursor" — **continua válida**, mas a evidência muda: com pool, o que importa é `acquire`/release balanceados (todas as rotas ainda passam por `with db_cursor()`, e os 3 `conn.close()` antecipados de propósito — `oracle_server.py:1433`, `:1591`, `:3312` — só devolvem a conexão mais cedo). O teste "0 sessões no `v$session`" deixou de ser o critério: o baseline agora é `min=2` sessões ociosas permanentes (medido em 2026-09-30: exatamente 2 sessões). Atenção também a que o usuário do app não é mais `Otimiza`, e sim `PPCP_MAZI_CONSULTA`.
> - Timeout nas duas chamadas a `FALTAS_API_URL` — **corrigido e mantido**: `oracle_server.py:2994` e `:3107` (`urlopen(..., timeout=15)`).
> - Sem `setInterval`; `vis.Timeline` e `Chart.js` destruídos antes de recriar — **continua válido**: `public/js/janelas/cargamaquina.js:1263` (timeline) e `:801` (chart), mais `relatorios.js:1924` e `:1950`.
> - Referências de linha e contagens do corpo estão defasadas: `oracle_server.py` tem hoje **3727 linhas e 37 rotas** (era 3074/32); `_close_db` está em `:267` e `db_cursor` em `:281-294` (o corpo cita 107 e 121-128); o `conn.close()` antecipado de `ppcp_posicao_estrutura` está em `:1432-1433` (o corpo cita 1187-1188); `.destroy()` do Gantt/Chart em `cargamaquina.js:1263`/`:801` (o corpo cita 953 e 1415).
> - Achado **novo**, relacionado e não coberto por esta auditoria: o pool não define `call_timeout`, `wait_timeout` nem `tcp_connect_timeout`, e como as 37 rotas são `async def` chamando o driver `oracledb` de forma síncrona (sem `run_in_threadpool`/`asyncio.to_thread`) num único worker uvicorn (`oracle_server.py:3726`), as requisições continuam serializadas no event loop — na prática o pool de 20 conexões não é aproveitado. Ver o bloco de revisão da auditoria de 2026-09-11.

**Data:** 18/09/2026
**Arquivos alterados:** `public/js/main-logic.js`, `public/js/janelas/config.js`,
`public/js/janelas/estoque.js`, `public/js/janelas/estrutura.js`, `public/js/janelas/ordens.js`,
`public/js/janelas/pdcompra.js`, `public/js/janelas/pdvenda.js`,
`public/js/janelas/relatorios.js`, `public/js/janelas/cargamaquina.js`
**Escopo:** varredura completa do repo (`oracle_server.py` + todo `public/js/`) atrás de vazamento
de memória, conexão/cursor Oracle não fechado e requisição HTTP sem timeout.

## Auditoria realizada

### Backend (`oracle_server.py`, 3074 linhas, 32 rotas)

- **Conexão/cursor Oracle — nenhum vazamento encontrado.** Todo acesso ao banco passa por um único
  ponto, `db_cursor()` (linha 121-128), um context manager que sempre fecha a conexão num
  `finally` via `_close_db()` (linha 107, com `try/except` pra tolerar double-close). Confirmado
  que nenhuma rota chama `oracledb.connect()`/`get_connection()` direto — só `db_cursor()` faz
  isso — e das 30 rotas que tocam o banco, todas usam `with db_cursor() as (conn, cursor):`. A
  única exceção é `ppcp_posicao_estrutura`, que fecha a conexão manualmente mais cedo (linha
  1187-1188) de propósito, pra liberar a sessão Oracle antes do cálculo de netting em Python puro;
  o double-close que acontece no `finally` do `with` logo depois é inofensivo (`_close_db` engole
  a exceção).
- Não há pool de conexões (`oracledb.SessionPool`) — cada request abre e fecha uma conexão nova.
  Não é vazamento (sempre fecha certo), só overhead de handshake sob carga concorrente alta; fica
  registrado como possível melhoria futura de performance, não como bug.
- **Requisições HTTP do backend a sistema externo — já tinham timeout.** As duas chamadas a
  `FALTAS_API_URL` (linhas 2551 e 2664) usam `urllib.request.urlopen(..., timeout=15)` explícito.
  Nenhuma mudança necessária aqui.
- Sem cache global (dict/lista em módulo) que cresça sem limite, sem `open()` de arquivo sem
  `with`/close.

### Frontend (`public/js/`)

- **Sem `setInterval`** em nenhum arquivo — só `setTimeout` de debounce, sempre pareado com
  `clearTimeout`. Sem acúmulo de timers.
- Módulos de janela seguem `montar()`/`ativar()`/`desativar()`; `window-manager.js` garante que
  `montar()` roda uma única vez por janela (guarda `mod._montado`, linhas 26-29) — listeners não se
  acumulam ao trocar de aba.
- Instâncias "pesadas" (`vis.Timeline` do Gantt e `Chart.js` do gráfico de carga por centro, ambos
  em `cargamaquina.js`) são destruídas explicitamente (`.destroy()`) antes de recriar (linhas 953 e 1415) — sem leak de canvas/DOM.
- **Achado real: requisição sem timeout.** Os 30 `fetch()` espalhados por 8 arquivos de
  `janelas/*.js` (relatorios.js 13, config.js 9, estrutura.js 2, ordens.js 2, e 1 cada em
  estoque.js/pdcompra.js/pdvenda.js/cargamaquina.js) eram todos `fetch()` puro, sem
  `AbortController`/`signal` e sem wrapper central em `main-logic.js`. Se o backend travasse numa
  query Oracle longa, a requisição correspondente ficava pendurada indefinidamente, sem feedback
  pro usuário e com o `loadingOverlay` preso na tela.

## Correção aplicada

Timeout padrão de 60s pra toda chamada à API local, implementado num único lugar:

- `main-logic.js`: nova função `fetchComTimeout(url, opcoes)`, exposta em `window.Mazi`. Usa
  `AbortController` pra cancelar a requisição depois de `opcoes.timeoutMs` (default
  `FETCH_TIMEOUT_MS = 60000`) e lança um `Error` com mensagem clara ("Tempo limite excedido ao
  consultar o servidor (60s).", `erro.isTimeout = true`) em vez de deixar a Promise pendurada.
  Aceita as mesmas opções do `fetch()` nativo (inclusive `{ method: "POST" }`, usado por
  `/api/suprimentos/faltas-atualizar`).
- Todas as 30 chamadas `fetch(` nos 8 módulos de janela foram trocadas para
  `window.Mazi.fetchComTimeout(` — mesma assinatura, nenhuma mudança de lógica além do timeout.
- 60s foi escolhido por cobrir os relatórios mais pesados (`carga-maquina/ordens`,
  `ppcp/posicao-estrutura`) sem soar travado demais pro usuário; ajustável em um só ponto
  (`FETCH_TIMEOUT_MS` em `main-logic.js`), ou por chamada via `opcoes.timeoutMs` se algum endpoint
  específico precisar de um valor diferente no futuro.
- Sintaxe de todos os arquivos alterados validada com `node --check` antes de gravar.
