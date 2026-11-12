# Relatório "Extrato de Item" (Relatórios > Perfil do Item)

Recria a tela **Consulta Extrato de Item(ns)** do ERP: todos os movimentos de estoque de um item, do
mais recente para o mais antigo, com o saldo corrente de cada movimento. Versão simples (2026-10-19).

## Onde está

- Backend: `main.py`, região `Rotas: Extrato de Item` (antes de `Rotas: Estoque`). Desde 2026-10-27 as rotas
  moram no `main.py`; o `oracle_server.py` ficou só com a infraestrutura (`db_cursor`, `rota_api`, etc.).
- Frontend: entrada `suprimentosExtratoItem` no array `RELATORIOS` de `public/js/janelas/relatorios.js`
  (grupo Perfil do Item, logo após "Origem das Demandas do MRP"; estava em Suprimentos até 2026-11-09), mais a função `carregarOpcoesAlmoxarifados`
  perto do topo do arquivo.
- CSS: bloco `linha-mov-*` no fim de `public/css/gerenciador.css`.

## Rotas (GET, `empresa_id`)

- `/api/estoque/extrato-item` — parâmetros: `cod_item` (obrigatório, igualdade sem diferenciar
  maiúsculas), `dt_ini`/`dt_fim` (`YYYY-MM-DD`, opcionais), `tmasc_item_id` (máscara, opcional) e
  `almox_id` (depósito, opcional). Contrato `{columns, rows, count}`. Colunas: `DT`, `ESP`,
  `DOCUMENTO`, `ENT_SAI`, `TIPO_MOV`, `QTDE`, `VLR_UNIT`, `CUSTO_MED`, `SALDO_QTDE`, `SALDO_VLR`.
  Ordem: `DT DESC, LCTO DESC, MOV_ESTQ_ID DESC` (o `LCTO` é usado só para ordenar, não é devolvido).
  `cod_item` vazio devolve 400. Params opcionais vazios (`""`) valem como ausentes (`_int_ou_none`).
- `/api/estoque/itens-sugestao?termo=` — autocomplete por prefixo (mínimo 2 caracteres, 15 itens) sobre
  `CLI_ITENS_VW`, **qualquer item** da empresa. Existe porque `/api/estrutura/itens-sugestao` só lista
  itens com estrutura cadastrada e deixaria de fora os comprados.
- `/api/estoque/almoxarifados` — lista `{id, cod, descricao}` de `TALMOXARIFADOS` da empresa (inclui os
  `[INATIVO]`, que podem ter histórico), ordenada pelo código numérico. Parâmetro opcional `cod_item`
  (2026-10-20): devolve só os depósitos em que aquele item teve movimento, com a mesma regra de depósito
  do extrato (ver "Regras"), considerando todas as máscaras do item. Item inexistente devolve lista vazia.

## De onde vêm os dados

- `FOCCO3I.TCUSTO_ESTQ` — uma linha por movimento, já com `SALDO_QTDE`, `SALDO_VLR`, `CUSTO_MED`,
  `VALOR_MOVTO`, `ENT_SAI`, `TMASC_ITEM_ID`. O saldo corrente não é recalculado no caso padrão.
- `FOCCO3I.TMOV_ESTQ` (via `MOV_ESTQ_ID`) — `NRO_DOC` (Documento), `ALMOX_ID_ORIG`/`ALMOX_ID_DEST`.
- `FOCCO3I.TTP_MOV_ESTQ` (via `TMVES_ID`) — `SIGLA` (Esp: REP, EPP, NFE, NFS, TRA...).
- Vínculo com o item: `TCUSTO_ESTQ.ITESTQ_ID` → **`TITENS_ESTOQUE.ID`** (FK `MOV_ESTQ_ITESTQ_FK`), e o
  código é `TITENS_ESTOQUE.COD_ITEM`. **Não** é `TITENS.ID` nem `TITENS_EMPR.ID`: os três espaços de ID
  se sobrepõem, então um join errado devolve linhas de _outro_ item sem dar erro.
- Valor unitário = `VALOR_MOVTO / QTDE`; custo médio e saldo valor arredondados a 2 casas.

## Regras

- **Depósito do movimento**: entrada (`E`) = `ALMOX_ID_DEST`; saída (`S`) = `ALMOX_ID_ORIG`. Uma
  transferência gera um par (saída no depósito de origem + entrada no de destino, mesmo `LCTO`).
