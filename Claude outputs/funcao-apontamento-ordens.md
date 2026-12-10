# Apontamento de Ordens (Relatórios > PPCP)

Tela que equivale à **FPRD0201** do ERP: aponta a produção de uma operação do roteiro de uma OF. Este documento reúne a receita
de gravação validada (pacotes do ERP), o estorno, as regras da tela, as rotas, os resultados da homologação e as pendências.

**Última revisão:** 2026-12-10 — final parcial validado na homologação e liberado por padrão (seção 4); saldo limitado pelas operações anteriores (seção 7). Antes, em 2026-12-09: caminhos atualizados para `backend/` e `web/gerenciador/`; autenticação das rotas de gravação
corrigida (login do Focco, não mais `X-Senha-Controle`); `tests/test_apontamento_ordens.py` já está no repositório (46 casos).

## Índice

- [1. O que é um apontamento no ERP](#1-o-que-é-um-apontamento-no-erp)
- [2. O que acontece ao apontar (receita validada)](#2-o-que-acontece-ao-apontar-receita-validada)
- [3. Estorno](#3-estorno)
- [4. O que TRAVOU na base de desenvolvimento](#4-o-que-travou-na-base-de-desenvolvimento)
- [5. O que o ERP NÃO valida (a validação é da tela)](#5-o-que-o-erp-não-valida-a-validação-é-da-tela)
- [6. Hora de início e fim: o campo que a tela NÃO tem (para implementar depois)](#6-hora-de-início-e-fim-o-campo-que-a-tela-não-tem-para-implementar-depois)
- [7. Regras da tela (`_apont_bloqueio`)](#7-regras-da-tela-_apont_bloqueio)
- [8. Rotas (todas `def`; a gravação exige o login do Focco)](#8-rotas-todas-def-a-gravação-exige-o-login-do-focco)
- [9. Nome do programa no estoque (`COLETOR`)](#9-nome-do-programa-no-estoque-coletor)
- [10. Resultados na homologação (2026-12-01, Alan)](#10-resultados-na-homologação-2026-12-01-alan)
- [11. Pendências conhecidas](#11-pendências-conhecidas)
- [12. Como foram feitos os experimentos (para repetir)](#12-como-foram-feitos-os-experimentos-para-repetir)

É a **segunda rota que grava no Oracle** do projeto (a primeira é o Consumo de Componentes, descrito na
[seção do CLAUDE.md](../CLAUDE.md#arquitetura); o doc próprio `funcao-consumo-componentes.md` não está no repositório) e usa o
**mesmo usuário de escrita** (`MAZI_CONSUMO`, pool pequeno), com grants extras em [schema.sql](<Outros Docs/schema.sql>).
Pendências consolidadas em [Ações pendentes](<../Ações pendentes.md>), seção 11.

Criada em 2026-11-30/12-01 a partir de **experimentos reais na base de desenvolvimento** (Oracle XE `XEPDB1`, host
`desktop-p88bopv`) e **validada na homologação em 2026-12-01** (resultados na seção 10). O final parcial foi validado lá em
2026-12-10 (seção 4). **Ainda não testado na homologação:** data futura (seção 4) e a entrada de hora de início/fim (seção 6, que a
tela não tem). **Não testar gravação contra produção.**

- Código: [backend/main.py](../backend/main.py) (região `Rotas: Apontamento de ordens`),
  [relatorios-apontamento.js](../web/gerenciador/js/janelas/relatorios-apontamento.js),
  [apontamento.css](../web/gerenciador/css/apontamento.css), [index.html](../web/gerenciador/index.html) (seção `#relatorios-apontamento`),
  entrada `ppcpApontamento` (`dashboard: "apontamento"`) em [relatorios.js](../web/gerenciador/js/janelas/relatorios.js); login do Focco em
  [backend/login_focco.py](../backend/login_focco.py).
- Testes offline: [tests/test_apontamento_ordens.py](../tests/test_apontamento_ordens.py) (46 casos coletados em 2026-12-09; pool/cursor
  falsos), já no repositório e ajustado ao saldo com refugo anterior (`test_saldo_da_operacao_desconta_refugo_anterior`). Em 2026-12-01
  este documento registrava que ele estava só na máquina de desenvolvimento (36 testes na época). Gravação real só em homologação.

## 1. O que é um apontamento no ERP

Um registro em **`TORDENS_MOVTO`** ligado a **uma operação do roteiro** (`TORDEN_ROT_ID` → `TORDENS_ROT`). Campos que importam:

| Campo                                                                 | Observação (medido no dado real)                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QUANTIDADE`                                                          | peças boas                                                                                                                                                                                                                                                                                                                                |
| `QTDE_REFUGO`                                                         | **não preencher à mão**: o INSERT em `TORDENS_MOVTO_REF` soma o refugo aqui (preencher dobrava)                                                                                                                                                                                                                                           |
| `TIPO_APONT`                                                          | `'TP'` (tempo padrão, o normal) e `'IH'` (horas informadas: só quando se digita início/fim na FPRD0201, ver seção 6). O ERP aceita qualquer valor (testei `'XX'`)                                                                                                                                                                         |
| `ORIGEM`                                                              | `'A'`                                                                                                                                                                                                                                                                                                                                     |
| `FINAL`                                                               | 1 = apontamento final (fecha a operação e, se for a última, a OF). 3.603 finais × 485 parciais em 3 meses                                                                                                                                                                                                                                 |
| `DT_APONT`                                                            | data do apontamento (sem hora). `DT_INICIO`, `DT_FIM`, `HORA_INICIO`, `HORA_FIM` e `INTERVALO` ficam **nulos** no `TP` e são preenchidos no `IH` (seção 6)                                                                                                                                                                                |
| `FUNC_ID`                                                             | `TFUNCIONARIOS.ID` (todo apontamento real tem; o ERP **aceita nulo**, a tela exige)                                                                                                                                                                                                                                                       |
| `TEMPO` / `QTDE_HOMENS`                                               | no `TP`: `TEMPO = TORDENS_ROT.TEMPO × QUANTIDADE × NVL(TORDENS_ROT.QTDE_HOMENS,1)` em ~91% dos reais (3.716 de 4.088); o resto foi ajustado à mão. Usa **só as boas** (OF 27679610: 135 × 200 = 27.000; com o refugo seria 40.500) e **não** soma `TEMPO_PREPAR`. `QTDE_HOMENS` = o do roteiro. No `IH` o `TEMPO` está em horas (seção 6) |
| `USUARIO`                                                             | formato `NOME (PC) / login / DOMÍNIO\PC`; a tela grava `MAZI_APONT-<login do Focco>` (o estorno só aceita esse prefixo, seção 3). **Não confundir** com o `USUARIO` do estoque (`TMOV_ESTQ`), que o ERP monta como `programa#I#usuário` (seção 9)                                                                                                |
| `LCTO`                                                                | o **mesmo** lançamento da entrada 103 (o pacote preenche se for passado nulo)                                                                                                                                                                                                                                                             |
| `TFUNC_APONT_ID`, `TFUN_APONT_ID`, `ORIGEM_APONT`, `TEMPO_PARADA_MAQ` | nulos (ou `TEMPO_PARADA_MAQ = 0`) **tanto na FPRD0201 quanto na tela**: nada a preencher (conferido em 2026-12-01)                                                                                                                                                                                                                        |

Refugo = linha em `TORDENS_MOVTO_REF(QTDE, ORDEM_MOVT_ID, TMOTIV_REF_ID, TCAUSA_REF_ID)`. Cadastros: `TMOTIVOS_REF`
(`COD_MOT_DEF`, `DESCRICAO`, `IND_ATIVO`) e `TCAUSAS_REFUGO` (`COD_CAUSA`, `DES_CAUSA`). Funcionários: `TFUNCIONARIOS`
(`COD_FUNC`, `NOME`, `SIT` 1 = ativo, `EMPR_ID`).

## 2. O que acontece ao apontar (receita validada)

O corpo de `DB_MAN_ORDENS_MOVTO` é **ofuscado**; o que se sabe vem de `ALL_DEPENDENCIES`, gatilhos legíveis e dos experimentos.

1. **`FOCCO3I.DB_MAN_ORDENS_MOVTO.DO_INSERT(registro TORDENS_MOVTO%ROWTYPE)`** — só grava o apontamento. O gatilho
   `TORDENS_MOVTO_ULT_OPER_TG` soma em `TORDENS.QTDE_ULT_OPER` (se a operação for a última obrigatória) e `QTDE_PRI_OPER`
   (se for a primeira). **Não** gera movimento de estoque nem mexe em `QTDE_ENTREGUE`.
2. (refugo) `INSERT INTO TORDENS_MOVTO_REF` com motivo/causa (`SEQ_ID_TORDENS_MOVTO_REF`).
3. **`FOCCO3I.FOCCO3I_PRODUCAO.INCLUI_BAIXA_AUTOMATICA_APONT(movto_id, po_atu_entrada OUT, po_erro OUT)`** — é aqui que o ERP:
   - **baixa os componentes**: `TMOV_ESTQ` tipo **110 (S)**, uma linha por demanda, quantidade **proporcional a (boas + refugo)**;
   - **dá entrada no produto**: `TMOV_ESTQ` tipo **103 (E)**, só as **boas**, no almoxarifado `TORDENS.ALMOX_ID`;
   - atualiza `TORDENS.QTDE_ENTREGUE`/`QTDE_PENDENTE` e `TDEMANDAS.QTDE_REQUIS`/`QTDE_PENDENTE`;
   - preenche `TORDENS_MOVTO.LCTO` com o da entrada 103;
   - aplica a regra de **estoque negativo** (`ORA-20999 ¬Erro de estoque NEGATIVO: O item … ficará com o estoque negativo de -N…¬`).
   - com refugo, os dados reais mostram também uma entrada tipo **154 (E)** do refugo em outro almoxarifado ligada a uma
     demanda de sucata (não apareceu nas OFs de teste, que não têm demanda de sucata).
4. `POST_SAVE` e `VALIDA_PROPORCAO_APONT` não tiveram efeito visível (a segunda devolveu 0 = ok).

Exemplo medido (OF 24235674, 44 un, 35 entregues, componente 1:1): apontar 1 → `110 S q1` + `103 E q1`; entregue 36, pendente 8,
demanda 36/8. Apontar 1 boa + 1 refugo → `110 S q2` + `103 E q1`; entregue 36, pendente 7, refugo 1. Final com o saldo todo (9):
entregue 44, pendente 0, `ordem.final=1`, `rot.final=1` (a `SITUACAO` continua `L`).

Exemplo na homologação (OF 27679610, 300 un, duas operações): op 10 = 200 boas + 100 refugo, final → a tela respondeu "lançamento
null" (ainda **sem** entrada 103 e `QTDE_ENTREGUE` 0, pendente 200); op 20 = 200 final → entrada **103 de 200**, `QTDE_ENTREGUE` 200,
`QTDE_PENDENTE` 0, refugo 100, **a OF fecha** (`FINAL=1`, operações `10:1 20:1`), exatamente como a FPRD0201. A OF teve uma única baixa
de componente (110 de 7,74, calculada sobre as 300 do lote). Ao apontar a op 20 o `LCTO` do apontamento da op 10 também passou a ser o
da entrada.

## 3. Estorno

**`FOCCO3I.FOCCO3I_PRODUCAO.EXCLUI_BAIXA_AUTOMATICA(movto_id, po_alert OUT TP_ALERT, po_erro OUT)`** desfaz tudo: apaga as
movimentações de estoque **e o próprio apontamento**; a OF volta ao estado anterior. Não precisa de `DO_DELETE` depois (ele falha
com `ORA-01403` porque o apontamento já não existe). A tela só estorna apontamentos com `USUARIO` começando por `MAZI_APONT-`
(`APONT_ESTORNO_QUALQUER=1` libera qualquer um).

Na homologação: apontamento feito **na tela** (OF 27677422) e estornado **pela FPRD0201** funcionou, e a OF voltou a
`QTDE_ENTREGUE`/`QTDE_ULT_OPER`/`QTDE_PRI_OPER` zerados. O caminho inverso (apontamento da FPRD0201 estornado pela tela, com
`APONT_ESTORNO_QUALQUER=1`) **não foi testado**.

## 4. O que TRAVOU na base de desenvolvimento

**Atualização de 2026-12-10 (homologação, Alan; OF 26404693, 10 un):** o **final parcial** (operação finalizada com 5 de 10) funcionou
sem travar, foi conferido no ERP e estornado pela tela e pelo ERP; a operação seguinte não aceitou 10. Passou a ser **liberado por
padrão** (`APONT_PERMITE_FINAL_PARCIAL=0` volta a bloquear). Data futura e `ESTORNA_APONTAMENTO_OPER` seguem como estavam.

Os três casos prenderam a sessão por mais de 30 s (laço/lentidão dentro do pacote; `V$SESSION` mostrava
`SELECT ROT.* FROM TORDENS_ROT WHERE ID=:B1`, depois `db file scattered read`). Foi preciso `ALTER SYSTEM KILL SESSION`.

| Caso                                                                                 | Tratamento na tela                                            |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Apontamento **final com quantidade menor que o saldo** (travou dentro do `DO_INSERT`) | liberado desde 2026-12-10; `APONT_PERMITE_FINAL_PARCIAL=0` bloqueia |
| **Data futura**                                                                      | bloqueada (validação nossa)                                   |
| `FOCCO3I_PRODUCAO.ESTORNA_APONTAMENTO_OPER` (a função "oficial" de estorno)          | **não usada**; usa `EXCLUI_BAIXA_AUTOMATICA`                  |

Toda gravação roda com `call_timeout` de 45 s (`APONT_CALL_TIMEOUT_MS`) e, se estourar, a conexão é descartada do pool (`pool.drop`) e a rota devolve 504.

**Situação em 2026-12-01 (histórico; o final parcial foi testado depois, ver a atualização acima):**

- **Não houve teste do caso perigoso na homologação.** O "apontamento parcial" da OF 27668542 foi **sem** `Final` (`FINAL=0`, 150 de 300),
  que já funcionava na base de desenvolvimento. Final com quantidade menor que o saldo e data futura continuam sem teste lá.
- **A proteção da tela nunca foi exercitada contra uma trava real.** As travas aconteceram nos experimentos pelo MCP, sem timeout.
  Não se sabe se, ao descartar a conexão (`pool.drop`), o Oracle devolve rápido os bloqueios da sessão (o que travaria a OF para o
  ERP). Também **não se sabe a causa**: "peculiaridade da base clonada (sem calendário/parâmetros)" é só hipótese.
- Ideias, em ordem: (1) testar o mecanismo sem risco: uma chamada inofensiva (`DBMS_SESSION.SLEEP(120)`) pelo mesmo caminho de
  gravação, com timeout curto, e conferir no `v$session`/`v$transaction` que a sessão some em segundos e não sobra lock;
  (2) pedir ao DBA um **profile** para o `MAZI_CONSUMO` com `CPU_PER_CALL` e `LOGICAL_READS_PER_CALL` (o banco aborta a chamada
  descontrolada sozinho; medir antes o consumo de um apontamento normal para escolher os limites); (3) manter bloqueados em produção
  o final parcial e a data futura, e testá-los na homologação só depois de (1) e (2), com o DBA por perto; (4) um passo a passo de
  emergência para o DBA: `SELECT sid, serial#, status, event, seconds_in_wait, sql_id FROM v$session WHERE username = 'MAZI_CONSUMO'`.
  O próprio ERP tem `FF_SESSION.KILL_SESSION(pi_sid, pi_serial#, pi_inst_id)` (só a assinatura é conhecida; permissões não
  verificadas). O usuário do app **nunca** deve ter `ALTER SYSTEM`.

## 5. O que o ERP NÃO valida (a validação é da tela)

Aceitou no experimento: quantidade **0**, quantidade **negativa**, apontamento **sem funcionário**, tipo inválido, quantidade **acima do
pendente** (só barrou pelo estoque do componente). Por isso `_apont_parse` / `_apont_validar_contexto` exigem: boas+refugo > 0,
funcionário, data não futura e não mais antiga que `APONT_MAX_DIAS_RETRO` (31), motivo se houver refugo, e boas+refugo ≤ saldo da operação.

Recusas do ERP (viram 409 com a mensagem do ERP): estoque negativo; **`O mês 10/2025 está fechado para movimentações`**;
**`O funcionário informado não existe!`**.

## 6. Hora de início e fim: o campo que a tela NÃO tem (para implementar depois)

A tela **não permite informar hora de início e fim** do apontamento: grava sempre `TIPO_APONT = 'TP'` (tempo padrão do roteiro) e
deixa `DT_INICIO`, `DT_FIM`, `HORA_INICIO`, `HORA_FIM` e `INTERVALO` nulos. A FPRD0201 tem esse campo. Medido na homologação em
2026-12-01, com os mesmos dados feitos pela FPRD0201 sem e com horas:

| Apontamento                                | `TIPO_APONT` | `DT_INICIO` / `DT_FIM` | `HORA_INICIO` → `HORA_FIM` | `TEMPO`  | `QTDE_HOMENS` |
| ------------------------------------------ | ------------ | ---------------------- | -------------------------- | -------- | ------------- |
| 686392 (OF 27686918, op 10, **sem** horas) | `TP`         | nulos                  | nulos                      | 1215     | 1             |
| 686394 (OF 27686919, op 10, **com** horas) | `IH`         | 01/12/2026             | 07:20 → 08:00              | 0,666667 | 1             |
| 686395 (OF 27686919, op 20, **com** horas) | `IH`         | 01/12/2026             | 08:00 → 08:45              | 0,75     | nulo          |

- `HORA_INICIO`/`HORA_FIM` são `DATE` com o dia do apontamento mais a hora (ex.: `2026-12-01 07:20`); `DT_INICIO` e `DT_FIM`
  só têm o dia (iguais a `DT_APONT` nos casos vistos).
- No `IH`, `TEMPO` = **(fim − início) em horas decimais** (40 min = 0,666667; 45 min = 0,75). No `TP` a escala é outra (milhares:
  `TEMPO` do roteiro × quantidade, na unidade do roteiro, `UNID_MED_ID` 208; **não confirmei qual unidade é**). Não misturar as
  duas escalas numa soma de horas.
- `INTERVALO` ficou nulo nos dois exemplos: **não sei como a FPRD0201 o usa**.
- Nos 3 meses analisados antes só existia `TP`: informar horas é raro no ERP, então a prioridade é baixa. Mas **nossos apontamentos
  nunca terão tempo real**; quem usa o tempo apontado em relatório ou custo veria o tempo padrão.
- Para implementar: dois campos opcionais (início/fim) no formulário; se preenchidos, `TIPO_APONT='IH'`,
  `DT_INICIO`/`DT_FIM` = dia, `HORA_INICIO`/`HORA_FIM` = data+hora, `TEMPO` = (fim − início) em horas; validar fim > início e que
  caiba no dia do apontamento. `QTDE_HOMENS` continua o do roteiro.
- **Confirmar antes na FPRD0201:** (a) se o `INTERVALO` desconta do `TEMPO`; (b) se com 2 ou mais homens o `TEMPO` é multiplicado
  (nos exemplos só havia 1 homem ou nulo); (c) intervalo que atravessa a meia-noite e `DT_INICIO` diferente de `DT_APONT`;
  (d) a função `CALCULA_TEMPO_APONTAMENTO` (existe no pacote; não chamei, risco de laço de calendário); (e) quem consome o `TEMPO`
  (relatórios/custo), para saber se misturar `TP` e `IH` quebra algo.

## 7. Regras da tela (`_apont_bloqueio`)

Só aceita apontar se: OF aberta (`FINAL=0`), tipo **OFA/OFM**, operação não finalizada, **origem interna** (operação de terceiro
`'T'` é apontada pela entrada do serviço/NF — `TORDENS_MOVTO_EXCLUI_APONT` mexe em `TORDENS_TERC`), `APONTAMENTO=1` no roteiro
e saldo > 0.

**Saldo da operação (corrigido em 2026-12-10, função `_apont_saldos`, usada pela tela e pela gravação).** O pacote do ERP
**não** valida a quantidade contra as operações anteriores, então a trava é nossa:

- **lote** = `TORDENS.QTDE` − refugo das operações anteriores, limitado às boas de cada operação anterior **finalizada**;
- **restante** = lote − (boas + refugo) da própria operação; `Final` com menos que isso é final parcial;
- **saldo** (o que dá para apontar agora) = restante, limitado às boas da operação anterior. Sem nada nela, a operação fica
  "Aguardando a operação anterior". Operação já finalizada tem saldo 0.

Só operações obrigatórias e com apontamento limitam a seguinte. Base da regra: nos 18 meses de produção consultados em
2026-12-10 (OFA/OFM/OFE, empresa 1, pares de operações obrigatórias) nenhuma operação teve mais boas que a anterior.

**Bug que motivou a correção (homologação, OF 26404693, 10 un):** ops 10 e 20 finalizadas com 5; a tela ofereceu 10 na op 30 e o
ERP aceitou (movimento 687485): entrada de 10 do produto com componente baixado para 5. O `GET /api/apontamento/ordem` devolve
`saldo`, `restante` e `refugoAnterior` de cada operação. Cenário repetido na homologação em 2026-12-10 com a correção: recusou.

## 8. Rotas (todas `def`; a gravação exige o login do Focco)

Desde 2026-12-04 `apontar` e `estornar` exigem o header `X-Focco-Token` (sessão do `POST /api/login-focco`, validada por
`login_focco.exigir_sessao`); a senha do Controle de Ordens (`X-Senha-Controle`, PCP ou almoxarife), que valia antes, deixou de valer
nesta tela. O `usuario` não vem mais no corpo: é o login validado.

| Rota                                                | O que faz                                                                                                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/apontamento/ordem?num_ordem=&empresa_id=` | cabeçalho, operações (apontado/refugo/`refugoAnterior`/saldo/bloqueio), componentes (com `porUnidade` e estoque), histórico (60) com `estornavel` |
| `GET /api/apontamento/funcionarios`                 | ativos da empresa; "PLANEJADOR …" por último                                                                                                      |
| `GET /api/apontamento/refugo-opcoes`                | motivos e causas                                                                                                                                  |
| `POST /api/apontamento/apontar`                     | `{rotId, qtde, refugo, motivoId, causaId, funcionarioId, data, final, token}`; token de idempotência 300 s                                        |
| `POST /api/apontamento/estornar`                    | `{movtoId}`                                                                                                                                       |

Config opcional no `.env`: `APONT_MAX_DIAS_RETRO` (31), `APONT_PERMITE_FINAL_PARCIAL` (1), `APONT_ESTORNO_QUALQUER` (0).
O frontend reaproveita `GET /api/consumo-componentes/ordens-sugestao` para o autocomplete da OF.

## 9. Nome do programa no estoque (`COLETOR`)

A trigger `FOCCO3I.TMOV_ESTQ_BEFINSUPD` grava `:NEW.USUARIO := SUBSTR(FF_SESSION.OBJECT || '#I#' || :NEW.USUARIO, 1, 70)`. A
FPRD0201 aparece como `FPRD0201#I#ALAN (MAZI27) / pcp2 / MAZI\MAZI27`; antes da correção a tela aparecia como `#I#MAZI_APONT-Alan`
(programa vazio). `FF_SESSION.OBJECT` devolve o programa da sessão e `FF_SESSION.SET_FORM('<código>')` o define (a especificação
diz que também altera o `CLIENT_IDENTIFIER` da sessão; o corpo é ofuscado).

- O bloco PL/SQL do **apontamento**, do **estorno** e do **consumo de componentes** chama `FOCCO3I.FF_SESSION.SET_FORM('COLETOR')`
  logo no início, dentro de `BEGIN … EXCEPTION WHEN OTHERS THEN NULL; END`: se falhar, a gravação segue, só sem o nome. Nome curto de
  propósito (a primeira tentativa, `MAZI_APONT APONTAMENTO DE OF`, ficou longa no campo de 70 caracteres).
- Exige `GRANT EXECUTE ON FOCCO3I.FF_SESSION TO MAZI_CONSUMO` (em [schema.sql](<Outros Docs/schema.sql>), script único;
  os três arquivos antigos foram unificados). Sem o grant a chamada é ignorada.
- O pool de escrita (`MAZI_CONSUMO`) só é usado para gravar, então o `SET_FORM` não contamina as rotas de leitura.
- O filtro do estorno olha o `USUARIO` do **apontamento** (`TORDENS_MOVTO`, `MAZI_APONT-…`), não o do estoque.

## 10. Resultados na homologação (2026-12-01, Alan)

| Teste | O que foi feito                                                                                                         | Resultado                                                                                                                                                                                                                                       |
| ----- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 01    | Mesmo apontamento pela tela e pela FPRD0201: OFs 26404767 (tela), 27686918 e 27686919 (FPRD0201; esta última com horas) | **Idêntico** em `TORDENS_MOVTO` (`TEMPO`, `QTDE_HOMENS`, funcionário, origem, `LCTO`) e em `TMOV_ESTQ` (110 = 2,204 e 103 = 10 nos dois). Única diferença: `USUARIO` do estoque (resolvida, seção 9). A FPRD0201 com horas grava `IH` (seção 6) |
| 02    | OF 27668542: apontamento parcial sem `Final` (150 de 300)                                                               | O ERP aceitou e mostra como parcial. **Não** é o caso "final com quantidade menor que o saldo" (seção 4)                                                                                                                                        |
| 03    | OF 27679610: refugo (op 10 = 200 + 100 de refugo; op 20)                                                                | Bateu, **exceto o saldo da operação seguinte** (a FPRD0201 desconta o refugo; a tela não, e a OF não fechava). Corrigido (seção 7); depois da correção a OF fechou igual à FPRD0201                                                             |
| 04    | "Validado" (registrado como o Alan informou, sem detalhe)                                                               | —                                                                                                                                                                                                                                               |
| 05    | OF 27677422: apontada na tela e estornada pela FPRD0201                                                                 | Funcionou (seção 3)                                                                                                                                                                                                                             |

Ainda por testar na homologação: data futura (seção 4); mensagens de **data futura** e **mês fechado**; OF com várias operações na ordem inversa (op 20 antes da op 10) e op N
com a N−1 parcial; apontamento **só de refugo** (boas = 0); entrada **154** de sucata (item com demanda de sucata); operação de
**terceiro**; apontar com o **ERP aberto** na mesma OF (concorrência/lock); estorno, na tela, de apontamento feito na FPRD0201
(`APONT_ESTORNO_QUALQUER=1`); `ESTORNA_APONTAMENTO_OPER` só se quiser comparar (trava na base de desenvolvimento).

## 11. Pendências conhecidas

- **Hora de início e fim** (seção 6): a tela não tem; implementar depois de confirmar `INTERVALO`, multiplicação por homens e meia-noite.
- **Data futura / sessão travada** (seção 4): data futura segue bloqueada; a proteção contra sessão travada nunca foi exercitada.
- **`QTDE_ULT_OPER` fica 400** na OF 27679610 (300 un; esperado 200). Reproduziu nos **dois** ciclos apontar → estornar → apontar de novo,
  então não parece resíduo de estorno; a causa é desconhecida (só aparece com refugo na op anterior; as OFs sem refugo
  ficam certas). Comparar com a mesma OF feita 100% pela FPRD0201, com refugo: se o ERP também grava 400, é comportamento do
  gatilho; se não, é bug nosso. `QTDE_PRI_OPER` = 200 (certo).
- **Rótulo "opcional"**: na tela a operação 20 da OF 27679610 aparece como "Interno (opcional)", mas `TORDENS_ROT.OBRIGATORIO = 1` nas duas
  operações no banco. Conferir de onde sai o rótulo. (2026-12-09: o rótulo sai de `o.obrigatorio` em `relatorios-apontamento.js`,
  que vem de `TORDENS_ROT.OBRIGATORIO` lido em `GET /api/apontamento/ordem`; a discrepância com o banco continua sem explicação.)
- **Saldo × boas da operação anterior** (seção 7): confirmar na FPRD0201.
- `TEMPO`/`QTDE_HOMENS` usam a regra observada (~91%); a FPRD0201 pode ter `CALCULA_TEMPO_APONTAMENTO` (existe, não chamei: risco de laço de calendário).
- Apontamento só de refugo (boas = 0) é aceito pela tela, **não testado**.
- Sem tela de apontamento no celular/app (por enquanto só o desktop).
- Lotes/rastreabilidade (`TLOTES`, `TLEITURAS_ETIQ`, `TORDENS_MOVTO_FUNC`), paradas de máquina, inspeção e retrabalho **não** cobertos.
- Quem pode apontar: desde 2026-12-04, qualquer usuário com login válido do Focco (`login_focco.py`); a permissão de programa do ERP não é conferida.
- ~~Trazer `tests/test_apontamento_ordens.py` da máquina de desenvolvimento para o repositório e ajustá-lo ao novo saldo.~~
  **Resolvido** (conferido em 2026-12-09): o arquivo está no repositório e tem `test_saldo_da_operacao_desconta_refugo_anterior`.

## 12. Como foram feitos os experimentos (para repetir)

Base de desenvolvimento, usuário `SYSTEM` pelo MCP `oracle` (`execute_sql`). Padrão usado: bloco PL/SQL com `SAVEPOINT`/`ROLLBACK`
e uma procedure local com `PRAGMA AUTONOMOUS_TRANSACTION` que grava em uma tabela de log (para ver o efeito mesmo desfazendo),
sempre com `ROLLBACK` no fim; os que precisavam de commit foram desfeitos com `EXCLUI_BAIXA_AUTOMATICA`. Chamadas que podem
travar devem rodar em job (`DBMS_SCHEDULER`) ou com timeout, e a sessão derrubada com `ALTER SYSTEM KILL SESSION`. A tabela de log
(`SYSTEM.ZZ_EXP_LOG`) foi apagada ao final. Resultado final de cada experimento: base de volta ao estado original (OF 24235674 = 35/9).

Na homologação os testes foram feitos pela própria tela e pela FPRD0201, e conferidos por consultas **somente leitura** em
`TORDENS_MOVTO`, `TORDENS_ROT`, `TORDENS` e `TMOV_ESTQ` (comparar linha a linha as OFs feitas de cada lado).
