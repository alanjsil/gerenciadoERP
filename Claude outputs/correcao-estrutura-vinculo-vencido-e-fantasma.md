# Correção: explosão de estrutura trazia vínculo vencido e vínculo "Fantasma"

**Data:** 16/09/2026
**Arquivo (na época):** `oracle_server.py` (`_montar_adjacencia_estrutura`, usada por
`/api/ppcp/posicao-estrutura` e `/api/ppcp/posicao-itens`; e `estrutura_listar`, usada por
`/api/estrutura/listar`, janela "Estrutura"), repo "Gerenciador MAZI"
(`C:\Users\pcp2\Downloads\OC`)

> **Status atual (18/09/2026):** este documento junta duas correções que eram registradas
> separadamente (`correcao-estrutura-ignora-vinculo-vencido.md` e
> `correcao-estrutura-exclui-vinculo-fantasma.md`, ambos removidos). A causa raiz comum dos dois
> problemas — o BOM cru (`FOCCO3I.TCAD_EST_ITE`) sendo explodido "na mão" em Python
> (`_montar_adjacencia_estrutura`) — foi substituída no dia seguinte (17/09/2026) pela migração
> para a procedure `OTIMIZA.CLI_AUX_EP_PR`, documentada em
> `claude/migracao-cli-aux-ep-pr-concluida.md`. Ver "O que vale hoje" no final deste documento.

Ainda na explosão de `MAP55/21 DUPLA`, dois problemas foram relatados e corrigidos no mesmo dia.

## 1. Vínculo pai/filho já vencido (`DT_FIM` no passado)

### Problema relatado

O item `30.010.2518` ("BASE SUPERIOR MAP55/21") aparecia listado como componente, mas o vínculo
dele em `FOCCO3I.TCAD_EST_ITE` já tem `DT_FIM` no passado — ou seja, não deveria mais ser
considerado parte da estrutura atual do pai.

### Causa raiz

Já era uma lacuna conhecida e documentada no próprio `CLAUDE.md` do projeto: *"`TCAD_EST_ITE` rows
carry `DT_INI`/`DT_FIM` validity dates but none of the existing structure queries filter by them"*.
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
valor literal `'Fant'` quando aquele vínculo específico é fantasma. Isso bate exatamente com o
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

### Pendente identificado na época

Investigar a coluna de status Normal/Inativo (`FOCCO3I.TITENS.SIT`, exposta como `ITEM_SIT` em
`CLI_ITENS_VW`) — usuário confirmou que itens Inativos não apareciam mais (efeito colateral da
correção de vínculo vencido, ou já filtrados em algum outro ponto), mas isso não chegou a ser
verificado/documentado formalmente como uma correção própria.

## O que vale hoje (pós-migração de 17/09/2026)

No dia seguinte a estas duas correções, o motor de explosão usado por `/api/ppcp/posicao-estrutura`
e `/api/ppcp/posicao-itens` foi trocado: `_montar_adjacencia_estrutura` (que continha as duas
condições `WHERE` acima) foi **removida** e substituída por `_montar_estrutura_via_ep`, que chama a
procedure `OTIMIZA.CLI_AUX_EP_PR` — a mesma que o relatório nativo do ERP usa. Ver
`claude/migracao-cli-aux-ep-pr-concluida.md` para o detalhe completo. Na prática:

- **Vínculo vencido:** a procedure já filtra sozinha (não aparece em `CLI_AUX_EP_WK`) — a condição
  de `DT_FIM` não precisou ser repetida nessa consulta.
- **Vínculo Fantasma:** vem pronto em `IND_FANTASMA`, por vínculo (confirmado o mesmo
  comportamento por-pai descrito acima) — o código que exclui a subárvore fantasma do cálculo
  continua igual, só trocou a fonte do flag.

**`estrutura_listar` (janela "Estrutura") não foi afetada por essa migração** — continua lendo
`TCAD_EST_ITE` direto, de propósito, e continua com o filtro de `DT_FIM` desta seção 1 (a condição
de `TP_ESTRUTURA <> 'Fant'` da seção 2 nunca foi aplicada ali, propositalmente — essa janela mostra
o vínculo fantasma como referência).
