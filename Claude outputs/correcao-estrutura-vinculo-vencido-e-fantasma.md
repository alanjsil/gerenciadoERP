# Correção: explosão de estrutura trazia vínculo vencido e vínculo "Fantasma"

> **Verificado em 2026-09-30:** parcialmente histórico — o filtro que estava em `_montar_adjacencia_estrutura` foi absorvido pela migração para `CLI_AUX_EP_PR` (essa função não existe mais); o filtro de `DT_FIM` em `estrutura_listar` e o vínculo Fantasma exibido (não filtrado) nessa janela continuam valendo. Pendência de `ITEM_SIT` segue aberta — ver nota no final.

> **Atualização de 2026-10-01:** (1) a pendência de `ITEM_SIT` **foi resolvida** — `estrutura_listar` passou a filtrar item inativo (pai e filho), ver "Atualização de 2026-10-01" no final; (2) `DT_INI` ficou **decidido: não filtrar**; (3) o valor `'Fant'` citado nas seções 2 e na nota de 2026-09-30 **estava errado: o valor real é `'F'`**; a janela Estrutura voltou a exibir o fantasma em 2026-10-02 (ver "Atualização de 2026-10-01" no final).

**Data:** 16/09/2026
**Arquivo (na época):** `oracle_server.py` (`_montar_adjacencia_estrutura`, usada por
`/api/ppcp/posicao-estrutura` e `/api/ppcp/posicao-itens`; e `estrutura_listar`, usada por
`/api/estrutura/listar`, janela "Estrutura"), repo "Gerenciador MAZI"
(`C:\Users\pcp2\Downloads\OC`)

> **Status atual 2026/09/18:** este documento junta duas correções que eram registradas
> separadamente (`correcao-estrutura-ignora-vinculo-vencido.md` e
> `correcao-estrutura-exclui-vinculo-fantasma.md`, ambos removidos). A causa raiz comum dos dois
> problemas — o BOM cru (`FOCCO3I.TCAD_EST_ITE`) sendo explodido "na mão" em Python
> (`_montar_adjacencia_estrutura`) — foi substituída no dia seguinte (17/09/2026) pela migração
> para a procedure `OTIMIZA.CLI_AUX_EP_PR`, documentada em
> `migracao-cli-aux-ep-pr-concluida.md`. Ver "O que vale hoje" no final deste documento.

Ainda na explosão de `MAP55/21 DUPLA`, dois problemas foram relatados e corrigidos no mesmo dia.

## 1. Vínculo pai/filho já vencido (`DT_FIM` no passado)

### Problema relatado

O item `30.010.2518` ("BASE SUPERIOR MAP55/21") aparecia listado como componente, mas o vínculo
dele em `FOCCO3I.TCAD_EST_ITE` já tem `DT_FIM` no passado — ou seja, não deveria mais ser
considerado parte da estrutura atual do pai.

### Causa raiz

Já era uma lacuna conhecida e documentada no próprio `CLAUDE.md` do projeto: _"`TCAD_EST_ITE` rows
carry `DT_INI`/`DT_FIM` validity dates but none of the existing structure queries filter by them"_.
Confirmado no código: nenhuma das consultas que liam `FOCCO3I.TCAD_EST_ITE` filtrava por essas
colunas, então todo vínculo que já existiu era trazido, vencido ou não.

### Correção aplicada

Adicionada a condição `AND (t.DT_FIM IS NULL OR t.DT_FIM >= TRUNC(SYSDATE))` nas 3 consultas que
liam `TCAD_EST_ITE`, deixando as duas janelas que dependem da estrutura consistentes entre si:

- `_montar_adjacencia_estrutura` (explosão usada por `/api/ppcp/posicao-estrutura` e
  `/api/ppcp/posicao-itens`).
- `estrutura_listar` (`/api/estrutura/listar`, janela "Estrutura"): tanto na consulta principal
  que lista os componentes quanto na sub-consulta `EXISTS` que decide se um item configurável tem
  alguma estrutura cadastrada (pra replicar a lista por máscara).

De propósito **sem hardcode de data** — a condição usa `TRUNC(SYSDATE)` calculado no próprio banco
a cada consulta, então um vínculo que vencer amanhã, mês que vem, etc., sai da explosão sozinho,
sem precisar de nova alteração de código. Vínculos com `DT_FIM` nulo (sem data de fim definida)
continuam valendo normalmente.

