@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 22.5+ لازم است: https://nodejs.org & pause & exit /b 1)
if not exist node_modules\express call npm install --omit=dev --no-audit --no-fund
node src\index.js
pause
