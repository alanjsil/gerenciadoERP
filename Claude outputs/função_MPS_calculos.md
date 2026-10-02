# MPS - Plano Mestre de Produção — Cálculos e Origens

> **Verificado em 2026-09-30:** implementado, com divergências (ver notas).
>
> Auditoria de 30/09/2026: o endpoint, as colunas e a maior parte das fórmulas continuam
> conferindo com o código. Duas coisas mudaram depois da última revisão do documento e
> foram corrigidas aqui: (a) existe agora um **Estoque de Segurança efetivo**
> (`ESTOQUE_SEG_EFETIVO`), o que faz **Dias de segurança entrar sim numa fórmula** — o item
> 9 dizia o contrário; (b) a query passou a ser montada por `montar_ctes()`, então nenhuma
> view do OTIMIZA é lida pelo nome real (ver "Fonte de dados"). Foram acrescentados também
> os itens 17 (`ESTOQUE_SEG_EFETIVO`) e 18 (`PROCEDENCIA`), colunas que o endpoint devolve e
> que o documento não listava.
>
> Documentação do relatório `/api/ppcp/mps` (função `ppcp_mps` em
> [`../oracle_server.py`](../oracle_server.py), a partir da linha 886).
> Relatório **novo**, criado para replicar (com os dados do FOCCO3I/OTIMIZA) uma tela
> equivalente de outro sistema (Soprano/Nesher) que o usuário usa em paralelo. Não existe
> um `.mkq` original do OTM para este relatório — as fórmulas de projeção/necessidade
> foram adaptadas pelo desenvolvimento e devem ser validadas pelo PCP.
>
> Última atualização: 14/09/2026 — nesta data o relatório "Análise de Planejamento
> (Principal)" (`/api/ppcp/analise-planejamento-principal`), que era o relatório original
> do FOCCO3I/OTIMIZA e coexistia com este, foi **removido**: o MPS já cobre o mesmo recado
> e mais (política de lote, cobertura em meses, data sugerida). As menções abaixo a esse
> relatório descrevem apenas a origem histórica de algumas fórmulas.
>
> Também em 14/09/2026: corrigidos os parâmetros de planejamento (Cons. Médio, TR, L
> Min, Lt. múltiplo, Dias de segurança, Estq. Segurança — itens 5 a 10) para item
> configurado com variações/máscara (ex.: `ESTM24`, com as máscaras `INT` e `EXT`) — ver
> detalhe no item 5. Adicionada a coluna Variação (`MASCARA`) para identificar qual
> variação cada linha representa.

## Fonte de dados

> **Importante (conferido em 30/09/2026):** a query do endpoint é embrulhada por
> **`montar_ctes()`** (antes `with_planejamento_vw(...)`, apelido removido em 2026-10-01). Ou seja,
> `MAZ_PLANEJAMENTO_PRODUCAO_VW`, `CLI_ITENS_VW` e `CLI_CONF_ITENS_VW` (mais as dependências
> `CLI_IPDV_VW`, `CLI_IPDC_VW`, `CLI_INFS_VW`) **não são lidas como view real do OTIMIZA** —
> `montar_ctes` detecta os nomes por regex e prefixa um único `WITH ... AS (...)` com a cópia
> da definição de cada uma, mantida em `_CTES_VIEWS` no topo do `oracle_server.py`. Duas
> consequências práticas: (1) a cópia de `MAZ_PLANEJAMENTO_PRODUCAO_VW` **omite a união
> `TIPO='ORD_ENT'`** da view original (nenhum endpoint usa esse tipo); (2) mexer na semântica
> de qualquer coluna dessas views é mexer na CTE deste arquivo, não no objeto do banco.

Quase todas as colunas vêm de duas fontes já existentes no sistema:

