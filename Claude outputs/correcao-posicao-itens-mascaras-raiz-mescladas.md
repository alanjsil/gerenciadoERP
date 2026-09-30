# Correção: `/api/ppcp/posicao-itens` mesclava a posição de raízes pedidas em mais de uma máscara

> **Verificado em 2026-09-30:** histórico — o COMPORTAMENTO (uma linha por máscara pedida na raiz) continua valendo, mas o MECANISMO descrito aqui foi substituído pela migração para `CLI_AUX_EP_PR` ([`migracao-cli-aux-ep-pr-concluida.md`](migracao-cli-aux-ep-pr-concluida.md)); duas afirmações do documento divergiram do código — ver nota no final.

**Data:** 17/09/2026
**Arquivo:** `oracle_server.py` (`_nettar_estrutura` e `ppcp_posicao_itens`, endpoint
`/api/ppcp/posicao-itens`), repo "Gerenciador MAZI" (`C:\Users\pcp2\Downloads\OC`)

## Problema relatado

Ao montar um cenário com vários itens em `/api/ppcp/posicao-itens` incluindo o **mesmo código**
pedido com **máscaras diferentes** (ex.: `DEHM32T` x10 na máscara 500MM e `DEHM32T` x10 na máscara
600MM), só aparecia **uma linha** de `DEHM32T` no resultado, com estoque/OF/OC de apenas uma das
duas máscaras — a posição da outra sumia.

## Causa raiz

