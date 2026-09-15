# Auditoria: divergência de Faturamento (nosso R$ 390,5k vs oficial R$ 405,4k) — Setembro/2026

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
