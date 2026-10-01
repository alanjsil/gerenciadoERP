@echo off
rem ==========================================================================
rem  Backup sob demanda do projeto (Gerenciador MAZI). Gera um .zip com
rem  timestamp em backups\, ignorando os itens listados em backup.ignore
rem  (um padrao por linha, sintaxe robocopy /XD e /XF).
rem
rem  Uso: dois cliques, ou rodar de um terminal. Nao precisa ser Administrador.
rem ==========================================================================
setlocal enabledelayedexpansion

set PASTA=%~dp0..
pushd "%PASTA%"
set PASTA=%CD%
popd
set IGNORE=%~dp0backup.ignore
set DESTINO=%PASTA%\backups
set CARIMBO=%date:~-4%%date:~3,2%%date:~0,2%_%time:~0,2%%time:~3,2%%time:~6,2%
set CARIMBO=%CARIMBO: =0%
set STAGE=%TEMP%\mazi-backup-%CARIMBO%
set ZIP=%DESTINO%\ppcp-backup-%CARIMBO%.zip

if not exist "%IGNORE%" (
    echo [ERRO] Nao encontrei %IGNORE%
    pause & exit /b 1
)

rem Classifica cada linha: contem * ou ? -> padrao de arquivo (/XF);
rem senao -> nome de pasta, casado em qualquer nivel (/XD), sintaxe robocopy.
set XD=
set XF=
for /f "usebackq eol=# tokens=* delims=" %%L in ("%IGNORE%") do (
    set "LINHA=%%L"
    if defined LINHA (
        echo !LINHA! | findstr /b /i "rem" >nul
        if errorlevel 1 (
            echo !LINHA!| findstr /c:"*" /c:"?" >nul
            if errorlevel 1 (
                set XD=!XD! "!LINHA!"
            ) else (
                set XF=!XF! "!LINHA!"
            )
        )
    )
)

echo Preparando copia temporaria em %STAGE% ...
if exist "%STAGE%" rmdir /s /q "%STAGE%"
robocopy "%PASTA%" "%STAGE%" /E /XD %XD% /XF %XF% /R:1 /W:1 /NFL /NDL /NJH /NJS /NP
if %errorlevel% geq 8 (
    echo [ERRO] robocopy falhou ^(codigo %errorlevel%^)
    pause & exit /b 1
)

if not exist "%DESTINO%" mkdir "%DESTINO%"

echo Compactando para %ZIP% ...
powershell -NoProfile -Command "Compress-Archive -Path '%STAGE%\*' -DestinationPath '%ZIP%' -CompressionLevel Optimal"
if errorlevel 1 (
    echo [ERRO] Falha ao compactar.
    rmdir /s /q "%STAGE%"
    pause & exit /b 1
)

rmdir /s /q "%STAGE%"
echo.
echo Backup concluido: %ZIP%
pause
