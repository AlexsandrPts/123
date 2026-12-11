@echo off
cd /d "%~dp0"
title LocalTunnel
echo Создаю ссылку...
echo Сначала убедись, что START.bat уже запущен.
lt --port 3000
pause