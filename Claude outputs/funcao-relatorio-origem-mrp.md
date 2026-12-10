# Relatório Origem das Demandas do MRP

Relatórios > **Perfil do Item** > "Origem das Demandas do MRP" (ao lado de "Perfil do Item (por Plano)").
Para cada compra planejada (**OCP**) do último cálculo de um plano de MRP, mostra **quem gerou a
necessidade**: a OF que consome o material, a OF que consome essa OF, e assim por diante até o produto
final, o pedido de venda ou a demanda de topo.

**Última revisão:** 2026-12-09 — caminhos atualizados (`backend/main.py`, `web/gerenciador/`); rota, constantes (`_OMRP_TTL_S`/`ORIGEM_MRP_TTL_S`,
`_OMRP_MAX_NIVEIS`), funções `_omrp_*`, chaves de `localStorage`, `cargaToken`/timeout e nome do teste de `TORDENS` conferidos; tabela
"Onde está" consertada (o `|` de `OCP|OFP` quebrava a coluna).

## Índice

- [Onde está](#onde-está)
- [Como a origem é descoberta (a inferência)](#como-a-origem-é-descoberta-a-inferência)
  - [Por que é "inferência"](#por-que-é-inferência)
  - [Quão confiável é (medido nos planos 10 e 25, empresa 1)](#quão-confiável-é-medido-nos-planos-10-e-25-empresa-1)
- [Contrato da rota](#contrato-da-rota)
- [Desempenho: lição da busca em `TORDENS`](#desempenho-lição-da-busca-em-tordens)
- [Frontend](#frontend)
- [Testes](#testes)
- [Pendências e ideias](#pendências-e-ideias)

Um seletor no topo troca o assunto do relatório: **Compras planejadas (OCP)** ou **Fabricação planejada (OFP)**.
No modo OFP a própria ordem planejada é a raiz da cadeia: seus pais são as demandas do item dela na data de
fim (`DD` com OF → sobe de OF em OF; `DC`/`DE`/`DP`/`DI` → pedido/demanda; nenhuma → reposição de estoque).
Abas, filtros, KPIs e Excel valem para o tipo escolhido (a escolha fica em `localStorage`, `mazi_omrp_tipo`).
O **plano oficial é o 10**: é o padrão da tela e o usado nos testes ao vivo.

Criado em 2026-11-04 a partir do MVP `origem-mrp.html` (página avulsa, já removida). Atualizado no mesmo dia
com a correção de desempenho da consulta em `TORDENS` e com os testes.

## Onde está

| Camada   | Arquivo                                                                                                                                                                      |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rota     | [backend/main.py](../backend/main.py), região `Rotas: Origem das demandas do MRP` — `GET /api/perfil-item/origem-mrp?plano=&empresa_id=&forcar=&tipo=OCP\|OFP`               |
| Janela   | [relatorios-origem-mrp.js](../web/gerenciador/js/janelas/relatorios-origem-mrp.js) (`window.RelatorioOrigemMrp`, `abrir()`/`voltar()`)                                       |
| HTML     | seção `#relatorios-origem-mrp` dentro de `#relatorios-container`, em [index.html](../web/gerenciador/index.html) (ids com prefixo `omrp-`)                                    |
| CSS      | [gerenciador.css](../web/gerenciador/css/gerenciador.css) (classes `omrp-*`; só variáveis de tema, claro e escuro; arquivo minificado em uma linha)                           |
| Excel    | [xlsx-simples.js](../web/gerenciador/js/xlsx-simples.js) (`window.XlsxSimples.montar(abas)`), gerador de .xlsx sem biblioteca, reutilizável                                   |
| Registro | [relatorios.js](../web/gerenciador/js/janelas/relatorios.js): `{ id: "perfilItemOrigemMrp", grupo: "Perfil do Item", dashboard: "origemMrp" }` + clique no hub (`montarHub`) |
| Testes   | [tests/test_origem_mrp.py](../tests/test_origem_mrp.py)                                                                                                                      |

O relatório é do tipo "dashboard" do hub (como Análise de Estoque e Calendário de Máquinas): entrada em
`RELATORIOS` com `dashboard: "<nome>"`, seção própria no `index.html` e módulo que expõe `abrir()`. O
`montarHub()` chama `window.RelatorioOrigemMrp.abrir()`. **Somente leitura** e **sem senha**.

## Como a origem é descoberta (a inferência)

A fonte é `FOCCO3I.TPERFIL_ITENS`: as linhas gravadas pelo último cálculo do MRP de cada plano (`PLANO_ID`).
Cada linha é um evento de um item (`ITPL_ID`) numa data (`DT_FIM`), com `TIPO_ORD_DEM`:

| Tipo                | O que é                                                                              |
| ------------------- | ------------------------------------------------------------------------------------ |
| `OCP`               | compra planejada (o que o relatório explica)                                         |
| `OFA` / `OFP`/`OFM` | ordem de fabricação aberta (firme) / planejada pelo MRP / de máquina (produto final) |
| `DD`                | demanda de componente: a OF citada em `REFERENCIA` (`"OFA.27679569"`) consome o item |
| `DC`/`DE`/`DP`/`DI` | demanda de pedido de venda / de estoque / prevista / outra, sem OF                   |

**Passo 1, primeiro nível (OCP → OF que consome).** Procura as demandas do **mesmo item** com a **mesma
data de entrega** do OCP e `ID` menor (gravadas imediatamente antes dele). Entre elas vale a `DD` de maior
`ID`; sem `DD`, a candidata mais próxima de qualquer tipo. Se a `REFERENCIA` é uma OF (`OFx.nnnn`), essa é a
"OF geradora". Se não é (pedido, DE/DP/DI), a origem é `PEDIDO` ou `DEMANDA`. Sem candidata nenhuma, o OCP é
**reposição de estoque** (ponto de pedido / estoque de segurança).

**Passo 2, subir de OF em OF (inferência).** Para a OF geradora, olha as demandas **do item dela** com a
**mesma data de fim da OF** (`DT_FIM`). Se a referência é outra OF, é o "pai": repete o passo. Termina numa
OFM, num pedido (`DC`), numa demanda sem OF, ou numa OF sem pai achado. Há proteção contra ciclo e teto de
15 níveis (`_OMRP_MAX_NIVEIS`).

**Exemplo real (plano 10).** OCP do item `40.020.0056` (13 un, entrega 30/10/2026) ← `DD` do mesmo item, mesma
data, 10 un, `REFERENCIA = OFA.27679569`, gravada logo antes do OCP ← a OF 27679569 produz `30.010.1473`
com fim em 03/11/2026; o passo 2 procura então as demandas de `30.010.1473` com data 03/11 para achar o pai dela, e assim por diante.

### Por que é "inferência"

O primeiro nível **não** é inferido: a `DD` diz textualmente qual OF consome. O que a tabela **não grava** é a
ligação **OF filha → OF pai**; ela é deduzida por **item + data de fim**. Conferido no banco em 2026-11-04:

- `NUM_ORD_PAI` só existe nas `DD` (96% delas) e repete o número que já está na `REFERENCIA`. As OFs
  (`OFA`/`OFM`/`OFP`) têm `NUM_ORD_PAI` sempre nulo.
- `ID_ORD_GERACAO` vem preenchido em todas as linhas, mas **não aponta** para nenhum `ID` de `TPERFIL_ITENS`
  nem de `TORDENS`; não serve de elo.
- `REFERENCIA_ID` só vem em OCP/OFP/DP/OCL/algumas DD, nunca em OFA/OFM.

### Quão confiável é (medido nos planos 10 e 25, empresa 1)

| Tipo de OF                 | Plano 10                     | Plano 25                     |
| -------------------------- | ---------------------------- | ---------------------------- |
| `OFP` (planejada pelo MRP) | 82 de 87 com demanda na data | 8.883 de 8.900 (99,8%)       |
| `OFA` (firme / já aberta)  | 262 de 405 (65%)             | 186 de 487 (38%)             |
| `OFM` (máquina)            | 8 de 67 (esperado: é o topo) | 6 de 33 (esperado: é o topo) |

A regra funciona quase sempre para OFs **planejadas**, que o MRP posiciona com a data exata. Falha com
frequência para OFs **firmes** (`OFA`): a data delas é fixa, mas a demanda do pai é recalculada pelo MRP, e as
duas deixam de coincidir (hipótese; não confirmada contra o pegging oficial). No plano 25, dos 295
subconjuntos (`30.*`) sem demanda **na mesma data**, só 12 não têm demanda nenhuma; 18 têm uma a até 1 dia, 53 a
até 7 dias, 67 a até 30 dias e 145 a mais de 30 dias. Esses aparecem com o aviso **"pai não identificado"**
(`topo_inferido: true`) e filtro "Topo não identificado".

Consequências para quem lê:

- Um "topo" marcado como inferido significa "a cadeia parou aqui por falta de demanda na mesma data", não
  "este é o produto final".
- Uma OF compartilhada por vários pais produz mais de um topo; a quantidade **não é rateada**.
- `topo_inferido` é `true` só para OFA/OFP cujo código começa com `30.` (subconjunto). OFM sem pai é topo
  legítimo, e OFA/OFP de produto final (ex.: `SHM20T`) também.

## Contrato da rota

`GET /api/perfil-item/origem-mrp?plano=<id>&empresa_id=<n>[&tipo=OCP|OFP][&forcar=1]` (`tipo` padrão `OCP`; outro valor → 400). Não segue `{columns, rows, count}`:

```json
{ "plano": 10, "tipo": "OCP", "gerado_em": "2026-11-04 14:00:00", "linhas_plano": 4805, "count": 179,
  "itens": [ { "id", "ref", "chave": "OFP.900|null", "cod_item", "descricao", "qtde", "dt_inicio", "dt_fim", "estq_projetado",
              "origem": "OF|PEDIDO|DEMANDA|ESTOQUE", "gerador": "OFA.123|null", "dem": {"tipo","ref","qtde"}|null,
              "topos": ["OFM.222", "DC:13779.58720.4"], "qtde_dem", "classe", "um" } ],
  "ofs":  { "OFA.123": { "tipo", "num", "cod", "desc", "qtde", "dt_fim", "topo_inferido",
                         "pais": [ {"of": "OFM.222", "qtde"} | {"dem": "DC", "ref", "qtde"} ], "topos": [..] } } }
```

Chaves de topo: `"OFM.222"` (OF) ou `"TIPO:referência"` (demanda sem OF). Cache em memória por
`(plano, empresa_id, tipo)`, TTL de 300 s (constante `_OMRP_TTL_S`, configurável por `ORIGEM_MRP_TTL_S` no `.env`); `forcar=1` ignora o cache (botão Atualizar).
OFs citadas como demanda mas ausentes do plano são buscadas em `TORDENS` (lotes de 500) e a montagem roda de
novo; classe e unidade vêm de `TITENS_SUPRIMENTOS`/`TGRP_CLAS_ITE`/`TITENS_ESTOQUE`/`TUNID_MED`.

## Desempenho: lição da busca em `TORDENS`

`TORDENS.NUM_ORDEM` é `NUMBER` e a tabela tem índice **único** `ORDEM_TORDEM_EMPR_NUM_UK (EMPR_ID, NUM_ORDEM)`.
A versão inicial filtrava `TO_CHAR(o.NUM_ORDEM) IN (...)`; função sobre a coluna impede o índice e cada lote de
500 OFs varria a tabela inteira (plano 25 tem 166 mil linhas e milhares de OFs externas). Corrigido em
2026-11-04: binds numéricos (`int(n)`) e `o.NUM_ORDEM IN (...)`; a conversão para texto fica só no Python.
**Regra geral:** nunca aplicar função na coluna do `WHERE`; converta o valor do bind. O teste
`test_consultar_busca_ofs_externas_com_num_ordem_numerico` falha se o `TO_CHAR` voltar.

## Frontend

Duas abas sobre o mesmo conjunto filtrado: **Por material** (uma linha por OCP; clicar abre a cadeia em
árvore recolhível) e **Por produto final** (agrupa por topo, com os materiais dentro). Filtros: busca em
vários termos (código, material, OF, produto final — **percorre toda a cadeia de OFs**, não só primeiro e
último nível), família (6 primeiros caracteres do código), origem, entrega de/até. Paginação de 200 linhas na
aba de materiais. O plano escolhido fica em `localStorage` (`mazi_omrp_plano`). Exporta Excel com três abas
(Materiais/Itens, Cadeia completa, Por produto final) respeitando o filtro. Um token (`cargaToken`) descarta
respostas atrasadas se o plano mudar durante a carga; o timeout da chamada é de 120 s.

## Testes

`pytest tests/test_origem_mrp.py -q` (45 casos coletados em 2026-12-09). Offline (sem Oracle): `_omrp_parse_of`, `_omrp_montar` (cadeia
completa, estoque, pedido/demanda, escolha da DD, topo inferido, dois pais, ciclo, teto de níveis, OF fora do
plano), `_omrp_consultar` com cursor falso (forma da consulta e lotes de 500) e cache da rota. Ao vivo:
contrato e invariantes, para OCP e OFP, com o plano oficial (10) (um plano grande pode levar
dezenas de segundos), plano inexistente e validação de parâmetro.

## Pendências e ideias

Ver [Ações pendentes](<../Ações pendentes.md>), seção 10: fallback por data mais próxima (marcado como aproximado), ligação direta
OFM → pedido por `TORDENS.ITPDV_ID`, comparação com o pegging oficial.
