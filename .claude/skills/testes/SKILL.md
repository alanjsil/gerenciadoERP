---
name: testes
description: >
  Roda, interpreta e escreve testes pytest do Gerenciador MAZI (pasta tests/). Use sempre que o pedido for rodar os testes, validar uma mudança em main.py ou oracle_server.py, comparar o formato das respostas antes/depois de um refactor (SNAPSHOT_PHASE), investigar um teste falhando/xfail/skip, ou criar/ajustar um teste (test_endpoints.py, test_extrato_item.py, test_estoque_analise.py, test_carga_maquina_json.py, conftest.py, _helpers.py) — mesmo que o usuário diga só "testa isso", "roda a suíte" ou "confere se não quebrou nada".
  Cobre: pytest ao vivo contra o Oracle, fixtures client/amostra, helpers assert_ok/assert_columns_rows_count/salvar_snapshot, fluxo before/after e armadilhas (objetos INVALID, serviço NSSM, escrita).
---

# Testes do Gerenciador MAZI

A suíte é **smoke/regressão de contrato**: bate no **Oracle ao vivo** (via `TestClient` em cima do
`app` FastAPI) e confere a _forma_ da resposta, não o valor linha a linha — o ERP muda o tempo todo,
então comparar valor acusaria diferença por motivo nenhum. `CLAUDE.md` é a fonte de verdade; esta
skill é o roteiro prático.

## Rodar

```bash
pytest tests -q                      # tudo
pytest tests/test_endpoints.py -q    # um arquivo
pytest tests -q -k extrato           # por nome
pytest tests -q -x --tb=short        # para no primeiro erro
```

- Não precisa do servidor rodando: o `TestClient` usa o `app` de `oracle_server` (o `conftest.py` faz `import main` antes, que registra as rotas nele) e o `.env`
  (precisa de acesso ao Oracle). **Não** é preciso reiniciar o serviço `GerenciadorMazi` para testar,
  mas o serviço só enxerga mudanças em `main.py` ou `oracle_server.py` depois de `nssm restart GerenciadorMazi`.
- Dependências: `pytest`, `httpx`, `fastapi`, `uvicorn`, `oracledb` (lista em
  `Claude outputs/Outros Docs/requirements.txt`).
- Carga Máquina/Análise de Estoque podem ser lentas: nos testes use janelas curtas (7 dias), nunca a
  padrão de 365 d.

## Antes/depois de um refactor (`SNAPSHOT_PHASE`)

1. **Antes** de mexer em `main.py` (ou `oracle_server.py`): `SNAPSHOT_PHASE=before pytest tests -q`
2. Faça a mudança (e reinicie o processo/serviço se for testar via HTTP real).
3. **Depois**: `SNAPSHOT_PHASE=after pytest tests -q`
4. Compare `tests/__snapshots__/before/` com `tests/__snapshots__/after/` — só **formato** importa
   (colunas, chaves do dict), não os valores. Ex.: `git diff --no-index` ou comparar as chaves com um
   script curto. No PowerShell o env é `$env:SNAPSHOT_PHASE='before'; pytest tests -q`.

## Estrutura

| Arquivo                                           | O que faz                                                                                                       |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `conftest.py`                                     | fixture `client` (sessão) e `amostra` (valores REAIS descobertos via endpoints de listagem)                     |
| `_helpers.py`                                     | `assert_ok`, `assert_columns_rows_count`, `salvar_snapshot`                                                     |
| `test_endpoints.py`                               | um `test_*` por endpoint GET                                                                                    |
| `test_extrato_item.py`, `test_estoque_analise.py` | relatórios de estoque (parte offline com `monkeypatch` + rotas ao vivo)                                         |
| `test_carga_maquina_json.py`                      | snapshot/cenários/senha da Carga Máquina (grava em `data/`)                                                     |
| `inventario_rotas.py`                             | não é teste: lista as rotas registradas (`python tests/inventario_rotas.py`); comparar antes/depois de refactor |

## Escrever um teste novo

