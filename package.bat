@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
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
node -e "if(process.versions.node.split('.')[0] !== '26') process.exit(1)" || goto neednode
call npm.cmd ci --prefix build\release --ignore-scripts --no-audit --no-fund || goto failed
node build\release\make.mjs %mode% || goto failed
echo 打包成功，请查看 dist 目录。
pause
:done
popd
exit /b 0
:neednode
echo 请安装 Node.js 26.x 和 npm。
:failed
echo 打包失败，请检查上面的错误信息。
popd
pause
exit /b 1
