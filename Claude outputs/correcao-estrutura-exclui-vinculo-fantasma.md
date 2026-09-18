# Correção: cálculo de posição ignora item "Fantasma" da estrutura

**Data:** 16/09/2026
**Arquivo:** `oracle_server.py` (`_montar_adjacencia_estrutura`, usada por
`/api/ppcp/posicao-estrutura` e `/api/ppcp/posicao-itens`), repo "Gerenciador MAZI"
(`C:\Users\pcp2\Downloads\OC`)

## Problema relatado

Na explosão de `MAP55/21 DUPLA`, dentro do componente `40.020.1955` ("KIT MANGUEIRAS MAP 55
DUPLA"), o item `30.010.1816` ("CONJUNTO MANGUEIRA 600MM MAP55") aparecia gerando necessidade
normalmente, mas ele é um item **Fantasma** dentro dessa estrutura específica — deveria servir só
de referência (mostrar que ele existe dentro do `40.020.1955`), sem gerar nenhuma demanda, nem
dele nem dos componentes dele.

Detalhe importante levantado pelo usuário: o **mesmo item** `30.010.1816` é Fantasma quando usado
dentro de `40.020.1955`, mas é item **normal** (gera demanda) quando usado dentro de outro pai,
`30.010.2773`. Ou seja, "Fantasma" não é um atributo do item — é um atributo do **vínculo**
pai/filho específico.

## Causa raiz / investigação

Confirmado no schema: "Fantasma" **não** é a mesma coisa que o status Normal/Inativo do item
(`FOCCO3I.TITENS.SIT`), nem o flag `FOCCO3I.TITENS_PLANEJAMENTO.FANTASMA` (esse é global por item,
exposto em `CLI_ITENS_VW.FANTASMA` — não é o que o usuário estava descrevendo). O atributo correto
é `FOCCO3I.TCAD_EST_ITE.TP_ESTRUTURA`, uma coluna da própria linha de vínculo pai→filho, com o
valor literal `'Fant'` quando aquele vínculo específico é fantasma. Isso bate exatamente com o
comportamento relatado: o mesmo `FILHO_ID` pode ter uma linha com `TP_ESTRUTURA = 'Fant'` sob um
`PAI_ID` e outra linha normal (`TP_ESTRUTURA` diferente/nulo) sob outro `PAI_ID`.

Essa coluna já era conhecida e tratada pela janela "Estrutura": `estrutura_listar` já seleciona
`t.TP_ESTRUTURA`, conta `totalFant` por produto, e `public/js/janelas/estrutura.js` já rotula
`tipoEstrutura === "Fant"` como "Fantasma" na tela — mas só ali. A explosão usada pelo cálculo de
posição (`_montar_adjacencia_estrutura`) nunca selecionava nem filtrava por essa coluna, então um
vínculo fantasma era tratado como componente normal e recebia/repassava necessidade.

## Correção aplicada

Adicionada a condição `AND (t.TP_ESTRUTURA IS NULL OR t.TP_ESTRUTURA <> 'Fant')` na consulta de
`_montar_adjacencia_estrutura`, junto com o filtro de vínculo vencido já existente
(`claude/correcao-estrutura-ignora-vinculo-vencido.md`). Um vínculo fantasma é descartado da mesma
forma que um vínculo vencido: a BFS não desce por ele, então nem o item fantasma nem nada abaixo
dele (o ramo inteiro daquele vínculo específico) entra na árvore usada para calcular
Necessidade/Estoque/Saldo.

Como o filtro atua no **vínculo** (linha de `TCAD_EST_ITE`), não no item, o comportamento
diferenciado por pai é preservado automaticamente: `30.010.1816` continua sendo ignorado só quando
alcançado via o vínculo fantasma (ex.: sob `40.020.1955`); se o mesmo item for alcançado em outro
ramo da mesma árvore por um vínculo normal (ex.: sob `30.010.2773`), ele participa do cálculo
normalmente por esse outro caminho.

## O que NÃO foi alterado

A janela "Estrutura" (`estrutura_listar` / `estrutura.js`) continua exibindo o item fantasma
normalmente, com o rótulo "Fantasma" — essa correção é só no cálculo de posição/necessidade, onde
o pedido foi para excluir do cálculo, mantendo a visão de referência intacta.

## Pendente

Investigar a coluna de status Normal/Inativo (`FOCCO3I.TITENS.SIT`, exposta como `ITEM_SIT` em
`CLI_ITENS_VW`) — usuário já confirmou que itens Inativos não aparecem mais (efeito colateral da
correção de vínculo vencido, ou já filtrados em algum outro ponto), mas isso ainda não foi
verificado/documentado formalmente como uma correção própria.

## Ação pendente do usuário

Reiniciar `python oracle_server.py` (roda sem `--reload`) e conferir: `30.010.1816` não deve mais
aparecer nem gerar necessidade na explosão de `MAP55/21 DUPLA` (via `40.020.1955`), mas deve
continuar aparecendo normalmente em qualquer estrutura onde ele seja vínculo Normal (ex.:
`30.010.2773`).
