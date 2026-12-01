# Apontamento de Ordens (Relatórios > PPCP)

Tela que equivale à **FPRD0201** do ERP: aponta a produção de uma operação do roteiro de uma OF. É a **segunda rota que grava
no Oracle** do projeto (a primeira é o [Consumo de Componentes](../CLAUDE.md)) e usa o **mesmo usuário de escrita**
(`MAZI_CONSUMO`, pool pequeno), com grants extras em `Claude outputs/Outros Docs/criar_grants_apontamento_mazi.sql`.

Criada em 2026-11-30/12-01 a partir de **experimentos reais na base de desenvolvimento** (Oracle XE `XEPDB1`, host
`desktop-p88bopv`). **Ainda não foi validada na homologação da empresa** — o roteiro de teste está na seção 8.

- Código: `main.py` (região `Rotas: Apontamento de ordens`), `public/js/janelas/relatorios-apontamento.js`,
  `public/css/apontamento.css`, `public/index.html` (seção `#relatorios-apontamento`), entrada `ppcpApontamento` em `relatorios.js`.
- Testes offline: `tests/test_apontamento_ordens.py` (36 testes; pool/cursor falsos). Gravação real só em homologação.

## 1. O que é um apontamento no ERP

Um registro em **`TORDENS_MOVTO`** ligado a **uma operação do roteiro** (`TORDEN_ROT_ID` → `TORDENS_ROT`). Campos que importam:

| Campo | Observação (medido no dado real) |
|---|---|
| `QUANTIDADE` | peças boas |
| `QTDE_REFUGO` | **não preencher à mão**: o INSERT em `TORDENS_MOVTO_REF` soma o refugo aqui (preencher dobrava) |
| `TIPO_APONT` | só existe `'TP'` nos últimos 3 meses; o ERP aceita qualquer valor (testei `'XX'`) |
| `ORIGEM` | `'A'` |
| `FINAL` | 1 = apontamento final (fecha a operação e, se for a última, a OF). 3.603 finais × 485 parciais em 3 meses |
| `DT_APONT` | data do apontamento (sem hora; `DT_INICIO/FIM/HORA_*` ficam nulos) |
| `FUNC_ID` | `TFUNCIONARIOS.ID` (todo apontamento real tem; o ERP **aceita nulo**, a tela exige) |
| `TEMPO` / `QTDE_HOMENS` | `TEMPO = TORDENS_ROT.TEMPO × QUANTIDADE × NVL(TORDENS_ROT.QTDE_HOMENS,1)` em ~91% dos reais (3.716 de 4.088); o resto foi ajustado à mão. `QTDE_HOMENS` = o do roteiro |
| `USUARIO` | formato `NOME (PC) / login / DOMÍNIO\PC`; a tela grava `MAZI_APONT-<usuário>` |
| `LCTO` | o **mesmo** lançamento da entrada 103 (o pacote preenche se for passado nulo) |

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
     demanda de sucata (não apareceu na OF de teste, que não tem demanda de sucata).
4. `POST_SAVE` e `VALIDA_PROPORCAO_APONT` não tiveram efeito visível (a segunda devolveu 0 = ok).

Exemplo medido (OF 24235674, 44 un, 35 entregues, componente 1:1): apontar 1 → `110 S q1` + `103 E q1`; entregue 36, pendente 8,
demanda 36/8. Apontar 1 boa + 1 refugo → `110 S q2` + `103 E q1`; entregue 36, pendente 7, refugo 1. Final com o saldo todo (9):
entregue 44, pendente 0, `ordem.final=1`, `rot.final=1` (a `SITUACAO` continua `L`).

## 3. Estorno

**`FOCCO3I.FOCCO3I_PRODUCAO.EXCLUI_BAIXA_AUTOMATICA(movto_id, po_alert OUT TP_ALERT, po_erro OUT)`** desfaz tudo: apaga as
movimentações de estoque **e o próprio apontamento**; a OF volta ao estado anterior. Não precisa de `DO_DELETE` depois (ele falha
com `ORA-01403` porque o apontamento já não existe). A tela só estorna apontamentos com `USUARIO` começando por `MAZI_APONT-`
(`APONT_ESTORNO_QUALQUER=1` libera qualquer um).

## 4. O que TRAVA na base de desenvolvimento (e a tela bloqueia)

Os três casos prenderam a sessão por mais de 30 s (laço/lentidão dentro do pacote; `V$SESSION` mostrava
`SELECT ROT.* FROM TORDENS_ROT WHERE ID=:B1`, depois `db file scattered read`). Foi preciso `ALTER SYSTEM KILL SESSION`.

| Caso | Tratamento na tela |
|---|---|
| Apontamento **final com quantidade menor que o saldo** (trava dentro do `DO_INSERT`) | bloqueado; `APONT_PERMITE_FINAL_PARCIAL=1` libera para testar |
| **Data futura** | bloqueada (validação nossa) |
| `FOCCO3I_PRODUCAO.ESTORNA_APONTAMENTO_OPER` (a função "oficial" de estorno) | **não usada**; usa `EXCLUI_BAIXA_AUTOMATICA` |

Pode ser peculiaridade desta base (clone sem calendário/parâmetros). **Testar na homologação** — se lá funcionar, dá para liberar o final parcial.
Toda gravação roda com `call_timeout` de 45 s e, se estourar, a conexão é descartada do pool (`pool.drop`) e a rota devolve 504.

## 5. O que o ERP NÃO valida (a validação é da tela)

Aceitou no experimento: quantidade **0**, quantidade **negativa**, apontamento **sem funcionário**, tipo inválido, quantidade **acima do
pendente** (só barrou pelo estoque do componente). Por isso `_apont_parse` / `_apont_validar_contexto` exigem: boas+refugo > 0,
funcionário, data não futura e não mais antiga que `APONT_MAX_DIAS_RETRO` (31), motivo se houver refugo, e boas+refugo ≤ saldo da operação.

