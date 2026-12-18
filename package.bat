@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem Start a new CMD parser after switching to UTF-8 for the menu script.
chcp 65001 >nul || exit /b 1
pushd "%~dp0" || exit /b 1
"%ComSpec%" /d /e:on /v:off /c build\release\package.cmd
set "result=%errorlevel%"
popd
exit /b %result%
