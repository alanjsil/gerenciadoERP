# Carga Máquina — arquitetura e cálculos

Documenta o módulo **Carga Máquina**: um mini-APS que calcula, no navegador, um agendamento _fill-forward_ por centro
de trabalho a partir das ordens de produção abertas do ERP, e guarda o resultado como JSON no servidor. Ler antes de
mexer em agendamento, disponibilidade de material ou no Gantt.

**Última revisão:** 2026-12-09 — caminhos atualizados para `backend/` e `web/` (reorganização de 2026-12-07), nomes de
rotas/funções/ids conferidos contra o código; corrigidos o início dos feriados padrão e a lista de funções do `CargaComum`.

## Índice

- [Carga Máquina — arquitetura e cálculos](#carga-máquina--arquitetura-e-cálculos)
  - [Índice](#índice)
  - [1. Fonte de dados — `GET /api/carga-maquina/ordens`](#1-fonte-de-dados--get-apicarga-maquinaordens)
    - [Query 1 — cabeçalho da ordem](#query-1--cabeçalho-da-ordem)
    - [Query 2 — roteiro de TODAS as ordens abertas de uma vez](#query-2--roteiro-de-todas-as-ordens-abertas-de-uma-vez)
    - [Query 3 — componentes por operação](#query-3--componentes-por-operação)
  - [2. Modelo de dados — "operação agendável" (`construirOperacoesDeOrdens`)](#2-modelo-de-dados--operação-agendável-construiroperacoesdeordens)
  - [3. Configuração compartilhada](#3-configuração-compartilhada)
  - [4. Motor de agendamento (fill-forward) e `carga-comum.js`](#4-motor-de-agendamento-fill-forward-e-carga-comumjs)
    - [Primitivas compartilhadas (`window.CargaComum`)](#primitivas-compartilhadas-windowcargacomum)
    - [Busca de vaga (`primeiroSlotLivre`)](#busca-de-vaga-primeiroslotlivre)
    - [Passe único (`executarPasseAgendamento(ops, agora, respeitarPisoErp, pisosMateriais)`)](#passe-único-executarpasseagendamentoops-agora-respeitarpisoerp-pisosmateriais)
    - [Orquestrador (`calcularAgendamento`)](#orquestrador-calcularagendamento)
  - [5. Checagem de disponibilidade de material](#5-checagem-de-disponibilidade-de-material)
  - [6. Violações de prazo (`analisarViolacoes`)](#6-violações-de-prazo-analisarviolacoes)
  - [7. Setas de precedência/dependência (Gantt)](#7-setas-de-precedênciadependência-gantt)
  - [8. Snapshot, cenários e senha](#8-snapshot-cenários-e-senha)
  - [9. Frontend: Gantt, layout, config UI](#9-frontend-gantt-layout-config-ui)
  - [10. Limitações conhecidas / decisões de escopo](#10-limitações-conhecidas--decisões-de-escopo)

Arquivos: frontend em [`../web/gerenciador/js/janelas/cargamaquina.js`](../web/gerenciador/js/janelas/cargamaquina.js)
(primitivas em [`../web/gerenciador/js/carga-comum.js`](../web/gerenciador/js/carga-comum.js)), rotas em
[`../backend/main.py`](../backend/main.py) (região "Rotas: Carga Máquina"). Um mini-APS (_Advanced Planning &
Scheduling_) que não usa nenhuma tabela/view de agendamento do ERP — onde cada operação cai no tempo é 100% calculado
no cliente, a partir de dados brutos de roteiro/capacidade. O resultado do cálculo é guardado como JSON no servidor
(§8) para os demais usuários só consultarem.

_Histórico: revisão completa anterior em 2026-10-29, conferida contra `main.py` (região "Rotas: Carga Máquina"),
`cargamaquina.js`, `carga-comum.js`, `index.html` e `tests/test_carga_maquina_json.py`._

---

## 1. Fonte de dados — `GET /api/carga-maquina/ordens`

Rota `carga_maquina_ordens` em [`../backend/main.py`](../backend/main.py). Endpoint **bulk** (3 queries, sem N+1): traz de uma vez todas as ordens de produção abertas da
empresa, cada uma com o roteiro completo e, por operação, os componentes que ela consome. Exige o
header `X-Senha-Faturamento` (mesma senha do Faturamento; 401 se errada, via
`_exigir_senha_faturamento_mensal`, que sobrou do Faturamento e hoje só protege Carga Máquina, Calendário de Máquinas e afins) — gerar um cálculo novo é protegido, ver §8.

Escopo (igual a `/api/ordens-producao/listar`): `TORDENS.FINAL = 0 AND TIPO_ORDEM <> 'OFE'`,
filtrado por `empresa_id`.

### Query 1 — cabeçalho da ordem

`FOCCO3I.TORDENS` + `CLI_ITENS_VW` (`JOIN … ON z.ITPL_ID = o.ITPL_ID`, via `montar_ctes`) para
`COD_ITEM`/`ITEM_DESC_TECNICA`/unidade, ordenado por `DT_INICIAL`.
Devolve por ordem: `id, numOrdem, tipoOrdem, codItem, mascaraId, descricao, unidMed, qtde,
qtdeEntregue, qtdeRefugo, qtdePendente, situacao, dtInicial/dtFinal (texto), dtInicialTs/dtFinalTs
(epoch-ms)`. `situacao` já sai como rótulo (`SITUACAO_ORDEM_MAP`: `L`→Liberada, `F`→Firme,
`P`→Planejada). Sem ordem aberta, devolve `{"ordens": [], "count": 0}` sem rodar as outras queries.

### Query 2 — roteiro de TODAS as ordens abertas de uma vez

```sql
SELECT r.ORDEM_ID, r.ID, r.SEQ, op.COD_OPERACAO, op.DESCRICAO, op.ORIGEM,
       ct.COD_CENTRO, ct.DESCRICAO, r.TEMPO, r.TEMPO_PREPAR, um.COD_UNID_MED
  FROM FOCCO3I.TORDENS_ROT r
  JOIN FOCCO3I.TORDENS o ON o.ID = r.ORDEM_ID
  JOIN FOCCO3I.TOPERACAO op ON op.ID = r.OPERACAO_ID
  LEFT JOIN FOCCO3I.TCENTROS_TRAB ct ON ct.ID = r.CENTR_TRAB_ID
  LEFT JOIN FOCCO3I.TUNID_MED um ON um.ID = r.UNID_MED_ID
 WHERE o.EMPR_ID = :empresa_id AND o.FINAL = 0 AND o.TIPO_ORDEM <> 'OFE'
 ORDER BY r.ORDEM_ID, r.SEQ
```

- **`TOPERACAO.ORIGEM`** — `'I'` (Interno) / `'T'` (Terceiro), por operação-mestre. Mapeado no Python
  (`ORIGEM_OPERACAO_MAP`) para `"Interno"`/`"Terceiro"`. Este é o único endpoint que lê o campo do
  banco; os outros que têm um campo `"origem"` o devolvem vazio, fixo. Valor fora de `I`/`T` passa cru (ou
  `""` se nulo) e, no front, é tratado como Interno no visual (só `"Terceiro"` muda a classe).
- **`r.UNID_MED_ID`** (via `TUNID_MED.COD_UNID_MED`) — unidade do `TEMPO` da linha de roteiro.
  Valores vistos: `S` (segundo), `MIN` (minuto), `H` (hora); às vezes `UN`/`PC` quando a linha não
  representa tempo de verdade. `TORDENS_ROT.TEMPO_PREPAR` **não** passa por essa conversão — é sempre
  segundos.

### Query 3 — componentes por operação

```sql
SELECT co.TORDEN_ROT_ID, i.COD_ITEM, i.DESC_TECNICA, d.TMASC_ITEM_ID,
       (SELECT MASCARA FROM FOCCO3I.TMASC_ITEM WHERE ID = d.TMASC_ITEM_ID) MASCARA,
       um.COD_UNID_MED, d.QTDE, d.QTDE_REQUIS, d.QTDE_PENDENTE
  FROM FOCCO3I.TORDENS_CON co
  JOIN FOCCO3I.TDEMANDAS d ON d.ID = co.DEMANDA_ID
  JOIN FOCCO3I.TORDENS o ON o.ID = d.ORDEM_ID
  JOIN FOCCO3I.TITENS_PLANEJAMENTO p ON p.ID = d.ITPL_ID
  JOIN FOCCO3I.TITENS_EMPR ie ON ie.ID = p.ITEMPR_ID
  JOIN FOCCO3I.TITENS i ON i.ID = ie.ITEM_ID
  LEFT JOIN FOCCO3I.TITENS_ESTOQUE iest ON iest.ITEMPR_ID = ie.ID
  LEFT JOIN FOCCO3I.TUNID_MED um ON um.ID = iest.UNID_MED_ID
 WHERE o.EMPR_ID = :empresa_id AND o.FINAL = 0 AND o.TIPO_ORDEM <> 'OFE'
```

**`FOCCO3I.TORDENS_CON`** é a ponte que diz **qual operação específica** (`TORDEN_ROT_ID`, FK para
`TORDENS_ROT.ID`) consome cada linha de `TDEMANDAS`. É o único endpoint que a lê; todos os outros usam
`TDEMANDAS` achatado no nível da ordem. Colunas da tabela: `ID, DEMANDA_ID, PER_CONSUMO,
TORDEN_ROT_ID, IND_GERADO, IND_REM_RET`.

Cada componente devolve `codItem, mascaraId, descItem, unidMed, qtdeNecessaria (d.QTDE),
qtdeRequisitada, qtdePendenteNecessidade (d.QTDE_PENDENTE), mascaraDesc`; o motor consome
`qtdePendenteNecessidade` e só cai em `qtdeNecessaria` se aquele vier nulo (§5). Componente cuja
`TORDEN_ROT_ID` não casa com nenhuma linha de roteiro carregada é descartado.

Python agrupa as 3 queries em memória e devolve `{ordens: [{...cabeçalho, roteiro: [{...op,
componentes: [...]}]}], count}` (não segue o contrato `{columns, rows, count}`). Ordem de grandeza
(empresa 1): centenas de ordens abertas, ~1 operação por ordem, milhares de vínculos de componente —
um bulk único, sem paginação.

---

## 2. Modelo de dados — "operação agendável" (`construirOperacoesDeOrdens`)

Achata `ordens[].roteiro[]` numa lista flat, uma entrada por linha de roteiro. Campos principais:

```
opId (= rotId), numOrdem, codItem, descricao, unidMed, qtdePendente, mascaraId,
seq, codOperacao, descOperacao, codCentro, descCentro, origem ("Interno"/"Terceiro"),
tempo, tempoPreparo (segundos), unidMedTempo (unidade do TEMPO cru, pro modal),
semTempo, tempoEstimado, tempoPadraoSeg,
dtInicialDate, dtFinalDate (Date, da ORDEM — o ERP não guarda datas por operação),
horasProducao, horasPreparo, horasTotal,
componentes: [...],
_busca (string normalizada pra filtro de texto)
```

**Conversão de tempo** (`paraSegundos(valor, unidMed)`): `"H"` → ×3600, `"MIN"` → ×60, qualquer outra
coisa (incl. `"S"`, vazio) → já é segundo.

**Fallback "tempo padrão"**: quando `TORDENS_ROT.TEMPO <= 0` (comum — boa parte do roteiro real não tem
tempo cadastrado), procura `estado.temposPadrao["<codCentro>::<codOperacao>"]` (aba Tempo Padrão).
Achou → `tempoEstimado = true`. Não achou → `semTempo = true`, `horasProducao = 0` (só o preparo conta,
se houver).

`horasProducao = (segundosPorUnidade × qtdePendente) / 3600`; `horasPreparo = tempoPreparo / 3600`;
`horasTotal = horasProducao + horasPreparo`.

---

## 3. Configuração compartilhada

A configuração mora em **um JSON no servidor** (`data/carga-maquina/config.json`, `CONFIG_PATH` em
[`../backend/main.py`](../backend/main.py)), compartilhada por todos os usuários **e por todas as empresas** — trocar de empresa não
altera turnos, feriados nem recursos.

- `GET /api/carga-maquina/config` devolve o dict inteiro (livre, sem senha).
- `PUT /api/carga-maquina/config` grava **uma chave por vez** (corpo `{"chave", "valor"}`), para uma aba
  não sobrescrever com payload parcial o que outra salvou. **Desde 2026-10-21 toda chave exige a senha**
  (`X-Senha-Faturamento`): `turnos`, `feriados`, `recursosCentros` e `temposPadrao` alteram o cálculo de
  todos. Sem `chave` → 400; senha errada ou ausente → 401.
- Backend: `_load_config`/`_save_config`/`_config_cache` + `_config_lock`, escrita atômica. Frontend:
  `CargaComum.configGet(M, chave, padrao)` / `configSet(M, chave, valor, senha)` (um único GET por
  carregamento de página, cacheado numa promise; o `PUT` bem-sucedido substitui o cache pelo dict
  devolvido; 401 vira erro com `.senhaInvalida = true`); em `cargamaquina.js` existem wrappers locais
  de uma linha com o mesmo nome. Se o `GET` falhar, `configGet` cai no padrão (`{}`), sem erro.
- Salvar turnos/feriados/recursos passa por `configSetComSenha`, que usa o modal compartilhado
  `Mazi.comSenha` (§8); os tempos padrão usam o modal próprio da janela.

Chaves (constantes `CHAVE_*` em `cargamaquina.js`):

- **`turnos`** — `{turno1Inicio, turno1Fim, turno2Inicio, turno2Fim, agendamento, pisoDtInicial,
verificarMaterial}`. Padrão: `07:30-11:40` / `12:40-17:30`, `agendamento: true`,
  `pisoDtInicial: false`, `verificarMaterial: true`.
- **`feriados`** — `[{data:"YYYY-MM-DD", nome}]`. Padrão embutido `FERIADOS_PADRAO` (nacionais de
  25/12/2026 a 25/12/2027), editável/restaurável pela UI. Passada essa data, a lista precisa ser estendida
  à mão (Configurações > Carga Máquina > Feriados), senão o motor trata feriado como dia útil.
- **`temposPadrao`** — `{"<codCentro>::<codOperacao>": segundosPorUnidade}`.
- **`recursosCentros`** — `{codCentro: {quantidade, eficiencia, nome?, ordem?, excluido?}}`. `ordem` é
  a posição de exibição (botões ▲▼ na tabela de config; também ordena as faixas do Gantt, centro sem
  `ordem` vai para o fim em ordem numérica de código); `excluido: true` (botão ✕) é só filtro de
  exibição da tela de config, nunca afeta o motor (`recursoCentro()` enxerga qualquer centro com
  operações reais, configurado ou não — default 1 recurso / 100% de eficiência). "Restaurar lista
  padrão" zera o objeto inteiro (só persiste ao salvar). `nome` serve para centros cadastrados à mão que
  ainda não aparecem nas ordens.

`CENTROS_PADRAO` (15 centros fixos no código) é só uma **semente** para a tabela de config não
começar vazia; é unida aos centros vistos nas ordens carregadas (`centrosPadraoUniao`), nunca um
filtro.

Nenhum salvamento de config recalcula o agendamento sozinho — só persiste e avisa "clique em Calcular
para aplicar". O cálculo é **sempre sob demanda** (botão "Calcular Carga Máquina").

Armazenamento local (IndexedDB `MaziMRP`): só a store `cargaMaquinaSnapshot` (cache do snapshot do
servidor, usado apenas se o servidor estiver fora do ar) é usada por este módulo. `cargaMaquinaCenarios`
ainda é criada no upgrade do banco e continua em `STORES` de [`main-logic.js`](../web/gerenciador/js/main-logic.js) (portanto é esvaziada na
troca de empresa), mas ninguém a lê nem escreve — cenários vivem no servidor. `cargaMaquinaConfig` nem é
mais criada (bancos antigos a mantêm vazia).

---

## 4. Motor de agendamento (fill-forward) e `carga-comum.js`

### Primitivas compartilhadas (`window.CargaComum`)

[`../web/gerenciador/js/carga-comum.js`](../web/gerenciador/js/carga-comum.js) é carregado no [`index.html`](../web/gerenciador/index.html) antes das
janelas e concentra as primitivas **puras** de calendário, capacidade, config e material: recebem
`turnos`/`feriados`/`recursosCentros` por parâmetro e nunca leem estado de módulo.

| Grupo                 | Funções                                                                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Calendário (forward)  | `fmtDataIso`, `paraSegundos`, `turnosPadrao`, `obterTurnosConfig`, `ehDiaUtil`, `proximoInstanteUtil`, `avancarHorasUteis`, `clampFuturo`, `contarDiasUteis`              |
| Calendário (backward) | `instanteUtilAnterior`, `recuarHorasUteis`, `ultimoSlotLivreAntes` — **sem consumidor hoje**; o motor é só forward                                                        |
| Capacidade            | `recursoCentro`, `capacidadeCentroHoraria`, `primeiroSlotLivre`                                                                                                           |
| Config                | `configGet`, `configSet` (§3)                                                                                                                                             |
| Material              | `construirSaldoEstoquePorItem`, `construirComprasPendentesPorCodigo`, `construirComprasVencidasPorCodigo`, `resolverProducao`, `construirTimelineItem`, `saldoNoInstante` |

Em `cargamaquina.js`, `obterTurnosConfig()`, `proximoInstanteUtil(date)`, `clampFuturo`,
`contarDiasUteis`, `recursoCentro`, `capacidadeCentroHoraria`, `paraSegundos` e `primeiroSlotLivre`
são wrappers de uma linha que injetam o estado do módulo. `ehDiaUtil` e `avancarHorasUteis` **não
existem como nome local** — só dentro do `CargaComum`, alcançados indiretamente.

Só dois turnos são suportados. `avancarHorasUteis(inicio, horas, cfgTurnos, feriados)` é a primitiva
"some N horas úteis": consome tempo dentro dos turnos, pulando fim de semana, feriado, almoço e fora de
expediente. `clampFuturo(date, agora)` nunca deixa uma âncora cair no passado.

### Busca de vaga (`primeiroSlotLivre`)

Dado um array ordenado de intervalos já ocupados **de uma pista** (um recurso paralelo de um centro) +
instante mínimo + duração: percorre os intervalos e o primeiro "buraco" onde a operação cabe inteira
vence. _First-fit_, O(n) por tentativa.

`obterTurnosConfig` converte os `HH:MM` em minutos e guarda o resultado num cache (`turnosConfigCacheRef`)
que **precisa ser invalidado** (`invalidarTurnosConfigCache`) sempre que turnos ou feriados mudam.
`proximoInstanteUtil`/`avancarHorasUteis` têm guarda de 3650 dias / 20 000 iterações para não travar com
config absurda (ex.: todos os dias feriado).

### Passe único (`executarPasseAgendamento(ops, agora, respeitarPisoErp, pisosMateriais)`)

1. Agrupa por `numOrdem` e ordena as operações de cada ordem por `seq` (sempre sequencial dentro da
   mesma ordem).
2. **Prioridade entre ordens = `DT_FINAL` (prazo), não `DT_INICIAL`.** Ordens em ordem crescente de
   prazo (EDD); sem `DT_FINAL` vai para o fim (`Infinity`). Isso decide quem pega o slot mais cedo
   quando duas ordens disputam o mesmo centro/recurso.
3. Âncora de início de cada ordem: `agora`, a menos que `respeitarPisoErp` (toggle "Não adiantar antes
   da data inicial do ERP", **desmarcado por padrão**) esteja ligado — aí vira `max(DT_INICIAL, agora)`.
   Se houver piso de material (`pisosMateriais[numOrdem]`, §5) mais tarde, ele vence.
4. Por operação: acha/cria as `recurso.quantidade` pistas paralelas do centro, calcula
   `horasAgendamento = horasTotal / eficiência` (piso mínimo `PISO_DURACAO_OPERACAO_HORAS = 0.08` h,
   ≈ 4,8 min, para nunca haver duração zero), escolhe a pista com **menor fim** (balanceamento guloso),
   reserva o slot (+1 s de folga) e encadeia o fim para a próxima operação da mesma ordem. O início
   gravado (`agInicioDate`) é `proximoInstanteUtil(slot.inicio)`, `agRecurso` é o índice da pista (1..N)
   e `agHoras` a duração usada.
5. Operação **sem centro** (`codCentro` vazio) é agendada num centro virtual `_sem_centro` (1 recurso,
   100%); no Gantt/Carga aparece como "(sem centro)". Operação `semTempo` com preparo zero também ocupa
   o piso de 0,08 h.

Particularidade do piso do ERP: com `respeitarPisoErp` ligado, `centroProntoDesde[centro]` é fixado
**uma vez**, com a `DT_INICIAL` da primeira operação (na ordem de prioridade) que toca aquele centro, e vale
para todas as ordens seguintes naquele centro — não é a `DT_INICIAL` de cada ordem. Cada ordem ainda usa a
própria `DT_INICIAL` como âncora (`prevFimOrdem`), então o efeito é só um piso adicional por centro.
Operações **Terceiro** são agendadas exatamente como as Internas (mesmo calendário e mesma capacidade);
a origem só afeta a cor da borda e o filtro.

### Orquestrador (`calcularAgendamento`)

- "Ativar Agendamento" desligado → devolve as operações sem nenhum campo `ag*` (o Gantt cai no
  fallback: datas do ERP por ordem, repetidas em todas as operações dela).
- Ligado → 1 passe fill-forward. Com "Verificar Material" desligado, para aqui (`agMaterialOk =
undefined`). Ligado → loop de ponto-fixo de material (§5), até `MAX_ITERACOES_MATERIAL = 6` rodadas.

---

## 5. Checagem de disponibilidade de material

Simulação de saldo corrente **independente do MPS/MRP** (não usa `MAZ_PLANEJAMENTO_PRODUCAO_VW` nem
`CLI_PERFIL_PR` — ver §10), construída sobre dados já carregados no IndexedDB por outras janelas. As
funções abaixo moram em `carga-comum.js`; `cargamaquina.js` as chama por wrapper.

- **Saldo atual**: `M.MaziIndex.estoquePorChave` (janela Estoque), somado por `codigo|mascaraId` — a
  chave do store inclui almoxarifado, então soma todos.
- **Compras pendentes**: `M.MaziIndex.pedidosCompraPorId` (janela Pedidos de Compra), linhas com
  `qtde - qtdAtendida - qtdCancelada > 0` e `dtEntregaTs` preenchida. Indexadas **só por código**
  (`it.codigo`) — a máscara é ignorada, então um recebimento de uma variante configurável cobre a falta
  de qualquer outra variante do mesmo código. Linha de pedido sem data de entrega nunca conta.
- **Compra vencida** (entrega antes de hoje; desde 2026-11-06): **não** entra no saldo projetado, porque não
  chegou e não se sabe quando chega (antes, a data no passado somava no saldo como se já estivesse em estoque).
  Se isso gerar falta, o item fica "sem previsão", a ordem não é empurrada e a tela mostra a quantidade vencida
  (`compraVencidaQtde`, de `construirComprasVencidasPorCodigo`) para confirmar com Compras. Entrega de hoje conta.
- **Pré-requisito**: estoque e pedidos de compra vêm do IndexedDB preenchido pelas janelas Estoque e
  Pedidos de Compra. Se elas não carregaram (ou estão desatualizadas), o saldo é 0 e a checagem acusa
  falta em tudo — o cálculo não busca esses dados por conta própria.
- **Produção pendente**: das **próprias operações agendadas neste cálculo** — cada ordem "entrega" sua
  `qtdePendente` inteira no instante em que a **última** operação dela termina (evento atômico, sem
  entrega parcial). Indexada por `codigo|mascaraId` exato e por `codigo` sozinho (fallback).
- **Consumo**: uma operação com componentes consome cada um no **início** dela (`agInicioDate`), na
  quantidade `qtdePendenteNecessidade` (cai em `qtdeNecessaria` só se aquela for nula; quantidade ≤ 0 é
  ignorada). O saldo parte de um evento em `Date(0)` com o estoque atual.

`construirTimelineItem` monta, por item, uma lista de eventos `{data, delta}` (saldo inicial + compras +
produção + consumo), ordena por data e calcula o saldo acumulado. Se o saldo no instante em que uma
operação precisa do componente for negativo, procura (numa timeline alternativa, **sem** o evento de
consumo dessa operação) a primeira data futura em que o saldo voltaria a cobrir a necessidade — essa é
a `dataDisponivel` do item faltante.

**Ambiguidade de máscara**: se um código é produzido em mais de uma máscara e não há correspondência
exata, a produção própria é **ignorada** para esse item (evita casar com a variante errada). Os
códigos afetados ficam em `estado._alertasMascaraMaterial` (um `Set` recriado a cada
`calcularAgendamento`) e o painel "Máscara ambígua na checagem de material" de
`renderViolacoesMaterial` os lista, além de um `console.warn` (uma vez por código).

Um problema é identificado por `numOrdem§seq`. `dataDisponivel` da operação é a **maior** das datas dos
itens faltantes; se **qualquer** item faltante não tem previsão (`semPrevisao`), a operação inteira fica
sem data (`null`) — um item sem previsão trava o empurrão mesmo que os outros tenham.

**Loop de ponto-fixo**: cada rodada acha os problemas do agendamento atual; para cada um com
`dataDisponivel` conhecida, registra um "piso" para a ordem inteira (`pisosMateriais[numOrdem]`) se for
mais tarde que o já registrado; se algum piso mudou, roda `executarPasseAgendamento` de novo do zero
(não incrementalmente). Para quando não sobra problema, nenhum piso muda ou chega a
`MAX_ITERACOES_MATERIAL` (6) rodadas — nesse último caso o resultado pode ainda conter faltas
resolvíveis; a avaliação final (`problemasFinais`) é refeita depois do loop e é ela que marca as
operações. Ordens sem previsão de
recebimento que resolva a falta (`semPrevisao: true`) **nunca** têm a data movida — ficam
permanentemente marcadas, sem entrar no loop.

**Ordem fornecedora** (usada só para desenhar seta, §7): para cada item faltante com `dataDisponivel`,
varre as ordens de produção própria candidatas (`resolverProducao`) e pega a que entrega mais tarde
ainda `<= dataDisponivel`. Fica em `item.ordemFornecedora` (pode ser `null` — resolvido por
estoque/compra) e, agregado por operação, em `op.agOrdensFornecedoras` (lista de `numOrdem` únicos).

Depois do loop, cada operação carrega `agMaterialOk` (`true`/`false`/`undefined`),
`agMaterialSemPrevisao`, `agMaterialItensFaltantes` e `agEmpurradaPorMaterial` (a ordem levou piso de
material em **algum** momento do loop, mesmo que resolvido no final — ver legenda do Gantt).

---

## 6. Violações de prazo (`analisarViolacoes`)

Só pós-processamento, não afeta o cálculo: por ordem, `fimReal = max(agFimDate || dtFinalDate)` entre
as operações; se `fimReal > DT_FINAL` (prazo do ERP), é violação (`atrasoDias =
ceil((fimReal-prazo)/86400000)`), ordenadas por atraso decrescente. Com o agendamento desligado
`fimReal` é a própria `DT_FINAL`, então nunca há violação. Roda sempre sobre o conjunto **completo** — os
filtros de busca/data/Interno-Terceiro só afetam o Gantt, o gráfico por centro e a lista por centro
(aba Carga), nunca KPIs, Ocupação, Violações nem a lateral de ordens.

**Ocupação por centro** (`pctOcupacaoCentro`): `(horasProducao + horasPreparo) / (capacidade horária ×
dias úteis do período)`, onde o período vai do menor início ao maior fim agendado do centro, a capacidade
horária é `(duração turno 1 + turno 2) × recursos × eficiência` e os dias úteis descontam fim de semana
e feriado (mínimo 1). Cartão verde < 70%, amarelo 70–90%, vermelho > 90%; **gargalo** = centro de maior
ocupação, só se > 90%.

---

## 7. Setas de precedência/dependência (Gantt)

O vis-timeline não tem API nativa de "linha entre dois itens". As setas são um `<svg>` extra por cima
do Gantt (`position:absolute`, `pointer-events:none`), com pontos calculados via
`getBoundingClientRect()` dos blocos (cada bloco ganha a classe `gantt-op-<id>`). Curva bezier simples
(`M x1,y1 C midX,y1 midX,y2 x2,y2`), redesenhada em todo `timeline.on("changed")` (pan/zoom) e via
`ResizeObserver` no container.

Desenhadas ao **clicar** numa operação (`destacarCadeiaPrecedencia`) ou ao escolher uma ordem na lateral
(`destacarOrdemNoGantt`), não permanentemente para todas as operações (ruído visual + custo). O clique
seleciona todos os blocos da ordem; duplo clique abre o modal da operação. Dois tipos de par:

- **`sequencia`** — entre operações consecutivas (por `seq`) da **mesma ordem**, sempre desenhada.
  Azul; vermelha se a ordem está com violação de prazo.
- **`material`** — da **última operação** da ordem fornecedora (`op.agOrdensFornecedoras`) até a
  operação desta ordem que ficou com falta do componente. Amarela, tracejada. **Só enxerga
  fornecimento vindo de outra ordem do próprio conjunto agendado** — não rastreia pedido de compra nem
  dependência via `CLI_PERFIL_PR` (§10).

`estado._itemIdsPorOrdem` (`numOrdem -> [{itemId, seq}]` ordenado por `seq`) é o índice usado para
montar as cadeias.

---

## 8. Snapshot, cenários e senha

O resultado do cálculo vive no **servidor** (a "verdade" é única para todos os usuários); o PCP calcula
e os demais só consultam. O servidor **não interpreta** o payload — guarda e devolve o mesmo JSON que o
frontend serializa (`serializarOperacoes`: `Date` vira epoch-ms; `desserializarOperacoes` desfaz).

| Rota (todas com `empresa_id`)           | Função                                                                                                                                                                |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`/`PUT /api/carga-maquina/snapshot` | O cálculo "atual" (`{id:"atual", operacoes, meta}`); `GET` devolve `null` se não há. `PUT` exige `operacoes` (lista, pode ser vazia) e acrescenta `salvoNoServidorEm` |
| `GET /api/carga-maquina/cenarios`       | Só metadados (`id, nome, criadoEm, totalOperacoes`), mais novo primeiro                                                                                               |
| `GET`/`PUT`/`DELETE …/cenarios/{id}`    | Um cenário nomeado completo. `PUT` exige `nome` e `operacoes`; `GET` inexistente → 404; `DELETE` inexistente é idempotente                                            |

Arquivos em `data/carga-maquina/<empresa_id>/snapshot.json` e `.../cenarios/<id>.json` +
`_indice.json` (`data/` está no `.gitignore`). Escrita atômica (tmp + `replace`) sob
`_dados_carga_lock`; arquivo corrompido é lido como "não existe" (`null`/`{}`). O `id` do cenário é
validado por regex (`[A-Za-z0-9_-]{1,64}`) contra path traversal e `_indice` é reservado. `DELETE` move o
arquivo para `cenarios/_excluidos/<id>_<timestamp>.json` em vez de apagar (a lixeira não tem tela nem rota
de restauração — recuperar é copiar o arquivo à mão).

No frontend:

- `salvarEstadoAtivo()` grava o snapshot no servidor e uma cópia na store `cargaMaquinaSnapshot`; se o
  `PUT` falhar, avisa que ficou só neste navegador.
- `carregarEstadoAtivo()` lê do servidor (que manda, mesmo se vazio); só cai no cache local se o
  servidor estiver indisponível, avisando que a cópia pode estar desatualizada.
- `ativar()` da janela nunca recalcula sozinho — só carrega o snapshot; sem snapshot, mostra "Nenhum
  cálculo salvo para esta empresa ainda." (`#cargamaquina-estadoSemCalculo`) com o botão de calcular. Snapshot com lista vazia de operações é tratado como
  "sem cálculo".
- `calcularCargaMaquina(senha)` (menu Gestão > Calcular, ou o botão da tela inicial): `GET /ordens` com a
  senha → `construirOperacoesDeOrdens` → `recalcularAgendamento` → `salvarEstadoAtivo`. Sem ordens
  abertas mostra o aviso "Nenhuma ordem de produção em aberto" e **não** sobrescreve o snapshot.
- Salvar um cenário nomeado (`id = "cm_" + timestamp`) cria o cenário e também atualiza o snapshot
  ativo. Carregar um cenário sobrescreve o snapshot ativo e re-renderiza.

**Senha**: gerar um cálculo novo (`GET /ordens`) e **qualquer** `PUT /config` (turnos, feriados,
recursos e tempos padrão) exigem a senha do Faturamento, enviada em `X-Senha-Faturamento` (401 se errada;
o modal reabre com "Senha incorreta."). Dois mecanismos de modal convivem:

- **Calcular** e **Salvar Tempos Padrão** usam o modal próprio da janela (`cargamaquina-modalSenhaCalculo`):
  a senha não é guardada, cada ação pede.
- **Salvar turnos / feriados / recursos** usam o modal compartilhado `Mazi.comSenha` ([CLAUDE.md](../CLAUDE.md)): a senha
  aceita fica em memória até recarregar a página, então os salvamentos seguintes não pedem de novo.

Ver o snapshot salvo, abrir cenários, **salvar** snapshot/cenário e excluir cenário são livres (nenhuma
dessas rotas pede senha). **Não há controle de quem pode salvar**: qualquer um que abra a aba e salve um
cenário sobrescreve o snapshot de todos, e não há histórico além dos cenários nomeados.

Testes: [`tests/test_carga_maquina_json.py`](../tests/test_carga_maquina_json.py) — snapshot (vazio, roundtrip, sobrescrita, isolamento por
empresa, acentos, arquivo corrompido), cenários (CRUD, ordenação, índice, 404, id inválido, path
traversal, lixeira) e senha do `PUT /config` (ausente/errada → 401, correta grava, todas as chaves
exigem). `GET /ordens` tem só um smoke de contrato em [`tests/test_endpoints.py`](../tests/test_endpoints.py)
(`test_carga_maquina_ordens`, ao vivo no Oracle); não há teste do front/motor de agendamento.

---

## 9. Frontend: Gantt, layout, config UI

**Estrutura da janela** ([`web/gerenciador/index.html`](../web/gerenciador/index.html), `#janela-cargamaquina`): cabeçalho com o status do snapshot e o
menu **Gestão** (Calcular Carga Máquina / Salvar Cenário / Cenários Salvos), e três abas:

- **Gantt** — lateral de ordens (recolhida por padrão, busca própria, não obedece aos filtros da aba
  Carga), barra de zoom (±1,4×, ajustar, ir para hoje, tela cheia `#appShell.cm-fullscreen`, Esc sai),
  legenda e o timeline. Duplo clique abre o modal da operação (dados da ordem/operação, agendamento
  calculado, situação de prazo, material, componentes, "Localizar na lateral").
- **Carga** — filtros (busca, De/Até, Interno/Terceiro), 4 KPIs (horas totais, ordens, operações,
  gargalo), gráfico Chart.js de horas por centro (produção × preparo, empilhado), cartões de Ocupação,
  Violações de Prazo, Risco de Falta de Material (+ aviso de máscara ambígua) e lista de operações por
  centro. Os filtros recortam o Gantt, o gráfico e a lista por centro; KPIs, Ocupação e Violações usam o
  conjunto completo (§6).
- **Aviso de operações sem tempo** (`renderAvisoTempos`, acima das abas, desde 2026-11-06): mostra quantas
  operações do cálculo completo têm `semTempo`, porque elas quase não ocupam o centro e a carga fica abaixo da real.
- **Tempo Padrão** — fica **aqui, na janela**, não em Configurações: lista por centro as operações vistas
  nas ordens, com badges "N sem tempo"/"N estimado", e um campo seg/un por operação. Valor ≤ 0 apaga a
  entrada. Salvar pede senha (§8).

A aba Carga só renderiza o gráfico ao ser aberta (`renderChart` no clique da aba), e o Gantt chama
`timeline.redraw()` ao voltar.

- **vis-timeline 7.7.3**, local em `web/shared/vendor/vis-timeline-7.7.3/` (servido em `/vendor/vis-timeline-7.7.3/`), baixado **sob demanda**
  (`M.LIBS.vis`/`M.LIBS.visCss`, `M.carregarScript`/`carregarCSS`) no `montar()` da janela;
  `renderTimeline` espera a lib e se redesenha. Chart.js (`M.LIBS.chart`) segue o mesmo padrão. Único
  consumidor de vis-timeline no projeto.
- **`stack: false` + `stackSubgroups: true`** (não o default `stack:true`): com `stack:true` o
  vis-timeline evita sobreposição _visual_ pela largura do texto, gerando dezenas de linhas por centro
  sem relação com `recurso.quantidade`. Com `stack:false`, cada `subgroup` (`op.agRecurso`, uma
  pista) vira exatamente **uma** linha fixa — o motor já garante que operações da mesma pista nunca se
  sobrepõem.
- **`groupHeightMode: "fitItems"`** — cada faixa fica do tamanho exato do conteúdo.
- **Navegação (`min`/`max`)**: só trava o passado (`min` = 1 dia antes da operação mais cedo
  renderizada). Sem `max`. Zoom entre 1 h e 365 dias (`zoomMin`/`zoomMax`).
- **Fundo (fora do turno / feriado)**: itens `type: "background"` gerados por `construirItensInativos`
  para a faixa da primeira à última operação ± 21 dias, limitada a 400 dias de extensão (acima disso o
  fundo termina antes do fim do Gantt). Fim de semana e feriado pintam o dia inteiro (`cm-bg-inativo` /
  `cm-bg-feriado`); dia útil pinta antes do turno 1, o intervalo entre turnos e depois do último turno.
- **Marcador "Início do planejamento"**: `addCustomTime(agendamentoAgora)` quando há agendamento; sem
  agendamento, usa o `showCurrentTime` nativo.
- **Janela de dados**: operação sem início ou sem fim (nem agendado, nem da ordem) não é desenhada.
  Quando `fim <= início` o bloco ganha a duração mínima de 0,08 h.
- **Tooltip**: o vis-timeline injeta o próprio estilo de `.vis-tooltip` em runtime com
  `white-space:nowrap`, o que colapsa `\n` numa linha só. Sobrescrito com `!important`
  (`white-space: pre-line`) em [`gerenciador.css`](../web/gerenciador/css/gerenciador.css), porque a regra da lib vem depois no cascade.
- **Cor do bloco = item** (`corPorItem(op.codItem)`, `style: "background-color: ..."`). A origem
  Interno/Terceiro é só uma **faixa lateral** (`border-left`, classes `op-origem-interno` /
  `op-origem-terceiro`).
- **Legenda** (`.legenda-gantt`, na toolbar de zoom): Cor do bloco = item / Interno / Terceiro / Fora
  do turno / Feriado / Atraso previsto / Empurrada por falta de material / Falta de material sem
  previsão / Início do planejamento. Atraso e falta de material **não recolorem o bloco** (apagaria a
  cor do item) — viram borda tracejada + selo de texto (`::before` com `⚠`/`📦` Unicode, não ícone
  Font Awesome: o HTML do vis-timeline passa por sanitização própria).
- **Texto do bloco**: só `codItem · qtdePendente`. Número da ordem e operação ficam no tooltip.
- **Layout full-height**: diferente das outras janelas, a Carga Máquina é tipo "app": `.container`
  vira `height:100vh; display:flex; flex-direction:column; overflow:hidden`, e cada aba (`.cm-view`) é
  `flex:1` com scroll próprio (exceto a do Gantt, onde o pan é do vis-timeline). Aplicado no
  `.container`, não no `.janela` — o [`window-manager.js`](../web/gerenciador/js/window-manager.js) alterna `.janela` via `style.display` inline,
  e mexer nisso quebraria a troca de abas.
- **Config UI** (painel "Carga Máquina" em Configurações, `config-painelCargaMaquina`): três seções, cada
  uma com o próprio botão de salvar (todos pedem senha, §8):
  - _Turnos e opções_: os 4 horários + 3 toggles (Ativar Agendamento / Não adiantar antes da data inicial
    do ERP / Verificar disponibilidade de material).
  - _Recursos por Centro_: quantidade de recursos e eficiência (%) por centro, adicionar centro à mão,
    ✕ para ocultar, ▲▼ para reordenar (persiste `recursosCentros[cod].ordem`, usado para ordenar as
    faixas do Gantt) e "Restaurar lista padrão".
  - _Feriados_: adicionar (data + nome), remover, restaurar padrão.

  `prepararConfigTurnos/Feriados/RecursosCentros` (expostas em `window.Janelas.cargamaquina`) preenchem
  esses painéis e ligam os botões uma única vez (`_turnosWired` etc.). Nenhum salvamento recalcula nada.

- **Modal de senha do cálculo** (`cargamaquina-modalSenhaCalculo`) é reaproveitado para "Calcular" e
  "Salvar Tempos Padrão" (variável `acaoSenha`); no Calcular, 401 reabre o modal com "Senha incorreta.".

---

## 10. Limitações conhecidas / decisões de escopo

As pendências derivadas desta seção estão em [Ações pendentes](<../Ações pendentes.md>), seção 7.

- **`CLI_PERFIL_PR` (pegging oficial do MRP) não é usado.** É uma _stored procedure_ chamada **por
  item** (não em lote); o agendamento envolve centenas de itens distintos, e `/api/perfil-item/detalhe`
  (mesma procedure) leva ~1 s por item — minutos só nessa parte a cada "Calcular". As setas de
  dependência de material usam só dados já calculados no próprio motor (`resolverProducao`), sem
  chamada extra ao Oracle: mais rápido, mas só enxerga fornecimento vindo de outra ordem do mesmo
  conjunto agendado (não pedido de compra de matéria-prima, nem dependência entre planos de MRP).
- **Sem reagendamento manual (drag-and-drop) no Gantt**: as opções do `vis.Timeline` não incluem
  `editable`/`onMove`. Replanejamento fino exige mexer direto no ERP.
- **Sequenciamento único (EDD por prazo de entrega)** — sem FIFO, _critical ratio_ ou prioridade
  manual.
- **Vigência não filtrada**: o roteiro/estrutura não é filtrado por `DT_INI`/`DT_FIM` de vigência (mesmo
  gap documentado no [CLAUDE.md](../CLAUDE.md) para a Estrutura).
- **Quantidade usada = `QTDE_PENDENTE` da ordem** para todas as operações: o tempo de produção é
  `tempo/un × qtdePendente`, sem considerar apontamento parcial por operação (o ERP não o expõe aqui).
- **Terceiro = Interno no motor**: operação de origem Terceiro consome capacidade de centro e calendário
  como qualquer outra (§4). Se o terceiro tiver prazo fixo/lead time próprio, isso não é modelado.
- **Checagem de material depende de outras janelas**: usa estoque e pedidos de compra do IndexedDB (§5);
  compras são casadas só por código, sem máscara.
- **Feriados padrão acabam em dez/2027** (§3): depois disso, cadastrar na tela de Configurações.
- **Lixeira de cenários sem interface** (§8): restauração é manual, copiando de `cenarios/_excluidos/`.
- **Sem teste automatizado do motor**: `tests/` cobre a persistência JSON, a senha e o contrato de
  `/ordens` (§8); o agendamento, a checagem de material e o Gantt só se validam no navegador.
- **Cálculo sempre sob demanda** (botão "Calcular"): trocar de aba, reabrir a janela ou salvar uma
  config nunca recalcula sozinho.
- **Sem tempo por operação no ERP**: `TORDENS_ROT` não tem data de início/fim por operação, só a ordem
  (`DT_INICIAL`/`DT_FINAL`). Com o agendamento desligado, toda operação herda as datas da ordem.
- **Um único calendário global** (2 turnos + feriados) para toda a fábrica — sem turno por centro de
  trabalho nem por recurso.
- **Config compartilhada entre empresas**: turnos, feriados, tempos padrão e recursos são os mesmos para
  as empresas 1, 3 e 5; só o snapshot e os cenários são por empresa.
