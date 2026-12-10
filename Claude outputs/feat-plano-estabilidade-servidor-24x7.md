# Plano — Estabilidade do servidor Gerenciador MAZI (`oracle_server.py`) para rodar 24/7

Diagnóstico de "o servidor para de responder depois de ficar ocioso" e o plano executado em 2026-09-30 para rodar 24/7:
rotas `def` fora do event loop, pool Oracle com ping/timeouts, `GET /api/health` e serviço NSSM + watchdog em
[`servico/`](../servico/). Também traz o roteiro para confirmar a causa se o travamento voltar.

**Última revisão:** 2026-12-09 — caminhos conferidos com o código (`backend/main.py`, `servico/`), links para docs e scripts, notas sobre o `iniciar.bat` e a pasta `servico/nssm-2.24/`, que não existem mais, e nova seção 6.6.

## Índice

- [1. Resumo executivo](#1-resumo-executivo)
- [2. Achados detalhados](#2-achados-detalhados)
  - [2.1 Event loop bloqueado por chamadas síncronas ao Oracle](#21-event-loop-bloqueado-por-chamadas-síncronas-ao-oracle)
  - [2.2 Pool Oracle sem proteção contra ociosidade](#22-pool-oracle-sem-proteção-contra-ociosidade)
  - [2.3 Sem supervisor, sem health check, sem reinício automático](#23-sem-supervisor-sem-health-check-sem-reinício-automático)
  - [2.4 Higiene (fora da causa da queda)](#24-higiene-fora-da-causa-da-queda)
- [3. Ordem de implementação sugerida](#3-ordem-de-implementação-sugerida)
- [4. Como testar que melhorou](#4-como-testar-que-melhorou)
- [5. Roteiro para confirmar a causa na próxima queda (antes de reiniciar)](#5-roteiro-para-confirmar-a-causa-na-próxima-queda-antes-de-reiniciar)
- [6. Execução (2026-09-30)](#6-execução-2026-09-30)
  - [6.1 O que foi alterado](#61-o-que-foi-alterado)
  - [6.2 Onde a implementação difere da proposta (seções 2.1 a 2.3)](#62-onde-a-implementação-difere-da-proposta-seções-21-a-23)
  - [6.3 Checklist na máquina do servidor](#63-checklist-na-máquina-do-servidor)
  - [6.4 Validação feita antes de entregar](#64-validação-feita-antes-de-entregar)
  - [6.5 Mudanças posteriores nos scripts (até 2026-10-29)](#65-mudanças-posteriores-nos-scripts-até-2026-10-29)
  - [6.6 Estado em 2026-12-09](#66-estado-em-2026-12-09)

Data do levantamento: 2026-09-30. Fonte: leitura de `oracle_server.py`, `.env`, `sqlnet.log` e `logs/`.

> **Nota (2026-10-29): arquivos divididos.** Em 2026-10-27 o `oracle_server.py` foi dividido em dois
> (ver [feat-plano-modularizar-oracle-server](feat-plano-modularizar-oracle-server.md)). Este plano foi escrito e executado quando havia um arquivo só;
> onde o texto diz `oracle_server.py` para **rotas, consultas e contagem de rotas**, hoje é o `main.py`
> (desde a reorganização de 2026-12-07, [`backend/main.py`](../backend/main.py)).
> Tudo que é **infraestrutura** continua em [`oracle_server.py`](../oracle_server.py), na raiz: `load_env`, variáveis `DB_*`, `lifespan`/pool,
> `get_connection`/`db_cursor`/`_close_db`, `rota_api`, middlewares (`_log_requisicoes`, `GZipMiddleware`),
> `/api/health` e `iniciar()`. Pontos de entrada válidos: `python oracle_server.py` (usado pelo NSSM) ou
> `python backend/main.py`. Números de linha citados em versões antigas deste plano foram
> removidos; use o nome da função.
>
> **Nota (2026-12-09):** o `iniciar.bat` citado em versões anteriores desta nota foi removido do repositório
> (commit `ddcf67b`); o serviço NSSM ([`servico/instalar_servico.bat`](../servico/instalar_servico.bat)) é o modo de produção.

**Sintoma relatado:** após um período de inatividade o servidor (uvicorn, porta 1666) deixa de
responder e é preciso derrubar e subir o processo. O esperado é rodar 24/7.<br/>
**Status (2026-09-30):** fases 1 a 4 **implementadas** no código e nos scripts — ver a seção 6
("Execução"). Falta a parte que só roda na máquina do servidor: rodar a suíte `pytest`, reiniciar o
processo e instalar o serviço/watchdog (checklist na seção 6.3). Fase 5 (ADR) não iniciada.<br/>
**Atualização (2026-10-29):** o [`CLAUDE.md`](../CLAUDE.md) já descreve o serviço `GerenciadorMazi` e o watchdog como o
modo de produção; o `reparar_caminhos.bat` (novo) e as mudanças no `watchdog.ps1` estão na seção 6.5. A
situação da fase 0 e da fase 5 (ADR) não foi reverificada.

> As seções 1 a 5 abaixo são o diagnóstico e a proposta **como foram escritos antes da execução**; a
> seção 6 registra o que de fato entrou e onde a implementação difere da proposta.

> **Nível de confiança.** Este diagnóstico vem da leitura do código e dos logs de hoje. Não havia
> `logs/erros.log` nem registro de uma queda real, então a causa exata **ainda não foi confirmada**.
> A seção 5 traz o roteiro para confirmar na próxima vez que travar.

---

## 1. Resumo executivo

| #   | Achado                                                                           | Impacto                                                            | Confiança                                | Esforço da correção |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------- | ------------------- |
| 1   | Rotas `async def` chamam o `oracledb` de forma síncrona e bloqueiam o event loop | Uma consulta lenta ou pendurada congela o servidor inteiro         | Alta (código)                            | Baixo/médio         |
| 2   | Pool Oracle sem proteção contra conexões mortas por ociosidade e sem timeouts    | Após inatividade o pool entrega conexão morta ou espera sem limite | Alta (código); gatilho exato a confirmar | Baixo               |
| 3   | Processo sem supervisor, sem reinício automático, sem endpoint de saúde          | Qualquer queda vira indisponibilidade até alguém reiniciar         | Alta                                     | Médio               |
| 4   | Ruído de ADR no `sqlnet.log`                                                     | Não causa a queda; higiene                                         | Alta                                     | Baixo               |

A combinação **1 + 2** é a hipótese principal: uma conexão morta pendura uma chamada ao Oracle, e como essa
chamada roda dentro do event loop, o servidor inteiro para de responder (inclusive arquivos estáticos).

---

## 2. Achados detalhados

### 2.1 Event loop bloqueado por chamadas síncronas ao Oracle

**Evidência (histórico, 2026-09-30; hoje todas as rotas são `def`, ver 6.1)**

- 40 rotas declaradas como `async def`; nenhuma rota `def` comum.
- 32 usos de `with db_cursor()` (síncrono) dentro dessas rotas.
- Nenhum `to_thread`, `run_in_threadpool` ou `asyncio` no arquivo.
- `rota_api` (o decorator das rotas) é um wrapper `async` que faz `await func(...)`.
- Duas chamadas `urllib.request.urlopen(..., timeout=15)` também rodam dentro de rotas `async` e bloqueiam o loop pelo mesmo motivo.
- Log de hoje: `GET /api/estoque/saldo` levou **~5,5 s** (11:42, 11:43, 12:41). Nesses 5,5 s o servidor não atendeu mais ninguém.

**Por que importa.** Em uma rota `async def`, qualquer chamada bloqueante segura o único thread do event loop.
Se essa chamada não retornar (rede caiu, firewall descartou pacotes, sessão morta), o servidor deixa de
responder a _todas_ as requisições até o processo ser reiniciado. É exatamente o comportamento descrito.

**Correção proposta.** Deixar o FastAPI executar as rotas em threadpool, o que ele faz automaticamente para
funções `def` (não `async def`).

1. Trocar `async def` por `def` nas rotas que não usam `await`.
2. Tornar `rota_api` um wrapper síncrono:

```python
def rota_api(func):
    # Helper para tratamento padronizado de exceções das rotas.
    @wraps(func)
    def wrapper(*args, **kwargs):
        try:
            return func(*args, **kwargs)
        except HTTPException as e:
            if e.status_code >= 500:
                log_evento(f"ERRO em {func.__name__}: HTTP {e.status_code}: {e.detail}", erro=True)
            raise
        except Exception as e:
            log_excecao(f"em {func.__name__}", e)
            raise HTTPException(status_code=500, detail=str(e))
    return wrapper
```

**Cuidados**

- Antes de converter, procurar `await` dentro das rotas (`grep -n "await " oracle_server.py`). Rota que usa
  `await` (ex.: ler `request.body()`) precisa continuar `async` ou ser ajustada individualmente.
- Os `contextvars` (`_ip_atual`, `_req_id`) são copiados para a thread pelo FastAPI/anyio, então o log por IP e
  por requisição deve continuar funcionando. Conferir no primeiro teste.
- O threadpool padrão do anyio tem 40 threads e o pool Oracle tem `max=20`, então o limite efetivo passa a ser o pool.
- `_config_cache` e `_config_lock` já usam `threading.Lock`, o que é compatível com rotas em threads.
  Vale revisar rapidamente se `_config_cache` é alterado sem lock em alguma rota.
- Rodar `SNAPSHOT_PHASE=before pytest tests -q` **antes** e `SNAPSHOT_PHASE=after` **depois** (fluxo já descrito
  no [`CLAUDE.md`](../CLAUDE.md)) para garantir que o formato das respostas não mudou.

---

### 2.2 Pool Oracle sem proteção contra ociosidade

**Situação na época (histórico, 2026-09-30; o pool atual está na seção 6.1)** (`lifespan`):

```python
_pool = oracledb.create_pool(user=DB_USER, password=DB_PASS, dsn=_build_dsn(),
                             min=2, max=20, increment=1)
```

Não há `getmode`/`wait_timeout`, `ping_interval`/`ping_timeout`, `timeout` (ociosidade), `max_lifetime_session`,
`expire_time` nem `call_timeout` nas conexões. O modo _thick_ está ativo (`ORACLE_LIB_DIR` no `.env`).

**Por que importa.** Firewalls, NAT e o próprio servidor Oracle costumam encerrar sessões ociosas. Com `min=2`,
o pool mantém sessões abertas por horas; depois da inatividade elas podem estar mortas. Se a rede descarta os
pacotes em silêncio (em vez de recusar), a tentativa de usar a conexão fica esperando até o timeout do TCP,
que pode levar minutos, e sem `call_timeout` não há limite. Combinado com o item 2.1, isso trava tudo.

**Correção proposta**

```python
_pool = oracledb.create_pool(
    user=DB_USER, password=DB_PASS, dsn=_build_dsn(),
    min=1, max=20, increment=1,
    getmode=oracledb.POOL_GETMODE_TIMEDWAIT,  # não espera indefinidamente por uma conexão livre
    wait_timeout=10000,                       # ms
    ping_interval=30,                         # s: testa a conexão antes de entregá-la se ficou ociosa
    ping_timeout=5000,                        # ms: teste que demora mais que isso conta como falha
    timeout=300,                              # s: fecha conexões ociosas acima do mínimo
    max_lifetime_session=3600,                # s: recicla sessões velhas
    expire_time=1,                            # min: keepalive para o firewall não derrubar a sessão
)
```

E em `db_cursor()`, limitar o tempo de cada chamada:

```python
conn = get_connection()
conn.call_timeout = 120_000   # ms; ajustar para o maior relatório legítimo (ex.: carga-maquina)
```

**Cuidados**

- Conferir a versão instalada (`pip show oracledb`): alguns desses parâmetros só existem em versões recentes
  (`ping_timeout`, `expire_time`). O modo thick também tem particularidades. Testar a criação do pool antes de subir para produção.
- `call_timeout` transforma uma consulta que passar do limite em erro (DPY-4024 / ORA-03156) em vez de pendurar.
  Escolher o valor olhando o endpoint mais lento (o log de hoje mostra ~5,5 s para `estoque/saldo`; o
  `carga-maquina/ordens` provavelmente é maior).
- Se o `sqlnet.ora` do `ORACLE_CONFIG_DIR` definir `SQLNET.EXPIRE_TIME`, ele complementa (não substitui) o `expire_time`.
- Um valor de `timeout` menor que o `ping_interval` ou o tempo de ociosidade do firewall é o que evita o problema; se souber o
  tempo de ociosidade do firewall/DCD, dimensionar `ping_interval` e `expire_time` abaixo dele.

**Camada extra (opcional): nova tentativa ao adquirir a conexão.**

```python
def get_connection():
    if _pool is None:
        raise RuntimeError("Pool Oracle não inicializado")
    try:
        return _pool.acquire()
    except oracledb.Error as e:
        log_excecao("acquire falhou, tentando de novo", e)
        return _pool.acquire()
```

Isso cobre falhas no momento de adquirir. Falhas no meio de uma consulta continuam sendo erro para o
usuário (o `call_timeout` garante que ele receba o erro em vez de esperar para sempre).

---

### 2.3 Sem supervisor, sem health check, sem reinício automático

**Situação na época (histórico, 2026-09-30).** O servidor é iniciado manualmente (`python oracle_server.py`) e escuta em `0.0.0.0`. Não há
serviço, tarefa agendada, endpoint de saúde nem monitoramento.

**Riscos conhecidos no Windows**

- **QuickEdit do console:** clicar dentro da janela do `cmd`/PowerShell seleciona texto e **pausa o processo** até
  apertar Enter. Sintoma clássico de "travou sozinho".
- **Suspensão/hibernação** do PC que hospeda o servidor derruba a rede e as sessões Oracle.
- **Fechar o console** (ou fazer logoff) encerra o processo.
- **Nada detecta** um travamento parcial (processo vivo, mas sem responder).

**Correção proposta**

1. **Endpoint `/api/health`** (leve, com timeout curto):

```python
@app.get("/api/health")
def health():
    inicio = time.monotonic()
    with db_cursor(timeout_ms=5000) as (conn, cursor):   # db_cursor com parâmetro opcional de call_timeout
        cursor.execute("SELECT 1 FROM DUAL")
        cursor.fetchone()
    return {
        "ok": True,
        "oracle_ms": round((time.monotonic() - inicio) * 1000),
        "pool": {"abertas": _pool.opened, "em_uso": _pool.busy},
    }
```

2. **Rodar como serviço do Windows** (NSSM) com reinício automático em falha (proposta; o script real é
   `servico/instalar_servico.bat`, descrito na seção 6.1):

```bat
nssm install GerenciadorMazi "C:\Python\python.exe" "C:\Users\pcp2\Downloads\OC\oracle_server.py"
nssm set GerenciadorMazi AppDirectory "C:\Users\pcp2\Downloads\OC"
nssm set GerenciadorMazi AppStdout "C:\Users\pcp2\Downloads\OC\logs\servico-stdout.log"
nssm set GerenciadorMazi AppStderr "C:\Users\pcp2\Downloads\OC\logs\servico-stderr.log"
nssm set GerenciadorMazi AppRotateFiles 1
nssm set GerenciadorMazi AppRotateBytes 10485760
nssm set GerenciadorMazi Start SERVICE_AUTO_START
nssm set GerenciadorMazi AppExit Default Restart
nssm set GerenciadorMazi AppRestartDelay 5000
nssm start GerenciadorMazi
```

Ajustar o caminho do Python. Alternativa sem instalar nada: Agendador de Tarefas com gatilho "Na inicialização",
"Executar estando o usuário conectado ou não" e "Reiniciar a cada 1 minuto se falhar". Como serviço, não há console,
então o QuickEdit deixa de ser um problema.

3. **Watchdog** (tarefa agendada a cada 1 minuto) que reinicia o serviço após falhas consecutivas
   (rascunho da proposta; o `servico/watchdog.ps1` real é mais elaborado, ver 6.1 e 6.5):

```powershell
# watchdog.ps1
$url   = "http://localhost:1666/api/health"
$flag  = "$PSScriptRoot\logs\watchdog.falhas"
$log   = "$PSScriptRoot\logs\watchdog.log"
try {
    $r = Invoke-RestMethod -Uri $url -TimeoutSec 10
    if ($r.ok) { Set-Content $flag 0; exit 0 }
    throw "health nao ok"
} catch {
    $n = 1 + [int](Get-Content $flag -ErrorAction SilentlyContinue)
    Set-Content $flag $n
    Add-Content $log "$(Get-Date -Format s) falha $n : $_"
    if ($n -ge 3) {
        Add-Content $log "$(Get-Date -Format s) reiniciando servico"
        Restart-Service GerenciadorMazi
        Set-Content $flag 0
    }
}
```

4. **Energia do PC servidor:** plano de energia com "Suspender: Nunca" (na tomada) e "Desligar disco rígido: Nunca".
   Se possível, migrar o servidor para uma máquina/VM que fique sempre ligada; hoje ele roda em um PC de usuário (pasta `Downloads`).

**Cuidados**

- O watchdog reinicia sem cerimônia. Bom para disponibilidade, mas registre no log (feito acima) para
  não mascarar um problema recorrente.
- Ao reiniciar, consultas em andamento são perdidas; como o sistema é essencialmente somente-leitura, o risco é baixo.

---

### 2.4 Higiene (fora da causa da queda)

- **`sqlnet.log` (ADR):** erros `ORA-48165` / `NL-08014` porque o `sqlnet.ora` do `ORACLE_CONFIG_DIR` aponta para
  `/oracle/disco1/produtos` (caminho Linux). Não derruba nada, mas polui o log e adiciona tentativas de gravação no
  início de cada conexão. Solução: `DIAG_ADR_ENABLED = OFF` (e/ou remover o `ADR_BASE`) nesse `sqlnet.ora`.
- **CORS `*` e `host="0.0.0.0"`:** aceitável em rede interna (o código já comenta isso). Se o servidor for exposto fora da
  LAN, restringir `allow_origins` e, idealmente, colocar um proxy reverso com autenticação.
- **Log de erros:** `logs/erros.log` só existe depois do primeiro erro. Manter esse arquivo monitorado (ver watchdog acima).

---

## 3. Ordem de implementação sugerida

| Fase | O que fazer                                                               | Risco                       | Valida com                                                                                          | Status                                              |
| ---- | ------------------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 0    | Rodar `SNAPSHOT_PHASE=before pytest tests -q`; anotar `pip show oracledb` | Nenhum                      | Suíte verde                                                                                         | **Pendente** (precisa rodar na máquina do servidor) |
| 1    | Pool endurecido + `call_timeout` (seção 2.2)                              | Baixo                       | Subir o servidor, abrir as telas, conferir `logs/`                                                  | Código pronto                                       |
| 2    | Rotas `async def` → `def` + `rota_api` síncrono (seção 2.1)               | Médio (mudança em 40 rotas) | `SNAPSHOT_PHASE=after pytest tests -q` e comparar snapshots; teste manual com duas abas em paralelo | Código pronto                                       |
| 3    | `/api/health` (seção 2.3)                                                 | Baixo                       | `curl http://localhost:1666/api/health`                                                             | Código pronto                                       |
| 4    | Serviço NSSM + watchdog + plano de energia (seção 2.3)                    | Baixo                       | Matar o processo de propósito e ver o serviço voltar                                                | Scripts prontos; **instalar**                       |
| 5    | Higiene: ADR (seção 2.4)                                                  | Baixo                       | `sqlnet.log` para de crescer                                                                        | Não iniciada                                        |

As fases 1 e 2 juntas atacam a causa provável; a 4 garante que, mesmo se aparecer outra causa, o serviço volta sozinho.

---

## 4. Como testar que melhorou

1. **Ociosidade:** deixar o servidor parado por mais tempo que o timeout de ociosidade do firewall/Oracle (ou reduzir
   temporariamente `ping_interval`/`timeout` para testar) e abrir uma tela. Deve responder sem reiniciar.
2. **Concorrência:** disparar `estoque/saldo` (~5 s) e, ao mesmo tempo, abrir `/` ou `/favicon.png`. Antes, o segundo pedido
   esperava; depois, responde na hora.
3. **Sessões:** conferir vazamento com `SELECT COUNT(*) FROM v$session WHERE UPPER(username) = UPPER('MAZI_CONSULTA')`
   (o usuário da aplicação, `DB_USER` no `.env`; na época do plano era `Otimiza`; já indicado no [`CLAUDE.md`](../CLAUDE.md)) antes/depois; com `min=1` e `timeout=300` o número deve baixar sozinho depois de alguns minutos ocioso.
4. **Queda simulada:** matar o processo `python` (ou usar `nssm stop` seguido de kill) e verificar que o serviço/watchdog o traz de volta em ~1 minuto.
5. **Timeout:** executar uma consulta propositalmente longa e verificar que o erro chega dentro do `call_timeout` em vez de pendurar.

---

## 5. Roteiro para confirmar a causa na próxima queda (antes de reiniciar)

1. Abrir `http://localhost:1666/favicon.png`.
   - **Não responde** → event loop bloqueado (achado 2.1).
   - **Responde**, mas as telas com dados não → problema no Oracle/pool (achado 2.2).
2. Ver o fim de `logs/<ip>.log`. Uma linha `Conexao Oracle aberta` sem a `fechada` correspondente indica uma rota pendurada
   dentro do Oracle. Guardar as últimas ~50 linhas antes de reiniciar (o log gira a cada 1000 linhas).
3. Ver `logs/erros.log` (se existir) e o console do servidor. Texto selecionado no console = QuickEdit pausando o processo: apertar Enter.
4. Opcional: `py-spy dump --pid <PID do python>` mostra em qual linha cada thread está parada.
5. Verificar no Windows se o PC entrou em suspensão (Visualizador de Eventos → Sistema → Power-Troubleshooter) no horário da queda.
6. Registrar o horário do último acesso que funcionou e o intervalo de inatividade: ajuda a comparar com o timeout de ociosidade do firewall/Oracle
   (perguntar à TI/DBA: `IDLE_TIME` do profile do usuário `MAZI_CONSULTA` e o timeout de sessões do firewall).

---

## 6. Execução (2026-09-30)

### 6.1 O que foi alterado

**`oracle_server.py`** (na época, arquivo único; hoje a infraestrutura abaixo continua em [`oracle_server.py`](../oracle_server.py)
e as rotas ficam em [`backend/main.py`](../backend/main.py))

- **Fase 2 — rotas fora do event loop.** As 38 rotas (histórico, 2026-09-30) passaram de `async def` para
  `def` (incluindo a `listar_empresas`, que então estava comentada e hoje está ativa). O `rota_api` virou
  wrapper síncrono (hoje em `oracle_server.py`). Continuam `async` só o `lifespan` e o middleware
  `_log_requisicoes` (em `oracle_server.py`) e o handler de 404 (`pagina_404_personalizada`, em `backend/main.py`), que precisam ser. Nenhuma
  rota usava `await`, então não houve caso especial. Estado atual: todas as rotas de `backend/main.py` e as de
  `oracle_server.py` (`/api/health`, `/api/etiqueta-pcp/item`, `/api/etiqueta-comercial/item`) são `def`.
- **Fase 1 — pool endurecido.** Parâmetros novos, todos configuráveis pelo `.env` (default entre
  parênteses): `DB_POOL_MIN` (1), `DB_POOL_MAX` (20), `DB_POOL_WAIT_TIMEOUT_MS` (30000),
  `DB_POOL_PING_INTERVAL_S` (30), `DB_POOL_PING_TIMEOUT_MS` (5000), `DB_POOL_IDLE_TIMEOUT_S` (300),
  `DB_POOL_MAX_LIFETIME_S` (3600), `DB_EXPIRE_TIME_MIN` (1) e `DB_CALL_TIMEOUT_MS` (180000). O
  `create_pool` usa `getmode=TIMEDWAIT`. Se a versão instalada do `oracledb` não aceitar `ping_timeout`,
  o pool sobe sem ele e grava o aviso no `erros.log`, em vez de o servidor não subir. A linha
  "Pool Oracle criado" em `logs/servidor.log` agora lista os valores efetivos.
- **`call_timeout`.** `get_connection(call_timeout_ms=None)` e `db_cursor(call_timeout_ms=None)`
  setam `conn.call_timeout` em toda aquisição.
- **Fase 3 — `GET /api/health`.** Faz `SELECT 1 FROM DUAL` com `call_timeout` de 5 s. Devolve 200 e
  `{"ok": true, "oracle_ms", "pool": {"abertas", "em_uso", "max"}, "hora"}`, ou 503 e
  `{"ok": false, "erro", "pool"}` se o banco não responder.

**Scripts novos em [`servico/`](../servico/)** (fase 4)

- [`instalar_servico.bat`](../servico/instalar_servico.bat) instala o serviço `GerenciadorMazi` via NSSM (`AppParameters oracle_server.py`;
  a pasta do projeto é `%~dp0..`, e o `nssm.exe` vem da pasta `servico\nssm-2.24\win64\`, que na época estava no repositório — ver a nota na seção 6.3):
  - início automático no boot;
  - reinício 5 s depois de qualquer saída do processo, mais a recuperação do próprio Windows (`sc failure`);
  - parada por Ctrl+C, para o uvicorn fechar o pool com calma;
  - `PYTHONUNBUFFERED=1`;
  - stdout/stderr em `logs/servico-*.log`, girando a cada 10 MB (inclusive com o serviço rodando, `AppRotateOnline`);
  - desliga suspensão, hibernação e desligamento de disco na tomada (`powercfg`).
- [`watchdog.ps1`](../servico/watchdog.ps1) chama `/api/health` (timeout de 15 s) e reinicia o serviço depois de 3 falhas seguidas
  (~3 min). O histórico vai para `logs/watchdog.log` (últimas 2000 linhas, aparado quando passa de ~300 KB).
- [`registrar_watchdog.bat`](../servico/registrar_watchdog.bat) registra o watchdog no Agendador de Tarefas (tarefa `GerenciadorMazi Watchdog`),
  a cada 1 min, como `SYSTEM`.
- [`reparar_caminhos.bat`](../servico/reparar_caminhos.bat) (novo desde a escrita deste plano, ver 6.5).

**Documentação:** [`CLAUDE.md`](../CLAUDE.md) (Comandos, Pool de conexões, novas seções "Rotas síncronas" e
`/api/health`, lista de documentos; hoje também descreve o serviço NSSM e o watchdog), a skill [`.claude/skills/novo-endpoint/SKILL.md`](../.claude/skills/novo-endpoint/SKILL.md) (exemplo e
regra agora usam `def`).

### 6.2 Onde a implementação difere da proposta (seções 2.1 a 2.3)

| Proposta                              | Implementado                                                                                        | Por quê                                                                                                                                                                        |
| ------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `wait_timeout=10000`                  | 30000                                                                                               | 10 s cortaria cedo demais a 21ª requisição numa rajada com rotas pesadas (carga-maquina, posição de estrutura)                                                                 |
| `expire_time=1` no `create_pool`      | `(EXPIRE_TIME=1)` e `(TRANSPORT_CONNECT_TIMEOUT=10)` dentro do descritor montado por `_build_dsn()` | O app roda em modo thick (`ORACLE_LIB_DIR`). Nesse modo `expire_time`/`tcp_connect_timeout` do `create_pool` valem só para o modo thin                                         |
| `call_timeout` de ~120 s              | 180 s (`DB_CALL_TIMEOUT_MS`)                                                                        | Folga para relatório pesado legítimo; o valor vale por ida-e-volta (execute/fetch), não pela requisição inteira. O front já desiste em 60 s                                    |
| `/api/health` via `db_cursor()`       | `get_connection()` direto, sem `@rota_api`                                                          | Com `db_cursor`, o watchdog gravaria "Conexao Oracle aberta/fechada" a cada minuto. O middleware também não loga `/api/health` quando o status é 200 (1440 linhas/dia a menos) |
| Nova tentativa ao adquirir (opcional) | Não feito                                                                                           | O `ping_interval` já descarta a conexão morta antes de entregá-la. Reavaliar só se aparecer `DPY-4011`/`ORA-03113` no `erros.log`                                              |
| Watchdog em `localhost`               | `127.0.0.1`, com a porta lida do `.env`                                                             | O uvicorn escuta só em IPv4 (`0.0.0.0`) e `localhost` pode resolver para `::1`                                                                                                 |
| Watchdog reinicia sempre              | Não mexe em serviço parado de propósito (`Status ≠ Running`)                                        | Queda do processo é tratada pelo NSSM; o watchdog cuida só do caso "vivo mas travado" e respeita um `nssm stop` de manutenção                                                  |

### 6.3 Checklist na máquina do servidor

1. **Pendente, fase 0.** Não foi possível rodar a suíte daqui, porque ela bate no Oracle ao vivo. O
   `git diff oracle_server.py` mostra a mudança, mas o arquivo já tinha alterações não commitadas
   antes desta passagem (ele foi salvo depois do último commit), então o diff mistura as duas. Rode
   `pytest tests -q` com o código novo. Se quiser comparar o formato das respostas, gere
   `SNAPSHOT_PHASE=before` num checkout do último commit e `SNAPSHOT_PHASE=after` agora.
2. Anote `pip show oracledb` e reinicie o servidor. Confira em `logs/servidor.log` a linha
   "Pool Oracle criado (min=1, ... call_timeout=180000ms, expire_time=1min)" e se não apareceu
   "create_pool sem ping_timeout" em `logs/erros.log`.
3. Abra `http://localhost:1666/api/health`. Deve mostrar `"ok": true`.
4. Teste de concorrência: dispare `Estoque` (~5 s) numa aba e abra outra tela ao mesmo tempo. A
   segunda deve responder sem esperar a primeira.
5. Baixe o NSSM (<https://nssm.cc/download>) e ajuste `NSSM` e `PYTHON` no topo de
   `servico\instalar_servico.bat` (hoje o NSSM 2.24 já está em `servico\nssm-2.24\` e o `.bat` aponta para
   ele; só o `PYTHON` precisa conferir). O caminho do Python veio do traceback do `erros.log`
   (`C:\Users\pcp2\AppData\Local\Python\pythoncore-3.14-64\python.exe`).

   > **Nota (2026-12-09):** a pasta `servico/nssm-2.24/` saiu do repositório no commit `8ea4089` (2026-11-27) e
   > existe só na **máquina de produção**, onde o serviço roda; `instalar_servico.bat` e `reparar_caminhos.bat`
   > continuam apontando para `%~dp0nssm-2.24\win64\nssm.exe`. A máquina de desenvolvimento não tem o NSSM nem o
   > serviço instalado: lá o servidor roda com `python oracle_server.py`. Numa instalação nova de produção, copie
   > o NSSM 2.24 para essa pasta.
6. Feche o servidor manual e rode `servico\instalar_servico.bat` como Administrador. Depois rode
   `servico\registrar_watchdog.bat`, também como Administrador.
7. O serviço roda como `LocalSystem`. Se ele não subir por falta de acesso ao Python, ao Instant
   Client ou ao `.env`, veja `logs/servico-stderr.log` e descomente a linha `ObjectName` do
   `.bat` para rodar com o usuário do Windows.
8. Teste de queda: finalize o `python.exe` no Gerenciador de Tarefas. O serviço deve voltar em ~5 s.

### 6.4 Validação feita antes de entregar

Não havia acesso ao Oracle de produção nem shell na máquina do servidor. Por isso a validação foi um
smoke test local do `oracle_server.py` novo (ainda arquivo único, antes da divisão em `main.py`), sob uvicorn, com o `oracledb.create_pool` substituído
por um pool falso cuja consulta demora 3 s:

- **Concorrência.** Com uma consulta lenta em andamento, `/favicon.png` respondeu em **0,09 s**. O
  código anterior, no mesmo teste, levou **2,6 s** (event loop bloqueado).
- **Health check.** `/api/health` respondeu 200 durante a consulta lenta, sem gravar linha no log
  por IP. Com o `SELECT 1` falhando, devolveu 503 e registrou a linha no `erros.log`.
- **Contexto de log.** O `_req_id` apareceu nas linhas "Conexao Oracle aberta/fechada" executadas
  dentro da thread, então os `contextvars` continuam propagando.
- **Parâmetros do pool.** Os parâmetros foram validados contra `oracledb.PoolParams` (26.0.1). O
  descritor gerado ficou:
  `(DESCRIPTION=(EXPIRE_TIME=1)(TRANSPORT_CONNECT_TIMEOUT=10)(ADDRESS=...)(CONNECT_DATA=(SID=...)))`.
- **Sintaxe.** `python -m py_compile` sem erro.

O que **não** foi validado: o comportamento com o Oracle real (ping de conexão morta, `call_timeout`
em modo thick), a suíte `pytest` e os scripts `.bat`/`.ps1`, que não foram executados num Windows.

### 6.5 Mudanças posteriores nos scripts (até 2026-10-29)

- **[`servico/reparar_caminhos.bat`](../servico/reparar_caminhos.bat)** (novo): reaponta o serviço e o watchdog para a pasta onde o próprio
  arquivo está, para usar depois de mover/copiar a pasta do projeto (o Windows grava o caminho do
  `nssm.exe` no serviço e o NSSM grava a pasta de trabalho e os logs). Faz `sc config ... binPath=`,
  refaz `AppDirectory`/`AppStdout`/`AppStderr`/`Start`, recria a tarefa `GerenciadorMazi Watchdog` e
  reinicia o serviço. Rodar como Administrador. O `instalar_servico.bat` também deriva a pasta de
  `%~dp0..`, em vez de um caminho fixo como na proposta da seção 2.3.
- **[`servico/watchdog.ps1`](../servico/watchdog.ps1)** ficou mais completo que o rascunho da seção 2.3: lê `SERVER_PORT` do `.env`
  (fallback 8000) e usa `127.0.0.1`; só considera falha depois de `Invoke-RestMethod` com timeout de 15 s;
  registra "lento" (> 5 s), heartbeat de hora em hora, aviso de serviço parado/inexistente (no primeiro
  minuto e a cada 30 min, sem subir serviço parado) e "servico voltou a Running"; usa
  `Restart-Service -Force`. Marcadores em `logs/watchdog.falhas` e `logs/watchdog.parado`.
- O `/api/health` atual (em `oracle_server.py`, região "Health check") bate com a seção 6.1: 200 com
  `ok`, `oracle_ms`, `pool` (`abertas`, `em_uso`, `max`) e `hora`; 503 com `ok: false`, `erro` e `pool`.

### 6.6 Estado em 2026-12-09

Conferido só por leitura do código (nada rodado contra o Oracle nem no serviço):

- **Pool, `call_timeout` e `/api/health`** batem com a seção 6.1: mesmas variáveis `DB_POOL_*`, `DB_EXPIRE_TIME_MIN`
  e `DB_CALL_TIMEOUT_MS`, com os mesmos defaults; `_build_dsn()` põe `(EXPIRE_TIME=…)(TRANSPORT_CONNECT_TIMEOUT=10)` no
  descritor; o `/api/health` devolve o que está em 6.1 e 6.5.
- **Pastas:** o `main.py` está em [`backend/main.py`](../backend/main.py) desde 2026-12-07; o bloco `__main__` do
  `oracle_server.py` põe `backend/` no `sys.path` antes do `import main`. O serviço continua chamando `oracle_server.py`
  (`AppParameters oracle_server.py`, pasta `%~dp0..`), sem mudança nos scripts.
- **Middleware que não estava neste plano, `performance_monitor`** (em `oracle_server.py`, logo depois do
  `_log_requisicoes`): grava uma linha por requisição (menos `/api/health`) no logger `api.performance`, que escreve no
  stderr — com o serviço, em `logs/servico-stderr.log`, girado a cada 10 MB pelo NSSM — e põe o cabeçalho
  `X-Process-Time` na resposta.
- O `oracle_server.py` também carrega o Inventário (região `Inventario`, pasta [`Inventario/`](../Inventario/)); se
  falhar, só o inventário fica desativado e o servidor sobe.
- `instalar_servico.bat` e `watchdog.ps1` ainda citam este documento pelo nome antigo
  (`plano-estabilidade-servidor-24x7.md`) em comentários; hoje ele se chama `feat-plano-estabilidade-servidor-24x7.md`.
- A fase 0 (suíte antes/depois) e a fase 5 (ADR) continuam sem verificação registrada.
