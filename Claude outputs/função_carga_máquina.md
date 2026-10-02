# Carga Máquina — arquitetura e cálculos

> **Verificado em 2026-09-30:** implementado, com divergências (ver notas).
>
> Auditoria de 30/09/2026 — o endpoint, o motor de agendamento, o loop de material, as setas
> do Gantt e as duas decisões de escopo ("sem `CLI_PERFIL_PR`", "sem drag-and-drop") continuam
> exatamente como descrito. Quatro coisas mudaram desde a última revisão e foram corrigidas
> aqui:
>
> 1. **As primitivas de calendário/capacidade/material saíram deste módulo** para
>    [`../public/js/carga-comum.js`](../public/js/carga-comum.js) (`window.CargaComum`),
>    compartilhadas com a janela nova **Plano-Alvo** (agendamento reverso). Em
>    `cargamaquina.js` os nomes antigos sobrevivem como wrappers de uma linha (ver §4).
> 2. **A configuração não mora mais no IndexedDB** — foi para um JSON no servidor, via
>    `GET`/`PUT /api/carga-maquina/config`, e é compartilhada com o Plano-Alvo (ver §3).
> 3. **A cor do bloco no Gantt agora é por item**, não por origem; Interno/Terceiro virou uma
>    faixa lateral (`border-left`) — ver §9.
> 4. O arquivo cresceu para ~2258 linhas.

Documenta o módulo **Carga Máquina** ([`../public/js/janelas/cargamaquina.js`](../public/js/janelas/cargamaquina.js),
~2258 linhas): um
mini-APS (_Advanced Planning & Scheduling_) que roda **inteiramente no browser**, calculando um
agendamento fill-forward por centro de trabalho a partir das ordens de produção abertas lidas ao
vivo do Oracle. Não usa nenhuma tabela/view de agendamento do ERP — a "verdade" sobre onde cada
operação cai no tempo é 100% calculada no cliente, a partir de dados brutos de roteiro/capacidade.

Portado de um protótipo anterior (`_Pica/public/janela-cargamaquina.js`, projeto irmão baseado em
upload de XML) para este projeto (dados ao vivo via Oracle, sem upload). Ler este documento antes
de mexer em qualquer coisa relacionada a agendamento, disponibilidade de material ou no Gantt.

**Módulo irmão:** [`../public/js/janelas/planoalvo.js`](../public/js/janelas/planoalvo.js) (janela
"Plano-Alvo", endpoint `GET /api/plano-alvo/dados`) é o espelho **backward** deste motor — o
usuário digita item + máscara + quantidade + data-alvo (sem ordem real no ERP) e o cálculo recua
no tempo. Os dois compartilham as primitivas de `carga-comum.js` e a **mesma** configuração de
turnos/feriados/recursos por centro. Mexer numa primitiva mexe nos dois.

## Índice

1. Fonte de dados (`/api/carga-maquina/ordens`)
2. Modelo de dados: "operação agendável"
3. Configuração e persistência (JSON no servidor + IndexedDB)
4. Motor de agendamento (fill-forward)
5. Checagem de disponibilidade de material
6. Violações de prazo
7. Setas de precedência/dependência (Gantt)
8. Snapshot e cenários salvos
9. Frontend: Gantt, layout, config UI
10. Limitações conhecidas / não implementado
11. Primitivas compartilhadas (`carga-comum.js`) e o módulo irmão Plano-Alvo

---

## 1. Fonte de dados — `GET /api/carga-maquina/ordens` ([`../oracle_server.py`](../oracle_server.py), linha 3373)

Endpoint **bulk** (3 queries, sem N+1): traz de uma vez todas as ordens de produção abertas da
empresa, cada uma com o roteiro completo e, por operação, os componentes que ela consome.

Escopo (igual a `/api/ordens-producao/listar`): `TORDENS.FINAL = 0 AND TIPO_ORDEM <> 'OFE'`.

### Query 1 — cabeçalho da ordem

Mesma forma de `/api/ordens-producao/listar` (via `montar_ctes`, junta `CLI_ITENS_VW` pra
pegar `COD_ITEM`/`DESC_TECNICA`/unidade). Devolve `numOrdem, codItem, mascaraId, descricao,
unidMed, qtde, qtdeEntregue, qtdeRefugo, qtdePendente, situacao, dtInicial(Ts), dtFinal(Ts)`.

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

