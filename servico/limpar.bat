@echo off
rem ==========================================================================
rem  Limpeza sob demanda do projeto (Gerenciador MAZI). Apaga cada caminho
rem  listado em rm.clean (relativo a raiz do projeto; aceita arquivo, pasta
rem  ou curinga). NAO REVERSIVEL - pede confirmacao antes de apagar.
rem
rem  Uso: dois cliques, ou rodar de um terminal. Nao precisa ser Administrador.
rem ==========================================================================
setlocal enabledelayedexpansion

set PASTA=%~dp0..
pushd "%PASTA%"
set PASTA=%CD%
popd
set LISTA=%~dp0rm.clean

if not exist "%LISTA%" (
    echo [ERRO] Nao encontrei %LISTA%
    pause & exit /b 1
)

echo Itens a apagar (base: %PASTA%):
echo.
for /f "usebackq eol=# tokens=* delims=" %%L in ("%LISTA%") do (
    set "LINHA=%%L"
    if defined LINHA (
        echo !LINHA! | findstr /b /i "rem" >nul
        if errorlevel 1 echo   - !LINHA!
    )
)
echo.
set /p CONFIRMA="Confirma a limpeza acima? (S/N) "
if /i not "%CONFIRMA%"=="S" (
    echo Cancelado.
    pause & exit /b 0
)

for /f "usebackq eol=# tokens=* delims=" %%L in ("%LISTA%") do (
    set "LINHA=%%L"
    if defined LINHA (
        echo !LINHA! | findstr /b /i "rem" >nul
        if errorlevel 1 (
            set "ALVO=%PASTA%\!LINHA!"
            if exist "!ALVO!\*" (
                echo Apagando pasta !LINHA! ...
                rmdir /s /q "!ALVO!"
            ) else (
                dir /b "!ALVO!" >nul 2>&1
                if not errorlevel 1 (
                    echo Apagando !LINHA! ...
                    del /f /q "!ALVO!"
                )
            )
        )
    )
)

echo.
echo Limpeza concluida.
pause
