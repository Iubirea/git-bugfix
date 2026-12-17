@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 请先安装 Node.js 20 或更高版本。
  pause
  exit /b 1
)
where git >nul 2>nul
if errorlevel 1 (
  echo 请先安装 Git for Windows。
  pause
  exit /b 1
)
node "%~dp0launch.mjs" --open
if errorlevel 1 pause
