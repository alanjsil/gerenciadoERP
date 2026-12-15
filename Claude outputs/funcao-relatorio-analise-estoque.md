# Relatório "Análise de Estoque" (Relatórios > Suprimentos)

Painel de análise do estoque (quanto há, o que está parado ou em excesso, compras x faturado): rotas `/api/estoque-analise/*`,
cache em memória, regras de negócio e a leitura da tela redesenhada em 2026-12-07.

**Última revisão:** 2026-12-09 — caminhos conferidos (`backend/main.py`, `web/gerenciador/`), rotas, constantes, funções do front e
contagem de testes (105) conferidas; citação a pendência encerrada removida.

## Índice

- [Onde está](#onde-está)
- [Rotas (todas GET, `empresa_id`, contrato `{columns, rows, count}`)](#rotas-todas-get-empresa_id-contrato-columns-rows-count)
- [Regras de negócio](#regras-de-negócio)
- [Leitura da tela (redesenho de 2026-12-07)](#leitura-da-tela-redesenho-de-2026-12-07)
- [Pendências](#pendências)

## Onde está

- Backend: [backend/main.py](../backend/main.py) (desde a divisão de 2026-10-27; antes ficava no `oracle_server.py`), região
  `Rotas: Análise de Estoque` (nomes `EST_`/`_est_`; constantes `ESTOQUE_ANALISE_*` no topo do `main.py`).
- Frontend (pastas reorganizadas em 2026-12-07): [relatorios-estoque.js](../web/gerenciador/js/janelas/relatorios-estoque.js) (`window.RelatorioEstoque = { abrir, voltar }`),
  painel `#relatorios-estoque` e modais `estoque-modalLista`/`estoque-modalHistorico` em [index.html](../web/gerenciador/index.html)
  (os demais `estoque-modal*` do HTML são da janela Estoque), bloco `est-*` em [gerenciador.css](../web/gerenciador/css/gerenciador.css). O item "Análise de Estoque" (`id: "suprimentosEstoqueAnalise"`, `dashboard: "estoqueAnalise"`) está em `RELATORIOS`
  de [relatorios.js](../web/gerenciador/js/janelas/relatorios.js), grupo Suprimentos.

## Rotas (todas GET, `empresa_id`, contrato `{columns, rows, count}`)

Prefixo `/api/estoque-analise`: `/config`, `/resumo`, `/grupos`, `/itens`, `/item` (composto: item/serie/depositos/lancamentos),
`/compras-mensal`, `/compras-mes`, `/faturado-mensal`, `/faturado-mes`.

- `cobertura` (meses) e `limite` (dias sem saída) são aplicados em Python depois do cache; só
  "Recarregar do banco" (`atualizar=1`, aceito só em `/resumo`) refaz a consulta pesada.
- Cache em memória por `(empresa_id, d0, d1)`, TTL `ESTOQUE_ANALISE_CACHE_TTL_S` (1800 s), lock por
  chave, no máximo 6 chaves (`EST_CACHE_MAX_CHAVES`). Consulta pesada (e `/item`, `/compras-mensal`,
  `/compras-mes`): `ESTOQUE_ANALISE_CALL_TIMEOUT_MS` (600000); o front usa `timeoutMs` de 660 s (`TIMEOUT_PESADO`) nas chamadas
  a `/resumo`, `/grupos`, `/itens` e `/item`.

## Regras de negócio

- Classe pelo prefixo de `TGRP_CLAS_ITE.COD_GRP_ITE` (10=PA, 30=PE, 40.010=MP, 40.020=MD, 40.040=EMB,
  40.050/40.070/80=CONS). Compráveis = MP+MD+EMB+CONS.
- Parado: saldo > 0 e sem saída (consumo REP/REQ/RMQ/REM/RQT/RET ou NFS) há mais que `limite` dias.
- Excesso: saldo acima de `saída/mês × cobertura`, só em itens que ainda giram.
- Compra evitável 90/180 d: entradas NFE cujo saldo já cobria o consumo dos 90/180 dias seguintes.
- Faturado usa a definição oficial do Gerenciador (`VLR_CONTABIL`, `SIT_NF <> 'C'`, `RECEITA = 1`),
  diferente do projeto original (`SIT_NF='I'`, `VLR_TOTAL`); por isso os números batem com o
  dashboard de Faturamento. A coluna "Notas" do original foi removida.
- **Sem senha**: `/faturado-mensal` e `/faturado-mes` são abertas por decisão do usuário. A senha de
  `X-Senha-Faturamento` continua valendo só para as rotas que a exigem (Calendário de Máquinas, Carga
  Máquina). A rota `/api/fiscal/faturamento-mensal`, citada aqui antes, foi removida em 2026-12-14.

## Leitura da tela (redesenho de 2026-12-07)

Motivo: o pessoal não entendia os números e **não sabia o que fazer com eles**. Só o front mudou (`relatorios-estoque.js`
e os nomes das abas no `index.html`); rotas, cálculos e o contrato `{columns, rows, count}` ficaram iguais.

- **Abas renomeadas pela pergunta** (`data-aba` não mudou: `est`, `pe`, `cf`): _Quanto tenho?_ (`est`), _O que está
  sobrando?_ (`pe`, antes "Parado e excesso") e _Estou comprando demais?_ (`cf`, antes "Compras x Faturado").
- **Conclusão no topo de cada aba** (`conclusao(html)`, classe `est-conclusao`): frase calculada com os números da tela
  (variação do estoque e classe maior; valor parado/em excesso e classe mais afetada; compras ÷ faturado e pior mês).
- **Aba "O que está sobrando?"**: bloco _O que fazer_ (parado, excesso, compra que o estoque já cobria) e a tabela
  **Itens para agir primeiro** (`topParados()` + `acaoSugerida()`, no lugar do gráfico "Top 15 itens parados"): junta o
  top 15 de `/itens` com `ordem=parado` e o top 15 com `ordem=excesso` (mesmo item+máscara conta uma vez), ordena por
  `max(PARADO, EXCESSO)` e mostra os 20 maiores, com saldo, dias sem saída, valor a tratar, % do estoque de compráveis e
  a ação (parado → bloquear compras e avaliar devolução/venda/baixa; "nunca saiu" idem; excesso → não comprar até a
  cobertura cair abaixo de N meses). Clique na linha abre o histórico do item. **A ação sugerida é orientação genérica
  escrita no código, não regra da empresa**; ajuste o texto em `acaoSugerida()` e no bloco _O que fazer_ se a prática
  for outra.
- **Nomes em português simples** nos cartões, séries dos gráficos e no seletor de métrica do drill-down: Parado = "Sem
  movimento (parado)"; Excesso = "Além do necessário (excesso)"; Compra evitável = "Compras que o estoque já cobria".
  Os cabeçalhos das tabelas continuam com os nomes curtos antigos.
- **Ícone "?"** nos cartões e caixas (`ajuda(txt)`, atributo `title`): explica o critério. `kpi(titulo, valor, cls, sub, ajuda)`
  e `box(titulo, icone, corpo, dica, ajuda)` ganharam o parâmetro `ajuda`.
- **Três cartões por aba**; o resto foi para `<details>` "Ver mais detalhes" (`maisDetalhes`): efeito quantidade/preço e
  depósito 900 (aba Estoque), compra evitável 180 d e compras do período (aba Sobrando). O depósito 900 deixou de ser
  cartão principal: aparece lá dentro como "já incluído no total".
- **% junto de todo valor em R$**: cartões (variação %, % do total, % do estoque, % do avaliado, % das compras/saídas),
  coluna "% do estoque" na tabela de classes do drill-down e "% da classe" na de grupos, e "% do estoque" na tabela de
  itens para agir.
- Estilo dos blocos novos é **inline** (o `gerenciador.css` é minificado em uma linha; não há classe nova de CSS).
- Mantido de propósito: o **drill-down classe > grupo > item** continua na aba _Quanto tenho?_ para quem quer explorar.
- Validação: `node --check` e um teste de fumaça em jsdom com respostas falsas (abas Estoque e Sobrando renderizam,
  tabela de itens e nomes das abas conferidos). A aba _Estou comprando demais?_ só passou na checagem de sintaxe.
  Não há teste de front automatizado no repositório.

## Pendências

- Testes: [tests/test_estoque_analise.py](../tests/test_estoque_analise.py) (2026-10-19; 105 casos coletados, conferido em 2026-12-09; `import main as srv`) — funções
  puras `_est_*` e cache sem Oracle (consulta pesada trocada por dublê via `monkeypatch`) + as 9 rotas ao
  vivo, sempre com janela de **7 dias**. Não cobre
  a janela padrão de 365 d nem o front.
- Mobile não ganhou esta tela.
- Gráficos abertos não trocam de cor se o tema mudar com o painel aberto.
- Conferir no navegador, com dados reais, a aba _Estou comprando demais?_ e o texto de _O que fazer_ / ação sugerida com quem decide compras.
