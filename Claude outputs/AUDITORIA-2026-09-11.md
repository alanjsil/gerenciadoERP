# Auditoria do projeto — 2026-09-11

> **Revisão de status — 2026-09-30:** Documento majoritariamente histórico (as correções aplicadas continuam no código), mas ainda tem 3 achados abertos — handlers `async def` bloqueantes, ausência de timeout de query/rede e export CSV sem debounce — e a receita de validação por `v$session` deste documento ficou inválida (o usuário do app e o baseline de sessões mudaram).
>
> - Conexão/transação Oracle sem `finally` nos 19 endpoints — **corrigido** e generalizado desde então: todo acesso passa por um único context manager `db_cursor()` (`oracle_server.py:281-294`), que fecha no `finally` via `_close_db()` (`oracle_server.py:267`).
> - `conn.commit()` ausente em `/api/perfil-item/listar` — **corrigido**, segue no lugar certo (depois do fetch da GTT): `oracle_server.py:2539`.
> - Handlers `async def` chamando o driver `oracledb` de forma síncrona — **ainda aberto**: as 37 rotas são todas `async def` (ex.: `oracle_server.py:3122`) e não há nenhum `run_in_threadpool`/`asyncio.to_thread` no arquivo. Agravante novo: o pool Oracle `min=2/max=20` criado em `oracle_server.py:181-188` não consegue ser explorado em paralelo, porque um único event loop (uvicorn sem `workers`, `oracle_server.py:3726`) serializa as requisições.
> - `/api/data/{name}` sem whitelist de tabelas — **obsoleto**: o endpoint foi removido em 2026-09-12, commit `a5a5564`, junto com os outros 6 endpoints "órfãos" listados na seção 4 (`/api/tables`, `/api/views`, `/api/view/{view_name}`, `/api/table/{table_name}`, `/api/tordens-bkp`, `/api/test`) e com a troca do título do app para `FastAPI(title="Gerenciador")`.
> - Sem timeout de query/rede em `get_connection()` — **ainda aberto**: `get_connection()` (`oracle_server.py:262-265`) só faz `_pool.acquire()`, e `create_pool` (`oracle_server.py:181-188`) passa apenas `user/password/dsn/min/max/increment` — sem `call_timeout`, `wait_timeout` ou `tcp_connect_timeout`.
> - Race conditions `buscaToken` e `faturamentoToken` — **corrigidas** e continuam corrigidas: `public/js/janelas/relatorios.js:538` e `:1851` (checagens em `:1733-1753`, `:1776-1793`, `:1982-1984`).
> - Upload de XML concorrente sem lock — **obsoleto**: o fluxo de upload de XML não existe mais em `public/js/` (resta só a menção histórica em `public/js/main-logic.js:178`).
> - Botões de exportar CSV sem debounce — **ainda aberto**: `public/js/janelas/config.js:496-504` liga os 9 botões direto em `exportarComFeedback` (`config.js:25`) sem desabilitar o botão durante a execução. Hoje é um pouco pior do que descrito aqui: cada clique dispara também um fetch pesado ao backend, não só um download duplicado.
> - Código morto removido (tabela da seção 4) — **corrigido**: nenhuma das entradas reapareceu (`WindowManager.registrar`, `parseDateInput`, `primeiroDiaMesISO`, `fmtBRL0`, `CHAVE_MRP`, `PADRAO_MRP`, `depositosDisponiveis` — zero ocorrências em `public/js/`). Os 9 arquivos `src/*.js` "mantidos por decisão do usuário" também já não existem no disco.
> - Receita de validação `SELECT COUNT(*) FROM v$session WHERE UPPER(username) = UPPER('Otimiza')` — **obsoleta**: o app conecta hoje como `PPCP_MAZI_CONSULTA`, e com pool o baseline esperado deixou de ser 0 e passou a ser `min=2` sessões ociosas permanentes (medido em 2026-09-30: exatamente 2). Os erros forçados citados aqui (`/api/data/TABELA_INEXISTENTE`) também não são mais reproduzíveis, porque a rota não existe.

Auditoria feita a pedido do usuário, focada em: código morto, race conditions, memory leaks e — prioridade máxima — risco de deixar conexões/transações penduradas no Oracle. Executada com 3 agentes em paralelo (leitura/investigação) + correção e validação manual.

## 1. Conexões e transações Oracle (crítico)

### Problema

Todos os **19 endpoints** de `oracle_server.py` que acessam o banco seguiam o mesmo padrão, sem `finally` nem context manager:

```python
try:
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute(...)
    ...
    cursor.close()
    conn.close()
    return {...}
except Exception as e:
    raise HTTPException(status_code=500, detail=str(e))
```

