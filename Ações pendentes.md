# Ações pendentes — Gerenciador MAZI

Inventário consolidado do que está em aberto, levantado em **2026-09-30** conferindo **todos** os
documentos de `Claude outputs/` contra o código real (`oracle_server.py`, 3727 linhas / 37 rotas;
`public/js/`; `tests/`) e, onde fazia diferença, contra o banco via MCP `oracle-local`.

Este arquivo é o ponto de partida para "o que falta fazer". Ele **não** substitui os documentos de
origem — cada item aponta para o seu. Referências de linha são de 2026-09-30 e envelhecem: confirme
antes de mexer.

Legenda de severidade: **Crítico** (afeta todos os usuários ou perde dado) · **Média** (afeta um
fluxo ou mostra número errado em caso específico) · **Baixa** (higiene, dívida técnica, cosmético).

---

## 1. Backend — concorrência e robustez

Origem: [AUDITORIA-2026-09-11.md](Claude%20outputs/AUDITORIA-2026-09-11.md) e
[AUDITORIA-2026-09-18-leaks-e-timeout-fetch.md](Claude%20outputs/AUDITORIA-2026-09-18-leaks-e-timeout-fetch.md).

| # | Ação | Alvo | Severidade | Esforço |
| --- | --- | --- | --- | --- |
| 1.1 | **Tirar as rotas do event loop.** As 37 rotas são `async def` mas chamam o driver `oracledb` de forma 100% síncrona, e o uvicorn roda com um único worker — logo **um event loop serializa todas as requisições**: uma query pesada (`/api/ppcp/posicao-estrutura`, `/api/carga-maquina/ordens`) trava todos os outros usuários. Consequência direta: o pool `min=2/max=20` adicionado em `8734edc` "for concurrent load" **não é aproveitado** — nunca há mais de uma conexão ativa. Correção mais simples: trocar `async def` → `def` nas rotas e no wrapper `rota_api` (o FastAPI passa a rodá-las no threadpool automaticamente). | `oracle_server.py` — todas as rotas + `rota_api` (~296-310); pool em ~181-188 | **Crítico** (é o gargalo real de concorrência hoje) | Médio (~2-4 h + teste de carga) |
| 1.2 | **Timeouts no pool Oracle.** `create_pool()` passa só `user/password/dsn/min/max/increment` — sem `call_timeout`, `wait_timeout`, `tcp_connect_timeout`, `ping_interval`. Query travada em lock/rede prende o worker (hoje, o loop inteiro). O front aborta em 60 s (`fetchComTimeout`), o backend não: a query segue rodando no Oracle depois de o navegador desistir. | `oracle_server.py` ~181-188 e `get_connection()` ~262-265 | Média/Alta | Baixo (~4 linhas + teste) |

> Já resolvido, **não reabrir**: `/api/data/{name}` (leitura arbitrária de tabela sem whitelist) foi
> removido junto com os outros 6 endpoints de exploração de schema no commit `a5a5564`. Não existe
> mais nenhuma rota de leitura arbitrária. O vazamento de conexão de 09-11 também está resolvido e
> generalizado em `db_cursor()`.

---

## 2. Remover a dependência do schema OTIMIZA

Origem: [plano-remover-dependencia-otimiza.md](Claude%20outputs/plano-remover-dependencia-otimiza.md)
(documento atualizado hoje com o status real de cada fase). Situação: **Fase 1 concluída**
(2026-09-29), **Fases 2-5 não iniciadas**, **Fase 6 parcial**.

Estado no banco hoje (lido via MCP): o usuário da aplicação é `PPCP_MAZI_CONSULTA`, com **6 grants
em objetos OTIMIZA** (todos ainda usados) e **10 sinônimos**, dos quais **6 já ficaram órfãos** com a
Fase 1.