Duas colunas que **nenhum outro endpoint deste projeto usava antes desta feature**:

- **`TOPERACAO.ORIGEM`** — `VARCHAR2(1)`, valores confirmados no banco: `'I'` (Interno) / `'T'`
  (Terceiro). É por-operação-mestre (não por-linha-de-roteiro), mapeado no Python
  (`ORIGEM_OPERACAO_MAP`) pra `"Interno"`/`"Terceiro"` antes de sair na API. Endpoints antigos
  (`/api/ordens-producao/detalhe`, `/api/roteiros/listar`) tinham um campo `"origem"` mas sempre
  hardcoded como string vazia — nunca vinha do banco. Aqui vem de verdade.
- **`r.UNID_MED_ID`** (via `TUNID_MED.COD_UNID_MED`) — a unidade do `TEMPO` da linha de roteiro.
  Valores vistos no banco: `S` (segundo), `MIN` (minuto), `H` (hora) — às vezes também `UN`/`PC`
  quando a linha não representa tempo de verdade. `TORDENS_ROT.TEMPO_PREPAR` **não** passa por essa
  conversão — é sempre segundos, direto.

### Query 3 — componentes por operação (todas as ordens abertas de uma vez)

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

**`FOCCO3I.TORDENS_CON`** — primeira e única query do projeto que usa essa tabela (todo o resto do
código só usa `TDEMANDAS` "achatado", sem quebra por operação). Colunas: `ID, DEMANDA_ID,
PER_CONSUMO, TORDEN_ROT_ID, IND_GERADO, IND_REM_RET` — é a ponte que diz **qual operação
específica** (`TORDEN_ROT_ID`, FK pra `TORDENS_ROT.ID`) consome cada linha de `TDEMANDAS`. Sem essa
tabela não dá pra saber em qual operação do roteiro um componente é necessário — só o total da
ordem, que é o que os outros endpoints fazem.

Python agrupa as 3 queries em memória: `{ordens: [{...cabeçalho, roteiro: [{...op, componentes:
[...]}]}], count}`. Tamanho real observado (empresa 1, ordens abertas): **634 ordens, 854
operações de roteiro, 3047 vínculos de componente** (medição de 09/2026 — o ERP muda todo dia,
tratar como ordem de grandeza) — bulk único, sem paginação, tranquilo pro volume atual.

---

## 2. Modelo de dados — "operação agendável" (`construirOperacoesDeOrdens`)

Achata `ordens[].roteiro[]` numa lista flat, uma entrada por linha de roteiro. Campos principais:

```
opId (= rotId), numOrdem, codItem, descricao, unidMed, qtdePendente, mascaraId,
seq, codOperacao, descOperacao, codCentro, descCentro, origem ("Interno"/"Terceiro"),
tempo, tempoPreparo (segundos), unidMedTempo (unidade do TEMPO cru, pro modal),
semTempo, tempoEstimado, tempoPadraoSeg,
dtInicialDate, dtFinalDate (Date, da ORDEM — não da operação, ERP não guarda datas por operação),
horasProducao, horasPreparo, horasTotal,
componentes: [...],
_busca (string normalizada pra filtro de texto)
```

**Conversão de tempo** (`paraSegundos(valor, unidMed)`): `"H"` → ×3600, `"MIN"` → ×60, qualquer
outra coisa (incl. `"S"`, vazio) → já é segundo, usa direto.

**Fallback "tempo padrão"**: quando `TORDENS_ROT.TEMPO <= 0` (muito comum — boa parte do roteiro
real não tem tempo cadastrado), procura em `estado.temposPadrao["<codCentro>::<codOperacao>"]`
(configurável na aba Tempo Padrão). Achou → `tempoEstimado = true`, usa o valor configurado. Não
achou → `semTempo = true`, `horasProducao = 0` pra essa operação (só o preparo conta, se houver).

`horasProducao = (segundosPorUnidade × qtdePendente) / 3600`. `horasPreparo = tempoPreparo / 3600`.
`horasTotal = horasProducao + horasPreparo`.

---

## 3. Configuração e persistência

