# Relatório "Análise de Estoque" (Relatórios > Suprimentos)

## Onde está

- Backend: `main.py` (desde a divisão de 2026-10-27; antes ficava no `oracle_server.py`), região
  `Rotas: Análise de Estoque` (nomes `EST_`/`_est_`; constantes `ESTOQUE_ANALISE_*` no topo do `main.py`).
- Frontend: `public/js/janelas/relatorios-estoque.js` (`window.RelatorioEstoque = { abrir, voltar }`),
  painel `#relatorios-estoque` e modais `estoque-modalLista`/`estoque-modalHistorico` em `public/index.html`
  (os demais `estoque-modal*` do HTML são da janela Estoque), bloco `est-*` em `gerenciador.css`. O item "Análise de Estoque" (`dashboard: "estoqueAnalise"`) está em `RELATORIOS`
  de `relatorios.js`, grupo Suprimentos.

## Rotas (todas GET, `empresa_id`, contrato `{columns, rows, count}`)

`/config`, `/resumo`, `/grupos`, `/itens`, `/item` (composto: item/serie/depositos/lancamentos),
`/compras-mensal`, `/compras-mes`, `/faturado-mensal`, `/faturado-mes`.

- `cobertura` (meses) e `limite` (dias sem saída) são aplicados em Python depois do cache; só
  "Recarregar do banco" (`atualizar=1`, aceito só em `/resumo`) refaz a consulta pesada.
- Cache em memória por `(empresa_id, d0, d1)`, TTL `ESTOQUE_ANALISE_CACHE_TTL_S` (1800 s), lock por
  chave, no máximo 6 chaves (`EST_CACHE_MAX_CHAVES`). Consulta pesada (e `/item`, `/compras-mensal`,
  `/compras-mes`): `ESTOQUE_ANALISE_CALL_TIMEOUT_MS` (600000); o front usa `timeoutMs` de 660 s nas chamadas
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
  `/api/fiscal/faturamento-mensal` continua valendo só para aquela rota.

## Pendências

- Testes: `tests/test_estoque_analise.py` (2026-10-19; 105 casos coletados, `import main as srv`) — funções
  puras `_est_*` e cache sem Oracle (consulta pesada trocada por dublê via `monkeypatch`) + as 9 rotas ao
  vivo, sempre com janela de **7 dias**. Não cobre
  a janela padrão de 365 d (ver 9.3 em `Ações pendentes.md`) nem o front.
- Mobile não ganhou esta tela.
- Gráficos abertos não trocam de cor se o tema mudar com o painel aberto.