| # | Ação | Alvo | Severidade | Esforço | Pré-requisito |
| --- | --- | --- | --- | --- | --- |
| 2.1 | **Dropar os 6 sinônimos órfãos** (`CLI_IPDV_VW`, `CLI_IPDC_VW`, `CLI_CONF_ITENS_VW`, `TORDENS`, `TDEMANDAS`, `TPREV_VENDAS` em `PPCP_MAZI_CONSULTA`). É a única parte da Fase 6 que dá para fazer hoje. | script novo, ex. `Claude outputs/Outros Docs/ajustar_grants_ppcp_mazi_consulta_so_focco.sql` | Baixa | Baixo | rodar como DBA |
| 2.2 | **Sincronizar o script de criação do usuário com a realidade**: ele documenta 4 sinônimos, existem 10. | `Claude outputs/Outros Docs/criar_user_gerenciador_mazi.sql` (~72-75) | Baixa | Baixo | — |
| 2.3 | **Fase 2 — CTE `SLD_ESTQ`** em vez das 6 chamadas de `OTIMIZA.MAZ_RET_SLD_ESTQ_FC`. Modelo já validado em `/api/estoque/saldo`. O risco é performance: hoje a função roda por linha. | `oracle_server.py` linhas 809, 852, 1032, 1292, 1294, 2664 (modelo em ~2693) | Média | Médio | nenhum grant novo |
| 2.4 | **Fase 3 — portar `MAZ_RET_SIT_DEM_ORD_FC` para Python** (regra: saldo ≥ pendente → 1; senão compara com OFs abertas → 3 ou `MAX(ID)`, com troca pelo `−ID` do roteiro final). | `oracle_server.py` ~1318, em `/api/ppcp/ordem-demandas` | Média | Médio | depende de 2.3 (usa saldo em lote) |
| 2.5 | **Fase 4 — reescrever `/api/perfil-item/listar` e `/detalhe`** sem `CLI_PERFIL_PR`/`CLI_PERFIL_WK`. Ganho colateral importante: acaba a **escrita** em `OTIMIZA.OTM_MENSAGEM` (e os dois `conn.commit()`) e o **SQL dinâmico concatenando o parâmetro `descricao`** — risco de SQL injection que desaparece com bind. | `oracle_server.py` ~2496-2692 | Média (a injeção puxa para alta) | Médio | **falta `GRANT SELECT` em `FOCCO3I.TMRP_PAR_ITENS`, `TCONFIG_ITENS`, `TVARIAVEIS`** |
| 2.6 | **Fase 5 — BFS em Python** sobre `FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM` no lugar de `CLI_AUX_EP_PR`/`CLI_AUX_EP_WK`. Os 3 chamadores não mudam. | `oracle_server.py` `_montar_estrutura_via_ep` ~663-697 | Média | **Alto** | **falta `GRANT EXECUTE` em `FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM`**; confirmar que `MAN_PLA_MONTA_FILHOS_ITEM` não grava em tabela permanente; resolver o teste que voltou 0 linhas. Plano B documentado (BFS sobre `TCAD_EST_ITE`, perdendo máscara nos filhos configuráveis) |
| 2.7 | **Fase 6, resto — `REVOKE` dos 6 grants OTIMIZA + `DROP` dos 4 sinônimos restantes.** | script do item 2.1 | Baixa | Baixo | **2.3 a 2.6 concluídas** |
| 2.8 | **Documentação residual**: quando 2.3 e 2.6 saírem, atualizar em `CLAUDE.md` o "saldo sempre vem de `MAZ_RET_SLD_ESTQ_FC`" e a seção BOM, o trecho de saldo da skill `novo-endpoint`, e `migracao-cli-aux-ep-pr-concluida.md`. | vários | Baixa | Baixo | as fases correspondentes |

---

## 3. Estrutura / BOM — filtros que nunca foram aplicados

Origem: [correcao-estrutura-vinculo-vencido-e-fantasma.md](Claude%20outputs/correcao-estrutura-vinculo-vencido-e-fantasma.md)
e [migracao-cli-aux-ep-pr-concluida.md](Claude%20outputs/migracao-cli-aux-ep-pr-concluida.md).