> **Mudou depois da primeira versão deste documento (conferido em 30/09/2026).** A config
> **saiu do IndexedDB** e passou para um arquivo JSON no servidor, exposto por
> `GET /api/carga-maquina/config` (devolve o dict inteiro) e
> `PUT /api/carga-maquina/config` (grava **uma chave por vez**, corpo `{"chave", "valor"}` —
> justamente pra uma aba não sobrescrever com payload parcial o que outra aba salvou). No
> backend é `_load_config`/`_save_config`/`_config_cache` + `_config_lock`, no topo do
> `oracle_server.py`. O frontend fala com isso por `CargaComum.configGet(M, chave, padrao)` /
> `CargaComum.configSet(M, chave, valor)`, que cacheia o GET numa promise única
> (`_configApiPromise`) — em `cargamaquina.js` os nomes locais `configGet`/`configSet`
> sobrevivem como wrappers de uma linha.
>
> Motivo da mudança: a **mesma** config é consumida pelo Plano-Alvo, e config no IndexedDB
> ficaria presa a um navegador/máquina. Consequência: turnos, feriados e recursos por centro
> agora são cadastro **do servidor**, compartilhado por todos os usuários e por todas as
> empresas — trocar de empresa não zera mais nada disso.
>
> O object store `cargaMaquinaConfig` **deixou de ser criado** pelo `onupgradeneeded` do
> `main-logic.js` em 2026-10-02 (nenhum código lia/escrevia nele). Bancos que já existiam mantêm a store
> vazia, porque a versão do IndexedDB não foi alterada — é só resíduo inofensivo.

O banco IndexedDB `MaziMRP` está hoje na **versão 6** (não 5 — o bump 6 criou as stores do
Plano-Alvo) e guarda ainda, para este módulo:

| Store                  | keyPath                  | Conteúdo                                                     | Zera ao trocar empresa? |
| ---------------------- | ------------------------ | ------------------------------------------------------------ | ----------------------- |
| `cargaMaquinaSnapshot` | `id` (só `"atual"`)      | Último agendamento calculado (operações serializadas + meta) | Sim                     |
| `cargaMaquinaCenarios` | `id` (`"cm_"+timestamp`) | Cenários nomeados salvos pelo usuário                         | Sim                     |
| `cargaMaquinaConfig`   | `chave`                  | **Resíduo** — não é mais criada; só existe em bancos antigos | —                       |
| `planoAlvoLinhas` / `planoAlvoResultado` | `id`   | Da janela Plano-Alvo, não deste módulo                       | Sim                     |

Chaves da config (no JSON do servidor; as constantes `CHAVE_*` em `cargamaquina.js`):

- **`turnos`** — `{turno1Inicio, turno1Fim, turno2Inicio, turno2Fim, agendamento, pisoDtInicial,
verificarMaterial}`. Padrão: `07:30-11:40` / `12:40-17:30`, `agendamento: true`,
  **`pisoDtInicial: false`**, `verificarMaterial: true`.
- **`feriados`** — `[{data:"YYYY-MM-DD", nome}]`. Padrão embutido `FERIADOS_PADRAO` (feriados
  nacionais 2026/2027, fixos + móveis), 100% editável/restaurável pela UI.
- **`temposPadrao`** — `{"<codCentro>::<codOperacao>": segundosPorUnidade}`.
- **`recursosCentros`** — `{codCentro: {quantidade, eficiencia, nome?, ordem?, excluido?}}`.
  `ordem` é a posição de exibição (botões ▲▼ na tabela de config — ver §9); `excluido: true` é só
  filtro de exibição da tela de config, nunca afeta o motor (`recursoCentro()` continua vendo
  qualquer centro com operações reais, configurado ou não — default 1 recurso / 100% eficiência).

`CENTROS_PADRAO` (15 centros hardcoded, códigos reais confirmados no banco) é só uma **semente**
pra tabela de config não começar vazia antes do primeiro cálculo — união com os centros vistos nas
ordens carregadas (`centrosPadraoUniao`), nunca um filtro.

Nenhum salvamento de config (turnos, feriados, recursos, tempos padrão) recalcula o agendamento
sozinho — todos só persistem + mostram "clique em Calcular pra aplicar". Cálculo é **sempre sob
demanda** (clique explícito em "Calcular Carga Máquina"), nunca automático ao trocar de aba/config.

