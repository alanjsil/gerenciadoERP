# Ações pendentes — Gerenciador MAZI

Inventário do que está **em aberto**. As seções 1, 3 e 4 da versão anterior (backend/concorrência,
filtros de estrutura/BOM e frontend) e a seção de documentação foram **encerradas e removidas em
2026-10-02**: tudo o que tinham foi corrigido, decidido ou descartado, e as regras que ficaram estão em
[licoes-auditorias-e-correcoes.md](Claude%20outputs/licoes-auditorias-e-correcoes.md). A numeração das
seções restantes foi mantida de propósito (2, 5, 6, 7, 8), porque outros arquivos citam itens como "2.5"
e "2.7".

Referências de linha envelhecem: confirme no código antes de mexer.

Legenda de severidade: **Crítico** (afeta todos os usuários ou perde dado) · **Média** (afeta um
fluxo ou mostra número errado em caso específico) · **Baixa** (higiene, dívida técnica, cosmético).

---

## 2. Remover a dependência do schema OTIMIZA — o que resta

Origem: [plano-remover-dependencia-otimiza.md](Claude%20outputs/plano-remover-dependencia-otimiza.md).
Situação em 2026-10-02: **Fase 1** (views como CTE) e **Fase 2** (saldo de estoque via `SLD_ESTQ*`)
concluídas; **Fase 5** (BFS em Python no lugar de `CLI_AUX_EP_PR`) **ignorada** por falta de vantagem —
`CLI_AUX_EP_PR`/`CLI_AUX_EP_WK` continuam em uso, com grant e sinônimo; Fases 3, 4 e 6 em aberto abaixo.

| #   | Ação                                                                                                                                                                                                                                                                                                                                                                                                                                                | Severidade                       | Esforço | Pré-requisito                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ------- | ----------------------------------------------------------------------- |
| 2.2 | **Aplicar no banco os grants que já estão no script** `Claude outputs/Outros Docs/criar_user_gerenciador_mazi.sql`: ~~`FOCCO3I.TCONVERSOES` e `FOCCO3I.TCUSTO_ESTQ`~~ (aplicados em 2026-10-09; o custo de `/api/estoque/saldo` passou a usar `TCUSTO_ESTQ`) e, para o 2.5, ainda faltam `TMRP_PAR_ITENS`, `TCONFIG_ITENS` e `TVARIAVEIS`.                                                                                                          | Baixa                            | Baixo   | rodar como DBA                                                          |
| 2.4 | **Fase 3 — portar `MAZ_RET_SIT_DEM_ORD_FC` para Python** em `/api/ppcp/ordem-demandas` (regra: saldo ≥ pendente → 1; senão compara com OFs abertas → 3 ou `MAX(ID)`, com troca pelo `−ID` do roteiro final). O saldo em lote já existe nas CTEs `SLD_ESTQ*`.                                                                                                                                                                                        | Média                            | Médio   | —                                                                       |
| 2.5 | **Fase 4 — reescrever `/api/perfil-item/listar` e `/detalhe`** sem `CLI_PERFIL_PR`/`CLI_PERFIL_WK`. Ganho: acaba a **escrita** em `OTIMIZA.OTM_MENSAGEM` (e os dois `conn.commit()`) e o SQL dinâmico que, segundo o plano, concatena o parâmetro `descricao` dentro da procedure (risco de SQL injection que some com bind). Cuidado com a descrição da máscara e a regra do filtro `estoq`; comparar a saída nova com a da procedure item a item. | Média (a injeção puxa para alta) | Médio   | `GRANT SELECT` em `TMRP_PAR_ITENS`, `TCONFIG_ITENS`, `TVARIAVEIS` (2.2) |
| 2.7 | **Fase 6, resto — `REVOKE` dos grants OTIMIZA que sobrarem + `DROP` dos sinônimos correspondentes.** Só dá para revogar `MAZ_RET_SLD_ESTQ_FC` (após o 2.4) e `CLI_PERFIL_PR`/`CLI_PERFIL_WK` (se o 2.5 for feito); `CLI_AUX_EP_*` ficam. Os 6 sinônimos órfãos (`CLI_IPDV_VW`, `CLI_IPDC_VW`, `CLI_CONF_ITENS_VW`, `TORDENS`, `TDEMANDAS`, `TPREV_VENDAS`) foram deixados no banco por decisão (item 2.1, ignorado).                                | Baixa                            | Baixo   | 2.4 concluída (e 2.5, se for feito)                                     |
| 2.8 | **Documentação residual**: ao concluir 2.4/2.5, revisar `CLAUDE.md` e `plano-remover-dependencia-otimiza.md`.                                                                                                                                                                                                                                                                                                                                       | Baixa                            | Baixo   | as fases correspondentes                                                |

---

## 5. MPS e planejamento

Origem: [função_MPS_calculos.md](Claude%20outputs/fun%C3%A7%C3%A3o_MPS_calculos.md).