| # | Ação | Alvo | Severidade | Esforço |
| --- | --- | --- | --- | --- |
| 3.1 | **Vínculo com `DT_INI` no futuro continua aparecendo** (confirmado: nenhuma consulta de `TCAD_EST_ITE` referencia `DT_INI`). Decidir se um vínculo que ainda não entrou em vigor deve sair e, se sim, filtrar. No caminho da explosão o filtro é responsabilidade da procedure (recebe `SYSDATE`) — não verificado por dentro. | `oracle_server.py` `estrutura_listar` ~2025 e ~2038 | Média | Baixo na janela Estrutura; médio se for preciso validar a procedure |
| 3.2 | **Item Inativo nunca foi filtrado.** A "pendência sobre `ITEM_SIT`" estava registrada como se itens inativos tivessem sumido — é o contrário: não há **nenhum** filtro de `ITEM_SIT`/`SIT`, nem na CTE `CLI_ITENS_VW`. Decidir e, se for o caso, filtrar por consulta (mexer na CTE afeta quase todas as rotas). | `oracle_server.py` CTE `CLI_ITENS_VW` ~345-435; `estrutura_listar` ~2018-2026 | Média | Médio |
| 3.3 | **`/api/estrutura/itens-sugestao` lê `TCAD_EST_ITE` sem o filtro de `DT_FIM`** — lacuna que a correção de 16/09 não pegou. Sugere item cuja única estrutura já venceu (só autocomplete). | `oracle_server.py` ~1942-1949 | Baixa | Trivial (1 linha) |
| 3.4 | **`TP_QTDE=1` / `P_TIPO='ITENS_ESTR'` fixos** na chamada da procedure e a regra "SEM CONSIDERAR REGRA DE VALIDAÇÃO" do relatório nativo do ERP nunca investigada. Nenhuma discrepância observada até hoje. | `oracle_server.py` ~665 | Baixa | Médio (investigação em PL/SQL do ERP) |
| 3.5 | **Parâmetro morto `necessidade_producao_ja_calculada`** em `_nettar_estrutura`: está na assinatura e é lido no corpo, mas **nenhum chamador o passa** (a separação por máscara passou a vir da identidade de nó). Remover ou documentar como ponto de extensão. | `oracle_server.py` ~741-753 | Baixa | Trivial |

---

## 4. Frontend

Origem: [AUDITORIA-2026-09-11.md](Claude%20outputs/AUDITORIA-2026-09-11.md),
[AUDITORIA-2026-09-12.md](Claude%20outputs/AUDITORIA-2026-09-12.md) e
[função_carga_máquina.md](Claude%20outputs/fun%C3%A7%C3%A3o_carga_m%C3%A1quina.md).

| # | Ação | Alvo | Severidade | Esforço |
| --- | --- | --- | --- | --- |
| 4.1 | **`abrirModalDemandas` sem guard de token** — a única das funções de modal que ficou sem o padrão `buscaToken`. E piorou desde 09-12: `abrirModalPerfilItem` reaproveita **os mesmos elementos** do modal e tem token próprio, então uma resposta atrasada de `abrirModalDemandas` sobrescreve um render novo e correto do Perfil do Item (e vice-versa) — dado de uma ordem aparece sob o título de outra. Melhor solução: um token único compartilhado pelos 3 consumidores do modal. | `public/js/janelas/relatorios.js` ~832-843 | Média | Baixo (~30 min) |
| 4.2 | **Botões de exportar CSV sem `disabled` durante a execução** — 9 botões. Hoje cada clique dispara também um fetch pesado ao backend, e por causa do item 1.1 dois cliques serializam duas queries no event loop. | `public/js/janelas/config.js` ~25-35 e ~496-504 | Baixa | Baixo (~20 min) |
| 4.3 | **Store `cargaMaquinaConfig` virou resíduo**: continua sendo criada no `onupgradeneeded`, mas ninguém lê nem escreve nela desde que a config migrou para o `config.json` do servidor. | `public/js/main-logic.js` | Baixa | Trivial |
| 4.4 | **Ambiguidade de máscara na Carga Máquina**: quando um código é produzido em mais de uma máscara sem match exato, a produção própria é ignorada com um `console.warn` — o usuário não vê aviso nenhum na tela. | `public/js/janelas/cargamaquina.js` | Baixa | Baixo |
| 4.5 | **Seção 2 da auditoria 09-12 (eficiência/duplicação), 6 itens, nenhum endereçado** — nenhum afeta dado exibido: (a) `LEFT JOIN` em cadeia até `TORDENS_MOVTO_REF` multiplica linhas e exige desduplicação em Python (`oracle_server.py` ~3246-3292); (b) subquery `MASCARA` buscada e descartada em `/api/ordens-producao/listar` e `/detalhe`; (c) `mostrarStatus`/`carregarDoBanco` duplicados — agora em **5** módulos, não 4; (d) agrupamento por cabeçalho duplicado em `pedidos_venda_listar` e `pedidos_compra_listar`; (e) `garantirDetalheOrdem` indexa por `id` e `marcarVisto` por `numOrdem` (inconsistência latente); (f) `state.hashAtual` morto em `estoque.js`, `pdvenda.js`, `pdcompra.js`. | vários | Baixa | (b)(f) trivial; (a)(e) ~1-2 h; (c)(d) ~2-3 h |

