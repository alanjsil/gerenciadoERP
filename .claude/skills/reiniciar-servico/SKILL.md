---
name: reiniciar-servico
description: Reinicia o serviço do Windows GerenciadorMazi (NSSM) depois de editar main.py ou oracle_server.py, espera subir, confere GET /api/health e mostra o fim dos logs. Use quando o usuário pedir "reinicia o servidor/serviço", "aplica a mudança no backend" ou após alterar o backend.
disable-model-invocation: true
---

# Reiniciar o serviço GerenciadorMazi

Em produção o backend roda como serviço do Windows (`GerenciadorMazi`, via NSSM). O processo só
enxerga mudanças em `main.py` / `oracle_server.py` depois de reiniciar o serviço.

**Nunca** rode `python oracle_server.py` em paralelo: a porta já está ocupada pelo serviço.

## Passo a passo

1. Rode o script desta skill a partir da raiz do projeto (PowerShell):

   ```powershell
   powershell -ExecutionPolicy Bypass -File .claude\skills\reiniciar-servico\reiniciar.ps1
   ```

2. O script faz, em ordem: confere que o serviço existe → `nssm restart GerenciadorMazi`
   (cai para `Restart-Service` se o `nssm` não estiver no PATH) → espera até 60 s o
   `GET /api/health` responder 200 (porta lida de `SERVER_PORT` no `.env`) → imprime as últimas
   linhas de `logs/servico-stderr.log`, `logs/servico-stdout.log` e `logs/watchdog.log`.

3. Relate ao usuário: serviço reiniciou ou não, tempo até o `/api/health` responder e qualquer erro
   novo nos logs (traceback, `ORA-`, `DPY-`).

## Se falhar

- **Acesso negado / "Operation not permitted"**: reiniciar serviço exige PowerShell como
  administrador. Avise o usuário e peça para rodar o comando em um terminal elevado; não tente
  contornar.
- **Serviço não existe**: ele não foi instalado nesta máquina (`servico\instalar_servico.bat`). Diga
  isso ao usuário em vez de subir o servidor na mão.
- **Health não responde em 60 s**: leia `logs/servico-stderr.log` — erro de sintaxe em `main.py`
  e falha de conexão com o Oracle são as causas mais comuns. O watchdog (`logs/watchdog.log`)
  também reinicia sozinho se o health falhar 3 min seguidos.