- **`MAZ_PLANEJAMENTO_PRODUCAO_VW`** — view que retorna uma linha por (item, tipo), onde
  `tipo` identifica a origem da quantidade: `PDV_LIB` (pedido de venda liberado),
  `PDV_BLQ` (pedido de venda bloqueado), `ORD` (ordem de fabricação aberta), `DEM`
  (demanda de componente dentro de ordem aberta), `PDC` (pedido de compra aberto), `PV`
  (previsão de vendas do mês), `NFS_MED3M` (média mensal de notas fiscais de saída dos
  últimos 3 meses), entre outros.
- **`CLI_ITENS_VW`** — view com os dados cadastrais e de planejamento do item (tempo de
  reposição, lote mínimo/múltiplo, estoque de segurança, consumo médio etc.), vindos de
  `FOCCO3I.TITENS_PLANEJAMENTO`. Os nomes de coluna dela têm prefixo: o endpoint lê
  `ITPL_CONS_MEDIO`, `ITPL_TEMPO_REP`, `ITPL_COB_SEG`, `ITPL_ESTQ_SEG`, `LOTE_MIN`,
  `LOTE_MULT`, `ITEG_TP_ITEM` (procedência) e `ITEM_DESC_TECNICA`.
- **`CLI_CONF_ITENS_VW`** — uma linha por `TMASC_ITEM_ID` (variação/máscara de item
  configurado), com os mesmos parâmetros de planejamento vindos de
  `FOCCO3I.TITENS_PLAN_CONF`: `MASCARA`, `CONS_MEDIO`, `TEMPO_REP`, `LOTE_MIN`, `LOTE_MULT`,
  `COB_SEG`, `ESTQ_SEG`. Entra por `LEFT JOIN ... ON x.TMASC_ITEM_ID = civc.TMASC_ITEM_ID` e é
  o lado "prioritário" de todos os `COALESCE` dos itens 5 a 10.

O relatório só lista itens com alguma posição diferente de zero (Estoque, Ordens, Pedidos
Venda, Previsão ou Nec. Produção) — itens totalmente parados não aparecem.

## Colunas devolvidas pelo endpoint (na ordem do `SELECT`, conferido em 30/09/2026)

`COD_ITEM`, `ITEM_DESC_TECNICA`, `MASCARA`, `ESTOQUE`, `ORDENS`, `PEDIDOS_VENDA`, `PREVISAO`,
`MED_VENDA`, `TR`, `L_MIN`, `L_ECON`, `DIAS_POLITICA`, `ESTOQUE_POLITICA`, `PROCEDENCIA`,
`ESTOQUE_SEG_EFETIVO`, `PROJ_QTDE`, `COBERTURA_MES`, `NEC_PRODUCAO`, `NEC_PROD_POLITICA`,
`LP_SUGERIDO`, `NFS_MED3M` — no envelope padrão `{"columns", "rows", "count"}`.

Uma linha por `(COD_ITEM, MASCARA)`; o `GROUP BY` é por `civ.COD_ITEM, civ.ITEM_DESC_TECNICA,
civc.MASCARA, x.EMPR_ID, civ.ITEM_ID, x.TMASC_ITEM_ID` + os parâmetros de planejamento.

## Colunas, cálculo e origem

1. **Estoque** — saldo atual em todos os almoxarifados.
   Origem: função `OTIMIZA.MAZ_RET_SLD_ESTQ_FC` (mesma função já usada no relatório de
   Análise de Planejamento).

2. **Ordens** — soma de duas coisas: (a) `QTDE_PENDENTE` das ordens de fabricação abertas
   (`FOCCO3I.TORDENS`, `FINAL = 0`, tipo `ORD` na view) **+** (b) saldo em aberto de
   pedidos de compra (`QTDE_SALDO` de `CLI_IPDC_VW`, que vem de `FOCCO3I.TPED_COMPRA` /
   `TPEDC_ITEM`, tipo `PDC` na view — a mesma fonte do `.mkq` de Pedidos de Compra em
   `OTM/queries/cli/sup`).
   Motivo de somar os dois: item de procedência comprada normalmente só tem `PDC` (não
   tem ordem de fabricação) e item fabricado normalmente só tem `ORD` — somando os dois,
   cobre os dois casos sem precisar checar a procedência do item.

