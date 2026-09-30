# Plano — Gerenciador MAZI usando só FOCCO3I (sem objetos do OTIMIZA, sem criar nada no banco)

Data do levantamento: 2026-09-23. Fonte: `ALL_SOURCE`/`ALL_VIEWS`/`DBMS_METADATA` lidos via MCP
`oracle-local` + leitura de `oracle_server.py`.

## Contexto

Hoje o `MAZI_APP` (ver [criar_user_gerenciador_mazi.sql](../criar_user_gerenciador_mazi.sql)) só funciona
porque recebe grant + sinônimo em **10 objetos do schema OTIMIZA** e em 3 sinônimos para tabelas
FOCCO3I referenciadas sem prefixo. Objetivo: o app ler **apenas FOCCO3I**, sem depender de nenhum
objeto OTIMIZA e **sem criar objeto novo** (view, função, GTT, sinônimo) em schema nenhum.

Todos os objetos OTIMIZA usados são só "embrulhos" sobre tabelas FOCCO3I — dá para reproduzir cada
um como SQL/CTE ou Python dentro de `oracle_server.py`, reaproveitando o mesmo padrão que já existe
para `CLI_ITENS_VW_CTE` / `with_cli_itens_vw()` / `with_planejamento_vw()`.

Ganho extra: o app deixa de **escrever** no banco. Hoje `CLI_PERFIL_PR` faz `INSERT`/`DELETE` em
`OTIMIZA.OTM_MENSAGEM` (tabela permanente) e o endpoint dá `conn.commit()`. E a mesma procedure monta
SQL dinâmico concatenando `V_DESC` (parâmetro `descricao` da URL) — risco de SQL injection que
some quando a lógica vier para o Python com bind.

## Inventário — o que é cada objeto e como substituir

