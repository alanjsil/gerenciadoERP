# Relatório Financeiro da Posição por Estrutura

Implementado em 2026-09-30. Documento vivo — descreve o estado atual do recurso.

## O que é

Botão **"Relatório"** no relatório "Posição de Planejamento por Estrutura"
(`ppcpPosicaoEstrutura`). Abre uma aba nova, formatada para impressão em A4 retrato, com o
resumo financeiro da produção que o usuário acabou de planejar:

1. **Faturamento esperado** — quantidade a produzir de cada máquina raiz × preço unitário da
   **última NF de saída** daquele item.
2. **Custo de matérias-primas a comprar** — apenas os componentes **comprados**
   (`TIPO_ITEM = 'C'`) com **saldo negativo**, × preço unitário da **última NF de entrada**,
   agrupados por fornecedor.

A escolha de "última NF" (e não custo padrão nem pedido em aberto) foi decisão explícita do
usuário: o preço praticado de fato na última movimentação, tanto na venda quanto na compra.

O relatório **não** traz bloco de margem (margem bruta / margem percentual): existiu na primeira
versão e foi removido a pedido do usuário. Os dois totais que importam já aparecem no rodapé das
respectivas seções.

## Backend — `GET /api/ppcp/relatorio-financeiro`

Em `oracle_server.py`, logo após `ppcp_posicao_itens`.

| Parâmetro     | Formato                                                 |
| ------------- | ------------------------------------------------------- |
| `empresa_id`  | int, default 1                                          |
| `itens_raiz`  | JSON: `[{"cod_item": "...", "quantidade": N}, ...]`     |
| `itens_falta` | JSON: `[{"cod_item": "...", "saldo_negativo": N}, ...]` |

**O endpoint não recalcula o netting.** O frontend já tem a tabela explodida na tela, então ele
manda pronto quem é raiz e quem está faltando; aqui só se resolve preço e fornecedor. Isso evita
rodar `CLI_AUX_EP_PR` uma segunda vez só para gerar o relatório.

Duas queries, ambas usando `ROW_NUMBER() OVER (PARTITION BY COD_ITEM ORDER BY <data> DESC)` para
pegar só a NF mais recente por item:

- **Venda**: `TNFS_SAIDA → TITENS_NFS → TTIPOS_NF → TITENS_COMERCIAL → TITENS_EMPR → TITENS`,
  filtrando `SIT_NF <> 'C' AND RECEITA = 1` (as mesmas constantes `FATURAMENTO_FILTRO_RECEITA`
  usadas pelos relatórios de faturamento). Preço em `TITENS_NFS.PRECO_UNIT`.
- **Compra**: `TNFS_ENTRADA → TITENS_NFE → TFORNECEDORES → TITENS_SUPRIMENTOS → TITENS_EMPR →
TITENS` (mesma cadeia de `fiscal_notas_entrada`). Preço em `TITENS_NFE.PRECO_UNIT`, fornecedor em
  `TFORNECEDORES.DESCRICAO`.

Detalhes que não são óbvios:

- **`_consultar_em_lotes`** existe porque o Oracle não aceita mais de 1000 expressões num `IN` —
  uma explosão de estrutura grande passa disso. Os códigos vão sempre como bind variable
  (`:cod0`, `:cod1`, ...); nada é interpolado no SQL.
- Lista vazia **pula** a query correspondente: `IN ()` é erro de sintaxe no Oracle.
- `_agrupar_quantidades` deduplica por `cod_item` somando as quantidades — o mesmo código pode vir
  repetido na lista do frontend.
- Item sem NF: na venda vem `preco_unit: null` e total 0; na compra cai no grupo `sem_preco`, que
  o relatório mostra à parte e **não** soma no custo total.
- Nenhum filtro por máscara (`TMASC_ITEM_ID`): o preço vem da NF mais recente do código,
  independente da variante. Se preços divergirem muito por máscara, isso precisará de ajuste.

## Frontend — `public/js/janelas/relatorios.js` + `public/index.html`

Botão `relatorios-btnFinanceiro` na `.relatorios-toolbar` do `index.html`, ao lado do
`relatorios-btnImprimir`. Visibilidade controlada pela flag declarativa `relatorioFinanceiro: true`
na entrada do `RELATORIOS` — mesmo padrão de `imprimivelComoEstrutura`. Só aparece quando há
linhas carregadas.

- `itensRaizFinanceiro()` — usa `itensAcumulados` quando o usuário montou lista pelo
  Adicionar/Calcular; senão cai no item único do formulário.
- `itensFaltaFinanceiro()` — lê **`dadosAtuais.linhas`**, os dados completos do último fetch, e
  não `linhasFiltradas()`: a falta de matéria-prima existe independente do filtro de tela que o
  usuário deixou ligado.
- `htmlRelatorioFinanceiro()` — monta a página inteira; todo texto vindo do servidor passa por
  `esc()`.

**A aba é aberta antes do `await`**, com um placeholder "Gerando relatório...", e só depois
preenchida. Se o `window.open` ficasse depois do fetch, o navegador não trataria mais a chamada
como resposta ao clique e bloquearia o pop-up — o `fetchComTimeout` desta app tem timeout de 60s,
bem acima da janela de user activation (~5s no Chrome).

**Todas as tabelas usam `table-layout:fixed` e o mesmo `<colgroup>`** (15/43/12/15/15%). Sem isso
cada tabela se auto-dimensiona pelo próprio conteúdo e as colunas numéricas caem em posições
diferentes de um fornecedor para o outro — foi exatamente o que aconteceu na primeira versão. A
tabela de "Sem preço cadastrado" tem só 3 colunas de conteúdo, mas mantém as 5 células (duas
vazias) justamente para continuar alinhada com as demais. O `body` também tem `max-width:182mm`
centralizado, revertido para largura total dentro de `@media print`: sem isso a aba abre na largura
inteira do monitor e as colunas esticam, sem relação com o A4 que vai sair na impressora.

## Validação feita

- Endpoint testado contra o Oracle de produção pelo usuário restrito da app
  (`PPCP_MAZI_CONSULTA`) — os grants nas tabelas de NF existem. Retornou dados reais corretos.
- Casos de borda: listas vazias → 200 com totais zerados; JSON malformado → 400 `json_invalido`;
  item inexistente → `preco_unit: null` / grupo `sem_preco`.
- Gerador de HTML testado em Node com a resposta real: formatação pt-BR/BRL, travessão quando não
  há preço, e escape de HTML confirmado contra tentativa de injeção no nome do fornecedor.
- **Testado no navegador via Playwright** (item `ESTM24`, máscara EXT, quantidade 20): botão
  aparece após a busca, aba abre, relatório renderiza com dados reais, colunas alinhadas entre as
  tabelas, zero erro ou aviso no console.