Se `cursor.execute(...)` (ou qualquer linha entre a abertura e o fechamento) lançasse uma exceção — SQL malformado, bind incompatível, `ORA-xxxx`, view `INVALID`, timeout de rede — o fluxo pulava direto pro `except`, e `cursor.close()`/`conn.close()` nunca rodavam. Cada erro deixava uma sessão Oracle aberta no servidor. Sob erros repetidos, as sessões vazadas se acumulariam até estourar o limite de `SESSIONS`/`PROCESSES` do banco, derrubando **todos** os endpoints (mesmo os que nunca erraram).

Achado adicional: `/api/perfil-item/listar` chama a procedure PL/SQL `CLI_PERFIL_PR` (grava numa GLOBAL TEMPORARY TABLE, `CLI_PERFIL_WK`) e nunca dava `conn.commit()`. Fechar a conexão sem commit dispara rollback implícito — se a procedure gravasse algo em tabela permanente (log/auditoria), isso seria descartado silenciosamente a cada chamada.

### Correção aplicada

- Novo helper `_close_db(conn)` em `oracle_server.py`, logo após `get_connection()` — fecha a conexão engolindo qualquer exceção de double-close.
- Todos os 19 endpoints passaram a ter `conn = None` antes do `try` e `finally: _close_db(conn)` depois do(s) `except`, garantindo que a conexão feche em **qualquer** caminho de saída da função.
- `/api/perfil-item/listar`: adicionado `conn.commit()` logo após ler as linhas da GTT para memória Python (não antes — se a GTT fosse `ON COMMIT DELETE ROWS`, commitar antes de ler apagaria os dados).

### Validação (não só leitura de código — teste real no Oracle)

```sql
SELECT COUNT(*) FROM v$session WHERE UPPER(username) = UPPER('Otimiza')
```

- Antes de qualquer teste: **0 sessões**.
- Depois de 10 requisições forçando erro real (`/api/data/TABELA_INEXISTENTE` → `ORA-00942`; `dt_ini=nao-e-uma-data` → `ORA-01841`): **0 sessões** (antes da correção, teriam vazado 10).
- Depois de bateria de smoke test (Playwright, várias janelas + duplo clique em relatórios): **0 sessões**.

### Achados relacionados, não corrigidos (decisão do usuário)

- **Handlers bloqueantes**: todo endpoint é `async def`, mas faz chamadas 100% síncronas ao driver `oracledb` (sem `run_in_threadpool`/`asyncio.to_thread`). Uma query pesada trava o event loop inteiro, inclusive o healthcheck `/api/test`. Correção arquitetural maior, fora do escopo desta rodada.
- **`/api/data/{name}`**: `name` não é validado contra uma whitelist real de tabelas/views (só remove aspas duplas) — qualquer chamador pode ler qualquer tabela do schema. Já havia um comentário no próprio código alertando isso.
- **Sem timeout de query/rede** em `get_connection()` — uma query travada no lado do Oracle (lock, rede lenta) prende o worker indefinidamente.

## 2. Race conditions no front-end

Dois memory leaks _não_ foram encontrados (ver seção 3) — mas duas race conditions reais em `public/js/janelas/relatorios.js`:

### `buscar(rel)` — resposta desatualizada podia sobrescrever a mais recente

Sem nenhum token/guard: se o usuário corrigisse um filtro e clicasse "Buscar" duas vezes rápido, e a primeira requisição (mais lenta) respondesse depois da segunda, a tela acabava mostrando dados que não correspondiam aos filtros visíveis — sem qualquer erro.

**Correção**: variável de módulo `buscaToken`, incrementada a cada chamada; a resposta só é aplicada (`dadosAtuais`, render, `hideLoading`) se o token da chamada ainda for o mais recente. Chamadas obsoletas são silenciosamente descartadas.

### `atualizarFaturamento()` — gráficos do dashboard podiam ficar inconsistentes entre si

A função dispara 5 fetches sequenciais (mensal, top-produto valor/qtde, top-máscara valor/qtde) sem proteção contra reentrância. Um duplo clique em "Atualizar" podia deixar, por exemplo, o gráfico mensal com o período novo mas o gráfico de produtos ainda com o período antigo.

**Correção**: mesmo padrão de token (`faturamentoToken`), verificado antes de cada render individual — se uma execução mais nova começou, a execução antiga aborta inteira na próxima checagem, tudo-ou-nada por chamada.

**Validado com Playwright**: duplo clique em "Buscar" (Perfil do Item, 488 registros) e em "Atualizar" (Faturamento, 5 gráficos) — sem tela de loading travada, sem inconsistência, zero erros de console.

