@echo off
rem ==========================================================================
rem  Reaponta o servico GerenciadorMazi e o watchdog para a pasta ONDE ESTE
rem  ARQUIVO ESTA. Use depois de mover/copiar a pasta OC para outro lugar
rem  (o Windows grava o caminho do nssm.exe no servico, e o NSSM grava a pasta
rem  de trabalho e os logs; nada disso acompanha a pasta quando ela e movida).
rem  Rodar como Administrador.
rem ==========================================================================
setlocal
set "NSSM=%~dp0nssm-2.24\win64\nssm.exe"
set "SERVICO=GerenciadorMazi"
pushd "%~dp0.."
set "PASTA=%CD%"
popd

net session >nul 2>&1
if errorlevel 1 (
    echo [ERRO] Rode este arquivo como Administrador.
    pause & exit /b 1
)
if not exist "%NSSM%" (
    echo [ERRO] nssm.exe nao encontrado em %NSSM%
    pause & exit /b 1
)
sc query %SERVICO% >nul 2>&1
if errorlevel 1 (
    echo [ERRO] Servico %SERVICO% nao existe. Rode instalar_servico.bat.
    pause & exit /b 1
)

if not exist "%PASTA%\logs" mkdir "%PASTA%\logs"

echo Pasta do projeto: %PASTA%
sc config %SERVICO% binPath= "\"%NSSM%\"" >nul
"%NSSM%" set %SERVICO% AppDirectory "%PASTA%"
"%NSSM%" set %SERVICO% AppStdout "%PASTA%\logs\servico-stdout.log"
"%NSSM%" set %SERVICO% AppStderr "%PASTA%\logs\servico-stderr.log"
"%NSSM%" set %SERVICO% Start SERVICE_AUTO_START

echo Reregistrando o watchdog no Agendador de Tarefas...
schtasks /Create /F /TN "GerenciadorMazi Watchdog" /RU SYSTEM /RL HIGHEST /SC MINUTE /MO 1 ^
  /TR "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"%~dp0watchdog.ps1\""

echo Reiniciando o servico...
"%NSSM%" restart %SERVICO%
timeout /t 8 /nobreak >nul
"%NSSM%" status %SERVICO%
echo.
echo Teste no navegador:  http://localhost:1666/api/health   (deve mostrar "ok": true)
echo Se nao subir, veja %PASTA%\logs\servico-stderr.log
pause
