@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 22.5+ لازم است: https://nodejs.org & pause & exit /b 1)
:run
if not exist node_modules\express goto npm
if exist .update-npm goto npm
goto node
:npm
call npm install --omit=dev --no-audit --no-fund
if exist .update-npm del .update-npm
:node
node src\index.js
rem 75 = an update was installed from GitHub: start the new version.
if %ERRORLEVEL%==75 goto run
pause
