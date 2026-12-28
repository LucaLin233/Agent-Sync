---
name: luca-agent
description: 运行端与角色通道、Paseo 和 Minis 管理、跨任务记忆、受管规则编写及 Agent-Sync 同步和测试。按操作选择分支。
---
# 运行端与受管规则

先完整加载 `luca-core`。以下按实际动作合读，管理目标与当前运行端分开核实。缺本端补充规则时沿用总控，取值缺失且无明示缺省时停依赖项，不借用别端能力。

## 运行端

- Minis App 启动且当次可用 App 注入的会话目录或 minis-*、apple-* 通道，读 `references/runtime-minis.md`。同名目录不足为证。仅 Minis 端可操作 App 配置、手机文件、原生工具和技能登记。配置、运行时和编辑另读 `references/minis.md`〔分支 minis〕。
- 宿主读 `references/runtime-host.md`〔分支 host〕，Codex CLI 加 `references/runtime-codex.md`〔分支 codex〕，Claude Code 加 `references/runtime-claude.md`〔分支 claude〕。同项用具体端规则。安装、迁移、技能发现或加载核验另读对应 `references/runtime-codex.md`〔分支 codex-install〕或 `references/runtime-claude.md`〔分支 claude-install〕。
- Paseo 安装、迁移、角色来源、私人追加或鉴权读 `references/runtime-paseo.md`〔分支 paseo-startup〕。派发、跟进、审批和角色验收读 `references/runtime-paseo.md`〔分支 paseo-dispatch〕。主会话恢复读 `references/runtime-paseo.md`〔分支 paseo-resume〕。管理查询、配置、工作区操作及画板交付或迭代读 `references/runtime-paseo.md`〔分支 paseo-operations〕，观测台另读 `references/runtime-paseo.md`〔分支 paseo-observatory〕。仅派发所需的 Profile、provider 和原任务核验按派发分支。

## 记忆和规则

- 记忆操作、用户要求记住或因纠正、故障、可复用发现需查用经验时读 `references/memory-common.md`〔分支 memory-common〕。仅报告事实不触发维护。
- 改写、巡检或同步受管提示词、角色、技能和包内资源，维护规则仓库或其测试时读 `references/sync.md`〔分支 sync〕，再按动作补齐分支。

MIT 精选改写，Copyright (c) 2026 Matt Pocock、Copyright (c) 2026 OpenMinis。全文见 LICENSE.matt-pocock.txt、LICENSE.openminis.txt，范围见仓库 skills-sources.md。