Não foi alterado (e não foi verificado) o `DT_INI` — o pedido foi especificamente sobre vínculo já
vencido (`DT_FIM` no passado). Um vínculo com `DT_INI` no futuro (ainda não vigente) continuava
sendo trazido normalmente nessa correção.

## 2. Vínculo "Fantasma"

### Problema relatado

Dentro do componente `40.020.1955` ("KIT MANGUEIRAS MAP 55 DUPLA"), o item `30.010.1816`
("CONJUNTO MANGUEIRA 600MM MAP55") aparecia gerando necessidade normalmente, mas ele é um item
**Fantasma** dentro dessa estrutura específica — deveria servir só de referência (mostrar que ele
existe dentro do `40.020.1955`), sem gerar nenhuma demanda, nem dele nem dos componentes dele.

Detalhe importante levantado pelo usuário: o **mesmo item** `30.010.1816` é Fantasma quando usado
dentro de `40.020.1955`, mas é item **normal** (gera demanda) quando usado dentro de outro pai,
`30.010.2773`. Ou seja, "Fantasma" não é um atributo do item — é um atributo do **vínculo**
pai/filho específico.

### Causa raiz / investigação

Confirmado no schema: "Fantasma" **não** é a mesma coisa que o status Normal/Inativo do item
(`FOCCO3I.TITENS.SIT`), nem o flag `FOCCO3I.TITENS_PLANEJAMENTO.FANTASMA` (esse é global por item,
exposto em `CLI_ITENS_VW.FANTASMA` — não é o que o usuário estava descrevendo). O atributo correto
é `FOCCO3I.TCAD_EST_ITE.TP_ESTRUTURA`, uma coluna da própria linha de vínculo pai→filho, com o
valor literal `'Fant'` quando aquele vínculo específico é fantasma _(correção posterior: o valor real é `'F'`)_. Isso bate exatamente com o
comportamento relatado: o mesmo `FILHO_ID` pode ter uma linha com `TP_ESTRUTURA = 'Fant'` sob um
`PAI_ID` e outra linha normal (`TP_ESTRUTURA` diferente/nulo) sob outro `PAI_ID`.

Essa coluna já era conhecida e tratada pela janela "Estrutura": `estrutura_listar` já selecionava
`t.TP_ESTRUTURA`, contava `totalFant` por produto, e `public/js/janelas/estrutura.js` já rotulava
`tipoEstrutura === "Fant"` como "Fantasma" na tela — mas só ali. A explosão usada pelo cálculo de
posição (`_montar_adjacencia_estrutura`) nunca selecionava nem filtrava por essa coluna, então um
vínculo fantasma era tratado como componente normal e recebia/repassava necessidade.

### Correção aplicada

Adicionada a condição `AND (t.TP_ESTRUTURA IS NULL OR t.TP_ESTRUTURA <> 'Fant')` na consulta de
`_montar_adjacencia_estrutura`, junto com o filtro de vínculo vencido da seção 1. Um vínculo
fantasma passou a ser descartado da mesma forma que um vínculo vencido: a BFS não desce por ele,
então nem o item fantasma nem nada abaixo dele (o ramo inteiro daquele vínculo específico) entrava
na árvore usada para calcular Necessidade/Estoque/Saldo.

Como o filtro atuava no **vínculo** (linha de `TCAD_EST_ITE`), não no item, o comportamento
diferenciado por pai era preservado automaticamente: `30.010.1816` continuava sendo ignorado só
quando alcançado via o vínculo fantasma (ex.: sob `40.020.1955`); se o mesmo item fosse alcançado
em outro ramo da mesma árvore por um vínculo normal (ex.: sob `30.010.2773`), ele participava do
cálculo normalmente por esse outro caminho.

### O que NÃO foi alterado (nas duas correções)

A janela "Estrutura" (`estrutura_listar` / `estrutura.js`) continuou exibindo o item fantasma
normalmente, com o rótulo "Fantasma" — as duas correções desta página eram só no cálculo de
posição/necessidade (o pedido foi para excluir do cálculo, mantendo a visão de referência intacta
na janela "Estrutura", que só ganhou o filtro de `DT_FIM`, não o de Fantasma).

