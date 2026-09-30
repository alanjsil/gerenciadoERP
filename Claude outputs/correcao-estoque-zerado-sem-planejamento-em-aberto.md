# Correção: Estoque aparecia zerado em componentes sem OF/OC/demanda em aberto

> **Verificado em 2026-09-30:** vale hoje — a correção continua no código, íntegra.

**Data:** 15/09/2026
**Arquivo:** `oracle_server.py` (funções `_buscar_posicao_agregada` e `_buscar_posicao_mascara`,
usadas por `/api/ppcp/posicao-estrutura` e `/api/ppcp/posicao-itens`), repo "Gerenciador MAZI"
(`C:\Users\pcp2\Downloads\OC`)

## Problema relatado

Ainda na explosão de `MAP55/21 DUPLA`, os componentes `40.010.1270` ("TAMPA DO TANQUE INFERIOR
MAP55") e `40.010.1271` ("TAMPA DO TANQUE SUPERIOR MAP55") apareciam com **Estoque = 0** no
relatório, mas o ERP mostrava **58 unidades** de saldo real para cada um.

## Causa raiz

`_buscar_posicao_agregada` (posição de Estoque/OF/OC de cada item da árvore) e
`_buscar_posicao_mascara` (posição do item raiz numa máscara específica) calculavam Estoque **na
mesma query** que soma OF/OC, dirigida assim:

```sql
FROM MAZ_PLANEJAMENTO_PRODUCAO_VW x
JOIN CLI_ITENS_VW civ ON x.ITEMPR_ID = civ.ITEMPR_ID
WHERE x.EMPR_ID = :empresa_id AND civ.COD_ITEM IN (...)
```

Isso é um `JOIN` (não `LEFT JOIN`) partindo de `MAZ_PLANEJAMENTO_PRODUCAO_VW` — a view que só tem
linha para item com pelo menos uma ORD (ordem de fabricação aberta), PDC (pedido de compra aberto),
PDV_LIB/PDV_BLQ (pedido de venda), DEM (demanda de componente de outra ordem), PV (previsão) ou
NFS_MED3M (consumo médio) **em aberto no momento**. Um item parado — sem nenhuma dessas posições
ativas, como `40.010.1270`/`40.010.1271` no momento da consulta — simplesmente não gera nenhuma
linha nessa view, então **desaparece do resultado inteiro da query**, inclusive do Estoque (que
não deveria depender disso). `_nettar_estrutura` então cai no default `pos_por_codigo.get(cod,
(0.0, 0.0, 0.0))` e mostra Estoque 0 para um item que na verdade tem 58 unidades.

Ou seja: Estoque e OF/OC têm fontes conceitualmente diferentes (saldo físico via
`OTIMIZA.MAZ_RET_SLD_ESTQ_FC` vs. ordens abertas via `MAZ_PLANEJAMENTO_PRODUCAO_VW`), mas estavam
sendo buscados como se dependessem um do outro.

## Correção aplicada

Em ambas as funções, Estoque agora vem de uma consulta separada, **dirigida pela lista de itens**
(`CLI_ITENS_VW`), não pela view de planejamento:

- `_buscar_posicao_agregada`: `SELECT ... FROM CLI_ITENS_VW civ LEFT JOIN FOCCO3I.TMASC_ITEM tm ON
tm.ITEMPR_ID = civ.ITEMPR_ID AND civ.ITEM_CONFIGURADO = 1 ...`, somando
  `MAZ_RET_SLD_ESTQ_FC` de **todas** as máscaras cadastradas do item (não só as que aparecem na
  view de planejamento) quando ele é configurável, ou uma única posição (`TMASC_ITEM_ID` nulo)
  quando não é.
- `_buscar_posicao_mascara`: mesma ideia, mas para o item/máscara específico do item raiz — uma
  query direta em `CLI_ITENS_VW` para o `ITEM_ID`, sem depender de haver linha na view de
  planejamento.
- OF/OC continuam vindo só de quem tem ordem de fabricação/compra **realmente aberta** — aqui é
  correto ficar em 0 quando não há nenhuma; essa parte não mudou.
- Os dois resultados (Estoque de um lado, OF/OC do outro) são combinados em Python por `COD_ITEM`,
  garantindo que todo item pedido apareça no resultado mesmo sem nenhuma OF/OC aberta.

Isso corrige tanto o item raiz (`/api/ppcp/posicao-estrutura` com `tmasc_item_id`) quanto qualquer
componente da árvore (`_buscar_posicao_agregada`, usada também por `/api/ppcp/posicao-itens`).

## Relação com a correção anterior

Esta é uma correção **diferente e complementar** à de
`correcao-netting-of-nao-gera-demanda-componentes.md` (mesmo dia): aquela mudou como a
**necessidade** é repassada nível a nível (OF do pai não elimina mais a demanda dos filhos); esta
corrige a origem do **próprio dado de Estoque**, que estava incompleto independente do cálculo de
necessidade. As duas juntas fazem o relatório refletir a posição real de cada componente da árvore.

## Nota da verificação (2026-09-30)

Conferido em [`../oracle_server.py`](../oracle_server.py) (3727 linhas hoje):

- `_buscar_posicao_agregada` (~linha 794): Estoque continua vindo de uma query própria dirigida por
  `CLI_ITENS_VW` (`LEFT JOIN FOCCO3I.TMASC_ITEM tm ON tm.ITEMPR_ID = civ.ITEMPR_ID AND
civ.ITEM_CONFIGURADO = 1`), somando `OTIMIZA.MAZ_RET_SLD_ESTQ_FC`; OF/OC seguem numa **segunda**
  query sobre `MAZ_PLANEJAMENTO_PRODUCAO_VW`, e o `resultado.setdefault(cod, ...)` no final garante
  linha para todo código pedido mesmo sem nenhuma OF/OC aberta. Correção presente e íntegra.
- `_buscar_posicao_mascara` (~linha 843): idem — Estoque em query separada sobre `CLI_ITENS_VW`
  (`FETCH FIRST 1 ROW ONLY`), OF/OC numa segunda query filtrada por `x.TMASC_ITEM_ID`. Correção
  presente e íntegra.
- Detalhe de forma que mudou depois, pela migração de 17/09/2026 (ver
  [`migracao-cli-aux-ep-pr-concluida.md`](migracao-cli-aux-ep-pr-concluida.md)): o fallback citado
  acima como `pos_por_codigo.get(cod, (0.0, 0.0, 0.0))` hoje é `pos_por_no.get(no, (0.0, 0.0, 0.0))`
  (a chave é o nó `(item_id, tmasc_item_id)`), e `_buscar_posicao_agregada` passou a atender só os
  nós **sem** máscara — todo nó configurável (inclusive componente, não só a raiz) usa
  `_buscar_posicoes_e_mascaras_por_par` (~linha 699), que chama `_buscar_posicao_mascara`. Isso não
  afeta a correção descrita aqui: as duas funções que buscam Estoque continuam independentes da view
  de planejamento.
- O caminho de repo no cabeçalho (`C:/Users/pcp2/Downloads/OC`) é o da época; hoje o projeto está em
  `OneDrive/Mazi/Projeto PPCP` e estes documentos vivem em `Claude outputs/`.
