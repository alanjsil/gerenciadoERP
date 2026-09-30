# CLAUDE.md

Este arquivo orienta o Claude Code (claude.ai/code) ao trabalhar com o código deste repositório.

## O que é isto

"Gerenciador MAZI" — um dashboard interno de PPCP/MRP que lê dados ao vivo de um ERP Focco3i/Otimiza
rodando em Oracle (schema `FOCCO3I`). É um backend Python único mais um frontend estático em
JS puro; sem etapa de build, sem framework.

## Comandos

Backend (serve a API e o frontend estático juntos):

```bash
python oracle_server.py
```

Sem `requirements.txt` — as dependências são `fastapi`, `uvicorn`, `oracledb` (instalar manualmente
se faltar). Lê as configurações de conexão do Oracle e `SERVER_PORT` do `.env` (ver `load_env()` no
topo de `oracle_server.py`). Roda sem `--reload`; **reinicie o processo depois de editar
`oracle_server.py`** para as mudanças fazerem efeito.

Frontend: arquivos estáticos simples em `public/`, servidos pelo backend em `/` — sem dev server
separado, sem bundler, sem `npm run build`. Edite e recarregue o navegador.

`oracle-mcp-server/` é um projeto Node/TypeScript separado (com `package.json` próprio) — um
servidor MCP somente-leitura que expõe ferramentas de inspeção do schema Oracle (`ping`,
`list_tables`, `describe_table`, `list_indexes`, `run_query` — só SELECT/WITH, escrita é rejeitada):

```bash
cd oracle-mcp-server
npm install
npm run build
node dist/index.js   # ou registrado como servidor MCP "oracle-local", ver .mcp.json
```

Quando estiver registrado como ferramenta MCP na sessão, prefira usá-lo direto (`ping`,
`describe_table`, `run_query`) para checar nome real de tabela/coluna ou testar uma consulta contra
dado de produção, em vez de adivinhar a partir de outras queries em `oracle_server.py`.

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
  fazer uma mudança/refactor em `oracle_server.py`, e de novo com `SNAPSHOT_PHASE=after`
  **depois** — daí dá pra comparar as duas pastas de snapshot e ver se o _formato_ de alguma
  resposta mudou (colunas, chaves do dict). Não é comparação de dado, é comparação de forma.
- **`tests/test_endpoints.py`**: um `test_*` por endpoint GET relevante. `POST
/api/suprimentos/faltas-atualizar` fica de fora de propósito — grava num sistema externo, não é
  seguro disparar automaticamente. Até 2026-09-21, `test_ppcp_posicao_estrutura`,
  `test_ppcp_posicao_itens` e `test_plano_alvo_dados` ficaram marcados `xfail` por uma falha
  pré-existente do próprio banco (centenas de objetos `INVALID` no schema Oracle, na cadeia
  `CLI_AUX_EP_PR` → `FOCCO3I.BR_MAN_ENG_ESTRUTURA` → `FOCCO3I.FOCCO3I_UTIL`); rodar
  `DBMS_UTILITY.COMPILE_SCHEMA` nos schemas `FOCCO3I` e `OTIMIZA` resolveu a cadeia e os três
  voltaram a ser testes normais (sem `xfail`). Se algum desses três voltar a falhar depois de um
  restore/clone de banco, suspeite de objetos `INVALID` de novo antes de investigar o código.

Fora dessa suíte, continue validando mudanças pontuais batendo no endpoint com curl/navegador e,
quando possível, conferindo suposições sobre a forma de uma tabela contra o banco real via o MCP
`oracle-local` antes de escrever uma query nova. Para mudança em `public/js/`, `node --check
<arquivo>.js` pega erro de sintaxe antes de recarregar o navegador. Para investigar vazamento de
conexão/sessão Oracle, o teste real (não só leitura de código) é contar sessões abertas direto no
banco: `SELECT COUNT(*) FROM v$session WHERE UPPER(username) = UPPER('Otimiza')` antes e depois de
forçar erros de propósito.

## Arquitetura

### Backend: um arquivo só, `oracle_server.py`

Um único app FastAPI. Todo acesso ao banco passa por `db_cursor()` (context manager que abre uma
conexão via `get_connection()` e garante o fechamento num `finally` via `_close_db(conn)`, mesmo se
`cursor.execute()` lançar exceção no meio) — cada rota usa `with db_cursor() as (conn, cursor):`.
A única rotina que fecha a conexão manualmente mais cedo (antes do fim do `with`) é
`ppcp_posicao_estrutura`, de propósito, pra liberar a sessão Oracle antes do cálculo de netting em
Python puro; o double-close que acontece no `finally` do `with` logo depois é inofensivo
(`_close_db` engole a exceção). Quase toda rota segue a mesma forma: uma ou mais queries
somente-leitura, datas convertidas pra string, retorno `{"columns": [...], "rows": [...], "count":
n}`.

Coisas importantes que não ficam óbvias lendo um endpoint isolado:

