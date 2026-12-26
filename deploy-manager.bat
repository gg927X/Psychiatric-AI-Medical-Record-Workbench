@echo off
chcp 65001 >nul
title Deploy Manager - Psych MedRecord Assistant
cd /d "%~dp0"
rem Prefer the bundled runtime (offline bundle): keeps behaviour identical to the app itself.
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

rem ---------------------------------------------------------------------
rem  Deploy manager: a small web UI that stops the service, backs up the
rem  database, overlays a package, then restarts and health-checks it.
rem  Patient data (server\data), server\.env, uploads and logs are never
rem  touched by design - see docs\DEPLOY-PORTABLE.md chapter 6.
rem
rem  Optional arguments are passed through, e.g.:
rem     deploy-manager.bat --port 4000 --target D:\psy-medrecord
rem     deploy-manager.bat --host 0.0.0.0 --token my-secret
rem ---------------------------------------------------------------------
"%NODE%" tools\deployer\deployer.mjs %*

echo.
echo Deploy manager has stopped. The application service is NOT affected.
pause
