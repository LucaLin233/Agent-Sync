#!/bin/sh
# paseo-agent-setup 插件入口：类型检查与完整单元测试。
# 依赖只由 CI 的 plugin-deps 步骤从 lockfile 预装；本机未预装时明确失败，不跳过、不假绿。
set -eu
exec sh "$(dirname "$0")/paseo-plugin-entry.sh" tools/paseo-agent-setup
