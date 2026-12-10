# Relatório Financeiro da Posição por Estrutura

Resumo financeiro (faturamento esperado e custo das matérias-primas a comprar) gerado a partir do relatório "Posição de
Planejamento por Estrutura": a rota `GET /api/ppcp/relatorio-financeiro`, as regras de preço/lote/unidade e a página de impressão.

**Última revisão:** 2026-12-09 — caminhos atualizados (`backend/main.py`, `web/gerenciador/`); consultas, chaves da resposta e funções
do front conferidas sem divergência; "sem teste automatizado" corrigido (há testes em `tests/test_rotas_complementares.py`).

## Índice

- [O que é](#o-que-é)
- [Backend — `GET /api/ppcp/relatorio-financeiro`](#backend--get-apippcprelatorio-financeiro)
  - [Unidade de medida: a armadilha do "preço por cento"](#unidade-de-medida-a-armadilha-do-preço-por-cento)
  - [Regras de cálculo](#regras-de-cálculo)
  - [Resposta](#resposta)
- [Frontend — `relatorios.js` + `index.html`](#frontend--relatoriosjs--indexhtml)
- [Limites conhecidos](#limites-conhecidos)

> **Verificado em 2026-10-29** contra `ppcp_relatorio_financeiro` em
> [`../backend/main.py`](../backend/main.py) (desde 2026-10-27 as rotas moram no `main.py`; o `oracle_server.py`
> ficou só com a infraestrutura) e contra as funções do relatório em
> [`../web/gerenciador/js/janelas/relatorios.js`](../web/gerenciador/js/janelas/relatorios.js) (caminhos atualizados em 2026-12-09,
> depois da reorganização de pastas de 2026-12-07). Pendências em [Ações pendentes](<../Ações pendentes.md>), seção 6.

## O que é

Botão **"Relatório"** no relatório "Posição de Planejamento por Estrutura" (`ppcpPosicaoEstrutura`).
Abre uma aba nova, formatada para impressão em A4 retrato, com o resumo financeiro da produção que o
usuário acabou de planejar:

1. **Faturamento esperado** — quantidade a produzir de cada máquina raiz × preço unitário da
   **última NF de saída** daquele item.
2. **Custo de matérias-primas a comprar** — apenas os componentes **comprados** (`TIPO_ITEM = 'C'`)
   com **saldo negativo**, × preço unitário da **última NF de entrada**, agrupados por fornecedor. A
   quantidade cobrada é a de **compra**, não a de falta: respeita `LOTE_MIN` e `LOTE_MULT` (falta 2
   parafusos, lote mínimo 100 → compra 100). A coluna "A Comprar" é destacada quando o lote elevou a
   quantidade acima da necessidade.

O preço é o praticado de fato na última movimentação (venda e compra) — decisão do usuário, em vez de
custo padrão ou pedido em aberto.

O relatório **não** traz bloco de margem; os dois totais (`faturamento_total` e `custo_mp_total`) já
aparecem no rodapé das respectivas seções.

## Backend — `GET /api/ppcp/relatorio-financeiro`

Em [`../backend/main.py`](../backend/main.py), função `ppcp_relatorio_financeiro`, logo após os
helpers `_consultar_em_lotes` e `_agrupar_quantidades`.

| Parâmetro     | Formato                                                 |
| ------------- | ------------------------------------------------------- |
| `empresa_id`  | int, default 1                                          |
| `itens_raiz`  | JSON: `[{"cod_item": "...", "quantidade": N}, ...]`     |
| `itens_falta` | JSON: `[{"cod_item": "...", "saldo_negativo": N}, ...]` |

JSON malformado devolve 400 `json_invalido`.

**O endpoint não recalcula o netting.** O frontend já tem a tabela explodida na tela e manda pronto
quem é raiz e quem está faltando; aqui só se resolve preço, fornecedor e política de lote. Isso evita
rodar `CLI_AUX_EP_PR` uma segunda vez.

Três consultas, todas filtradas por `empresa_id` e com os códigos como bind variables:

- **Venda** (`sql_saida`): `TNFS_SAIDA → TITENS_NFS → TTIPOS_NF → TITENS_COMERCIAL → TITENS_EMPR →
TITENS`, com `SIT_NF <> 'C' AND RECEITA = 1` (mesmo critério de `FATURAMENTO_FILTRO_RECEITA` dos
  relatórios de faturamento). Preço em `TITENS_NFS.PRECO_UNIT`.
- **Compra** (`sql_entrada`): `TNFS_ENTRADA → TITENS_NFE → TFORNECEDORES → TITENS_SUPRIMENTOS →
TITENS_EMPR → TITENS` (mesma cadeia de `fiscal_notas_entrada`, sem o `TTIPOS_NF_ENT`), fornecedor em
  `TFORNECEDORES.DESCRICAO`, data em `DT_ENT`. Traz também a unidade da NF (`TUNID_MED`) e o preço já
  convertido (abaixo).
- **Planejamento** (`sql_planejamento`): `TITENS → TITENS_EMPR → TITENS_ESTOQUE` (+
  `TITENS_PLANEJAMENTO` e `TUNID_MED`), para `LOTE_MIN`, `LOTE_MULT` e a unidade de estoque.

As consultas de venda e compra usam `ROW_NUMBER() OVER (PARTITION BY COD_ITEM ORDER BY <data> DESC)`
para pegar só a NF mais recente por item. Cada consulta só roda se a lista correspondente não estiver
vazia (`IN ()` é erro de sintaxe no Oracle); lista vazia devolve 200 com totais zerados.

### Unidade de medida: a armadilha do "preço por cento"

`TITENS_NFE.PRECO_UNIT` é por unidade de **compra**, que muitas vezes não é a de **estoque**. Parafuso
é cotado por CT (cento) e consumido por UN: a NF traz `QTDE = 4 CT` a R$ 42,09, enquanto o netting
devolve a falta em peças. Multiplicar a falta pelo `PRECO_UNIT` cru inflaria o custo em 100×.

A conversão usa a própria linha da nota, **não** `FOCCO3I.TCONVERSOES`:

```
preço por unidade de estoque = VLR_TOTAL / QTDE_CORRIGIDA
```

`QTDE_CORRIGIDA` é a `QTDE` já convertida para a unidade de estoque (4 CT → 400 UN). Motivos:

1. **Sem grant novo.** O usuário da aplicação tem `SELECT` explícito no que o endpoint usa, mas não em
   `TCONVERSOES`, e a decisão foi não mexer em privilégio de produção.
2. **Mais correto.** `TCONVERSOES` mapeia par-de-unidades → taxa de forma global, mas a taxa varia por
   item (`CX → UN` de 5 a 24; `KG → UN` de 0,06 a 7,4 em 24 meses de notas). A linha da nota é
   específica do item e acerta sempre.

Se `QTDE_CORRIGIDA` vier zero/nulo (`NULLIF` → `NULL`), o item cai no grupo `sem_preco` em vez de
gerar um valor duvidoso. O preço bruto da NF e a unidade (`preco_nf`, `um_nf`) seguem na resposta
como referência para a tela.

### Regras de cálculo

- **Política de compra** (no Python): `qtde_comprar = max(falta, LOTE_MIN)` e, se `LOTE_MULT > 0`,
  arredonda para cima no múltiplo (`ceil(qtde_comprar / lote_mult - 1e-9) × lote_mult`).
  `LOTE_MIN`/`LOTE_MULT` estão na unidade de estoque, a mesma do netting, então comparam direto com a
  falta.
- `valor_total = qtde_comprar × preco_unit` (preço por unidade de estoque).
- **`_consultar_em_lotes`** divide os códigos em lotes de 1000 (`LIMITE_IN_ORACLE`), porque o Oracle
  não aceita mais expressões num `IN`; uma explosão de estrutura grande passa disso.
- **`_agrupar_quantidades`** deduplica por `cod_item` somando as quantidades (o mesmo código pode vir
  repetido do frontend) e ignora entradas sem código ou com quantidade inválida.
- **Item sem NF**: na venda, `preco_unit: null` e total 0; na compra, entra em `sem_preco`, que o
  relatório mostra à parte e **não** soma no custo total.
- **Sem filtro por máscara** (`TMASC_ITEM_ID`): o preço vem da NF mais recente do código,
  independentemente da variante.

### Resposta

```
{ "maquinas":      [{cod_item, descricao, quantidade, preco_unit, valor_total, dt_ultima_nf}],
  "faturamento_total": N,
  "fornecedores":  [{fornecedor, itens: [{cod_item, descricao, qtde_falta, lote_min, qtde_comprar,
                     um_estoque, preco_unit, preco_nf, um_nf, valor_total, dt_ultima_nf}], subtotal}],
  "custo_mp_total": N,
  "sem_preco":     [{cod_item, descricao, qtde_falta, lote_min, qtde_comprar, um_estoque}] }
```

Fornecedores ordenados pelo subtotal, do maior para o menor. Esta rota **não** segue o contrato
`{columns, rows, count}`.

## Frontend — `relatorios.js` + `index.html`

Arquivos: [relatorios.js](../web/gerenciador/js/janelas/relatorios.js) e [index.html](../web/gerenciador/index.html).

Botão `relatorios-btnFinanceiro` na `.relatorios-toolbar` do `index.html`, ao lado do
`relatorios-btnImprimir`. `atualizarVisibilidadeFinanceiro()` o mostra só quando o relatório atual tem
a flag declarativa `relatorioFinanceiro: true` (hoje só `ppcpPosicaoEstrutura`) e há linhas
carregadas.

- `itensRaizFinanceiro()` — usa `itensAcumulados` quando o usuário montou lista pelo
  Adicionar/Calcular; senão cai no item único do formulário (`cod_item` + `quantidade`).
- `itensFaltaFinanceiro()` — lê **`dadosAtuais.linhas`** (dados completos do último fetch), não
  `linhasFiltradas()`: a falta de matéria-prima existe independente do filtro de tela. **É aqui, não
  no endpoint, que mora o filtro `TIPO_ITEM === "C" && SALDO < 0`**; o backend só recebe a lista
  pronta (com `saldo_negativo` em valor absoluto).
- `htmlRelatorioFinanceiro(data)` — monta a página inteira; todo texto vindo do servidor passa por
  `esc()`. Preços unitários abaixo de R$ 1 usam `moedaBRPrecisa` (4 casas), senão a linha não fecha
  na conferência; quando a unidade da NF difere da de estoque, o preço da NF aparece como referência
  (`R$ x/CT`) sob o preço unitário.
- `gerarRelatorioFinanceiro()` — dispara o fetch e imprime a aba (`janela.print()` no `onload`).

**A aba é aberta antes do `await`**, com um placeholder "Gerando relatório...", e só depois
preenchida. Se o `window.open` ficasse depois do fetch, o navegador não trataria mais a chamada como
resposta ao clique e bloquearia o pop-up (o `fetchComTimeout` tem timeout de 60 s, bem acima da janela
de user activation, ~5 s no Chrome). Pop-up bloqueado ou erro no fetch mostram mensagem no `feedback`
e fecham a aba.

**Layout das tabelas:** todas usam `table-layout:fixed` com `<colgroup>` fixo para as colunas
numéricas caírem no mesmo lugar de um fornecedor para o outro:

- Faturamento (`COLS_MAQ`, 5 colunas): 15/43/12/15/15 %.
- Matérias-primas (`COLS_MP`, 7 colunas: Código, Descrição, Falta, Lote mín., A Comprar, Preço unit.,
  Total): 13/31/11/9/12/12/12 %. A tabela "Sem preço cadastrado" reutiliza o mesmo `COLS_MP` e
  cabeçalho, com "—" nas colunas de preço.

O `body` tem `max-width:182mm` centralizado, revertido para largura total em `@media print`, para a
visualização na tela bater com a caixa do A4.

## Limites conhecidos

- **Sem quebra por máscara no preço.** Se variantes do mesmo código tiverem preço muito diferente, o
  faturamento esperado e o custo erram.
- **"Última NF" sem janela de tempo.** Uma NF antiga vale como preço atual; não há aviso de preço
  velho, só a data (`dt_ultima_nf`) na resposta.
- **Só componentes comprados (`TIPO_ITEM = 'C'`) com saldo negativo entram no custo.** Falta de item
  fabricado não gera custo nenhum (nem mão de obra, nem custo de conversão).
- **Sem bloco de margem.** Se for pedido, o cálculo é trivial com `faturamento_total` e
  `custo_mp_total`.
- **O texto da seção "Sem preço cadastrado"** diz que não há NF de entrada histórica, mas o item
  também cai ali quando a NF existe e `QTDE_CORRIGIDA` é zero/nula.
- ~~**Não há teste automatizado** para `/api/ppcp/relatorio-financeiro` em `tests/` (nem de front).~~ Desde 2026-12-02 há testes em
  [tests/test_rotas_complementares.py](../tests/test_rotas_complementares.py): JSON inválido (400), listas vazias sem tocar no banco,
  cálculo com lote mínimo/múltiplo e item sem preço (offline) e o contrato ao vivo. Continua sem teste de front.