### Pendente identificado na época (resolvido em 2026-10-01 — ver "Atualização de 2026-10-01" no final)

Investigar a coluna de status Normal/Inativo (`FOCCO3I.TITENS.SIT`, exposta como `ITEM_SIT` em
`CLI_ITENS_VW`) — usuário confirmou que itens Inativos não apareciam mais (efeito colateral da
correção de vínculo vencido, ou já filtrados em algum outro ponto), mas isso não chegou a ser
verificado/documentado formalmente como uma correção própria.

## O que vale hoje (pós-migração de 17/09/2026)

No dia seguinte a estas duas correções, o motor de explosão usado por `/api/ppcp/posicao-estrutura`
e `/api/ppcp/posicao-itens` foi trocado: `_montar_adjacencia_estrutura` (que continha as duas
condições `WHERE` acima) foi **removida** e substituída por `_montar_estrutura_via_ep`, que chama a
procedure `OTIMIZA.CLI_AUX_EP_PR` — a mesma que o relatório nativo do ERP usa. Ver
`migracao-cli-aux-ep-pr-concluida.md` para o detalhe completo. Na prática:

- **Vínculo vencido:** a procedure já filtra sozinha (não aparece em `CLI_AUX_EP_WK`) — a condição
  de `DT_FIM` não precisou ser repetida nessa consulta.
- **Vínculo Fantasma:** vem pronto em `IND_FANTASMA`, por vínculo (confirmado o mesmo
  comportamento por-pai descrito acima) — o código que exclui a subárvore fantasma do cálculo
  continua igual, só trocou a fonte do flag.

**`estrutura_listar` (janela "Estrutura") não foi afetada por essa migração** — continua lendo
`TCAD_EST_ITE` direto, de propósito, e continua com o filtro de `DT_FIM` desta seção 1 (a condição
de `TP_ESTRUTURA <> 'Fant'` da seção 2 nunca foi aplicada ali, propositalmente — essa janela mostra
o vínculo fantasma como referência).

## Nota da verificação (2026-09-30)

Conferido em [`../oracle_server.py`](../oracle_server.py) e em
[`migracao-cli-aux-ep-pr-concluida.md`](migracao-cli-aux-ep-pr-concluida.md):

- `_montar_adjacencia_estrutura` **não existe mais** no arquivo (zero ocorrências) — confirma a
  seção "O que vale hoje". A explosão é feita por `_montar_estrutura_via_ep` (~linha 663).
- **Fantasma:** `_montar_estrutura_via_ep` seleciona `w.IND_FANTASMA` de `CLI_AUX_EP_WK` (~linha 670) e, quando o flag está ligado, faz `continue` **antes** de criar a aresta (~linhas 684-692) —
  nem o item fantasma nem o ramo abaixo dele (por aquele vínculo) entram na adjacência, logo ficam
  fora do netting. Comportamento da seção 2 preservado, só a fonte do flag mudou.
- **`estrutura_listar` / `/api/estrutura/listar`** (~linhas 1989-2102): continua lendo
  `FOCCO3I.TCAD_EST_ITE` direto, com `AND (t.DT_FIM IS NULL OR t.DT_FIM >= TRUNC(SYSDATE))` nas
  **duas** consultas — a principal (~linha 2025) e o `EXISTS` que decide quais máscaras replicar
  (~linha 2038). `t.TP_ESTRUTURA` continua só selecionado e contado (`totalFant`, ~linha 2083),
  nunca filtrado; o rótulo "Fantasma" continua em `public/js/janelas/estrutura.js`. Confere.
- **`DT_INI` continua sem filtro** em qualquer caminho de estrutura (nenhuma consulta de
  `TCAD_EST_ITE` referencia `DT_INI`). Um vínculo com `DT_INI` no futuro segue aparecendo, como esta
  página já registrava e como o `CLAUDE.md` afirma.
