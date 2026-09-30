# Auditoria do projeto — 2026-09-12

> **Revisão de status — 2026-09-30:** Documento quase todo histórico — todos os bugs da seção 1 e o plano da seção 4 seguem corrigidos —, mas continuam abertos a nota lateral do item 1.4 (`abrirModalDemandas` sem guard de token) e todos os seis itens da seção 2.
>
> - 1.1 aritmética com NULL em pedidos de compra — **corrigido**: `oracle_server.py:2896` usa `AND (ip.QTDE - NVL(ip.QTDE_ATENDIDA, 0) - NVL(ip.QTDE_CANC, 0)) > 0`.
> - 1.2 `ordens` nunca regravada no IndexedDB — **corrigido**: `public/js/janelas/ordens.js:121` chama `dbSubstituirStore("ordens", registros)`.
> - 1.3 + plano da seção 4 (`Limpar Tudo` / store `configuracoes` / `ordensVistas`) — **corrigido por completo**: store dedicada criada em `public/js/main-logic.js:146`, migração de `configuracoes` + `deleteObjectStore` em `main-logic.js:162-180`, `ordens.js:68` e `:77` leem/gravam nela; `limparTudo`/`getConfig`/`salvarConfig` não existem mais em `public/js/`. Duas ressalvas de leitura: o banco `MaziMRP` já está na versão **6** (`main-logic.js:137`), não 4 — houve bumps posteriores (Carga Máquina e Plano-Alvo); e `ordensVistas` continua fora da lista `STORES` (`main-logic.js:2`), que é o que a troca de empresa esvazia (`main-logic.js:299-301`), então o objetivo do item 6 da seção 4 ("nenhuma rotina volta a apagá-lo") segue valendo.
> - 1.4 race condition em `abrirModalItemOrigem` — **corrigido**: `itemOrigemToken` em `public/js/janelas/relatorios.js:539`, com as checagens em `:1114`, `:1122` e `:1125`.
> - Nota lateral do 1.4 — `abrirModalDemandas` — **ainda aberto**: `public/js/janelas/relatorios.js:832-843` continua sem nenhum token. E o risco aumentou de forma sutil desde então: `abrirModalPerfilItem` (`relatorios.js:931`) usa os MESMOS elementos (`relatorios-modalDemandasTitulo`/`relatorios-modalDemandasBody`) e tem token próprio (`perfilItemToken`, `relatorios.js:540`) — como `abrirModalDemandas` não participa de nenhum token, uma resposta atrasada dela pode sobrescrever um render novo e correto do Perfil do Item, e vice-versa.
> - Seção 2 (eficiência/duplicação) — **ainda aberta, item por item**: LEFT JOIN até `TORDENS_MOVTO_REF` com desduplicação em Python (`oracle_server.py:3246`, dicts em `:3253-3292`); subquery `MASCARA` buscada e descartada em `/api/ordens-producao/listar` (`oracle_server.py:3138`, desempacotada em `:3174` e ausente do dict de saída) e em `/detalhe` (`:3218`); `mostrarStatus`/`carregarDoBanco` duplicados — agora em **5** módulos, não 4 (`estoque.js:193/201`, `estrutura.js:61/86`, `ordens.js:59/103`, `pdcompra.js:97/105`, `pdvenda.js:98/106`); agrupamento por cabeçalho duplicado em `pedidos_venda_listar` (`oracle_server.py:2751`) e `pedidos_compra_listar` (`:2864`); `garantirDetalheOrdem` (`ordens.js:590`) e `marcarVisto` (`ordens.js:855`) ainda indexando por chaves diferentes; `state.hashAtual` morto em `estoque.js:23`, `pdvenda.js:21` e `pdcompra.js:20`.
> - Seção 3 (estrutura/roteiros sem `dbSubstituirStore`) — **corrigido**: `public/js/janelas/estrutura.js:76` (`roteiros`) e `:100` (`estrutura`).

Varredura pedida pelo usuário após uma sessão grande de mudanças (6 commits, `a5a5564^..f716c17`: migração de Estoque/Ordens/Pedidos de Compra/Pedidos de Venda de upload de XML para carga direta do banco, novo relatório MPS, nova API de saldo de estoque). Executada com múltiplos agentes em paralelo (correção, eficiência/simplificação, cross-file, HTML/CSS) + duas passadas linha-a-linha dedicadas (`relatorios.js` e `oracle_server.py`) + validação manual, incluindo consulta ao Oracle real para confirmar hipóteses com dado de produção em vez de só leitura de código.

