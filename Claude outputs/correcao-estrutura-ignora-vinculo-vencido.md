# Correção: explosão de estrutura trazia vínculo pai/filho já vencido (DT_FIM no passado)

**Data:** 16/09/2026
**Arquivo:** `oracle_server.py` (`_montar_adjacencia_estrutura`, usada por
`/api/ppcp/posicao-estrutura` e `/api/ppcp/posicao-itens`; e `estrutura_listar`, usada por
`/api/estrutura/listar`, janela "Estrutura"), repo "Gerenciador MAZI"
(`C:\Users\pcp2\Downloads\OC`)

## Problema relatado

Ainda na explosão de `MAP55/21 DUPLA`, o item `30.010.2518` ("BASE SUPERIOR MAP55/21") aparecia
listado como componente, mas o vínculo dele em `FOCCO3I.TCAD_EST_ITE` já tem `DT_FIM` no passado —
ou seja, não deveria mais ser considerado parte da estrutura atual do pai.

## Causa raiz

Já era uma lacuna conhecida e documentada no próprio `CLAUDE.md` do projeto: *"`TCAD_EST_ITE` rows
carry `DT_INI`/`DT_FIM` validity dates but none of the existing structure queries filter by them"*.
Confirmado no código: nenhuma das consultas que leem `FOCCO3I.TCAD_EST_ITE` filtrava por essas
colunas, então todo vínculo que já existiu era trazido, vencido ou não.

## Correção aplicada

Adicionada a condição `AND (t.DT_FIM IS NULL OR t.DT_FIM >= TRUNC(SYSDATE))` nas 3 consultas que
leem `TCAD_EST_ITE`, deixando as duas janelas que dependem da estrutura consistentes entre si:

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
vencido (`DT_FIM` no passado). Um vínculo com `DT_INI` no futuro (ainda não vigente) continua sendo
trazido normalmente; se isso também precisar ser filtrado, é um ajuste separado.

## Pendente (próximo passo, a pedido do usuário)

`TCAD_EST_ITE` (ou a tabela de itens) tem uma coluna de situação com os valores observados
"Normal", "Inativo" e "Fantasma" — itens **Inativos** devem ficar de fora da explosão também, mas
essa parte ainda não foi investigada nem implementada. Fica para uma correção separada, a pedido
explícito do usuário ("pode corrigir primeiro [o DT_FIM] e investigar o inativo depois").

## Ação pendente do usuário

Reiniciar `python oracle_server.py` (roda sem `--reload`) e conferir: `30.010.2518` não deve mais
aparecer na explosão de `MAP55/21 DUPLA` (nem em qualquer outra árvore cujo vínculo com o pai já
tenha vencido), tanto na Posição de Planejamento por Estrutura quanto na janela "Estrutura".
