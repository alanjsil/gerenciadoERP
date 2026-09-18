# Correção: Estoque aparecia zerado em componentes sem OF/OC/demanda em aberto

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
`claude/correcao-netting-of-nao-gera-demanda-componentes.md` (mesmo dia): aquela mudou como a
**necessidade** é repassada nível a nível (OF do pai não elimina mais a demanda dos filhos); esta
corrige a origem do **próprio dado de Estoque**, que estava incompleto independente do cálculo de
necessidade. As duas juntas fazem o relatório refletir a posição real de cada componente da árvore.

## Ação pendente do usuário

Reiniciar `python oracle_server.py` (roda sem `--reload`) e conferir: `40.010.1270` e
`40.010.1271` devem passar a aparecer com Estoque 58 (ou o saldo real no momento da consulta) em
vez de 0, tanto na Posição de Planejamento por Estrutura quanto em qualquer outro lugar que use
essas mesmas funções.