### Encontradas mas não corrigidas (baixo risco/impacto)

- Upload de XML concorrente (`main-logic.js`, `estrutura.js`) sem lock — clique duplo/arraste duplo durante processamento pode gravar no IndexedDB fora de ordem. Probabilidade baixa.
- Botões de exportar CSV (`config.js`) sem debounce — clique duplo gera dois downloads redundantes, não corrompe dado nenhum.

## 3. Memory leaks

**Nenhum encontrado.** Verificado especificamente:

- `setInterval`: zero ocorrências em todo `public/js/`.
- `setTimeout`: padrão `clearTimeout` antes de reatribuir é seguido consistentemente em todos os debounces (`estoque.js`, `ordens.js`, `estrutura.js`, `pdvenda.js`, `pdcompra.js`, `config.js`).
- Caches (`window.cacheDemandas`, `window.MaziIndex.*`): limitados ao ciclo de vida dos dados carregados, limpos a cada nova importação de XML.
- Instâncias `Chart.js`: as únicas 2 ocorrências de `new Chart(...)` no projeto (`relatorios.js`) sempre chamam `.destroy()` antes de recriar.
- Sem referências de DOM presas em closures de módulo (cada janela usa `$(id)` sob demanda, não guarda elementos).

## 4. Código morto

### Removido (baixo risco, zero chamadas confirmadas em todo o repo)

| Arquivo                           | Item removido                                                                                                              |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `public/js/window-manager.js`     | `WindowManager.registrar(nome, modulo)`                                                                                    |
| `public/js/janelas/ordens.js`     | `parseDateInput(val)`                                                                                                      |
| `public/js/janelas/relatorios.js` | `primeiroDiaMesISO()`                                                                                                      |
| `public/js/janelas/estoque.js`    | `fmtBRL0(v)`                                                                                                               |
| `public/js/janelas/pdvenda.js`    | `fmtBRL0(v)`                                                                                                               |
| `public/js/janelas/pdcompra.js`   | `fmtBRL0(v)`                                                                                                               |
| `public/js/janelas/config.js`     | `CHAVE_MRP`, `PADRAO_MRP`, `depositosDisponiveis` (encontradas pelo usuário depois da varredura inicial — ver nota abaixo) |

> **Nota sobre a varredura**: os agentes da rodada inicial checaram apenas _funções_ não chamadas; não verificaram variáveis/constantes soltas do mesmo jeito. `CHAVE_MRP`, `PADRAO_MRP` e `depositosDisponiveis` no topo de `config.js` (parâmetros de MRP declarados mas nunca lidos nem escritos em lugar nenhum do projeto) passaram batido nessa checagem e só foram encontradas quando o usuário perguntou sobre o trecho diretamente. Um `grep` completo do repo confirmou zero outras referências antes de remover. Vale considerar isso um ponto cego do método original: a mesma checagem (uso confirmado por busca no repo inteiro) deveria ter sido aplicada a toda declaração de nível de módulo (`var`/`const` no topo do IIFE), não só a `function`.

### Identificado mas mantido (decisão do usuário)

- **`src/*.js`** (9 arquivos: `cliItensVw.js`, `cockpit.js`, `comercial.js`, `db.js`, `empresas.js`, `menuAccess.js`, `myoParser.js`, `perfilItem.js`, `reports.js`) — resquício do backend Node.js anterior à migração pra Python. Confirmado 100% morto: não está mais nem versionado no git (listado no `.gitignore`), nada no projeto atual o executa ou importa. **Não removido** porque ainda tem valor de referência histórica (usado nesta própria sessão para checar a fórmula "oficial" de faturamento em `comercial.js`).
- **7 endpoints "órfãos"** em `oracle_server.py` — nenhum arquivo do front-end os chama: `/api/tables`, `/api/views`, `/api/view/{view_name}`, `/api/table/{table_name}`, `/api/data/{name}`, `/api/tordens-bkp`, `/api/test`. Parecem ser as ferramentas manuais de exploração do schema que dão nome ao app (`FastAPI(title="Oracle Table Explorer")`) — prováveis utilitários de debug intencionais, não esquecidos. Não removidos.

## 5. Arquivos alterados nesta sessão

```
 oracle_server.py                | 79 +++++++++++++++++++++++++++++++++++++++++
 public/js/janelas/config.js     |  7 ----
 public/js/janelas/estoque.js    |  3 --
 public/js/janelas/ordens.js     |  5 ---
 public/js/janelas/pdcompra.js   |  3 --
 public/js/janelas/pdvenda.js    |  3 --
 public/js/janelas/relatorios.js | 21 ++++++++---
 public/js/window-manager.js     |  3 --
```
