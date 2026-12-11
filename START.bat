@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Учёт игрушек — сервер
echo ==========================================
echo   УЧЁТ ИГРУШЕК
echo ==========================================
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js не найден. Установи Node.js LTS с https://nodejs.org/
  pause
  exit /b 1
)
if not exist node_modules (
  echo Первый запуск: устанавливаю зависимости...
  call npm install
  if errorlevel 1 (
    echo Не удалось установить зависимости. Проверь интернет.
    pause
    exit /b 1
  )
)
echo.
echo Запускаю сайт. Не закрывай это окно, пока сайт нужен.
echo Адрес на этом ПК: http://localhost:3000
echo Первый PIN администратора: 2468
echo Первый PIN работника: 1357
echo Сразу после входа смени оба PIN-кода!
echo.
call npm start
pause