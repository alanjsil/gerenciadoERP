# Lições das auditorias e correções (setembro/2026)

Regras que continuam valendo, e o porquê delas, tiradas das auditorias e correções de setembro/outubro de 2026:
conexão e timeout Oracle, concorrência no front, armadilhas de SQL, netting/máscara do MRP e estrutura de produto
(vínculo vencido, item inativo, fantasma).

**Última revisão:** 2026-12-09 — nomes citados conferidos contra `backend/main.py` e `web/gerenciador/js/`; corrigidos caminhos (`public/` → `web/gerenciador/`), a regra do `commit` do Perfil do Item (procedure não é mais usada), a Lista de Faltas (saiu do backend) e a lista de `setInterval`; links atualizados.

## Índice

- [1. Oracle: conexão, transação e timeout](#1-oracle-conexão-transação-e-timeout)
- [2. Frontend: concorrência, estado local e código morto](#2-frontend-concorrência-estado-local-e-código-morto)
- [3. SQL e Oracle: armadilhas que já morderam](#3-sql-e-oracle-armadilhas-que-já-morderam)
- [4. Planejamento (MRP): regras de netting e de máscara](#4-planejamento-mrp-regras-de-netting-e-de-máscara)
- [5. Estrutura de produto: vínculo vencido, item inativo e fantasma](#5-estrutura-de-produto-vínculo-vencido-item-inativo-e-fantasma)
- [6. Método: como investigar sem se enganar](#6-método-como-investigar-sem-se-enganar)
- [7. Onde está o resto](#7-onde-está-o-resto)

Este documento substitui 8 arquivos de auditoria e correção de 09–10/2026
(`AUDITORIA-2026-09-11`, `-09-12`, `-09-14-faturamento…`, `-09-18-leaks-e-timeout-fetch`,
`correcao-estoque-zerado…`, `correcao-estrutura-vinculo-vencido-e-fantasma`,
`correcao-netting-of-nao-gera-demanda-componentes` e `correcao-posicao-itens-mascaras-raiz-mescladas`; nenhum deles está mais no repositório).
Todos os achados daqueles documentos foram examinados e concluídos (corrigidos, decididos ou
descartados). Aqui ficam só as **regras que continuam valendo e o porquê delas**, sem número de linha e
sem status antigo. O texto original de cada um está no histórico do git, se algum dia for preciso.

Para o estado atual do código, o [`CLAUDE.md`](../CLAUDE.md) e o próprio código mandam; este documento explica as
razões por trás de decisões que não são óbvias lendo um trecho isolado.

> **Nota (2026-10-27):** o antigo `oracle_server.py` foi dividido. Infraestrutura (pool,
> `get_connection`/`db_cursor`/`_close_db`, logs, `rota_api`, `/api/health`) fica em `oracle_server.py`;
> **todas as rotas, consultas, CTEs, constantes de faturamento e helpers de estrutura/netting ficam em
> `main.py`**. Onde o texto original dizia "`oracle_server.py`" para regra de negócio, leia `main.py`.
> Desde 2026-12-07, `main.py` fica em [`backend/main.py`](../backend/main.py) (`oracle_server.py` continua na raiz) e o
> front do desktop, antes em `public/`, fica em `web/gerenciador/`.

---

## 1. Oracle: conexão, transação e timeout

- **Toda conexão volta ao pool num `finally`.** Todo acesso passa por `db_cursor()`, que devolve a
  conexão mesmo se `cursor.execute()` lançar exceção. Antes, 19 endpoints fechavam a conexão só no
  caminho de sucesso, e cada erro (SQL malformado, bind errado, `ORA-xxxx`, view `INVALID`) deixava uma
  sessão aberta, até estourar `SESSIONS`/`PROCESSES` e derrubar todos os endpoints. **Rota nova usa
  `with db_cursor() as (conn, cursor):`, nunca `get_connection()` solto.** (`db_cursor`/`_close_db` moram
  em `oracle_server.py`; as rotas, em `main.py`.)
- **Como testar vazamento de verdade.** Não basta ler o código: force erros de propósito (data
  inválida, tabela inexistente) e conte as sessões do usuário do app em `v$session` antes e depois. Com
  o pool, o baseline **não é 0**, é o mínimo do pool; o sinal de vazamento é a contagem **crescer e não
  voltar** depois de uma rajada de erros.
- **`commit` depois de ler a GTT, nunca antes.** Procedure que grava em tabela permanente (era o caso de
  `CLI_PERFIL_PR`, que inseria em `OTM_MENSAGEM`; desde 2026-11-08 `/api/perfil-item/listar` e
  `/api/perfil-item/detalhe` leem direto do FOCCO3I pelas CTEs `PRF_*`, sem procedure, GTT nem `conn.commit()` —
  ver [plano-remover-dependencia-otimiza.md](plano-remover-dependencia-otimiza.md), Fase 4; a regra vale para
  qualquer procedure+GTT nova) perde o que gravou se a conexão for devolvida sem
  `commit` (rollback implícito). Mas as GTTs do app são `ON COMMIT PRESERVE ROWS`; se fossem
  `DELETE ROWS`, commitar antes do `fetchall` apagaria os dados antes de lê-los. Por isso o `commit` vem
  depois de o resultado já estar em memória Python.
- **Rota síncrona (`def`), não `async def`.** O driver `oracledb` é síncrono; dentro de `async def`
  uma query lenta congela o event loop inteiro, inclusive estáticos e outros usuários, e o pool nunca
  tem mais de uma conexão em uso. Detalhes e histórico em [feat-plano-estabilidade-servidor-24x7.md](feat-plano-estabilidade-servidor-24x7.md).
- **Timeouts em tudo que sai do processo.** Chamada ao Oracle tem `call_timeout` em toda conexão;
  chamada HTTP externa tinha `urlopen(..., timeout=15)` (as 3 chamadas da Lista de Faltas, `FALTAS_API_URL`;
  em 2026-12-09 a Lista de Faltas não existe mais no backend e não há `urlopen` em `backend/main.py` — a regra
  vale para qualquer chamada externa nova); no navegador, toda chamada à
  API local passa por `window.Mazi.fetchComTimeout` (`AbortController`, `FETCH_TIMEOUT_MS` = 60 s por padrão, ajustável por
  chamada com `opcoes.timeoutMs`). `fetch()` cru em módulo de janela não deve existir; arquivo novo já
  nasce usando o wrapper. 60 s cobre os relatórios mais pesados (`carga-maquina/ordens`,
  `ppcp/posicao-estrutura`) sem parecer travado.

## 2. Frontend: concorrência, estado local e código morto

- **Handler assíncrono que escreve num elemento compartilhado precisa de token.** O padrão é um
  contador de módulo incrementado a cada chamada e checado depois de cada `await` antes de tocar no
  DOM; resposta de chamada velha é descartada, inclusive no `catch`. Sem isso, duplo clique rápido ou
  duas buscas seguidas deixam a tela mostrando dado que não corresponde ao que está selecionado, **sem
  nenhum erro**. Já usam: `buscar` (`buscaToken`), `atualizarFaturamento` (`faturamentoToken`),
  `abrirModalItemOrigem` (`itemOrigemToken`) e o modal compartilhado de Demandas da Ordem + Perfil do
  Item (`modalDemandasToken`), todos em [`web/gerenciador/js/janelas/relatorios.js`](../web/gerenciador/js/janelas/relatorios.js). **Regra: modal que reaproveita os mesmos elementos usa um token único
  compartilhado entre todos os seus consumidores**; token por função não basta, porque uma resposta
  atrasada de uma sobrescreve o render novo da outra.
- **Memory leak: nada encontrado, e o que foi verificado.** Na auditoria, o único `setInterval` era o `autoRefresh` do
  `window-manager.js` (criado uma vez em `iniciarShell`, nunca recriado). Em 2026-12-09 o desktop tem três, todos
  criados uma vez só: `autoRefresh` e `atualizarDataDadosErp`, ambos em `iniciarShell`, e o relógio dos chips de
  sessão em `login-focco.js` (protegido por `if (!timerChips)`); todo debounce faz
  `clearTimeout` antes de reatribuir; `Chart.js` e `vis.Timeline` chamam `.destroy()` antes de recriar;
  `window-manager.js` garante que `montar()` roda uma vez por janela (listeners não se acumulam ao trocar
  de aba); caches (`MaziIndex`) vivem só enquanto o dado carregado vive; os módulos não guardam elementos
  de DOM em closure (usam `$(id)` sob demanda). Ao revisar de novo, comece por essa lista.
- **Store do IndexedDB alimentada pelo banco é reescrita inteira a cada carga** (`dbSubstituirStore`).
  Faltar essa chamada num módulo faz o indicador da sidebar (`storeTemDados`, que conta a store) ficar
  sempre apagado ou sempre aceso, independente do que o banco tem. Todos os módulos de carga fazem isso
  hoje; ao criar um novo, faça também.

- **Código morto: confirme por busca no repositório inteiro, e não só funções.** A varredura inicial
  checou apenas funções sem chamada e deixou passar constantes e variáveis soltas no topo de módulo
  (`CHAVE_MRP`, `PADRAO_MRP`, `depositosDisponiveis`), que só apareceram quando alguém perguntou. A mesma
  busca vale para todo `var`/`const` de nível de módulo.
- **O que foi avaliado e decidido deixar como está** (para não reabrir à toa): o `LEFT JOIN` em cadeia
  até `TORDENS_MOVTO_REF` no detalhe de uma ordem (consulta de uma ordem só; o Python desduplica de
  propósito); `mostrarStatus`/`carregarDoBanco` repetidos em 5 módulos (IDs de DOM diferentes; refatorar
  tem mais risco que ganho); agrupamento por cabeçalho repetido em pedidos de venda e de compra (mesmo
  critério). Foram feitas as limpezas triviais: subquery `MASCARA` buscada e descartada, `hashAtual`
  morto, parâmetro morto de `_nettar_estrutura`. Não existe `NUM_ORDEM` repetido entre ordens abertas da
  mesma empresa, então `id` × `numOrdem` não conflita.
- **Código órfão de exploração.** O backend teve endpoints de explorar schema (`/api/tables`,
  `/api/data/{name}`…) sem nenhum chamador e sem whitelist de tabela; foram removidos. Endpoint que
  aceita nome de tabela vindo do cliente exige whitelist real.

## 3. SQL e Oracle: armadilhas que já morderam

- **Aritmética com NULL some com linhas, silenciosamente.** `TPEDC_ITEM.QTDE_ATENDIDA` e `QTDE_CANC`
  são nulas (~89% das linhas), e `QTDE - NULL` é `NULL`, e `NULL > 0` nunca é verdadeiro. A query de
  pedidos de compra pendentes excluía 365 itens (612 nas 3 empresas) e fazia **325 pedidos inteiros**
  desaparecerem da tela (a regra segue aplicada nas queries de pedidos de compra do `main.py`). A forma correta é `(QTDE - NVL(QTDE_ATENDIDA,0) - NVL(QTDE_CANC,0)) > 0`.
  A regressão veio ao trocar o parsing de XML (que provavelmente já normalizava célula vazia para 0) por
  SQL direto sobre colunas anuláveis. **Ao migrar de uma fonte para outra, reconfira todo campo que a
  fonte antiga normalizava.**
- **Não derive o estoque de uma query que parte de `MAZ_PLANEJAMENTO_PRODUCAO_VW`.** Essa view só tem
  linha para item com alguma posição em aberto (ORD, PDC, PDV, DEM, PV ou NFS_MED3M). Um `JOIN` a partir
  dela faz o item parado sumir do resultado inteiro, inclusive o estoque, e o cálculo cai no default 0
  (componentes com 58 unidades em estoque apareciam com 0). Estoque e OF/OC têm fontes diferentes:
  **estoque vem de consulta dirigida pela lista de itens (`CLI_ITENS_VW`, com `LEFT JOIN` nas
  máscaras)**, OF/OC de outra consulta sobre a view, e os dois se juntam em Python por item. Para item
  configurável, soma-se o saldo de **todas** as máscaras cadastradas, não só as que aparecem na view. Hoje
  o saldo vem das CTEs `SLD_ESTQ*` (ver [`CLAUDE.md`](../CLAUDE.md)), mas o princípio de não amarrar o estoque à view de
  planejamento continua.
- **Faturamento: valor contábil, não valor líquido do produto.** O oficial do ERP é
  `TITENS_NFS.VLR_CONTABIL` (= produto líquido + IPI + frete, mais seguro/despesas acessórias/ICMS-ST
  quando existirem; ICMS já vem embutido no produto). O dashboard somava `VLR_LIQ` e mostrava R$ 390,5k
  contra R$ 405,4k oficiais para setembro/2026 (as duas fontes tinham as mesmas 127 linhas: a diferença
  era só o campo somado). Hoje, em `main.py`: `FATURAMENTO_TOTAL_SQL` (`VLR_CONTABIL`) no total mensal;
  `FATURAMENTO_VALOR_SQL` (produto líquido) continua nos rankings por produto/máscara/detalhado, porque
  rankear por receita de produto faz mais sentido que por valor com frete/IPI; e
  `/api/fiscal/faturamento-resumo-mes` decompunha produtos + IPI + frete + outras despesas = total (4
  cards + rodapé na tela). **Em 2026-12-14 o resumo do mês, o gráfico dos 12 meses e as duas rotas
  (`/faturamento-mensal` e `/faturamento-resumo-mes`) foram removidos**; `FATURAMENTO_FRETE_SQL`,
  `FATURAMENTO_OUTRAS_DESPESAS_SQL` e `FATURAMENTO_IMPOSTO_SQL` foram apagadas do `main.py` (ficaram sem uso). A regra do `VLR_CONTABIL` vale para
  quem voltar a somar o total. A senha `X-Senha-Faturamento` continua exigida por outras rotas e está
  **hardcoded em `main.py`** (`SENHA_FATURAMENTO_MENSAL`; o Controle de Ordens tem `CONTROLE_ORDENS_SENHAS`, também no
  código) — não cite nem copie esses valores em documento. **Metodologia:** quando um número não bate com o oficial, primeiro compare as
  linhas (se forem as mesmas, o problema é o campo, não o filtro) e reconcilie item a item.

## 4. Planejamento (MRP): regras de netting e de máscara

- **OF aberta do item pai não elimina a demanda dos componentes.** A necessidade que desce para os
  filhos é `max(0, necessidade − estoque − OC)`, **sem subtrair a OF**, porque a OF ainda vai consumir
  os componentes para existir. Estoque é unidade pronta e OC é unidade comprada que chega pronta; OF é
  produção ainda não executada. O **saldo exibido do próprio item** continua `estoque + OF + OC −
necessidade` (uma OF aberta é motivo válido para não abrir uma ordem nova daquele item). Exemplo real:
  `MAP55/21 DUPLA`, máscara `220V#INT`, quantidade 8, estoque 3 e OF 5: a fórmula antiga repassava 0 aos
  componentes e os escondia; a correta repassa 5 e eles passam a aparecer em Atenção ou Crítico quando
  não há material. Vale para `/api/ppcp/posicao-estrutura` e `/api/ppcp/posicao-itens`.
- **A posição é uma simulação do que se quer produzir agora.** O relatório de posição por estrutura
  **não** considera demandas `DEM` (demanda de componente já gerada por outra ordem aberta); só soma
  `ORD` (OF) e `PDC` (OC). Cruzar com `DEM` seria uma mudança separada.
- **Uma linha por máscara pedida na raiz.** Pedir o mesmo código com máscaras diferentes (ex.:
  `DEHM32T` 500MM e 600MM) gera uma linha para cada, com estoque/OF/OC da própria máscara, em vez de
  colapsar numa linha com a posição da última máscara processada. Hoje isso sai naturalmente porque cada
  **nó** é a dupla `(item_id, tmasc_item_id)`.
- **Componentes se consolidam por `(COD_ITEM, TMASC_ITEM_ID)`.** `TCAD_EST_ITE` guarda o item base
  (`PAI_ID`/`FILHO_ID` são `TITENS.ID`), não a máscara do componente; quem resolve a máscara certa em
  cada nível é a procedure `CLI_AUX_EP_PR`. Componente **não configurável** tem `tmasc_item_id` nulo e
  cai num grupo por código puro. Qualquer texto que diga "componentes consolidados só por código" está
  desatualizado.

## 5. Estrutura de produto: vínculo vencido, item inativo e fantasma

- **Vínculo vencido não entra.** `TCAD_EST_ITE` tem `DT_INI`/`DT_FIM`. Filtra-se
  `(t.DT_FIM IS NULL OR t.DT_FIM >= TRUNC(SYSDATE))` nas consultas que leem a tabela direto
  (`estrutura_listar`, tanto a principal quanto o `EXISTS` das máscaras, `estrutura_itens_sugestao` e
  `_carregar_regras_configuracao`, que filtra também o `DT_FIM` da regra) — todas no `main.py`. **Sem data fixa no código**: o `TRUNC(SYSDATE)` é do banco, e um vínculo
  que vence amanhã sai sozinho. Na explosão do MRP quem filtra é a procedure. O caso que mostrou o
  problema: `30.010.2518` (BASE SUPERIOR MAP55/21) aparecia como componente com o vínculo já vencido.
- **`DT_INI` não é filtrado, por decisão.** Um vínculo com início no futuro continua aparecendo.
- **Item inativo não aparece na janela Estrutura.** Exige-se pai **e** filho ativos:
  `ITEM_SIT = 1 AND ITEMPR_ID_SIT = 1` (equivale a `TITENS.SIT = 1` e `TITENS_EMPR.SIT = 1`), a mesma
  regra de `/api/ppcp/dados-planejamento`; a query de máscaras exige `i.SIT = 1 AND ie.SIT = 1`. O filtro
  é por consulta: a CTE `CLI_ITENS_VW` continua sem ele, de propósito, porque mexer nela afetaria quase
  todas as rotas. A explosão pela procedure não foi verificada quanto a item inativo.
- **Fantasma é atributo do vínculo, em `TCAD_EST_ITE.TP_ESTRUTURA = 'F'`, e não do item.** O mesmo filho
  pode ser fantasma sob um pai e normal sob outro: `30.010.1816` é `'F'` sob `40.020.1955` (fantasma),
  `'N'` sob `30.010.2773` e `'I'` sob `MAP55`, e o flag do item (`TITENS_PLANEJAMENTO.FANTASMA`) é 0. A
  procedure devolve esse mesmo conceito, por vínculo, em `IND_FANTASMA`, e é por ele que a explosão do
  MRP descarta o ramo (nem o item fantasma nem nada abaixo dele, por aquele vínculo, entra no netting).
  A janela Estrutura devolve `fantasma` por componente e exibe o badge no desktop, no mobile e no CSV.
  Na empresa 1, 152 dos 10.591 vínculos vigentes são fantasma (~1,4%).
- **Componente condicionado à máscara (2026-10-22).** "A estrutura não varia por máscara" estava
  errado: um vínculo pode ter regra de configuração em `FOCCO3I.TEST_CONF_VAR` (+ `TVARS_EST_CONF`,
  comparada com `TCONFIG_ITENS` da máscara). Sintoma: o 30.010.2032 aparecia em todas as variantes
  da MP60MAXX, mas só vai nas com giro (está sob o 30.010.2108, que só entra com CANHAO = "CANHAO COM
  GIRO"). A janela Estrutura lia `TCAD_EST_ITE` cru e replicava a mesma lista por máscara; agora
  aplica a regra (E/OU em `ORDEM_EXEC`, quantidade da primeira regra que casou). Conferido contra
  `FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM` em todas as máscaras ativas: 0 diferença. Em homologação,
  348 regras vigentes em 297 vínculos de 63 pais. O MRP (`CLI_AUX_EP_PR`) nunca teve o problema.
  Para conferir um caso, a fonte da verdade é a função do ERP:
  `TABLE(CAST(FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM(itempr_id, masc_id, SYSDATE, 1, 'S') AS FOCCO3I.TP_DB_TAB_FILHOS))`.
- **Cuidado com a coincidência de letra.** `tipoItem === 'F'` é **Fabricado** (tipo do item);
  `TP_ESTRUTURA = 'F'` é **Fantasma** (tipo do vínculo). `30.010.1816` é as duas coisas ao mesmo tempo.
- **A lição do erro do `'Fant'`.** Durante um tempo o código e a documentação comparavam
  `TP_ESTRUTURA` com a string `'Fant'`. O valor real é `'F'`, então a comparação nunca casava e o badge
  vivia vazio; a investigação seguinte concluiu, errado, que a coluna era "outra coisa" e removeu o
  campo. **Quando um filtro ou badge "nunca funciona", confira o valor literal gravado no banco antes de
  concluir que a coluna está errada.**

## 6. Método: como investigar sem se enganar

- **Valide contra o dado real, não só contra a leitura do código.** Hipótese de dado (NULL em coluna,
  item que some, valor de coluna) se confirma com uma consulta: as contagens de pedidos de compra, o
  `VLR_CONTABIL` item a item e o `TP_ESTRUTURA` de um filho em todos os pais saíram de consulta ao banco.
- **Prefira a prova por contagem antes/depois.** Sessões em `v$session`, linhas retornadas por uma query
  corrigida contra a antiga (`612 → 0 NULLs`), diferença agregada de faturamento igual a zero.
- **Número de linha em documento envelhece em dias.** Por isso este documento não cita linhas. Ao
  documentar uma correção, escreva o nome da função e a regra, não a posição.
- **Nem tudo que a auditoria lista é pendência.** Item de higiene sem impacto em dado exibido deve ser
  avaliado pelo custo/benefício e, se não compensar, encerrado de forma explícita, em vez de ficar
  eternamente "aberto".

## 7. Onde está o resto

- Estado do código, arquitetura e regras de rota: [`CLAUDE.md`](../CLAUDE.md).
- Migração da explosão de estrutura para `CLI_AUX_EP_PR`: [feat-migracao-cli-aux-ep-pr-concluida.md](feat-migracao-cli-aux-ep-pr-concluida.md).
- Estabilidade do servidor (rotas `def`, pool, health, serviço Windows): [feat-plano-estabilidade-servidor-24x7.md](feat-plano-estabilidade-servidor-24x7.md).
- Plano de ler só o `FOCCO3I`: [plano-remover-dependencia-otimiza.md](plano-remover-dependencia-otimiza.md).
- Divisão do backend em `oracle_server.py` + `main.py`: [feat-plano-modularizar-oracle-server.md](feat-plano-modularizar-oracle-server.md).
- Fórmulas do MPS: [função-MPS-calculos.md](função-MPS-calculos.md); Carga Máquina: [função-carga-máquina.md](função-carga-máquina.md); relatório
  financeiro: [funcao-relatorio-financeiro-posicao-estrutura.md](funcao-relatorio-financeiro-posicao-estrutura.md).
- O que ainda está em aberto: [Ações pendentes](<../Ações pendentes.md>).
