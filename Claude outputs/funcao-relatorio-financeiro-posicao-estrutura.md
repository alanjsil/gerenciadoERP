# Relatório Financeiro da Posição por Estrutura

> **Verificado em 2026-09-30:** implementado e fiel ao código.

Implementado em 2026-09-30 (commit `987ad3c`, que trouxe junto a última revisão deste documento).
Documento vivo — descreve o estado atual do recurso.

Auditoria de 30/09/2026, item por item: o endpoint existe com esse path e esses parâmetros, as duas
queries de NF usam o `ROW_NUMBER()` descrito, a conversão `VLR_TOTAL / QTDE_CORRIGIDA` está no SQL,
a política de lote (`max(falta, LOTE_MIN)` + `ceil` no múltiplo) está no Python, e no frontend
existem a flag `relatorioFinanceiro: true`, o botão `relatorios-btnFinanceiro` e as três funções
citadas. Nenhuma divergência encontrada.

## O que é

Botão **"Relatório"** no relatório "Posição de Planejamento por Estrutura"
(`ppcpPosicaoEstrutura`). Abre uma aba nova, formatada para impressão em A4 retrato, com o
resumo financeiro da produção que o usuário acabou de planejar:

1. **Faturamento esperado** — quantidade a produzir de cada máquina raiz × preço unitário da
   **última NF de saída** daquele item.
2. **Custo de matérias-primas a comprar** — apenas os componentes **comprados**
   (`TIPO_ITEM = 'C'`) com **saldo negativo**, × preço unitário da **última NF de entrada**,
   agrupados por fornecedor. A quantidade cobrada é a de **compra**, não a de falta: respeita
   `LOTE_MIN` e `LOTE_MULT` (falta 2 parafusos, lote mínimo 100 → compra 100). A coluna
   "A Comprar" fica destacada quando o lote elevou a quantidade acima da necessidade.

A escolha de "última NF" (e não custo padrão nem pedido em aberto) foi decisão explícita do
usuário: o preço praticado de fato na última movimentação, tanto na venda quanto na compra.

O relatório **não** traz bloco de margem (margem bruta / margem percentual): existiu na primeira
versão e foi removido a pedido do usuário. Os dois totais que importam já aparecem no rodapé das
respectivas seções.

## Backend — `GET /api/ppcp/relatorio-financeiro`

