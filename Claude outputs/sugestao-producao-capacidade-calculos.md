# Sugestão de Produção e Capacidade — Cálculos e Consultas

Registro de uma análise ad-hoc (consulta SQL rodada à mão + planilhas) para responder "o que devemos produzir, dado o
estoque, a venda dos últimos 3 meses e a capacidade real de produção". É **proposta não implementada**: nada disto
existe como rota ou tela do Gerenciador MAZI.

**Última revisão:** 2026-12-09 — status de "não implementado" reconferido no código (nenhuma rota/tela nova); caminhos
atualizados para `backend/` e `web/`; lista de rotas `/api/ppcp/*` atualizada (`analise-ordens`); citação a pendências encerradas
removida.

## Índice

- [1. Objetivo](#1-objetivo)
- [2. Fontes de dados](#2-fontes-de-dados)
  - [2.1 `MAZ_PLANEJAMENTO_PRODUCAO_VW` — tipos relevantes](#21-maz_planejamento_producao_vw--tipos-relevantes)
- [3. Filtros de escopo (o que entra e o que fica de fora)](#3-filtros-de-escopo-o-que-entra-e-o-que-fica-de-fora)
- [4. Capacidade de produção via `TMOV_ESTQ`](#4-capacidade-de-produção-via-tmov_estq)
- [5. Consulta completa (Estoque + Venda 3M + Produção 3M por item)](#5-consulta-completa-estoque--venda-3m--produção-3m-por-item)
  - [5.1 Consulta auxiliar — conferir tipos de movimento realmente usados](#51-consulta-auxiliar--conferir-tipos-de-movimento-realmente-usados)
- [6. Fórmulas](#6-fórmulas)
- [7. Calendário de produção (distribuição por dia)](#7-calendário-de-produção-distribuição-por-dia)
- [8. Entregáveis gerados nesta rodada](#8-entregáveis-gerados-nesta-rodada)
- [9. Em aberto / possíveis próximos passos](#9-em-aberto--possíveis-próximos-passos)

> **Verificado em 2026-09-30 (status reconferido em 2026-10-29 e em 2026-12-09):** PROPOSTA não implementada.
>
> **Este documento não descreve nenhum recurso existente do Gerenciador MAZI.** É o registro de
> uma análise feita ad-hoc (consulta SQL rodada à mão + planilhas), não uma especificação de algo
> que esteja no código. Auditoria de 30/09/2026, reconferida em 29/10/2026 (já depois da divisão do
> backend: rotas e CTEs moram em [`../backend/main.py`](../backend/main.py) desde 2026-12-07; o
> [`../oracle_server.py`](../oracle_server.py) ficou só com infraestrutura) e em 09/12/2026:
>
> - **Não existe endpoint.** Nenhuma rota do [`../backend/main.py`](../backend/main.py) implementa essa análise
>   (as rotas `/api/ppcp/*` hoje são `mps`, `planejadores`, `item-linhas-planejamento`,
>   `ordens-analise-planejador`, `ordem-demandas`, `analise-ordens`, `posicao-estrutura`, `posicao-itens`,
>   `relatorio-financeiro` e `dados-planejamento`; nada tipo `/api/ppcp/sugestao-producao` ou
>   `/api/ppcp/capacidade`).
> - **Não existe tela.** Nenhuma entrada do array `RELATORIOS` em
>   [`../web/gerenciador/js/janelas/relatorios.js`](../web/gerenciador/js/janelas/relatorios.js) e nenhuma janela de
>   `../web/gerenciador/js/janelas/` expõe isso.
> - **`TMOV_ESTQ`/`TTP_MOV_ESTQ` não são lidas por nenhuma rota _desta análise_, mas o código as
>   usa hoje:** o relatório **Extrato de Item** (e consultas de custo/valorização de estoque) em
>   `backend/main.py` faz `JOIN FOCCO3I.TMOV_ESTQ` (via `TCUSTO_ESTQ.MOV_ESTQ_ID`) e
>   `FOCCO3I.TTP_MOV_ESTQ` (ver [funcao-relatorio-extrato-item.md](funcao-relatorio-extrato-item.md)); o Consumo de
>   Componentes e o Apontamento de Ordens também gravam nela pelos pacotes do ERP. Até 2026-10-29 um comentário em `main.py`
>   perto de `MAZ_PLANEJAMENTO_PRODUCAO_VW_CTE` dizia que a união `TIPO='ORD_ENT'` foi omitida porque
>   `TMOV_ESTQ` "não existe mais" — **isso era falso**: a tabela existe (estrutura reconferida em
>   29/10/2026 via MCP Oracle) e é lida em produção. A omissão do `ORD_ENT` na cópia-CTE é uma
>   escolha (nenhum endpoint usa esse tipo), não consequência de a tabela ter sumido; não use esse
>   argumento contra a §4. (Em 2026-12-09 o comentário já não está em `backend/main.py`: nenhuma menção a `ORD_ENT` nem a
>   "não existe mais" nesse contexto.)
> - As duas tabelas **existem** em `FOCCO3I` (confirmado em 30/09/2026 via `ALL_TABLES`; colunas
>   usadas na §5 — `TMOV_ESTQ.DT/QTDE/ENT_SAI/TMVES_ID/EMPR_ID/ITESTQ_ID` e
>   `TTP_MOV_ESTQ.SIGLA/DESCRICAO` — reconferidas em 29/10/2026) e o usuário restrito da aplicação
>   **já tem `GRANT SELECT` em `FOCCO3I.TMOV_ESTQ` e `FOCCO3I.TTP_MOV_ESTQ`** (ver
>   [`Outros Docs/schema.sql`](<Outros Docs/schema.sql>); o usuário atual é `MAZI_CONSULTA`), então a
>   consulta da §5 é executável como está — só nunca foi transformada em endpoint.
> - Os entregáveis da §8 (`sugestao_producao.xlsx`, `producao_x_capacidade.xlsx`, o calendário em
>   HTML) **não estão no repositório**.
>
> ⚠️ **Se um dia isso virar endpoint**, a consulta da §5 **não pode** ficar como está: ela
> referencia `OTIMIZA.CLI_ITENS_VW` e `OTIMIZA.MAZ_PLANEJAMENTO_PRODUCAO_VW` pelo nome real, e o
> app **nunca** faz isso (essas views podem ficar `INVALID` e o usuário da app não tem grant nelas
> — ORA-01720). O caminho certo é escrever a query citando os nomes **sem schema** e passar por
> `montar_ctes(sql)`, que prefixa as cópias-CTE mantidas em `_CTES_VIEWS` no [`../backend/main.py`](../backend/main.py).
> Ver a seção de Arquitetura do [CLAUDE.md](../CLAUDE.md). Lembrar também de parametrizar `empresa_id` em vez de
> fixar `1`. **O estoque também precisa mudar:** a `OTIMIZA.MAZ_RET_SLD_ESTQ_FC` usada na §2/§5 foi
> substituída no app (2026-10-01) pelas CTEs `SLD_ESTQ`/`SLD_ESTQ_TOT`/`SLD_ESTQ_MASC` (precisam do bind
> `:empresa_id`, colunas com prefixo `S_`/`T_`/`M_`); ao virar endpoint, não chamar a função.
>
> Documentação de apoio (não é endpoint do `backend/main.py`, foi feita direto via consulta ao
> Oracle) para o pedido recorrente do Alan: "o que devemos produzir, dado o estoque, a venda dos
> últimos 3 meses e a capacidade real de produção". Guardar aqui evita reconstruir o raciocínio do
> zero a cada vez.
>
> Escopo: **somente EMPR_ID = 1**. Última atualização do conteúdo técnico: 16/09/2026
> (auditado, sem alteração de fórmula, em 30/09/2026).

## 1. Objetivo

Cruzar três coisas por item fabricado:

1. **Estoque atual**
2. **Média de venda dos últimos 3 meses** (o que o cliente está comprando)
3. **Capacidade real de produção** (o que a fábrica de fato tem entregado, não uma capacidade
   teórica) — usada para saber se dá pra cobrir a diferença e distribuir a produção num calendário.

## 2. Fontes de dados

| Dado                       | Origem                                                                  | Observação                                                                                                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Item / cadastro / LLC      | `OTIMIZA.CLI_ITENS_VW`                                                  | `LLC = 0` = produto final (não é matéria-prima/componente). Coluna `LLC` vem de `FOCCO3I.TITENS_PLANEJAMENTO.LLC` (low-level code oficial do MRP).                                                                                              |
| Estoque atual              | `OTIMIZA.MAZ_RET_SLD_ESTQ_FC(EMPR_ID, ITEM_ID, TMASC_ITEM_ID, NULL, 1)` | (Em 09/2026 era a função usada pelos relatórios; desde 2026-10-01 o app usa as CTEs `SLD_ESTQ*` no lugar — ver aviso no topo.) Para item configurado (com máscara/variação) soma por `TMASC_ITEM_ID`; para item normal, `TMASC_ITEM_ID = NULL`. |
| Média venda 3 meses        | `OTIMIZA.MAZ_PLANEJAMENTO_PRODUCAO_VW`, `TIPO = 'NFS_MED3M'`            | Cada linha já vem com `QTDE_CORRIGIDA / 3` (nota fiscal de saída, `RECEITA=1`, `SIT_NF != 'C'`, últimos 3 meses móveis). Somar `QTDE` das linhas desse tipo por item dá a média mensal.                                                         |
| Capacidade / produção real | `FOCCO3I.TMOV_ESTQ` + `FOCCO3I.TTP_MOV_ESTQ`                            | Ver seção 4.                                                                                                                                                                                                                                    |

### 2.1 `MAZ_PLANEJAMENTO_PRODUCAO_VW` — tipos relevantes

View com uma linha por (item, tipo). Tipos usados aqui: `NFS_MED3M` (média fat. 3m). Outros tipos
existentes (não usados nesta análise): `PDV_LIB`, `PDV_BLQ`, `ORD`, `DEM`, `PDC`, `PV`, `NFS_MES`.
Documentação completa desses outros tipos: ver [função-MPS-calculos.md](<função-MPS-calculos.md>).

## 3. Filtros de escopo (o que entra e o que fica de fora)

Nem todo item com `LLC = 0` é um produto realmente fabricado e vendido pela Mazi. Regras
acumuladas nesta conversa:

1. **`LLC = 0`** — obrigatório, é produto final.
2. **Excluir item de reposição**: `COD_ITEM LIKE '30.%'` OU `UPPER(DESCRICAO) LIKE '%REPOSI%'`.
   São peças de ferramental/molde/manutenção de máquina, não produto de venda.
3. **Excluir código de serviço/equipamento**: não é item fabricado, mesmo aparecendo como venda.
   Identificados manualmente até agora:
   - `50.010.0009` — GENERICO MAO DE OBRA
   - `55.010.0188` — TRIDIMENSIONAL MMC CP 1057/QM (equipamento de metrologia)
4. **Excluir item comprado/revenda** (vende mas nunca é fabricado internamente — 0 apontamento de
   produção em `TMOV_ESTQ`, confirmado como anomalia pelo Alan, não investigar de novo):
   - `M180K` — KIT DE PIVOS DA SUSPENSAO KOMBI
   - `M322K` — GARFO DA EMBREAGEM DUCATO/BOXER/JAMPER
5. **Excluir item fabricado por terceiro (fora)**: tem apontamento em `TMOV_ESTQ`, mas a produção
   não é própria, então `MEDIA_PRODUCAO_3M` daria uma capacidade própria falsa. Confirmado pelo
   Alan:
   - `HERCULES` — SACADOR DE BUCHAS HIDROPNEUMÁTICO MAZI HERCULES 25T
   - `TITAN` — SACADOR HIDROPNEUMÁTICO DE PINO DE MANGA DE EIXO MAZI TITAN 55T

   ⚠️ Se aparecer um novo item com venda alta e produção zerada (ou vice-versa: produção normal
   mas que "não parece produto Mazi"), perguntar ao Alan antes de incluir — provavelmente é outro
   caso do grupo 4 ou 5.

Depois desses filtros, sobraram **30 itens** realmente fabricados internamente pela Mazi
(ferramentas/equipamentos hidropneumáticos: sacadores, macacos, rebitadeiras, desparafusadeiras,
arqueadoras de mola etc.).

## 4. Capacidade de produção via `TMOV_ESTQ`

`FOCCO3I.TMOV_ESTQ` é o movimento de estoque (uma linha por lançamento). O tipo de movimento fica
em `TMVES_ID`, que referencia `FOCCO3I.TTP_MOV_ESTQ` (sigla + descrição). O apontamento de entrega
de produção (ordem de fabricação concluída entrando no estoque) usa a sigla:

| Sigla                                    | Descrição                                              | Papel                                                                                                                                                                                                        |
| ---------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `EPP`                                    | ENTREGA PRODUCAO PLANEJADA                             | Entrada de produção — é a que a Mazi realmente usa (confirmado: ~3.180 lançamentos em 3 meses na empresa 1).                                                                                                 |
| `PPE`                                    | ESTORNO DE ENTREGA DE PRODUCAO PLANEJADA               | Estorno do EPP (poucos lançamentos) — precisa descontar.                                                                                                                                                     |
| `EPA`, `EPR`, `EPE`, `ERT`, `TRR`, `BOP` | Variações de entrega de produção / assistência técnica | **Não aparecem** nos lançamentos da empresa 1 nos últimos 3 meses — não precisou usar, mas existem no cadastro `TTP_MOV_ESTQ` caso apareçam no futuro (aí vale conferir se também deveriam entrar na conta). |

Ligação `TMOV_ESTQ` → item: `TMOV_ESTQ.ITESTQ_ID = CLI_ITENS_VW.ITESTQ_ID` (não é `ITEMPR_ID`).

**Produção líquida do período** = soma de `QTDE` com sinal (`ENT_SAI = 'E'` → `+QTDE`,
`ENT_SAI = 'S'` → `-QTDE`) para `TMVES_ID` nas siglas `EPP`/`PPE`, no período desejado.

**Média de produção mensal (3 meses)** = produção líquida dos últimos 3 meses ÷ 3.

Isso é a **capacidade demonstrada** (o que a fábrica de fato entregou), não uma capacidade teórica
de máquina/molde/turno — não existe essa capacidade cadastrada em lugar nenhum do sistema até
onde foi verificado.

## 5. Consulta completa (Estoque + Venda 3M + Produção 3M por item)

```sql
WITH filtro AS (
  SELECT civ.COD_ITEM, civ.ITEM_ID, civ.ITEMPR_ID, civ.ITESTQ_ID, civ.ITEM_CONFIGURADO, civ.ITEM_DESC_TECNICA
    FROM OTIMIZA.CLI_ITENS_VW civ
   WHERE civ.EMPR_ID = 1
     AND civ.LLC = 0
     AND civ.COD_ITEM NOT LIKE '30.%'
     AND UPPER(NVL(civ.ITEM_DESC_TECNICA,'')) NOT LIKE '%REPOSI%'
),
venda AS (
  SELECT civ.COD_ITEM, SUM(x.QTDE) MEDIA_VENDA_3M
    FROM OTIMIZA.MAZ_PLANEJAMENTO_PRODUCAO_VW x
    JOIN filtro civ ON civ.ITEMPR_ID = x.ITEMPR_ID
   WHERE x.TIPO = 'NFS_MED3M' AND x.EMPR_ID = 1
   GROUP BY civ.COD_ITEM
),
producao AS (
  SELECT civ.COD_ITEM,
         SUM(CASE me.ENT_SAI WHEN 'E' THEN me.QTDE WHEN 'S' THEN -me.QTDE ELSE 0 END) / 3 MEDIA_PRODUCAO_3M
    FROM FOCCO3I.TMOV_ESTQ me
    JOIN FOCCO3I.TTP_MOV_ESTQ tm ON tm.ID = me.TMVES_ID
    JOIN filtro civ ON civ.ITESTQ_ID = me.ITESTQ_ID
   WHERE tm.SIGLA IN ('EPP','PPE')
     AND me.EMPR_ID = 1
     AND me.DT >= ADD_MONTHS(TRUNC(SYSDATE), -3)
   GROUP BY civ.COD_ITEM
),
estoque AS (
  SELECT civ.COD_ITEM,
         SUM(OTIMIZA.MAZ_RET_SLD_ESTQ_FC(1, civ.ITEM_ID, tm.ID, NULL, 1)) ESTOQUE
    FROM filtro civ
    LEFT JOIN FOCCO3I.TMASC_ITEM tm ON tm.ITEMPR_ID = civ.ITEMPR_ID AND civ.ITEM_CONFIGURADO = 1
   GROUP BY civ.COD_ITEM
)
SELECT f.COD_ITEM, f.ITEM_DESC_TECNICA DESCRICAO,
       NVL(e.ESTOQUE,0) ESTOQUE,
       NVL(v.MEDIA_VENDA_3M,0) MEDIA_VENDA_3M,
       NVL(p.MEDIA_PRODUCAO_3M,0) MEDIA_PRODUCAO_3M
  FROM filtro f
  LEFT JOIN estoque e ON e.COD_ITEM = f.COD_ITEM
  LEFT JOIN venda v ON v.COD_ITEM = f.COD_ITEM
  LEFT JOIN producao p ON p.COD_ITEM = f.COD_ITEM
 WHERE NVL(v.MEDIA_VENDA_3M,0) <> 0 OR NVL(p.MEDIA_PRODUCAO_3M,0) <> 0
 ORDER BY f.COD_ITEM
```

Depois de rodar, aplicar em código (Python) a exclusão manual dos códigos da seção 3 (itens 3, 4 e
5 — não dá pra fazer via SQL genérico, são exceções cadastrais conhecidas).

### 5.1 Consulta auxiliar — conferir tipos de movimento realmente usados

Útil se a fábrica mudar de processo (ex.: passar a apontar produção de outro jeito) ou pra
verificar de novo antes de reusar isto daqui a alguns meses:

```sql
SELECT tm.SIGLA, tm.DESCRICAO,
       COUNT(*) QTD_LANC,
       SUM(CASE me.ENT_SAI WHEN 'E' THEN me.QTDE WHEN 'S' THEN -me.QTDE ELSE 0 END) QTDE_LIQ
  FROM FOCCO3I.TMOV_ESTQ me
  JOIN FOCCO3I.TTP_MOV_ESTQ tm ON tm.ID = me.TMVES_ID
 WHERE me.DT >= ADD_MONTHS(TRUNC(SYSDATE),-3)
   AND me.EMPR_ID = 1
 GROUP BY tm.SIGLA, tm.DESCRICAO
 ORDER BY QTD_LANC DESC
```

## 6. Fórmulas

- **Sugestão Produção (1 mês de cobertura)** = `MAX(0, ROUND(Média Venda 3M) − Estoque Atual)`.
  Não desconta ordens de fabricação/compra já abertas (decisão explícita do Alan — se quiser
  descontar depois, é só somar `ORD`+`PDC` de `MAZ_PLANEJAMENTO_PRODUCAO_VW`, ver [função-MPS-calculos.md](<função-MPS-calculos.md>)
  item 2).
- **Ritmo Produção vs Venda**:
  - `Média Produção 3M = 0` → "sem produção 3m" (fábrica não produziu esse item recentemente)
  - `Média Produção 3M >= Média Venda 3M` → "OK" (capacidade acompanha a demanda)
  - senão → "abaixo da venda" (estoque tende a continuar caindo no ritmo atual)
- **Meses para produzir a sugestão no ritmo atual** = `Sugestão Produção / Média Produção 3M`
  (indisponível quando produção 3M = 0).

## 7. Calendário de produção (distribuição por dia)

Pedido do Alan: como não existe capacidade real cadastrada por item/máquina, fazer uma
aproximação simples — **somar toda a Sugestão Produção do mês e dividir pelos dias úteis do
período** (22 dias úteis = 1 mês típico sem feriados) para achar uma **capacidade diária média
genérica** (unidades/dia, contando todos os itens juntos, sem diferenciar tempo de ciclo por
peça — é uma simplificação reconhecidamente grosseira, mas é o que dá pra fazer sem dado de
capacidade real).

Algoritmo usado para montar o calendário (outubro/2026, primeira versão):

1. Calcular `capacidade_dia = total_sugestao / dias_uteis_do_mes`.
2. Distribuir o resto da divisão (`total mod dias_uteis`) como +1 unidade em alguns dias,
   espalhado ao longo do mês (não empilhado no início).
3. Ordenar os itens por urgência: maior diferença `(Média Venda 3M − Média Produção 3M)`
   primeiro (quem está mais "atrasado" em relação à demanda entra primeiro na fila).
4. Preencher os dias em sequência: cada item consome a capacidade do dia atual até acabar sua
   quantidade ou a capacidade do dia zerar; quando a capacidade do dia zera, passa pro próximo
   dia útil. Isso faz um item com quantidade grande (ex.: `ESTM24`, 21 un.) ocupar vários dias
   seguidos.
5. Feriados nacionais **não foram excluídos** dos dias úteis (12/10 entrou como dia normal) — como
   deu exatamente 22 dias úteis (seg-sex) em outubro/2026 sem excluir feriado, não ajustei; se
   quiser considerar feriado como não-produtivo, a distribuição muda (dias úteis reais = 21,
   capacidade/dia sobe um pouco).

Itens com Sugestão Produção = 0 no mês de referência não entram no calendário (nada a produzir).

## 8. Entregáveis gerados nesta rodada

- `sugestao_producao.xlsx` — primeira versão (LLC=0, sem excluir reposição/terceiro/comprado).
  **Superada pela versão abaixo.**
- `producao_x_capacidade.xlsx` — versão atual, com aba "Produção x Capacidade" (30 itens) e aba
  "Excluídos" (motivo de cada exclusão).
- Calendário de produção (página HTML/artifact) — outubro/2026, distribuição descrita na seção 7.

## 9. Em aberto / possíveis próximos passos

> Tudo nesta seção continuava em aberto em 30/09/2026 — nada foi feito. A própria análise
> continua sendo ad-hoc: o primeiro passo, se o usuário quiser isso de verdade, é transformar a
> §5 num endpoint (`{"columns","rows","count"}`, `empresa_id` parametrizado, via `montar_ctes`) e
> numa entrada de `RELATORIOS`.

- Confirmar se existe capacidade real por item (tempo de ciclo de molde/máquina) em algum
  cadastro do FOCCO3I — se existir, a distribuição do calendário fica muito mais correta do que
  "soma tudo / 22".
- Rodar a mesma análise para as empresas 3 e 5 (não feito ainda — pedido explícito de focar só na
  empresa 1 por enquanto).
- Decidir se desconta ordens de fabricação já abertas (`ORD`) da Sugestão Produção.
- Ficar atento a novos itens que caiam nos grupos 4/5 da seção 3 (comprado/revenda ou fabricado
  por terceiro) — não tem como detectar isso automaticamente só com os dados de estoque/venda,
  precisa do conhecimento de negócio do Alan.
- Se virar endpoint, decidir **onde** ficam as exclusões da §3 (os códigos `50.010.0009`,
  `55.010.0188`, `M180K`, `M322K`, `HERCULES`, `TITAN`): hardcoded no Python envelhece mal. O
  natural neste projeto seria uma lista editável na janela Configurações, ou um grupo de
  classificação no próprio ERP.
- Os "30 itens" e as contagens de lançamento citadas na §3/§4 são de 09/2026 e não foram
  reconferidas contra o banco — tratar como ordem de grandeza, não como verdade atual.
