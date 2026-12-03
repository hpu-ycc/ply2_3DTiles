#!/usr/bin/env bash
# PLY -> 3D Tiles 转换工具：检查依赖并启动（Linux / macOS）
# 用法：./start.sh    或者    bash start.sh
# 首次运行会自动 npm install，之后直接启动并尝试打开浏览器

set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
    echo ""
    echo "  未找到 node，请先安装 Node.js 18 或更高版本。"
    exit 1
fi

if [ ! -d node_modules ]; then
    echo ""
    echo "  首次运行，正在安装依赖（npm install）..."
    echo ""
    if ! npm install --no-audit --no-fund; then
        echo ""
        echo "  依赖安装失败：请确认 Node.js 版本 >= 18 且网络可用。"
        exit 1
    fi
fi

echo ""
echo "  正在启动服务"
echo "  转换界面：http://127.0.0.1:8130/__tool/"
echo "  查看器：  http://127.0.0.1:8130/__viewer/"
echo "  无桌面环境（服务器 / 容器）时浏览器不会自动打开，手动访问上面的地址即可。"
echo "  按 Ctrl+C 停止服务。"
echo ""

exec node server.mjs --open --port 8130
