@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js not found. Please install Node.js 18+ first: https://nodejs.org/ & pause & exit /b 1)
node scripts\dev.mjs
pause
