@echo off
rem Prepara cada LG conectado (WebView + MAZI Baixa). Veja instalar-aparelho.ps1.
rem   instalar-aparelho.bat                  -> WebView (se precisar) + Baixa
rem   instalar-aparelho.bat -Contagem        -> tambem instala o Contagem
rem   instalar-aparelho.bat -Quiosque        -> tambem define o Device Owner (modo quiosque)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar-aparelho.ps1" %*
echo.
pause