O endpoint consolida o relatório "por código" (uma linha só por `COD_ITEM`, mesmo que o item
apareça em mais de um lugar) — isso é proposital pros **componentes** da estrutura ("um parafuso
usado tanto em A quanto em B aparece uma vez só, com a necessidade somada"). O problema é que essa
mesma lógica de consolidação por código estava sendo aplicada também às **raízes** do cálculo (os
itens que o próprio usuário digitou e escolheu a quantidade/máscara).

Quando a mesma raiz aparecia duas vezes com máscaras diferentes, o código calculava a posição
específica de cada máscara (`_buscar_posicao_mascara`) mas **sobrescrevia** o resultado no mesmo
dicionário, indexado só pelo código:

```python
pos_por_codigo[r["cod"]] = (estoque_r, of_r, oc_r)      # sobrescreve, nao acumula
mascara_por_cod[r["cod"]] = mascara_label                # idem
```

A necessidade (quantidade) das duas máscaras era somada corretamente (20 = 10+10), mas ao nettar
essa necessidade total contra a posição, só a posição da **última** máscara processada sobrevivia
— a da outra simplesmente desaparecia, e a máscara exibida na linha também ficava errada (mostrava
só uma das duas).

## Correção aplicada

Cada raiz configurável pedida com máscara específica passou a ser tratada como uma **instância
própria** — chave `(item_id, TMASC_ITEM_ID)` — com posição (estoque/OF/OC) e necessidade nettadas
**individualmente**, cada uma contra a posição da sua própria máscara. O resultado é uma **linha
separada por máscara pedida** para a mesma raiz, cada uma com sua necessidade, estoque, OF, OC e
saldo corretos.

A "produção necessária" de cada instância (o que sobra depois de nettar aquela máscara específica)
é somada de volta por `item_id` e usada para alimentar a propagação de demanda pros componentes
(LLC1 em diante) — que **continuam consolidados por código**, sem separar por máscara, pelo motivo
abaixo.

Para isso, `_nettar_estrutura` ganhou um parâmetro opcional `necessidade_producao_ja_calculada`:
quando um `item_id` está nesse dicionário, a função usa o valor já calculado como o que desce pros
filhos, em vez de nettar de novo contra uma posição agregada/genérica (que não representa
corretamente nenhuma das máscaras específicas pedidas). Sem esse parâmetro (uso em
`/api/ppcp/posicao-estrutura`, item único), o comportamento continua exatamente igual a antes.

## Por que os componentes (LLC1+) continuam consolidados por código, sem separar por máscara

Essa foi uma dúvida importante levantada durante a análise: se um componente dentro da estrutura
(ex.: LLC1) também for, ele mesmo, um item configurável (com várias máscaras), por que não separar
a demanda dele por máscara também?

Resposta: o vínculo pai/filho em `FOCCO3I.TCAD_EST_ITE` referencia o **item base**
(`TITENS.ID`), não uma máscara específica — isso já está documentado no `CLAUDE.md` do projeto
("`PAI_ID`/`FILHO_ID` reference `TITENS.ID`... it is _not_ mask-specific"). Ou seja, a estrutura
não guarda a informação de qual máscara do filho é usada por qual pai. Essa granularidade só existe
no nível da **raiz**, porque é o próprio usuário quem informa o `tmasc_item_id` na consulta. Para
qualquer item abaixo da raiz, a posição continua sendo a agregada de todas as máscaras existentes
dele (`_buscar_posicao_agregada`), exatamente como já era antes desta correção — sem regressão.

## Exemplo de comportamento esperado

Pedindo `DEHM32T` (mask 500MM, qtd 10) + `DEHM32T` (mask 600MM, qtd 20), sendo que ambos usam o
componente "parafuso A":

- `DEHM32T` — linha "500MM", necessidade 10, estoque/OF/OC específicos da máscara 500MM
- `DEHM32T` — linha "600MM", necessidade 20, estoque/OF/OC específicos da máscara 600MM
- `parafuso A` — uma linha só, necessidade 30 (10 da árvore da 500MM + 20 da 600MM), com o estoque
  normal dele (sem separação por máscara)

## O que NÃO foi alterado

- `/api/ppcp/posicao-estrutura` (item único): não usa o novo parâmetro, comportamento idêntico ao
  anterior.
- Posição de qualquer componente abaixo do nível de raiz: continua agregada por código,
  independente de ele próprio ser configurável ou não.

## Nota da verificação (2026-09-30)

Conferido em [`../oracle_server.py`](../oracle_server.py):

**O que continua valendo.** `ppcp_posicao_itens` (~linha 1460) monta `instancias_raiz` chaveado por
`(item_id, tmasc_item_id)` (~linhas 1537-1542) e emite **uma linha por instância de raiz**
(~linhas 1643-1651), cada uma com estoque/OF/OC da sua própria máscara. O sintoma original (duas
máscaras da mesma raiz colapsando numa linha) continua corrigido.

**Divergência 1 — o parâmetro `necessidade_producao_ja_calculada` virou código morto.** Ele continua
na assinatura de `_nettar_estrutura` (~linha 741) e é consultado no corpo (~linhas 747 e 752-753), mas
**nenhum chamador o passa** hoje (nem `/api/ppcp/posicao-itens`, nem `/api/ppcp/posicao-estrutura`,
nem `/api/plano-alvo/dados`). A separação por máscara na raiz deixou de precisar dele: como cada nó
é a dupla `(item_id, tmasc_item_id)`, as duas instâncias da mesma raiz já são nós distintos e o
netting normal as trata separadamente numa única passada. O mecanismo de "pré-calcular a produção da
raiz e injetar no netting" descrito acima, portanto, **não é mais o caminho do código**.

**Divergência 2 — componentes NÃO estão mais consolidados só por código.** A seção "Por que os
componentes (LLC1+) continuam consolidados por código, sem separar por máscara" e a segunda bala de
"O que NÃO foi alterado" ficaram desatualizadas: desde a migração, a consolidação de componente é por
`(COD_ITEM, TMASC_ITEM_ID)` (~linhas 1617-1626), e a posição exibida é a **soma** de `pos_por_no` de
todos os nós daquele par (~linhas 1628-1635). O argumento de que `FOCCO3I.TCAD_EST_ITE` não guarda a
máscara do vínculo continua **correto**, mas deixou de ser a fonte: `OTIMIZA.CLI_AUX_EP_PR` devolve o
`TMASC_ITEM_ID` certo para cada nó em cascata. Continua verdade apenas para componente **não
configurável**: todo nó dele tem `tmasc_item_id = None`, então cai num grupo por código puro.

**Sem mudança.** `/api/ppcp/posicao-estrutura` (item único) continua emitindo uma linha por
ocorrência na árvore, sem consolidar por código.
