# Performance do carregamento da página (2026-10-16)

Registro do trabalho de 2026-10-16 para a página do Gerenciador abrir rápido com internet lenta: cache primeiro nas
janelas de carga em massa, gzip, bibliotecas locais sob demanda e cache do navegador com `?v=<mtime>`. Só o
carregamento do frontend mudou; nenhuma query foi alterada.

**Última revisão:** 2026-12-09 — caminhos atualizados para `web/` e `backend/main.py` (reorganização de 2026-12-07); nomes de funções, classes CSS, constantes e pastas de `vendor/` conferidos com o código.

## Índice

- [O que mudou](#o-que-mudou)
- [Tamanhos (gzip -6)](#tamanhos-gzip--6)
- [Comportamento novo para o usuário](#comportamento-novo-para-o-usuário)
- [Testado (sandbox, com API simulada)](#testado-sandbox-com-api-simulada)

Motivo: internet lenta — a página demorava para abrir mesmo antes das consultas SQL.
Escopo: só o carregamento da página/frontend; nenhuma query foi alterada.

_Revisado em 2026-10-29: desde a divisão de 2026-10-27 o middleware de gzip fica em `oracle_server.py`
(infraestrutura) e o servidor de estáticos (`_html_versionado`, `_pagina`, `_StaticComCache`) em `main.py`.
A numeração da tabela pula o item 2 (ideia descartada na época, nunca renumerada). Ver também o
auto-refresh das 5 janelas de carga em massa a cada 30 min (`window-manager.js`, `AUTO_REFRESH_MS`),
adicionado depois deste trabalho._

> **Nota (2026-12-09): caminhos atuais.** Desde a reorganização de 2026-12-07: `main.py` →
> [`backend/main.py`](../backend/main.py); `public/index.html` e `public/js/**` → [`web/gerenciador/`](../web/gerenciador/)
> (as janelas em `web/gerenciador/js/janelas/`, o CSS em `web/gerenciador/css/gerenciador.css`); `mobile.html` →
> [`web/mobile/index.html`](../web/mobile/index.html); `404.html` e `public/vendor/` → [`web/shared/`](../web/shared/).
> As URLs não mudaram (`/vendor/...`, `/js/...`, `/css/...`). O `_StaticComCache` agora atende `/css` e `/js` a partir de
> várias pastas (`_raizes_web`), e o `_html_versionado` acha o arquivo real com `_achar_asset` para ler o mtime. O gzip
> continua em [`oracle_server.py`](../oracle_server.py) (`GZipMiddleware(minimum_size=1000, compresslevel=6)`).

## O que mudou

| #   | Mudança                                                                                                                                      | Onde                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Cache primeiro: a janela desenha o que está no IndexedDB e atualiza do banco em segundo plano                                                | [`main-logic.js`](../web/gerenciador/js/main-logic.js) (`cacheLer`, `cacheMarcar`, `cacheStatus`), `estoque.js`, `ordens.js`, `estrutura.js`, `pdvenda.js`, `pdcompra.js` (em `web/gerenciador/js/janelas/`), [`gerenciador.css`](../web/gerenciador/css/gerenciador.css) (classes `cache-atualizando`, `cache-erro`, `cache-antigo`) |
| 3   | Compressão gzip em toda resposta > 1 KB (HTML, JS, CSS e JSON da API)                                                                        | [`oracle_server.py`](../oracle_server.py) (`GZipMiddleware`)                                                                                                              |
| 4   | Font Awesome, Chart.js e vis-timeline servidos de `public/vendor/` (sem CDN); Chart.js e vis-timeline só baixam quando a janela que usa abre | `public/vendor/` (hoje [`web/shared/vendor/`](../web/shared/vendor/): `fontawesome-6.5.1`, `chartjs-4.4.1`, `vis-timeline-7.7.3`), `index.html`, `mobile.html`, `404.html`, `main-logic.js` (`LIBS`, `carregarScript`, `carregarCSS`), `cargamaquina.js`, `relatorios.js` |
| 5   | Cache do navegador: `?v=<mtime>` automático nas tags do HTML + `Cache-Control: immutable` para `/vendor` e URLs versionadas                  | `main.py`, hoje [`backend/main.py`](../backend/main.py) (`_html_versionado`, `_pagina`, `_StaticComCache`)                                                                |

## Tamanhos (gzip -6)

| Arquivo                            | Antes                          | Depois                           |
| ---------------------------------- | ------------------------------ | -------------------------------- |
| index.html                         | 88 KB                          | 12 KB                            |
| cargamaquina.js / relatorios.js    | 110 KB cada                    | 26 KB cada                       |
| vis-timeline (só na Carga Máquina) | 569 KB do CDN em toda abertura | 160 KB, só ao abrir a janela, 1x |
| Chart.js (só em gráficos)          | 200 KB do CDN em toda abertura | 69 KB, sob demanda, 1x           |
| Font Awesome CSS                   | 103 KB do CDN                  | 22 KB local, cache de 1 ano      |

Medidas de 2026-10-16; não foram refeitas depois da reorganização.

## Comportamento novo para o usuário

- Abrir uma janela já visitada: a tabela aparece na hora com o dado anterior, e o cabeçalho mostra
  "Atualizado em: … · atualizando…" com um indicador girando. Quando o banco responde, a tela é
  redesenhada (a página da tabela volta para a 1).
- Dado com mais de 4 h: o horário fica em amarelo.
- Banco falhou com dado na tela: o dado continua visível e o cabeçalho fica vermelho com
  "falha ao atualizar (motivo)"; o botão Atualizar tenta de novo.
- Primeira vez (ou depois de trocar de empresa): continua a tela "Consultando…" como antes.

## Testado (sandbox, com API simulada)

- 2ª abertura do Estoque com banco levando 5 s: tabela visível em 0,19 s, atualiza sozinha depois.
- Erro 500 com cache: dashboard continua visível, mensagem no cabeçalho.
- `typeof vis`/`Chart` indefinidos na abertura e carregados ao abrir a Carga Máquina.
- Font Awesome local carregando; `/vendor` e `?v=` com `immutable`; HTML com `no-cache`; gzip ativo.