Recusas do ERP (viram 409 com a mensagem do ERP): estoque negativo; **`O mês 10/2025 está fechado para movimentações`**;
**`O funcionário informado não existe!`**.

## 6. Regras da tela (`_apont_bloqueio`)

Só aceita apontar se: OF aberta (`FINAL=0`), tipo **OFA/OFM**, operação não finalizada, **origem interna** (operação de terceiro
`'T'` é apontada pela entrada do serviço/NF — `TORDENS_MOVTO_EXCLUI_APONT` mexe em `TORDENS_TERC`), `APONTAMENTO=1` no roteiro
e saldo > 0. **Saldo da operação = `TORDENS.QTDE` − Σ(boas + refugo) dos apontamentos da operação.**

## 7. Rotas (todas `def`; a gravação exige `X-Senha-Controle`, PCP **ou** almoxarife)

| Rota | O que faz |
|---|---|
| `GET /api/apontamento/ordem?num_ordem=&empresa_id=` | cabeçalho, operações (apontado/refugo/saldo/bloqueio), componentes (com `porUnidade` e estoque), histórico (60) com `estornavel` |
| `GET /api/apontamento/funcionarios` | ativos da empresa; "PLANEJADOR …" por último |
| `GET /api/apontamento/refugo-opcoes` | motivos e causas |
| `POST /api/apontamento/apontar` | `{rotId, qtde, refugo, motivoId, causaId, funcionarioId, data, final, usuario, token}`; token de idempotência 300 s |
| `POST /api/apontamento/estornar` | `{movtoId, usuario}` |

Config opcional no `.env`: `APONT_MAX_DIAS_RETRO` (31), `APONT_PERMITE_FINAL_PARCIAL` (0), `APONT_ESTORNO_QUALQUER` (0).
O frontend reaproveita `GET /api/consumo-componentes/ordens-sugestao` para o autocomplete da OF.

## 8. Roteiro de teste na homologação (comparar com a FPRD0201)

0. Rodar `criar_grants_apontamento_mazi.sql` (inclui `GRANT SELECT ON TCAUSAS_REFUGO` para o usuário de leitura) e reiniciar o serviço.
1. Apontar **parcial** (1 un) numa OFA de operação única, interna e obrigatória, com estoque de componente. Conferir no ERP: 110 + 103, `QTDE_ENTREGUE`, `LCTO`.
2. Fazer o **mesmo apontamento pela FPRD0201** em outra OF igual e comparar linha a linha: `TORDENS_MOVTO` (**`TEMPO`, `QTDE_HOMENS`, `TFUNC_APONT_ID`, `ORIGEM_APONT`**), `TMOV_ESTQ`, `TDEMANDAS`.
3. **Final com o saldo todo**: OF e operação encerram? (`SITUACAO`, `FINAL`).
4. **Final com saldo menor** com `APONT_PERMITE_FINAL_PARCIAL=1`: trava aí também? O que a FPRD0201 faz (pergunta, encerra com sobra)?
5. **Refugo**: conferir a baixa de componentes (aqui: 1 boa + 1 refugo baixou 2) e se aparece a entrada **154** de sucata quando o item tem demanda de sucata.
6. **OF com várias operações**: o ERP exige ordem entre as operações? Mensagem? O saldo da operação 20 deve considerar o apontado na 10?
7. **Estorno** de apontamento da tela e (com `APONT_ESTORNO_QUALQUER=1`) de um feito na FPRD0201.
8. **Data futura** e **mês fechado**: mensagens. Testar `ESTORNA_APONTAMENTO_OPER` só se quiser comparar (trava aqui).
9. Operação de **terceiro**: confirmar como o ERP faz e se vale deixar bloqueada.
10. Apontar com o **ERP aberto** na mesma OF (concorrência/lock).

## 9. Pendências conhecidas

- `TEMPO`/`QTDE_HOMENS` usam a regra observada (~91%); a FPRD0201 pode ter `CALCULA_TEMPO_APONTAMENTO` (existe, não chamei: risco de laço de calendário).
- Apontamento só de refugo (boas = 0) é aceito pela tela, **não testado**.
- Sem tela de apontamento no celular/app (por enquanto só o desktop).
- Lotes/rastreabilidade (`TLOTES`, `TLEITURAS_ETIQ`, `TORDENS_MOVTO_FUNC`), paradas de máquina, inspeção e retrabalho **não** cobertos.
- Quem pode apontar: hoje a senha do PCP **ou** do almoxarife (mesma do Consumo). Se só o PCP deve, trocar `_consumo_senha_ok`.

## 10. Como foram feitos os experimentos (para repetir)

Base de desenvolvimento, usuário `SYSTEM` pelo MCP `oracle` (`execute_sql`). Padrão usado: bloco PL/SQL com `SAVEPOINT`/`ROLLBACK`
e uma procedure local com `PRAGMA AUTONOMOUS_TRANSACTION` que grava em uma tabela de log (para ver o efeito mesmo desfazendo),
sempre com `ROLLBACK` no fim; os que precisavam de commit foram desfeitos com `EXCLUI_BAIXA_AUTOMATICA`. Chamadas que podem
travar devem rodar em job (`DBMS_SCHEDULER`) ou com timeout, e a sessão derrubada com `ALTER SYSTEM KILL SESSION`. A tabela de log
(`SYSTEM.ZZ_EXP_LOG`) foi apagada ao final. Resultado final de cada experimento: base de volta ao estado original (OF 24235674 = 35/9).
