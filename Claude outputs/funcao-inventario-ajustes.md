# Inventário — Ajustes no Focco (`Inventario/inventario_ajustes.py`)

Investigação da aba "Ajustes no Focco" do painel do Inventário: regras de negócio, código, rotas, verificação no Oracle,
testes e os achados/riscos abertos antes do primeiro uso em produção. Complementa o
[SDD - App de Contagem de Inventário](<SDD - App de Contagem de Inventário.md>) (RF28).

**Última revisão:** 2026-12-15 — desvio do inventário 12/2026 ([SDD, seção 7.1](<SDD - App de Contagem de Inventário.md>)): item só com a 1ª contagem (2ª copiada) chega como `CONFERIDO` e entra no plano; a aba mostra um aviso (sem bloqueio) para conferir se a 2ª terminou; texto do bloqueio passa a "aguarda decisão". Antes, no mesmo dia: S1/S6 validados como corrigidos, S2 aceito como risco conhecido, novas seções 4.1 (conferências antes de gravar) e 8.1 (cenário "movimento depois do congelamento" validado), regras 5-6 na seção 3 e testes atualizados (seção 7). Antes, 2026-12-09: nomes de funções, SQL, rotas, variáveis de ambiente e links conferidos contra `Inventario/`.

## Índice

- [Inventário — Ajustes no Focco (`Inventario/inventario_ajustes.py`)](#inventário--ajustes-no-focco-inventarioinventario_ajustespy)
  - [Índice](#índice)
  - [1. O que é](#1-o-que-é)
  - [2. Onde mora](#2-onde-mora)
  - [3. Regras de negócio (definidas pelo PCP em 08/12/2026)](#3-regras-de-negócio-definidas-pelo-pcp-em-08122026)
  - [4. Estrutura do código](#4-estrutura-do-código)
    - [Fluxo do POST](#fluxo-do-post)
    - [4.1 Conferências antes de gravar](#41-conferências-antes-de-gravar)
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
    - [8.1 Cenário: movimento lançado depois do congelamento (validado em 2026-12-15)](#81-cenário-movimento-lançado-depois-do-congelamento-validado-em-2026-12-15)
  - [9. Sugestão de ordem de correção](#9-sugestão-de-ordem-de-correção)

Documento de investigação feito em 2026-12-08, por leitura do código, testes offline e consultas **somente SELECT** ao Oracle de produção.
**Atualizado em 2026-12-09:** o inventário antigo (`backend/inventario_rotas.py` e `web/inventario/`) foi removido; `Inventario/` é a única versão
(seção 2 reescrita). Os achados das seções 6 a 9 continuam valendo: o código do módulo não mudou.
**Atualizado em 2026-12-15:** o código recebeu as correções do S1/S6 (histórico por item), a conferência no próprio Focco (`NRO_DOC='INVENTARIO'`), o bloqueio de acerto em item sem movimento e o bloqueio por movimento depois do congelamento; as seções 4, 7 e 8 refletem isso. Nada foi gravado no banco nas investigações (só SELECT). Autoria do código da versão original: commit `e654110` (Alan Silveira, 2026-12-08); o commit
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

| Caminho                                                                                                                                    | Papel                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`Inventario/inventario_ajustes.py`](../Inventario/inventario_ajustes.py)                                                                  | Este módulo (lógica pura + SQL + rotas). Existe **só aqui**.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [`Inventario/inventario_rotas.py`](../Inventario/inventario_rotas.py) (1110 linhas)                                                        | Painel atual; nas linhas ~1074-1078 importa e chama `registrar_rotas_ajustes` dentro de `try/except` (se falhar, só loga "ajustes no Focco desativados").                                                                                                                                                                                                                                                                                                                                              |
| [`Inventario/paginas/js/ajustes.js`](../Inventario/paginas/js/ajustes.js) + [`index.html`](../Inventario/paginas/index.html) (seção `#m7`) | Front da aba.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [`oracle_server.py`](../oracle_server.py) linhas ~405-442 (região `Inventario`)                                                            | Carrega a pasta: `_achar_pasta_inv()` (env `INV_PASTA`, `<raiz>/Inventario`, `<pai>/Pcp/Inventario`), `sys.path.append`, `spec_from_file_location("inventario_portal_rotas", ...)` e `include_router`. O nome alternativo do módulo era necessário só enquanto existia o `backend/inventario_rotas.py`; hoje é inofensivo, e os testes e o `test_paginas_estaticas.py` dependem dele. (O comentário no código, linha ~430, ainda diz que `backend/` tem um `inventario_rotas.py`; está desatualizado.) |
| [`scripts/inventario_teste.py`](../scripts/inventario_teste.py)                                                                            | Modo de teste local (`INV_TESTE=1`, `/invteste`); só desenvolvimento.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [`Inventario/LEIA-ME.txt`](../Inventario/LEIA-ME.txt)                                                                                      | Instalação no portal (IIS/proxy, .env, ordem de uso). Seção "Ajustes no Focco" nas linhas 80-94.                                                                                                                                                                                                                                                                                                                                                                                                       |
| [`tests/test_inventario_ajustes.py`](../tests/test_inventario_ajustes.py), [`tests/_inventario_import.py`](../tests/_inventario_import.py) | Testes offline.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [`scripts/simular_contagens.py`](../scripts/simular_contagens.py)                                                                          | Importa só a constante `SQL_SALDO_RESERVA`.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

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
- **Desvio 12/2026:** item só com a 1ª contagem (`COPIADA_2 = 'S'`, 2ª copiada da 1ª) chega como `CONFERIDO` e **entra** no plano. Por isso a aba e o diálogo de confirmação avisam para conferir se a 2ª contagem terminou antes de gravar (aviso, sem bloqueio, decisão de 15/12/2026).
- `NAO CONTADO` só entra com a opção "incluir não contados" (final = 0).
- Situações finais aceitas: `CONFERIDO`, `DECIDIDO NA 3A`, `ACEITO`.
- Quantidades arredondadas a 3 casas (`r3`). Ordem de execução: transferências antes do acerto.
- **Item + máscara sem nenhum movimento no Focco não recebe acerto** (o saldo inicial é lançado em outra tela): o acerto fica só listado em `semMovimento`, para lançar à mão; as transferências do item continuam valendo.
- **Item com movimento de estoque lançado depois do congelamento até o fim da contagem fica bloqueado** (ver 8.1); movimento só depois da última contagem é apenas listado.
- **Item que já tem movimento com `NRO_DOC='INVENTARIO'` depois do congelamento** é tratado como já ajustado (`jaAjustado` + `lctoFocco`) e não é gravado de novo.

## 4. Estrutura do código

- **Funções puras (testáveis):** `planejar_item`, `montar_plano`, `almox_terceiro`, `limpar_erro_oracle` (extrai o texto útil entre `¬…¬` do erro do ERP),
  `ajustados_desde`, `aplicar_sem_movimento`, `aplicar_conferencia_focco`, `classificar_movimento`, `motivo_inventario`.
- **Histórico:** `gravar_historico`/`ler_historico` em arquivo `.jsonl` (padrão `C:\sites\portal-dados\inventario\ajustes.jsonl`, env `INV_AJUSTES_ARQ`), com lock de threads. `gravar_historico` faz `flush` + `fsync` e é chamado **logo depois do commit de cada item** (função interna `registrar` do POST).
- **SQL:** `SQL_LINHAS_INV` (view `MAZI_CONSUMO.VW_INV_ERP` + `INV_ITEM`), `SQL_ALMOX` (`FOCCO3I.TALMOXARIFADOS`), `SQL_SALDO_RESERVA` (último `ANO_MES` de `TESTQ`, só saldo > 0),
  `SQL_ITEM_IDS` (`TITENS_EMPR` + `TITENS_ESTOQUE`), `SQL_MASC_ID` (`TMASC_ITEM`), `SQL_TEM_MOVIMENTO`, `SQL_JA_NO_FOCCO`, `SQL_CONTAGENS` (`INV_CONTAGEM`) e `SQL_MOV_APOS` (`TMOV_ESTQ`). Tudo com bind.
- **PL/SQL:** `PLSQL_TRANSF` (tipo 112; par saída `S` com `ALMOX_ID_ORIG` e entrada `E` com `ALMOX_ID_DEST`, mesmo `LCTO`) e `PLSQL_ACERTO` (tipo 133; entrada `E`,
  `QTDE` = diferença, `QTDE_ACERTO` = saldo atual + diferença, `VALOR` 0). Ambos gravam `NRO_DOC = 'INVENTARIO'` e chamam `FOCCO3I.DB_EST_MOV_ESTQ.DO_INSERT`, então as triggers do ERP aplicam saldo, custo, bloqueio de negativo e log.
- **Rotas** (`registrar_rotas_ajustes`, recebe `exigir_sessao`, `obter_conexao_leitura`, `dsn_padrao`, `log`, `cab`, `empresas_validas` por parâmetro):
  - `GET /inventario/api/ajustes?empresa=&naoContados=0|1` (nível `editar`): calcula e devolve o plano + histórico (300 mais recentes da empresa).
  - `POST /inventario/api/ajustes/executar` (nível `editar`): corpo `{empresa, itens:[{codItem, mascara}] (1..300), naoContados, usuario, senha}`.

### Fluxo do POST

1. Trava global **não bloqueante** (`threading.Lock`): segunda execução simultânea → 409.
2. `oracledb.connect(usuario, senha, dsn)` com as credenciais do corpo. ORA-01017/28000 → 400; outra falha → 503.
3. Confere o nome do banco contra `INV_AJUSTE_BANCO` (se definido) → 409 se divergir.
4. **Recalcula o plano** (nunca confia na tela): linhas pela conexão de leitura; IDs de almoxarifado e saldo da reserva pela conexão de gravação; depois `aplicar_conferencia_focco(conferir_no_focco(...))` e `conferir_movimentos(...)` (4.1), na conexão de gravação.
5. `FF_SESSION.SET_FORM('INVENTARIO')` → no estoque o `USUARIO` sai `INVENTARIO#I#<login do portal> (portal)`.
6. Item repetido no pedido só vale a primeira vez. Por item pedido: `IGNORADO` (sem ajuste, já ajustado, já no Focco, bloqueado, só acerto sem movimento, só sobra sem reserva) ou executa os movimentos e faz **commit por item** (erro → rollback só daquele item, `ERRO`).
7. **Logo depois de cada item** (`registrar`), grava o histórico com `fsync`. Se `gravar_historico` levantar `OSError`, ou se o `rollback` falhar (conexão caiu), os itens seguintes viram `IGNORADO` ("Não processado: …"). Devolve `{banco, resumo:{OK,ERRO,IGNORADO}, resultados[]}`.

Movimentos com data do dia (`TRUNC(SYSDATE)`), `OBS = "INVENTARIO PCP - SALDO CONGELADO EM <data>"`. Como as quantidades são diferenças, o que se movimentou depois do congelamento não atrapalha.

### 4.1 Conferências antes de gravar

O GET e o POST usam as mesmas funções, então o que a tela mostra como bloqueado é o que o POST ignora.

1. **Já lançado no Focco** (`conferir_no_focco`, `SQL_JA_NO_FOCCO`): item + máscara com movimento `NRO_DOC='INVENTARIO'`, `DT >= TRUNC(congelamento)` e `DT_SIST >= congelamento` → `jaAjustado` com `lctoFocco`. **Não depende do arquivo de histórico.** Confirmado na homologação: o `NRO_DOC` e o usuário `INVENTARIO#I#…` persistem nos movimentos gravados.
2. **Sem movimento no Focco** (`SQL_TEM_MOVIMENTO`): só para itens com acerto (ACE); o acerto sai do plano e vai para `semMovimento`.
3. **Movimento depois do congelamento** (`conferir_movimentos`, `SQL_CONTAGENS` + `SQL_MOV_APOS`): ver 8.1.

Ordem no plano: histórico (`ajustados_desde`) → Focco (1 e 2) → movimentos (3). Itens já ajustados ou bloqueados não passam por consultas seguintes.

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

`pytest tests/test_inventario_ajustes.py tests/test_inventario_ajustes_validacao.py -q` → **81 testes** (69 + 12; offline, cursor falso, ~1 s). Em 2026-12-15, fora do Windows, `test_arquivo_historico_padrao` falha só porque compara um caminho `C:\…` — no Windows passa.
Cobrem as 4 regras, bordas (terceiros, reserva, 3ª contagem, arredondamento), `montar_plano`, histórico, as duas rotas (permissão, banco esperado, TRA/ACE, rollback por item, ignorados, trava de uma execução por vez) e movimento depois do congelamento (`classificar_movimento`, bloqueio, reserva/terceiros).
**`test_inventario_ajustes_validacao.py` (2026-12-15)** reaproveita o ambiente falso do outro arquivo e cobre: histórico gravado logo após cada commit (ordem commit → histórico); falha do histórico (`OSError`) e do `rollback` parando os itens seguintes; item já no Focco sem histórico (`lctoFocco`); item repetido no pedido; item sem movimento (ACE sai, TRA fica); nota retroativa lançada durante a contagem (bloqueia e não grava); movimento antes da 1ª contagem (bloqueia); só depois da última (apenas lista); um movimento `DEPOIS` não libera outro `DURANTE`; e que `SQL_MOV_APOS` filtra por `DT_SIST` e `SQL_JA_NO_FOCCO` por `NRO_DOC`.
**Sem cobertura:** linhas duplicadas na entrada, histórico malformado sem campos, o PL/SQL real, eco da senha no 422, contagem com relógio do coletor errado (8.1), volume/tempo de `SQL_MOV_APOS` num inventário grande.

## 8. Achados e riscos (por prioridade)

### Alta

- ~~**S1/S6 — histórico gravado só depois de todos os itens.**~~ **Corrigido e validado em 2026-12-15.** O histórico agora é gravado com `fsync` logo depois do commit de cada item; `OSError` no histórico ou falha do `rollback` param os itens seguintes; item repetido no pedido vale uma vez; e há uma segunda proteção que olha o próprio Focco (`NRO_DOC='INVENTARIO'`, 4.1), independente do arquivo. Verificado por testes (`test_inventario_ajustes_validacao.py`) e na homologação (o `NRO_DOC` persiste). **Resíduo aceitável:** uma queda entre o commit e o `fsync` fica coberta só pela conferência no Focco; um `commit` que falhe depois de já ter sido efetivado no servidor é registrado como `ERRO`, e a conferência no Focco evita regravar.
- **S2 — credencial do banco no corpo da requisição, por HTTP. Risco conhecido, aceito (decisão do usuário, 2026-12-15).** A senha trafega em claro pela rede interna; a rota funciona como proxy de login Oracle (qualquer conta válida, inclusive privilegiada); não há limite de tentativas (erros repetidos geram ORA-28000 e **bloqueiam a conta real do Focco**); o 400 distingue senha errada de conta bloqueada. A única barreira é a sessão `editar` do portal. Não será corrigido; reavaliar se o acesso ao painel for ampliado.

### Média

- **S3 — `INV_AJUSTE_FONTE_TESTE` + `INV_AJUSTE_DSN`** montam o plano de um JSON. Se o DSN apontar para produção (ou ficar esquecido) e `INV_AJUSTE_BANCO` não estiver definido, grava ajustes fictícios no banco real. _Sugestão:_ exigir `INV_AJUSTE_BANCO` sempre que a fonte de teste estiver ativa.
- **S4 — plano mostrado ≠ plano executado.** O POST recalcula; a tela não envia versão/quantidades vistas. Reserva consumida por outro, recontagem ou flag `naoContados` diferente alteram o que é gravado. No front, `naoContados` do POST usa o estado **atual** do checkbox, não o do cálculo.
- **S5 — idempotência frágil (reduzido em 2026-12-15).** Sem token por requisição e a trava é só por processo. A janela entre ler e gravar o histórico acabou (é por item) e apagar o `.jsonl` já não libera repetir: a conferência no Focco (4.1) segura.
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

### 8.1 Cenário: movimento lançado depois do congelamento (validado em 2026-12-15)

O comentário acima de `SQL_CONTAGENS` descreve: nota lançada durante a contagem com o material contado junto → ajuste em dobro, porque o saldo congelado não inclui a nota e a contagem física sim.

**Como funciona** (`conferir_movimentos`): para cada item com movimento a gravar (e não já ajustado/bloqueado), lê os movimentos de `TMOV_ESTQ` com `DT_SIST` depois do congelamento, exceto `NRO_DOC='INVENTARIO'`, reserva e terceiros. Compara cada um com a primeira e a última contagem do item (`INV_CONTAGEM`, não canceladas) e classifica em `ANTES`, `DURANTE`, `DEPOIS` ou `SEM CONTAGEM`. Qualquer um que **não** seja `DEPOIS` bloqueia o item ("movimento depois do congelamento (conferir e ajustar à mão)"); `DEPOIS` só é listado em `movAposCongelamento`. O POST usa as mesmas funções, então o item bloqueado nunca é gravado.

**Verificado:**

- Nota retroativa lançada durante a contagem bloqueia e nada é gravado; antes da 1ª contagem bloqueia; só depois da última apenas lista; um `DEPOIS` não libera um `DURANTE` (testes novos).
- O filtro é por `DT_SIST` (hora do lançamento), **não** por `DT`: na produção, 7 de 7.751 movimentos dos últimos 30 dias na empresa 1 tinham `DT` anterior ao `DT_SIST`, e `DT_SIST` nunca veio nulo. Um filtro por `DT` deixaria essas notas passarem.
- Primeira e última contagem são do item inteiro, não por depósito: pode bloquear a mais, mas não deixa passar o que devia bloquear.
- Homologação (2026-12-15): 1 congelamento (empresa 1, 1.806 linhas, uma só `DT_CONGELADO`), 1 contagem; os únicos movimentos depois do congelamento eram do próprio portal (`NRO_DOC='INVENTARIO'`), corretamente fora da lista de movimentos externos.

**Lacunas conhecidas:**

1. **Relógio do coletor.** `DT_REGISTRO` vem do celular (`dtRegistro` enviado pelo app). Com o relógio atrasado, a "última contagem" fica antes da real e um movimento que devia bloquear vira `DEPOIS` (só listado). Sugestão: usar `GREATEST(DT_REGISTRO, DT_SYNC)` (hora do servidor) como limite superior. Na homologação os dois diferem em segundos.
2. **Nota lançada tarde.** Material que entrou e foi contado, com a nota lançada depois da última contagem, cai em `DEPOIS` e o ajuste sai em dobro. É aceito no comentário do código; o almoxarife deve conferir a lista `movAposCongelamento` mesmo nos itens não bloqueados.
3. **Uma data de congelamento por empresa** (`MAX(DT_CONGELADO)`). Hoje só existe uma; um congelamento parcial posterior deixaria passar movimentos entre as duas datas.
4. **Volume.** A consulta roda por item, em sequência, no GET e no POST. A produção não tem inventário (`INV_SALDO` e `INV_CONTAGEM` vazias em 2026-12-15), então o tempo num inventário real não foi medido.
5. Item que não existe no cadastro (`ids_item` falha) é pulado aqui e só dá `ERRO` na gravação.

## 9. Sugestão de ordem de correção

1. ~~Gravar histórico por item logo após o commit + proteger o `rollback` (S1/S6).~~ Feito e validado em 2026-12-15.
2. Exigir `INV_AJUSTE_BANCO` quando houver fonte de teste (S3) e enviar do front as quantidades vistas / `naoContados` do cálculo (S4).
3. ~~Limite de tentativas e decisão sobre credencial no corpo / HTTPS (S2).~~ Aceito como risco conhecido em 2026-12-15.
   3a. Usar `DT_SYNC` como limite da última contagem em 8.1 (lacuna 1).
4. Front: respeitar limite de 300, filtro no "Marcar todos", mostrar detalhe do 422, recalcular após erro de rede.
5. Testes para os itens "sem cobertura" da seção 7.
6. ~~Atualizar o [CLAUDE.md](../CLAUDE.md) (pasta `Inventario/` e este módulo).~~ Feito em 2026-12-09 (parágrafo "Inventário" na Arquitetura).