## Status: correções da seção 1 e o plano da seção 4 já aplicados

Entre a auditoria e a correção, o usuário fechou (e commitou) a migração de Estrutura/Roteiros para carga do banco mencionada na seção 3, e refatorou `main-logic.js`/`config.js` pra nomes legíveis (o `criarFluxoUpload` citado na seção 4 "fora de escopo" já não existe mais — removido nesse refactor). As referências de linha abaixo (seções 1-4) são as de quando a auditoria foi escrita; o estado real após a correção é o descrito aqui:

- **1.1 (crítico, NULL em pedidos de compra):** corrigido — `oracle_server.py`, `WHERE` agora usa `NVL(ip.QTDE_ATENDIDA,0)` e `NVL(ip.QTDE_CANC,0)`.
- **1.2 (ordens não regrava IndexedDB):** corrigido — `ordens.js` `carregarDoBanco()` agora chama `dbSubstituirStore("ordens", registros)`.
- **1.3 + plano da seção 4 (`Limpar Tudo` / `configuracoes` / `ordensVistas`):** implementado por completo — ver detalhe abaixo.
- **1.4 (race condition no drill-down do MPS):** corrigido — `abrirModalItemOrigem` em `relatorios.js` agora usa o mesmo padrão de token (`itemOrigemToken`) de `buscaToken`/`faturamentoToken`.
- **Seção 3 (estrutura/roteiros sem `dbSubstituirStore`):** corrigido junto com 1.2, já que a migração foi finalizada — `estrutura.js` agora grava `estrutura` e `roteiros` no IndexedDB a cada carga.
- **Seção 2 (eficiência/duplicação):** não mexida nesta rodada — são achados de menor prioridade, sem impacto em dado exibido; ficam registrados para quando o usuário quiser endereçar.
- **Nota lateral do item 1.4 (`abrirModalDemandas` com o mesmo bug):** não corrigida nesta rodada (não fazia parte do pedido).

**Validação real da 1.1** (via `mcp__oracle-local`, pós-correção): a query corrigida agora retorna os 612 itens que antes davam `NULL` na aritmética (confirmado por `SELECT COUNT(*) ... WHERE (nova fórmula) > 0 AND (fórmula antiga) IS NULL` = 612); o exemplo `TPED_COMPRA.ID=495404` seq 1 agora calcula `PENDENTE=2` como esperado.

### O que foi feito para 1.3/seção 4, na prática

- `public/js/main-logic.js`: versão do IndexedDB `MaziMRP` bump 3→4; `onupgradeneeded` agora cria a store `ordensVistas` (keyPath `numOrdem`), migra o conteúdo antigo de `configuracoes` (chave `"ordensVistas"`, um mapa `numOrdem→timestamp`) para um registro por ordem em `ordensVistas`, depois deleta as stores `configuracoes` e `historico` (esta última também morta — nada mais grava nela desde que o upload de XML foi removido). `getConfig`/`salvarConfig`/`limparTudo`/`dbClear` foram removidos de `window.Mazi` (únicos usos eram essa store e o botão). Adicionado `dbGetAll` ao `window.Mazi` (não estava exposto, e `ordens.js` passou a precisar).
- `public/js/janelas/ordens.js`: `obterVistosMap()`/`salvarVistoConfig()` agora leem/gravam direto na store `ordensVistas` (`M.dbGetAll`/`M.dbPut`) em vez de `M.getConfig`/`M.salvarConfig`. Desmarcar uma ordem grava `vistoEm: null` no próprio registro (mais simples que excluir a linha — chave é `numOrdem`, não acumula lixo).
- `public/js/janelas/config.js` + `public/index.html`: removidos a função `limparTudo`, o listener e o bloco `<div class="config-secao-perigo">`/botão "Limpar tudo" inteiros.
- CSS (`.config-secao-perigo`, `.btn-perigo`) não foi removido — os seletores ficaram órfãos mas não têm custo, e estão misturados em regras compartilhadas com `.btn-salvar`/`.btn-secundario`; mexer ali é risco desnecessário pro benefício.

## 1. Bugs de correção confirmados

### 1.1 Pedidos de compra pendentes somem da tela por aritmética com NULL (crítico — dado real perdido)

**Arquivo:** `oracle_server.py:1393`

```sql
AND (ip.QTDE - ip.QTDE_ATENDIDA - ip.QTDE_CANC) > 0
```