Em [`../oracle_server.py`](../oracle_server.py) a partir da **linha 1705**, logo após
`ppcp_posicao_itens` e os helpers `_consultar_em_lotes` / `_agrupar_quantidades`.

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
TITENS` (mesma cadeia de `fiscal_notas_entrada`), fornecedor em `TFORNECEDORES.DESCRICAO`.
- **Planejamento**: `TITENS → TITENS_EMPR → TITENS_ESTOQUE` (+ `TITENS_PLANEJAMENTO` e
  `TUNID_MED`), para `LOTE_MIN`, `LOTE_MULT` e a unidade de estoque.

### Unidade de medida: a armadilha do "preço por cento"

`TITENS_NFE.PRECO_UNIT` é por unidade de **compra**, que muitas vezes não é a unidade de
**estoque**. Parafuso é cotado por CT (cento) e consumido por UN: a NF traz `QTDE = 4 CT` a
R$ 42,09, enquanto o netting devolve a falta em peças. Multiplicar a falta pelo `PRECO_UNIT` cru
inflava o custo em 100× — foi o primeiro comportamento entregue e estava errado.

A correção **não** usa `FOCCO3I.TCONVERSOES`, e sim a própria linha da nota:

```
preço por unidade de estoque = VLR_TOTAL / QTDE_CORRIGIDA
```

`QTDE_CORRIGIDA` é a `QTDE` já convertida para a unidade de estoque (4 CT → 400 UN). Duas razões
para preferir isso à tabela de conversão:

1. **Não precisa de grant novo.** O usuário da app (`PPCP_MAZI_CONSULTA`) tem `SELECT` explícito
   em tudo que o endpoint usa, mas **não** em `TCONVERSOES` — e a decisão foi não mexer em
   privilégio de produção.
2. **É mais correto.** `TCONVERSOES` mapeia par-de-unidades → taxa, globalmente. Medido em 24
   meses de notas: `CX → UN` varia de **5 a 24** (caixa tem tamanho diferente por item) e
   `KG → UN` de **0,06 a 7,4**. Uma taxa global erraria nesses casos; a linha da nota acerta
   sempre, porque é específica do item.

Como o fator nunca é fixado em código, qualquer unidade funciona sozinha — confirmado em produção:
`MI → UN` = 1000, `CT → MI` = 0,1, `TB → L` = 200, `FD → UN` = 72.

Se `QTDE_CORRIGIDA` vier zero/nulo, o item cai no grupo "sem preço" em vez de gerar um valor
duvidoso.

Detalhes que não são óbvios:

- **`LOTE_MIN`/`LOTE_MULT` estão na unidade de estoque**, a mesma do netting — por isso dá pra
  comparar direto com a falta, sem conversão. A política aplicada é
  `max(falta, LOTE_MIN)` e, se `LOTE_MULT > 0`, arredonda pra cima no múltiplo.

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

## Frontend — [`../public/js/janelas/relatorios.js`](../public/js/janelas/relatorios.js) + [`../public/index.html`](../public/index.html)

Botão `relatorios-btnFinanceiro` na `.relatorios-toolbar` do `index.html`, ao lado do
`relatorios-btnImprimir`. Visibilidade controlada (em `atualizarVisibilidadeFinanceiro()`) pela
flag declarativa `relatorioFinanceiro: true` na entrada `ppcpPosicaoEstrutura` do `RELATORIOS` —
mesmo padrão de `imprimivelComoEstrutura`. Só aparece quando há linhas carregadas
(`dadosAtuais.linhas.length`).

- `itensRaizFinanceiro()` — usa `itensAcumulados` quando o usuário montou lista pelo
  Adicionar/Calcular; senão cai no item único do formulário.
- `itensFaltaFinanceiro()` — lê **`dadosAtuais.linhas`**, os dados completos do último fetch, e
  não `linhasFiltradas()`: a falta de matéria-prima existe independente do filtro de tela que o
  usuário deixou ligado. **É aqui (frontend), não no endpoint, que mora o filtro
  `TIPO_ITEM === "C" && SALDO < 0`** — o backend só recebe a lista pronta e resolve preço.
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
- Lote e unidade conferidos linha a linha no mesmo cenário: `40.020.1215` com falta 2 UN e lote
  mínimo 100 passa a comprar 100; `40.020.0008` com falta 159 UN sai a R$ 0,4209/UN (derivado de
  R$ 42,09/CT) totalizando R$ 66,92, contra os R$ 6.692,31 da versão com o bug de 100×.
- Preço unitário abaixo de R$ 1 é exibido com 4 casas, senão a linha não fecha na conferência
  (159 × R$ 0,42 = R$ 66,78, mas o total real é R$ 66,92).

## Pontos ainda em aberto (levantados na auditoria de 30/09/2026)

Nada aqui é bug; são limites conhecidos que o documento já cita de passagem e que o usuário pode
querer resolver um dia:

- **Sem quebra por máscara no preço.** O preço vem da NF mais recente do `COD_ITEM`,
  independentemente do `TMASC_ITEM_ID`. Se variantes do mesmo código tiverem preço muito diferente,
  o faturamento esperado erra.
- **"Última NF" sem janela de tempo.** Uma NF de dois anos atrás vale como preço atual. Não há
  aviso de preço velho na tela — só a data (`dt_ultima_nf`), que o usuário tem que olhar.
- **O bloco de margem foi removido a pedido do usuário** — se voltar a ser pedido, o cálculo é
  trivial com os dois totais que o endpoint já devolve (`faturamento_total`, `custo_mp_total`).
- **Só componentes comprados (`TIPO_ITEM = 'C'`) com saldo negativo entram no custo.** Falta de
  item fabricado não gera custo nenhum no relatório (nem mão de obra, nem custo de conversão).
- **Não há teste automatizado** para `/api/ppcp/relatorio-financeiro` em `tests/test_endpoints.py`
  (a validação registrada acima foi manual + Playwright).