---

## 4. Motor de agendamento (fill-forward)

### Primitivas de calendário

> **Mudou (30/09/2026):** essas primitivas foram **extraídas** para
> [`../public/js/carga-comum.js`](../public/js/carga-comum.js) (`window.CargaComum`), para serem
> compartilhadas com o Plano-Alvo. São funções **puras** — recebem `turnos`/`feriados`/
> `recursosCentros` por parâmetro em vez de ler `estado.*`. Em `cargamaquina.js` os nomes
> `obterTurnosConfig()`, `proximoInstanteUtil(date)`, `clampFuturo`, `contarDiasUteis`,
> `recursoCentro`, `capacidadeCentroHoraria`, `paraSegundos`, `primeiroSlotLivre` sobrevivem como
> wrappers de uma linha que injetam o estado do módulo. **`ehDiaUtil` e `avancarHorasUteis` não
> existem mais como nome local** em `cargamaquina.js` — só dentro do `CargaComum`, alcançados
> indiretamente por `proximoInstanteUtil`/`primeiroSlotLivre`.
>
> `carga-comum.js` também exporta os **espelhos backward** usados só pelo Plano-Alvo
> (`instanteUtilAnterior`, `recuarHorasUteis`, `ultimoSlotLivreAntes`) e a persistência de
> config (`configGet`/`configSet`, §3) e de material (`construirSaldoEstoquePorItem`,
> `construirComprasPendentesPorCodigo`, `resolverProducao`, `construirTimelineItem`,
> `saldoNoInstante`, §5).

Só dois turnos suportados (hardcoded). `avancarHorasUteis(inicio, horas, cfgTurnos, feriados)` é a
primitiva "some N horas úteis" — consome tempo dentro do(s) turno(s), pulando fim de
semana/feriado/almoço/fora de expediente automaticamente. `clampFuturo(date, agora)` nunca deixa
uma âncora cair no passado.

### Busca de vaga (`primeiroSlotLivre`)

Dado um array ordenado de intervalos já ocupados **de uma pista específica** (um recurso paralelo
de um centro) + instante mínimo + duração necessária: percorre os intervalos, primeiro "buraco"
onde a operação cabe inteira (sem sobrepor) vence. _First-fit_ clássico, O(n) por tentativa.

### Passe único (`executarPasseAgendamento(ops, agora, respeitarPisoErp, pisosMateriais)`)

1. Agrupa por `numOrdem`, ordena operações de cada ordem por `seq` (sempre sequencial dentro da
   mesma ordem — nunca paraleliza operações de UMA ordem entre si).
2. **Prioridade entre ordens diferentes = `DT_FINAL` (prazo), não `DT_INICIAL`.** Ordens são
   processadas em ordem crescente de prazo (EDD — _earliest due date first_); sem `DT_FINAL` vai
   pro fim (`Infinity`). Isso decide **quem pega o slot mais cedo** quando duas ordens disputam o
   mesmo centro/recurso — a data de início do ERP não entra nessa decisão.
