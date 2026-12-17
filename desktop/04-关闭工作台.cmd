@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
 echo Please install Node.js 20+ from https://nodejs.org/
 pause
 exit /b 1
)
node "%~dp0launch.mjs" close "%~1"
set "result=%errorlevel%"
pause
exit /b %result%
