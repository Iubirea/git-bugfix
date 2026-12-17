@echo off
setlocal
cd /d "%~dp0"
node "%~dp0launch.mjs" --stop
if errorlevel 1 pause
