# CLAUDE.md

Este arquivo orienta o Claude Code (claude.ai/code) ao trabalhar com o código deste repositório.

**Última revisão:** 2026-12-15 — Inventário: **desvio 12/2026** (sem 3ª contagem; item sem 2ª no depósito usa a 1ª como 2ª, coluna `COPIADA_2` nas views `VW_INV_*`, divergência fecha por aceite manual; SDD seção 7.1). Antes, no mesmo dia, Ajustes no Focco do Inventário: histórico por item (S1/S6 corrigido), conferência no Focco por `NRO_DOC='INVENTARIO'`, bloqueio por movimento depois do congelamento, credencial no corpo (S2) aceita como risco conhecido. Antes, 2026-12-14 — tela de Faturamento sem o resumo do mês e sem o gráfico mensal (rotas `/api/fiscal/faturamento-mensal` e `/faturamento-resumo-mes`, testes e CSS removidos; a senha `X-Senha-Faturamento` continua nas outras rotas). Antes, 2026-12-10: apps Android (`apk-baixa`, `apk-contagem`) com `minSdk` 23 (LG K4, Android 6), WebView mínimo do painel, modo quiosque e Área da TI (PIN) do Baixa, login ao entrar na Baixa.

**Índice:** [Identidade visual](#identidade-visual-obrigatório-em-toda-tela-nova-ou-alterada) · [O que é isto](#o-que-é-isto) ·
[Comandos](#comandos) ([Testes](#testes)) · [Arquitetura](#arquitetura) · [Outro contexto do repositório](#outro-contexto-do-repositório)

> **Estrutura de pastas (reorganizada em 2026-12-07)** — onde o texto abaixo diz `main.py`, `login_focco.py`,
> `tablet_rotas.py` ou `contratos_api.py`, leia `backend/<arquivo>`; onde diz `public/...`, veja a tabela. **O Inventário não está em `backend/` nem em `web/`:
> vive todo em `Inventario/` (ver o parágrafo "Inventário" na Arquitetura); o `backend/inventario_rotas.py` e o `web/inventario/` antigos foram removidos em 2026-12-09.**
> `oracle_server.py` **continua na raiz** (outros apps, como o Painel de Metas, dependem dele) e é o ponto de entrada: `python oracle_server.py`
> (o serviço NSSM e o `iniciar.bat` não mudam). `.env`, `data/`, `logs/`, `tests/`, `servico/` também ficam na raiz.
>
> | Antes                                                                                                                                       | Agora                                                 |
> | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
> | `public/index.html`, `public/css/{gerenciador,ordens,apontamento,login-focco}.css`, `public/js/**` (menos mobile/etiquetas), `public/html/` | `web/gerenciador/`                                    |
> | `public/mobile.html`, `css/mobile.css`, `js/mobile.js`                                                                                      | `web/mobile/`                                         |
> | `public/ordens.html`                                                                                                                        | `web/ordens/`                                         |
> | `public/etiquetas.html`, `js/etiquetas.js`                                                                                                  | `web/etiquetas/`                                      |
> | `inventario/` (front antigo, removido em 2026-12-09)                                                                                        | `Inventario/paginas/` (pasta própria, fora de `web/`) |
> | `tablet/`                                                                                                                                   | `web/tablet/`                                         |
> | `public/vendor/`, `public/icons/`, `favicon.png`, `404.html`                                                                                | `web/shared/`                                         |
>
> As URLs não mudaram (`/css/`, `/js/`, `/vendor/`, `/m`, `/tablet`, `/inventario`...): o servidor procura cada `/css/x` e `/js/x` nas pastas dos
> apps (`_raizes_web` em `main.py`), então **nome de arquivo .css/.js deve ser único entre os apps** (o Inventário fica de fora: serve os próprios `/inventario/css|js|fa`). CSS/JS que estavam inline nos HTMLs agora são
> arquivos (`ordens-abertas.css/js`, `etiquetas.css`, `pg404*.{css,js}`, `*-tema.js`, `mobile-init.js`).

## Identidade visual (obrigatório em toda tela nova ou alterada)

Todas as telas (web em `web/*` e apps Android) usam as cores do Gerenciador: tokens em `web/shared/css/mazi-tokens.css`
(escuro padrão, claro via `data-theme="light"`; tema em `localStorage["mazi_tema"]`, `web/shared/js/mazi-tema.js`).
Página nova: carregue `mazi-tema.js` e `mazi-tokens.css` antes do seu CSS e use só `var(--...)`, nunca hex, `#fff` ou
`prefers-color-scheme` (exceção: o que é impresso). App Android: paleta em código com os mesmos hex (`Paleta` no `apk-baixa`,
`Cor` no `apk-contagem`), escuro por padrão, tema escolhido no app. Checklist completo na skill `identidade-visual`.

## O que é isto

"Gerenciador MAZI" — um dashboard interno de PPCP/MRP que lê dados ao vivo de um ERP Focco3i/Otimiza
rodando em Oracle (schema `FOCCO3I`). É um backend Python único mais um frontend estático em
JS puro; sem etapa de build, sem framework.

## Comandos

Backend (serve a API e o frontend estático juntos):

```bash
python oracle_server.py
```

Dependências: `fastapi`, `uvicorn`, `oracledb` (+ `pytest`/`httpx` para a suíte). Não há
`requirements.txt` na raiz — a lista mora em
`Claude outputs/Outros Docs/requirements.txt`;
instale manualmente se faltar. Lê as configurações de conexão do Oracle, e `SERVER_PORT` do `.env` (ver `load_env()` no topo de
`oracle_server.py`). Roda sem `--reload`; **reinicie o processo depois de editar
`oracle_server.py` ou `main.py`** para as mudanças fazerem efeito.

**Em produção roda como serviço do Windows** (`GerenciadorMazi`, via NSSM), com início no boot,
reinício automático se o processo morrer e um watchdog que reinicia o serviço se
`GET /api/health` falhar 3 minutos seguidos. Scripts em `servico/` (`instalar_servico.bat`,
`registrar_watchdog.bat`, `reparar_caminhos.bat` — reaponta serviço e watchdog se a pasta mudar de lugar —, `watchdog.ps1`); histórico e motivo em
`Claude outputs/feat-plano-estabilidade-servidor-24x7.md`. Com o serviço instalado, "reiniciar o
processo" passa a ser `nssm restart GerenciadorMazi` (ou `Restart-Service GerenciadorMazi`), não
fechar/abrir uma janela de console — e **não** rode `python oracle_server.py` em paralelo (a porta
já está ocupada pelo serviço). Saída de console do serviço vai para `logs/servico-stdout.log` /
`logs/servico-stderr.log`; o histórico do watchdog, para `logs/watchdog.log`.

Frontend: arquivos estáticos simples em `web/`, servidos pelo backend em `/` — sem dev server
separado, sem bundler, sem `npm run build`. Edite e recarregue o navegador. O `package.json` da raiz
existe **principalmente pro lint** (`npm install` e depois `npm run lint:js`, que roda o ESLint sobre
`web/*/js` (gerenciador, mobile, ordens, etiquetas; o `Inventario/paginas/js` não é coberto); também tem os atalhos `npm run backup` e `npm run clear`, que chamam `servico/backup.bat` e `servico/limpar.bat`); ver `eslint.config.js`. A versão de celular é outra aplicação, autocontida — ver
"Frontend mobile" na Arquitetura.

O servidor MCP do Oracle **não está neste repositório**: vive em `C:\oracle-mcp-server` (projeto Node/TypeScript
próprio; a pasta `oracle-mcp-server/` aparece no `.gitignore` só por precaução) e é registrado no `.mcp.json` (no
`.gitignore` desde 2026-12-07 — antes constava aqui como ignorado mas não estava, e foi versionado por engano; config local da máquina, com caminhos absolutos) com o nome **`oracle`**, ao lado do `playwright`; o `opencode.json` aponta
para o mesmo caminho. Ferramentas: `ping`, `list_schemas`, `list_tables`, `describe_table`, `list_indexes`,
`run_query` (só `SELECT`/`WITH`) e **`execute_sql`, que executa qualquer SQL/PL-SQL (DML, DDL, GRANT...) com commit
automático** — portanto o servidor **não é mais somente-leitura**. Neste projeto use só as de leitura; `execute_sql`
contra o banco de produção exige pedido explícito do usuário.

Quando estiver registrado como ferramenta MCP na sessão (`mcp__oracle__*`), prefira usá-lo direto (`ping`,
`describe_table`, `run_query`) para checar nome real de tabela/coluna ou testar uma consulta contra dado de produção,
em vez de adivinhar a partir de outras queries em `main.py`.

### Testes

Existe uma suíte automatizada em `tests/` (pytest), do tipo smoke/regressão de contrato — ela **bate
no Oracle ao vivo** (só endpoints de leitura são testados) e confere a forma da resposta de cada
rota, não o valor exato de cada linha (o ERP está sempre mudando estoque/ordens/etc., então
comparar valor a valor acusaria "diferença" o tempo todo por motivo nenhum).

```bash
pytest tests -q
```

- **`tests/conftest.py`**: fixture `client` (um `starlette.testclient.TestClient` em cima do próprio
  `app` do FastAPI) e fixture `amostra`, que descobre valores REAIS (código de item, número de
  ordem, id de plano de MRP...) chamando os próprios endpoints de listagem — nunca fixa um ID à
  mão, porque qualquer ID fixado ficaria obsoleto sozinho conforme ordens fecham/estoque muda. Cada
  chave de `amostra` é preenchida de forma best-effort; um teste que depende de uma chave ausente
  faz `pytest.skip` em vez de falhar.
- **`tests/_helpers.py`**: `assert_ok` (confere status 200 e devolve o JSON), `assert_columns_rows_count`
  (confere o "contrato" comum `{"columns", "rows", "count"}` descrito na seção de Arquitetura
  abaixo) e `salvar_snapshot`, que grava a resposta de cada teste em `tests/__snapshots__/<fase>/`.
- **Uso pretendido (`SNAPSHOT_PHASE`)**: rodar a suíte com `SNAPSHOT_PHASE=before` **antes** de
  fazer uma mudança/refactor em `main.py` (ou `oracle_server.py`), e de novo com `SNAPSHOT_PHASE=after`
  **depois** — daí dá pra comparar as duas pastas de snapshot e ver se o _formato_ de alguma
  resposta mudou (colunas, chaves do dict). Não é comparação de dado, é comparação de forma.
- **`tests/test_endpoints.py`**: um `test_*` por endpoint GET relevante. As rotas de escrita (PUT/POST) ficam de fora de propósito — não é
  seguro disparar automaticamente. Até 2026-09-21, `test_ppcp_posicao_estrutura`,
  `test_ppcp_posicao_itens` e o antigo `test_plano_alvo_dados` ficaram marcados `xfail` por uma falha
  pré-existente do próprio banco (centenas de objetos `INVALID` no schema Oracle, na cadeia
  `CLI_AUX_EP_PR` → `FOCCO3I.BR_MAN_ENG_ESTRUTURA` → `FOCCO3I.FOCCO3I_UTIL`); rodar
  `DBMS_UTILITY.COMPILE_SCHEMA` nos schemas `FOCCO3I` e `OTIMIZA` resolveu a cadeia e os três
  voltaram a ser testes normais (sem `xfail`; o terceiro foi removido junto com o Plano-Alvo). Se algum desses voltar a falhar depois de um
  restore/clone de banco, suspeite de objetos `INVALID` de novo antes de investigar o código.

**Cobertura de testes (2026-12-10; em 2026-12-14 saíram 2 testes, os das rotas de faturamento mensal e resumo do mês, e não houve nova contagem só de `tests/`): `pytest tests -q` = 595 passam, 1 pula (Calendário de Máquinas sem snap no banco de desenvolvimento), 0 `xfail`** (contra o banco de desenvolvimento, restaurado da produção). Testes de contrato/offline por área:
`test_controle_ordens.py` (senha por papel, marcar/desmarcar, limpeza semanal; JSON em diretório temporário),
`test_recebimento.py`, `test_apontamento_ordens.py`, `test_consumo_componentes.py`, `test_etiquetas_qr.py`,
`test_calendario_maquinas.py`, `test_carga_maquina_json.py` e **`test_rotas_complementares.py`**, que cobre o que antes não tinha
teste: `/api/health` (200 e 503), `/api/empresas`, `/api/ppcp/relatorio-financeiro` (lote mínimo/múltiplo, item sem preço),
`/api/perfil-item/origem-demandas`, `/api/ordens-producao/abertas-emissao`, `/api/apontamento/funcionarios` e `/refugo-opcoes`,
`/api/etiquetas/ordem` e `/api/etiqueta-pcp/item`. **`test_paginas_estaticas.py` (2026-12-07, pós-reorganização em `web/`+`backend/`, offline)**:
roteamento de `/`, `/m`, `/ordens`, `/etiquetas`, `/tablet`, `/inventario`, `/inventario/corredores` (celular x desktop, cookie `mazi_forcar_desktop`),
`?v=<mtime>`, `_StaticComCache` (`/css`, `/js` multi-pasta, `/vendor`, `/icons`, cache imutável, path traversal), 404, `/sw.js`, toda referência
`src`/`href` local de cada página, nomes `.css`/`.js` únicos entre apps, ausência de `public/`/`tablet/` e de `.py` duplicado na raiz, e (`test_inventario_*.py`, offline, 2026-12-15: 81 de ajustes em `test_inventario_ajustes.py` + `test_inventario_ajustes_validacao.py`, mais as rotas do painel/app) o módulo `Inventario/`
(um `tablet_rotas.py` esquecido na raiz sombreava `backend/tablet_rotas.py`, porque `main.py` põe a raiz na frente do `sys.path`).
**Ainda sem teste:** o conteúdo do front (só `node --check`/ESLint e uma checagem manual de console no navegador em 2026-12-07). Os 3 testes A/B contra objetos do OTIMIZA (`CLI_PERFIL_PR`, `MAZ_RET_SIT_DEM_ORD_FC`) foram removidos em 2026-12-10: os objetos não existem mais e o app não os usa. **`/api/etiqueta-comercial/item`
(Etiqueta Loja do Mecânico) não é deste projeto** — é do portal de etiquetas/Metas e o usuário da aplicação não tem `SELECT` em
`FOCCO3I.TCAD_COD_BARRA` (ORA-00942 ao vivo); por isso **não é testada aqui**, e isso não é pendência.

**Testes dos relatórios de estoque (2026-10-19):** `tests/test_extrato_item.py` (Extrato de Item) e
`tests/test_estoque_analise.py` (Análise de Estoque: parte offline com `monkeypatch` + rotas ao vivo
sempre com janela de 7 dias, para não varrer o razão inteiro). A fixture `amostra` ganhou
`cod_item_extrato`, `itestq_id`, `itestq_masc`, `almox_id`, `est_dt_ini`/`est_dt_fim`. O bug do Extrato
(data inválida voltava 500) foi corrigido em 2026-12-02: agora é 400 via `_est_parse_data`, e o `xfail` saiu. Não há teste de front
nem da janela padrão de 365 d da Análise de Estoque.

**Testes da Origem das Demandas do MRP (2026-11-04):** `tests/test_origem_mrp.py`. Offline: `_omrp_parse_of`,
`_omrp_montar` (a regra de inferência, com linhas sintéticas), `_omrp_consultar` com cursor falso (forma
da consulta e lotes de 500 — falha se `TO_CHAR` voltar ao `WHERE` de `TORDENS`) e o cache da rota. Ao vivo:
contrato e invariantes (OCP e OFP) com o **plano oficial, o 10** (plano grande pode levar dezenas de
segundos). Para rodar só a parte offline: `pytest tests/test_origem_mrp.py -q -k "parse or montar or consultar or rota_"`.

Fora dessa suíte, continue validando mudanças pontuais batendo no endpoint com curl/navegador e,
quando possível, conferindo suposições sobre a forma de uma tabela contra o banco real via o MCP
`oracle` antes de escrever uma query nova. Para mudança em `public/js/`, `node --check
<arquivo>.js` pega erro de sintaxe antes de recarregar o navegador. Para investigar vazamento de
conexão/sessão Oracle, o teste real (não só leitura de código) é contar sessões abertas direto no
banco antes e depois de forçar erros de propósito:
`SELECT COUNT(*) FROM v$session WHERE UPPER(username) = UPPER('MAZI_CONSULTA')` — o usuário da
aplicação hoje (`DB_USER` no `.env`; era `Otimiza` até 2026-09-28, e um `MAZI_APP` chegou a ser
cogitado e não foi adotado). Com o pool de conexões (ver Arquitetura), o esperado **não** é 0: é a
contagem ficar estável na faixa do pool (1 a 20) e voltar ao mínimo depois da rajada.

## Arquitetura

### Backend: dois arquivos — `oracle_server.py` (infra) e `main.py` (Gerenciador)

Desde 2026-10-27 o backend é dividido em dois arquivos (plano e motivos em
`Claude outputs/feat-plano-modularizar-oracle-server.md`):

- **`oracle_server.py` — infraestrutura, estável e reutilizável**: `load_env`, variáveis `DB_*`/pool, logs
  (`log_evento`, `log_excecao`), pool/`get_connection`/`db_cursor`/`_close_db`, `lifespan`, o `app` FastAPI e
  seus middlewares, `rota_api` + helpers de data (`_linhas_com_datas_str`, `_fmt_data_br`, `_ts_ms`), `/api/health`
  e `iniciar()` (sobe o uvicorn). **Sem regra de negócio do Gerenciador**, com duas exceções que moram aqui por
  decisão/histórico: o **carregamento do Painel de Metas `/metas`** (projeto separado, `painel_metas_rotas.py`,
  achado por `METAS_PASTA` no `.env` ou subindo as pastas; se não for achado só o `/metas` fica desativado, com
  aviso em `logs/erros.log`) e as rotas **`GET /api/etiqueta-pcp/item`** e **`/api/etiqueta-comercial/item`**
  (consultam o ERP e uma planilha `CODIGOS.xlsx`, usadas pelo portal de etiquetas; `ETIQUETA_EMPR_ID`/
  `ETIQUETA_COM_EMPR_ID` no `.env`). Funções externas (ex.: `painel_metas_rotas.py`) recebem `db_cursor`/`log_evento`
  por parâmetro; nenhum arquivo de rotas deve fazer `import oracle_server` além do `main.py`.
- **`main.py` — o projeto Gerenciador**: todas as rotas, consultas, `montar_ctes`/`_CTES_VIEWS`, helpers de BOM,
  config e dados em disco da Carga Máquina, arquivos estáticos/PWA e 404. É onde se
  edita no dia a dia; importa o `app` e os helpers de `oracle_server.py`. **Rota nova vai no `main.py`**
  (`@app.get(...)` + `@rota_api` + `with db_cursor() as ...`, como antes).
- **Pontos de entrada**: `python oracle_server.py` (NSSM e `iniciar.bat` não mudam) ou `python main.py`. No primeiro,
  `oracle_server.py` registra o alias `sys.modules["oracle_server"]` antes de importar o `main` — sem isso o arquivo
  seria carregado duas vezes (dois `app`, dois pools). Rotinas de startup do Gerenciador entram na lista
  `ao_iniciar` (ex.: limpeza do Controle de Ordens), que o `lifespan` executa depois de criar o pool.
- **Testes**: `tests/conftest.py` faz `import main` (registra as rotas em `oracle_server.app`); os testes que fazem
  `monkeypatch` em regras de negócio apontam para `main` (`import main as srv`). `python tests/inventario_rotas.py`
  lista as rotas registradas (comparar antes/depois de qualquer refactor).

Os trechos abaixo que dizem "`oracle_server.py`" para rota, CTE, helper ou constante de negócio referem-se agora ao `main.py`.

Um único app FastAPI. Todo acesso ao banco passa por `db_cursor()` (context manager que pega uma
conexão via `get_connection()` e garante a devolução num `finally` via `_close_db(conn)`, mesmo se
`cursor.execute()` lançar exceção no meio) — cada rota usa `with db_cursor() as (conn, cursor):`.

Três rotinas fecham a conexão manualmente mais cedo (antes do fim do `with`), de
propósito, pra devolver a conexão ao pool antes de um processamento pesado em Python puro:
`ppcp_posicao_estrutura` e `ppcp_posicao_itens` (antes do netting) e `ordens_producao_detalhe`
(depois da última query); o double-close que acontece no `finally` do `with` logo depois é inofensivo
(`_close_db` engole a exceção). Quase toda rota segue a mesma forma: uma ou mais queries
somente-leitura, datas convertidas pra string, retorno `{"columns": [...], "rows": [...], "count":
n}`.

**Pool de conexões**: desde 2026-09-29 o app não abre mais uma conexão nova por requisição. O
`lifespan` do FastAPI cria um `oracledb.create_pool()` no startup e fecha no shutdown; `conn.close()`
**devolve a conexão ao pool** em vez de encerrar a sessão Oracle. Desde 2026-09-30 o pool é
"endurecido" para ficar ocioso por horas e voltar a responder sem reiniciar (todos os valores vêm do
`.env`, com default no topo de `oracle_server.py`): `min=1`/`max=20` (`DB_POOL_MIN`/`DB_POOL_MAX`),
`getmode=TIMEDWAIT` com espera máxima de 30 s por conexão livre (`DB_POOL_WAIT_TIMEOUT_MS`), ping da
conexão que ficou parada mais de 30 s antes de entregá-la (`DB_POOL_PING_INTERVAL_S`, com
`DB_POOL_PING_TIMEOUT_MS`=5 s — conexão morta por firewall/Oracle é descartada e reaberta em vez de
pendurar), fechamento das ociosas acima do mínimo após 300 s (`DB_POOL_IDLE_TIMEOUT_S`) e reciclagem
de toda sessão após 1 h (`DB_POOL_MAX_LIFETIME_S`). O keepalive TCP (`EXPIRE_TIME`, `DB_EXPIRE_TIME_MIN`)
e o `TRANSPORT_CONNECT_TIMEOUT=10` vão **dentro do descritor** montado por `_build_dsn()`, porque o
app roda em modo thick (`ORACLE_LIB_DIR`) e nesse modo os parâmetros equivalentes do `create_pool`
só valem para o modo thin. `get_connection(call_timeout_ms=None)` seta `conn.call_timeout` em **toda**
aquisição (default `DB_CALL_TIMEOUT_MS` = 180 s por ida-e-volta ao banco; `db_cursor(call_timeout_ms=...)`
repassa um valor específico) — setar sempre é o que impede um timeout curto de uma rota "vazar" para a
próxima requisição que pegar a mesma conexão do pool. Query que estoura vira erro
`DPY-4024`/`ORA-03156` em vez de pendurar a thread. Consequência prática ao investigar sessão
pendurada: o baseline de `v$session` não é 0 — é o mínimo do pool (1; até 20 sob carga). O que ainda
indica vazamento é a contagem **crescer e não voltar** depois de uma rajada de erros.

**Rotas síncronas (threadpool)**: desde 2026-09-30 **toda rota é `def`, não `async def`**, e o
`rota_api` é um wrapper síncrono. O driver `oracledb` é síncrono: dentro de `async def` cada consulta
bloqueava o event loop (único) do uvicorn, então uma query lenta ou pendurada congelava o servidor
inteiro — inclusive arquivos estáticos e as outras abas/usuários —, e o pool nunca tinha mais de uma
conexão em uso. Como `def`, o FastAPI roda cada rota numa thread do threadpool do anyio (40 threads;
o limite efetivo passa a ser `DB_POOL_MAX`). **Regra para rota nova: `def`, nunca `async def`**, a
menos que ela use `await` de verdade e não toque no banco. `async` só sobrou onde é obrigatório: o
`lifespan`, o middleware `_log_requisicoes` e o handler de 404. Os `contextvars` (`_ip_atual`,
`_req_id`) continuam valendo dentro da thread (o Starlette copia o contexto), e `_config_cache` é
protegido por `_config_lock` (`threading.Lock`), então nada disso mudou.

**`GET /api/health`**: `SELECT 1 FROM DUAL` com `call_timeout` de 5 s; 200 + `{"ok": true,
"oracle_ms", "pool": {"abertas", "em_uso", "max"}}` se o banco respondeu, 503 + `{"ok": false,
"erro"}` se não. Usado pelo watchdog do serviço a cada minuto — por isso **não** passa por
`db_cursor()` nem `@rota_api` e o middleware só loga a chamada quando o status não é 200 (senão
seriam 1440 linhas/dia em `logs/127.0.0.1.log`). É também o primeiro teste quando "o servidor
travou": se `/api/health` responde, o processo está vivo. Ele não diz se o dado é recente: para isso existe
`GET /api/erp/ultimo-dado` (desde 2026-11-06; maior data de movimento, NF, pedido e ordem da empresa, com alerta
acima de `ERP_DADOS_ALERTA_DIAS` = 4 dias), mostrado no menu e numa faixa de alerta da versão desktop
(`atualizarDataDadosErp` em `window-manager.js`). O mobile e `/ordens` não mostram.

**Tratamento de erro e log**: cada rota é decorada com `@rota_api`, que devolve ao cliente só a
mensagem (`detail`) e manda o traceback completo para o log. O middleware `_log_requisicoes` grava
uma linha no início e no fim de toda requisição HTTP (com query string, status e duração) em
`logs/<ip>.log`, um arquivo por IP de origem, com rotação a cada `MAX_LOG_LINHAS` (1000) linhas; erro
vai também para `stderr` e para `logs/erros.log`. `_ip_atual`/`_req_id` são `contextvars` — é o
`_req_id` (6 hex por requisição) que permite casar "Conexao Oracle aberta"/"ERRO" com a rota certa
quando várias abas disparam ao mesmo tempo. `logs/` não é versionado.

**Escrita**: o app é quase todo somente-leitura, com seis exceções conhecidas (mais o módulo `Inventario/`, que grava em `MAZI_CONSUMO.INV_*` e, na aba Ajustes, no ERP — ver o parágrafo "Inventário"; a sexta, o Consumo de Componentes, grava no Oracle, e o Apontamento de Ordens, de 2026-12-01, também — ver os parágrafos próprios abaixo) — o Controle de Ordens (PCP/Almoxarife: `PUT /api/controle-ordens/{num_ordem}` e `POST /api/controle-ordens/limpar`, protegidos por `X-Senha-Controle`, gravam em `data/controle-ordens/<empresa_id>/ordens.json`; a limpeza semanal das ordens já encerradas roda por `ao_iniciar`), o Calendário de
Máquinas (`POST /api/calendario-maquinas/gerar`, `DELETE /api/calendario-maquinas/snaps/{id}`, `PUT /api/calendario-maquinas/itens` e `PUT /api/calendario-maquinas/precos`, todos com senha,
gravam só em `data/calendario-maquinas/<empresa_id>/`; ver o parágrafo do Calendário de Máquinas abaixo), `PUT
/api/carga-maquina/config` (grava `data/carga-maquina/config.json` em disco; até 2026-10-08 ficava no `config.json` da raiz — a migração automática já rodou e foi removida em 2026-10-09; escrita atômica via arquivo temporário +
`replace`, protegida por `_config_lock`; cache em memória `_config_cache`; desde 2026-10-21 **toda chave**
— turnos, feriados, recursosCentros, temposPadrao — exige a senha `X-Senha-Faturamento`), as rotas de **resultado
do cálculo da Carga Máquina** (ver parágrafo abaixo), e os
(desde 2026-11-08 `/api/perfil-item/listar` e `/detalhe` não gravam mais: leem direto do FOCCO3I pelas
CTEs `PRF_*`, sem `CLI_PERFIL_PR`). Não há outra gravação no Oracle.

**Resultado da Carga Máquina em JSON (desde 2026-10-08)**: o PCP calcula e os demais usuários só
consultam, então o cálculo não vive mais só no IndexedDB de cada navegador. Rotas (todas `def`,
com `empresa_id`): `GET`/`PUT /api/carga-maquina/snapshot` (o cálculo "atual", devolve `null` se
ainda não há), `GET /api/carga-maquina/cenarios` (só metadados: id, nome, criadoEm, totalOperacoes),
`GET`/`PUT`/`DELETE /api/carga-maquina/cenarios/{id}`. Arquivos em
`data/carga-maquina/<empresa_id>/snapshot.json` e `.../cenarios/<id>.json` + `_indice.json`
(`data/` está no `.gitignore`); escrita atômica (tmp + `replace`) sob `_dados_carga_lock`. O
servidor **não interpreta** o payload — guarda e devolve o mesmo JSON que o frontend serializa
(`serializarOperacoes`). `DELETE` move o arquivo para `cenarios/_excluidos/` em vez de apagar. O
`id` do cenário é validado por regex (`[A-Za-z0-9_-]{1,64}`) contra path traversal. **Ainda sem
controle de quem pode salvar** (qualquer um que abra a aba e salve sobrescreve o snapshot de todos;
só o cálculo em si exige a senha) e sem histórico além dos cenários nomeados. Há testes `pytest`
em `tests/test_carga_maquina_json.py` (snapshot, cenários e senha dos tempos padrão).

**Calendário de Máquinas (Relatórios > PPCP, desde 2026-10-20; snaps, fora do plano e preços desde 2026-11-06)**: acompanha a produção de uma lista
de máquinas editada em Configurações > Calendário de Máquinas (autocomplete de `/api/estoque/itens-sugestao`;
`GET`/`PUT /api/calendario-maquinas/itens`, que recusa código inexistente na empresa) e gravada em
`data/calendario-maquinas/<empresa_id>/itens.json` — sem esse arquivo, a empresa 1 usa a semente
`ITENS_PADRAO_MAQUINAS`. **Salvar a lista, Gerar, excluir snap e salvar preços exigem a senha `X-Senha-Faturamento`**
(a mesma do faturamento/cálculo da Carga Máquina).

**Senha no frontend**: `Mazi.comSenha(titulo, texto, acao)` (`main-logic.js`) abre o modal compartilhado
`#mazi-modalSenha` (fora das janelas, para funcionar em Configurações e Relatórios), roda `acao(senha)` e,
se ela lançar erro com `.senhaInvalida` (401), reabre com "Senha incorreta."; a senha aceita fica em
memória até recarregar. Usado pelo Calendário de Máquinas e pelos botões de salvar turnos/recursos/feriados
da Carga Máquina. O cálculo e os tempos padrão da Carga Máquina ainda usam o modal próprio da janela.
**Snap = plano congelado, versionado.** `POST /api/calendario-maquinas/gerar?nome=` cria um snap **novo** com as ordens
**abertas** (`FINAL=0`; na prática OFA/OFM) dos itens configurados — id da ordem, qtd pendente e `dtFinal` do ERP no
momento da gravação; com `?snap_id=` acumula no snap existente só as ordens ainda ausentes (a já gravada mantém
`gravadoEm`). Arquivos em `data/calendario-maquinas/<empresa_id>/snaps/<id>.json` + `_indice.json`; `DELETE
/api/calendario-maquinas/snaps/{id}` move para `snaps/_excluidos/`; `GET .../snaps` lista os metadados. O antigo
`ordens.json` (um só por empresa) é migrado sozinho na primeira leitura para o snap `snap_legado` e fica intacto no
disco. **O plano de cada ordem é o `dtFinal` gravado** (prazo vencido na gravação vira o dia da gravação; fim de semana/feriado
vai para o próximo dia útil) — a Carga Máquina **não** entra aqui (suas datas ainda precisam de refinamento).
`GET /api/calendario-maquinas/dados?snap_id=` (padrão: o snap mais recente) devolve o snap, o status atual de cada
ordem (`final`, `tipoOrdemAtual` — uma OFA vira OFE ao encerrar), a produção por dia (apontamentos da **última operação**
do roteiro em `TORDENS_MOVTO`; `TORDENS.DT_ENTREGA` só guarda a última entrega) e **`foraDoPlano`**: apontamentos, a partir
do dia do snap, de ordens dos mesmos itens que **não** estão no snap — inclusive OFE abertas e encerradas entre dois
snaps, que o Gerar (só `FINAL=0`) nunca enxerga. A soma por ordem/dia é feita numa subconsulta antes de juntar
`CLI_ITENS_VW` (uma duplicidade da view não dobra a quantidade).
**Preços (estimativa de faturamento)**: `GET`/`PUT /api/calendario-maquinas/precos` (PUT com senha) em
`data/calendario-maquinas/<empresa_id>/precos.json` — `{vigencia, colunaReferencia (avista|p3|p6|p9|p12), itens:[{cod,
codErp, descricao, ipi, ncm, padrao, precos:{avista,p3,p6,p9,p12}}]}`; sem arquivo, a empresa 1 usa a semente
`PRECOS_PADRAO_MAQUINAS` (tabela Mazi de 13/08/2026, PJ contribuinte, sem frete nem IPI). Itens com o mesmo `codErp`
(DEHM32T/DEHPM32T 400/500/600) usam a variante `padrao` (500); MP60 MAXX 360 e TITAN KLL não têm código no ERP.
Editável em Configurações > Calendário de Máquinas > Tabela de preços (também baixa o JSON).
**Posição das máquinas** (`GET /api/calendario-maquinas/posicao?almox_id=`, front `relatorios-posicao-maquinas.js`): uma linha por
máquina da lista e por máscara com Estoque (só o depósito escolhido, via `SLD_ESTQ`), OF aberta (`ORD`), Vendas (`PDV_LIB`+`PDV_BLQ`),
**Desejado** e Projeção = estoque + OF − vendas − desejado. O Desejado é editado por `PUT /api/calendario-maquinas/desejado`
(upsert por `(cod, tmascId)`; quantidade vazia remove; exige `X-Senha-Faturamento`) e fica em
`data/calendario-maquinas/<empresa_id>/desejado.json`.
Frontend em `public/js/janelas/relatorios-maquinas.js` (`window.RelatorioMaquinas`): seletor de snap, modos
**Planejado / Realizado / Comparar** (a escolha fica em `localStorage`, `mazi_maq_modo`), chip por cor (no dia planejado,
antes, depois, **fora do plano**, antes da gravação — esmaecido e fora do "Fabricado"), cartões de resumo e de
**estimativa de faturamento** (qtd × preço; é produção valorizada, não faturamento emitido), indicadores, gráficos Chart.js
(un ou R$), tabela de **aderência por máquina** (planejado / no plano / acima da ordem / fora do plano / falta, em un e R$)
e lista de apontamentos fora do plano. Feriados vêm da config compartilhada da Carga Máquina
(`CargaComum.configGet("feriados")`). As fontes (IBM Plex Mono, Big Shoulders Display) são Google Fonts **baixadas** para
`public/vendor/google-fonts-20261020/` (`Mazi.LIBS.fontes`), não CDN. Testes: `tests/test_calendario_maquinas.py` (offline,
cursor falso, sem pool Oracle).

**Origem das Demandas do MRP (Relatórios > Perfil do Item, desde 2026-11-04)**: para cada compra planejada
(OCP) do último cálculo de um plano, mostra a cadeia OCP → OF que consome → ... → produto final/pedido.
Um seletor no topo troca o assunto para **ordens de fabricação planejadas (OFP)** (`?tipo=OFP`): a própria OFP
é a raiz e seus pais são as demandas do item dela na data de fim. Plano padrão da tela: **10** (o oficial).
Rota `GET /api/perfil-item/origem-mrp?tipo=OCP|OFP` (`def`, só leitura, sem senha, cache em memória por
`(plano, empresa_id, tipo)` de 300 s, `forcar=1` ignora), na região `Rotas: Origem das demandas do MRP` do
`main.py`; devolve um JSON próprio (`itens` + `ofs`), **não** `{columns, rows, count}`. Lê `FOCCO3I.TPERFIL_ITENS` (linhas `OCP`, `DD`,
`DC/DE/DP/DI`, `OFA/OFM/OFP`) e só a ligação OF filha → OF pai é **inferida** (item + mesma data de fim da OF):
a tabela não a grava. Funciona para OFs planejadas (`OFP`, ~99%) mas falha com frequência nas firmes (`OFA`,
38–65% casam), que aparecem como "pai não identificado". Regra geral aprendida aqui: **nunca aplique função
na coluna do `WHERE`** (`TO_CHAR(NUM_ORDEM)` impedia o índice único `EMPR_ID+NUM_ORDEM` de `TORDENS` e cada lote
varria a tabela); converta o bind. Detalhes, números medidos e ideias em
`Claude outputs/funcao-relatorio-origem-mrp.md`.

**Consumo de Componentes da OF (Relatórios > PPCP, provisório; desde 2026-11-30)**: equivale à FEST0111 do ERP — o
usuário aponta uma OF e consome (requisição planejada, `TMOV_ESTQ.TMVES_ID` 110, saída) componentes que já saíram do
almoxarifado; não baixa produção. **É a primeira rota que grava no ERP** (sexta exceção da regra de escrita; a segunda é o Apontamento de Ordens, abaixo): usa um usuário
Oracle próprio, `MAZI_CONSUMO` (`schema.sql`, script único de usuários e grants), num
pool pequeno (1–3) criado na primeira gravação, configurado por `DB_CONSUMO_USER`/`DB_CONSUMO_PASSWORD` no `.env` (sem
elas o `POST` responde 503). Rotas (`main.py`, região `Rotas: Consumo de componentes da OF`): `GET
/api/consumo-componentes/ordem?num_ordem=` (demandas `TIPO_DEMANDA='DD'` com requisitado/pendente/estoque total) e `POST
/api/consumo-componentes/consumir` (`{demandaId, qtde, usuario, token}`; senha do PCP **ou** do almoxarife em
`X-Senha-Controle`). A gravação **não** faz INSERT/UPDATE em tabela: um bloco PL/SQL chama os pacotes oficiais
`FOCCO3I.DB_MAN_DEMANDAS` (`DO_LOCK`/`LOAD`/`DO_UPDATE`) e `FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT`; as triggers do ERP fazem
saldo/custo, `QTDE_PENDENTE` e o bloqueio de estoque negativo (volta ORA-20999 com o texto entre `¬`, que a rota limpa e
devolve como 409). O pacote não gera `ID`/`DT_SIST`/`LCTO`: o bloco usa `SEQ_ID_TMOV_ESTQ`/`SEQ_LCTO_MOV_ESTQ`. `ITESTQ_ID`
= `TITENS_ESTOQUE.ID` do `ITEMPR_ID` do `ITPL_ID` da demanda. Token de idempotência em memória (300 s) evita duplo clique.
Estorno fica na FEST0123 do ERP. **Nome do programa no estoque (2026-12-01)**: a trigger `TMOV_ESTQ_BEFINSUPD` grava
`SUBSTR(FF_SESSION.OBJECT || '#I#' || USUARIO, 1, 70)`; o bloco chama `FOCCO3I.FF_SESSION.SET_FORM('COLETOR')` (dentro de
`BEGIN … EXCEPTION WHEN OTHERS THEN NULL; END`, então falhar nunca bloqueia a baixa) e o `USUARIO` sai `COLETOR#I#…`, como a
FEST0111 sai `FEST0111#I#…`. Exige `GRANT EXECUTE ON FOCCO3I.FF_SESSION` ao `MAZI_CONSUMO` (já em `schema.sql`); sem o grant o
campo fica só `#I#…`. O `SET_FORM` também depende de `FOCCOERP_ADMIN.FF_SESSION_CTX`, que **não existe no banco de
desenvolvimento**: lá o campo sai `#I#…` mesmo com o grant (conferido em 2026-12-09); no ERP real sai `COLETOR#I#<login>` (confirmado pelo usuário). Vale também para o Apontamento de Ordens. Validado **só na homologação** (script equivalente ao ERP, bordas: item configurável,
saldo insuficiente, qtde > pendente); **não testar gravação contra produção**. Ainda não testado: item que aceita estoque
negativo, vários almoxarifados na mesma OF, OFE, concorrência com o ERP aberto. Front: `public/js/janelas/relatorios-consumo.js`
(`window.RelatorioConsumo`). Testes offline: `tests/test_consumo_componentes.py`. O doc `funcao-consumo-componentes.md` é citado
aqui, mas **não está** em `Claude outputs/` (conferido em 2026-12-02).

**Login do Focco nas telas que gravam (desde 2026-12-04)**: Consumo de Componentes e Apontamento de Ordens exigem o login do ERP
(usuário e senha do FoccoERP); a senha do Controle de Ordens (`X-Senha-Controle`) deixou de valer nessas duas telas. Módulo independente
`login_focco.py` (não importa `oracle_server`/`main`; o `main.py` só faz `login_focco.registrar(app, ...)` e chama
`login_focco.exigir_sessao(x_focco_token)` em `consumir`, `apontar` e `estornar`). Rotas: `POST /api/login-focco` (`{usuario, senha}`; confere em
`FOCCO3I.BR_UTL_USUARIOS.AUTENTICA` e lê `FOCCO3I.TUSUARIOS` — inativo/bloqueado/vencido dá 403; só usuário e senha válidos, **não** confere
permissão de programa do ERP), `GET /api/login-focco/sessao`, `POST /api/login-focco/sair`. Devolve um token de 2 h guardado só em memória
(reiniciar o servidor derruba as sessões); trava de 5 falhas/5 min por IP (429). Tudo roda pelo pool do `MAZI_CONSUMO`, que precisa de
`EXECUTE BR_UTL_USUARIOS` e **`SELECT TUSUARIOS`** (`schema.sql`; a tabela tem a coluna `SENHA`, o app não a seleciona). O login validado
vira o `USUARIO` gravado: estoque `COLETOR#I#<LOGIN>`, apontamento `MAZI_APONT-<LOGIN>`. Front: `public/js/login-focco.js`
(`window.LoginFocco`: `abrirTela`, `garantir`, `fetch` com `X-Focco-Token`, `chip`), modal em `public/html/login-focco.html`, estilo
`public/css/login-focco.css`; o clique do hub de Relatórios abre o login antes da tela e cada gravação pede uma confirmação (`confirm`).
`CONSUMO_VIA_FOCCO` foi removida (é o padrão). **App Android MAZI Baixa (adaptado em 2026-12-04):** Configurar pede só o endereço do servidor (testa com `/api/empresas`); o login do Focco é pedido na tela de Baixa, só ao gravar (`comLogin` em `BaixaActivity.kt`), e o token (`SessaoFocco`, só em memória, 2 h) vai em `X-Focco-Token`; 401 na baixa = sessão expirada. Só o último usuário é lembrado, a senha nunca é guardada. A rota `/api/consumo-componentes/senha` foi removida em 2026-12-04.
Testes: `tests/test_login_focco.py`.

**Apontamento de Ordens (Relatórios > PPCP, desde 2026-12-01; validado na homologação em 2026-12-01)**: equivale à FPRD0201.
Segunda rota que grava no ERP, no mesmo pool/usuário `MAZI_CONSUMO` (grants extras já em `schema.sql`;
a causa de refugo exige `GRANT SELECT ON TCAUSAS_REFUGO` ao usuário de **leitura**). Receita (achada em experimentos na base de
desenvolvimento): `DB_MAN_ORDENS_MOVTO.DO_INSERT` (LCTO nulo; **não** preencher `QTDE_REFUGO`, o INSERT em `TORDENS_MOVTO_REF`
soma) + `FOCCO3I_PRODUCAO.INCLUI_BAIXA_AUTOMATICA_APONT` (o ERP **baixa os componentes, proporcional a boas+refugo, e dá entrada no
produto** sozinho). Estorno = `EXCLUI_BAIXA_AUTOMATICA` (apaga movimentos e apontamento). **Homologação:** apontamento parcial, total,
com refugo e estorno pela FPRD0201 conferem linha a linha com o que a própria FPRD0201 grava (`TORDENS_MOVTO`, `TMOV_ESTQ` 110/103);
a única diferença era o `USUARIO` do estoque (ver `COLETOR` no parágrafo do Consumo). **Saldo da operação** (`_apont_saldos`, corrigido em 2026-12-10): desconta o
refugo anterior e não passa das boas da operação obrigatória anterior (finalizada com menos, o resto não vem mais). O pacote do ERP
**não** valida isso: sem a trava, a op 30 aceitou 10 com as anteriores finalizadas em 5. **Final parcial** (`Final` com
quantidade menor que o saldo): travou a base de desenvolvimento, mas **funcionou na homologação em 2026-12-10** e é liberado por
padrão (`APONT_PERMITE_FINAL_PARCIAL=0` volta a bloquear). **Não usar `ESTORNA_APONTAMENTO_OPER`; data futura travou a base de
desenvolvimento, continua sem teste na homologação e a tela bloqueia** (ver seção 4 do doc). O ERP aceita quantidade 0/negativa e
apontamento sem funcionário: a validação é da tela. **A tela não tem campo de hora de início/fim:** grava sempre `TIPO_APONT='TP'`
(tempo padrão do roteiro); a FPRD0201, quando se informam início e fim, grava `'IH'` com `DT_INICIO/DT_FIM/HORA_INICIO/HORA_FIM` e
`TEMPO` em horas — registrado na seção 6 do doc para implementar depois. Rotas `/api/apontamento/*`, front
`relatorios-apontamento.js` + `css/apontamento.css`, testes `tests/test_apontamento_ordens.py` (offline; ajustado em 2026-12-02 ao saldo
com refugo anterior — `_apont_ler_contexto` devolve 13 colunas). **Doc completo, resultados dos testes e pendências:
`funcao-apontamento-ordens.md`.**

**Recebimento de Material (Relatórios, front `relatorios-recebimento.js`)**: registra chegadas (parciais somam, não sobrescrevem) por
item de pedido de compra, **sem gravar no Oracle** — só em `data/recebimento/<empresa_id>/marcacoes.json` (`RECEB_DIR`), com lock e
escrita atômica. Rotas (`main.py`, região do Recebimento): `GET /api/recebimento/login` e `/marcacoes`, `PUT` e `DELETE
/api/recebimento/recebimento`, `POST /api/recebimento/marcar-enviado`. Escrita exige `X-Senha-Recebimento`, que identifica o usuário
(`RECEB_USUARIOS`, provisório). O envio do e-mail é um `mailto:` aberto no front; o servidor só marca `enviadoEm` (corrigir uma chegada zera
esse campo). Destinatários: `RECEB_EMAIL_PARA` no `.env` ou o padrão do código. Testes offline: `tests/test_recebimento.py`.

**Inventário (`Inventario/`, pasta própria; versão única desde 2026-12-09)**: contagem de inventário (painel do responsável + API do app
de contagem + ajustes no Focco). **Só existe esta versão**: o `backend/inventario_rotas.py` ("App de Contagem SDD", com `X-Senha-Inventario`
e rotas do painel em `/api/inventario/*`) e o `web/inventario/` foram removidos; não os recrie nem busque neles. Arquivos: `inventario_rotas.py`
(painel, rotas, regras de contagem), `inventario_ajustes.py` (aba "Ajustes no Focco"), `paginas/` (`index.html`, `corredores.html`, `css/`, `js/`, `fa/`),
`LEIA-ME.txt` (instalação no portal), `web.config`, `sistemas_linha.txt`, `regiao_oracle_server.txt`. **Não é registrado pelo `main.py`:** o
`oracle_server.py` (região `Inventario`, ~linhas 405-441) acha a pasta (`INV_PASTA` no `.env`, `<raiz>/Inventario` ou `<pai>/Pcp/Inventario`), põe-na no
`sys.path`, carrega `inventario_rotas.py` por `spec_from_file_location("inventario_portal_rotas", ...)` e faz `include_router(criar_router_inventario(...))`;
se falhar, só o inventário fica desativado (aviso em `logs/erros.log`). Nada em `Inventario/` importa `main`/`oracle_server`. O `import` nos testes é pelo
caminho (`tests/_inventario_import.py`) porque `tests/inventario_rotas.py` (lista as rotas do app, não é teste) tem o mesmo nome.
**Acesso:** painel e rotas `/inventario/api/*` pelo Portal Corporativo (sistema `pcp-inventario`; passe de uso único → cookie `inv_sessao`, HMAC, 8 h;
níveis `ver` < `editar`; sem permissão é **403, nunca 401**, porque o IIS abriria janela de senha; a barreira real é o backend, o nível só esconde botão no
front). `INVENTARIO_SENHA`/`X-Senha-Inventario` **não existem mais**. O app de contagem (celular, `apk-contagem/`) usa só `GET /api/inventario/depositos`,
`GET /api/inventario/itens` e `POST /api/inventario/sync`, sem login do portal (chave opcional `INVENTARIO_CHAVE` no header `X-Inventario-Chave`);
contagem cega: celular nunca recebe saldo nem custo. **Conexões:** leitura por usuário só-leitura (`INV_LEITURA_USER/PASS`, fallback `METAS_DB_USER/PASS`);
gravação das tabelas `MAZI_CONSUMO.INV_*` por `DB_CONSUMO_*` (ou `INV_DB_*`); sem elas o painel abre e a gravação responde 503. **Ajustes no Focco**
(`inventario_ajustes.py`, nível `editar`) é a terceira rota que **grava no ERP** (transferência tipo 112 e acerto para mais tipo 133, via
`FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT`) mas com **usuário e senha do banco digitados na tela**, não com o `MAZI_CONSUMO`; histórico em `.jsonl`
(`INV_AJUSTES_ARQ`); **ainda não rodou em produção**; o histórico é gravado por item logo após o commit e há uma segunda proteção contra lançar duas vezes que olha o Focco (`NRO_DOC='INVENTARIO'`); item sem movimento no Focco não recebe acerto e item com movimento lançado depois do congelamento (até o fim da contagem) fica bloqueado; a credencial do banco no corpo da requisição é risco conhecido e aceito. Achados abertos restantes: ler
`Claude outputs/funcao-inventario-ajustes.md` antes de tocar. Escopo e regras de negócio: `Claude outputs/SDD - App de Contagem de Inventário.md`.
**Desvio 12/2026 (SDD, seção 7.1):** `VW_INV_COMPARACAO` copia a 1ª como 2ª quando o item não tem nenhuma 2ª lançada no depósito (`COPIADA_2 = 'S'`, fecha como `CONFERIDO`, origem "Só 1ª (2ª copiada)"); o pendente continua `AGUARDA 3A` no banco, mas a tela e o .xlsx mostram "Aguarda decisão"/`AGUARDA DECISAO`; o aceite recusa item só com a 1ª (409). O código lê `COPIADA_2`: rode `Claude outputs/Outros Docs/inventario_desvio_2a_copiada.sql` **antes** de reiniciar o serviço. `scripts/inventario_teste.py` é um modo de teste local (`INV_TESTE=1`, `/invteste`), só para desenvolvimento, nunca no servidor do portal.

**Etiquetas da OF com QR + App Android de baixa (desde 2026-11-30)**: substitui o antigo projeto `Etiquetas/`
(servidor próprio na porta 1667, já apagado). Análise de Ordens > "Imprimir etiquetas" (barra ou modal) abre
`/etiquetas?ordem=&empresa_id=` (`public/etiquetas.html` + `js/etiquetas.js`, QR com `public/vendor/qrcode-generator-1.4.4/`):
uma etiqueta por demanda DD da OF (**todas**, também servem de identificação), quantidade editável só no texto.
O QR é `MZ1|E<empresa>|D<demanda>|O<num_ordem>|S<hmac>` — sem senha nem quantidade; `S` = HMAC-SHA256 (16 hex)
com `ETIQUETA_QR_SEGREDO` do `.env` (sem ele, gera e guarda em `data/etiquetas/qr_segredo.txt`). **O segredo tem
de ser o mesmo em toda máquina que imprime ou confere etiqueta, e trocá-lo invalida as já impressas.** Rotas
(região `Rotas: Etiquetas da OF` do `main.py`): `GET /api/etiquetas/ordem` (itens já com o QR assinado — o segredo
não sai do servidor), `GET /api/consumo-componentes/demanda?qr=` (valida e devolve a situação ATUAL da demanda);
`/consumir` aceita `qr` e, com ele, usa a demanda e a
empresa do QR. Testes offline: `tests/test_etiquetas_qr.py`.
O app `apk-baixa/` (Kotlin, pacote `br.com.getsu.baixa`, nome "MAZI Baixa", leitor `zxing-android-embedded`) tem a
versão de celular (`/m`) num WebView como tela inicial (`PainelActivity`, ponte `MaziApp` — ver "Modo app" no
Frontend mobile), a tela Configurar (servidor, **empresa e tema do app inteiro**) e a tela nativa de
Baixa (aberta pelo botão Baixa do rodapé da página): digitar a OF -> lista dos componentes -> prévia com quantidade
editável -> baixa, ou Ler QR (abre a OF da etiqueta já no componente; depois de baixar, a câmera reabre sozinha).
"Baixar" não espera o ERP: entra numa fila em segundo plano (uma gravação por vez, como o site com várias
marcadas) e o cartão mostra na fila/gravando/baixado/erro; modo "Vários" marca componentes e baixa o pendente de
cada um; a lupa no cartão da OF filtra os componentes. As telas nativas são montadas em código com a
mesma paleta do `mobile.css` (`Paleta`/`Ui` em `Ui.kt`; mudou cor lá, mude aqui). Token
por diálogo de baixa (repetir depois de erro de rede não duplica). Servidor só http: o app troca `https://` por
`http://` (`usesCleartextTraffic`). Build: Gradle 8.13 + JDK **21** (o Gradle não roda no 25) + build-tools 36:
`$env:JAVA_HOME="C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot"; & D:\platform-tools\gradle\bin\gradle.bat -p apk-baixa assembleDebug`.
O `.gitignore` da raiz ignora qualquer `src/`, com exceção para `apk-baixa/app/src/`.
**Android mínimo (2026-12-10): `minSdk` 23 (Android 6) nos dois apps** — o aparelho de chão de fábrica é o LG K4 (X230, Android 6, armeabi-v7a).
Duas armadilhas que isso trouxe: (1) o `zxing-android-embedded` 4.3.0 está com `isTransitive = false` e o `com.google.zxing:core` fixado em **3.3.0**
nos dois `build.gradle.kts` (o core novo exige API 24+); não "atualize" sem testar num aparelho API 23; (2) o `lintDebug` falha em chamada de API
nova sem `Build.VERSION.SDK_INT` (foi assim que apareceram `setImportantForAutofill`, API 26, e `MediaStore.Downloads`, API 29): rode
`assembleDebug lintDebug` antes de instalar.
**WebView do painel (`/m`):** o `mobile.js`/`mobile.css` são JS/CSS atuais (vírgula final em chamada, etc.) e **não rodam no WebView de fábrica do K4
(Chromium 55)**: tela vazia e `Uncaught SyntaxError` no logcat (tag `MaziPainel`). Sem Play Store no aparelho, atualize o "Android System WebView" por adb com um
pacote do APKMirror, variante **arm-v7a, Android 6.0+** (testado com a 105.0.5195.136; confira a assinatura com `apksigner verify --print-certs`, CN=webview/Google, e
instale com `adb install-multiple -r -d base.apk split_config.pt.apk split_config.en.apk`). Não reescreva o `/m` para navegadores antigos: afetaria todos os outros celulares.
**Modo quiosque do Baixa (2026-12-10, `Kiosk.kt`, `KioskAdminReceiver.kt`, `App.kt`):** só age se o app for **Device Owner**; nos demais aparelhos nada muda. Ligar:
`adb shell dpm set-device-owner br.com.getsu.baixa/.KioskAdminReceiver` (exige aparelho sem contas e com um só usuário). Faz Lock Task, libera a câmera sem diálogo,
vira a tela inicial (`activity-alias` `.KioskHome`, desligado por padrão) e **esconde a barra de navegação em toda tela, inclusive a do leitor de QR** (modo imersivo no
`App.kt`, porque no Android 6 o Lock Task deixa o botão Voltar; arrastar da borda de baixo a mostra por segundos). Home/Recentes/Voltar na raiz não saem do app.
Saída: Configurar > "Área da TI" (PIN) > "Modo quiosque…" > Sair do modo / Remover Device Owner, ou `adb shell dpm remove-active-admin br.com.getsu.baixa/.KioskAdminReceiver`. A preferência `kiosk/ativo`
persiste entre instalações (`install -r` não a apaga): se o quiosque não ligar sozinho, use "Reativar o modo quiosque". O menu ⋮ do painel não tem mais "Quiosque…" (2026-12-10).
**Área da TI e login (2026-12-10):** em Configurar (`ConfigActivity.kt`) Empresa e Tema ficam livres; o botão **Área da TI** pede o PIN fixo `197312` (constante `PIN`, não é segurança forte, como no `apk-contagem`) e só então mostra o endereço do servidor e o "Modo quiosque…". Sem servidor salvo (primeiro uso) a área já vem aberta. A tela de Baixa pede o login do Focco **ao abrir** (`onResume` de `BaixaActivity.kt`; cancelar fecha a tela); o pedido na gravação continua para sessão vencida (2 h). O painel (`PainelActivity.kt`) mostra o logo com "Carregando…" até `onPageFinished`, em vez de tela preta.
**CSS do `/m` no WebView 105:** `dvh` só existe no Chromium 108+; declaração com `dvh` sem `vh` antes é ignorada (o sheet de detalhe ficou sem teto e não rolava). Sempre escreva `100vh`/`88vh` antes da versão `dvh`.
**Exportar CSV do `apk-contagem`:** Android 10+ grava por `MediaStore.Downloads`; Android 6–9 grava direto em Downloads e pede `WRITE_EXTERNAL_STORAGE` (declarada com `maxSdkVersion=28`).

Coisas importantes que não ficam óbvias lendo um endpoint isolado:

- **`CLI_ITENS_VW`** é uma view Oracle grande, pré-existente, com dado cadastral/de planejamento do
  item (política de estoque, tempo de reposição, tamanho de lote, `PROCEDENCIA` etc.), montada a
  partir de várias tabelas `FOCCO3I.TITENS_*`. Ela pode estar em estado `INVALID` como objeto real
  do banco, então **toda query que referencia ela pelo nome precisa passar por
  `montar_ctes(sql)`** (os antigos apelidos `with_cli_itens_vw`/`with_planejamento_vw` foram removidos em
  2026-10-01), que detecta a referência via regex e prefixa a query com `WITH CLI_ITENS_VW AS (...)` pra
  ela resolver como CTE em vez disso. O mesmo vale para `MAZ_PLANEJAMENTO_PRODUCAO_VW`,
  `CLI_IPDV_VW`, `CLI_IPDC_VW`, `CLI_INFS_VW` e `CLI_CONF_ITENS_VW` — registradas em `_CTES_VIEWS`
  com suas dependências; `montar_ctes` inclui as dependências e emite **um único** `WITH` (o Oracle
  não aceita dois `WITH` de nível superior na mesma query). As quatro `CLI_I*_VW`/`CLI_CONF_ITENS_VW`
  **não podem** ser lidas direto pelo usuário do app: o OTIMIZA lê o FOCCO3I via `SELECT ANY
TABLE` (sem grant option), então o `GRANT SELECT` nelas falha com ORA-01720 — por isso viraram
  CTE sobre FOCCO3I (validadas contra a view real via `MINUS` em 2026-09-29). Nunca referencie uma
  view OTIMIZA nova direto numa query: copie como CTE e registre em `_CTES_VIEWS`.
- **`MAZ_PLANEJAMENTO_PRODUCAO_VW`** é a outra view central: uma linha por `(item, tipo)`, onde
  `tipo` é `ORD` (ordem de fabricação aberta), `PDC` (pedido de compra aberto), `PDV_LIB`/`PDV_BLQ`
  (pedido de venda liberado/bloqueado), `DEM` (demanda de componente de ordem aberta de outro
  item), `PV` (previsão de venda), `NFS_MED3M` (média de 3 meses faturados). A maioria dos
  relatórios de "posição" soma essa view agrupada por item, `EMPR_ID`, `TMASC_ITEM_ID`. Ver
  `função-MPS-calculos.md` para o detalhamento completo de como `/api/ppcp/mps` deriva
  Estoque/Ordens/Necessidade/etc. dela — reaproveite essa semântica em vez de rederivar do zero ao
  adicionar um novo relatório de planejamento.
- **Saldo de estoque** vem das CTEs `SLD_ESTQ` (item+almox+máscara), `SLD_ESTQ_TOT` (saldo disponível
  por item) e `SLD_ESTQ_MASC` (por item+máscara), registradas em `_CTES_VIEWS` e resolvidas por
  `montar_ctes` — mesma regra da antiga `OTIMIZA.MAZ_RET_SLD_ESTQ_FC` (último `ANO_MES` de `TESTQ`
  por almox+item+máscara, saldo zerado descartado), sem chamar a função (que rodava uma consulta por
  linha). **A query que usar essas CTEs precisa do bind `:empresa_id`.** As colunas têm prefixo
  (`S_`, `T_`, `M_`) de propósito, para não dar ORA-00918 ao juntar com `MAZ_PLANEJAMENTO_PRODUCAO_VW`
  /`CLI_ITENS_VW`. Para item configurável: máscara nula = `SLD_ESTQ_TOT`, máscara informada =
  `SLD_ESTQ_MASC`. Migrado em 2026-10-01 (Fase 2 de `plano-remover-dependencia-otimiza.md`); `/api/estoque/saldo`
  continua com a lógica própria, que ainda traz custo.
- **Multi-empresa (`empresa_id`)**: o ERP hospeda várias empresas (1, 3, 5). Toda rota recebe
  `empresa_id: int = 1` como query param com default — o default nunca é de fato usado, porque o
  frontend sempre envia o valor real explicitamente (ver abaixo). Filtre toda query nova por ele.
  `GET /api/empresas` devolve id + nome (`FOCCO3I.TEMPRESAS`, fixo em `COD_EMP IN (1,3,5)`) para o
  seletor de empresa do frontend — é uma das poucas rotas que **não** segue o contrato
  `{columns, rows, count}` (devolve lista crua), junto com `GET /api/carga-maquina/config`.
- **BOM/estrutura** — a explosão de estrutura usada pelos relatórios de posição
  (`/api/ppcp/posicao-estrutura`, `/api/ppcp/posicao-itens`) chama a procedure
  `OTIMIZA.CLI_AUX_EP_PR` (a mesma que o relatório nativo "Consulta Estrutura de Produtos" do ERP
  usa) —, que povoa a Global
  Temporary Table `OTIMIZA.CLI_AUX_EP_WK` com a árvore já explodida —
  `_montar_estrutura_via_ep`, ver `feat-migracao-cli-aux-ep-pr-concluida.md` para o histórico completo
  da migração (substituiu uma BFS manual em Python sobre `FOCCO3I.TCAD_EST_ITE`). A procedure já
  filtra sozinha vínculo pai/filho vencido (`DT_FIM` no passado) e expõe `IND_FANTASMA` por
  vínculo — cada nó da árvore é identificado pela dupla `(item_id, tmasc_item_id)`, o que resolve
  automaticamente a máscara de qualquer componente configurável, não só da raiz.
  A janela "Estrutura" (`estrutura_listar`, `/api/estrutura/listar`) **não** usa essa procedure —
  continua lendo `FOCCO3I.TCAD_EST_ITE` direto, de propósito (o objetivo dela é listar/conferir a
  estrutura cadastrada, não nettar necessidade); ali o filtro de vínculo vencido
  (`t.DT_FIM IS NULL OR t.DT_FIM >= TRUNC(SYSDATE)`) é aplicado manualmente na query. Em nenhum dos
  dois caminhos o `DT_INI` do vínculo é filtrado — um vínculo com `DT_INI` no futuro (ainda não
  vigente) continua aparecendo; se isso precisar ser filtrado também, é um ajuste ainda não feito.
  **Fantasma é atributo do vínculo, em `TCAD_EST_ITE.TP_ESTRUTURA = 'F'`** (valores existentes:
  `'N'`, `'I'`, `'F'`; o `'F'` é o fantasma — **não** `'Fant'`). Não é flag do item: o mesmo filho
  é fantasma sob um pai e normal sob outro (ex.: `30.010.1816` é `'F'` sob `40.020.1955`, `'N'` sob
  `30.010.2773`, e `TITENS_PLANEJAMENTO.FANTASMA` do item é 0). A procedure `CLI_AUX_EP_PR` devolve esse
  mesmo conceito por vínculo em `IND_FANTASMA`, e é por ele que a explosão do MRP (`posicao-estrutura`)
  descarta o ramo. `estrutura_listar` devolve `fantasma: true/false` por componente (desde 2026-10-02),
  exibido como badge "Fantasma" no desktop, no mobile e na coluna "Fantasma" do CSV. Cuidado com a
  coincidência de letra: `tipoItem === 'F'` é **Fabricado** (tipo do item), outra coisa. Entre
  2026-09-30 e 2026-10-02 esse campo ficou removido porque a comparação antiga era com a string
  `"Fant"` e nunca casava — o erro estava no valor comparado, não na coluna.
  `PAI_ID`/`FILHO_ID` em `TCAD_EST_ITE` referenciam `TITENS.ID` (o item base) — não o nível
  itempr/máscara. Itens configuráveis (`TITENS.CONFIGURADO=1`) têm variantes em
  `FOCCO3I.TMASC_ITEM` (`ITEMPR_ID` → `ID`/`MASCARA`); o estoque/ordens em aberto **e a
  estrutura** de um item configurável variam por máscara. **Regra de máscara do vínculo
  (corrigido em 2026-10-22)**: um vínculo pode ter regras em `FOCCO3I.TEST_CONF_VAR`
  (`CAD_EST_IT_ID` → `TCAD_EST_ITE.ID`; característica `TCARAC_ID`, `CONDICAO` `'E'`/`'O'`,
  `ORDEM_EXEC`, `QTDE` própria), com as variáveis aceitas em `FOCCO3I.TVARS_EST_CONF`
  (`EST_CF_VAR_ID`), comparadas com as respostas da máscara em `FOCCO3I.TCONFIG_ITENS`
  (`TMASC_ITEM_ID`, `TCARAC_ID`, `TVAR_ID`). Avaliação: regras em `ORDEM_EXEC`, cada `CONDICAO`
  liga a regra às anteriores (a da primeira não conta), quantidade = a da primeira regra que casou.
  Ex.: MP60MAXX → 30.010.2108 (canhão com giro) só com CANHAO = "CANHAO COM GIRO". Isso **não**
  é a `DES_FORMULA` (que vem vazia nesses vínculos). A `CLI_AUX_EP_PR` já resolve isso (chama
  `FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM` com a máscara); `estrutura_listar` resolve em Python
  (`_carregar_regras_configuracao`/`_avaliar_regras_vinculo`), validado contra a função do ERP em
  todas as máscaras ativas (394 inclusões e 276 exclusões idênticas). Ela também preenche
  `mascaraIdFilho` do filho configurável (a única máscara do filho cujas respostas estão contidas
  nas do pai — bateu com o ERP nos 17 vínculos configurável→configurável), para a explosão
  multinível descer na variante certa. Sem `SELECT` nessas três tabelas (ver
  `schema.sql`) a rota devolve `regrasMascara: false` e a lista crua.
  Na exibição, a posição dos componentes é consolidada por `(COD_ITEM, TMASC_ITEM_ID)` — não por
  código só; documentos antigos que dizem "consolidado por código" estão defasados.
- **GTT + pool de conexões (armadilha)**: as Global Temporary Tables que o app usa
  (hoje só `OTIMIZA.CLI_AUX_EP_WK`; a `CLI_PERFIL_WK` deixou de ser usada em 2026-11-08) são `DURATION = SYS$SESSION`, isto é _ON COMMIT
  PRESERVE ROWS_. Como o pool reaproveita a mesma sessão Oracle entre requisições diferentes, linha
  de uma requisição **poderia** ser lida pela seguinte. Hoje não vaza porque a procedure
  `CLI_AUX_EP_PR` trunca a própria GTT (`CLI_AUX_EP_WK`) no início. **Regra para rota nova**: se usar GTT,
  garanta que a própria requisição trunca ou filtra o conteúdo — desde o pool não existe mais "cada
  requisição tem sessão nova".
- **`FOCCO3I.TITENS_PLANEJAMENTO.LLC`** guarda o low-level code oficial do MRP do próprio ERP, por
  `ITEMPR_ID` (1:1, unique constraint) — prefira usar esse valor em vez de recalcular localmente
  uma profundidade de BOM quando um relatório precisar de "LLC".
- **`/api/carga-maquina/ordens`** (bulk: cabeçalho + roteiro completo + componentes por operação de
  toda ordem aberta) é o único endpoint que lê `FOCCO3I.TORDENS_CON` (a FK de uma linha de roteiro
  pras linhas de `TDEMANDAS` que ela consome — todo outro endpoint só lê `TDEMANDAS` achatado no
  nível da ordem) e `TOPERACAO.ORIGEM` (`'I'`/`'T'`, Interno/Terceiro — outros endpoints deixam esse
  campo vazio, hardcoded). Ver `função-carga-máquina.md` antes de tocar nele.

### Frontend: sem framework, módulos "janela"

`public/index.html` carrega `main-logic.js`, `window-manager.js`, depois um script por
`public/js/janelas/*.js` (mais `public/js/carga-comum.js`, utilitário compartilhado carregado antes
de `cargamaquina.js`, e `js/init.js` por último). Cada janela é uma IIFE autocontida
atribuída a `window.Janelas.<nome>`, expondo `{ montar, ativar, desativar }`:

- `montar()` roda uma única vez, na primeira vez que a aba é aberta (liga os listeners do DOM,
  dispara a carga inicial de dado).
- `ativar()`/`desativar()` rodam toda vez que a aba é trocada/deixada.

`window-manager.js` controla a troca de aba (`WindowManager.ativarJanela(nome)`), alterna a
visibilidade de `.janela`, e persiste a última aba aberta em `localStorage`. Janelas (o array
`JANELAS_VALIDAS` é a lista canônica): `estoque`, `ordens`, `estrutura`, `cargamaquina`,
`pdvenda`, `pdcompra`, `relatorios`, `config`. Os relatórios com painel próprio têm módulos à parte, carregados pela janela `relatorios`: `relatorios-estoque.js` (`window.RelatorioEstoque`, Análise de Estoque) `relatorios-maquinas.js` (`window.RelatorioMaquinas`, Calendário de Máquinas) e `relatorios-origem-mrp.js` (`window.RelatorioOrigemMrp`, Origem das Demandas do MRP). `xlsx-simples.js` (`window.XlsxSimples.montar(abas)`) é um gerador de .xlsx sem biblioteca, carregado antes do módulo da Origem e reutilizável por outros relatórios. **Relatório "dashboard" do hub** (esses três): entrada em `RELATORIOS` com `dashboard: "<nome>"`, seção própria `#relatorios-<nome>` no `index.html` e módulo com `abrir()`/`voltar()`; o clique é ligado em `montarHub()` de `relatorios.js`.

A janela **`cargamaquina`** agenda _forward_ (fill-forward) as ordens abertas reais do ERP. (Existiu uma
janela `planoalvo`, agendamento _backward_ por data-alvo, removida em 2026-10-09 por ser tentativa não
validada.) As primitivas puras de calendário/capacidade/material moram em
`public/js/carga-comum.js` (`window.CargaComum`, carregado antes das janelas): elas recebem
`turnos`/`feriados`/`recursosCentros` por parâmetro e nunca leem estado de módulo — em
`cargamaquina.js` os nomes antigos (`ehDiaUtil`, `avancarHorasUteis`) sobrevivem só como wrappers de
uma linha injetando o estado. `CargaComum` também centraliza o acesso à config compartilhada
(`configGet`/`configSet`, com um único `GET /api/carga-maquina/config` por carregamento de página,
cacheado numa promise).

`main-logic.js` expõe estado compartilhado como `window.Mazi`:

- `empresaId()` / `setEmpresaId()` — a empresa selecionada, persistida em `localStorage`
  (`mazi_empresa_id`). **Sempre leia a empresa atual por aqui** (`window.Mazi.empresaId()`,
  normalmente cacheado uma vez por carregamento de módulo numa variável local `EMPRESA_ID`) em vez
  de assumir um default — toda chamada de fetch precisa passar isso como `empresa_id`. Trocar de
  empresa esvazia as stores listadas no array `STORES` (as 8 que guardam dado de uma empresa
  específica) e recarrega a página. (O antigo `ordensVistas`, preferência do usuário, deixou de
  existir; `abrirDB()` também não migra mais o store legado `configuracoes`.)
- `fetchComTimeout(url, opcoes)` — wrapper central sobre o `fetch()` nativo, usado por toda chamada
  às APIs locais nos módulos de janela. Cancela a requisição via `AbortController` depois de
  `opcoes.timeoutMs` (default `FETCH_TIMEOUT_MS = 60000`, 60s) e lança um erro claro
  (`erro.isTimeout = true`) em vez de deixar a Promise pendurada indefinidamente se o backend
  travar numa query Oracle longa. Aceita as mesmas opções do `fetch()` nativo.
- Um wrapper de IndexedDB (`dbGet`/`dbPut`/`dbGetAll`/`dbSubstituirStore`/`dbCount`) sobre um banco
  chamado `MaziMRP` (versão 6 hoje), com uma object store por domínio de dado (`estoque`,
  `estrutura`, `ordens`, `pedidosCompra`, `pedidosVenda`, `roteiros`, mais
  `cargaMaquinaSnapshot` (agora só cache do snapshot do servidor; `cargaMaquinaCenarios` não é mais usada — cenários vivem no servidor) (as antigas `planoAlvoLinhas`/`planoAlvoResultado` deixaram de ser criadas em 2026-10-09 com a remoção do Plano-Alvo; bancos existentes as mantêm vazias); a antiga
  `cargaMaquinaConfig` deixou de ser criada em 2026-10-02, e bancos existentes a mantêm vazia, porque
  apagá-la exigiria subir a versão) — é um cache local do que a janela correspondente carregou
  por último do backend, não é fonte de verdade (o snapshot da Carga Máquina só é lido do cache se o
  servidor estiver fora do ar). Turnos/feriados/temposPadrao/recursosCentros de
  Carga Máquina **não** moram mais só aqui: são compartilhados entre usuários via `data/carga-maquina/config.json` no
  backend (`GET`/`PUT /api/carga-maquina/config`).
- `window.MaziIndex` — `Map`s em memória montados a partir dessas stores (`construirIndices`) pra
  uma janela conseguir referenciar dado de outra sem buscar de novo (ex.: o modal da Estrutura
  busca ordens abertas de um componente via `MaziIndex.ordensPorItem`).
- `esc()`, `exportarCSV()`, `showLoading()`/`hideLoading()`.

`relatorios.js` é o maior arquivo do frontend e implementa um pequeno framework genérico de
relatório: cada entrada do array `RELATORIOS` declara um endpoint, definições de parâmetro
(`busca`, `select`, `checkbox`, `number`, mais o tipo `itemMascara` sob medida usado pelos seletores
de item+máscara) e regras de rótulo de coluna/agrupamento/destaque de status; um renderizador
compartilhado (`renderTabela`, `buscar`, `montarParametros`) conduz a tabela, ordenação e filtro
para todos eles. Adicionar um relatório simples novo normalmente é só acrescentar um objeto em
`RELATORIOS`, sem escrever renderização nova.

**Carregamento rápido (desde 2026-10-16)** — ver `Claude outputs/feat-performance-carregamento-pagina.md`:

- **Auto-atualização** das 5 janelas de carga em massa a cada 30 min (`AUTO_REFRESH_MS` em `window-manager.js`, uma janela por vez, chamando `recarregar()` das já montadas; com a aba do navegador escondida adia até voltar).

- **Cache primeiro** nas 5 janelas de carga em massa (Estoque, Ordens, Estrutura, PdVenda, PdCompra):
  `montar()` chama `carregarDoBanco()` e, em paralelo, `carregarDoCache()`, que desenha o que está no
  IndexedDB (`Mazi.cacheLer`). Quando o banco responde, a tela é redesenhada; o flag `dadosDoBanco`
  impede o cache de sobrescrever um resultado novo. O horário da última carga boa fica em
  `localStorage` (`mazi_cache_ts_<store>_<empresa>`, gravado por `Mazi.cacheMarcar`), e o
  `<x>-headerDate` mostra o estado via `Mazi.cacheStatus` (`atualizando` / `erro` / aviso de dado
  antigo após 4 h). Com dado na tela, recarregar ou dar erro **não** esconde mais o dashboard.
- **Bibliotecas locais** em `public/vendor/<lib>-<versão>/` (Font Awesome, Chart.js, vis-timeline) —
  nada mais vem de CDN. vis-timeline e Chart.js são baixados **sob demanda** (`Mazi.LIBS`,
  `Mazi.carregarScript`/`carregarCSS`) no `montar()` da Carga Máquina e no primeiro gráfico dos
  Relatórios; `renderChart`/`renderTimeline`/`renderizarGrafico*` esperam a lib e se redesenham.
  Lib nova: pasta nova com a versão no nome, nunca sobrescrever a existente.
- **Servidor**: `GZipMiddleware` (> 1 KB). `/`, `/m` passam por `_html_versionado()`, que põe
  `?v=<mtime>` em todo `js/...`/`css/...` do HTML; `_StaticComCache` manda `Cache-Control: immutable`
  (1 ano) para `/vendor` e para URL com `?v=`, e `no-cache` para o resto. O HTML é sempre `no-cache`.
  Não há versão para incrementar à mão — editar o arquivo muda o mtime e a URL.

### Frontend mobile: `public/mobile.html`, autocontido

Celular recebe uma aplicação **separada** da desktop, servida em `/` quando o User-Agent é de
celular (`_eh_celular` em `main.py`; o cookie `mazi_forcar_desktop=1`, setado por
`/?desktop=1`, escapa disso) e sempre em `/m`. São três arquivos e só eles: `public/mobile.html`,
`public/css/mobile.css`, `public/js/mobile.js` — **não** carrega `main-logic.js`,
`window-manager.js`, `janelas/*.js` nem `gerenciador.css`. Consequência prática nos dois sentidos:
nada que você mexer no mobile afeta a versão desktop, e nada que você mexer no desktop chega ao
mobile — uma correção que vale pros dois precisa ser feita duas vezes (ou no backend). Ele
compartilha com a desktop só o que passa pelo servidor ou pelo navegador: as **mesmas rotas**
`/api/...`, a mesma chave de empresa (`mazi_empresa_id`) e de tema (`mazi_tema`) no `localStorage`.
Não usa IndexedDB nem `MaziIndex` — cada aba guarda o que carregou numa variável do módulo e ponto.

Quatro abas na barra de baixo, cada uma seguindo a mesma forma (um objeto de estado com os dados
crus, `<x>DeApi()` pra normalizar, `filtrar<X>()` pros filtros do topo, `carregar<X>()` pro fetch):

- **OF** (aba inicial do menu, `data-view="ordens"`) — `/api/ordens-producao/listar` + `/api/ordens-producao/detalhe` (roteiro com apontamentos e componentes da ordem); só a busca (o filtro de centro de trabalho saiu em 2026-11-30). Só leitura.
- **Estoque** — `/api/estoque/saldo`, agrupado por código quando nenhum almoxarifado está
  selecionado (mesma regra do `agruparPorCod` da janela desktop). Só o filtro de almoxarifado (a categoria
  saiu em 2026-11-30); o escolhido fica no `localStorage` por empresa (`mazi_mobile_almox_<empresa>`).
- **Compras** — `/api/pedidos-compra/listar`, achatado em uma linha por item de pedido em aberto e
  agrupado por item (todo pedido aberto do mesmo código junto; o pedido abre pelo detalhe do item). **Sem
  valores (R$) e sem o seletor Por item/Por pedido desde 2026-11-30**: só se há pedido, quantidade, entrega e
  fornecedor. Ordena pela entrega mais crítica e, em empate, pela maior quantidade pendente.
- **Estrutura** — `/api/estrutura/listar`. A busca casa também **dentro dos componentes** (o card
  mostra qual componente casou), e o sheet tem Componentes / Explosão / Onde é usado. A explosão
  multinível é calculada **no cliente**, descendo componente a componente pela própria lista (mesma
  ideia do `explodirEstruturaCompletaParaImpressao` da desktop), com corte de ciclo e teto de
  `EXP_MAX_LINHAS` (1500) — de propósito não chama `CLI_AUX_EP_PR`: aqui é conferência de
  estrutura cadastrada, não netting.

`VIEWS` (no fim de `mobile.js`) é a tabela canônica de abas: título, ids de seção/filtro/lista,
objeto de estado, `carregar`/`filtrar`/`temDados`/`limpar`. **Aba nova é uma entrada ali** — a
navegação, o botão atualizar e a troca de empresa (que chama `limpar()` de todas) já funcionam em
cima dela, sem `if/else` por view.

Outras coisas que não se deduzem lendo um trecho isolado:

- **Um sheet só** (`#m-sheet`) serve todo detalhe. `abrirSheet()` empurra um estado no `history`
  pra o "voltar" do Android fechar o sheet em vez de sair do app; arrastar a alça pra baixo também
  fecha. Navegação **dentro** do sheet (item → pedido, produto → componente → pai) é o par
  `voltarSheet` + `htmlVoltar()`: cada `abrir*(x, voltar)` recebe um callback que redesenha a tela
  anterior e emite o botão "Voltar"; `fecharSheet()` zera isso.
- **Scroll infinito** (`iniciarLista`/`maisCards`, `LOTE` = 40 cards) via `IntersectionObserver` no
  `#m-sentinela` — importante porque Estrutura passa de 4 mil produtos. `resetLista()` no
  `ativarView` evita que o observer despeje card numa lista escondida.
- **Selects de filtro montados a partir do dado**, não de lista fixa (almoxarifado no Estoque) —
  filtro que nunca casa só atrapalha em tela pequena.
- `font-size: 16px` nos inputs de busca é proposital: abaixo disso o Chrome Android dá zoom ao
  focar o campo.
- **Sem PWA desde 2026-11-30** (`manifest.webmanifest` e `pwa.js` removidos; `sw.js` virou uma rota `GET /sw.js` em `main.py` que
  serve um service worker "kill switch": desregistra-se, limpa caches e recarrega as abas de aparelhos que instalaram o PWA — pode
  ser removida depois de alguns dias sem `GET /sw.js` no log): o PWA não instalava
  sem https. A versão de celular é aberta pelo app Android `apk-baixa/` (ver o parágrafo das Etiquetas/App), num
  WebView em `<servidor>/m`; no navegador `/m` continua funcionando igual.
- **Modo app** (`window.MaziApp` existe, injetado pelo `PainelActivity`): o `<head>` põe `html.em-app` e pega o
  tema de `MaziApp.tema()`; `empresaId()` lê `MaziApp.empresaId()` (empresa e tema são escolhidos na tela
  Configurar do app, não na página); a linha de título/empresa/atualizar/menu some (`html.em-app .m-topo-linha`)
  e o título da aba vai para a barra do app (`MaziApp.titulo`); o 5º botão do rodapé, `#m-abaBaixa`, só aparece
  no app e chama `MaziApp.abrirBaixa()`. O "Atualizar" do menu ⋮ do app chama `window.MaziMobile.atualizar()`.
  Por isso o clique das abas usa `.m-aba[data-view]` (o botão Baixa não é uma view).

### Fluxo de dado

Oracle (schema `FOCCO3I`) → endpoint REST de `main.py` → `fetch()` do frontend (via
`fetchComTimeout`) → nas janelas de "carga em massa" (Estoque/Ordens/Estrutura/Pedidos), o
resultado também é gravado no IndexedDB e indexado em `window.MaziIndex` pra consulta entre
janelas; nos relatórios sob demanda (a maioria de `relatorios.js`) é renderizado direto, sem cache.
No mobile (`public/js/mobile.js`) o caminho para no `fetch()`: o resultado fica só numa variável do
módulo da aba, sem IndexedDB e sem `MaziIndex`.

## Outro contexto do repositório

**Todos os `.md` de documentação deste projeto ficam em `Claude outputs/`** (na raiz ficam só o
`CLAUDE.md` e o `Ações pendentes.md`). Todo doc começa com título, breve explicação, **Última revisão** e índice
com links; menção a outro doc é link relativo. Ao seguir um link relativo de dentro de um desses documentos para
código, o caminho sobe um nível (`../backend/main.py`, `../web/gerenciador/js/...`).

- `Claude outputs/função-MPS-calculos.md` documenta as fórmulas de `/api/ppcp/mps` e a semântica de
  coluna de `MAZ_PLANEJAMENTO_PRODUCAO_VW` em detalhe — leia antes de tocar em lógica de
  planejamento adjacente ao MPS.
- `Claude outputs/função-carga-máquina.md` documenta o módulo Carga Máquina por completo: a fonte de
  dado de `/api/carga-maquina/ordens`, o motor de agendamento fill-forward (cálculo de calendário,
  busca de vaga por pista de recurso, prioridade EDD por `DT_FINAL`), o loop de ponto-fixo de
  disponibilidade de material, o Gantt (peculiaridades do vis-timeline, setas de
  precedência/dependência) e decisões deliberadas de escopo (sem `CLI_PERFIL_PR`, sem drag-and-drop
  de reagendamento). Leia antes de tocar em `public/js/janelas/cargamaquina.js` ou
  `/api/carga-maquina/ordens`.
- `Claude outputs/funcao-testecarga-pin.md` documenta `/testecarga`, cópia **experimental** da Carga Máquina (`web/testecarga/`, não grava nada no servidor)
  com fixação de operações arrastando no Gantt; a janela de produção não foi alterada.
- `Claude outputs/plano-remover-dependencia-otimiza.md` é o plano em 6 fases para o app ler **só**
  `FOCCO3I`, sem nenhum objeto do schema OTIMIZA e sem criar objeto novo no banco. Situação em
  2026-10-02: Fase 1 (views `CLI_I*_VW`/`CLI_CONF_ITENS_VW` viradas CTE) e Fase 2 (saldo de estoque via
  CTEs `SLD_ESTQ*`) concluídas; Fase 5 (explosão de estrutura sem `CLI_AUX_EP_PR`) **ignorada** por falta
  de vantagem — a procedure continua em uso; Fases 3 (situação da demanda) e 4 (perfil do item) em
  aberto, a 4 bloqueada por grants que o usuário do app ainda não tem; Fase 6 (grants + documentação)
  parcial. Leia antes de mexer em qualquer coisa que toque `OTIMIZA.*` — e ver `Ações pendentes.md`.
- `Claude outputs/feat-migracao-cli-aux-ep-pr-concluida.md` documenta a migração do motor de explosão de
  estrutura para `CLI_AUX_EP_PR`/`CLI_AUX_EP_WK` (ver seção de BOM/estrutura acima) e junta o que
  antes era descrito por três correções pontuais separadas.
- `Claude outputs/licoes-auditorias-e-correcoes.md` reúne, num arquivo só, as regras e os
  aprendizados das auditorias e correções de setembro/2026 (conexão/timeout Oracle, tokens contra race
  condition no front, armadilhas de NULL e de view de planejamento, faturamento por `VLR_CONTABIL`,
  regras de netting/máscara e de estrutura — vínculo vencido, item inativo, fantasma). Substituiu os
  antigos `AUDITORIA-*.md` e `correcao-*.md`; leia antes de mexer em netting, estrutura ou faturamento.
- `Claude outputs/funcao-relatorio-analise-estoque.md` documenta o relatório **Análise de Estoque**
  (Relatórios > Suprimentos): rotas `/api/estoque-analise/*`, painel
  `web/gerenciador/js/janelas/relatorios-estoque.js` (`window.RelatorioEstoque`), cache em memória por
  `(empresa_id, d0, d1)` e as regras de parado/excesso/compra evitável. **Sem senha** (decisão do
  usuário) — diferente das rotas com senha `X-Senha-Faturamento` (Calendário de Máquinas, Carga Máquina). Desde 2026-12-07 a tela é lida por pergunta (abas _Quanto
  tenho? / O que está sobrando? / Estou comprando demais?_, conclusão no topo, tabela _Itens para agir primeiro_, % ao lado
  dos valores); só o front mudou, as rotas não — detalhes na seção "Leitura da tela" do doc.
- `Claude outputs/funcao-relatorio-extrato-item.md` documenta o relatório **Extrato de Item**
  (Relatórios > Perfil do Item, movido de Suprimentos em 2026-11-09): recria a tela "Consulta Extrato de Item(ns)" do ERP a partir de
  `TCUSTO_ESTQ`/`TMOV_ESTQ`/`TTP_MOV_ESTQ` (o item liga por `ITESTQ_ID` → `TITENS_ESTOQUE.ID`, não
  `TITENS`/`TITENS_EMPR`), com filtro de depósito, máscara, cor por tipo de movimento e os ganchos novos
  do framework (`endpointSugestoes`, `linhaClasseFn`, `colunasTexto`, `colunasMoeda`).
- `Claude outputs/funcao-relatorio-origem-mrp.md` documenta o relatório **Origem das Demandas do MRP**
  (Relatórios > Perfil do Item): a regra de inferência da cadeia de OFs, o que a `TPERFIL_ITENS` grava e não
  grava (`NUM_ORD_PAI`, `ID_ORD_GERACAO`), a confiabilidade medida nos planos 10 e 25, o contrato da rota, a
  lição de desempenho em `TORDENS` e o que falta (seção 10 de `Ações pendentes.md`).
- `Claude outputs/avaliacao-ppcp-2026-11-06.md` (**arquivo ausente do repositório em 2026-12-02**) é a avaliação do sistema pelo olhar de um PPCP: o que é bom, o
  que é ruim e a ordem sugerida de melhorias, com números medidos no banco naquele dia (meça de novo antes de citar).
- `Claude outputs/feat-plano-estabilidade-servidor-24x7.md` documenta o diagnóstico de "o servidor para
  de responder depois de ficar ocioso" e as mudanças feitas em 2026-09-30 (rotas `def`, pool com
  ping/timeouts, `/api/health`, serviço NSSM + watchdog em `servico/`), com o roteiro para confirmar
  a causa se voltar a acontecer.
- `Claude outputs/funcao-relatorio-financeiro-posicao-estrutura.md` documenta o relatório financeiro
  de posição/estrutura (`/api/ppcp/relatorio-financeiro`).
- `Claude outputs/sugestao-producao-capacidade-calculos.md` é **proposta**, não implementação —
  confira o cabeçalho de status antes de assumir que algo ali existe no código.
- `Claude outputs/funcao-apontamento-ordens.md` documenta o **Apontamento de Ordens** (receita no ERP, testes na homologação, pendências).
- `Claude outputs/funcao-inventario-ajustes.md` documenta a aba **Ajustes no Focco** do Inventário (conferências antes de gravar, cenário de movimento depois do congelamento e achados abertos; ler antes de tocar).
- `Claude outputs/sugestao-transferencia-entre-depositos.md` é **sugestão** (decidido em 2026-12-09: sem tela dedicada no Gerenciador): receita de
  **transferência entre depósitos** (FEST0106) provada na homologação, mais desenho de tela, rotas e SQL caso volte.
- `Claude outputs/SDD - App de Consulta e Baixa.md` e `Claude outputs/SDD - App de Contagem de Inventário.md` são as especificações
  dos apps Android `apk-baixa/` e `apk-contagem/` (com o painel do Inventário).
- `Ações pendentes.md` (raiz) é o inventário consolidado do que está em aberto em todos esses
  documentos, com severidade e esforço — é o melhor ponto de partida para "o que falta fazer".
- `Claude outputs/Outros Docs/` guarda o que não é documentação narrativa: `requirements.txt`,
  `schema.sql` (script de criação/grants do usuário de aplicação no Oracle) e
  `criar_indice_tcusto_estq_teste.sql` (índice de teste em `TCUSTO_ESTQ`).
- `Claude outputs/feat-plano-modularizar-oracle-server.md` documenta a divisão de 2026-10-27 em `oracle_server.py` (infra) e `main.py` (Gerenciador), o estado real dos dois arquivos e as pendências pós-divisão.
- `.mcp.json` (local, não versionado; ignorado e removido do histórico em 2026-12-07 — ao clonar o repo, crie-o à mão) registra os servidores MCP deste projeto (`oracle`, `playwright`, `context7`, `rea`, `platform-tools`); o servidor do Oracle fica em `C:\oracle-mcp-server`, fora do repositório (ver Comandos).
- `.claude/skills/novo-endpoint/` é a skill com o checklist de como adicionar uma rota GET nova e,
  opcionalmente, expô-la como relatório no frontend.
