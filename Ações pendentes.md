# Ações pendentes — Gerenciador MAZI

Inventário do que está **em aberto**. As seções 1, 3 e 4 da versão anterior (backend/concorrência,
filtros de estrutura/BOM e frontend) e a seção de documentação foram **encerradas e removidas em
2026-10-02**: tudo o que tinham foi corrigido, decidido ou descartado, e as regras que ficaram estão em
[licoes-auditorias-e-correcoes.md](Claude%20outputs/licoes-auditorias-e-correcoes.md). A numeração das
seções restantes foi mantida de propósito (2, 5, 6, 7, 8), porque outros arquivos citam itens como "2.5"
e "2.7".

Referências de linha envelhecem: confirme no código antes de mexer. **Desde 2026-10-27 o backend é dividido em
dois arquivos**: rotas, consultas e CTEs moram em `main.py`; `oracle_server.py` é só infraestrutura (ver
[plano-modularizar-oracle-server.md](Claude%20outputs/plano-modularizar-oracle-server.md)). Revisão geral dos
documentos em 2026-10-29.

Legenda de severidade: **Crítico** (afeta todos os usuários ou perde dado) · **Média** (afeta um
fluxo ou mostra número errado em caso específico) · **Baixa** (higiene, dívida técnica, cosmético).

---

## 5. MPS e planejamento

Origem: [função_MPS_calculos.md](Claude%20outputs/fun%C3%A7%C3%A3o_MPS_calculos.md).

| #   | Ação                                                                                                                                                                                                                                                                                                                                                                                             | Alvo                         | Severidade | Esforço             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- | ---------- | ------------------- |
| 5.1 | **Validação das fórmulas adaptadas pelo PCP** (itens 11-15 e 17 do documento). É a pendência mais antiga e mais importante dele: essas fórmulas **não são** as oficiais do FOCCO3I/OTIMIZA, foram derivadas aqui.                                                                                                                                                                                | decisão de negócio           | **Alta**   | Baixo (uma reunião) |
| 5.2 | **Validar o `ESTOQUE_SEG_EFETIVO`**: a fórmula `GREATEST(ESTQ_SEG, CONS_MEDIO × COB_SEG / 30)` assume que `CONS_MEDIO` é **mensal**. Se algum item tiver o campo cadastrado como consumo diário, a política infla 30×.                                                                                                                                                                           | `main.py` (`/api/ppcp/mps`)  | Média      | Baixo               |
| 5.3 | **Reinvestigar a união `TIPO='ORD_ENT'`**, omitida da cópia-CTE de `MAZ_PLANEJAMENTO_PRODUCAO_VW`. O comentário no código justifica a omissão dizendo que `TMOV_ESTQ` "não existe mais nesse schema" — **isso está errado**: `FOCCO3I.TMOV_ESTQ` existe, tem sinônimo em OTIMIZA e o usuário do app tem `GRANT SELECT` nela. Ninguém usa `ORD_ENT` hoje, mas a justificativa registrada é falsa. | `main.py` (CTE + comentário) | Baixa      | Baixo               |
| 5.4 | **`NFS_MES` não foi trazido para o MPS** — o faturado do mês corrente existe na view, ao lado do `NFS_MED3M`.                                                                                                                                                                                                                                                                                    | `main.py`                    | Baixa      | Trivial             |

---

## 6. Relatório financeiro de posição/estrutura

Origem: [funcao-relatorio-financeiro-posicao-estrutura.md](Claude%20outputs/funcao-relatorio-financeiro-posicao-estrutura.md)
— o único documento **implementado e 100% fiel ao código** (foi atualizado no próprio commit
`987ad3c`). As pendências abaixo são limitações conhecidas, não divergências.

| #   | Ação                                                                                                                                                                            | Alvo                                         | Severidade | Esforço       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------- | ------------- |
| 6.1 | **Preço não é por máscara**: vem da última NF do `COD_ITEM`, sem filtrar `TMASC_ITEM_ID`. Se variantes tiverem preço bem diferente, o faturamento esperado erra.                | `main.py` (`/api/ppcp/relatorio-financeiro`) | Média      | Médio         |
| 6.2 | **"Última NF" sem janela de tempo**: uma NF de dois anos atrás vale como preço atual, e a tela mostra a data sem sinalizar que o preço é velho.                                 | `main.py` + `relatorios.js`                  | Média      | Baixo         |
| 6.3 | **Sem teste automatizado** para `/api/ppcp/relatorio-financeiro` (confirmado: não há `test_*` para ele). A validação registrada foi manual + Playwright.                        | `tests/test_endpoints.py`                    | Média      | Baixo         |
| 6.4 | Custo cobre só componente **comprado** (`TIPO_ITEM='C'`) com saldo negativo — falta de item fabricado não gera custo (sem mão de obra / custo de conversão). Decisão de escopo. | —                                            | Baixa      | Alto se mudar |
| 6.5 | Bloco de **margem bruta/percentual** foi removido a pedido; se voltar a ser pedido, é trivial (os dois totais já vêm do endpoint).                                              | `relatorios.js`                              | Baixa      | Trivial       |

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