---

## 5. MPS e planejamento

Origem: [função_MPS_calculos.md](Claude%20outputs/fun%C3%A7%C3%A3o_MPS_calculos.md).

| # | Ação | Alvo | Severidade | Esforço |
| --- | --- | --- | --- | --- |
| 5.1 | **Validação das fórmulas adaptadas pelo PCP** (itens 11-15 e 17 do documento). É a pendência mais antiga e mais importante dele: essas fórmulas **não são** as oficiais do FOCCO3I/OTIMIZA, foram derivadas aqui. | decisão de negócio | **Alta** | Baixo (uma reunião) |
| 5.2 | **Validar o `ESTOQUE_SEG_EFETIVO`**: a fórmula `GREATEST(ESTQ_SEG, CONS_MEDIO × COB_SEG / 30)` assume que `CONS_MEDIO` é **mensal**. Se algum item tiver o campo cadastrado como consumo diário, a política infla 30×. | `oracle_server.py` (`/api/ppcp/mps`) | Média | Baixo |
| 5.3 | **Reinvestigar a união `TIPO='ORD_ENT'`**, omitida da cópia-CTE de `MAZ_PLANEJAMENTO_PRODUCAO_VW`. O comentário no código justifica a omissão dizendo que `TMOV_ESTQ` "não existe mais nesse schema" — **isso está errado**: `FOCCO3I.TMOV_ESTQ` existe, tem sinônimo em OTIMIZA e o usuário do app tem `GRANT SELECT` nela. Ninguém usa `ORD_ENT` hoje, mas a justificativa registrada é falsa. | `oracle_server.py` (CTE + comentário) | Baixa | Baixo |
| 5.4 | **`NFS_MES` não foi trazido para o MPS** — o faturado do mês corrente existe na view, ao lado do `NFS_MED3M`. | `oracle_server.py` | Baixa | Trivial |

---

## 6. Relatório financeiro de posição/estrutura

Origem: [funcao-relatorio-financeiro-posicao-estrutura.md](Claude%20outputs/funcao-relatorio-financeiro-posicao-estrutura.md)
— o único documento **implementado e 100% fiel ao código** (foi atualizado no próprio commit
`987ad3c`). As pendências abaixo são limitações conhecidas, não divergências.

