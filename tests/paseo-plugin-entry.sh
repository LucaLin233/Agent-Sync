#!/bin/sh
# 两个 Paseo 插件入口共用的实现：$1 为相对仓库根的插件目录。
# 依赖只由 CI 的 plugin-deps 步骤从 lockfile 预装；本机未预装时明确失败，不跳过、不假绿。
set -eu
[ "$#" -eq 1 ] || exit 2
cd "$(dirname "$0")/../$1" || exit 2
command -v npm >/dev/null 2>&1 || { echo "npm 不可用：本入口须由 CI 预装依赖后运行" >&2; exit 2; }
command -v node >/dev/null 2>&1 || { echo "node 不可用：本入口须由 CI 预装依赖后运行" >&2; exit 2; }
[ -d node_modules ] || { echo "node_modules 缺失：本入口须由 CI 预装依赖后运行" >&2; exit 2; }
npm run typecheck
npm test