3. Âncora de início de cada ordem: `agora`, a menos que `respeitarPisoErp` (toggle "Não adiantar
   antes da data inicial do ERP", **desmarcado por padrão**) esteja ligado — aí vira
   `max(DT_INICIAL, agora)`. Se houver um piso de material (`pisosMateriais[numOrdem]`, do loop de
   material — ver §5), esse piso vence se for mais tarde.
4. Por operação: acha/cria as `recurso.quantidade` pistas paralelas do centro (1ª vez que o centro
   aparece), calcula `horasAgendamento = horasTotal / eficiência` (piso mínimo
   `PISO_DURACAO_OPERACAO_HORAS = 0.08h` ≈ 4,8min pra nunca ter duração zero), escolhe a pista com
   **menor fim** entre as `quantidade` disponíveis (balanceamento guloso), reserva o slot (+1s de
   folga pra próxima operação não colar exatamente em cima), e encadeia `prevFimOrdem` pra próxima
   operação da mesma ordem.

### Orquestrador (`calcularAgendamento`)

- Toggle "Ativar Agendamento" desligado → devolve as operações sem nenhum campo `ag*` (Gantt cai
  pro fallback: datas do ERP por ordem, repetidas em todas as operações dela).
- Ligado → 1 passe fill-forward. Se "Verificar Material" desligado, para aqui (`agMaterialOk =
undefined`). Ligado → entra no loop de ponto-fixo de material (§5), até 6 iterações.

---

## 5. Checagem de disponibilidade de material

Simulação de saldo corrente **independente do MPS/MRP** (não usa `MAZ_PLANEJAMENTO_PRODUCAO_VW`
nem `CLI_PERFIL_PR`/`TPERFIL_ITENS` — ver §10 sobre essa decisão, **reconfirmada em 30/09/2026**),
construída em cima de dados já carregados no IndexedDB por outras janelas. As funções citadas
abaixo (`construirTimelineItem`, `resolverProducao`, `saldoNoInstante`...) hoje moram em
`carga-comum.js`; `cargamaquina.js` as chama por wrapper:

- **Saldo atual**: `M.MaziIndex.estoquePorChave` (populado pela janela Estoque), somado por
  `codigo|mascaraId` — a chave do store inclui almoxarifado, então soma todos.
- **Compras pendentes**: `M.MaziIndex.pedidosCompraPorId` (janela Pedidos de Compra), linhas com
  `qtde - qtdAtendida - qtdCancelada > 0` e `dtEntregaTs` preenchida.
- **Produção pendente**: das **próprias operações agendadas neste cálculo** — cada ordem "entrega"
  sua `qtdePendente` inteira no instante em que a **última** operação dela termina (evento atômico,
  sem entrega parcial). Indexado por `codigo|mascaraId` exato e por `codigo` sozinho (fallback).
- **Consumo**: uma operação com componentes consome cada um no **início** dela (`agInicioDate`),
  não no fim.

`construirTimelineItem` monta, por item, uma lista de eventos `{data, delta}` (saldo inicial +
compras + produção + consumo), ordena por data, calcula saldo acumulado corrido. Se o saldo no
instante em que uma operação precisa do componente for negativo, procura (numa timeline
alternativa, **sem** o próprio evento de consumo dessa operação) a primeira data futura em que o
saldo voltaria a cobrir a necessidade — essa é a `dataDisponivel` do item faltante.

**Ambiguidade de máscara**: se um código é produzido em mais de uma máscara diferente e não há
correspondência exata, a produção própria é **ignorada** pra esse item — evita casar com a variante
errada. Desde 2026-10-02 isso também aparece na tela: os códigos afetados ficam num `Set`
(`estado._alertasMascaraMaterial`, recriado a cada `calcularAgendamento`) e o painel "Máscara ambígua
na checagem de material" de `renderViolacoesMaterial` os lista, além do `console.warn` (uma vez por
código). O Plano-Alvo não precisa disso: ele checa material com produção pendente vazia.

**Loop de ponto-fixo** (`calcularAgendamento`, até `MAX_ITERACOES_MATERIAL = 6`): cada rodada acha
os problemas do agendamento atual; pra cada um com `dataDisponivel` conhecida, registra um "piso"
pra ordem inteira (`pisosMateriais[numOrdem]`) se for mais tarde que o piso já registrado; se algum
piso mudou, roda `executarPasseAgendamento` de novo do zero (não incrementalmente) com esses pisos.
Para quando não sobra problema ou quando nenhum piso muda. Ordens sem nenhuma previsão de
recebimento que resolva a falta (`semPrevisao: true`) **nunca** têm a data movida — ficam
permanentemente marcadas, sem entrar no loop.

**Ordem fornecedora** (usado só pra desenhar seta — ver §7): pra cada item faltante com
`dataDisponivel` conhecida, varre as ordens de produção própria candidatas (`resolverProducao`) e
pega a que entrega mais tarde ainda `<= dataDisponivel` — essa é a "ordem fornecedora". Fica
gravado em `item.ordemFornecedora` (pode ser `null` — resolvido por estoque/compra, sem ordem pra
apontar). Agregado por operação em `op.agOrdensFornecedoras` (lista de `numOrdem` únicos).

