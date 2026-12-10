# Plano — Gerenciador MAZI usando só FOCCO3I (sem objetos do OTIMIZA, sem criar nada no banco)

Plano em 6 fases para o app ler **apenas** o schema `FOCCO3I`, sem depender de views, funções, procedures
ou GTTs do schema OTIMIZA e sem criar objeto novo no banco. Fases 1, 2, 3, 4 e 6 concluídas; a 5
(explosão de estrutura via `CLI_AUX_EP_PR`) foi ignorada por decisão e é a única dependência do OTIMIZA que sobra.

**Última revisão:** 2026-12-09 — status de cada fase conferido contra `backend/main.py` (só `CLI_AUX_EP_PR`/`CLI_AUX_EP_WK` citam OTIMIZA fora de comentário), o `schema.sql` e os sinônimos do `MAZI_CONSULTA` no banco; caminhos e links atualizados para `backend/`/`web/`.

## Índice

- [Status das fases (2026-09-30)](#status-das-fases-2026-09-30)
- [Contexto](#contexto)
- [Inventário — o que é cada objeto e como substituir](#inventário--o-que-é-cada-objeto-e-como-substituir)
- [Implementação, por fase (da menor para a maior dificuldade)](#implementação-por-fase-da-menor-para-a-maior-dificuldade)
  - [Fase 1 — Views e sinônimos](#fase-1--views-e-sinônimos-itens-14--prefixos--concluída-em-2026-09-29)
  - [Fase 2 — Saldo de estoque](#fase-2--saldo-de-estoque-item-5--concluída-em-2026-10-01)
  - [Fase 3 — Situação da demanda](#fase-3--situação-da-demanda-item-6--concluída-em-2026-11-08)
  - [Fase 4 — Perfil do item](#fase-4--perfil-do-item-item-7--concluída-em-2026-11-08)
  - [Fase 5 — Estrutura](#fase-5--estrutura-item-8--ignorada-em-2026-10-01-sem-vantagem)
  - [Fase 6 — Limpeza de permissões e documentação](#fase-6--limpeza-de-permissões-e-documentação--concluída-em-2026-11-08)
- [Verificação](#verificação)

Data do levantamento: 2026-09-23. Fonte: `ALL_SOURCE`/`ALL_VIEWS`/`DBMS_METADATA` lidos via MCP
`oracle-local` (hoje registrado como `oracle`) + leitura de `oracle_server.py` (que, desde 2026-10-27, foi dividido: toda rota, consulta e
CTE de negócio mora hoje em `main.py` — desde 2026-12-07, [`backend/main.py`](../backend/main.py); `oracle_server.py` ficou só com a infraestrutura, na raiz — ver
[feat-plano-modularizar-oracle-server.md](feat-plano-modularizar-oracle-server.md)).

Revisão de **2026-12-09**: `main.py` agora é `backend/main.py`. O `grep` do critério de pronto (ver
[Verificação](#verificação)) em `backend/main.py` só acha `CLI_AUX_EP_PR`/`CLI_AUX_EP_WK` em
`_montar_estrutura_via_ep` (Fase 5, ignorada) e comentários; `oracle_server.py` e os demais `backend/*.py` não citam
OTIMIZA. No banco (`ALL_SYNONYMS`, lido via MCP), o `MAZI_CONSULTA` tem só 2 sinônimos, `CLI_AUX_EP_PR` e `CLI_AUX_EP_WK`,
e o [schema.sql](<Outros Docs/schema.sql>) só concede em OTIMIZA esses dois (os usuários `MAZI_CONSULTA`/`MAZI_CONSUMO` usam o
**tablespace** `OTIMIZA`, que não é objeto do schema).

Auditoria/revisão: **2026-09-30** — cada fase foi conferida contra o código de então, e o estado
dos grants/sinônimos foi lido do banco via MCP (`DBA_TAB_PRIVS`, `ALL_SYNONYMS`, `DBA_OBJECTS`).

Revisão de **2026-10-29** (pós-divisão do backend): onde o texto dizia `oracle_server.py` para rota,
CTE ou helper, passou a valer `main.py`, e os links de linha foram trocados por nome de função/região
(`#region` do `main.py`), porque número de linha envelhece. Citações com número de linha que sobraram
trazem a data. O estado do banco (grants/sinônimos) **não** foi relido nesta revisão; os números de
2026-09-30 abaixo são históricos.

## Status das fases (2026-09-30)

(O título guarda a data da primeira tabela; as linhas foram atualizadas até 2026-11-08 e reconferidas em 2026-12-09.)

| Fase | Assunto                                                             | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Views `CLI_IPDV/IPDC/INFS/CONF_ITENS` como CTE + prefixo `FOCCO3I.` | **CONCLUÍDA** em 2026-09-29 (conferida em 2026-09-30: `_CTES_VIEWS` cobre as 6 views e `TORDENS`/`TDEMANDAS`/`TPREV_VENDAS` estão prefixados). Nada pendente no código                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 2    | Saldo de estoque (`OTIMIZA.MAZ_RET_SLD_ESTQ_FC`)                    | **CONCLUÍDA** em 2026-10-01 — as 6 chamadas viraram as CTEs `SLD_ESTQ*` (ver §Fase 2). `/api/ppcp/mps` 2,6 s → ~1,9 s, resto empatado; 0 divergências de valor                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 3    | Situação da demanda (`OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC`)              | **CONCLUÍDA** em 2026-11-08 — regra portada para Python em `ppcp_ordem_demandas` (`_sit_demanda_ind`/`_ind_com_roteiro`/`_mensagem_sit_demanda`); A/B contra a função: 116 ordens, 847 demandas, 0 divergência (`tests/test_sit_demanda.py`); suíte inteira verde. Não há mais chamada da função em `main.py`                                                                                                                                                                                                                                                                                                                                                                   |
| 4    | Perfil do item (`CLI_PERFIL_PR` + GTT `CLI_PERFIL_WK`)              | **CONCLUÍDA** em 2026-11-08 — `perfil_item_listar`/`perfil_item_detalhe` leem direto do FOCCO3I pelas CTEs `PRF_ITENS`/`PRF_EVT`/`PRF_WK`; sem escrita em `OTM_MENSAGEM`, sem `conn.commit()`, sem SQL dinâmico (bind em `descricao`/`tipo_item`). A/B contra a procedure: listar 16.841 linhas e detalhe 132 itens, 0 divergência (`tests/test_perfil_item_sem_otimiza.py`); suíte inteira verde (204). Tempo (mediana de 3): listar plano 25 0,23 s × 0,98 s da procedure; detalhe 0,7 s × 0,93 s. Cuidado ao mexer nas CTEs `PRF_*`: a 1ª versão (EXISTS correlacionado por item sobre ~85 mil eventos) levava 15 s no plano 25; o agrupamento único `PRF_EVT_KEYS` resolveu |
| 5    | Estrutura (`CLI_AUX_EP_PR` + GTT `CLI_AUX_EP_WK`)                   | **IGNORADA em 2026-10-01 (sem vantagem)** — `_montar_estrutura_via_ep` intacta, segue usando `CLI_AUX_EP_PR`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 6    | Limpeza de permissões e documentação                                | **CONCLUÍDA** em 2026-11-08 — aplicados no banco (como SYSTEM): `DROP SYNONYM` dos 6 órfãos da Fase 1 (`CLI_IPDV_VW`, `CLI_IPDC_VW`, `CLI_CONF_ITENS_VW`, `TORDENS`, `TDEMANDAS`, `TPREV_VENDAS`) e de `CLI_PERFIL_PR`/`CLI_PERFIL_WK`; `REVOKE` de `CLI_PERFIL_PR`, `CLI_PERFIL_WK`, `MAZ_RET_SIT_DEM_ORD_FC`, `MAZ_RET_SLD_ESTQ_FC` e `CLI_INFS_VW`. Sobram só `CLI_AUX_EP_PR`/`CLI_AUX_EP_WK` (grant + sinônimo), porque a Fase 5 foi ignorada. `schema.sql`, `CLAUDE.md` e a skill `novo-endpoint` atualizados. Suíte: 201 passed, 4 skipped (3 A/B das Fases 3/4, que pulam sozinhos sem o objeto OTIMIZA, e a Lista de Faltas)                                            |

## Contexto

> Texto de 2026-09-30 (antes das Fases 2–6). Em 2026-12-09 sobram só o grant e o sinônimo de
> `CLI_AUX_EP_PR`/`CLI_AUX_EP_WK` (ver a revisão no topo).

Hoje o usuário do app é o **`MAZI_CONSULTA`** (ver
[Outros Docs/schema.sql](<Outros Docs/schema.sql>)) — é
esse o `DB_USER` do `.env`. O nome `MAZI_APP`, usado na primeira versão deste plano, ficou só no
histórico (commit `867d230`); o usuário atual veio dos commits `251eb96`/`987ad3c`. Ele só funciona
porque recebe grant em objetos do schema OTIMIZA + sinônimos no próprio schema. Situação lida no
banco em **2026-09-30** (já depois da Fase 1): **6 grants em OTIMIZA** (`SELECT` em `CLI_PERFIL_WK` e
`CLI_AUX_EP_WK`; `EXECUTE` em `CLI_PERFIL_PR`, `CLI_AUX_EP_PR`, `MAZ_RET_SLD_ESTQ_FC`,
`MAZ_RET_SIT_DEM_ORD_FC`) e **10 sinônimos** em `MAZI_CONSULTA`, dos quais 6 já ficaram órfãos
com a Fase 1 (`CLI_IPDV_VW`, `CLI_IPDC_VW`, `CLI_CONF_ITENS_VW`, `TORDENS`, `TDEMANDAS`,
`TPREV_VENDAS`) — nenhuma query do app usa esses 6 hoje.

Objetivo: o app ler **apenas FOCCO3I**, sem depender de nenhum objeto OTIMIZA e **sem criar objeto
novo** (view, função, GTT, sinônimo) em schema nenhum.

Todos os objetos OTIMIZA usados são só "embrulhos" sobre tabelas FOCCO3I — dá para reproduzir cada
um como SQL/CTE ou Python dentro de `main.py`, reaproveitando o mesmo padrão que já existe
para `CLI_ITENS_VW_CTE` / `montar_ctes()` (os antigos `with_cli_itens_vw`/`with_planejamento_vw`
eram apelidos dele e foram removidos em 2026-10-01).

Ganho extra: o app deixa de **escrever** no banco. Hoje `CLI_PERFIL_PR` faz `INSERT`/`DELETE` em
`OTIMIZA.OTM_MENSAGEM` (tabela permanente) e o endpoint dá `conn.commit()`. E a mesma procedure monta
SQL dinâmico concatenando `V_DESC` (parâmetro `descricao` da URL) — risco de SQL injection que
some quando a lógica vier para o Python com bind.

> **Nota (2026-12-09):** com a Fase 4 o `MAZI_CONSULTA` deixou de escrever. O app voltou a gravar no
> ERP, mas por outro usuário e de propósito: Consumo de Componentes e Apontamento de Ordens usam o
> `MAZI_CONSUMO` (pacotes oficiais do FOCCO3I; ver [`CLAUDE.md`](../CLAUDE.md) e
> [funcao-apontamento-ordens.md](funcao-apontamento-ordens.md)). Isso não depende de objeto do OTIMIZA.

## Inventário — o que é cada objeto e como substituir

| #   | Objeto OTIMIZA                                                                         | O que é de verdade                                                                                                                                                                    | Onde é usado                                                                                                                                                                     | Substituição                                                                                                                                                      | Dificuldade                  |
| --- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| 1   | `CLI_IPDV_VW`                                                                          | view sobre `TPEDIDOS_VENDA`+`TITENS_PDV`+`TCLIENTES`+`CLI_ITENS_VW`+`TDIVISOES_VENDAS`+`TTIPOS_NF`+`TNATUREZAS_OPERACAO`+`TESTABELECIMENTOS`/`TCIDADES`/`TUFS`, `WHERE PV.TIPO='PDV'` | CTE de planejamento (`PDV_LIB`/`PDV_BLQ`)                                                                                                                                        | CTE enxuta só com as colunas usadas; **manter os INNER JOINs** (eles filtram linha)                                                                               | baixa — **feito (Fase 1)**   |
| 2   | `CLI_IPDC_VW`                                                                          | view sobre `TPED_COMPRA`+`TPEDC_ITEM`+`TFORNECEDORES`+`CLI_ITENS_VW` (join por `ITES_ID`)                                                                                             | CTE de planejamento (`PDC`)                                                                                                                                                      | CTE enxuta                                                                                                                                                        | baixa — **feito (Fase 1)**   |
| 3   | `CLI_INFS_VW`                                                                          | view sobre `TNFS_SAIDA`+`TCLIENTES`+`TITENS_NFS`+`TTIPOS_NF`+`CLI_ITENS_VW` (join por `ITCM_ID`)                                                                                      | CTE de planejamento (`NFS_MED3M`/`NFS_MES`)                                                                                                                                      | CTE enxuta                                                                                                                                                        | baixa — **feito (Fase 1)**   |
| 4   | `CLI_CONF_ITENS_VW`                                                                    | view por máscara: `TMASC_ITEM` + 8 tabelas `TITENS_*_CONF` (INNER) + fallback no item-capa                                                                                            | `/api/ppcp/mps` (`ppcp_mps` em [main.py](../backend/main.py), no `LEFT JOIN CLI_CONF_ITENS_VW`)                                                                                          | CTE `TMASC_ITEM` ⨝ `TITENS_PLAN_CONF` ⟕ `TITENS_PLANEJAMENTO` com os mesmos `COALESCE`                                                                            | baixa — **feito (Fase 1)**   |
| 5   | `MAZ_RET_SLD_ESTQ_FC`                                                                  | função: soma `TESTQ.SLD_ATUAL` do último `ANO_MES` por item/almox/máscara, filtro `TALMOXARIFADOS.ESTOQUE_DISPONIVEL`                                                                 | 6 chamadas em 2026-09-30 (linhas 809, 852, 1032, 1292, 1294, 2664 do `oracle_server.py` de então) — **todas já viraram CTE** (Fase 2)                                            | subquery escalar sobre CTE `SLD_ESTQ` (lógica já replicada e validada em `/api/estoque/saldo`, `estoque_saldo` em [main.py](../backend/main.py), região `Rotas: Estoque`) | média (performance)          |
| 6   | `MAZ_RET_SIT_DEM_ORD_FC`                                                               | função: situação da demanda (0/1/3/ID da OF/−ID do roteiro)                                                                                                                           | 1 chamada, ramo `V_DEMANDA_ID` (`ppcp_ordem_demandas` em [main.py](../backend/main.py), região `Rotas: PPCP`)                                                                            | portar para Python (pós-processamento das linhas)                                                                                                                 | média                        |
| 7   | `CLI_PERFIL_PR` + GTT `CLI_PERFIL_WK`                                                  | procedure que monta o perfil do item de um plano de MRP                                                                                                                               | `/api/perfil-item/listar` (`perfil_item_listar`) e `/detalhe` (`perfil_item_detalhe`), em [main.py](../backend/main.py), região `Rotas: Perfil do Item`                                  | 2 queries diretas em FOCCO3I (só o ramo `posicao=0` é usado)                                                                                                      | média                        |
| 8   | `CLI_AUX_EP_PR` + GTT `CLI_AUX_EP_WK` (+ `CLI_SEL_FILHOS_FC`, `CLI_SEL_FILHOS_AUX_WK`) | explosão de estrutura; por baixo chama **`FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM`** (função nativa do ERP, 1 nível)                                                                    | `_montar_estrutura_via_ep` ([main.py](../backend/main.py), região `Helpers de explosão de estrutura (BOM)`) → posição-estrutura, posição-itens (o plano-alvo foi removido em 2026-10-09) | recursão em Python chamando a função FOCCO3I direto num `SELECT ... FROM TABLE(...)`                                                                              | alta                         |
| —   | sinônimos `TORDENS`, `TDEMANDAS`, `TPREV_VENDAS`                                       | tabelas FOCCO3I sem prefixo dentro de `MAZ_PLANEJAMENTO_PRODUCAO_VW_CTE`                                                                                                              | `MAZ_PLANEJAMENTO_PRODUCAO_VW_CTE` em [main.py](../backend/main.py), região `CTEs de views (montar_ctes)`                                                                                | prefixar `FOCCO3I.`                                                                                                                                               | trivial — **feito (Fase 1)** |

Não usado e fica de fora: `CLI_MONTA_FILHOS_PDV_COM_PR` (só no ramo `posicao=1` do perfil, que o
front nunca pede), `CLI_PED_COTACAO_FC`, `OTM_SPLIT`, `CLI_RET_PLANEJADOR_FC` (só serve ao filtro de
planejador, sempre `'0'` = todos) — nenhuma coluna que o app lê depende deles.

## Implementação, por fase (da menor para a maior dificuldade)

Antes de começar: `SNAPSHOT_PHASE=before pytest tests -q` (ver [CLAUDE.md](../CLAUDE.md), seção Testes).

### Fase 1 — Views e sinônimos (itens 1–4 + prefixos) — **CONCLUÍDA em 2026-09-29**

Feita como descrito abaixo (`montar_ctes` + `_CTES_VIEWS` em [main.py](../backend/main.py), região
`CTEs de views (montar_ctes)`; as strings de CTE são as constantes `CLI_ITENS_VW_CTE`,
`CLI_IPDV_VW_CTE`, `CLI_IPDC_VW_CTE`, `CLI_INFS_VW_CTE`, `CLI_CONF_ITENS_VW_CTE` e
`MAZ_PLANEJAMENTO_PRODUCAO_VW_CTE`). Motivo que antecipou a fase: o `MAZI_CONSULTA` não consegue receber `SELECT` nas 4 views (ORA-01720 — o
OTIMIZA lê o FOCCO3I via `SELECT ANY TABLE`/role `DBA`, sem grant option, em 48 tabelas base).
Validação via MCP (`MINUS` nos dois sentidos, CTE × view real): IPDV 333.057, IPDC 194.080, INFS
415.616, CONF 2.345 linhas — 0 diferença. A decisão pendente da CONF ficou com a versão
simplificada (só `TITENS_PLAN_CONF`), idêntica à view hoje. Suíte com o usuário limitado: 34
passed, 1 skipped (Lista de Faltas, externo).

Em `main.py` (no plano original, `oracle_server.py`):

1. Criar `CLI_IPDV_VW_CTE`, `CLI_IPDC_VW_CTE`, `CLI_INFS_VW_CTE`, `CLI_CONF_ITENS_VW_CTE` (strings no
   mesmo estilo de `CLI_ITENS_VW_CTE`), **só com as colunas que o app lê**:
   - IPDV: `EMPR_ID, ITEMPR_ID, TMASC_ITEM_ID, QTDE_SLDO, DT_ENTREGA_IPDV, NUM_PEDIDO, NUM_ITEM, PDV_SIT_PDV, COD_CLI, DESC_CLI`
   - IPDC: `EMPR_ID, ITEMPR_ID, MASC_ITEM_ID, QTDE_SALDO, DT_PROMETIDA, COD_PEDC, LINHA, COD_FOR, DESC_FOR`
   - INFS: `EMPR_ID, ITEMPR_ID, TMASC_ITEM_ID, QTDE_CORRIGIDA, DT_EMIS, NUM_NF, NUM_ITEM, COD_CLI, DESC_CLI, RECEITA, SIT_NF`
   - CONF: `TMASC_ITEM_ID, MASCARA, CONS_MEDIO, TEMPO_REP, LOTE_MIN, LOTE_MULT, COB_SEG, ESTQ_SEG`
2. Generalizar `with_planejamento_vw()` num resolvedor de CTEs com dependência
   (ex.: `montar_ctes(sql)`: detecta por regex quais nomes a query usa, inclui as dependências —
   planejamento → IPDV/IPDC/INFS → CLI_ITENS_VW — e emite **um único `WITH`** na ordem certa).
   Os apelidos `with_cli_itens_vw`/`with_planejamento_vw` foram mantidos de início para não mexer
   nos chamadores e removidos em 2026-10-01 (chamadores migrados para `montar_ctes`).
3. Em `MAZ_PLANEJAMENTO_PRODUCAO_VW_CTE`: `tordens` → `FOCCO3I.TORDENS`, `TDEMANDAS` →
   `FOCCO3I.TDEMANDAS`, `TPREV_VENDAS` → `FOCCO3I.TPREV_VENDAS`, `OTIMIZA.CLI_INFS_VW` → `CLI_INFS_VW`
   (CTE).
4. `/api/ppcp/mps` passa a usar a CTE de `CLI_CONF_ITENS_VW`.

Conferência de 2026-09-30 (números de linha daquela data, do `oracle_server.py` de então; em 2026-10-29
os 6 nomes seguem em `_CTES_VIEWS` do `main.py`, os prefixos `FOCCO3I.` seguem na CTE de planejamento
e o `LEFT JOIN CLI_CONF_ITENS_VW` segue em `ppcp_mps`): os 6 nomes estão em `_CTES_VIEWS` com as dependências certas
(`MAZ_PLANEJAMENTO_PRODUCAO_VW` → IPDV/IPDC/INFS → `CLI_ITENS_VW`); dentro da CTE de planejamento os
nomes estão prefixados (`FOCCO3I.TORDENS` nas linhas 542 e 556, `FOCCO3I.TDEMANDAS` na 555,
`FOCCO3I.TPREV_VENDAS` na 612) e não sobrou nenhuma referência a `OTIMIZA.CLI_*_VW` no arquivo; o MPS
consome a CTE de `CLI_CONF_ITENS_VW` no `LEFT JOIN` da linha 1143 (histórico, linha de 2026-09-30). Nada da Fase 1 ficou pendente no
código — sobrou só a limpeza dos sinônimos órfãos no banco, que está na Fase 6.

Decisão da Fase 1 (CONF) — **resolvida em 2026-09-29**; o texto abaixo fica como registro do
critério usado: a view original faz INNER JOIN com as 8 tabelas `*_CONF`; uma
máscara sem linha em alguma delas some da view e o MPS cai no valor do item-capa. Comparar a CTE
simplificada (só `TITENS_PLAN_CONF`) com a view real; se diferir, incluir os INNER JOINs (exige grant
de SELECT nas tabelas `TITENS_ESTQ_CONF`, `TITENS_SUP_CONF`, `TITENS_ENG_CONF`, `TITENS_COM_CONF`,
`TITENS_CTAB_CONF`, `TITENS_CUSTOS_CONF`).

### Fase 2 — Saldo de estoque (item 5) — **CONCLUÍDA em 2026-10-01**

Implementada como `SLD_ESTQ` / `SLD_ESTQ_TOT` / `SLD_ESTQ_MASC` em `_CTES_VIEWS` (janela
`MAX(ANO_MES) OVER (PARTITION BY almox, itestq, NVL(mascara,0))`, hint `/*+ INLINE */`, exige
`:empresa_id`). Validação: saída idêntica à da função em `/api/ppcp/mps` (1.549 linhas),
`ordem-demandas` (20 ordens), `_buscar_posicao_mascara` (30), `_buscar_posicao_agregada` (300 códigos)
e no saldo por almox de `/api/perfil-item/detalhe` (60 amostras); `pytest tests -q` passou. Tempo
(mediana): MPS 2,6 s → ~1,9 s; ordem-demandas empatado; posição agregada de 300 códigos 1,27 s →
1,58 s (a CTE calcula a empresa inteira). Texto abaixo = o plano original, mantido por histórico. As 6 chamadas de `OTIMIZA.MAZ_RET_SLD_ESTQ_FC` estavam, em 2026-09-30, em `_buscar_posicao_agregada`, `_buscar_posicao_mascara`, `/api/ppcp/mps`,
`/api/ppcp/ordem-demandas` (2 vezes) e `/api/perfil-item/detalhe`; hoje essas rotinas, em `main.py`,
usam `SLD_ESTQ_TOT`/`SLD_ESTQ_MASC`/`SLD_ESTQ`, e não resta nenhuma chamada da função no código.
A mesma lógica em SQL puro, com custo e por almoxarifado, está em `/api/estoque/saldo` (`estoque_saldo`
em `main.py`, com o comentário explicativo no topo da função).

1. CTE `SLD_ESTQ (EMPR_ID, ITEM_ID, TMASC_ITEM_ID, ALMOX_ID, ESTOQUE_DISPONIVEL, SLD)` = linhas de
   `FOCCO3I.TESTQ` do último `ANO_MES` por `(ALMOX_ID, ITESTQ_ID, NVL(TMASC_ITEM_ID,0))`, `SLD_ATUAL <> 0`,
   com `TITENS_ESTOQUE`→`TITENS_EMPR` para chegar em `ITEM_ID` e `TALMOXARIFADOS` para
   `ESTOQUE_DISPONIVEL`. Mesma lógica de `/api/estoque/saldo`.
2. Cada `OTIMIZA.MAZ_RET_SLD_ESTQ_FC(e, i, m, a, d)` vira
   `(SELECT NVL(SUM(s.SLD),0) FROM SLD_ESTQ s WHERE s.EMPR_ID=e AND s.ITEM_ID=i AND NVL(s.TMASC_ITEM_ID,0)=NVL(m, NVL(s.TMASC_ITEM_ID,0)) AND (a IS NULL OR s.ALMOX_ID=a) AND s.ESTOQUE_DISPONIVEL=NVL(d, s.ESTOQUE_DISPONIVEL))`.
   Máscara `NULL` = soma de todas (igual à função).
   Onde a query já agrupa por item, preferir `LEFT JOIN` agregado a subquery correlacionada.
3. Medir tempo antes/depois de `/api/ppcp/mps` e das posições (a função é chamada por linha; a CTE
   deve empatar ou ganhar, mas conferir).

### Fase 3 — Situação da demanda (item 6) — **CONCLUÍDA em 2026-11-08**

(Texto abaixo = plano original, mantido por histórico.)

> **Nota (2026-12-09):** além do ramo "por demanda" (`ppcp_ordem_demandas`), o ramo "por ORDEM" de
> `MAZ_RET_SIT_DEM_ORD_FC` também foi portado para Python em 2026-11-27, em lote, para a Análise de
> Ordens Abertas (`_sit_demanda_ordem` em [main.py](../backend/main.py), região `Rotas: PPCP`). Nenhum
> dos dois chama a função do OTIMIZA; o nome só aparece em comentários.

Só o ramo "por demanda" é usado. Portar para Python no endpoint `/api/ppcp/ordem-demandas`
(`ppcp_ordem_demandas` em [main.py](../backend/main.py); a chamada de `OTIMIZA.MAZ_RET_SIT_DEM_ORD_FC` está
no `SELECT` interno que calcula `IND` (`CASE WHEN D.FINAL = 0 AND D.QTDE_PENDENTE > 0`) e segue lá em
2026-10-29):

1. Buscar as demandas da ordem como hoje, sem a função.
2. Em lote: saldo disponível (CTE da Fase 2, `disponivel=1`) por `(item, máscara)` e
   `SUM(QTDE_PENDENTE)`/`MAX(ID)` de `FOCCO3I.TORDENS` abertas por `(ITPL_ID, TMASC_ITEM_ID)`.
3. Regra (idêntica ao PL/SQL): saldo ≥ pendente → 1; senão falta = pendente − saldo; OFs abertas <
   falta → 3; senão → `MAX(ID)` da OF; se > 3, trocar pelo `−ID` do último `TORDENS_ROT` com
   `FINAL=1` (por `SEQ DESC`), se houver. `TP_ITEM` do filtro = o da própria demanda.
4. A formatação da `MENSAGEM` (SQL atual) passa a ser feita sobre esse valor calculado.

### Fase 4 — Perfil do item (item 7) — **CONCLUÍDA em 2026-11-08**

(Texto abaixo = plano original, mantido por histórico. Em 2026-12-09: `perfil_item_listar`/`perfil_item_detalhe`
usam as CTEs `PRF_ITENS`, `PRF_EVT_KEYS`, `PRF_IT`, `PRF_EVT` e `PRF_WK` de `_CTES_VIEWS`, sem `SYS_CONTEXT` nem
`conn.commit()`; o `schema.sql` já concede `SELECT` em `TMRP_PAR_ITENS`, `TCONFIG_ITENS`, `TVARIAVEIS` e `TPERFIL_ITENS`.)

Estado hoje (reconferido em 2026-10-29): `CLI_PERFIL_PR` é chamada em `perfil_item_listar` e
`perfil_item_detalhe` ([main.py](../backend/main.py), região `Rotas: Perfil do Item`), a GTT `CLI_PERFIL_WK` é
lida 6 vezes (1 no listar, 5 no detalhe), e os 2 `SYS_CONTEXT('USERENV','SESSIONID')` + 2
`conn.commit()` continuam no lugar. **Pré-requisito de banco**: em 2026-09-30 o `MAZI_CONSULTA`
**não** tinha `SELECT` em `FOCCO3I.TMRP_PAR_ITENS`, `FOCCO3I.TCONFIG_ITENS` nem `FOCCO3I.TVARIAVEIS`
(tinha em `TPERFIL_ITENS` e `TPLANOS`) — sem esses grants a fase não roda. Em 2026-10-29 o script
`schema.sql` já concede `SELECT` em `TCONFIG_ITENS` (veio com a regra de máscara
do vínculo, 2026-10-22); `TMRP_PAR_ITENS` e `TVARIAVEIS` continuam sem grant no script.

O front ([relatorios.js](../web/gerenciador/js/janelas/relatorios.js), relatório "Perfil do Item (por Plano)" e modal de detalhe) nunca manda `posicao`, então
sempre roda o ramo `posicao=0` ("do cálculo"). Reescrever `/api/perfil-item/listar` e `/detalhe` sem
procedure/GTT:

1. **Linha do item (ID>0)**: `FOCCO3I.TMRP_PAR_ITENS X` ⨝ `TITENS_PLANEJAMENTO`, `TITENS_ENGENHARIA`,
   `TITENS_EMPR`, `TITENS`, `TGRP_CLAS_ITE`, `TITENS_ESTOQUE`, `TUNID_MED`, com
   `X.PLANO_ID=:plano`, `IE.EMPR_ID=:empresa_id`, filtros `tipo_item`/`llc`/`descricao` **como bind**.
   `DESC_ITEM` = `DESC_TECNICA || ' ' ||` descrição da máscara
   (`LISTAGG` sobre `FOCCO3I.TCONFIG_ITENS` + `TVARIAVEIS` com `INC_DESC=1`, na ordem de `SEQ` —
   porta de `CLI_RET_DESC_MASC_FC`).
2. **Eventos (ID<0)**: `FOCCO3I.TPERFIL_ITENS` do plano para os itens do passo 1 (`-I.ID` como ID,
   `TIPO_ORD_DEM`, `REFERENCIA`, `DT_INICIO`, `DT_FIM`, `QTDE`, `MENSAGEM`).
3. **Filtro `estoq`**: `estoq=0` → tira item com `ESTOQUE_INICIAL=0` e sem evento; `estoq=1` (default)
   → tira item sem evento com `DT_FIM` não nulo (com o horizonte 2999 que o app passa, a condição
   original se reduz a isso).
4. Listar e detalhe consomem esse resultado em memória (as 3 queries do detalhe hoje filtram a GTT
   por item — viram filtros em Python ou `WHERE` diretos).
5. Remover `SYS_CONTEXT('USERENV','SESSIONID')` e os `conn.commit()` desses dois endpoints.

### Fase 5 — Estrutura (item 8) — **IGNORADA em 2026-10-01 (sem vantagem)**

> Decisão de 2026-10-01: não fazer. O ganho seria só arquitetural (uma dependência a menos do OTIMIZA),
> sem ganho de velocidade ou função; o motor atual funciona e bate com o relatório nativo do ERP; o
> esforço é alto, com risco de regressão em 3 rotas, grant que ainda não existe e plano B que perderia a
> máscara dos filhos configuráveis. `CLI_AUX_EP_PR`/`CLI_AUX_EP_WK` continuam em uso (e, por isso, ficam
> de fora do `REVOKE`/`DROP SYNONYM` da Fase 6). Reavaliar só se "ler só o FOCCO3I" virar exigência.
> O texto abaixo é o plano original, mantido por histórico.

Reescrever `_montar_estrutura_via_ep(cursor, itempr_id_raiz, tmasc_item_id_raiz)` mantendo o mesmo
retorno `(adjacencia, no_para_cod)`:

1. BFS em Python a partir de `(itempr_raiz, masc_raiz)`; para cada nó ainda não expandido:
   ```sql
   SELECT f.ITEMPR_ID, NVL(f.TMASC_ITEM_ID,0), f.QTDE_CORRIGIDA, f.TCAD_EST_IT_ID, ep.TP_ESTRUTURA
     FROM TABLE(FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM(:pai, :masc, SYSDATE, 1, 'S')) f
     JOIN FOCCO3I.TCAD_EST_ITE ep ON ep.ID = f.TCAD_EST_IT_ID
   ```
   Agrupar por `(filho, máscara)` somando quantidade (igual a `CLI_SEL_FILHOS_FC`);
   fantasma = `TP_ESTRUTURA='F'` → não cria aresta (mesma regra de hoje).
   Cada nó é expandido uma vez só (memo), igual ao `REGS=0` do PL/SQL.
2. `COD_ITEM` por lote: `TITENS_EMPR`→`TITENS` para todos os `ITEMPR_ID` visitados.
3. Os chamadores (`ppcp_posicao_estrutura` e `ppcp_posicao_itens` em [main.py](../backend/main.py); o terceiro,
   `/api/plano-alvo/dados`, foi removido junto com o Plano-Alvo em 2026-10-09) não mudam; some a
   restrição "a GTT é truncada a cada chamada" (comentário hoje em `ppcp_posicao_itens`, acima do
   loop que explode cada raiz; o comentário do plano-alvo não existe mais).
4. Custo: 1 ida ao banco por nó distinto. Se ficar lento em estruturas grandes, expandir o nível
   inteiro numa query só (`UNION ALL` / `LATERAL` de vários `TABLE(...)`).

**Pontos a confirmar antes de codar a Fase 5:**

- Teste inicial com um pai qualquer de `TCAD_EST_ITE` retornou 0 linhas. Validar com raízes reais
  usadas nos testes (`amostra` do `conftest.py`), comparando com o que `CLI_AUX_EP_PR` gera.
- A função tem `PRAGMA AUTONOMOUS_TRANSACTION` + `COMMIT` e chama `MAN_PLA_MONTA_FILHOS_ITEM`:
  ler o fonte desta última para confirmar que **não grava** em tabela permanente.
- Exige `GRANT EXECUTE ON FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM TO MAZI_CONSULTA` (grant, não
  criação de objeto). Conferido em 2026-09-30: a função existe e está `VALID` em FOCCO3I, mas o
  `MAZI_CONSULTA` só tem `EXECUTE` em `FOCCO3I.TP_DB_TAB_FILHOS` — o grant ainda não foi feito (o
  script `schema.sql` de 2026-10-29 também só concede o `TP_DB_TAB_FILHOS`).
  Se nem isso for aceitável, plano B: voltar à BFS sobre `FOCCO3I.TCAD_EST_ITE` (motor antigo,
  ver [feat-migracao-cli-aux-ep-pr-concluida.md](feat-migracao-cli-aux-ep-pr-concluida.md)), aceitando perder a resolução de máscara nos filhos
  configuráveis.

### Fase 6 — Limpeza de permissões e documentação — **CONCLUÍDA em 2026-11-08**

(Texto abaixo = plano original, mantido por histórico. Em 2026-12-09 o `schema.sql` tem 297 linhas e, em OTIMIZA,
só `SELECT ON OTIMIZA.CLI_AUX_EP_WK` e `EXECUTE ON OTIMIZA.CLI_AUX_EP_PR`; o banco tem só os 2 sinônimos
correspondentes no `MAZI_CONSULTA`.)

Não existe nenhum script novo de grants no repositório: o único `.sql` é
[Outros Docs/schema.sql](<Outros Docs/schema.sql>) (79
linhas em 2026-10-29, sem numeração de seções — os grants em OTIMIZA estão nas linhas 73-79: 7 grants,
os 6 do Contexto mais `SELECT ON OTIMIZA.CLI_INFS_VW`, resíduo que a Fase 1 tornou desnecessário; **o
script não tem mais nenhum `CREATE SYNONYM`**, ao contrário de 2026-09-30, quando os tinha nas linhas
72-75 — como `main.py` chama `CLI_AUX_EP_PR`/`CLI_PERFIL_PR` sem prefixo de schema, o nome é resolvido
por sinônimos que existem no banco; não foi verificado nesta revisão). Atenção: o **banco tem 10 sinônimos** em `MAZI_CONSULTA`, mais do que o script
registra — além dos 4 do script (`CLI_AUX_EP_PR`, `CLI_AUX_EP_WK`, `CLI_PERFIL_PR`, `CLI_PERFIL_WK`)
existem `CLI_IPDV_VW`, `CLI_IPDC_VW`, `CLI_CONF_ITENS_VW`, `TORDENS`, `TDEMANDAS` e `TPREV_VENDAS`,
criados fora dele; esses 6 já **não são usados por nenhuma query** desde a Fase 1.

1. Novo script (ex.: `ajustar_grants_MAZI_CONSULTA_so_focco.sql`), rodado como OTIMIZA/DBA:
   - Dá para fazer já, independe das Fases 2-5: `DROP SYNONYM MAZI_CONSULTA.CLI_IPDV_VW`,
     `.CLI_IPDC_VW`, `.CLI_CONF_ITENS_VW`, `.TORDENS`, `.TDEMANDAS`, `.TPREV_VENDAS` (órfãos da
     Fase 1). Drop de sinônimo remove, não cria.
   - Depois das Fases 2-5: `REVOKE` dos grants em objetos OTIMIZA (linhas 73-79 do script em 2026-10-29; o de `CLI_INFS_VW` já pode sair) e
     `DROP SYNONYM MAZI_CONSULTA.CLI_AUX_EP_PR/.CLI_AUX_EP_WK/.CLI_PERFIL_PR/.CLI_PERFIL_WK`.
   - `GRANT SELECT` novos em FOCCO3I: `TMRP_PAR_ITENS`, `TCONFIG_ITENS`, `TVARIAVEIS` (Fase 4);
     `GRANT EXECUTE ON FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM` (Fase 5) — nenhum existe hoje. As
     `TITENS_*_CONF` não são mais necessárias: a Fase 1 ficou com a CTE simplificada.
2. Documentação — o que já foi e o que falta:
   - [`CLAUDE.md`](../CLAUDE.md): já documenta `montar_ctes`/`_CTES_VIEWS`/ORA-01720 (feito junto com a Fase 1) e
     o saldo via CTEs `SLD_ESTQ*` (Fase 2); a seção BOM/`CLI_AUX_EP_PR` continua correta e só mudaria
     se a Fase 5 fosse feita.
   - [`.claude/skills/novo-endpoint/SKILL.md`](../.claude/skills/novo-endpoint/SKILL.md): já orienta a usar `montar_ctes(sql)`, a registrar
     view nova em `_CTES_VIEWS` e, desde a Fase 2, a usar as CTEs `SLD_ESTQ*` em vez de
     `OTIMIZA.MAZ_RET_SLD_ESTQ_FC` (conferido em 2026-10-29).
   - [feat-migracao-cli-aux-ep-pr-concluida.md](feat-migracao-cli-aux-ep-pr-concluida.md) (antes `migracao-cli-aux-ep-pr-concluida.md`): não muda, porque a Fase 5 foi ignorada.

## Verificação

> **Executada em 2026-11-08** (fim das Fases 3, 4 e 6): A/B contra a procedure/função (Fases 3 e 4, 0 divergência); snapshots `before` × `after` com o mesmo formato nas rotas alteradas (única diferença: `calendario_maquinas_dados`, alheia a este plano); `OTIMIZA.OTM_MENSAGEM` sem linha nova após 32 chamadas às rotas do Perfil do Item; 0 sessões abertas de `MAZI_CONSULTA` ao final; suíte inteira verde com o usuário já sem os grants removidos. Não foi feito o teste de forçar erros nos endpoints e comparar `v$session` antes/depois. Critério de pronto do `grep`: só sobram comentários e as referências `CLI_AUX_EP_*` da Fase 5 (ignorada).

- Para cada fase, **A/B no banco** via MCP (conectado como OTIMIZA): query antiga × nova com `MINUS`
  nos dois sentidos, deve dar 0 linhas. Exemplos: `CLI_IPDV_VW` real × CTE; `MAZ_RET_SLD_ESTQ_FC`
  × subquery para ~200 itens aleatórios; `CLI_AUX_EP_WK` × adjacência nova para as raízes de teste.
- `SNAPSHOT_PHASE=after pytest tests -q` e comparar `tests/__snapshots__/before` × `after`
  (formato idêntico).
- Critério de pronto: `grep -nE "OTIMIZA\.|CLI_AUX_EP|CLI_PERFIL|CLI_IP[DC][VC]_VW|CLI_INFS_VW|CLI_CONF_ITENS_VW|MAZ_RET_S" backend/main.py` (os nomes `CLI_*_VW` aparecem como CTE em `_CTES_VIEWS`, o que é esperado)
  só acha comentários (no plano original, ainda achava as pendências reais das Fases 3, 4 e 5; em 2026-12-09 acha só
  comentários e as duas chamadas `CLI_AUX_EP_PR`/`CLI_AUX_EP_WK` de `_montar_estrutura_via_ep`, da Fase 5 ignorada). Depois do REVOKE, suíte inteira verde com o `.env` apontando para `MAZI_CONSULTA`
  (que já é o `DB_USER` em uso desde a Fase 1).
- Conferir que nada mais grava: `OTIMIZA.OTM_MENSAGEM` sem linha nova depois de abrir o Perfil do Item.
- Sessões Oracle abertas (`v$session`) iguais antes/depois de forçar erros nos endpoints alterados.