| #   | Objeto OTIMIZA                                                                         | O que é de verdade                                                                                                                                                                    | Onde é usado                                                                                                                 | Substituição                                                                                                                                       | Dificuldade         |
| --- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| 1   | `CLI_IPDV_VW`                                                                          | view sobre `TPEDIDOS_VENDA`+`TITENS_PDV`+`TCLIENTES`+`CLI_ITENS_VW`+`TDIVISOES_VENDAS`+`TTIPOS_NF`+`TNATUREZAS_OPERACAO`+`TESTABELECIMENTOS`/`TCIDADES`/`TUFS`, `WHERE PV.TIPO='PDV'` | CTE de planejamento (`PDV_LIB`/`PDV_BLQ`)                                                                                    | CTE enxuta só com as colunas usadas; **manter os INNER JOINs** (eles filtram linha)                                                                | baixa               |
| 2   | `CLI_IPDC_VW`                                                                          | view sobre `TPED_COMPRA`+`TPEDC_ITEM`+`TFORNECEDORES`+`CLI_ITENS_VW` (join por `ITES_ID`)                                                                                             | CTE de planejamento (`PDC`)                                                                                                  | CTE enxuta                                                                                                                                         | baixa               |
| 3   | `CLI_INFS_VW`                                                                          | view sobre `TNFS_SAIDA`+`TCLIENTES`+`TITENS_NFS`+`TTIPOS_NF`+`CLI_ITENS_VW` (join por `ITCM_ID`)                                                                                      | CTE de planejamento (`NFS_MED3M`/`NFS_MES`)                                                                                  | CTE enxuta                                                                                                                                         | baixa               |
| 4   | `CLI_CONF_ITENS_VW`                                                                    | view por máscara: `TMASC_ITEM` + 8 tabelas `TITENS_*_CONF` (INNER) + fallback no item-capa                                                                                            | `/api/ppcp/mps` (~[oracle_server.py:1010](../oracle_server.py#L1010))                                                        | CTE `TMASC_ITEM` ⨝ `TITENS_PLAN_CONF` ⟕ `TITENS_PLANEJAMENTO` com os mesmos `COALESCE`                                                             | baixa               |
| 5   | `MAZ_RET_SLD_ESTQ_FC`                                                                  | função: soma `TESTQ.SLD_ATUAL` do último `ANO_MES` por item/almox/máscara, filtro `TALMOXARIFADOS.ESTOQUE_DISPONIVEL`                                                                 | 6 chamadas (linhas ~676, 719, 899, 1160×2, 2319)                                                                             | subquery escalar sobre CTE `SLD_ESTQ` (lógica já replicada e validada em `/api/estoque/saldo`, [oracle_server.py:2353](../oracle_server.py#L2353)) | média (performance) |
| 6   | `MAZ_RET_SIT_DEM_ORD_FC`                                                               | função: situação da demanda (0/1/3/ID da OF/−ID do roteiro)                                                                                                                           | 1 chamada, ramo `V_DEMANDA_ID` ([oracle_server.py:1186](../oracle_server.py#L1186))                                          | portar para Python (pós-processamento das linhas)                                                                                                  | média               |
| 7   | `CLI_PERFIL_PR` + GTT `CLI_PERFIL_WK`                                                  | procedure que monta o perfil do item de um plano de MRP                                                                                                                               | `/api/perfil-item/listar` e `/detalhe`                                                                                       | 2 queries diretas em FOCCO3I (só o ramo `posicao=0` é usado)                                                                                       | média               |
| 8   | `CLI_AUX_EP_PR` + GTT `CLI_AUX_EP_WK` (+ `CLI_SEL_FILHOS_FC`, `CLI_SEL_FILHOS_AUX_WK`) | explosão de estrutura; por baixo chama **`FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM`** (função nativa do ERP, 1 nível)                                                                    | `_montar_estrutura_via_ep` ([oracle_server.py:530](../oracle_server.py#L530)) → posição-estrutura, posição-itens, plano-alvo | recursão em Python chamando a função FOCCO3I direto num `SELECT ... FROM TABLE(...)`                                                               | alta                |
| —   | sinônimos `TORDENS`, `TDEMANDAS`, `TPREV_VENDAS`                                       | tabelas FOCCO3I sem prefixo dentro de `MAZ_PLANEJAMENTO_PRODUCAO_VW_CTE`                                                                                                              | [oracle_server.py:429-499](../oracle_server.py#L429-L499)                                                                    | prefixar `FOCCO3I.`                                                                                                                                | trivial             |

Não usado e fica de fora: `CLI_MONTA_FILHOS_PDV_COM_PR` (só no ramo `posicao=1` do perfil, que o
front nunca pede), `CLI_PED_COTACAO_FC`, `OTM_SPLIT`, `CLI_RET_PLANEJADOR_FC` (só serve ao filtro de
planejador, sempre `'0'` = todos) — nenhuma coluna que o app lê depende deles.

## Implementação, por fase (da menor para a maior dificuldade)

Antes de começar: `SNAPSHOT_PHASE=before pytest tests -q` (ver CLAUDE.md, seção Testes).

### Fase 1 — Views e sinônimos (itens 1–4 + prefixos) — **CONCLUÍDA em 2026-09-29**

Feita como descrito abaixo (`montar_ctes` + `_CTES_VIEWS` em `oracle_server.py`). Motivo que
antecipou a fase: o `PPCP_MAZI_CONSULTA` não consegue receber `SELECT` nas 4 views (ORA-01720 — o
OTIMIZA lê o FOCCO3I via `SELECT ANY TABLE`/role `DBA`, sem grant option, em 48 tabelas base).
Validação via MCP (`MINUS` nos dois sentidos, CTE × view real): IPDV 333.057, IPDC 194.080, INFS
415.616, CONF 2.345 linhas — 0 diferença. A decisão pendente da CONF ficou com a versão
simplificada (só `TITENS_PLAN_CONF`), idêntica à view hoje. Suíte com o usuário limitado: 34
passed, 1 skipped (Lista de Faltas, externo).

Em `oracle_server.py`:

1. Criar `CLI_IPDV_VW_CTE`, `CLI_IPDC_VW_CTE`, `CLI_INFS_VW_CTE`, `CLI_CONF_ITENS_VW_CTE` (strings no
   mesmo estilo de `CLI_ITENS_VW_CTE`), **só com as colunas que o app lê**:
   - IPDV: `EMPR_ID, ITEMPR_ID, TMASC_ITEM_ID, QTDE_SLDO, DT_ENTREGA_IPDV, NUM_PEDIDO, NUM_ITEM, PDV_SIT_PDV, COD_CLI, DESC_CLI`
   - IPDC: `EMPR_ID, ITEMPR_ID, MASC_ITEM_ID, QTDE_SALDO, DT_PROMETIDA, COD_PEDC, LINHA, COD_FOR, DESC_FOR`
   - INFS: `EMPR_ID, ITEMPR_ID, TMASC_ITEM_ID, QTDE_CORRIGIDA, DT_EMIS, NUM_NF, NUM_ITEM, COD_CLI, DESC_CLI, RECEITA, SIT_NF`
   - CONF: `TMASC_ITEM_ID, MASCARA, CONS_MEDIO, TEMPO_REP, LOTE_MIN, LOTE_MULT, COB_SEG, ESTQ_SEG`
2. Generalizar `with_planejamento_vw()` num resolvedor de CTEs com dependência
   (ex.: `montar_ctes(sql)`: detecta por regex quais nomes a query usa, inclui as dependências —
   planejamento → IPDV/IPDC/INFS → CLI_ITENS_VW — e emite **um único `WITH`** na ordem certa).
   Manter `with_cli_itens_vw`/`with_planejamento_vw` como apelidos para não mexer nos chamadores.
3. Em `MAZ_PLANEJAMENTO_PRODUCAO_VW_CTE`: `tordens` → `FOCCO3I.TORDENS`, `TDEMANDAS` →
   `FOCCO3I.TDEMANDAS`, `TPREV_VENDAS` → `FOCCO3I.TPREV_VENDAS`, `OTIMIZA.CLI_INFS_VW` → `CLI_INFS_VW`
   (CTE).
4. `/api/ppcp/mps` passa a usar a CTE de `CLI_CONF_ITENS_VW`.

Decisão a validar na Fase 1 (CONF): a view original faz INNER JOIN com as 8 tabelas `*_CONF`; uma
máscara sem linha em alguma delas some da view e o MPS cai no valor do item-capa. Comparar a CTE
simplificada (só `TITENS_PLAN_CONF`) com a view real; se diferir, incluir os INNER JOINs (exige grant
de SELECT nas tabelas `TITENS_ESTQ_CONF`, `TITENS_SUP_CONF`, `TITENS_ENG_CONF`, `TITENS_COM_CONF`,
`TITENS_CTAB_CONF`, `TITENS_CUSTOS_CONF`).

### Fase 2 — Saldo de estoque (item 5)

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

### Fase 3 — Situação da demanda (item 6)

Só o ramo "por demanda" é usado. Portar para Python no endpoint da ~linha 1160:

1. Buscar as demandas da ordem como hoje, sem a função.
2. Em lote: saldo disponível (CTE da Fase 2, `disponivel=1`) por `(item, máscara)` e
   `SUM(QTDE_PENDENTE)`/`MAX(ID)` de `FOCCO3I.TORDENS` abertas por `(ITPL_ID, TMASC_ITEM_ID)`.
3. Regra (idêntica ao PL/SQL): saldo ≥ pendente → 1; senão falta = pendente − saldo; OFs abertas <
   falta → 3; senão → `MAX(ID)` da OF; se > 3, trocar pelo `−ID` do último `TORDENS_ROT` com
   `FINAL=1` (por `SEQ DESC`), se houver. `TP_ITEM` do filtro = o da própria demanda.
4. A formatação da `MENSAGEM` (SQL atual) passa a ser feita sobre esse valor calculado.

### Fase 4 — Perfil do item (item 7)

O front ([relatorios.js:353](../public/js/janelas/relatorios.js#L353)) nunca manda `posicao`, então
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

### Fase 5 — Estrutura (item 8)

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
3. Os chamadores ([oracle_server.py:1412](../oracle_server.py#L1412), [:3278](../oracle_server.py#L3278))
   não mudam; some a restrição "a GTT é truncada a cada chamada".
4. Custo: 1 ida ao banco por nó distinto. Se ficar lento em estruturas grandes, expandir o nível
   inteiro numa query só (`UNION ALL` / `LATERAL` de vários `TABLE(...)`).

**Pontos a confirmar antes de codar a Fase 5:**

- Teste inicial com um pai qualquer de `TCAD_EST_ITE` retornou 0 linhas. Validar com raízes reais
  usadas nos testes (`amostra` do `conftest.py`), comparando com o que `CLI_AUX_EP_PR` gera.
- A função tem `PRAGMA AUTONOMOUS_TRANSACTION` + `COMMIT` e chama `MAN_PLA_MONTA_FILHOS_ITEM`:
  ler o fonte desta última para confirmar que **não grava** em tabela permanente.
- Exige `GRANT EXECUTE ON FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM TO MAZI_APP` (grant, não criação de
  objeto). Se nem isso for aceitável, plano B: voltar à BFS sobre `FOCCO3I.TCAD_EST_ITE` (motor antigo,
  ver `migracao-cli-aux-ep-pr-concluida.md`), aceitando perder a resolução de máscara nos filhos
  configuráveis.

### Fase 6 — Limpeza de permissões e documentação

1. Novo script (ex.: `ajustar_grants_mazi_app_so_focco.sql`), rodado como OTIMIZA/DBA:
   - `REVOKE` de todos os grants em objetos OTIMIZA (seções 4 e 6 do script atual) e
     `DROP SYNONYM MAZI_APP.*` (os 10 sinônimos existentes). Drop de sinônimo remove, não cria.
   - `GRANT SELECT` novos em FOCCO3I: `TMRP_PAR_ITENS`, `TCONFIG_ITENS`, `TVARIAVEIS`
     (+ `TITENS_*_CONF` se a Fase 1 exigir); `GRANT EXECUTE ON FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM`.
2. Atualizar `CLAUDE.md` ("saldo sempre vem de `MAZ_RET_SLD_ESTQ_FC`", seção BOM/`CLI_AUX_EP_PR`),
   a skill `novo-endpoint` e `migracao-cli-aux-ep-pr-concluida.md`.

## Verificação

- Para cada fase, **A/B no banco** via MCP (conectado como OTIMIZA): query antiga × nova com `MINUS`
  nos dois sentidos, deve dar 0 linhas. Exemplos: `CLI_IPDV_VW` real × CTE; `MAZ_RET_SLD_ESTQ_FC`
  × subquery para ~200 itens aleatórios; `CLI_AUX_EP_WK` × adjacência nova para as raízes de teste.
- `SNAPSHOT_PHASE=after pytest tests -q` e comparar `tests/__snapshots__/before` × `after`
  (formato idêntico).
- Critério de pronto: `grep -nE "OTIMIZA\.|CLI_AUX_EP|CLI_PERFIL|CLI_IP[DC][VC]_VW|CLI_INFS_VW|CLI_CONF_ITENS_VW|MAZ_RET_S" oracle_server.py`
  só acha comentários. Depois do REVOKE, suíte inteira verde com o `.env` apontando para `MAZI_APP`.
- Conferir que nada mais grava: `OTIMIZA.OTM_MENSAGEM` sem linha nova depois de abrir o Perfil do Item.
- Sessões Oracle abertas (`v$session`) iguais antes/depois de forçar erros nos endpoints alterados.