`TPEDC_ITEM.QTDE_ATENDIDA` e `QTDE_CANC` são colunas nulas no Oracle real (não `0` por padrão). Em SQL, `x - NULL` é `NULL`, e `NULL > 0` nunca é verdadeiro — então qualquer item de pedido cujo `QTDE_CANC` (ou `QTDE_ATENDIDA`) nunca foi tocado (ainda `NULL`, não `0`) é excluído do resultado mesmo estando 100% pendente.

**Confirmado com dado real** (empresas 1/3/5, via `mcp__oracle-local`):

- `QTDE_CANC IS NULL` em 94.668 das 106.733 linhas de `TPEDC_ITEM` só na empresa 1 (~89%).
- 365 itens na empresa 1 (612 nas 3 empresas) têm saldo pendente genuíno pela fórmula correta `(QTDE - NVL(QTDE_ATENDIDA,0) - NVL(QTDE_CANC,0)) > 0` mas são excluídos pela query atual.
- Exemplo concreto: `TPED_COMPRA.ID=495404` (`COD_PEDC=35568`), item seq 1: `QTDE=2, QTDE_ATENDIDA=0, QTDE_CANC=NULL` — 2 unidades totalmente pendentes, nada recebido ou cancelado — mas invisível em `/api/pedidos-compra/listar`.
- Pior: como `pedidos_compra_listar` só monta o cabeçalho do pedido se pelo menos uma linha sobreviver ao WHERE, **325 pedidos de compra inteiros** (empresas 1/3/5) somem completamente da tela "Pedidos de Compra" apesar de terem saldo aberto real.

**Correção:** `AND (ip.QTDE - NVL(ip.QTDE_ATENDIDA,0) - NVL(ip.QTDE_CANC,0)) > 0`

Regressão introduzida nesta sessão pela troca do parsing de XML (que provavelmente já normalizava célula em branco para `0`) por SQL direto contra colunas nuláveis.

### 1.2 IndexedDB de "ordens" nunca é regravado → indicador da sidebar sempre errado

**Arquivo:** `public/js/janelas/ordens.js:66-89` (`carregarDoBanco`)

`carregarDoBanco()` só chama `window.Mazi.construirIndices("ordens", registros)` (índices em memória) e nunca `window.Mazi.dbSubstituirStore("ordens", registros)` — ao contrário de `estoque.js:200`, `pdvenda.js:110` e `pdcompra.js:114`, que fazem os dois.

**Cenário de falha:** `atualizarBadgesSidebar()` chama `storeTemDados("ordens")`, que faz `count()` na store `"ordens"` do IndexedDB. Como essa store nunca é reescrita, a bolinha ao lado de "Ordens de Produção" no menu lateral não reflete a realidade: fica sempre apagada para um usuário novo (store vazia), ou sempre acesa para quem tinha dado antigo da versão por upload de XML — independente do que o banco realmente tem agora.

### 1.3 "Limpar Tudo" não limpa a store "configuracoes" → `ordensVistas` sobrevive ao reset

**Arquivo:** `public/js/main-logic.js:854` (array `O`) + `public/js/janelas/config.js:23-28` (`limparTudo`)

`marcarVisto()` foi migrado para gravar um mapa `numOrdem → timestamp` na store `"configuracoes"` (`ordens.js:56-64`), mas o array `O` que `limparTudo()` percorre (`main-logic.js:979-989`) lista só `["estoque","estrutura","ordens","pedidosCompra","pedidosVenda","roteiros","historico"]` — sem `"configuracoes"`.

**Cenário de falha:** usuário clica em "Limpar Tudo" (que promete apagar tudo, `config.js:24`), recarrega — as ordens voltam do zero da API, mas qualquer `numOrdem` marcado como visto antes continua marcado, contradizendo a promessa do botão.

> Ver seção 4 — a correção proposta para este item não é "adicionar `configuracoes` na lista", e sim remover o botão e redesenhar onde `ordensVistas` mora, por decisão do usuário.

### 1.4 Race condition no drill-down do MPS (dado de outro item pode aparecer no lugar errado)

**Arquivo:** `public/js/janelas/relatorios.js:585-609` (`abrirModalItemOrigem`)

Função nova desta sessão (duplo-clique nas colunas "Ordens"/"Demandas" do relatório MPS). Sem nenhum guard de concorrência (ao contrário de `buscar()`/`atualizarFaturamento()`, que já usam token — ver auditoria de 2026-09-11, seção 2):

