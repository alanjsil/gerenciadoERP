# Correção: OF em aberto do item pai "escondia" falta de componente na Posição de Planejamento por Estrutura

> **Verificado em 2026-09-30:** vale hoje — a regra de netting continua idêntica no código; só a seção “O que NÃO foi alterado” envelheceu em parte (ver nota no final).

**Data:** 15/09/2026
**Arquivo:** `oracle_server.py` (função `_nettar_estrutura`, usada por `/api/ppcp/posicao-estrutura`
e `/api/ppcp/posicao-itens`), repo "Gerenciador MAZI" (`C:\Users\pcp2\Downloads\OC`)

## Problema relatado

No relatório "Posição de Planejamento por Estrutura", explodindo `MAP55/21 DUPLA` (máscara
`220V#INT`) com Quantidade desejada = 8, os componentes `30.010.1492` e `40.010.1059` não
apareciam com nenhum sinal de atenção/falta, mesmo o usuário esperando que aparecessem — a lógica
de que "se eu não tiver o `40.010.1059`, nunca vou produzir a MAP" está correta, e o relatório não
refletia isso.

## Causa raiz

A função `_nettar_estrutura` faz o netting nível a nível (MRP clássico): a necessidade de um item
só é repassada aos componentes dele pela parte que **sobra** depois de descontar a disponibilidade
do próprio item. Essa disponibilidade era calculada como:

```python
disponivel = estoque + of_qtd + oc_qtd
sobra_necessaria = max(0.0, necessidade - disponivel)
```

Ou seja, **OF (ordem de fabricação) em aberto do próprio item era somada a Estoque e OC como se
fossem a mesma coisa** — uma disponibilidade já garantida, que abate a necessidade sem gerar
nenhuma demanda para os componentes.

Isso é uma inconsistência conceitual: Estoque é unidade **pronta** parada no armazém, e OC é
unidade **comprada** que vai chegar pronta — nenhum dos dois exige mais nada para existir. Mas OF é
uma ordem de fabricação **ainda não executada**: a fábrica ainda vai consumir os componentes dela
para produzir essas unidades. Tratar a OF como se already fosse estoque fazia o cálculo concluir
"a necessidade já está coberta, não precisa repassar nada pros filhos" — quando, na verdade, a
única razão de estar "coberta" era uma ordem que **ainda depende exatamente dos componentes que o
relatório deveria estar checando**.

### Exemplo real (dados de produção, 15/09/2026)

Explosão de `MAP55/21 DUPLA`, máscara `220V#INT` (`tmasc_item_id` 2905), quantidade desejada 8:

| Item                  | Necessidade | Estoque | OF  | OC  | Saldo (antes e depois) |
| --------------------- | ----------- | ------- | --- | --- | ---------------------- |
| MAP55/21 DUPLA (raiz) | 8           | 3       | 5   | 0   | 0                      |

Com a fórmula antiga, `disponivel = 3+5+0 = 8`, `sobra_necessaria = max(0, 8-8) = 0` → **zero**
necessidade repassada para os componentes (`30.010.1492`, LLC 1, e `40.010.1059`, LLC 2, filho
dele) — ambos apareciam com Necessidade 0 e, portanto, sem nenhum destaque, independente do
estoque real deles.

Com a correção, `necessidade_producao = max(0, 8 - estoque(3) - oc(0)) = 5` (as 5 unidades que a
OF aberta ainda vai ter que fabricar) — essas 5 unidades (multiplicadas pela quantidade por unidade
de cada nível da estrutura) agora são repassadas para `30.010.1492` e, na sequência, para
`40.010.1059`. Se esses itens não tiverem estoque/OF/OC suficiente para essa quantidade, passam a
aparecer corretamente em "Atenção" (🟡) ou "Crítico" (falta real).

## Correção aplicada

Em `_nettar_estrutura`:

