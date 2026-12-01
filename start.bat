@echo off
REM PLY -> 3D Tiles 转换工具：检查依赖并启动
REM 双击运行；首次会自动 npm install，之后直接启动并打开浏览器
chcp 65001 >nul
cd /d "%~dp0"

if not exist node_modules (
    echo.
    echo   首次运行，正在安装依赖（npm install）...
    echo.
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        echo.
        echo   依赖安装失败：请确认已安装 Node.js 18+ 且网络可用。
        pause
        exit /b 1
    )
)

echo.
echo   正在启动服务，浏览器将自动打开 http://127.0.0.1:8130/__tool/
echo   查看器：http://127.0.0.1:8130/__viewer/
echo   关闭本窗口即停止服务。
echo.
node server.mjs --open --port 8130

echo.
echo   服务已结束。
pause