Testes que fazem `monkeypatch` em regras de negócio apontam para `main` (`import main as srv`); `db_cursor` e outros itens de infraestrutura vêm de `oracle_server`.

Padrão de um endpoint de leitura:

```python
def test_meu_endpoint(client, amostra):
    if "cod_item_mps" not in amostra:
        pytest.skip("nenhum item de amostra encontrado")
    dados = assert_ok(client.get(
        "/api/meu/endpoint",
        params={"empresa_id": EMPRESA_ID, "cod_item": amostra["cod_item_mps"]},
    ))
    assert_columns_rows_count(dados)   # contrato {columns, rows, count}
    salvar_snapshot("meu_endpoint", dados)
```

Regras:

- **Nunca fixe um ID/código à mão** — use `amostra`. Se precisar de um valor novo, acrescente uma chave
  best-effort no `conftest.py` (descoberta chamando um endpoint de listagem) e faça o teste dar
  `pytest.skip` quando ela faltar.
- Sempre passe `empresa_id` (`EMPRESA_ID = 1`).
- Nome do snapshot = nome do endpoint em snake_case, único.
- Rotas que não seguem `{columns, rows, count}` (ex.: `/api/empresas`, `/api/estrutura/listar`,
  `/api/carga-maquina/config`) → asserte as chaves específicas em vez de `assert_columns_rows_count`.
- Rota **de escrita** (`POST/PUT/DELETE`): não dispare em teste automático contra produção.
  `POST /api/suprimentos/faltas-atualizar` fica de fora de propósito (grava no portal externo). Se a
  escrita for em `data/` (Calendário, Carga Máquina), use diretório temporário/`monkeypatch` e a
  senha `SENHA_FATURAMENTO_MENSAL` (header `X-Senha-Faturamento`), limpando o que criou.
- Lógica pura (sem banco): teste offline com `monkeypatch`, como em `test_estoque_analise.py`.
- Bug conhecido e ainda não corrigido → `@pytest.mark.xfail(strict=True, reason=...)`, para o teste
  acusar quando for corrigido (ex.: Extrato de Item com data inválida retorna 500 em vez de 400).

## Quando algo falha

- **500 em rota que usa estrutura** (`posicao-estrutura`, `posicao-itens`): suspeite de objetos
  `INVALID` no Oracle depois de restore/clone de banco (cadeia `CLI_AUX_EP_PR` →
  `BR_MAN_ENG_ESTRUTURA` → `FOCCO3I_UTIL`) antes de mexer no código. Correção:
  `DBMS_UTILITY.COMPILE_SCHEMA` nos schemas `FOCCO3I` e `OTIMIZA`.
- **ORA-03156 / DPY-4024**: estourou o `call_timeout` (180 s) — reduza a janela do teste.
- **Muitos `skip`**: a fixture `amostra` não achou dado (empresa 1 vazia ou endpoint de listagem
  quebrado) — veja primeiro qual listagem falhou.
- **Falha só de formato** (coluna renomeada, chave sumiu): foi mudança intencional? Se sim, ajuste o
  teste e o frontend que consome; se não, é regressão — conserte a rota.
- **Teste de Carga Máquina com dado sujo em `data/`**: confira `data/carga-maquina/` — o teste não deve
  deixar snapshot/cenário residual.
- Para vazamento de conexão, conte sessões antes/depois:
  `SELECT COUNT(*) FROM v$session WHERE UPPER(username)=UPPER('MAZI_CONSULTA')` — com pool o esperado
  é ficar estável (1 a 20), não 0.

## Lacunas conhecidas

Sem teste de frontend; sem teste da janela padrão de 365 d da Análise de Estoque (pendência 9.3 em
`Ações pendentes.md`). Para mudança em `web/gerenciador/js/`, use `node --check <arquivo>.js` e
`npm run lint:js`.

## Ao terminar

Relate o resultado fielmente: nº de passed/failed/skipped/xfailed, o nome de cada falha com a causa
provável e o que **não** foi coberto. Se alterar comportamento testado, atualize a seção "Testes" do
`CLAUDE.md`.