- **`CLI_ITENS_VW`** é uma view Oracle grande, pré-existente, com dado cadastral/de planejamento do
  item (política de estoque, tempo de reposição, tamanho de lote, `PROCEDENCIA` etc.), montada a
  partir de várias tabelas `FOCCO3I.TITENS_*`. Ela pode estar em estado `INVALID` como objeto real
  do banco, então **toda query que referencia ela pelo nome precisa passar por
  `montar_ctes(sql)`** (os nomes antigos `with_cli_itens_vw`/`with_planejamento_vw` são apelidos
  dele), que detecta a referência via regex e prefixa a query com `WITH CLI_ITENS_VW AS (...)` pra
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
  `função_MPS_calculos.md` para o detalhamento completo de como `/api/ppcp/mps` deriva
  Estoque/Ordens/Necessidade/etc. dela — reaproveite essa semântica em vez de rederivar do zero ao
  adicionar um novo relatório de planejamento.
- **Saldo de estoque** sempre vem de `OTIMIZA.MAZ_RET_SLD_ESTQ_FC(empr_id, item_id, tmasc_item_id,
almox_id, flag)`, nunca de leitura direta de tabela.
- **Multi-empresa (`empresa_id`)**: o ERP hospeda várias empresas (1, 3, 5). Toda rota recebe
  `empresa_id: int = 1` como query param com default — o default nunca é de fato usado, porque o
  frontend sempre envia o valor real explicitamente (ver abaixo). Filtre toda query nova por ele.
- **BOM/estrutura** — a explosão de estrutura usada pelos relatórios de posição
  (`/api/ppcp/posicao-estrutura`, `/api/ppcp/posicao-itens`) chama a procedure
  `OTIMIZA.CLI_AUX_EP_PR` (a mesma que o relatório nativo "Consulta Estrutura de Produtos" do ERP
  usa), que povoa a Global Temporary Table `OTIMIZA.CLI_AUX_EP_WK` com a árvore já explodida —
  `_montar_estrutura_via_ep`, ver `migracao-cli-aux-ep-pr-concluida.md` para o histórico completo
  da migração (substituiu uma BFS manual em Python sobre `FOCCO3I.TCAD_EST_ITE`). A procedure já
  filtra sozinha vínculo pai/filho vencido (`DT_FIM` no passado) e expõe `IND_FANTASMA` por
  vínculo — cada nó da árvore é identificado pela dupla `(item_id, tmasc_item_id)`, o que resolve
  automaticamente a máscara de qualquer componente configurável, não só da raiz.
  A janela "Estrutura" (`estrutura_listar`, `/api/estrutura/listar`) **não** usa essa procedure —
  continua lendo `FOCCO3I.TCAD_EST_ITE` direto, de propósito (o objetivo dela é listar/conferir a
  estrutura cadastrada, inclusive vínculo Fantasma, como referência, não nettar necessidade); aliD
  o filtro de vínculo vencido (`t.DT_FIM IS NULL OR t.DT_FIM >= TRUNC(SYSDATE)`) é aplicado
  manualmente na query, mas vínculo Fantasma não é filtrado (é mostrado, rotulado). Em nenhum dos
  dois caminhos o `DT_INI` do vínculo é filtrado — um vínculo com `DT_INI` no futuro (ainda não
  vigente) continua aparecendo; se isso precisar ser filtrado também, é um ajuste ainda não feito.
  `PAI_ID`/`FILHO_ID` em `TCAD_EST_ITE` referenciam `TITENS.ID` (o item base) — não o nível
  itempr/máscara, e o vínculo em si não é específico de máscara (ver o comentário de
  `estrutura_listar`). Itens configuráveis (`TITENS.CONFIGURADO=1`) têm variantes em
  `FOCCO3I.TMASC_ITEM` (`ITEMPR_ID` → `ID`/`MASCARA`); o próprio estoque/ordens em aberto de um item
  configurável varia por máscara (`TMASC_ITEM_ID`), mas a estrutura embaixo dele não.
- **`FOCCO3I.TITENS_PLANEJAMENTO.LLC`** guarda o low-level code oficial do MRP do próprio ERP, por
  `ITEMPR_ID` (1:1, unique constraint) — prefira usar esse valor em vez de recalcular localmente
  uma profundidade de BOM quando um relatório precisar de "LLC".
- **`/api/carga-maquina/ordens`** (bulk: cabeçalho + roteiro completo + componentes por operação de
  toda ordem aberta) é o único endpoint que lê `FOCCO3I.TORDENS_CON` (a FK de uma linha de roteiro
  pras linhas de `TDEMANDAS` que ela consome — todo outro endpoint só lê `TDEMANDAS` achatado no
  nível da ordem) e `TOPERACAO.ORIGEM` (`'I'`/`'T'`, Interno/Terceiro — outros endpoints deixam esse
  campo vazio, hardcoded). Ver `função_carga_máquina.md` antes de tocar nele.

### Frontend: sem framework, módulos "janela"