Depois do loop, `op.agMaterialOk` (`true`/`false`/`undefined`), `agMaterialSemPrevisao`,
`agMaterialItensFaltantes`, `agEmpurradaPorMaterial` (a ordem levou piso de material em **algum**
momento do loop, mesmo que tenha sido resolvido no final — ver legenda do Gantt) ficam gravados em
cada operação.

---

## 6. Violações de prazo (`analisarViolacoes`)

Só pós-processamento, não afeta o cálculo: por ordem, `fimReal = max(agFimDate || dtFinalDate)`
entre as operações; se `fimReal > DT_FINAL` (prazo do ERP), é violação (`atrasoDias =
ceil((fimReal-prazo)/86400000)`). Roda sempre sobre o conjunto **completo** (nunca o filtrado por
tela) — os filtros de busca/data/Interno-Terceiro só afetam o Gantt e a lista por centro (aba
Carga), nunca KPIs, Ocupação ou Violações.

---

## 7. Setas de precedência/dependência (Gantt)

vis-timeline não tem API nativa de "linha entre dois itens" — implementado como um `<svg>` extra
posicionado por cima do Gantt (`position:absolute`, `pointer-events:none`), com os pontos
calculados via `getBoundingClientRect()` dos blocos (cada bloco ganha uma classe única
`gantt-op-<id>`). Curva bezier simples (`M x1,y1 C midX,y1 midX,y2 x2,y2`), redesenhada em todo
evento `timeline.on("changed")` (pan/zoom) e via `ResizeObserver` no container.

Desenhado ao **clicar** numa operação (`destacarCadeiaPrecedencia`), não permanentemente pra todas
as ~850 operações de uma vez (ruído visual + custo). Dois tipos de par, na mesma cadeia:

- **`sequencia`** — entre operações consecutivas (por `seq`) da **mesma ordem**, sempre desenhada.
  Azul; vermelha se a ordem está com violação de prazo.
- **`material`** — da **última operação** da ordem fornecedora (`op.agOrdensFornecedoras`) até a
  operação desta ordem que ficou com falta desse componente. Amarela, tracejada. **Só enxerga
  fornecimento vindo de outra ordem do próprio conjunto agendado neste cálculo** — não rastreia
  pedido de compra nem dependência via `CLI_PERFIL_PR`/outro plano de MRP (ver §10).

`estado._itemIdsPorOrdem` (`numOrdem -> [{itemId, seq}]` ordenado) é o índice usado pra montar as
cadeias — espelha `ganttOpsPorId`/`itemIdsPorOrdemGantt` do módulo original.

---

## 8. Snapshot e cenários salvos

`cargaMaquinaSnapshot` guarda o **último** agendamento calculado (serializado — `Date` vira
epoch-ms antes de gravar, `desserializarOperacoes` desfaz na leitura). `ativar()` da janela nunca
recalcula sozinho — só carrega esse snapshot; sem snapshot, mostra a tela "Nenhum cálculo salvo
ainda" com botão pra calcular. Salvar um cenário nomeado (`cargaMaquinaCenarios`) também atualiza o
snapshot ativo. Carregar um cenário salvo sobrescreve o snapshot ativo e re-renderiza.

---

## 9. Frontend: Gantt, layout, config UI

- **vis-timeline 7.7.3** via CDN (jsdelivr), carregado antes de `cargamaquina.js` no
  `index.html`. Único consumidor de vis-timeline no projeto.
- **`stack: false` + `stackSubgroups: true`** (não o default `stack:true`): com `stack:true` o
  vis-timeline evita sobreposição _visual_ olhando a largura renderizada do texto (não só a
  duração real), o que com muitas operações curtas gerava dezenas de linhas por centro sem relação
  nenhuma com `recurso.quantidade`. Com `stack:false`, cada `subgroup` (`op.agRecurso`, uma
  pista/recurso) vira exatamente **uma** linha fixa — o motor já garante que operações da mesma
  pista nunca se sobrepõem no tempo.
- **`groupHeightMode: "fitItems"`** (não o default `"auto"`) — cada faixa fica do tamanho exato do
  conteúdo, sem sobra de altura.
- **Navegação (`min`/`max`)**: só trava o passado (`min` = 1 dia antes da operação mais cedo
  renderizada). **Sem `max`** — o futuro fica livre, igual o módulo original.
