@echo off
echo Git Bugfix
echo 1. Windows 一键安装版
echo 2. 免安装网页版
echo 3. Codex 插件导入版
echo 0. 退出
choice /c 1230 /n /m "请选择 [1/2/3/0] "
set "mode=%errorlevel%"
if "%mode%"=="4" goto done
if %mode% GTR 3 goto failed
if %mode% LSS 1 goto failed
node -e "if(Number(process.versions.node.split('.')[0]) < 20) process.exit(1)" >nul 2>&1 || goto neednode
where npm.cmd >nul 2>&1 || goto neednode
call npm.cmd ci --prefix build\release --include=optional --ignore-scripts --no-audit --no-fund || goto failed
set "releaseNode=build\release\node_modules\node-win-x64\bin\node.exe"
if not exist "%releaseNode%" goto needruntime
"%releaseNode%" build\release\make.mjs %mode% || goto failed
echo 打包成功，请查看 dist 目录。
pause
:done
exit /b 0
:neednode
echo 请安装 Node.js 20 或更新版本及 npm。
goto failed
:needruntime
echo 未能准备打包所需的 Node.js。请确认使用 Windows x64，并检查 npm 安装输出。
:failed
echo 打包失败，请检查上面的错误信息。
pause
exit /b 1
