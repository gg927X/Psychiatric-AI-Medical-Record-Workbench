@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem Prefer the bundled runtime (offline bundle).
set "NODE=%~dp0runtime\node.exe"
if exist "%NODE%" goto run
where node >nul 2>nul
if errorlevel 1 goto nonode
set "NODE=node"
goto run

:nonode
echo [ERROR] Node.js not found.
echo   Looked for: %~dp0runtime\node.exe  and  node.exe in PATH
pause
exit /b 1

:run
"%NODE%" scripts\stop.mjs
pause