- **Tooltip**: vis-timeline injeta a própria folha de estilo do tooltip (`.vis-tooltip`) em
  runtime, com `white-space:nowrap` por padrão — **colapsa qualquer `\n` numa linha só**. Overridado
  com `!important` (`white-space: pre-line`) em `gerenciador.css`, já que a regra injetada pela lib
  vem depois da nossa no cascade.
- **Cor do bloco = item** (`corPorItem(op.codItem)`, aplicado como `style:
"background-color: ..."` no item do vis-timeline). **Mudou desde a primeira versão deste
  documento:** antes o fundo do bloco era a origem (Interno/Terceiro); hoje a origem é só uma
  **faixa lateral** (`border-left`, classes `op-origem-interno` / `op-origem-terceiro`), pra
  liberar o fundo e conseguir distinguir os itens de bate-pronto no Gantt.
- **Legenda** (`.legenda-gantt`, dentro da própria toolbar de zoom): Cor do bloco = item /
  Interno / Terceiro / Fora do turno / Feriado / Atraso previsto / Empurrada por falta de
  material / Falta de material sem previsão / Início do planejamento. Atraso e falta de material
  **não recolorem o bloco inteiro** (apagaria a cor do item) — viram borda tracejada + selo de
  texto (`::before` com `⚠`/`📦` Unicode, não ícone Font Awesome — content HTML do vis-timeline
  passa por sanitização própria).
- **Texto do bloco**: só `codItem · qtdePendente`. Número da ordem e operação saíram do bloco (a
  trilha já diz o centro) e continuam no tooltip.
- **Layout full-height/full-width**: diferente das outras janelas (`.container` com `max-width` e
  altura natural, página inteira rola), Carga Máquina é tipo "app": `.container` vira
  `height:100vh; display:flex; flex-direction:column; overflow:hidden`, cada aba (`.cm-view`) é
  `flex:1` com scroll próprio (exceto a do Gantt, que não tem scroll de página — quem cuida do
  scroll/pan ali é o próprio vis-timeline). Aplicado no `.container`, não no `.janela` (que o
  `window-manager.js` alterna via `style.display` inline block/none — mexer nisso quebraria a troca
  de abas).
- **Config UI** (aba "Carga Máquina" em Configurações): turnos + 3 toggles (Ativar Agendamento /
  Não adiantar antes da data inicial do ERP / Verificar material) com os mesmos textos explicativos
  do módulo original; tabela de Recursos por Centro com botões ▲▼ de reordenação (persiste
  `recursosCentros[cod].ordem`, usado pra ordenar as linhas do Gantt — equivalente ao drag-order do
  original, sem precisar implementar drag-and-drop de verdade); feriados com add/remover/restaurar
  padrão.

---

## 10. Limitações conhecidas / não implementado (decisões deliberadas)

- **`CLI_PERFIL_PR` (pegging oficial do MRP) não é usado.** Cogitado pra alimentar as setas de
  dependência de material e/ou a prioridade entre ordens, mas descartado por custo: é uma
  _stored procedure_ chamada **por item** (não em lote), e o agendamento envolve ~490 itens
  distintos nas 634 ordens abertas atuais. Medido na prática via `/api/perfil-item/detalhe` (mesma
  procedure): **~1,1s por item**, sequencial → **~9 minutos** só pra essa parte se fosse chamada
  pra todos os itens a cada "Calcular". As setas de dependência de material usam só dados já
  calculados no próprio motor (`resolverProducao`), zero chamada extra ao Oracle — mais rápido, mas
  só enxerga fornecimento vindo de outra ordem do mesmo conjunto agendado (não pedido de compra de
  matéria-prima, nem dependência entre planos de MRP diferentes).
- **Sem reagendamento manual (drag-and-drop) no Gantt** — reconfirmado em 30/09/2026: as opções
  do `vis.Timeline` **não** incluem `editable`/`onMove`, então o vis nem habilita arrasto de item.
  Qualquer replanejamento fino exige mexer direto no ERP. (Desde então existe o **Plano-Alvo**,
  que é a válvula de escape: simula "quero X até tal data" sem tocar no ERP — mas é uma agenda
  própria e limpa, não um arrasto dentro da carga real.)