3. **Demandas** (antigo "Pedidos Venda") — soma de `PDV_LIB` (pedido de venda liberado) +
   `PDV_BLQ` (pedido de venda bloqueado, campo `QTDE_SLDO` de `CLI_IPDV_VW`) + `DEM`
   (demanda de componente dentro de ordens de fabricação abertas de outros itens, ver item
   13). É só para exibição (visão consolidada de toda demanda sobre o item, direta e
   dependente) — nos cálculos de projeção/necessidade abaixo cada tipo entra separado:
   projeção usa apenas o liberado (`PDV_LIB`, pedido bloqueado não é demanda firme); Nec.
   Produção usa `PDV_LIB`/`Previsão` + `DEM` separadamente. Renomeado em 12/09/2026 porque
   para itens de matéria-prima/componente (sem venda direta) a coluna aparecia sempre
   vazia mesmo havendo demanda real (via `DEM`).

4. **Previsão** — tipo `PV` na view: `QTDE_TOTAL` de `FOCCO3I.TPREV_VENDAS` referente ao
   mês corrente (`ANO_MES` = mês atual).

5. **Cons. Médio** (antigo "Med Venda") — **não é calculado**, é o campo cadastrado
   `TITENS_PLANEJAMENTO.CONS_MEDIO` (via `CLI_ITENS_VW`) para item normal, ou
   `TITENS_PLAN_CONF.CONS_MEDIO` (via `CLI_CONF_ITENS_VW`, uma linha por
   `TMASC_ITEM_ID`) para item **configurado** com variações/máscara (ex.:
   `ESTM24` tem as máscaras `INT` e `EXT`) — mantido pelo planejador, por
   variação quando o item é configurado. Consumo **mensal** (ver item 12).
   Corrigido em 14/09/2026: até então a query só usava `CLI_ITENS_VW`
   (registro "capa" do item, um por `ITEMPR_ID`), que não tem os parâmetros
   por variação — para item configurado isso fazia **todas** as variações
   mostrarem o mesmo valor da capa (normalmente zerado/não cadastrado ali),
   em vez do valor real de cada máscara. O mesmo problema (e a mesma
   correção) valem para TR (item 6), L Min (item 7), Lt. múltiplo (item 8),
   Dias de segurança (item 9) e Estq. Segurança (item 10) — todos vêm de
   `COALESCE(<valor da máscara>, <valor da capa>)`, priorizando a máscara
   quando o item é configurado e caindo para a capa quando não é. Foi
   adicionada também a coluna **Variação** (`MASCARA`, ex.: "INT"/"EXT",
   vazia para item não configurado) para deixar claro qual variação cada
   linha representa — antes disso, duas variações do mesmo `COD_ITEM`
   apareciam sem nenhuma distinção visual.

6. **TR** (Tempo de Reposição) — campo cadastrado `TITENS_PLANEJAMENTO.TEMPO_REP` (via
   `CLI_ITENS_VW`).

7. **L Min** (Lote Mínimo) — campo cadastrado `TITENS_PLANEJAMENTO.LOTE_MIN` (via
   `CLI_ITENS_VW`).

8. **Lt. múltiplo** (antigo "L Econ") — campo cadastrado
   `TITENS_PLANEJAMENTO.LOTE_MULT` (lote múltiplo).

9. **Dias de segurança** (`DIAS_POLITICA`, antigo "Dias Política") — campo cadastrado
   `ITPL_COB_SEG` / `CLI_CONF_ITENS_VW.COB_SEG` (cobertura de segurança em dias). Antes (até
   11/09/2026) era fixo em 30 para todos os itens; corrigido em 11/09/2026 para trazer o valor
   real cadastrado por item.
   **Corrigido nesta auditoria (30/09/2026):** o documento dizia "é só exibição — não entra em
   nenhuma fórmula". Isso **não é mais verdade**: `DIAS_POLITICA` entra no
   `ESTOQUE_SEG_EFETIVO` (item 17), que por sua vez entra na `NEC_PROD_POLITICA` (item 14).

