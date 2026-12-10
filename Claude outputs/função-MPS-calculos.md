# MPS — Plano Mestre de Produção: cálculos e origens

Como o relatório MPS (`GET /api/ppcp/mps`) monta cada coluna: de qual view/CTE vem cada quantidade,
a estrutura da consulta e as fórmulas de projeção, necessidade e política de lote — separando dado real
cadastrado de fórmula adaptada que o PCP precisa validar.

**Última revisão:** 2026-12-09 — fórmulas, colunas e CTEs reconferidas contra `ppcp_mps` em `backend/main.py` (sem mudança); corrigidos caminhos, o filtro de estoque disponível no item 1 e a nota sobre o comentário de `TMOV_ESTQ`, que não está mais no código.

## Índice

- [Fonte de dados](#fonte-de-dados)
- [Estrutura da consulta](#estrutura-da-consulta)
- [Colunas devolvidas (na ordem do `SELECT`)](#colunas-devolvidas-na-ordem-do-select)
- [Colunas, cálculo e origem](#colunas-cálculo-e-origem)
- [Resumo — dado real cadastrado vs. fórmula adaptada](#resumo--dado-real-cadastrado-vs-fórmula-adaptada)

> **Verificado em 2026-10-29** contra `ppcp_mps` em [`../backend/main.py`](../backend/main.py)
> (rota `GET /api/ppcp/mps`; desde a divisão de 2026-10-27 as rotas e CTEs moram no `main.py`, em `backend/` desde 2026-12-07) e contra o relatório `ppcpMps` em
> [`../web/gerenciador/js/janelas/relatorios.js`](../web/gerenciador/js/janelas/relatorios.js) (antes `public/js/janelas/relatorios.js`).

Relatório criado para replicar, com os dados do FOCCO3I, uma tela equivalente de outro sistema
(Soprano/Nesher) que o usuário usa em paralelo. Não existe `.mkq` original do OTM para ele: as
fórmulas de projeção/necessidade são **adaptadas** pelo desenvolvimento e devem ser validadas pelo
PCP (ver o resumo no fim).

## Fonte de dados

A query é embrulhada por **`montar_ctes()`**: nenhuma view do OTIMIZA é lida pelo nome real.
`montar_ctes` detecta os nomes por regex e prefixa um único `WITH ... AS (...)` com a cópia da
definição de cada uma, mantida em `_CTES_VIEWS` (região "CTEs de views" do `main.py`, logo acima de `montar_ctes`). Consequência prática:
mexer na semântica de qualquer coluna dessas views é mexer na CTE do `main.py`, não no objeto do
banco. Vale para `MAZ_PLANEJAMENTO_PRODUCAO_VW`, `CLI_ITENS_VW`, `CLI_CONF_ITENS_VW` e as
dependências `CLI_IPDV_VW`, `CLI_IPDC_VW`, `CLI_INFS_VW`; e as CTEs de saldo `SLD_ESTQ`,
`SLD_ESTQ_TOT`, `SLD_ESTQ_MASC` (a query exige o bind `:empresa_id`).

Fontes:

- **`MAZ_PLANEJAMENTO_PRODUCAO_VW`** — uma linha por (item, tipo), onde `tipo` identifica a origem da
  quantidade:

  | Tipo        | O que é                                                                                                                                 |
  | ----------- | --------------------------------------------------------------------------------------------------------------------------------------- |
  | `PDV_LIB`   | pedido de venda liberado (`QTDE_SLDO` de `CLI_IPDV_VW`, situação ≠ `BLQ`)                                                               |
  | `PDV_BLQ`   | pedido de venda bloqueado (mesma origem, situação `BLQ`)                                                                                |
  | `ORD`       | `QTDE_PENDENTE` de ordem de fabricação aberta (`FOCCO3I.TORDENS`, `FINAL = 0`)                                                          |
  | `DEM`       | `QTDE_PENDENTE` do item como **componente** (`TDEMANDAS`) de ordem aberta de outro produto                                              |
  | `PDC`       | saldo em aberto de pedido de compra (`QTDE_SALDO` de `CLI_IPDC_VW`)                                                                     |
  | `PV`        | `QTDE_TOTAL` de `FOCCO3I.TPREV_VENDAS` do mês corrente (`ANO_MES` = mês atual)                                                          |
  | `NFS_MED3M` | faturado nos últimos 3 meses ÷ 3 (`QTDE_CORRIGIDA` de `CLI_INFS_VW`, `RECEITA = 1`, `SIT_NF != 'C'`, `DT_EMIS >= ADD_MONTHS(hoje, -3)`) |
  | `NFS_MES`   | faturado no mês corrente (existe na view, **não** é usado pelo MPS)                                                                     |

  A cópia em CTE **não tem** a união `TIPO='ORD_ENT'` da view real (baixas de produção, movimento `EPP`, do mês corrente).
  Omissão intencional, conferida em 2026-12-09: toda soma sobre a view filtra o `TIPO` e nada no código lê `ORD_ENT`;
  o único efeito seria um item com só baixa de produção no mês aparecer no MPS como linha zerada.

- **`CLI_ITENS_VW`** — dados cadastrais e de planejamento do item, vindos de
  `FOCCO3I.TITENS_PLANEJAMENTO`. O endpoint lê `ITPL_CONS_MEDIO`, `ITPL_TEMPO_REP`, `ITPL_COB_SEG`,
  `ITPL_ESTQ_SEG`, `LOTE_MIN`, `LOTE_MULT`, `ITEG_TP_ITEM` (procedência) e `ITEM_DESC_TECNICA`.
- **`CLI_CONF_ITENS_VW`** — uma linha por `TMASC_ITEM_ID` (variação/máscara de item configurado), com
  os mesmos parâmetros vindos de `FOCCO3I.TITENS_PLAN_CONF`: `MASCARA`, `CONS_MEDIO`, `TEMPO_REP`,
  `LOTE_MIN`, `LOTE_MULT`, `COB_SEG`, `ESTQ_SEG`. Entra por `LEFT JOIN ... ON x.TMASC_ITEM_ID =
civc.TMASC_ITEM_ID`.
- **`SLD_ESTQ_TOT` / `SLD_ESTQ_MASC`** — saldo disponível por item e por item+máscara (ver item 1).

**Parâmetros por variação:** Cons. Médio, TR, L Min, Lt. múltiplo, Dias de segurança e Estq.
Segurança (itens 5 a 10) usam `COALESCE(<valor da máscara>, <valor da capa do item>)`. Em item
configurado com variações (ex.: `ESTM24`, com as máscaras `INT` e `EXT`) a máscara tem prioridade; sem
isso todas as variações herdariam o valor da "capa" (normalmente zerado). Em item não configurado
cai na capa. A coluna **Variação** (`MASCARA`) identifica a variação de cada linha (vazia se o item
não é configurado).

## Estrutura da consulta

Três camadas aninhadas, porque o Oracle não deixa um `SELECT` usar alias definido no próprio
`SELECT`:

1. **`c`** — agrega a view (um `GROUP BY` por `COD_ITEM, ITEM_DESC_TECNICA, MASCARA, EMPR_ID, ITEM_ID,
TMASC_ITEM_ID` + parâmetros de planejamento): Estoque, Ordens, Demandas, Previsão, `NFS_MED3M`,
   `DEMANDA_TOTAL` e os parâmetros.
2. **`d`** — projeção e necessidade: `PROJ_QTDE`, `NEC_PRODUCAO`, `ESTOQUE_SEG_EFETIVO`.
3. **Externa** — `NEC_COM_SEGURANCA`, política de lote, cobertura e data sugerida.

Uma linha `'SLD'` (QTDE 0, vinda de `SLD_ESTQ` com `S_DISP = 1`) é unida à view para que item com
saldo mas sem nenhum movimento em aberto também entre no `GROUP BY`.

O relatório só lista itens com **alguma posição diferente de zero** (Estoque, Ordens, Demandas,
Previsão ou Nec. Produção) — itens totalmente parados não aparecem.

## Colunas devolvidas (na ordem do `SELECT`)

`COD_ITEM`, `ITEM_DESC_TECNICA`, `MASCARA`, `ESTOQUE`, `ORDENS`, `PEDIDOS_VENDA`, `PREVISAO`,
`MED_VENDA`, `TR`, `L_MIN`, `L_ECON`, `DIAS_POLITICA`, `ESTOQUE_POLITICA`, `PROCEDENCIA`,
`ESTOQUE_SEG_EFETIVO`, `PROJ_QTDE`, `COBERTURA_MES`, `NEC_PRODUCAO`, `NEC_PROD_POLITICA`,
`LP_SUGERIDO`, `NFS_MED3M` — no envelope padrão `{"columns", "rows", "count"}`, uma linha por
`(COD_ITEM, MASCARA)`.

No frontend, `ORDENS` e `PEDIDOS_VENDA` têm **duplo clique** para abrir o detalhe (ordens de
fabricação ou pedidos de compra, conforme a `PROCEDENCIA`), via
`GET /api/ppcp/item-linhas-planejamento` (mesma view, por `tipos`), o que garante que o detalhe bate
com o total da tabela.

## Colunas, cálculo e origem

1. **Estoque** — saldo atual do item em todos os almoxarifados de estoque disponível
   (`TALMOXARIFADOS.ESTOQUE_DISPONIVEL = 1`, filtro `S_DISP = 1` das CTEs). Item sem máscara usa `SLD_ESTQ_TOT`
   (`T_QTDE`); item com máscara usa `SLD_ESTQ_MASC` (`M_QTDE`). Regra das CTEs: último `ANO_MES` de
   `TESTQ` por almox+item+máscara, saldo zerado descartado.

2. **Ordens** — `ORD` + `PDC`: `QTDE_PENDENTE` das ordens de fabricação abertas **+** saldo em aberto
   dos pedidos de compra. Item comprado normalmente só tem `PDC` e item fabricado só `ORD`; somar os
   dois cobre os dois casos sem checar a procedência.

3. **Demandas** (`PEDIDOS_VENDA`) — `PDV_LIB` + `PDV_BLQ` + `DEM`: visão consolidada de toda a
   demanda sobre o item, direta (venda) e dependente (componente de ordem aberta de outro produto,
   ver item 13). **Só exibição**: nos cálculos de projeção e necessidade cada tipo entra separado
   (ver `DEMANDA_TOTAL` no item 11); pedido bloqueado não é demanda firme e fica de fora deles.

4. **Previsão** — tipo `PV`: previsão de vendas do mês corrente.

5. **Cons. Médio** (`MED_VENDA`) — **não é calculado**: é o campo cadastrado `CONS_MEDIO`
   (`TITENS_PLANEJAMENTO`, ou `TITENS_PLAN_CONF` por variação), mantido pelo planejador. É consumo
   **mensal** (ver item 12).

6. **TR** (Tempo de Reposição) — campo cadastrado `TEMPO_REP`.

7. **L Min** (Lote Mínimo) — campo cadastrado `LOTE_MIN`.

8. **Lt. múltiplo** (`L_ECON`) — campo cadastrado `LOTE_MULT`.

9. **Dias de segurança** (`DIAS_POLITICA`) — campo cadastrado `COB_SEG` (cobertura de segurança em
   dias). Não é só exibição: entra no `ESTOQUE_SEG_EFETIVO` (item 17), que alimenta a
   `NEC_PROD_POLITICA` (item 14).

10. **Estq. Segurança** (`ESTOQUE_POLITICA`) — campo cadastrado `ESTQ_SEG`. Entra nos cálculos de
    necessidade **indiretamente**, via `ESTOQUE_SEG_EFETIVO` (item 17).

11. **Projeção de Estoque (quantidade)** (`PROJ_QTDE`) — `Estoque + Ordens − DEMANDA_TOTAL`, onde

    `DEMANDA_TOTAL = MAIOR(Previsão, PDV_LIB) + DEM`

    A projeção usa apenas o pedido **liberado** (`PDV_LIB`) e a previsão pela regra do maior dos
    dois, mais a demanda de componente. Por construir sobre o mesmo `DEMANDA_TOTAL` da Nec. Produção,
    a projeção é sempre o espelho (negativo) da necessidade bruta. Fórmula adaptada.

12. **Cobertura Mês** (`COBERTURA_MES`) — `PROJ_QTDE ÷ Cons. Médio`, arredondado em 1 casa decimal;
    `NULL` se o Cons. Médio for nulo ou ≤ 0. Como o Cons. Médio já é mensal, a divisão direta dá meses
    de cobertura. Fórmula adaptada.

13. **Nec. Produção** (`NEC_PRODUCAO`) — `MAIOR(0, DEMANDA_TOTAL − (Estoque + Ordens))`. O `DEM` é a
    quantidade pendente do item como **componente de ordens de fabricação abertas de outros
    produtos** (`FOCCO3I.TDEMANDAS` cruzada com `TORDENS` aberta) — demanda dependente (estrutura de
    produto), não venda direta. Incluí-lo evita que matéria-prima/componente sem venda direta apareça
    sem necessidade. Fórmula adaptada.

14. **Nec. Prod. Política** (`NEC_PROD_POLITICA`) — dois passos, como no SQL:
    1. `NEC_COM_SEGURANCA = MAIOR(Nec. Produção, ESTOQUE_SEG_EFETIVO − PROJ_QTDE, 0)` — além de zerar
       a falta bruta, a quantidade tem que recompor o estoque de segurança **efetivo** (item 17), não
       o `ESTQ_SEG` cru.
    2. Arredondamento pela política de lote:
       - `NEC_COM_SEGURANCA <= 0` → `0`;
       - `NEC_COM_SEGURANCA <= L_MIN` → `L_MIN`;
       - `L_ECON` (lote múltiplo) zerado/nulo → `CEIL(NEC_COM_SEGURANCA)`;
       - senão → `L_MIN + CEIL((NEC_COM_SEGURANCA − L_MIN) / L_ECON) × L_ECON` (o múltiplo é contado
         **acima** do lote mínimo, não desde zero).

    Fórmula adaptada.

15. **Data Sugerida (LP)** (`LP_SUGERIDO`) — `hoje + TR`. Aproximação simples: não considera calendário
    de fábrica nem feriados. Fórmula adaptada.

16. **Méd. NFS 3M** (`NFS_MED3M`) — soma das linhas `NFS_MED3M` da view (cada uma já dividida por 3, então
    a soma é a média mensal; janela móvel de 3 meses, não meses-calendário fechados). **Só exibição**,
    para comparar com o Cons. Médio cadastrado — não entra em nenhuma fórmula.

17. **Estq. Seg. Efetivo** (`ESTOQUE_SEG_EFETIVO`) —
    `MAIOR(Estq. Segurança, Cons. Médio × Dias de segurança ÷ 30)`. Não confia só no `ESTQ_SEG`
    cadastrado (frequentemente zerado): se o item tem cobertura de segurança em dias, converte esses
    dias em quantidade usando o consumo médio **mensal** (por isso o `÷ 30`). É a única coisa que usa
    `DIAS_POLITICA` e alimenta o passo 1 da `NEC_PROD_POLITICA`. Fórmula adaptada.

18. **Procedência** (`PROCEDENCIA`) — `CLI_ITENS_VW.ITEG_TP_ITEM` (`FOCCO3I.TITENS_ENGENHARIA.TP_ITEM`):
    `'F'` fabricado, `'C'` comprado etc. Não entra em fórmula; no frontend define qual modal o duplo
    clique abre.

## Resumo — dado real cadastrado vs. fórmula adaptada

| #   | Coluna                     | Tipo                                                 |
| --- | -------------------------- | ---------------------------------------------------- |
| 1   | Estoque                    | Dado real (CTEs de saldo)                            |
| 2   | Ordens                     | Dado real (ordens + pedidos de compra abertos)       |
| 3   | Demandas (`PEDIDOS_VENDA`) | Dado real (só exibição)                              |
| 4   | Previsão                   | Dado real (cadastro de previsão)                     |
| 5   | Cons. Médio                | Dado real (cadastrado)                               |
| 6   | TR                         | Dado real (cadastrado)                               |
| 7   | L Min                      | Dado real (cadastrado)                               |
| 8   | Lt. múltiplo               | Dado real (cadastrado, `LOTE_MULT`)                  |
| 9   | Dias de segurança          | Dado real (cadastrado, `COB_SEG`) — entra no item 17 |
| 10  | Estq. Segurança            | Dado real (cadastrado) — entra no item 17            |
| 11  | Projeção Estoque (Qtde)    | **Fórmula adaptada**                                 |
| 12  | Cobertura Mês              | **Fórmula adaptada**                                 |
| 13  | Nec. Produção              | **Fórmula adaptada**                                 |
| 14  | Nec. Prod. Política        | **Fórmula adaptada**                                 |
| 15  | Data Sugerida (LP)         | **Fórmula adaptada**                                 |
| 16  | Méd. NFS 3M                | Dado real (faturamento, só exibição)                 |
| 17  | Estq. Seg. Efetivo         | **Fórmula adaptada**                                 |
| 18  | Procedência                | Dado real (cadastrado, só exibição)                  |

Os itens "fórmula adaptada" (11 a 15 e 17) são os pontos que o PCP deve validar — não são fórmulas
oficiais do FOCCO3I/OTIMIZA, foram construídas para reproduzir o comportamento da tela do outro
sistema.