- **Sequenciamento único (EDD por prazo de entrega)** — sem priorização alternativa (FIFO, _critical
  ratio_, prioridade manual).
- **`TCAD_EST_ITE`**/roteiro não filtra por `DT_INI`/`DT_FIM` de vigência (mesmo gap pré-existente
  documentado no `CLAUDE.md` pra Estrutura).
- Todo o cálculo roda **sob demanda** (clique em "Calcular"), nunca automático — trocar de aba,
  reabrir a janela ou salvar uma config nunca recalcula sozinho.
- **Sem tempo por operação no ERP** — `TORDENS_ROT` não tem data de início/fim por operação, só a
  ordem tem (`DT_INICIAL`/`DT_FINAL`). Toda operação de uma ordem herda as datas da ordem quando o
  agendamento está desligado.
- **Um único calendário global** (2 turnos + feriados) para toda a fábrica — não há turno por
  centro de trabalho nem por recurso.

---

## 11. Primitivas compartilhadas (`carga-comum.js`) e o módulo irmão Plano-Alvo

Seção acrescentada na auditoria de 30/09/2026.

[`../public/js/carga-comum.js`](../public/js/carga-comum.js) (`window.CargaComum`, ~371 linhas,
carregado no `index.html` antes das janelas) concentra tudo que os dois motores de agendamento do
projeto usam em comum. Todas as funções são puras: recebem `turnos`/`feriados`/`recursosCentros`
por parâmetro, nunca leem `estado.*` de um módulo.

| Grupo                | Funções                                                                                                                                     | Quem usa                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Calendário (forward) | `fmtDataIso`, `paraSegundos`, `turnosPadrao`, `obterTurnosConfig`, `ehDiaUtil`, `proximoInstanteUtil`, `avancarHorasUteis`, `clampFuturo`, `contarDiasUteis` | Carga Máquina + Plano-Alvo |
| Calendário (backward) | `instanteUtilAnterior`, `recuarHorasUteis`, `ultimoSlotLivreAntes`                                                                          | só Plano-Alvo           |
| Capacidade           | `recursoCentro`, `capacidadeCentroHoraria`, `primeiroSlotLivre`                                                                              | Carga Máquina (+ `recursoCentro` no Plano-Alvo) |
| Config               | `configGet`, `configSet` (falam com `/api/carga-maquina/config`, ver §3)                                                                      | os dois                 |
| Material             | `construirSaldoEstoquePorItem`, `construirComprasPendentesPorCodigo`, `resolverProducao`, `construirTimelineItem`, `saldoNoInstante`          | os dois                 |

**Plano-Alvo** ([`../public/js/janelas/planoalvo.js`](../public/js/janelas/planoalvo.js), ~817
linhas, janela `planoalvo`, endpoint `GET /api/plano-alvo/dados`) é o espelho **backward**: não
existe ordem no ERP: o usuário monta linhas de `{item, máscara, quantidade, data-alvo}` e o motor
(`executarPassoBackward`) recua no tempo a partir da data-alvo, operação a operação do **item
raiz**, usando `ultimoSlotLivreAntes` em vez de `primeiroSlotLivre`. Diferenças de escopo
deliberadas em relação a este módulo:

- **Agenda própria e limpa** — não mistura com a carga real das ordens abertas (cada cálculo parte
  de intervalos vazios por centro).
- **Só o item raiz é agendado por capacidade**; a árvore BOM abaixo dele vira uma checagem de
  material simplificada (`avaliarMaterialSimplificado`): um único evento de consumo, na data
  calculada de início da 1ª operação do raiz, **sem** loop de ponto-fixo.
- **Roteiro vem de `FOCCO3I.TROTEIRO`** (roteiro-mestre do item, filtrando `ALTERNATIVO = 0`,
  `INATIVA = 0` e vigência `DT_INICIO..DT_FIM`), não de `TORDENS_ROT` — não há ordem de onde tirar
  roteiro.
- Compartilha com este módulo **a mesma config** de turnos/feriados/recursos por centro (§3) e
  os mesmos `MaziIndex.estoquePorChave`/`pedidosCompraPorId` para material.
- Persiste em IndexedDB nas stores próprias `planoAlvoLinhas` / `planoAlvoResultado`.