## 10. Origem das Demandas do MRP

Origem: [funcao-relatorio-origem-mrp.md](Claude%20outputs/funcao-relatorio-origem-mrp.md). Criado e com a
consulta em `TORDENS` corrigida e seletor OCP/OFP adicionado em 2026-11-04; plano oficial = **10**. Testes
offline em `tests/test_origem_mrp.py` (a parte ao vivo, no plano 10, ainda não foi rodada contra o Oracle).

| #    | Ação                                                                                                                                                                                                                                                                                                | Severidade                     | Esforço |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------- |
| 10.1 | **Reduzir os "pai não identificado".** No plano 25, 295 subconjuntos `30.*` não têm demanda na mesma data de fim: 18 a até 1 dia, 53 a até 7, 67 a até 30, 145 a mais de 30. Avaliar um fallback pela demanda mais próxima (tolerância de N dias), marcado como **aproximado** no front e no Excel. | Média (cadeia cortada no meio) | Médio   |
| 10.2 | **Ligação direta OFM → pedido** por `FOCCO3I.TORDENS.ITPDV_ID`, em vez de depender de uma linha `DC` na mesma data. Validar antes quantas OFMs do plano têm `ITPDV_ID` e se bate com a inferência.                                                                                                  | Baixa                          | Baixo   |
| 10.3 | **Comparar a inferência com o pegging oficial** (`CLI_PERFIL_PR`, ~1,1 s por item) numa amostra, para dar um percentual de acerto real à regra. Hoje só se sabe quantas OFs casam, não se casam com o pai certo.                                                                                    | Baixa                          | Médio   |
| 10.4 | **Rodar a parte ao vivo de `tests/test_origem_mrp.py`** (`pytest tests/test_origem_mrp.py -q`; usa o plano 10, com OCP e OFP) e medir o tempo da rota no plano 25 (166 mil linhas) antes e depois da correção de `TORDENS`.                                                                         | Baixa                          | Baixo   |

---

## 11. Apontamento de Ordens (e Consumo de Componentes)

Origem: [funcao-apontamento-ordens.md](Claude%20outputs/funcao-apontamento-ordens.md). Validado na homologação em 2026-12-01
(parcial, total, refugo e estorno conferem com a FPRD0201; saldo com refugo corrigido; nome do programa `COLETOR` no estoque). Itens
abertos, em ordem de importância:

| #    | Ação                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Severidade                                | Esforço |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------- |
| 11.1 | **Sessão travada / `KILL SESSION` (seção 4 do doc).** Final com quantidade menor que o saldo e data futura travaram a base de desenvolvimento e **nunca foram testados na homologação**; o `call_timeout` de 45 s + `pool.drop` nunca foi exercitado contra uma trava real. Testar com `DBMS_SESSION.SLEEP`, pedir ao DBA um profile (`CPU_PER_CALL`/`LOGICAL_READS_PER_CALL`) para o `MAZI_CONSUMO` e só então testar os dois casos. **Decisão adiada pelo usuário.** | Média (antes de ir a produção)            | Médio   |
| 11.2 | **Hora de início e fim** (seção 6 do doc): a tela não permite informar; a FPRD0201 grava `TIPO_APONT='IH'`, `DT_INICIO/DT_FIM/HORA_INICIO/HORA_FIM` e `TEMPO` em horas. Confirmar `INTERVALO`, multiplicação por homens e meia-noite antes de implementar.                                                                                                                                                                                                             | Baixa (no ERP é raro: só `TP` em 3 meses) | Médio   |
| 11.3 | **`QTDE_ULT_OPER` = 400 na OF 27679610** (esperado 200), reproduzido em dois ciclos. Comparar com a mesma OF feita 100% pela FPRD0201, com refugo, para saber se é o gatilho do ERP ou bug nosso.                                                                                                                                                                                                                                                                      | Média                                     | Baixo   |
| 11.4 | **Trazer `tests/test_apontamento_ordens.py`** da máquina de desenvolvimento para o repositório e ajustá-lo ao novo saldo (`_apont_ler_contexto` devolve o refugo anterior).                                                                                                                                                                                                                                                                                            | Média                                     | Baixo   |
| 11.5 | **Rótulo "opcional"** na operação 20 da OF 27679610 (`OBRIGATORIO=1` no banco nas duas operações): achar de onde sai.                                                                                                                                                                                                                                                                                                                                                  | Baixa                                     | Baixo   |
| 11.6 | **Testes que faltam na homologação:** mensagens de data futura e mês fechado; op N com a N−1 parcial (limite pelas boas da anterior?); só refugo (boas = 0); entrada 154 de sucata; operação de terceiro; ERP aberto na mesma OF; estorno na tela de apontamento da FPRD0201.                                                                                                                                                                                          | Baixa                                     | Médio   |
| 11.7 | **Consumo de Componentes:** conferir `COLETOR#I#…` no `USUARIO` de uma baixa real (o ajuste foi feito, o teste do consumo ainda não).                                                                                                                                                                                                                                                                                                                                  | Baixa                                     | Baixo   |

---