10. **Estq. Segurança** (`ESTOQUE_POLITICA`, antigo "Estoque Política") — campo cadastrado
    `TITENS_PLANEJAMENTO.ESTQ_SEG` (via `CLI_ITENS_VW`) / `CLI_CONF_ITENS_VW.ESTQ_SEG`. Este sim
    entra nos cálculos de necessidade, mas **indiretamente**: vira `ESTOQUE_SEG_EFETIVO`
    (item 17), e é esse valor efetivo que a `NEC_PROD_POLITICA` (item 14) usa.

11. **Projeção de Estoque (Quantidade)** — `Estoque + Ordens − (MAIOR(Previsão, Pedido
Venda Liberado) + Demanda de componente [DEM])`.
    Origem: cálculo próprio (adaptado) — inicialmente baseado no campo `ESTQ_PROJ_INI` do
    relatório de Análise de Planejamento (que só considerava demanda direta), mas corrigido
    em 12/09/2026 para também descontar `DEM` (ver item 13): sem isso, a projeção/cobertura
    ficava zerada (sem sentido) para itens de matéria-prima/componente que não têm venda
    direta, mesmo havendo demanda real vinda de ordens de fabricação de outros itens. Com a
    correção, `Projeção de Estoque` passa a ser sempre o espelho (negativo) da `Nec.
    Produção` — ver item 13.

12. **Cobertura Mês** (antigo "Projeção de Estoque (Dias)") — `Quantidade projetada ÷
Cons. Médio`, arredondado em 1 casa decimal. Como o Cons. Médio já é um consumo
    **mensal**, a divisão direta já dá o número de meses de cobertura — corrigido em
    11/09/2026 (a fórmula anterior multiplicava por 30 e expressava o resultado em dias,
    o que fazia sentido só se Cons. Médio fosse consumo diário).
    Origem: cálculo próprio (adaptado).

13. **Nec. Produção** — `MAIOR(0, (MAIOR(Previsão, Pedido Venda Liberado) + Demanda de
componente) − (Estoque + Ordens))`.
    A "Demanda de componente" é o tipo `DEM` da view: quantidade pendente deste item como
    **componente dentro de ordens de fabricação abertas de outros produtos**
    (`FOCCO3I.TDEMANDAS` cruzada com `TORDENS` aberta) — ou seja, demanda dependente
    (estrutura de produto), não demanda direta de venda.
    Origem: cálculo próprio (adaptado), mesma fórmula do campo `PRODUZIR` já usado no
    relatório de Análise de Planejamento — com a diferença de que aqui "Ordens" já soma
    ordem de fabricação + pedido de compra (ver item 2).

14. **Nec. Prod. Política** — dois passos, exatamente como está no SQL hoje (conferido em
    30/09/2026):

    1. `NEC_COM_SEGURANCA = MAIOR(Nec. Produção, ESTOQUE_SEG_EFETIVO − PROJ_QTDE, 0)` — ou
       seja, não basta zerar a falta bruta: a quantidade tem que também recompor o estoque de
       segurança **efetivo** (item 17), não o `ESTQ_SEG` cru.
    2. Arredondamento pela política de lote:
       - `NEC_COM_SEGURANCA <= 0` → `0`;
       - `NEC_COM_SEGURANCA <= L_MIN` → `L_MIN`;
       - `L_ECON` (lote múltiplo) zerado/nulo → `CEIL(NEC_COM_SEGURANCA)`;
       - senão → `L_MIN + CEIL((NEC_COM_SEGURANCA − L_MIN) / L_ECON) × L_ECON`
         (o múltiplo é contado **acima** do lote mínimo, não desde zero).

    Origem: cálculo próprio (adaptado).

15. **Data Sugerida (LP)** — `hoje + Tempo de Reposição` (item 6).
    Origem: cálculo próprio (adaptado). Aproximação simples — não considera calendário de
    fábrica nem feriados.

