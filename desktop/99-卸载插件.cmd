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
choice /M "Remove Git Bugfix from Codex"
if errorlevel 2 exit /b 0
node "%~dp0install.mjs" remove
set "result=%errorlevel%"
pause
exit /b %result%