```js
$(tituloId).innerHTML = ...;                 // título setado na hora
$(bodyId).innerHTML = "<p>Carregando...</p>";
$(modalId).classList.add("aberto");
try {
  var res = await fetch(...);                // gap assíncrono
  ...
  $(bodyId).innerHTML = renderListaItemOrigem(data, itemDesc); // sobrescreve sem checar se ainda é a chamada mais recente
} catch (e) { ... }
```

**Cenário de falha:** no relatório MPS, duplo-clique em "Ordens" do item A (abre modal, título "Ordens de Fabricação Abertas — A", dispara fetch), depois duplo-clique rápido em "Demandas" do item B — os dois reaproveitam os mesmos elementos (`ordens-modalInfo`/`ordens-modalBody`/`ordens-modalInfoTitulo`), já que a escolha do modal depende só da procedência do item, não de qual coluna/item foi clicado. Se a resposta de A chegar depois da de B (plausível — ordem de rede não é garantida), o conteúdo de A sobrescreve silenciosamente o de B enquanto o título ainda diz "Demandas do Item — B". Mesmo risco no `catch` (erro de uma chamada velha pode sobrescrever um render novo bem-sucedido).

**Correção:** mesmo padrão de `buscaToken`/`faturamentoToken` — um token incrementado por chamada, checado antes de cada um dos três `innerHTML` depois do `await`.

**Nota lateral (não é desta sessão):** `abrirModalDemandas`/`renderModalDemandas` (`relatorios.js:488-567`, relatório "Ordens em Aberto") tem exatamente a mesma forma de bug, mas não foi tocada nesta sessão (só mudança de aspas) — fica registrado para quando for endereçado.

## 2. Eficiência e duplicação (menor prioridade — sem impacto em dado exibido)

- **`ordens_producao_detalhe`** (`oracle_server.py:1564-1579`): LEFT JOIN em cadeia até `TORDENS_MOVTO_REF` multiplica linha por motivo de refugo; Python já precisa desduplicar via dicts (`roteiro_por_id`/`movtos_por_id`). Ordens com bastante refugo pagam tráfego/parse desnecessário a cada abertura de modal.
- **Subquery de `MASCARA` desperdiçada** em `/api/ordens-producao/listar` e `/detalhe` (`oracle_server.py:1483,1500,1547,1560`): valor buscado mas nunca incluído no dict de saída (só `mascaraId` sai); o front resolve o texto via `MaziIndex.produtosPorCodigoMascara` de qualquer forma.
- **`mostrarStatus`/`carregarDoBanco` copiados quase idênticos** em `estoque.js`, `pdcompra.js`, `pdvenda.js`, `ordens.js` (~35 linhas × 4). Já existe o precedente `window.Mazi.criarFluxoUpload` (main-logic.js) para o fluxo antigo de upload — não foi reaproveitado nem generalizado para o fluxo novo de carga do banco.
- **`pedidos_venda_listar`/`pedidos_compra_listar`** (`oracle_server.py:1217-1334` e `1346-1459`): mesma lógica de agrupamento por cabeçalho + total de itens, duplicada.
- **`garantirDetalheOrdem`/`marcarVisto`** (`ordens.js:509-543` e `772-796`): duplicam a lógica de achar-e-substituir uma ordem em `state.ordens` + `MaziIndex.ordensPorItem`, mas uma indexa por `id` e a outra por `numOrdem` — inconsistência latente entre as duas chaves.
- **`hash`/`state.hashAtual` mortos** em `estoque.js`, `pdvenda.js`, `pdcompra.js`: sempre chamado com `null` desde a migração para carga do banco, nunca lido em lugar nenhum. `ordens.js` já removeu o equivalente por completo; os outros três não foram finalizados.

## 3. Observação: trabalho em andamento não commitado (mesma classe de bug do item 1.2)

No momento desta auditoria, `git status` mostra `oracle_server.py`, `public/index.html` e `public/js/janelas/estrutura.js` com alterações não commitadas — aparentemente uma migração em andamento de "Estrutura" e "Roteiros" do fluxo de upload de XML (`criarFluxoUpload`) para carga direta do banco (`/api/estrutura/listar`, novo `/api/roteiros/listar`), no mesmo padrão dos módulos já revisados.

