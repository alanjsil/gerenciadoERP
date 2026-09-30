@echo off
rem ==========================================================================
rem  Registra o watchdog.ps1 no Agendador de Tarefas: a cada 1 minuto, como
rem  SYSTEM (precisa de permissao para reiniciar o servico), mesmo sem ninguem
rem  logado. Rodar como Administrador, DEPOIS de instalar_servico.bat.
rem  Remover:  schtasks /Delete /TN "GerenciadorMazi Watchdog" /F
rem ==========================================================================
net session >nul 2>&1
if errorlevel 1 (
    echo [ERRO] Rode este arquivo como Administrador.
    pause & exit /b 1
)
set SCRIPT=%~dp0watchdog.ps1
schtasks /Create /F /TN "GerenciadorMazi Watchdog" /RU SYSTEM /RL HIGHEST /SC MINUTE /MO 1 ^
  /TR "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"%SCRIPT%\""
if errorlevel 1 ( pause & exit /b 1 )
echo Watchdog registrado. Historico em logs\watchdog.log
pause
