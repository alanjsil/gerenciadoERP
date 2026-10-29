# Plano — Dividir o `oracle_server.py` em infraestrutura (`oracle_server.py`) e Gerenciador (`main.py`)

Data do levantamento: 2026-10-27 (revisão 2 no mesmo dia). Fonte: leitura de `oracle_server.py` (4772 linhas, 229
definições de nível superior), `tests/`, `iniciar.bat`, `servico/instalar_servico.bat`, `.vscode/launch.json`,
`CLAUDE.md`, `.claude/skills/` e do contrato do Painel de Metas (`painel_metas_rotas.py`).

**Pedido:** hoje todo o backend mora em um arquivo só. Separar em **dois arquivos**, sem mudar comportamento:
um que gerencia conexões, logs e o app (estável, reutilizável por funções externas) e outro com o projeto
Gerenciador (rotas e regras de negócio, o que se edita no dia a dia).<br/>
**Status (2026-10-27):** **implementado e verificado offline** (seção 9); falta a validação na máquina do servidor
(`pytest` ao vivo + reinício do serviço, seção 7.3).

> **Histórico das decisões.** A revisão 1 deste plano propunha um pacote `rotas/` com 17 módulos e um objeto de
> injeção `N`. Um piloto (Roteiros + Empresas) foi feito e **revertido a pedido** (regras de negócio a amadurecer).
> Ao retomar, a decisão foi **dois arquivos, não vários módulos**: um que o usuário edita (`main.py`) e um que todos
> reutilizam (`oracle_server.py`). A revisão 1 fica descartada; sobrou só a lição da seção 2.2.

> **Nível de confiança.** A divisão é mecânica (as linhas foram movidas sem alterar o corpo das funções) e foi
> checada por inventário de rotas, `pyflakes` e testes offline. **Não foi testada contra o Oracle real nem sob o
> serviço NSSM**; isso só roda na máquina do servidor.

---

## 1. Resumo executivo

| #   | Decisão / achado                                                                                                                                                                              | Impacto                                                 | Esforço |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------- |
| 1   | `oracle_server.py` = infraestrutura (env, pool, `db_cursor`, logs, `app`, middlewares, `rota_api`, `/api/health`, `iniciar()`) **+ carregamento do `/metas`** (projeto separado), ~460 linhas | Estável; sem regra de negócio; reutilizável             | Baixo   |
| 2   | `main.py` = Gerenciador (todas as rotas, CTEs, BOM, Carga Máquina, estáticos/PWA, 404; **sem** o `/metas`), ~4400 linhas                                                                      | É o arquivo que se edita; rota nova vai aqui            | Médio   |
| 3   | `python oracle_server.py` continua válido (alias em `sys.modules`); `python main.py` também                                                                                                   | NSSM, `iniciar.bat`, watchdog e `.vscode` **não mudam** | —       |
| 4   | Funções externas seguem recebendo `db_cursor`/`log_evento` por parâmetro (padrão do `/metas`)                                                                                                 | Contrato com o que já existe fica intacto               | —       |
| 5   | Só `main.py` importa o `oracle_server` (`from oracle_server import app, db_cursor, ...`)                                                                                                      | Dependência em um sentido só; sem import circular       | —       |
| 6   | Rotinas de startup do Gerenciador entram em `ao_iniciar` (lista no núcleo), executada pelo `lifespan` depois do pool                                                                          | O núcleo não conhece rotas                              | Baixo   |
| 7   | Testes: `conftest.py` faz `import main`; os que fazem `monkeypatch` em regras de negócio apontam para `main`                                                                                  | 4 arquivos de teste ajustados                           | Baixo   |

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
| Rota some ou muda de método/caminho                                                                         | `tests/inventario_rotas.py` antes/depois (75 = 75, idêntico)                                                                                                                                            |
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
recente guarda `include_router` como nó e não achata `app.routes`; o script desce nesses nós. Esperado: 75 entradas,
diferença zero.

### 7.2 Estática

`python -m pyflakes oracle_server.py main.py` e `python -m py_compile oracle_server.py main.py`.

### 7.3 Suíte ao vivo e serviço (**só na máquina do servidor**)

```bash
python tests/inventario_rotas.py          # 75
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
| D6  | Senhas fixas no código (faturamento, controle de ordens) para o `.env` | Fora do escopo; abrir item em `Ações pendentes.md`                                                                                      |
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
- `CLAUDE.md` (seção "Backend: dois arquivos…" e o aviso de reinício) e as skills `novo-endpoint` e `testes`.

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

Apagar a pasta `rotas/`, herdada do piloto descartado (nada a importa), validar na máquina do servidor, e informar as funções externas (D5).
