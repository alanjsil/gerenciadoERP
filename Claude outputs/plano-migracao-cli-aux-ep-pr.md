# Plano: migrar o motor de explosão de estrutura para `CLI_AUX_EP_PR`/`CLI_AUX_EP_WK`

**Data:** 17/09/2026
**Status:** proposta, ainda não implementada
**Arquivo afetado (proposto):** `oracle_server.py` (`_montar_adjacencia_estrutura`, `_nettar_estrutura`,
`/api/ppcp/posicao-estrutura`, `/api/ppcp/posicao-itens`), repo "Gerenciador MAZI"

## Contexto

Nas últimas semanas corrigimos, um a um, três problemas na explosão de estrutura feita à mão em
cima de `FOCCO3I.TCAD_EST_ITE`:

1. Vínculo pai/filho vencido (`DT_FIM` no passado) ainda sendo considerado —
   `claude/correcao-estrutura-ignora-vinculo-vencido.md`.
2. Vínculo "Fantasma" (`TP_ESTRUTURA = 'Fant'`) gerando demanda indevida —
   `claude/correcao-estrutura-exclui-vinculo-fantasma.md`.
3. Máscara (`TMASC_ITEM_ID`) de uma raiz configurável sendo perdida quando a mesma raiz é pedida em
   mais de uma máscara — `claude/correcao-posicao-itens-mascaras-raiz-mescladas.md`.

Ao investigar um quarto caso (o componente `30.010.3264`, dentro de `DEHM32T`, que também é
configurável e cuja máscara certa depende de qual máscara da raiz foi escolhida), ficou claro que
`TCAD_EST_ITE` **não tem como saber** qual máscara de um componente cada vínculo específico usa — o
vínculo referencia o item base (`TITENS.ID`), não a máscara. Isso é uma limitação estrutural do
BOM cru, não um bug pontual: não dá pra corrigir só com mais uma condição de `WHERE`.

## O que foi descoberto

Existe um relatório oficial do próprio ERP para isso: `cli/eng/consulta_ep.mkq`
("Consulta Estrutura de Produtos"). Ele não recalcula a estrutura na mão — chama uma procedure:

```sql
OTIMIZA.CLI_AUX_EP_PR(V_ITEMPR_ID number, V_MASC_ID number, V_DATA date, P_TIPO varchar2, TP_QTDE number)
```

que povoa uma tabela de trabalho `OTIMIZA.CLI_AUX_EP_WK` com a estrutura já explodida a partir da
raiz e máscara escolhidas. Colunas relevantes: `ID`, `ID_PAI`, `LLC`, `ITEMPR_ID`,
`ITEMPR_ID_PAI`, `TMASC_ITEM_ID`, `TMASC_ITEM_ID_PAI`, `TP_ITEM` (C/F), `QUANTIDADE`,
`IND_FANTASMA` (0/1), `TCAD_EST_ITE_ID`, `CAMINHO`.

### Validação feita ao vivo (via endpoint de diagnóstico temporário `/api/debug/consulta-ep`)

Testado direto no servidor rodando, comparando com as telas do ERP e com os itens dos 3 fixes
anteriores:

- **Máscara em cascata (o problema novo):** pedindo `DEHM32T` na raiz com `TMASC_ITEM_ID=5034`
  (500MM), o componente `30.010.3264` volta com `TMASC_ITEM_ID=5053` (a variante 500MM dele).
  Pedindo a raiz com `TMASC_ITEM_ID=5035` (600MM), o mesmo componente volta com `TMASC_ITEM_ID=5050`
  (a variante 600MM). Bate exatamente com a tela "Consulta Estrutura de Produtos" do ERP pros
  dois casos. **A procedure resolve isso, coisa que `TCAD_EST_ITE` sozinho não consegue.**