16. **Méd. NFS 3M** — tipo `NFS_MED3M` na view: média mensal da quantidade faturada
    (`QTDE_CORRIGIDA` de `OTIMIZA.CLI_INFS_VW`, `RECEITA = 1`, `SIT_NF != 'C'`) nos últimos
    3 meses (janela móvel `DT_EMIS >= ADD_MONTHS(hoje, -3)`, não meses-calendário
    fechados) — cada linha já vem dividida por 3 na view, então a soma dá a média mensal.
    É só exibição, para comparar contra o `Cons. Médio` cadastrado (item 5) — **não entra
    em nenhuma fórmula acima**. Adicionada em 14/09/2026, junto com a remoção do
    relatório de Análise de Planejamento (única fonte que já exibia esta coluna). Existe
    também `NFS_MES` (faturado só no mês corrente) na mesma view, mas essa coluna não foi
    trazida para o MPS.

17. **Estq. Seg. Efetivo** (`ESTOQUE_SEG_EFETIVO`) — **não estava documentado**; colocado
    aqui na auditoria de 30/09/2026.
    `ESTOQUE_SEG_EFETIVO = MAIOR(Estq. Segurança, Cons. Médio × Dias de segurança ÷ 30)`.
    A ideia é não confiar só no `ESTQ_SEG` cadastrado (frequentemente zerado): se o item tem
    cobertura de segurança em dias cadastrada, converte esses dias em quantidade usando o
    consumo médio **mensal** (por isso o `÷ 30`). É a única coisa que usa `DIAS_POLITICA`, e
    alimenta o passo 1 da `NEC_PROD_POLITICA` (item 14). Fórmula adaptada.

18. **Procedência** (`PROCEDENCIA`) — `CLI_ITENS_VW.ITEG_TP_ITEM`
    (`FOCCO3I.TITENS_ENGENHARIA.TP_ITEM`): `'F'` fabricado / `'C'` comprado etc. Só exibição/
    filtro de tela, não entra em fórmula. Também não estava documentado antes de 30/09/2026.

## Resumo — o que é dado real cadastrado vs. o que é fórmula adaptada

| #   | Coluna                  | Tipo                                           |
| --- | ----------------------- | ---------------------------------------------- |
| 1   | Estoque                 | Dado real (função de saldo)                    |
| 2   | Ordens                  | Dado real (ordens + pedidos de compra abertos) |
| 3   | Demandas (`PEDIDOS_VENDA`) | Dado real                                   |
| 4   | Previsão                | Dado real (cadastro de previsão)               |
| 5   | Cons. Médio             | Dado real (cadastrado)                         |
| 6   | TR                      | Dado real (cadastrado)                         |
| 7   | L Min                   | Dado real (cadastrado)                         |
| 8   | Lt. múltiplo            | Dado real (cadastrado, `LOTE_MULT`)            |
| 9   | Dias de segurança       | Dado real (cadastrado, `ITPL_COB_SEG`) — entra no item 17 |
| 10  | Estq. Segurança         | Dado real (cadastrado)                         |
| 11  | Projeção Estoque (Qtde) | **Fórmula adaptada**                           |
| 12  | Cobertura Mês           | **Fórmula adaptada**                           |
| 13  | Nec. Produção           | **Fórmula adaptada**                           |
| 14  | Nec. Prod. Política     | **Fórmula adaptada**                           |
| 15  | Data Sugerida (LP)      | **Fórmula adaptada**                           |
| 16  | Méd. NFS 3M             | Dado real (faturamento, só exibição)           |
| 17  | Estq. Seg. Efetivo      | **Fórmula adaptada**                           |
| 18  | Procedência             | Dado real (cadastrado, só exibição)            |

Os itens marcados como "fórmula adaptada" (11 a 15 e 17) são os pontos mais importantes para o
PCP validar — não são fórmulas oficiais do FOCCO3I/OTIMIZA, foram construídas para tentar
reproduzir o comportamento da tela do outro sistema.
