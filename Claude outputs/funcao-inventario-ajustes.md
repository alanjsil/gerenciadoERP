# Inventário — Ajustes no Focco (`Inventario/inventario_ajustes.py`)

Investigação da aba "Ajustes no Focco" do painel do Inventário: regras de negócio, código, rotas, verificação no Oracle,
testes e os achados/riscos abertos antes do primeiro uso em produção. Complementa o
[SDD - App de Contagem de Inventário](<SDD - App de Contagem de Inventário.md>) (RF28).

**Última revisão:** 2026-12-09 — nomes de funções, SQL, rotas, variáveis de ambiente, números de linha e contagem de testes (61) conferidos contra `Inventario/`; links e cabeçalho padronizados.

## Índice

- [1. O que é](#1-o-que-é)
- [2. Onde mora](#2-onde-mora)
- [3. Regras de negócio (definidas pelo PCP em 08/12/2026)](#3-regras-de-negócio-definidas-pelo-pcp-em-08122026)
- [4. Estrutura do código](#4-estrutura-do-código)
  - [Fluxo do POST](#fluxo-do-post)
  - [Variáveis de ambiente (só nomes)](#variáveis-de-ambiente-só-nomes)
  - [Sessão e acesso](#sessão-e-acesso)
- [5. Front (`ajustes.js`)](#5-front-ajustesjs)
- [6. Verificação no Oracle de produção (SELECT)](#6-verificação-no-oracle-de-produção-select)
- [7. Testes](#7-testes)
- [8. Achados e riscos (por prioridade)](#8-achados-e-riscos-por-prioridade)
  - [Alta](#alta)
  - [Média](#média)
  - [Baixa](#baixa)
  - [Dúvidas de negócio / pontos de atenção do ERP](#dúvidas-de-negócio--pontos-de-atenção-do-erp)
- [9. Sugestão de ordem de correção](#9-sugestão-de-ordem-de-correção)

Documento de investigação feito em 2026-12-08, por leitura do código, testes offline e consultas **somente SELECT** ao Oracle de produção.
**Atualizado em 2026-12-09:** o inventário antigo (`backend/inventario_rotas.py` e `web/inventario/`) foi removido; `Inventario/` é a única versão
(seção 2 reescrita). Os achados das seções 6 a 9 continuam valendo: o código do módulo não mudou.
Nada foi gravado no banco nem alterado no código. Autoria do código: commit `e654110` (Alan Silveira, 2026-12-08); o commit
`ddfd232` não tocou neste arquivo.

## 1. O que é

Depois da contagem do Inventário (painel `/inventario/`), este módulo compara, por **item + máscara**, a quantidade final contada com
o saldo do ERP congelado em cada almoxarifado e **calcula e grava no Focco** os movimentos que acertam a diferença. Corresponde às telas
FEST0106 (transferência) e FEST0107 (acerto) do ERP. É uma das rotas que **gravam no ERP** (junto com Consumo de Componentes e
Apontamento de Ordens), mas com uma diferença importante: grava com o **usuário e a senha do banco digitados na tela**, não com o
`MAZI_CONSUMO`.

Aba "Ajustes no Focco" do painel, visível só para quem tem nível `editar` no sistema `pcp-inventario` do portal.

## 2. Onde mora

Existe **uma só** versão do Inventário, a da pasta `Inventario/`. A antiga (`backend/inventario_rotas.py`, "App de Contagem SDD", com
`X-Senha-Inventario`, e o front `web/inventario/`) foi apagada em 2026-12-09, junto com o `import` comentado do `backend/main.py` e a pasta `web/inventario`
em `_APPS_WEB`. O `main.py` não registra nada do inventário; quem carrega é o `oracle_server.py`.

| Caminho                                                           | Papel                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`Inventario/inventario_ajustes.py`](../Inventario/inventario_ajustes.py) | Este módulo (lógica pura + SQL + rotas). Existe **só aqui**.                                                                                                                                                                                                                                                                                                                          |
| [`Inventario/inventario_rotas.py`](../Inventario/inventario_rotas.py) (1110 linhas) | Painel atual; nas linhas ~1074-1078 importa e chama `registrar_rotas_ajustes` dentro de `try/except` (se falhar, só loga "ajustes no Focco desativados").                                                                                                                                                                                                                                              |
| [`Inventario/paginas/js/ajustes.js`](../Inventario/paginas/js/ajustes.js) + [`index.html`](../Inventario/paginas/index.html) (seção `#m7`) | Front da aba.                                                                                                                                                                                                                                                                                                                                                                         |
| [`oracle_server.py`](../oracle_server.py) linhas ~405-442 (região `Inventario`) | Carrega a pasta: `_achar_pasta_inv()` (env `INV_PASTA`, `<raiz>/Inventario`, `<pai>/Pcp/Inventario`), `sys.path.append`, `spec_from_file_location("inventario_portal_rotas", ...)` e `include_router`. O nome alternativo do módulo era necessário só enquanto existia o `backend/inventario_rotas.py`; hoje é inofensivo, e os testes e o `test_paginas_estaticas.py` dependem dele. (O comentário no código, linha ~430, ainda diz que `backend/` tem um `inventario_rotas.py`; está desatualizado.) |
| [`scripts/inventario_teste.py`](../scripts/inventario_teste.py)            | Modo de teste local (`INV_TESTE=1`, `/invteste`); só desenvolvimento.                                                                                                                                                                                                                                                                                                                 |
| [`Inventario/LEIA-ME.txt`](../Inventario/LEIA-ME.txt)             | Instalação no portal (IIS/proxy, .env, ordem de uso). Seção "Ajustes no Focco" nas linhas 80-94.                                                                                                                                                                                                                                                                                      |
| [`tests/test_inventario_ajustes.py`](../tests/test_inventario_ajustes.py), [`tests/_inventario_import.py`](../tests/_inventario_import.py) | Testes offline.                                                                                                                                                                                                                                                                                                                       |
| [`scripts/simular_contagens.py`](../scripts/simular_contagens.py) | Importa só a constante `SQL_SALDO_RESERVA`.                                                                                                                                                                                                                                                                                                                                           |

**Armadilhas de estrutura:**

- **Resolvido em 2026-12-09:** a duplicidade `backend/inventario_rotas.py` (798 linhas) × `Inventario/inventario_rotas.py` e `web/inventario/` ×
  `Inventario/paginas/` deixou de existir (antigos removidos; [CLAUDE.md](../CLAUDE.md), [`package.json`](../package.json) e testes ajustados). Ainda existe `tests/inventario_rotas.py`,
  que **não é teste** (lista as rotas registradas) e tem o mesmo nome do módulo, por isso os testes importam pelo caminho (`tests/_inventario_import.py`).
- `Inventario/paginas/js` fica **fora do ESLint** (`eslint.config.js` só cobre `web/*/js`; o `lint:js` não o inclui mais).
- `scripts/simular_contagens.py` usa também `import inventario_rotas` (`deposito_ativo`, `processar_lancamento` e o modelo `Lancamento`; o texto anterior citava uma função `gravar`, que não é usada); funciona porque `main()` põe `Inventario/` no início do `sys.path`.
- Nos testes, o arquivo é carregado como `inventario_portal_ajustes`, mas o `from inventario_ajustes import` dentro das rotas cria uma segunda instância
  do mesmo arquivo sob o nome `inventario_ajustes` (monkeypatch em um não afeta o outro; os testes atuais funcionam por usarem variáveis de ambiente).

## 3. Regras de negócio (definidas pelo PCP em 08/12/2026)

Por item + máscara, comparando `QTD_FINAL` com `SLD_ERP` em cada almoxarifado (diferença = final − saldo):

1. **Sobra num almoxarifado cobre a falta de outro** → transferência direta (maiores primeiro).
2. **Falta que sobrou** → puxa do almoxarifado **reserva** (900 na empresa 1, 100 na 3) até o saldo que houver lá.
3. **Falta que ainda sobrou** → **acerto para mais** (entrada) no almoxarifado contado.
4. **Sobra que sobrou** → transfere para a reserva. Empresa sem reserva (5): só listada (`semDestino`).

Sempre valem:

- **Nunca há acerto para menos** (a baixa do excesso é manual no Focco).
- Almoxarifado de **terceiros** (`TP_ALMOX='E'` ou `TERCEIR` na descrição) nunca entra, nem como origem nem destino.
- O depósito reserva não é contado (cadastro "NAO USAR"); só serve de origem/destino.
- Item com algum almoxarifado em `AGUARDA 3A` fica **bloqueado** (só aparece se houver diferença real em outro depósito já decidido).
- `NAO CONTADO` só entra com a opção "incluir não contados" (final = 0).
- Situações finais aceitas: `CONFERIDO`, `DECIDIDO NA 3A`, `ACEITO`.
- Quantidades arredondadas a 3 casas (`r3`). Ordem de execução: transferências antes do acerto.

## 4. Estrutura do código

- **Funções puras (testáveis):** `planejar_item`, `montar_plano`, `almox_terceiro`, `limpar_erro_oracle` (extrai o texto útil entre `¬…¬` do erro do ERP),
  `ajustados_desde`.
- **Histórico:** `gravar_historico`/`ler_historico` em arquivo `.jsonl` (padrão `C:\sites\portal-dados\inventario\ajustes.jsonl`, env `INV_AJUSTES_ARQ`), com lock de threads.
- **SQL:** `SQL_LINHAS_INV` (view `MAZI_CONSUMO.VW_INV_ERP` + `INV_ITEM`), `SQL_ALMOX` (`FOCCO3I.TALMOXARIFADOS`), `SQL_SALDO_RESERVA` (último `ANO_MES` de `TESTQ`, só saldo > 0),
  `SQL_ITEM_IDS` (`TITENS_EMPR` + `TITENS_ESTOQUE`), `SQL_MASC_ID` (`TMASC_ITEM`). Tudo com bind.
- **PL/SQL:** `PLSQL_TRANSF` (tipo 112; par saída `S` com `ALMOX_ID_ORIG` e entrada `E` com `ALMOX_ID_DEST`, mesmo `LCTO`) e `PLSQL_ACERTO` (tipo 133; entrada `E`,
  `QTDE` = diferença, `QTDE_ACERTO` = saldo atual + diferença, `VALOR` 0). Ambos chamam `FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT`, então as triggers do ERP aplicam saldo, custo, bloqueio de negativo e log.
- **Rotas** (`registrar_rotas_ajustes`, recebe `exigir_sessao`, `obter_conexao_leitura`, `dsn_padrao`, `log`, `cab`, `empresas_validas` por parâmetro):
  - `GET /inventario/api/ajustes?empresa=&naoContados=0|1` (nível `editar`): calcula e devolve o plano + histórico (300 mais recentes da empresa).
  - `POST /inventario/api/ajustes/executar` (nível `editar`): corpo `{empresa, itens:[{codItem, mascara}] (1..300), naoContados, usuario, senha}`.

### Fluxo do POST

1. Trava global **não bloqueante** (`threading.Lock`): segunda execução simultânea → 409.
2. `oracledb.connect(usuario, senha, dsn)` com as credenciais do corpo. ORA-01017/28000 → 400; outra falha → 503.
3. Confere o nome do banco contra `INV_AJUSTE_BANCO` (se definido) → 409 se divergir.
4. **Recalcula o plano** (nunca confia na tela): linhas pela conexão de leitura; IDs de almoxarifado e saldo da reserva pela conexão de gravação.
5. `FF_SESSION.SET_FORM('INVENTARIO')` → no estoque o `USUARIO` sai `INVENTARIO#I#<login do portal> (portal)`.
6. Por item pedido: `IGNORADO` (sem ajuste, já ajustado, bloqueado, só sobra sem reserva) ou executa os movimentos e faz **commit por item** (erro → rollback só daquele item, `ERRO`).
7. Grava o histórico (**só no fim do laço**, ver risco S1) e devolve `{banco, resumo:{OK,ERRO,IGNORADO}, resultados[]}`.

Movimentos com data do dia (`TRUNC(SYSDATE)`), `OBS = "INVENTARIO PCP - SALDO CONGELADO EM <data>"`. Como as quantidades são diferenças, o que se movimentou depois do congelamento não atrapalha.

### Variáveis de ambiente (só nomes)

`INV_AJUSTES_ARQ` (histórico), `INV_AJUSTE_DSN` (outro banco p/ gravar, ex.: homologação F3ITES), `INV_AJUSTE_BANCO` (nome esperado do banco; trava de segurança),
`INV_AJUSTE_FONTE_TESTE` (JSON no lugar do Oracle; só vale junto com `INV_AJUSTE_DSN`). Relacionadas, em `inventario_rotas.py`: `INV_LEITURA_USER/PASS` (fallback `METAS_DB_USER/PASS`, usuário só-leitura),
`INV_DB_USER/PASS` ou `DB_CONSUMO_*`, `INV_CHAVE_SESSAO`, `INV_SESSAO_MINUTOS`, `INV_PASTA`, `PORTAL_PASSES`, `PORTAL_URL`.
Sem `INV_AJUSTE_DSN`, grava no **mesmo banco do Gerenciador (produção)**.

### Sessão e acesso

Login pelo portal (`/inventario/entrar`, passe `.txt` de uso único) → cookie `inv_sessao` (HMAC, 8 h). Níveis `ver` < `editar` < `excluir`. Sem permissão a resposta é **403, não 401**
(o IIS abriria janela de senha com 401). O nível `editar` é só visual no front; a barreira real é o backend.

## 5. Front (`ajustes.js`)

Fluxo: escolher empresa → **Calcular ajustes** (GET) → tabela com filtro de texto, marcar itens (desabilitado se bloqueado/já ajustado/sem movimento) →
**Executar** abre diálogo pedindo usuário (pré-preenchido `FOCCO3I`) e senha do banco → POST → mensagem de resumo e recálculo automático → tabela de histórico.

- Sem `innerHTML`: tudo via `el()` com `textContent`; **sem XSS identificado**.
- A senha só existe no campo do diálogo e no corpo da requisição; é limpa em sucesso, erro, `finally`, Cancelar e no evento `close`. Não vai para storage.
- A aba não usa `localStorage` próprio (só o `inv_aba` genérico do painel).

## 6. Verificação no Oracle de produção (SELECT)

Conferido e **correto**: tabelas/colunas; `TTP_MOV_ESTQ` 112 = `TRA` "TRANSFERENCIA", 133 = `ACE` "ACERTO DE ESTOQUES"; o par de transferência real da FEST0106 (duas linhas, mesmo `LCTO`, saída só com ORIG, entrada só com DEST, `VALOR` nulo) e o
acerto real da FEST0107 batem com os blocos PL/SQL; `DO_INSERT(PI_DATA IN OUT TMOV_ESTQ)` e `SET_FORM(PI_FORM)` existem e estão VALID, assim como as sequences; reserva 900 (ID 549, empresa 1) e 100 (ID 633, empresa 3) existem, `TP I`, "NAO USAR";
empresa 5 não tem reserva; `VW_INV_ERP` existe/VALID e os literais de `SITUACAO` batem (`QTD_FINAL` sempre nulo em `AGUARDA 3A` e `NAO CONTADO`); `MASCARA` nunca nula (`'-'`); todos os itens do `INV_SALDO` resolvem em `TITENS_EMPR`/`TITENS_ESTOQUE`/`TMASC_ITEM`;
`SQL_SALDO_RESERVA` roda e se comporta como descrito (~11 mil linhas de `TESTQ` na reserva da empresa 1, sem problema de volume). Não há lote nem série nos dados atuais.

**Não verificado** (somente leitura / sem acesso): corpo da trigger `TMOV_ESTQ_BEFINSUPD` e de `DB_EST_MOV_ESTQ`; grants do usuário digitado; execução real dos PL/SQL (feita na homologação F3ITES segundo o docstring); comportamento de `cur.var(int)` como bind de saída;
se o ERP bloqueia a baixa da reserva quando há demanda/requisição pendente (o módulo usa só `SLD_ATUAL`); o `.env` e o `.jsonl`. **Ainda não rodou em produção** (0 movimentos com `INVENTARIO#I#` nos últimos 5 dias).

## 7. Testes

`pytest tests/test_inventario_ajustes.py -q` → **61 passam em 0,37 s** (offline, cursor falso). Cobrem as 4 regras, bordas (terceiros, reserva, 3ª contagem, arredondamento), `montar_plano`, histórico e as duas rotas (permissão, banco esperado, TRA/ACE, rollback por item, ignorados, trava de uma execução por vez).
**Sem cobertura:** linhas duplicadas na entrada, histórico malformado sem campos, falha de `gravar_historico` após commit, falha do `rollback`, divergência plano mostrado × executado, o PL/SQL real, eco da senha no 422.

## 8. Achados e riscos (por prioridade)

### Alta

- **S1/S6 — histórico gravado só depois de todos os itens.** O commit é por item (linha 451), mas o `.jsonl` só no fim (linha 463). Se `gravar_historico` falhar (pasta sem permissão/inexistente, disco), se o `rollback` dentro do `except` levantar (conexão caída, `DPY-4024`) ou se o processo cair no meio, itens já commitados no Focco ficam **sem registro**, e uma nova execução **repete** transferências e acertos (duplicidade real de estoque). A proteção contra duplo lançamento depende exclusivamente desse arquivo. _Sugestão:_ gravar o registro logo após cada commit, proteger o `rollback` e/ou checar duplicidade no próprio Focco pelo `OBS` + item.
- **S2 — credencial do banco no corpo da requisição, por HTTP.** A senha trafega em claro pela rede interna; a rota funciona como proxy de login Oracle (qualquer conta válida, inclusive privilegiada); não há limite de tentativas (erros repetidos geram ORA-28000 e **bloqueiam a conta real do Focco**); o 400 distingue senha errada de conta bloqueada. A única barreira é a sessão `editar` do portal.

### Média

- **S3 — `INV_AJUSTE_FONTE_TESTE` + `INV_AJUSTE_DSN`** montam o plano de um JSON. Se o DSN apontar para produção (ou ficar esquecido) e `INV_AJUSTE_BANCO` não estiver definido, grava ajustes fictícios no banco real. _Sugestão:_ exigir `INV_AJUSTE_BANCO` sempre que a fonte de teste estiver ativa.
- **S4 — plano mostrado ≠ plano executado.** O POST recalcula; a tela não envia versão/quantidades vistas. Reserva consumida por outro, recontagem ou flag `naoContados` diferente alteram o que é gravado. No front, `naoContados` do POST usa o estado **atual** do checkbox, não o do cálculo.
- **S5 — idempotência frágil.** Sem token por requisição; trava só por processo; janela longa entre ler e gravar o histórico (até 300 itens × 120 s); apagar/perder o `.jsonl` libera repetir tudo.
- **L1 — linhas duplicadas** do mesmo `(dep, cod, masc)` são somadas (dobram a correção). Hoje depende de a `VW_INV_ERP` garantir uma linha por chave; nada no código garante.
- **L2 — `ajustados_desde` com `congelado=None`** trata todo o histórico OK do banco como "já ajustado" para sempre; comparação por texto de data entre relógio do servidor da aplicação e do Oracle.
- **L3 — item ajustado e depois recontado fica bloqueado** até novo congelamento (`IGNORADO`); seguro, mas sem como fazer segundo ajuste.
- **Front:** "Marcar todos" ignora o filtro e não respeita o limite de 300 (o POST responde 422 e a tela mostra só "Erro 422", pois `detail` é lista); após erro de rede no POST não há recálculo automático (o usuário não sabe o que foi gravado); Cancelar/ESC não é bloqueado durante a gravação.

### Baixa

- `KeyError` se um registro do `.jsonl` for JSON válido sem `codItem`/`mascara` (500 no GET e POST); máscara/código com espaços; `NAO CONTADO` com saldo ERP negativo gera acerto para zerar.
- Trava global por processo (ineficaz com mais de um worker/serviço); `.jsonl` sem trava entre processos e relido inteiro a cada GET; o 422 do FastAPI devolve o `input` com a `senha` (nenhum `exception_handler` próprio); o 503 devolve texto do Oracle (pode expor host/serviço); `QTDE_ACERTO` lê o saldo sem lock.
- Mensagem "mais de um cadastro de estoque" nunca dispara (a guarda é inofensiva).
- Front: aba aparece se `inv_aba=m7` estiver no `localStorage` mesmo sem nível `editar` (backend barra com 403); não considera `eu.gravacao`; `setInterval` de 300 ms nunca cancelado; códigos de depósito crus em `m.de/m.para/l.dep`; sem paginação; histórico redesenhado a cada clique.
- **SQL injection: nenhum risco encontrado** (tudo com bind). Senha não aparece em log nem no histórico.

### Dúvidas de negócio / pontos de atenção do ERP

- `almox_terceiro` pega por nome (`TERCEIR`) almoxarifados internos `TP I` (ex.: empresa 3 cod 4 `RETORNO DE TERCEIRO`, **ativo**; empresa 5 cod 60). Hoje o `INV_SALDO` só tem terceiros `TP E`, mas o cod 4 da empresa 3 ficaria fora do plano em silêncio se for contado. É o desejado?
- `USUARIO` do estoque tem 70 caracteres e a trigger prefixa `INVENTARIO#I#` (13); `usuario_mov` pode ter até 60 → o sufixo ` (portal)` pode truncar. _Sugestão:_ limitar a 55.
- 8 itens com `INDIC_ESTQ_LOC<>0` (endereçamento): os movimentos não preenchem `ENDEST_ID`; o `DO_INSERT` pode recusar (não testado).
- A reserva usa `SLD_ATUAL`, não o saldo disponível (demanda/requisição pendente).
- Tipos 134 (`TRI`) e 454 (`ACS`) também existem no ERP; o 133 não é o único acerto.

## 9. Sugestão de ordem de correção

1. Gravar histórico por item logo após o commit + proteger o `rollback` (S1/S6).
2. Exigir `INV_AJUSTE_BANCO` quando houver fonte de teste (S3) e enviar do front as quantidades vistas / `naoContados` do cálculo (S4).
3. Limite de tentativas e decisão sobre credencial no corpo / HTTPS (S2).
4. Front: respeitar limite de 300, filtro no "Marcar todos", mostrar detalhe do 422, recalcular após erro de rede.
5. Testes para os itens "sem cobertura" da seção 7.
6. ~~Atualizar o [CLAUDE.md](../CLAUDE.md) (pasta `Inventario/` e este módulo).~~ Feito em 2026-12-09 (parágrafo "Inventário" na Arquitetura).
