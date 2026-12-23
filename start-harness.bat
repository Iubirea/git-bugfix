@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

set "ROOT_DIR=%~dp0"
set "HARNESS_DIR=%ROOT_DIR%harness"
set "WEB_DIR=%HARNESS_DIR%\web"
set "VENV_DIR=%HARNESS_DIR%\.venv"
set "HARNESS_EXE=%VENV_DIR%\Scripts\harness.exe"
set "SKIP_BUILD=0"
set "PORT=17861"
set "EXTRA_ARGS="

:parse_args
if "%~1"=="" goto args_done
if /I "%~1"=="--skip-build" (
    set "SKIP_BUILD=1"
    shift
    goto parse_args
)
if /I "%~1"=="--port" (
    if not "%~2"=="" (
        set "PORT=%~2"
        set "EXTRA_ARGS=!EXTRA_ARGS! --port %~2"
        shift
        shift
        goto parse_args
    )
)
set "EXTRA_ARGS=!EXTRA_ARGS! %1"
shift
goto parse_args
:args_done

echo ==================================================
echo   Bugfix Harness - 一键清理、编译与启动
echo ==================================================
echo.

if not exist "%HARNESS_DIR%\pyproject.toml" (
    echo [错误] 未找到目录: %HARNESS_DIR%
    pause
    exit /b 1
)

echo [1/4] 清理占用端口 %PORT% 的旧进程...
set "KILLED_ANY=0"
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:":%PORT% .*LISTENING"') do (
    if not "%%P"=="0" (
        echo   发现旧进程 PID=%%P，正在强制结束...
        taskkill /F /T /PID %%P >nul 2>&1
        set "KILLED_ANY=1"
    )
)
if "!KILLED_ANY!"=="1" (
    ping -n 2 127.0.0.1 >nul
    echo   旧进程已清理完成。
) else (
    echo   端口 %PORT% 未被占用。
)

echo.
echo [2/4] 检查 Python 虚拟环境与后端依赖...
if not exist "%HARNESS_EXE%" (
    where python >nul 2>&1
    if errorlevel 1 (
        echo [错误] 未检测到 Python，请先安装 Python 3.12+ 并加入 PATH。
        pause
        exit /b 1
    )
    if not exist "%VENV_DIR%\Scripts\python.exe" (
        echo   正在创建虚拟环境: %VENV_DIR%
        python -m venv "%VENV_DIR%"
        if errorlevel 1 (
            echo [错误] 创建 Python 虚拟环境失败。
            pause
            exit /b 1
        )
    )
    echo   正在安装后端依赖...
    "%VENV_DIR%\Scripts\pip.exe" install -e "%HARNESS_DIR%[dev]"
    if errorlevel 1 (
        echo [错误] 安装 Python 后端依赖失败。
        pause
        exit /b 1
    )
) else (
    echo   后端环境已就绪: %HARNESS_EXE%
)

if "%SKIP_BUILD%"=="1" (
    echo.
    echo [3/4] 已指定 --skip-build，跳过前端编译。
    goto start_server
)

echo.
echo [3/4] 编译 TypeScript 前端...
set "PKG_MGR="
where pnpm >nul 2>&1
if not errorlevel 1 (
    set "PKG_MGR=pnpm"
) else (
    where npm >nul 2>&1
    if not errorlevel 1 (
        set "PKG_MGR=npm"
    )
)

if "%PKG_MGR%"=="" (
    echo [错误] 未检测到 pnpm 或 npm，请先安装 Node.js 20+。
    pause
    exit /b 1
)

pushd "%WEB_DIR%"
if not exist "node_modules" (
    echo   正在安装前端依赖 - %PKG_MGR% install...
    call %PKG_MGR% install
    if errorlevel 1 (
        popd
        echo [错误] 前端依赖安装失败。
        pause
        exit /b 1
    )
)

echo   正在执行类型检查与生产构建 - %PKG_MGR% run build...
call %PKG_MGR% run build
if errorlevel 1 (
    popd
    echo [错误] 前端编译失败。
    pause
    exit /b 1
)
popd

:start_server
echo.
echo [4/4] 启动 Bugfix Harness 服务 (端口 %PORT%) 并打开浏览器...
echo   按 Ctrl+C 可停止服务。
echo.
"%HARNESS_EXE%" serve --open !EXTRA_ARGS!
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo.
    echo [错误] 服务异常退出，退出码: %EXIT_CODE%
    pause
    exit /b %EXIT_CODE%
)

endlocal
