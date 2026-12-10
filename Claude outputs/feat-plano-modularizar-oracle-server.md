# Plano — Dividir o `oracle_server.py` em infraestrutura (`oracle_server.py`) e Gerenciador (`main.py`)

Plano e registro da divisão de 2026-10-27 do backend em dois arquivos: [`oracle_server.py`](../oracle_server.py)
(infraestrutura: env, pool, `db_cursor`, logs, `app`, middlewares, `/api/health`) e `main.py` (rotas e regras do
Gerenciador, hoje em [`backend/main.py`](../backend/main.py)). Traz as regras de dependência entre os dois, como
verificar e o estado reconciliado com o código em 2026-10-29 e em 2026-12-09.

**Última revisão:** 2026-12-09 — caminhos atualizados para `backend/main.py`, `iniciar.bat` removido, imports reais do `main.py` (`_build_dsn`), pendências de 10.6 reconferidas, links e nova seção 11.

## Índice

- [1. Resumo executivo](#1-resumo-executivo)
- [2. Restrições (o que não pode quebrar)](#2-restrições-o-que-não-pode-quebrar)
  - [2.1 Funções externas (Painel de Metas e outras)](#21-funções-externas-painel-de-metas-e-outras)
  - [2.2 Armadilha do `__main__` (por que o alias é obrigatório)](#22-armadilha-do-__main__-por-que-o-alias-é-obrigatório)
  - [2.3 Quem importa o `oracle_server` hoje](#23-quem-importa-o-oracle_server-hoje)
  - [2.4 Caminhos relativos ao arquivo](#24-caminhos-relativos-ao-arquivo)
- [3. O que vai para cada arquivo](#3-o-que-vai-para-cada-arquivo)
- [4. Regra de dependência (para manter assim)](#4-regra-de-dependência-para-manter-assim)
- [5. Riscos](#5-riscos)
- [6. Rollback](#6-rollback)
- [7. Como verificar](#7-como-verificar)
- [8. Decisões tomadas e pendências](#8-decisões-tomadas-e-pendências)
- [9. Execução (2026-10-27)](#9-execução-2026-10-27)
- [10. Estado em 2026-10-29](#10-estado-em-2026-10-29)
  - [10.4 Etiqueta e Inventário no núcleo (decidido)](#104-etiqueta-e-inventário-no-núcleo-decidido)
  - [10.6 Fora do escopo deste documento (só levantamento, nada editado)](#106-fora-do-escopo-deste-documento-só-levantamento-nada-editado)
- [11. Estado em 2026-12-09](#11-estado-em-2026-12-09)

> **Nota (2026-12-09): pastas reorganizadas.** Desde 2026-12-07 o `main.py` mora em [`backend/main.py`](../backend/main.py);
> o `oracle_server.py` continua na raiz. Onde este plano diz `main.py`, leia `backend/main.py`; `python main.py` hoje é
> `python backend/main.py`. O `iniciar.bat` citado abaixo foi removido do repositório (commit `ddcf67b`); os demais
> pontos de entrada (NSSM, `.vscode/launch.json`) continuam em `oracle_server.py`. Detalhes na seção 11.

Data do levantamento: 2026-10-27 (revisão 2 no mesmo dia). Fonte: leitura de `oracle_server.py` (4772 linhas, 229
definições de nível superior), `tests/`, `iniciar.bat`, `servico/instalar_servico.bat`, `.vscode/launch.json`,
`CLAUDE.md`, `.claude/skills/` e do contrato do Painel de Metas (`painel_metas_rotas.py`).

**Pedido:** hoje todo o backend mora em um arquivo só. Separar em **dois arquivos**, sem mudar comportamento:
um que gerencia conexões, logs e o app (estável, reutilizável por funções externas) e outro com o projeto
Gerenciador (rotas e regras de negócio, o que se edita no dia a dia).<br/>
**Status (2026-10-27):** **implementado e verificado offline** (seção 9); falta a validação na máquina do servidor
(`pytest` ao vivo + reinício do serviço, seção 7.3).<br/>
**Reconciliação com o código (2026-10-29):** ver a seção 10 ("Estado em 2026-10-29"), com os números reais e as
divergências em relação a este plano. Os números e tabelas das seções 1 a 8 são os **do momento da divisão** (histórico).

> **Histórico das decisões.** A revisão 1 deste plano propunha um pacote `rotas/` com 17 módulos e um objeto de
> injeção `N`. Um piloto (Roteiros + Empresas) foi feito e **revertido a pedido** (regras de negócio a amadurecer).
> Ao retomar, a decisão foi **dois arquivos, não vários módulos**: um que o usuário edita (`main.py`) e um que todos
> reutilizam (`oracle_server.py`). A revisão 1 fica descartada; sobrou só a lição da seção 2.2.

> **Nível de confiança.** A divisão é mecânica (as linhas foram movidas sem alterar o corpo das funções) e foi
> checada por inventário de rotas, `pyflakes` e testes offline. **Não foi testada contra o Oracle real nem sob o
> serviço NSSM**; isso só roda na máquina do servidor.

---

## 1. Resumo executivo

| #   | Decisão / achado                                                                                                                                                                                                                             | Impacto                                                 | Esforço |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------- |
| 1   | `oracle_server.py` = infraestrutura (env, pool, `db_cursor`, logs, `app`, middlewares, `rota_api`, `/api/health`, `iniciar()`) **+ carregamento do `/metas`** (projeto separado), ~460 linhas (hoje 632, com as rotas de Etiqueta; seção 10) | Estável; sem regra de negócio; reutilizável             | Baixo   |
| 2   | `main.py` = Gerenciador (todas as rotas, CTEs, BOM, Carga Máquina, estáticos/PWA, 404; **sem** o `/metas`), ~4400 linhas (hoje 4462)                                                                                                         | É o arquivo que se edita; rota nova vai aqui            | Médio   |
| 3   | `python oracle_server.py` continua válido (alias em `sys.modules`); `python main.py` também                                                                                                                                                  | NSSM, `iniciar.bat`, watchdog e `.vscode` **não mudam** | —       |
| 4   | Funções externas seguem recebendo `db_cursor`/`log_evento` por parâmetro (padrão do `/metas`)                                                                                                                                                | Contrato com o que já existe fica intacto               | —       |
| 5   | Só `main.py` importa o `oracle_server` (`from oracle_server import app, db_cursor, ...`)                                                                                                                                                     | Dependência em um sentido só; sem import circular       | —       |
| 6   | Rotinas de startup do Gerenciador entram em `ao_iniciar` (lista no núcleo), executada pelo `lifespan` depois do pool                                                                                                                         | O núcleo não conhece rotas                              | Baixo   |
| 7   | Testes: `conftest.py` faz `import main`; os que fazem `monkeypatch` em regras de negócio apontam para `main`                                                                                                                                 | 4 arquivos de teste ajustados                           | Baixo   |

---

## 2. Restrições (o que não pode quebrar)

### 2.1 Funções externas (Painel de Metas e outras)

A região `Painel de Metas dos Representantes (/metas)` localiza `painel_metas_rotas.py` (por `METAS_PASTA` ou subindo
as pastas) e chama `app.include_router(criar_router_metas(db_cursor, log_evento))`. O contrato é: **o núcleo entrega
`db_cursor` e `log_evento` prontos; o módulo externo não conhece o pool.** As demais funções externas também recebem
`db_cursor` por parâmetro (confirmado pelo usuário). Nada disso muda: `db_cursor` e `log_evento` continuam com a mesma
assinatura, agora em `oracle_server.py`, e o carregamento do `/metas` **vive no `oracle_server.py`**: o painel é um projeto separado que só reaproveita a conexão e os logs, então não pertence ao `main.py` (que é só o Gerenciador). Correção da revisão 2, a pedido do usuário em 2026-10-28.

### 2.2 Armadilha do `__main__` (por que o alias é obrigatório)

Rodando `python oracle_server.py`, o arquivo é o módulo `__main__`. Se o `main.py` fizer `from oracle_server import ...`
sem cuidado, o Python carrega o arquivo **de novo** como `oracle_server`: segundo `app`, segundo `load_env`, segundo
pool. Solução (bloco final de `oracle_server.py`):

```python
if __name__ == "__main__":
    sys.modules.setdefault("oracle_server", sys.modules["__main__"])   # alias ANTES do import
    import main            # registra rotas/estáticos no app; main faz "from oracle_server import ..."
    iniciar()              # uvicorn.run(app, ...)
```

Com o alias, o `from oracle_server import ...` do `main` encontra o módulo em execução, já com tudo definido (o bloco
está no fim do arquivo). Rodando `python main.py`, o `main` é o `__main__` e importa o `oracle_server` uma única vez,
normalmente. Em ambos os casos há **um** `app` e **um** pool (verificado, seção 9).

### 2.3 Quem importa o `oracle_server` hoje

| Quem                                  | O que usa                                                                                                          | Ajuste                                  |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------- |
| `iniciar.bat`, `instalar_servico.bat` | `python oracle_server.py` (NSSM `AppParameters oracle_server.py`)                                                  | nenhum                                  |
| `tests/conftest.py`                   | `from oracle_server import app`                                                                                    | `import main` antes (registra as rotas) |
| `tests/test_extrato_item.py`          | `from oracle_server import db_cursor`                                                                              | nenhum (`db_cursor` é infra)            |
| `tests/test_estoque_analise.py`       | `import oracle_server as srv` + `monkeypatch` em `_est_*`, `ESTOQUE_ANALISE_CACHE_TTL_S`                           | `import main as srv`                    |
| `tests/test_carga_maquina_json.py`    | `monkeypatch` em `CARGA_DADOS_DIR`, `CONFIG_PATH`, `_config_cache`; usa `SENHA_FATURAMENTO_MENSAL`, `_save_config` | `import main as oracle_server`          |
| `tests/test_endpoints.py`             | `from oracle_server import SENHA_FATURAMENTO_MENSAL`, `_avaliar_regras_vinculo`                                    | `from main import ...`                  |

Como os nomes movem **inteiros** para o `main` (sem renomear), o ajuste dos testes é só trocar o módulo.

### 2.4 Caminhos relativos ao arquivo

`Path(__file__).resolve().parent / "data" / ...` e `LOG_DIR` continuam corretos: os dois arquivos ficam na mesma
pasta. (Era um problema só na revisão 1, com subpasta.) Os `directory="public/..."` dos `app.mount` seguem relativos ao
diretório de trabalho, como antes.

> **Nota (2026-12-09):** isso mudou com a reorganização de 2026-12-07. O `main.py` está em `backend/` e usa
> `RAIZ_PROJETO = Path(__file__).resolve().parent.parent` para achar `data/`, `.env` e `web/`; o `oracle_server.py`
> (raiz) põe `backend/` no `sys.path` antes do `import main`, e o `main.py` põe a raiz no `sys.path` antes do
> `from oracle_server import ...`. Os `app.mount` não usam mais `public/` nem caminho relativo: `/css` e `/js` procuram nas
> pastas `web/<app>/` (`_raizes_web`), `/vendor` e `/icons` em `web/shared/`, todos com caminho absoluto a partir de `_WEB`.

---

## 3. O que vai para cada arquivo

| Região do arquivo original                                                                                    | Linhas (orig.)   | Destino                                                                            |
| ------------------------------------------------------------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------- |
| IMPORTS, `load_env`, variáveis `DB_*`/pool                                                                    | 3–75             | `oracle_server.py`                                                                 |
| Variáveis de negócio (`SITUACAO_ORDEM_MAP`, `COD_ITEM_EXCLUIDO_FATURAMENTO`, `FALTAS_*`, `ESTOQUE_ANALISE_*`) | 76–90            | `main.py`                                                                          |
| Config operacional (`config.json`, Carga Máquina)                                                             | 93–116           | `main.py`                                                                          |
| Logs                                                                                                          | 118–185          | `oracle_server.py`                                                                 |
| Oracle (pool, `get_connection`, `db_cursor`, `lifespan`)                                                      | 187–284          | `oracle_server.py` (+ `ao_iniciar`)                                                |
| App e middlewares                                                                                             | 286–351          | `oracle_server.py`                                                                 |
| Arquivos estáticos e PWA                                                                                      | 353–423          | `main.py`                                                                          |
| Helpers (`rota_api`, datas)                                                                                   | 425–476          | `oracle_server.py`                                                                 |
| Raiz, `/m`, devtools, handler 404                                                                             | 479–510, 547–554 | `main.py`                                                                          |
| `/api/health`                                                                                                 | 511–546          | `oracle_server.py` (usa `_pool`/`get_connection`; o watchdog depende dele)         |
| CTEs, BOM, todas as `Rotas: *`, Nome empresas                                                                 | 557–4728         | `main.py`                                                                          |
| Painel de Metas (`/metas`)                                                                                    | 4730–4762        | **`oracle_server.py`** (projeto separado; só reaproveita `db_cursor`/`log_evento`) |
| Bloco `__main__`                                                                                              | 4764–4772        | `oracle_server.py` (`iniciar()` + alias) e `main.py` (`if __name__ == "__main__"`) |

> **Atualização 2026-10-29:** a tabela acima é a de destino **na divisão**; as linhas originais já não existem. As regiões
> que surgiram depois estão na seção 10.3, e as rotas de Etiqueta ficaram no `oracle_server.py` (10.4).

Único acoplamento do núcleo com uma rota: `lifespan` chamava `iniciar_rotina_limpeza_controle_ordens()` (Controle de
Ordens). Passou a executar `for f in ao_iniciar: f()`, e o `main.py` faz `ao_iniciar.append(iniciar_rotina_limpeza_controle_ordens)`
logo após definir a função.

Nomes que o `main.py` importa do núcleo (resultado do `pyflakes`, sem nome indefinido): `app`, `ao_iniciar`,
`db_cursor`, `log_evento`, `log_excecao`, `rota_api`, `_fmt_data_br`, `_linhas_com_datas_str`, `_ts_ms`.

---

## 4. Regra de dependência (para manter assim)

1. `oracle_server.py` **não** importa `main` no topo; só dentro do `if __name__ == "__main__"` (e depois de tudo definido).
2. `main.py` importa do `oracle_server` apenas o que é infraestrutura. Regra de negócio nova nunca vai para o núcleo.
3. Funções externas continuam recebendo `db_cursor`/`log_evento` por parâmetro; não fazem `import oracle_server`.
4. Rota nova: `def` (nunca `async def`), `@app.get(...)` + `@rota_api` + `with db_cursor() as ...`, **no `main.py`**.
5. O que for útil a qualquer função externa (helper de conexão, de log, de resposta) entra no núcleo; o que depende de
   tabela/regra do ERP entra no `main.py`.

---

## 5. Riscos

| Risco                                                                                                       | Mitigação                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rota some ou muda de método/caminho                                                                         | `tests/inventario_rotas.py` antes/depois (75 = 75, idêntico; hoje o total é 77, seção 10)                                                                                                               |
| Nome global esquecido (`NameError` só em runtime)                                                           | `pyflakes` nos dois arquivos: zero nome indefinido; original também era limpo                                                                                                                           |
| Dois `app`/dois pools por carregar o arquivo duas vezes                                                     | Alias em `sys.modules` (2.2); verificado com `runpy` (um módulo `oracle_server`, mesmo `app`)                                                                                                           |
| Nome `main` genérico: outro `main.py` antes no `sys.path` (ex.: pasta do `/metas`) seria importado no lugar | O `import main` acontece antes de qualquer `sys.path.insert` (o do `/metas` é feito dentro do próprio `main`); se aparecer colisão, renomear para `gerenciador.py` (uma linha em cada arquivo + testes) |
| Testes que parcheiam nomes no módulo errado                                                                 | Os 4 arquivos de teste foram reapontados; `from main import X` / `setattr(main, ...)` conferidos com `hasattr`                                                                                          |
| Serviço reiniciar com import quebrado                                                                       | Validar na máquina do servidor antes de reiniciar o serviço; watchdog reinicia em 3 min; reverter = `git checkout` dos arquivos                                                                         |
| Edição futura colocar regra no núcleo ou importar `oracle_server` de fora                                   | Regras da seção 4 + CLAUDE.md                                                                                                                                                                           |

---

## 6. Rollback

Dois arquivos novos/alterados: restaurar o `oracle_server.py` anterior (`git checkout -- oracle_server.py`) e apagar
`main.py`. Os testes voltam com `git checkout -- tests/`. Nenhum dado em `data/` e nenhum script de serviço foi alterado.

---

## 7. Como verificar

### 7.1 Inventário de rotas (sem Oracle)

`python tests/inventario_rotas.py > depois.txt` e comparar com o inventário do código anterior. Detalhe: o FastAPI
recente guarda `include_router` como nó e não achata `app.routes`; o script desce nesses nós. Esperado na divisão: 75 entradas,
diferença zero. (Hoje o script imprime `# total=77`; ver 10.2.)

### 7.2 Estática

`python -m pyflakes oracle_server.py main.py` e `python -m py_compile oracle_server.py main.py`
(hoje: `oracle_server.py backend/main.py`).

### 7.3 Suíte ao vivo e serviço (**só na máquina do servidor**)

```bash
python tests/inventario_rotas.py          # 77 hoje (75 na divisão)
SNAPSHOT_PHASE=after pytest tests -q      # comparar com o snapshot "before" do código anterior
nssm restart GerenciadorMazi              # ou Restart-Service GerenciadorMazi
```

Depois: `GET /api/health` = 200; `logs/servico-stdout.log` sem `ImportError`/`NameError`; abrir Estoque, Ordens,
Carga Máquina e a Lista de Faltas; `SELECT COUNT(*) FROM v$session WHERE UPPER(username) = UPPER('MAZI_CONSULTA')` na
faixa do pool (1 a 20), nunca o dobro; limpeza do Controle de Ordens segue disparando (linha no log no startup).

---

## 8. Decisões tomadas e pendências

| #   | Pergunta                                                               | Decisão                                                                                                                                 |
| --- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Quantos arquivos?                                                      | **Dois** (`oracle_server.py` infra, `main.py` Gerenciador), não um pacote de módulos                                                    |
| D2  | `montar_ctes` fica no núcleo?                                          | Não: vai para o `main.py` (é regra/SQL do ERP, não infraestrutura)                                                                      |
| D3  | Falha ao carregar o Gerenciador                                        | O serviço não sobe (um `ImportError` no `main`), em vez de subir sem a API; `/metas` segue tolerante                                    |
| D4  | Testes: reapontar ou alias?                                            | Reapontar para `main`                                                                                                                   |
| D5  | Outras funções externas além do `/metas`                               | Recebem `db_cursor` por parâmetro; **nomes/pastas não informados** — conferir que nenhuma faz `import oracle_server` esperando as rotas |
| D6  | Senhas fixas no código (faturamento, controle de ordens) para o `.env` | Fora do escopo; abrir item em [Ações pendentes](<../Ações pendentes.md>)                                                                |
| D7  | Renomear `main.py` (nome genérico)                                     | Mantido `main.py`; renomear só se aparecer colisão (risco na seção 5)                                                                   |

---

## 9. Execução (2026-10-27)

### 9.1 O que mudou nos arquivos

- `oracle_server.py` (4772 → ~430 linhas): infraestrutura; ganhou `ao_iniciar`, `iniciar()` e o alias no `__main__`;
  perdeu imports que só o Gerenciador usava.
- `main.py` (novo, ~4400 linhas): corpo das funções **idêntico ao original**; cabeçalho de imports, `from oracle_server
import (...)`, `ao_iniciar.append(...)` e `if __name__ == "__main__"` são as únicas linhas novas.
- `tests/conftest.py`, `test_estoque_analise.py`, `test_carga_maquina_json.py`, `test_endpoints.py`: troca de módulo.
- `tests/inventario_rotas.py` (novo).
- [`CLAUDE.md`](../CLAUDE.md) (seção "Backend: dois arquivos…" e o aviso de reinício) e as skills
  [`novo-endpoint`](../.claude/skills/novo-endpoint/SKILL.md) e [`testes`](../.claude/skills/testes/SKILL.md).

### 9.2 Verificado aqui (sem Oracle)

| Verificação                                                              | Resultado                                                                                                                              |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Inventário de rotas, código original × novo                              | **75 = 75, diff vazio**                                                                                                                |
| `pyflakes` nos dois arquivos                                             | Zero avisos (original também zero); imports não usados removidos                                                                       |
| `py_compile`                                                             | ok                                                                                                                                     |
| `test_estoque_analise.py`, parte offline (59 testes), original × novo    | 59 passed nos dois                                                                                                                     |
| `test_carga_maquina_json.py` (31 testes, pool simulado), original × novo | 31 passed nos dois (roda o `lifespan` e o gancho `ao_iniciar`)                                                                         |
| `runpy` de `oracle_server.py` como `__main__` (uvicorn simulado)         | 1 módulo `oracle_server`; `main.app is oracle_server.app`; rotas presentes; gancho `iniciar_rotina_limpeza_controle_ordens` registrado |
| `runpy` de `main.py` como `__main__`                                     | uvicorn recebe o `app` com as 75 rotas                                                                                                 |
| Todo nome que os testes importam ou parcheiam existe em `main`           | sim (`hasattr`)                                                                                                                        |

### 9.3 Não verificado

Consultas reais no Oracle; `pytest` ao vivo (`test_endpoints.py`, `test_extrato_item.py`, parte ao vivo da Análise de
Estoque); comportamento sob NSSM; funções externas além do `/metas`. Checklist na seção 7.3.

### 9.4 Pendências

Redação original: apagar a pasta `rotas/` (herdada do piloto descartado), validar na máquina do servidor e informar as
funções externas (D5). Situação em 2026-10-29:

| Pendência                                                                  | Situação                                                                                                     |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Apagar a pasta `rotas/`                                                    | **Feito**: a pasta não existe mais na raiz.                                                                  |
| Validar na máquina do servidor (`pytest` ao vivo + reinício NSSM, 7.3)     | **Em aberto, não verificável daqui** (exige Oracle e o serviço). Rodar depois das mudanças de 10-27 a 10-29. |
| Informar as funções externas (D5)                                          | **Em aberto**: nenhum outro módulo externo foi identificado no repositório além do `/metas`.                 |
| Decidir o lugar das rotas de Etiqueta (núcleo "sem regra de negócio")      | **Decidido em 2026-12-09: fica no núcleo** (ver 10.4).                                                                 |
| Referências que ainda citam `oracle_server.py` (skill `testes`, CLAUDE.md) | **Em aberto** em 10-29 (ver 10.6). **Resolvido em 2026-12-09** (ver seção 11).                               |

---

## 10. Estado em 2026-10-29

Levantamento sobre o código atual (`wc -l`, `#region`, `tests/inventario_rotas.py`, cabeçalhos dos arquivos). Nada que
exija Oracle ou serviço foi executado.

### 10.1 Tamanhos

| Arquivo            | Na divisão (10-27/28) | Hoje (10-29) |
| ------------------ | --------------------- | ------------ |
| `oracle_server.py` | ~430 (revisão: ~460)  | **632**      |
| `main.py`          | ~4400                 | **4462**     |

O aumento do `oracle_server.py` vem das duas regiões de Etiqueta (10.4); o do `main.py`, das rotas novas (10.3). Segundo o
`git log`, o `main.py` entra no histórico no commit `d059b36` (2026-10-29), o mesmo em que aparecem as rotas de Etiqueta
no `oracle_server.py`; os dois arquivos estão sem alteração pendente no `git status`.

### 10.2 Rotas

`python tests/inventario_rotas.py` imprime `# total=77`: **73 rotas HTTP + 4 `Mount`** (`/css`, `/icons`, `/js`,
`/vendor`). Não há inventário antigo salvo, então a diferença para os 75 da divisão não foi reconciliada rota a rota; é
compatível com o que entrou depois (Calendário de Máquinas, Controle de Ordens, Etiqueta). Nesta máquina o script avisou
`painel_metas_rotas.py nao encontrado ... /metas desativado`, então as rotas do `/metas` **não** estão nos 77.

### 10.3 Regiões atuais

`oracle_server.py` (10): IMPORTS, Variáveis globais, Logs, Oracle (pool e conexões), App e middlewares, Helpers, Health
check, Painel de Metas (`/metas`), **Etiqueta PCP**, **Etiqueta Loja do Mecânico**, Execucao.

`main.py` (22): IMPORTS, Variáveis do Gerenciador, Config operacional, Arquivos estáticos e PWA, Rotas: raiz/mobile/pg404,
CTEs de views, Helpers de BOM, Rotas: PPCP, Estrutura (BOM), Roteiros, Fiscal, Perfil do Item, Extrato de Item, Estoque,
Análise de Estoque, Pedidos de Venda, Pedidos de Compra, Suprimentos (Lista de Faltas), Ordens de Produção, **Controle de
Ordens (PCP / Almoxarife)**, Carga Máquina, **Calendário de Máquinas (PPCP)**, Nome empresas.

A tabela de destino da seção 3 segue correta no essencial (infra no núcleo, todo o resto no `main.py`). Diferenças: Calendário
de Máquinas e Controle de Ordens são regiões novas do `main.py` (a região "Variáveis do Gerenciador" também agrega as
constantes `ESTOQUE_ANALISE_*`), e a **Etiqueta** foi para o `oracle_server.py`.

### 10.4 Etiqueta e Inventário no núcleo (decidido)

O documento (seção 1, linha 1) e o `CLAUDE.md` descrevem o `oracle_server.py` como "sem regra de negócio". Hoje ele contém,
além do `/metas`, duas rotas de aplicação: `GET /api/etiqueta-pcp/item` (consulta `FOCCO3I.TITENS`/`TITENS_EMPR` com
`ETIQUETA_EMPR_ID`, default 3, e lê o EAN de uma planilha `CODIGOS.xlsx` com cache por mtime, via `zipfile`/`xml.etree`) e
`GET /api/etiqueta-comercial/item` (Loja do Mecânico). Ambas usam `db_cursor()` e `rota_api` e atendem páginas externas em
`C:\sites\portal\...`. São SQL contra tabelas do ERP, o que a regra 5 da seção 4 manda pôr no `main.py`. Têm a mesma
motivação do `/metas` (serviço de outro projeto que só reaproveita conexão e logs), mas diferem dele por estarem dentro do
próprio arquivo, e não num módulo externo que recebe `db_cursor` por parâmetro. Apenas registrado: manter, mover para o
`main.py` ou extrair para um módulo como o do `/metas` é decisão do usuário. Os imports `zipfile`/`xml.etree` do núcleo
existem só por causa delas.

### 10.5 Pontos conferidos e corretos

- `main.py` importa do núcleo exatamente: `app, ao_iniciar, db_cursor, log_evento, log_excecao, rota_api, _fmt_data_br,
_linhas_com_datas_str, _ts_ms` (em 2026-12-09 a lista também inclui `_build_dsn`; ver seção 11).
- `ao_iniciar` é uma lista em `oracle_server.py`, percorrida pelo `lifespan`; o `main.py` faz
  `ao_iniciar.append(iniciar_rotina_limpeza_controle_ordens)`.
- Bloco `__main__` do `oracle_server.py`: `sys.modules.setdefault("oracle_server", sys.modules["__main__"])`, depois
  `import main` e `iniciar()`. O `main.py` fecha com `if __name__ == "__main__": import oracle_server; oracle_server.iniciar()`.
- O carregamento do `/metas` está no `oracle_server.py` (`include_router(criar_router_metas(db_cursor, log_evento))`), como
  na revisão 2.
- `tests/inventario_rotas.py` existe; a pasta `rotas/` não existe mais.
- Testes: `conftest.py` faz `import main` e `from oracle_server import app`; `test_estoque_analise.py` usa `import main as
srv`; `test_carga_maquina_json.py` usa `import main as oracle_server`; `test_endpoints.py` usa `from main import ...`;
  `test_extrato_item.py` usa `from oracle_server import db_cursor` (correto, é infra).
- `iniciar.bat`, [`servico/instalar_servico.bat`](../servico/instalar_servico.bat) (`AppParameters oracle_server.py`) e `.vscode/launch.json` (`program`
  `oracle_server.py`) continuam apontando para `oracle_server.py`, como o plano previa. (O `iniciar.bat` foi removido do
  repositório no commit `ddcf67b`.)

### 10.6 Fora do escopo deste documento (só levantamento, nada editado)

- `CLAUDE.md`: a descrição de `oracle_server.py` como "sem regra de negócio" diverge de 10.4; e `_eh_celular` está em
  `main.py` (linha 148), mas o CLAUDE.md a atribui ao `oracle_server.py` (~linha 433). Outras menções (linhas ~56, 79, 485, 496) falam de `oracle_server.py` onde hoje é `main.py`; a linha 134 cobre isso de forma geral.
- `.claude/skills/testes/SKILL.md` (linhas 4, 24, 26, 34): ainda fala em mexer em `oracle_server.py` e em o `TestClient`
  importar `oracle_server.app`, sem citar o `main`. `novo-endpoint/SKILL.md` já cita `main.py`, mas
  `novo-endpoint/evals/evals.json` ainda pede o endpoint "em `oracle_server.py`" nos prompts.
- [Ações pendentes](<../Ações pendentes.md>): itens de MPS e do relatório financeiro apontavam `oracle_server.py` como local do código (hoje `backend/main.py`; corrigido).
- D5, D6 e a validação ao vivo (7.3): **não verificáveis aqui**.

> **Situação em 2026-12-09:** os três primeiros itens acima foram resolvidos fora deste documento. O
> [`CLAUDE.md`](../CLAUDE.md) passou a citar as exceções do núcleo (`/metas` e as rotas de Etiqueta) e põe `_eh_celular`
> em `main.py`; a skill [`testes`](../.claude/skills/testes/SKILL.md) cita `main.py` e o `import main` do `conftest.py`;
> `novo-endpoint/evals/evals.json` não cita mais `oracle_server.py`; [Ações pendentes](<../Ações pendentes.md>) só menciona
> `oracle_server.py` como infraestrutura.

## 11. Estado em 2026-12-09

Conferido por leitura do código (sem rodar o servidor, o Oracle nem o `tests/inventario_rotas.py`).

- **Pastas:** `main.py` em [`backend/main.py`](../backend/main.py) (junto com `login_focco.py`, `tablet_rotas.py`,
  `contratos_api.py`); [`oracle_server.py`](../oracle_server.py) na raiz. O bloco `__main__` do `oracle_server.py` agora é:
  alias em `sys.modules`, `sys.path.insert(0, <raiz>/backend)`, `import main`, `iniciar()`. O `backend/main.py` fecha com
  `if __name__ == "__main__": import oracle_server; oracle_server.iniciar()`.
- **Tamanhos:** `oracle_server.py` 638 linhas; `backend/main.py` 6591 linhas.
- **Imports do núcleo no `main.py`:** `_build_dsn, _fmt_data_br, _linhas_com_datas_str, _ts_ms, ao_iniciar, app, db_cursor,
  log_evento, log_excecao, rota_api`. O `_build_dsn` (novo em relação a 10.5) é infraestrutura, então segue a regra 2 da seção 4.
- **`ao_iniciar`** continua igual: lista em `oracle_server.py`, `ao_iniciar.append(iniciar_rotina_limpeza_controle_ordens)` no `main.py`.
- **Regiões do `oracle_server.py`:** às de 10.3 somou-se **Inventario** (carrega [`Inventario/inventario_rotas.py`](../Inventario/inventario_rotas.py)
  por caminho e faz `include_router`, como o `/metas`). A região App e middlewares ganhou o middleware `performance_monitor`
  (logger `api.performance`, cabeçalho `X-Process-Time`). As duas regiões de Etiqueta (10.4) continuam no núcleo.
- **Regiões do `main.py`:** às de 10.3 somaram-se Suprimentos (Recebimento), Consumo de componentes da OF, Etiquetas da OF,
  Apontamento de ordens, Data do último dado do ERP e Origem das demandas do MRP; "Arquivos estáticos e PWA" virou
  "Arquivos estáticos" (o PWA saiu em 2026-11-30). O `main.py` também chama `tablet_rotas.registrar(app)` e `login_focco.registrar(app, ...)`.
- **Testes:** `conftest.py` põe a raiz e `backend/` no `sys.path`, importa `main` e depois `from oracle_server import app`;
  `test_estoque_analise.py` (`import main as srv`), `test_carga_maquina_json.py` (`import main as oracle_server`),
  `test_endpoints.py` (`from main import ...`) e `test_extrato_item.py` (`from oracle_server import db_cursor`) seguem como em 10.5.
- **Rotas:** não reconferido o total do `tests/inventario_rotas.py` (77 em 10-29); só a contagem de decoradores `@app.*`
  (91 em `backend/main.py`, 3 em `oracle_server.py`), sem contar `tablet_rotas`, `login_focco`, `/metas` e Inventário.
- **Comentário de código desatualizado:** o cabeçalho do `backend/main.py` ainda aponta para
  `Claude outputs/plano-modularizar-oracle-server.md`; hoje o arquivo é este, `feat-plano-modularizar-oracle-server.md`.

> **Decidido (2026-12-09):** fica como está. O carregamento do Inventário (e as rotas de Etiqueta) no `oracle_server.py`
> é intencional: na máquina de desenvolvimento é esse arranjo que sobe o `/inventario` junto com o Gerenciador. A regra
> "sem regra de negócio" do núcleo tem essas exceções registradas no `CLAUDE.md`.
