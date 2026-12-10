@echo off
rem ==========================================================================
rem  Instala o Gerenciador MAZI (oracle_server.py) como SERVICO do Windows via
rem  NSSM, com inicio automatico no boot e reinicio automatico se o processo
rem  morrer. Ver "Claude outputs\feat-plano-estabilidade-servidor-24x7.md", fase 4.
rem
rem  Pre-requisitos:
rem    1. Baixar o NSSM (https://nssm.cc/download), extrair e apontar NSSM
rem       abaixo para o nssm.exe da pasta win64.
rem    2. PARAR o servidor que estiver rodando manualmente (fechar a janela do
rem       "python oracle_server.py"), senao o servico nao consegue abrir a porta.
rem    3. Rodar ESTE arquivo como Administrador (botao direito > Executar como
rem       administrador).
rem
rem  Se mover a pasta depois, rode reparar_caminhos.bat (como Administrador).
rem  Para remover depois:  nssm stop GerenciadorMazi  &  nssm remove GerenciadorMazi confirm
rem ==========================================================================

set NSSM=%~dp0nssm-2.24\win64\nssm.exe
set SERVICO=GerenciadorMazi
set PASTA=%~dp0..
set PYTHON=C:\Users\pcp2\AppData\Local\Python\pythoncore-3.14-64\python.exe

net session >nul 2>&1
if errorlevel 1 (
    echo [ERRO] Rode este arquivo como Administrador.
    pause & exit /b 1
)
if not exist "%NSSM%" (
    echo [ERRO] nssm.exe nao encontrado em %NSSM% - ajuste a variavel NSSM no topo do arquivo.
    pause & exit /b 1
)
if not exist "%PYTHON%" (
    echo [ERRO] python.exe nao encontrado em %PYTHON% - ajuste a variavel PYTHON no topo do arquivo.
    echo        ^(descubra o caminho com:  where python  ou  py -c "import sys;print(sys.executable)"^)
    pause & exit /b 1
)
pushd "%PASTA%"
set PASTA=%CD%
popd
if not exist "%PASTA%\logs" mkdir "%PASTA%\logs"

echo Instalando servico %SERVICO% ...
"%NSSM%" install %SERVICO% "%PYTHON%"
"%NSSM%" set %SERVICO% AppParameters oracle_server.py
"%NSSM%" set %SERVICO% AppDirectory "%PASTA%"
"%NSSM%" set %SERVICO% DisplayName "Gerenciador MAZI (oracle_server.py)"
"%NSSM%" set %SERVICO% Description "Dashboard PPCP/MRP - API FastAPI + frontend estatico. Reinicio automatico em falha."
"%NSSM%" set %SERVICO% Start SERVICE_AUTO_START
rem Saida do console (print/stderr/tracebacks do uvicorn) vai para arquivo,
rem girando a cada 10 MB. Os logs por IP do app continuam em logs\ como sempre.
"%NSSM%" set %SERVICO% AppStdout "%PASTA%\logs\servico-stdout.log"
"%NSSM%" set %SERVICO% AppStderr "%PASTA%\logs\servico-stderr.log"
"%NSSM%" set %SERVICO% AppRotateFiles 1
"%NSSM%" set %SERVICO% AppRotateOnline 1
"%NSSM%" set %SERVICO% AppRotateBytes 10485760
rem Saida do processo (qualquer codigo) = reiniciar, esperando 5 s.
"%NSSM%" set %SERVICO% AppExit Default Restart
"%NSSM%" set %SERVICO% AppRestartDelay 5000
rem Parada: Ctrl+C primeiro (uvicorn fecha o pool Oracle com calma), depois forca.
"%NSSM%" set %SERVICO% AppStopMethodConsole 10000
rem Python sem buffer, para o log de stdout/stderr sair na hora.
"%NSSM%" set %SERVICO% AppEnvironmentExtra PYTHONUNBUFFERED=1
rem Recuperacao do proprio Windows, caso o NSSM em si caia.
sc failure %SERVICO% reset= 86400 actions= restart/5000/restart/5000/restart/30000 >nul

rem --------------------------------------------------------------------------
rem  Conta do servico: por padrao LocalSystem. Se o Oracle Instant Client, o
rem  Python ou os pacotes nao forem acessiveis por essa conta, rode o servico
rem  com o usuario do Windows que ja roda o servidor hoje (descomente e ajuste):
rem  "%NSSM%" set %SERVICO% ObjectName ".\pcp2" "SENHA_DO_WINDOWS"
rem --------------------------------------------------------------------------

rem --------------------------------------------------------------------------
rem  Energia: impede que o PC entre em suspensao/hibernacao na tomada, o que
rem  derruba a rede e as sessoes Oracle. Reverter: Configuracoes > Energia.
rem --------------------------------------------------------------------------
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
powercfg /change disk-timeout-ac 0

echo Iniciando servico...
"%NSSM%" start %SERVICO%
timeout /t 8 /nobreak >nul
"%NSSM%" status %SERVICO%
echo.
echo Teste no navegador:  http://localhost:1666/api/health   (deve mostrar "ok": true)
echo Se nao subir, veja %PASTA%\logs\servico-stderr.log
pause