| #   | Ação                                                                                                                                                                                                                                                                                                                                                                                             | Alvo                                  | Severidade | Esforço             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- | ---------- | ------------------- |
| 5.1 | **Validação das fórmulas adaptadas pelo PCP** (itens 11-15 e 17 do documento). É a pendência mais antiga e mais importante dele: essas fórmulas **não são** as oficiais do FOCCO3I/OTIMIZA, foram derivadas aqui.                                                                                                                                                                                | decisão de negócio                    | **Alta**   | Baixo (uma reunião) |
| 5.2 | **Validar o `ESTOQUE_SEG_EFETIVO`**: a fórmula `GREATEST(ESTQ_SEG, CONS_MEDIO × COB_SEG / 30)` assume que `CONS_MEDIO` é **mensal**. Se algum item tiver o campo cadastrado como consumo diário, a política infla 30×.                                                                                                                                                                           | `oracle_server.py` (`/api/ppcp/mps`)  | Média      | Baixo               |
| 5.3 | **Reinvestigar a união `TIPO='ORD_ENT'`**, omitida da cópia-CTE de `MAZ_PLANEJAMENTO_PRODUCAO_VW`. O comentário no código justifica a omissão dizendo que `TMOV_ESTQ` "não existe mais nesse schema" — **isso está errado**: `FOCCO3I.TMOV_ESTQ` existe, tem sinônimo em OTIMIZA e o usuário do app tem `GRANT SELECT` nela. Ninguém usa `ORD_ENT` hoje, mas a justificativa registrada é falsa. | `oracle_server.py` (CTE + comentário) | Baixa      | Baixo               |
| 5.4 | **`NFS_MES` não foi trazido para o MPS** — o faturado do mês corrente existe na view, ao lado do `NFS_MED3M`.                                                                                                                                                                                                                                                                                    | `oracle_server.py`                    | Baixa      | Trivial             |

---

## 6. Relatório financeiro de posição/estrutura

Origem: [funcao-relatorio-financeiro-posicao-estrutura.md](Claude%20outputs/funcao-relatorio-financeiro-posicao-estrutura.md)
— o único documento **implementado e 100% fiel ao código** (foi atualizado no próprio commit
`987ad3c`). As pendências abaixo são limitações conhecidas, não divergências.

| #   | Ação                                                                                                                                                                            | Alvo                                                  | Severidade | Esforço       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------- | ------------- |
| 6.1 | **Preço não é por máscara**: vem da última NF do `COD_ITEM`, sem filtrar `TMASC_ITEM_ID`. Se variantes tiverem preço bem diferente, o faturamento esperado erra.                | `oracle_server.py` (`/api/ppcp/relatorio-financeiro`) | Média      | Médio         |
| 6.2 | **"Última NF" sem janela de tempo**: uma NF de dois anos atrás vale como preço atual, e a tela mostra a data sem sinalizar que o preço é velho.                                 | `oracle_server.py` + `relatorios.js`                  | Média      | Baixo         |
| 6.3 | **Sem teste automatizado** para `/api/ppcp/relatorio-financeiro` (confirmado: não há `test_*` para ele). A validação registrada foi manual + Playwright.                        | `tests/test_endpoints.py`                             | Média      | Baixo         |
| 6.4 | Custo cobre só componente **comprado** (`TIPO_ITEM='C'`) com saldo negativo — falta de item fabricado não gera custo (sem mão de obra / custo de conversão). Decisão de escopo. | —                                                     | Baixa      | Alto se mudar |
| 6.5 | Bloco de **margem bruta/percentual** foi removido a pedido; se voltar a ser pedido, é trivial (os dois totais já vêm do endpoint).                                              | `relatorios.js`                                       | Baixa      | Trivial       |

---

## 7. Carga Máquina — fora de escopo por decisão, mas em aberto

Origem: [função_carga_máquina.md](Claude%20outputs/fun%C3%A7%C3%A3o_carga_m%C3%A1quina.md). As duas
decisões de escopo do documento **continuam verdadeiras no código** (sem `CLI_PERFIL_PR`, sem
drag-and-drop).

| #   | Ação                                                                                                                                                                                                                                 | Severidade                     | Esforço    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ | ---------- |
| 7.1 | **Pegging oficial via `CLI_PERFIL_PR`** para as setas de dependência e a prioridade entre ordens. Descartado por custo: ~1,1 s por item × ~490 itens ≈ 9 min por "Calcular". Só volta a ser viável com cache/pré-cálculo assíncrono. | Média (valor alto, custo alto) | Alto       |
| 7.2 | **Drag-and-drop de reagendamento no Gantt** (`editable`/`onMove` do vis-timeline + persistir override no snapshot). Hoje não há nenhuma forma de ajuste manual fino.                                                                 | Média                          | Alto       |
| 7.3 | **Mais de 2 turnos / turno por centro de trabalho** — o calendário é global e fixo em 2 turnos.                                                                                                                                      | Média                          | Médio-Alto |
| 7.4 | **Sequenciamento alternativo ao EDD** (FIFO, critical ratio, prioridade manual).                                                                                                                                                     | Baixa                          | Médio      |
| 7.5 | **Entrega parcial de produção** na checagem de material: hoje a ordem "entrega" toda a quantidade pendente num evento atômico no fim da última operação.                                                                             | Baixa                          | Médio      |

