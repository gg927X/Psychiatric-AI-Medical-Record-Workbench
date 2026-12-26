@echo off
chcp 65001 >nul
title Install autostart - Psych MedRecord Assistant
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
echo.
"%NODE%" scripts\autostart.mjs install %*
echo.
pause