No estado atual (ainda em edição, pode já ter mudado): o novo `carregarDoBanco()` de `estrutura.js` chama `construirIndices("estrutura", ...)` e `construirIndices("roteiros", ...)` mas, assim como o bug 1.2, **não** chama `dbSubstituirStore` para nenhuma das duas stores — o mesmo gap do indicador de sidebar se repetiria aqui. Como é trabalho em progresso, não está sendo contado como bug confirmado desta rodada, só fica registrado para não escapar quando o commit for fechado.

## 4. Plano: remover "Limpar Tudo" e redesenhar a persistência de `ordensVistas` (decisão do usuário)

**Decisão:** já que toda store alimentada por dado real do banco é (ou deveria ser, ver pré-requisito 1) totalmente reescrita a cada carga via `dbSubstituirStore`, um botão de "limpar tudo" manual deixa de fazer sentido para esse dado — ele nunca fica desatualizado a ponto de precisar de reset manual. Já `ordensVistas` (quais ordens o usuário já revisou) é dado de aplicação de verdade, não "configuração", e precisa sobreviver a qualquer reset — hoje ele mora, por acidente, numa store genérica `"configuracoes"` que não deveria existir, já que nunca guardou nenhuma outra coisa.

### Pré-requisitos (antes de remover o botão)

1. Corrigir o bug 1.2: `ordens.js` → `carregarDoBanco()` chamar `window.Mazi.dbSubstituirStore("ordens", registros)`, igual aos outros três módulos.
2. Ao fechar a migração em andamento (seção 3): garantir que `estrutura.js` chame `dbSubstituirStore("estrutura", produtos)` e `dbSubstituirStore("roteiros", roteiros)` em seus respectivos `carregarDoBanco()`/`carregarRoteirosDoBanco()`. Sem isso, tirar o "Limpar Tudo" remove a única forma de descartar dado velho dessas duas stores caso uma carga fique parcial.
3. `estoque`, `pedidosCompra`, `pedidosVenda` já reescrevem 100% do conteúdo a cada carga — confirmado via `dbSubstituirStore` em `estoque.js:200`, `pdcompra.js:114`, `pdvenda.js:110`. Nenhuma ação necessária aqui.

### Mudanças propostas

1. **Remover o botão "Limpar Tudo"** e sua lógica: `config.js` (`limparTudo()`, listener de `config-btnLimparTudo`, o `confirm(...)`) e `main-logic.js` (função `limparTudo`, e o array `O` em `main-logic.js:854`, que fica sem uso).
2. **Extinguir a store genérica `"configuracoes"`** (keyPath `"chave"`) e as funções `getConfig`/`salvarConfig` (`main-logic.js:968-977`) — hoje usadas exclusivamente pela chave `"ordensVistas"` (único consumidor: `ordens.js:57-63`, confirmado por busca em todo `public/js`).
3. **Criar uma store dedicada `"ordensVistas"`** (keyPath `"numOrdem"`, registro `{numOrdem, vistoEm}`) — dado de primeira classe, com nome próprio, sem nenhuma rotina de limpeza apontando pra ela (já que "Limpar Tudo" deixa de existir).
4. **Migração de schema:** bump da versão do IndexedDB `MaziMRP` (3 → 4). No `onupgradeneeded`: criar a store `"ordensVistas"`; se a store antiga `"configuracoes"` existir e tiver o registro de chave `"ordensVistas"`, ler o mapa `numOrdem → timestamp` e regravar cada par como um registro `{numOrdem, vistoEm: timestamp}` na store nova; em seguida `deleteObjectStore("configuracoes")`.
5. **Atualizar `ordens.js`:**
   - `obterVistosMap()` → `M.dbGetAll("ordensVistas")`, montando o `Map`/objeto `numOrdem → vistoEm` em memória a partir da lista.
   - `salvarVistoConfig(numOrdem, valor)` → `M.dbPut("ordensVistas", {numOrdem: numOrdem, vistoEm: valor})` quando `valor` é truthy, ou `M.dbDelete("ordensVistas", numOrdem)` quando for `null`/`false` (helper `dbDelete` já existe em `main-logic.js:872`, não precisa criar nada novo).
6. **Resultado:** `ordensVistas` passa a ser o único dado do app que sobrevive a qualquer resincronização com o banco — porque nenhuma rotina volta a apagá-lo, e não porque uma exceção foi aberta numa lista de limpeza (que é exatamente o tipo de exceção fácil de esquecer, como o próprio bug 1.3 mostrou).
