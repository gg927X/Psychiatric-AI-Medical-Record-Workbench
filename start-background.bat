@echo off
chcp 65001 >nul
title Start in background - Psych MedRecord Assistant
cd /d "%~dp0"
rem Prefer the bundled runtime (offline bundle): keeps the native SQLite ABI aligned.
set "NODE=%~dp0runtime\node.exe"
if exist "%NODE%" goto run
where node >nul 2>nul
if errorlevel 1 goto nonode
set "NODE=node"
goto run

:nonode
echo [ERROR] Node.js not found.
echo   Looked for: %~dp0runtime\node.exe  and  node.exe in PATH
echo   Fix: use the offline bundle that ships runtime\node.exe,
echo        or install Node.js 22/24 from https://nodejs.org/
pause
exit /b 1

:run

rem Starts the daemon with no console window left behind.
rem The script tries wscript first, then a detached node process, and only
rem reports success after /api/health answers.
"%NODE%" scripts\start-background.mjs 3001

echo.
echo Tips: run stop.bat to stop the service; run install-autostart.bat to start it at logon.
pause