| # | Ação | Alvo | Severidade | Esforço |
| --- | --- | --- | --- | --- |
| 6.1 | **Preço não é por máscara**: vem da última NF do `COD_ITEM`, sem filtrar `TMASC_ITEM_ID`. Se variantes tiverem preço bem diferente, o faturamento esperado erra. | `oracle_server.py` (`/api/ppcp/relatorio-financeiro`) | Média | Médio |
| 6.2 | **"Última NF" sem janela de tempo**: uma NF de dois anos atrás vale como preço atual, e a tela mostra a data sem sinalizar que o preço é velho. | `oracle_server.py` + `relatorios.js` | Média | Baixo |
| 6.3 | **Sem teste automatizado** para `/api/ppcp/relatorio-financeiro` (confirmado: não há `test_*` para ele). A validação registrada foi manual + Playwright. | `tests/test_endpoints.py` | Média | Baixo |
| 6.4 | Custo cobre só componente **comprado** (`TIPO_ITEM='C'`) com saldo negativo — falta de item fabricado não gera custo (sem mão de obra / custo de conversão). Decisão de escopo. | — | Baixa | Alto se mudar |
| 6.5 | Bloco de **margem bruta/percentual** foi removido a pedido; se voltar a ser pedido, é trivial (os dois totais já vêm do endpoint). | `relatorios.js` | Baixa | Trivial |

---

## 7. Carga Máquina — fora de escopo por decisão, mas em aberto

Origem: [função_carga_máquina.md](Claude%20outputs/fun%C3%A7%C3%A3o_carga_m%C3%A1quina.md). As duas
decisões de escopo do documento **continuam verdadeiras no código** (sem `CLI_PERFIL_PR`, sem
drag-and-drop).

| # | Ação | Severidade | Esforço |
| --- | --- | --- | --- |
| 7.1 | **Pegging oficial via `CLI_PERFIL_PR`** para as setas de dependência e a prioridade entre ordens. Descartado por custo: ~1,1 s por item × ~490 itens ≈ 9 min por "Calcular". Só volta a ser viável com cache/pré-cálculo assíncrono. | Média (valor alto, custo alto) | Alto |
| 7.2 | **Drag-and-drop de reagendamento no Gantt** (`editable`/`onMove` do vis-timeline + persistir override no snapshot). Hoje não há nenhuma forma de ajuste manual fino. | Média | Alto |
| 7.3 | **Mais de 2 turnos / turno por centro de trabalho** — o calendário é global e fixo em 2 turnos. | Média | Médio-Alto |
| 7.4 | **Sequenciamento alternativo ao EDD** (FIFO, critical ratio, prioridade manual). | Baixa | Médio |
| 7.5 | **Entrega parcial de produção** na checagem de material: hoje a ordem "entrega" toda a quantidade pendente num evento atômico no fim da última operação. | Baixa | Médio |

---

## 8. Sugestão de Produção / capacidade — proposta nunca implementada

Origem: [sugestao_producao_capacidade_calculos.md](Claude%20outputs/sugestao_producao_capacidade_calculos.md).
**Confirmado: não existe endpoint, não existe entrada em `RELATORIOS`, não existe janela.** É uma
análise ad-hoc de 09/2026, não uma feature. As tabelas que ela usa (`TMOV_ESTQ`, `TTP_MOV_ESTQ`)
existem e o usuário do app já tem `GRANT SELECT` — a consulta é executável, só nunca virou tela.