- **Sem filtro de depósito**: saldos exatamente os do ERP (todos os depósitos somados).
- **Com filtro de depósito**: `SALDO_QTDE` é a soma acumulada (+entradas −saídas) daquele depósito desde o
  início do histórico (janela sobre todo o histórico do item, depois filtra as datas). Conferido contra
  `TESTQ.SLD_ATUAL` no item 30.010.0584: depósito 1 = 40 e depósito 900 = 4, total 44 (igual ao ERP).
  `SALDO_VLR` nesse caso é **aproximação**: saldo do depósito × custo médio do movimento (o custo médio
  do ERP é por empresa, não por depósito).
- **Máscara**: se o item é configurável, o front exige escolher a máscara (mesmo mecanismo do tipo
  `itemMascara`) e manda `tmasc_item_id`, que filtra `TCUSTO_ESTQ.TMASC_ITEM_ID`.
- **Tipo do movimento (`TIPO_MOV`, coluna oculta, só para a cor)**: `T` se `ESP` ∈ {TRA, TRL, TRI, TRW,
  TDW}; senão `E` (entrada) ou `S` (saída) por `ENT_SAI`. Reclassificação (REI/RSI) e acertos ficam como
  entrada/saída comuns.

## Frontend (ganchos novos no framework de relatórios)

O que o framework genérico de `relatorios.js` ganhou com este relatório; qualquer relatório pode usar:

- `endpointSugestoes` no param `itemMascara` — troca o endpoint do autocomplete (padrão
  `/api/estrutura/itens-sugestao`).
- `linhaClasseFn(linha, colunas)` — devolve uma classe CSS para a `<tr>` (aqui `linha-mov-entrada`,
  `linha-mov-saida`, `linha-mov-transf`).
- `colunasTexto: [...]` — colunas numéricas exibidas como texto puro (sem `,00`), ex.: `DOCUMENTO`.
- `colunasMoeda: [...]` — colunas formatadas `R$ 1.234,56` além das que já casam `^(VLR|BASE)_`
  (`VLR_UNIT` já saía em R$). Aqui: `CUSTO_MED`, `SALDO_VLR`.
- Filtro Depósito = param `select` com `carregarOpcoes` assíncrono (já existia no framework).
- `dependeDe: "<nome do param>"` num param `select` (2026-10-20) — `carregarOpcoes(valorDoPai)` recebe o valor
  do outro campo e as opções são recarregadas quando ele muda. Hoje só funciona com um pai do tipo
  `itemMascara`: o campo de item dispara o evento `item-definido` (`detail` = código, vazio se apagado)
  no início de `verificarMascaraIM`, ou seja, ~400 ms depois de digitar ou na hora de clicar numa
  sugestão. Resposta atrasada é descartada por token. No Extrato, o Depósito abre só com "Todos" e passa a
  listar os depósitos do item escolhido; ao trocar de item a seleção anterior é perdida.
- A ordenação do servidor (decrescente) é mantida: o framework começa com `ordenacao.col = -1`.
- Cores (translúcidas, valem nos dois temas): entrada verde `rgba(34,197,94,.16)`, saída vermelho
  `rgba(239,68,68,.14)`, transferência amarelo `rgba(234,179,8,.2)`; seletor `#relatorios-tbody tr.linha-mov-*  td`.

## Pendências

- **Testes**: `tests/test_extrato_item.py` (2026-10-19) cobre as três rotas — contrato, ordem, domínio de
  `TIPO_MOV`, `cod_item` vazio (400), item inexistente, filtros de data/máscara/depósito, params vazios e o
  saldo do último movimento contra `TESTQ`; inclui a lista de depósitos filtrada por item (subconjunto da
  lista completa; item inexistente = vazia). Não há teste de front (só `node --check`).
- **Bug conhecido (teste `xfail(strict)`, ainda aberto em 2026-10-29)**: `dt_ini`/`dt_fim` inválidos (ex.:
  `19/10/2026`) chegam ao Oracle e voltam 500 (ORA-01830/01843) em vez de 400 — a rota não valida a data.
  O `_est_parse_data` (que devolve 400) existe em `main.py`, mas só é usado pela Análise de Estoque; seria o
  conserto natural aqui (e ao corrigir, o `strict` faz o teste acusar e o `xfail` deve ser removido). Note também que a coluna `DT` volta como `AAAA-MM-DD HH:MM:SS`, mas o
  filtro só aceita `AAAA-MM-DD`.
- Fora do escopo da versão simples: cabeçalho da tela original (descrição, UM, Sld. Ant., Sld. Atual,
  C. Médio Atual), filtros de Lotes, Espécies, Classificação, Lançamentos, Doc. e Agrupamento, e as
  colunas Origem/Destino do rodapé.
- Quantidades saem com 2 casas; a tela do ERP mostra 4.
- Mobile não ganhou esta tela.

## Armadilhas encontradas ao implementar

- Ver "Vínculo com o item" acima (`ITESTQ_ID` → `TITENS_ESTOQUE`).
