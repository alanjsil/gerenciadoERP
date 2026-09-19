# Auditoria: memory leak, conexão/cursor Oracle sem close, requisição sem timeout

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
  em `cargamaquina.js`) são destruídas explicitamente (`.destroy()`) antes de recriar (linhas 953 e
  1415) — sem leak de canvas/DOM.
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

## Ação pendente do usuário

Nenhuma no backend (não mexeu em `oracle_server.py`, não precisa reiniciar `python
oracle_server.py`). No frontend, como é tudo estático servido por `/public`, só recarregar a
página (F5) já pega a mudança.