| # | Ação | Severidade | Esforço |
| --- | --- | --- | --- |
| 8.1 | Transformar a consulta da §5 (Estoque + Média de Venda 3M + Média de Produção 3M por item) num `GET /api/ppcp/sugestao-producao`, no contrato `{columns, rows, count}`, com `empresa_id` parametrizado. | Média | Médio (~2-4 h) |
| 8.2 | **Bloqueador técnico do 8.1**: a consulta do documento referencia `OTIMIZA.CLI_ITENS_VW` e `OTIMIZA.MAZ_PLANEJAMENTO_PRODUCAO_VW` **pelo nome real com schema** — proibido no app (ORA-01720). Reescrever sem o prefixo e passar por `montar_ctes(sql)`. | Alta (se 8.1 for feito) | Baixo |
| 8.3 | Expor como relatório no dashboard (entrada nova no array `RELATORIOS`). | Baixa | Baixo |
| 8.4 | Decidir onde ficam as **exclusões manuais** de item da §3 (6 códigos/famílias): hardcoded no Python envelhece mal — melhor uma lista editável em Configurações ou um grupo de classificação no ERP. | Média | Médio |
| 8.5 | Confirmar se existe **capacidade real por item** (tempo de ciclo de molde/máquina) em algum cadastro do FOCCO3I. O documento diz que não existe, mas `TROTEIRO.TEMPO`/`TEMPO_PREPAR` + `TCENTROS_TRAB` já são usados pelo Carga Máquina/Plano-Alvo — provavelmente é essa a capacidade. Hoje a distribuição é "soma tudo ÷ 22 dias úteis", reconhecidamente grosseira. | Média | Baixo (investigação) |
| 8.6 | Rodar a análise para as empresas 3 e 5 (hoje o escopo é só `EMPR_ID = 1`). | Baixa | Baixo (depois do 8.1) |
| 8.7 | Decidir se a sugestão desconta ordens de fabricação/compra já abertas (`ORD` + `PDC`). | Baixa | Trivial |
| 8.8 | Excluir feriados dos dias úteis no calendário de produção (12/10 entrou como dia normal). `FERIADOS_PADRAO`/`CargaComum.ehDiaUtil` já existem e dão para reusar. | Baixa | Trivial |
| 8.9 | As contagens do documento ("30 itens", "~3.180 lançamentos") são de 09/2026 e não foram reconferidas. | Informativo | Trivial |

---

## 9. Documentação — o que ficou pendente de decisão editorial

| # | Ação | Alvo | Severidade | Esforço |
| --- | --- | --- | --- | --- |
| 9.1 | Em [correcao-posicao-itens-mascaras-raiz-mescladas.md](Claude%20outputs/correcao-posicao-itens-mascaras-raiz-mescladas.md), duas seções ficaram **marcadas** como divergentes em vez de reescritas (a que explica "por que os componentes LLC1+ continuam consolidados por código" e a segunda bala de "O que NÃO foi alterado") — hoje a consolidação é por `(COD_ITEM, TMASC_ITEM_ID)`. Reescrever se quiser o documento limpo. | esse `.md` | Baixa | Baixo |
| 9.2 | Idem em [correcao-netting-of-nao-gera-demanda-componentes.md](Claude%20outputs/correcao-netting-of-nao-gera-demanda-componentes.md): a primeira bala de "O que NÃO foi alterado" (posição de componente sempre agregada entre máscaras) não vale mais para componente configurável. | esse `.md` | Baixa | Baixo |

---

## O que foi feito nesta passagem (2026-09-30)

Para não reabrir por engano:

- Os **14 documentos** de `Claude outputs/` foram conferidos contra o código e receberam cabeçalho de
  status e/ou nota de verificação datada; números de linha e links relativos foram corrigidos (a
  pasta mudou, então link para código agora é `../oracle_server.py`).
- `CLAUDE.md` atualizado: pool de conexões Oracle, logging/middleware por IP, `rota_api`, os três
  pontos de escrita do app, usuário real do banco (`PPCP_MAZI_CONSULTA`), armadilha de GTT com pool,
  janela `planoalvo` e `carga-comum.js` que faltavam, IndexedDB v6 com o que a troca de empresa
  **não** limpa, `/api/empresas` e as exceções ao contrato `{columns, rows, count}`, e a seção de
  documentos com os caminhos e o status de cada um.
- Skill `.claude/skills/novo-endpoint/` corrigida: descrevia `with_cli_itens_vw`/`with_planejamento_vw`
  como funções distintas, quando hoje são apelidos de `montar_ctes` (que resolve as 6 views de
  `_CTES_VIEWS` num único `WITH`).
- 5 comentários de `oracle_server.py` que apontavam para `.md` removidos/movidos (`claude/...`) foram
  repontados para os arquivos atuais em `Claude outputs/`. Só comentário; nenhuma lógica mudou.
- Confirmado que `tests/test_endpoints.py` não tem mais nenhum `xfail` (commit `2e2b3c8`), como o
  `CLAUDE.md` afirma.
