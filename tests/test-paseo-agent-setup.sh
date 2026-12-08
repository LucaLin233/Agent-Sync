#!/bin/sh
# paseo-agent-setup 插件入口：类型检查与完整单元测试。
# 依赖只由 CI 的 plugin-deps 步骤从 lockfile 预装；本机未预装时明确失败，不跳过、不假绿。
set -eu
cd "$(dirname "$0")/../tools/paseo-agent-setup" || exit 2
command -v npm >/dev/null 2>&1 || { echo "npm 不可用：本入口须由 CI 预装依赖后运行" >&2; exit 2; }
command -v node >/dev/null 2>&1 || { echo "node 不可用：本入口须由 CI 预装依赖后运行" >&2; exit 2; }
[ -d node_modules ] || { echo "node_modules 缺失：本入口须由 CI 预装依赖后运行" >&2; exit 2; }
npm run typecheck
npm test