---

## 8. Sugestão de Produção / capacidade — proposta nunca implementada

Origem: [sugestao_producao_capacidade_calculos.md](Claude%20outputs/sugestao_producao_capacidade_calculos.md).
**Confirmado: não existe endpoint, não existe entrada em `RELATORIOS`, não existe janela.** É uma
análise ad-hoc de 09/2026, não uma feature. As tabelas que ela usa (`TMOV_ESTQ`, `TTP_MOV_ESTQ`)
existem e o usuário do app já tem `GRANT SELECT` — a consulta é executável, só nunca virou tela.

| #   | Ação                                                                                                                                                                                                                                                                                                                                                        | Severidade              | Esforço               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | --------------------- |
| 8.1 | Transformar a consulta da §5 (Estoque + Média de Venda 3M + Média de Produção 3M por item) num `GET /api/ppcp/sugestao-producao`, no contrato `{columns, rows, count}`, com `empresa_id` parametrizado.                                                                                                                                                     | Média                   | Médio (~2-4 h)        |
| 8.2 | **Bloqueador técnico do 8.1**: a consulta do documento referencia `OTIMIZA.CLI_ITENS_VW` e `OTIMIZA.MAZ_PLANEJAMENTO_PRODUCAO_VW` **pelo nome real com schema** — proibido no app (ORA-01720). Reescrever sem o prefixo e passar por `montar_ctes(sql)`.                                                                                                    | Alta (se 8.1 for feito) | Baixo                 |
| 8.3 | Expor como relatório no dashboard (entrada nova no array `RELATORIOS`).                                                                                                                                                                                                                                                                                     | Baixa                   | Baixo                 |
| 8.4 | Decidir onde ficam as **exclusões manuais** de item da §3 (6 códigos/famílias): hardcoded no Python envelhece mal — melhor uma lista editável em Configurações ou um grupo de classificação no ERP.                                                                                                                                                         | Média                   | Médio                 |
| 8.5 | Confirmar se existe **capacidade real por item** (tempo de ciclo de molde/máquina) em algum cadastro do FOCCO3I. O documento diz que não existe, mas `TROTEIRO.TEMPO`/`TEMPO_PREPAR` + `TCENTROS_TRAB` já são usados pelo Carga Máquina — provavelmente é essa a capacidade. Hoje a distribuição é "soma tudo ÷ 22 dias úteis", reconhecidamente grosseira. | Média                   | Baixo (investigação)  |
| 8.6 | Rodar a análise para as empresas 3 e 5 (hoje o escopo é só `EMPR_ID = 1`).                                                                                                                                                                                                                                                                                  | Baixa                   | Baixo (depois do 8.1) |
| 8.7 | Decidir se a sugestão desconta ordens de fabricação/compra já abertas (`ORD` + `PDC`).                                                                                                                                                                                                                                                                      | Baixa                   | Trivial               |
| 8.8 | Excluir feriados dos dias úteis no calendário de produção (12/10 entrou como dia normal). `FERIADOS_PADRAO`/`CargaComum.ehDiaUtil` já existem e dão para reusar.                                                                                                                                                                                            | Baixa                   | Trivial               |
| 8.9 | As contagens do documento ("30 itens", "~3.180 lançamentos") são de 09/2026 e não foram reconferidas.                                                                                                                                                                                                                                                       | Informativo             | Trivial               |

---

---

## 9. Relatórios de estoque (Análise de Estoque e Extrato de Item) — o que resta

Origem: [funcao-relatorio-analise-estoque.md](Claude%20outputs/funcao-relatorio-analise-estoque.md) e
[funcao-relatorio-extrato-item.md](Claude%20outputs/funcao-relatorio-extrato-item.md). Em 2026-10-19 a suíte
`tests/` foi **confirmada presente** (o aviso anterior de que não existia estava errado) e ganhou
`test_extrato_item.py` e `test_estoque_analise.py`; os itens 9.1 e 9.2 foram concluídos.

| #   | Ação                                                                                                                                                                                              | Severidade | Esforço | Pré-requisito |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------- | ------------- |
| 9.3 | **Rodar `/resumo`, `/grupos`, `/itens` e `/item` com a janela padrão de 365 dias contra o Oracle de produção** e medir o tempo (os testes automáticos usam só janela de 7 dias).                  | Média      | Baixo   | —             |
| 9.4 | **Corrigir `/api/estoque/extrato-item`: `dt_ini`/`dt_fim` inválidos devolvem 500** (ORA-01830/01843) em vez de 400. Validar com `_est_parse_data` antes da query; o teste `xfail(strict)` passa a falhar quando corrigir — aí remover o `xfail`. | Baixa      | Trivial | —             |
| 9.5 | **Testes de front** dos dois relatórios (hoje só `node --check`) e abrir a tela do Extrato no navegador, que nunca foi aberta por quem a escreveu.                                                | Baixa      | Médio   | —             |
