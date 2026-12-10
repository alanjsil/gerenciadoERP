# Migração concluída: motor de explosão de estrutura agora usa `CLI_AUX_EP_PR`/`CLI_AUX_EP_WK`

Registro da troca do motor de explosão de estrutura (BOM) dos relatórios de posição — de uma BFS em Python
sobre `FOCCO3I.TCAD_EST_ITE` para a procedure `OTIMIZA.CLI_AUX_EP_PR` do ERP —, da identidade de nó
`(item_id, tmasc_item_id)` que veio com ela, da validação ao vivo e da investigação dos parâmetros fixos.

**Última revisão:** 2026-12-09 — `_montar_estrutura_via_ep`, `_nettar_estrutura` e as rotas de posição conferidas em `backend/main.py` (sem mudança de comportamento); caminhos/links atualizados, nota do `xfail` do Extrato corrigida e comentários do código que citam o nome antigo deste documento anotados.

## Índice

- [O que mudou](#o-que-mudou)
- [Identidade do nó: `(item_id, tmasc_item_id)`](#identidade-do-nó-item_id-tmasc_item_id)
- [Validação ao vivo (pós-migração, servidor reiniciado)](#validação-ao-vivo-pós-migração-servidor-reiniciado)
- [O que NÃO mudou](#o-que-não-mudou)
- [Limpeza pós-migração](#limpeza-pós-migração)
- [Pontos em aberto (não bloqueiam a migração, mas vale acompanhar)](#pontos-em-aberto-não-bloqueiam-a-migração-mas-vale-acompanhar)
- [Nota da verificação (2026-09-30)](#nota-da-verificação-2026-09-30)
- [Investigação do item 3.4 (2026-10-02)](#investigação-do-item-34-2026-10-02)

> **Verificado em 2026-09-30:** vale hoje — a migração está no código e íntegra (procedure, GTT e identidade de nó conferidas, inclusive contra o banco). Uma imprecisão de redação na seção “Exibição” e um consumidor novo estão anotados no final.

**Data:** 17/09/2026
**Status:** implementado, validado ao vivo, endpoint de diagnóstico removido
**Arquivo afetado:** [`backend/main.py`](../backend/main.py) (`_montar_estrutura_via_ep`, `_nettar_estrutura`,
`/api/ppcp/posicao-estrutura`, `/api/ppcp/posicao-itens`), repo "Gerenciador MAZI". (Histórico, 2026-10-27:
até então esse código morava em `oracle_server.py`; a divisão em `oracle_server.py` — infraestrutura — e
`main.py` — rotas e consultas — levou tudo isso para `main.py`, que desde 2026-12-07 fica em `backend/`. Números de linha deste documento foram
trocados por nome de função/região `#region`.)

Este documento substitui, na prática, a causa raiz comum descrita em duas correções anteriores:

- a correção de vínculo vencido e de vínculo fantasma na explosão de estrutura
- a separação de máscara na raiz de `/api/ppcp/posicao-itens` (continua valendo e foi generalizada — ver abaixo)

(o resumo dessas correções e das regras que ficaram está em [licoes-auditorias-e-correcoes.md](licoes-auditorias-e-correcoes.md))

e conclui o plano que havia sido proposto (o documento de plano foi removido depois de
implementado — este documento é o registro final).

## O que mudou

O motor de explosão de estrutura deixou de fazer BFS nível-a-nível na mão em cima de
`FOCCO3I.TCAD_EST_ITE` (`_montar_adjacencia_estrutura`, removida) e passou a chamar a mesma
procedure que o próprio ERP usa no relatório nativo "Consulta Estrutura de Produtos"
(`cli/eng/consulta_ep.mkq`):

```sql
OTIMIZA.CLI_AUX_EP_PR(V_ITEMPR_ID, V_MASC_ID, SYSDATE, 'ITENS_ESTR', 1)
```

que povoa a Global Temporary Table `OTIMIZA.CLI_AUX_EP_WK` com a estrutura já explodida a partir da
raiz e máscara escolhidas — nova função `_montar_estrutura_via_ep`.

Isso resolve, na fonte, os três problemas que antes precisavam de correção manual um a um:

1. **Vínculo vencido (`DT_FIM` no passado):** a procedure já filtra sozinha — não aparece mais em
   `CLI_AUX_EP_WK`, sem precisar repetir a condição no SQL.
2. **Vínculo "Fantasma":** vem pronto em `IND_FANTASMA`, por VÍNCULO (não por item — confirmado que
   o mesmo item pode ter um vínculo Fantasma sob um pai e normal sob outro). O código que exclui a
   subárvore fantasma do cálculo continua igual, só a fonte do flag mudou.
3. **Máscara (`TMASC_ITEM_ID`) de QUALQUER componente configurável na árvore, não só da raiz** —
   este era o problema novo que motivou a investigação (`30.010.3264` dentro de `DEHM32T`, que tem
   variação 500MM/600MM). `TCAD_EST_ITE` sozinho não tem como saber isso (o vínculo referencia o
   item base, não a máscara), mas a procedure resolve em cascata: cada nó da árvore devolvido por
   `CLI_AUX_EP_WK` já vem com o `TMASC_ITEM_ID` certo pra aquele caminho específico.

## Identidade do nó: `(item_id, tmasc_item_id)`

A mudança estrutural mais importante: em vez de identificar um item da árvore só pelo `item_id`,
todo o motor (adjacência, netting, posição, consolidação) agora trata cada nó como a dupla
`(item_id, tmasc_item_id)`. Isso generaliza, para QUALQUER nível da árvore, a mesma separação por
máscara que antes só existia pra raiz (ver [licoes-auditorias-e-correcoes.md](licoes-auditorias-e-correcoes.md#4-planejamento-mrp-regras-de-netting-e-de-máscara), seção 4):

- **Explosão/adjacência:** `_montar_estrutura_via_ep` monta `adjacencia[(item_id_pai, masc_pai)] =
[((item_id_filho, masc_filho), cod, qtde), ...]` lendo `NULLIF(TMASC_ITEM_ID, 0)` de cada linha de
  `CLI_AUX_EP_WK` (normalizado pra `None` quando o item não é configurável).
- **Netting:** `_nettar_estrutura` recebe e devolve dicionários chaveados por nó, não por
  `item_id`/código — a posição (estoque/OF/OC) é buscada diretamente pelo nó certo, sem a
  indireção antiga por `item_id_para_cod`/`pos_por_codigo` que causava o bug de sobrescrita.
- **Exibição:** ao consolidar por código pra exibição (regra de negócio inalterada: componentes
  compartilhados aparecem numa linha só, com necessidade somada), a posição agora é a SOMA de
  `pos_por_no` de todo nó distinto que compartilha aquele código — generalizando pra qualquer nível
  da árvore o mesmo "somar em vez de sobrescrever" que já tinha sido corrigido só pra raiz.

## Validação ao vivo (pós-migração, servidor reiniciado)

Refeitos os mesmos três casos de teste dos fixes anteriores, direto contra o servidor rodando:

- **`MAP55/21 DUPLA` (máscara 220V#INT, id 2905) via `/api/ppcp/posicao-estrutura`:** 194 linhas
  no resultado final, 224 linhas cruas em `CLI_AUX_EP_WK`. `30.010.2518` (vínculo vencido) ausente
  tanto do resultado quanto da tabela crua — confirma que a procedure já filtra na fonte.
  `30.010.1816` presente na tabela crua como filho de `40.020.1955`, com `IND_FANTASMA=1`, e
  corretamente ausente do resultado final (não tem outro caminho não-fantasma até ele nesta árvore
  específica).
- **`DEHM32T` pedido duas vezes (máscara 500MM id 5034 e 600MM id 5035) via
  `/api/ppcp/posicao-itens`:** as duas máscaras aparecem como duas linhas de raiz separadas, cada
  uma com estoque/OF/OC próprios (500MM: estoque 5, OF 10 → necessidade de produção 5; 600MM:
  estoque 11, OF 10 → necessidade de produção 0), confirmando que a generalização por
  `(item_id, tmasc_item_id)` manteve o comportamento do fix de separação de raiz. A necessidade que
  desce pros componentes (`30.010.1392`, `30.010.3264`, etc.) é 5 — exatamente a soma das duas
  necessidades de produção (5 + 0), como esperado.
- **Cascata de máscara do `30.010.3264` dentro de `DEHM32T`:** confirmado nos dados crus de
  `CLI_AUX_EP_WK` que, pedindo a raiz na máscara 500MM (id 5034), o componente volta com
  `TMASC_ITEM_ID=5053` (variante 500MM dele); pedindo a raiz na máscara 600MM (id 5035), volta com
  `TMASC_ITEM_ID=5050` (variante 600MM). Como o motor usa `(item_id, tmasc_item_id)` como chave de
  nó por construção, cada ocorrência do `30.010.3264` em `/api/ppcp/posicao-itens` já fica
  automaticamente associada à posição da máscara certa — sem precisar de nenhum código adicional
  além da mudança de identidade do nó.

## O que NÃO mudou

- Parâmetros e formato de resposta de `/api/ppcp/posicao-estrutura` e `/api/ppcp/posicao-itens`
  continuam idênticos — só a fonte dos dados por baixo mudou.
- `estrutura_listar` (janela "Estrutura" do frontend) continua lendo `TCAD_EST_ITE` diretamente,
  de propósito — o objetivo dela é mostrar vínculos fantasma pra referência do usuário, diferente
  do cálculo de netting.
- A regra de negócio de consolidação por código pra componentes (LLC1+) não muda: eles continuam
  aparecendo numa linha só por código no relatório, mesmo quando alcançados por mais de um
  caminho/máscara — só a base de cálculo da posição consolidada ficou mais precisa (soma por nó
  real, não mais uma agregação genérica única).

## Limpeza pós-migração

- Endpoint temporário de diagnóstico `/api/debug/consulta-ep` (usado só durante a investigação)
  **removido** (do `oracle_server.py` da época; hoje `main.py`, onde não existe) após a validação acima.

## Pontos em aberto (não bloqueiam a migração, mas vale acompanhar)

- **Semântica de `QUANTIDADE`:** os testes confirmam que é a quantidade por unidade do PAI
  IMEDIATO (igual `TCAD_EST_ITE.QTDE`), consistente com a multiplicação em cascata que o Python já
  fazia — nenhuma mudança necessária na lógica de explosão além da troca de fonte dos vínculos.
- **`TP_QTDE=1` / `P_TIPO='ITENS_ESTR'`:** investigado em 2026-10-02 (ver "Investigação do item 3.4"
  abaixo). Os valores fixos estão corretos; não há ação.
- O comentário do relatório do ERP sobre "SEM CONSIDERAR REGRA DE VALIDAÇÃO" **não é investigável
  por leitura de código** (a procedure do ERP é wrapped). Não apareceu nenhuma discrepância nos
  testes feitos (vencido e fantasma continuam corretos); se surgir algum caso estranho de
  estrutura, comparar primeiro com o relatório nativo, começando por itens com perda/fórmula.

## Nota da verificação (2026-09-30)

(Histórico, 2026-09-30 — referências a `oracle_server.py` e números de linha abaixo eram do arquivo
da época; a seção foi ajustada em 2026-10-29 para citar `main.py` e funções.) Conferido em
[`../backend/main.py`](../backend/main.py) (então `oracle_server.py`), em
[`../tests/test_endpoints.py`](../tests/test_endpoints.py) e contra o banco (MCP `oracle-local`,
somente leitura):

- **`_montar_estrutura_via_ep` (região "Helpers de explosão de estrutura (BOM)" do `main.py`):** presente e inalterado na essência — executa
  `BEGIN CLI_AUX_EP_PR(:v_itempr_id, :v_masc_id, SYSDATE, 'ITENS_ESTR', 1); END;` e em seguida lê
  `CLI_AUX_EP_WK` (join em `FOCCO3I.TITENS_EMPR`/`FOCCO3I.TITENS` para resolver `ITEM_ID`/`COD_ITEM`),
  com `NULLIF(w.TMASC_ITEM_ID, 0)` e `w.IND_FANTASMA`. Cada nó é a dupla `(item_id, tmasc_item_id)`,
  e a adjacência é montada por par pai->filho de `ID`/`ID_PAI` da GTT.
- **Truncagem da GTT confirmada no banco (não só no comentário):** o fonte de
  `OTIMIZA.CLI_AUX_EP_PR` começa com `execute immediate 'truncate table CLI_AUX_EP_WK';` e
  `execute immediate 'truncate table CLI_SEL_FILHOS_AUX_WK';`, e popula via
  `CLI_SEL_FILHOS_FC(V_ITEMPR_ID, V_MASC_ID, TP_QTDE, 'S', V_DATA)`. `CLI_AUX_EP_WK` é Global
  Temporary Table (`ALL_OBJECTS.TEMPORARY = 'Y'`) e a procedure está `VALID`. Logo a restrição
  "**uma raiz por chamada, lida antes da próxima**" continua real — está documentada no código em
  `ppcp_posicao_itens` (e, na época, também em `plano_alvo_dados`, removida em 2026-10-09).
- **Consumidor novo, posterior a este documento (histórico — removido em 2026-10-09 junto com a janela
  Plano-Alvo; hoje só `ppcp_posicao_estrutura` e `ppcp_posicao_itens` chamam o helper):**
  `/api/plano-alvo/dados` (`plano_alvo_dados`) também usava `_montar_estrutura_via_ep` + `_ordem_topologica_estrutura`, mas **sem**
  netting (a árvore de cada raiz é devolvida intacta e o netting acontece no frontend, contra o
  IndexedDB). Ele não mesclava as árvores entre raízes, ao contrário de `ppcp_posicao_itens`.
- **Imprecisão de redação na seção "Identidade do nó", bala "Exibição":** o texto fala em
  "consolidar por código"; o código de `ppcp_posicao_itens` consolida por **`(COD_ITEM,
TMASC_ITEM_ID)`** (bloco de consolidação de `ppcp_posicao_itens`) e soma `pos_por_no` dos nós daquele par.
  Consolidação por código puro só acontece de fato para componente não configurável (todo nó dele tem
  `tmasc_item_id = None`). `/api/ppcp/posicao-estrutura` não consolida — continua uma linha por
  ocorrência na árvore.
- **Testes:** `tests/test_endpoints.py` não tem **nenhuma** marcação `pytest.mark`/`xfail` (reconferido em
  2026-10-29) — `test_ppcp_posicao_estrutura` e `test_ppcp_posicao_itens` são testes normais, como o
  [`CLAUDE.md`](../CLAUDE.md) afirma; `test_plano_alvo_dados` foi removido com o Plano-Alvo. (Em 2026-10-29 o único `xfail`
  da suíte era o do Extrato de Item, em `tests/test_extrato_item.py`, sem relação com a estrutura; ele saiu em
  2026-12-02 com a correção do bug, e em 2026-12-09 nenhum arquivo de `tests/` usa `xfail`.) Suíte não
  executada nesta auditoria: ela bate no Oracle ao vivo.
- **`TP_QTDE` / `P_TIPO`:** ver a seção seguinte (investigados em 2026-10-02).
- **Referência obsoleta ainda dentro do código** (não alterada nesta auditoria; reconferida em
  2026-10-29): um comentário em `ppcp_posicao_estrutura` (`main.py`) aponta para
  `claude/plano-migracao-cli-aux-ep-pr.md`, que foi removido — este documento é o substituto, hoje em
  `Claude outputs/`. (Eram duas ocorrências em `oracle_server.py`; só uma sobrou no `main.py`.)
  > **Resolvido (2026-12-09):** os comentários de `ppcp_posicao_estrutura` e de `estrutura_listar` em
  > `backend/main.py` agora apontam para `Claude outputs/feat-migracao-cli-aux-ep-pr-concluida.md`.

## Investigação do item 3.4 (2026-10-02)

Feita lendo `ALL_SOURCE` via MCP `oracle` (somente leitura). Conclusão: **os valores fixos estão
corretos e não há ação de código.**

- **`TP_QTDE` escolhe a coluna de quantidade:** em `OTIMIZA.CLI_AUX_EP_PR`,
  `decode(TP_QTDE, 1, D.QTDE_CORRIGIDA, D.QTDE)`. Com `1` a árvore usa `QTDE_CORRIGIDA` (já com a
  perda cadastrada); com outro valor, a `QTDE` crua. Para MRP o `1` é o desejado.
- **Armadilha:** o mesmo parâmetro também vira a quantidade do item raiz e o `p_qtde_pai` de
  `CLI_SEL_FILHOS_FC` (multiplicador da explosão). Com `1` é neutro; qualquer outro valor escalaria
  a árvore _e_ trocaria a coluna ao mesmo tempo. Não usar `TP_QTDE` para escalar a raiz.
- **`P_TIPO`:** só `'ITENS_ESTR'` faz algo. Qualquer outro valor trunca as GTTs, não popula nada e
  dá `commit` — a rota receberia árvore vazia sem erro.
- **"Regra de validação":** `FOCCO3I.MAN_PLA_SELECIONA_FILHOS_ITEM` só delega (tipo `'P'` = produção,
  `'A'` = alternativa) para `FOCCO3I.MAN_PLA_MONTA_FILHOS_ITEM`, que está **wrapped**. A regra só
  pode ser avaliada por comportamento, comparando com o relatório nativo.
- **Dimensão do risco:** dos 18.997 vínculos vigentes de `TCAD_EST_ITE`, só 21 (0,11%) têm
  `QTDE_CORRIGIDA ≠ QTDE` (os mesmos com `PERC_PERDA > 0`; razão máxima 1,71); 151 têm
  `DES_FORMULA*` e 1 tem `FORM_PERDA`. Qualquer efeito da validação ficaria nesse conjunto.
- **Não verificado:** comparação da explosão do app com o relatório nativo para itens com perda
  (a procedure escreve em GTT, e o MCP é somente leitura).