- **Pendência da época ainda aberta (`ITEM_SIT`):** a CTE `CLI_ITENS_VW` (~linhas 345-435, condição final `ie.EMPR_ID in (1,3,5)` na linha 434) **não**
  filtra `i.SIT`, e nenhuma consulta de estrutura/posição filtra `ITEM_SIT` ou `ITEMPR_ID_SIT`. Ou
  seja, item Inativo continua podendo aparecer tanto na janela "Estrutura" quanto na explosão — a
  suspeita registrada aqui ("itens Inativos não apareciam mais") não se confirma no código; se eles
  não aparecem, é por efeito de `DT_FIM`/da procedure, não por filtro de status.
- **Lacuna adicional encontrada (não corrigida, só registrada):** `estrutura_itens_sugestao`
  (`/api/estrutura/itens-sugestao`, ~linhas 1930-1952) também lê `FOCCO3I.TCAD_EST_ITE` e **não
  tem** o filtro de `DT_FIM` desta seção 1 — é a terceira consulta a essa tabela hoje. Efeito é só
  de autocomplete (sugere item cuja única estrutura cadastrada já venceu).
- **Referências obsoletas ainda dentro do código** (não alteradas nesta auditoria):
  `oracle_server.py` ~linha 2009 cita `claude/correcao-estrutura-ignora-vinculo-vencido.md` (arquivo
  removido, absorvido por este documento) e ~linhas 1418/2013 citam
  `claude/plano-migracao-cli-aux-ep-pr.md` (removido, substituído por
  `Claude outputs/migracao-cli-aux-ep-pr-concluida.md`).

## Atualização de 2026-10-01

- **`ITEM_SIT` (item inativo) — resolvido.** `estrutura_listar` agora exige pai **e** filho ativos:
  `pai.ITEM_SIT = 1 AND pai.ITEMPR_ID_SIT = 1 AND filho.ITEM_SIT = 1 AND filho.ITEMPR_ID_SIT = 1`
  (`oracle_server.py` ~2240-2241), e a query das máscaras exige `i.SIT = 1 AND ie.SIT = 1`. É a mesma
  regra de `/api/ppcp/dados-planejamento`. Entrou no commit `8cd8e0c`. O bullet "Pendência da época
  ainda aberta (`ITEM_SIT`)" da nota de 2026-09-30 está, portanto, desatualizado. A CTE `CLI_ITENS_VW`
  continua sem filtro de `SIT`, de propósito (o filtro é por consulta). A explosão por `CLI_AUX_EP_PR`
  não foi verificada quanto a item inativo.
- **`DT_INI` — decisão: não filtrar.** Um vínculo com `DT_INI` no futuro continua aparecendo, de
  propósito. O trecho "Não foi alterado (e não foi verificado) o `DT_INI`" e o bullet de `DT_INI` da
  nota de 2026-09-30 passam a ser uma decisão, não uma lacuna.
- **Fantasma na janela Estrutura — restaurado em 2026-10-02, agora correto.** O valor que marca o
  vínculo fantasma em `TCAD_EST_ITE.TP_ESTRUTURA` é **`'F'`** (não `'Fant'`, como esta página e o código
  antigo diziam — por isso a comparação nunca casava). Os outros valores existentes são `'N'` e `'I'`.
  Verificado no banco com `30.010.1816`: vínculo `'F'` sob `40.020.1955` (fantasma; `CLI_AUX_EP_PR`
  devolve `IND_FANTASMA = 1` e a posição-estrutura não o mostra), `'N'` sob `30.010.2773`, `'I'` sob
  `MAP55`; `TITENS_PLANEJAMENTO.FANTASMA` do item = 0. Ou seja, **a conclusão da seção 2 estava certa
  quanto ao atributo (é do vínculo, em `TP_ESTRUTURA`), errada só quanto ao valor**, e a remoção de
  2026-09-30 (que tratou `TP_ESTRUTURA` como "outra coisa") foi um engano. `estrutura_listar` agora devolve
  `fantasma` por componente; o desktop, o mobile e o CSV exibem. Na empresa 1, 152 dos 10.591 vínculos
  vigentes são fantasma. Atenção: `tipoItem = 'F'` continua sendo Fabricado.
- **`/api/estrutura/itens-sugestao` — resolvido.** Ganhou o filtro de `DT_FIM` (item 3.3 de
  `../Ações pendentes.md`); era a terceira consulta a `TCAD_EST_ITE` sem ele. O bullet "Lacuna adicional"
  da nota de 2026-09-30 está, portanto, desatualizado.