- **Vínculo vencido (fix #2):** pedindo a estrutura de `MAP55/21 DUPLA` (máscara 220V#INT), o item
  `30.010.2518` (vínculo com `DT_FIM` no passado) **não aparece** na lista de 224 linhas devolvidas
  pela procedure — ela já filtra vínculo vencido sozinha, sem eu precisar repetir a condição.
- **Fantasma (fix #1... digo, #4):** o vínculo `40.020.1955 → 30.010.1816` volta com
  `IND_FANTASMA=1`. Confirmado que é por VÍNCULO, não por item: os 5 vínculos filhos de
  `40.020.1958` ("KIT CONEXÕES") também vêm cada um com `IND_FANTASMA=1`, mesmo o próprio
  `40.020.1958` não sendo fantasma. A procedure **não remove** a subárvore fantasma da lista — só
  marca a flag; excluir do cálculo continua sendo trabalho nosso (igual já fazemos hoje), só que
  com o dado certo por vínculo em vez de depender de um JOIN nosso com `TCAD_EST_ITE.TP_ESTRUTURA`.

### Risco de concorrência descartado

`CLI_AUX_EP_WK` é uma Global Temporary Table (`TEMPORARY=Y`, `DURATION=SYS$SESSION`) — cada sessão
Oracle enxerga só os próprios dados nela. Conferido em `oracle_server.py`: `get_connection()` chama
`oracledb.connect(...)` **sem pool**, uma conexão/sessão Oracle nova por requisição, fechada no
`finally` via `_close_db`. Ou seja, não há reaproveitamento de sessão entre requisições — nenhum
risco de uma requisição ver dados que outra deixou na GTT.

## O que ainda falta confirmar antes de migrar de vez

- **Semântica de `QUANTIDADE`:** pelos dados coletados, parece ser a quantidade por unidade do PAI
  IMEDIATO (igual `TCAD_EST_ITE.QTDE`), não uma quantidade já multiplicada em cascata pra 1 unidade
  da raiz — precisa confirmar com mais um caso antes de trocar a multiplicação que já fazemos em
  Python (`_nettar_estrutura`/explosão) por essa coluna direto.
- **Parâmetro `TP_QTDE=1`:** o relatório do ERP sempre chama com esse valor fixo; não sei se existem
  outros valores possíveis nem o que cada um significa (só temos esse exemplo de uso).
- **`P_TIPO='ITENS_ESTR'`:** idem — só vimos esse valor sendo usado; pode haver outros modos da
  mesma procedure que a gente não precisa, mas não custa confirmar que não estamos usando errado.
- O comentário do próprio relatório do ERP diz *"SEM CONSIDERAR REGRA DE VALIDAÇÃO"* — não sabemos
  ainda a que regra isso se refere (aparenta ser algo de roteiro/`TROT_CONF_VAR`, não de
  `DT_FIM`/Fantasma, já que essas duas continuam funcionando certinho nos testes acima) — vale
  investigar rapidamente antes de confiar 100% que nenhuma outra regra de validade de estrutura
  está sendo pulada.

## Plano de migração proposto (em etapas, cada uma testável isoladamente)

1. **Trocar o motor de explosão** (`_montar_adjacencia_estrutura`) para, em vez de fazer BFS nível a
   nível em `TCAD_EST_ITE`, resolver `ITEM_ID → ITEMPR_ID` da raiz, chamar
   `CLI_AUX_EP_PR(itempr_id, tmasc_item_id, SYSDATE, 'ITENS_ESTR', 1)` e ler `CLI_AUX_EP_WK`
   inteira de uma vez (uma única chamada, em vez de 1 consulta por nível de profundidade como hoje).
   Monta a mesma estrutura de dados (`adjacencia`, `item_id_para_cod`) que o resto do código já
   espera, mas agora cada nó carrega também o `TMASC_ITEM_ID` resolvido pra ele.
2. **Descartar as correções manuais que a procedure já cobre**: filtro de `DT_FIM` e junção com
   `TP_ESTRUTURA` deixam de ser necessários nessa consulta (a procedure já filtra vencido e já
   informa fantasma via `IND_FANTASMA`) — mas o CÓDIGO que exclui a subárvore fantasma do cálculo
   continua igual, só trocando a fonte do flag.
3. **Propagar a máscara por nível na busca de posição**: hoje `_buscar_posicao_mascara` só é
   chamada pra raiz. Com `TMASC_ITEM_ID` disponível em cada nó vindo da `CLI_AUX_EP_WK`, todo
   componente configurável (não só a raiz) passa a usar a posição da máscara certa, resolvendo o
   caso do `30.010.3264`.
4. **Atualizar `/api/ppcp/posicao-estrutura` e `/api/ppcp/posicao-itens`** pra usar o novo motor,
   mantendo a interface (parâmetros e formato de resposta) idêntica — só troca o que acontece por
   baixo.
5. **Validar lado a lado**: rodar os mesmos casos de teste que já usamos nos 4 fixes anteriores
   (`MAP55/21 DUPLA`, `DEHM32T` com as duas máscaras, etc.) e comparar resultado antes/depois —
   qualquer diferença tem que ter explicação (idealmente só "ficou mais certo", nunca uma surpresa
   nova).
6. **Remover o endpoint de diagnóstico** `/api/debug/consulta-ep` (usado só pra essa investigação).
7. Depois de estabilizado, documentar a migração com um `.md` novo explicando a arquitetura final
   (substituindo, na prática, boa parte do que os 3 primeiros `.md` de correção descrevem, já que a
   causa raiz comum passa a estar resolvida na fonte).

## Risco geral da migração

É uma troca de motor, não um ajuste pontual — mexe no coração do cálculo usado por dois endpoints
importantes. Por isso a proposta é migrar com o parâmetro/formato de resposta idênticos e validar
com os mesmos cenários já conhecidos antes de considerar concluído, em vez de reescrever tudo de
uma vez sem comparação.
