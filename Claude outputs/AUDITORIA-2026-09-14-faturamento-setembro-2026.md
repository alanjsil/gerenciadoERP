# Auditoria: divergência de Faturamento (nosso R$ 390,5k vs oficial R$ 405,4k) — Setembro/2026

> **Revisão de status — 2026-09-30:** Documento 100% histórico — a correção segue integralmente no código, nenhum achado aberto.
>
> - `FATURAMENTO_TOTAL_SQL = "tn.VLR_CONTABIL"` — **corrigido e mantido**: `oracle_server.py:2270`, somado em `/api/fiscal/faturamento-mensal` (`oracle_server.py:2300`).
> - `FATURAMENTO_VALOR_SQL` (produto líquido) preservada nos rankings — **corrigido e mantido**: definida em `oracle_server.py:2264`, usada em `-por-produto` (`:2370`), `-por-mascara` (`:2408`) e `-detalhado` (`:2448`).
> - Constantes de decomposição `FATURAMENTO_IMPOSTO_SQL`/`FRETE`/`OUTRAS_DESPESAS` — **corrigido e mantido**: `oracle_server.py:2279-2282`.
> - `GET /api/fiscal/faturamento-resumo-mes` — **corrigido e mantido**: `oracle_server.py:2313-2331`.
> - 4 cards + rodapé no frontend — **corrigido e mantido**: `public/index.html:848-869`, CSS em `public/css/gerenciador.css:1905-1960`, carga em `public/js/janelas/relatorios.js:1877` (`carregarFaturamentoResumoMes`).

**Data:** 14/09/2026
**Arquivos alterados:** `oracle_server.py`, `public/index.html`, `public/css/gerenciador.css`,
`public/js/janelas/relatorios.js`
**Escopo:** janela Relatórios → Faturamento (`/api/fiscal/faturamento-*`)

## Problema relatado

O card/gráfico de Faturamento do dashboard mostrava ~R$ 390,5k para setembro/2026, enquanto o
relatório oficial exportado do ERP ("Intermediador de fontes de dados de widgets") mostrava
R$ 405.362,36 para o mesmo mês.

## Causa raiz

Não era problema de filtro perdendo notas — as duas fontes trazem exatamente as mesmas 127 linhas
de item de NF em setembro. A diferença estava em qual campo de valor a query somava:

- `FATURAMENTO_VALOR_SQL` (usada no total do dashboard) soma `tn.VLR_LIQ` líquido de
  desconto/reduções de zona franca — o valor líquido do **produto**, sem frete nem IPI.
- O "oficial" do Otimiza é `tn.VLR_CONTABIL` (`TITENS_NFS.VLR_CONTABIL`) — o valor contábil/total
  da nota, que inclui frete e IPI.

Confirmado contra o banco em produção (`TITENS_NFS`, linhas de exemplo): `VLR_CONTABIL = VLR_LIQ +
VLR_IPI + VLR_FRETE` (mais `VLR_SEG` + `VLR_DESP_ACES` + `VLR_SUB_ICMS` quando existirem — zero na
amostra). Reconciliado item a item contra o export oficial de setembro/2026: diferença agregada
zero. ICMS já vem embutido no valor do produto (praxe fiscal — não é somado "por fora").

## Correção aplicada

Em `oracle_server.py` (função helpers antes de `primeiro_dia_meses_atras`):

- Nova constante `FATURAMENTO_TOTAL_SQL = "tn.VLR_CONTABIL"` — o valor que bate com o oficial.
- Novas constantes `FATURAMENTO_IMPOSTO_SQL` (IPI+ICMS, informativo), `FATURAMENTO_FRETE_SQL`
  (`VLR_FRETE`) e `FATURAMENTO_OUTRAS_DESPESAS_SQL` (residual: `TOTAL - produtos - IPI - frete`,
  cobre seguro/despesas acessórias/ICMS-ST/ajustes de ZF).
- `/api/fiscal/faturamento-mensal` agora soma `FATURAMENTO_TOTAL_SQL` em vez de
  `FATURAMENTO_VALOR_SQL` — o total mensal do gráfico passa a bater com o oficial do ERP.
- `FATURAMENTO_VALOR_SQL` (produto líquido) continua sendo usada, sem mudança, nos rankings
  `/api/fiscal/faturamento-por-produto`, `-por-mascara` e `-detalhado` — faz mais sentido rankear
  produto por receita líquida de produto do que pelo valor contábil com frete/IPI embutidos.
- Novo endpoint `GET /api/fiscal/faturamento-resumo-mes` (params opcionais `dt_ini`/`dt_fim`,
  default = mês corrente) retornando `{produtos, impostos, ipi, icms, frete, outras_despesas,
total}` — produtos + IPI + frete + outras_despesas fecha exatamente com `total`.

No frontend (`public/index.html` + `relatorios.js`), acima do `<canvas id="faturamento-chartMensal">`
foram adicionados 4 cards (Faturamento produtos / Impostos IPI+ICMS / Frete / Outras despesas) e uma
linha de rodapé com o período e o Faturamento total oficial, alimentados pelo novo endpoint. Estilos
em `gerenciador.css` (`.faturamento-resumo-grid`/`.faturamento-resumo-card`).