- O **saldo exibido para o próprio item** (usado para decidir se ele mesmo precisa de uma nova
  ordem, e para colorir a linha dele de vermelho/amarelo) continua `estoque + of + oc -
necessidade`, sem mudança — uma OF aberta continua sendo motivo válido para não abrir uma NOVA
  ordem do próprio item.
- A **quantidade repassada aos filhos** passou a ser `max(0, necessidade - estoque - oc_qtd)` —
  **nunca subtraindo `of_qtd`** — porque toda unidade que depende de fabricação (seja via a OF que
  já existe, seja via uma ordem nova que teria que ser aberta) ainda depende dos componentes dela.
- Comentários de `_nettar_estrutura` e do endpoint `/api/ppcp/posicao-estrutura` atualizados para
  deixar essa distinção explícita (Estoque/OC vs. OF) para quem mexer nisso depois.

Isso afeta as duas rotas que compartilham essa função: `/api/ppcp/posicao-estrutura` (uma raiz) e
`/api/ppcp/posicao-itens` (várias raízes consolidadas).

## O que NÃO foi alterado (fora do escopo desta correção)

- A posição dos componentes (`ESTOQUE`/`OF`/`OC` de cada item da árvore) continua vindo agregada
  entre todas as máscaras do item (`_buscar_posicao_agregada`) e **não** considera demanda já
  existente do tipo `DEM` (demanda de componente gerada por outra ordem já aberta, ver
  `MAZ_PLANEJAMENTO_PRODUCAO_VW` no `CLAUDE.md`). Ou seja, este relatório continua sendo uma
  simulação "quanto mais preciso considerando o que eu quero produzir agora", não uma leitura de
  toda demanda de componente já registrada no ERP para outras ordens. Se no futuro for necessário
  cruzar com `DEM`, é uma mudança separada.
- O tipo do item (`Fabricado`/`Comprado`) não muda o cálculo diretamente — ele só influencia
  indiretamente porque um item Comprado tipicamente não tem filhos em `TCAD_EST_ITE`, então a
  propagação naturalmente para nele.

## Nota da verificação (2026-09-30)

Conferido em [`../oracle_server.py`](../oracle_server.py):

- `_nettar_estrutura` (~linha 741) continua com exatamente a distinção desta correção:
  `disponivel = estoque + of_qtd + oc_qtd` alimenta só o `saldo_por_no[no] = disponivel -
necessidade` (~linhas 756-757), enquanto o que desce para os filhos é
  `necessidade_producao = max(0.0, necessidade - estoque - oc_qtd)` (~linha 758) — **sem** subtrair
  `of_qtd`. Correção presente e íntegra.
- O fallback para nó fora da ordem topológica (ciclo real, ~linhas 765-769) também usa
  `estoque + of_qtd + oc_qtd - necessidade` só para o SALDO exibido, coerente com a regra.
- O comentário explicativo continua nos dois lugares: no corpo de `_nettar_estrutura` e no cabeçalho
  de `/api/ppcp/posicao-estrutura` (~linhas 1350-1356).
- Mudança de chave (não de regra): desde a migração de 17/09/2026 (ver
  [`migracao-cli-aux-ep-pr-concluida.md`](migracao-cli-aux-ep-pr-concluida.md)) a função é chaveada
  por **nó** `(item_id, tmasc_item_id)`, não mais por `item_id`/código.
- **Divergência (escopo, não regra)** na primeira bala de "O que NÃO foi alterado": a posição de um
  componente **configurável** já **não** é mais a agregada de todas as máscaras. Hoje qualquer nó com
  `TMASC_ITEM_ID` resolvido pela procedure usa a posição da própria máscara
  (`_buscar_posicoes_e_mascaras_por_par`, ~linha 699) e `_buscar_posicao_agregada` (~linha 794)
  atende só os nós sem máscara. O resto da bala continua correto: `DEM` **continua** não sendo
  considerado — as consultas de posição só somam `tipo = 'ORD'` (OF) e `tipo = 'PDC'` (OC).