`public/index.html` carrega `main-logic.js`, `window-manager.js`, depois um script por
`public/js/janelas/*.js`. Cada janela é uma IIFE autocontida atribuída a `window.Janelas.<nome>`,
expondo `{ montar, ativar, desativar }`:

- `montar()` roda uma única vez, na primeira vez que a aba é aberta (liga os listeners do DOM,
  dispara a carga inicial de dado).
- `ativar()`/`desativar()` rodam toda vez que a aba é trocada/deixada.

`window-manager.js` controla a troca de aba (`WindowManager.ativarJanela(nome)`), alterna a
visibilidade de `.janela`, e persiste a última aba aberta em `localStorage`. Janelas: `estoque`,
`ordens`, `estrutura`, `cargamaquina`, `pdvenda`, `pdcompra`, `relatorios`, `config`.

`main-logic.js` expõe estado compartilhado como `window.Mazi`:

- `empresaId()` / `setEmpresaId()` — a empresa selecionada, persistida em `localStorage`
  (`mazi_empresa_id`). **Sempre leia a empresa atual por aqui** (`window.Mazi.empresaId()`,
  normalmente cacheado uma vez por carregamento de módulo numa variável local `EMPRESA_ID`) em vez
  de assumir um default — toda chamada de fetch precisa passar isso como `empresa_id`. Trocar de
  empresa limpa todo o IndexedDB e recarrega a página.
- `fetchComTimeout(url, opcoes)` — wrapper central sobre o `fetch()` nativo, usado por toda chamada
  às APIs locais nos módulos de janela. Cancela a requisição via `AbortController` depois de
  `opcoes.timeoutMs` (default `FETCH_TIMEOUT_MS = 60000`, 60s) e lança um erro claro
  (`erro.isTimeout = true`) em vez de deixar a Promise pendurada indefinidamente se o backend
  travar numa query Oracle longa. Aceita as mesmas opções do `fetch()` nativo.
- Um wrapper de IndexedDB (`dbGet`/`dbPut`/`dbGetAll`/`dbSubstituirStore`/`dbCount`) sobre um banco
  chamado `MaziMRP`, com uma object store por domínio de dado (`estoque`, `estrutura`, `ordens`,
  `pedidosCompra`, `pedidosVenda`, `roteiros`, `ordensVistas`, mais `cargaMaquinaConfig`/
  `cargaMaquinaSnapshot`/`cargaMaquinaCenarios` — ver `função_carga_máquina.md`) — é um cache local
  do que a janela correspondente carregou por último do backend, não é fonte de verdade.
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

### Fluxo de dado

Oracle (schema `FOCCO3I`) → endpoint REST de `oracle_server.py` → `fetch()` do frontend (via
`fetchComTimeout`) → nas janelas de "carga em massa" (Estoque/Ordens/Estrutura/Pedidos), o
resultado também é gravado no IndexedDB e indexado em `window.MaziIndex` pra consulta entre
janelas; nos relatórios sob demanda (a maioria de `relatorios.js`) é renderizado direto, sem cache.

## Outro contexto do repositório

- `função_MPS_calculos.md` documenta as fórmulas de `/api/ppcp/mps` e a semântica de coluna de
  `MAZ_PLANEJAMENTO_PRODUCAO_VW` em detalhe — leia antes de tocar em lógica de planejamento
  adjacente ao MPS.
- `função_carga_máquina.md` documenta o módulo Carga Máquina por completo: a fonte de dado de
  `/api/carga-maquina/ordens`, o motor de agendamento fill-forward (cálculo de calendário, busca de
  vaga por pista de recurso, prioridade EDD por `DT_FINAL`), o loop de ponto-fixo de disponibilidade
  de material, o Gantt (peculiaridades do vis-timeline, setas de precedência/dependência) e
  decisões deliberadas de escopo (sem `CLI_PERFIL_PR`, sem drag-and-drop de reagendamento). Leia
  antes de tocar em `public/js/janelas/cargamaquina.js` ou `/api/carga-maquina/ordens`.
- `migracao-cli-aux-ep-pr-concluida.md` documenta a migração do motor de explosão de estrutura para
  `CLI_AUX_EP_PR`/`CLI_AUX_EP_WK` (ver seção de BOM/estrutura acima) e junta o que antes era
  descrito por três correções pontuais separadas.
- `correcao-estrutura-vinculo-vencido-e-fantasma.md`, `correcao-estoque-zerado-sem-planejamento-em-aberto.md`,
  `correcao-netting-of-nao-gera-demanda-componentes.md` e
  `correcao-posicao-itens-mascaras-raiz-mescladas.md` são os registros das correções pontuais que
  antecederam (e, no caso do primeiro, foram absorvidas por) a migração acima — ver o cabeçalho de
  cada um pra saber o que ainda vale hoje e o que só é histórico.
- `AUDITORIA-*.md` são retratos de auditoria de sessões passadas, não documentos vivos — úteis para
  histórico, mas não trate como estado atual sem conferir no código.
- `.mcp.json` registra os servidores MCP locais deste projeto (`oracle-local`, `playwright`).
