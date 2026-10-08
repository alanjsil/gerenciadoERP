@echo off
cd /d "%~dp0"
start "" http://localhost:1666
python oracle_server.py
pause
