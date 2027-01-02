---
name: luca-agent
description: 受派、运行端、Paseo、Minis、记忆和 Agent-Sync。纯公开答疑无其他触发免用。
---
# 运行端与受管规则

先完整加载 `luca-core`。按动作合读分支，分核当前端与管理目标。缺本端补充沿用总控。取值缺失且无明示默认值停依赖项，禁借别端能力。

## 受派只读已核本地仓库

本节仅限宿主已核离线副本的任务执行单次查询。仅查 HEAD、分支、状态不查目录、平台或远端。查状态时只用一次 git status（已含 HEAD），禁止追加 git log。仅受派不触发负责人、平台派发或角色验收分支。派发方按实际动作另读。

宿主读 host 并加对应 CLI 分支，其他端按本端入口。两入口读完，禁先查标记，同轮可并取已知的必读分支。两法均勿探源码，按完整分支名选段，核起止唯一、正文齐全，勿整读分支文件。

- 同根已核可信包（本次有证据确认两包及脚本同版本、来源可信且未变）在共同父目录不继承环境用 `env -i PATH=/usr/bin:/bin python3 -I -B luca-core/scripts/read-rules.py repo-codex`（Claude Code 换 repo-claude）。成功已含下列四支、host 和 CLI。
- 其他端、异根、版本不一致或未核、无工具或脚本未核，人工按原文等效选段。

受派只读首条仓库命令前完整读 `luca-core/references/review.md`〔分支 assignment〕。
受派仓库只读首条仓库命令前完整读 `luca-core/references/execution.md`〔分支 safety〕及 同文件〔分支 repo-command〕。无凭据 Git 也属辅助进程，启动前完整读 同文件〔分支 test-production〕。

须先核创建来源、角色、模型、父子、工作区与权限。不得扩父权限、绕审批、读历史或维护记忆。仅按原时限回传查询依据和结果。其他受派按核心完整流程。

## 运行端

- Minis App 启动且当次可用 App 注入的会话目录或 minis-*、apple-* 通道读 `references/runtime-minis.md`；同名目录不足为证。仅 Minis 端可操作 App 配置、手机文件、原生工具和技能登记。配置、运行时和编辑另读 `references/minis.md`〔分支 minis〕。
- 宿主读 `references/runtime-host.md`〔分支 host〕；Codex CLI 加 `references/runtime-codex.md`〔分支 codex〕，Claude Code 加 `references/runtime-claude.md`〔分支 claude〕，同项用具体端规则。这两个 CLI 安装、迁移、技能发现或加载核验另读 `references/runtime-codex.md`〔分支 codex-install〕或 `references/runtime-claude.md`〔分支 claude-install〕。
- Paseo 安装、迁移、角色来源、私人追加、鉴权，以及 Dim 各角色首次操作、恢复、技能发现或加载核验读 `references/runtime-paseo.md`〔分支 paseo-startup〕；派发、跟进、审批和角色验收读 同文件〔分支 paseo-dispatch〕；主会话恢复读 同文件〔分支 paseo-resume〕；管理查询、配置、工作区操作及画板交付或迭代读 同文件〔分支 paseo-operations〕，观测台另读 同文件〔分支 paseo-observatory〕。仅派发所需 Profile、provider 和原任务核验按派发分支。

- Paseo 产品答疑和排障优先用 `paseo-help`，操作先核本端规则，再按需用 `paseo`。

## 记忆和规则

- 记忆操作、用户要求记住或因纠正、故障、可复用发现需查用经验时读 `references/memory-common.md`〔分支 memory-common〕；仅报告事实不触发维护。
- 仅咨询 Agent-Sync 的阶段授权或规则风险时读 `references/sync.md`〔分支 sync〕。判断规则风险另读 `references/sync.md`〔分支 sync-risk〕。判断合并或分支删除边界另读 `references/sync.md`〔分支 sync-github〕。咨询本身不触发运行端、派发或独审。GitHub 权限另按领域规则。
- 改写、巡检或同步受管提示词、角色、技能和包内资源，维护规则仓库或其测试时读 `references/sync.md`〔分支 sync〕，再按动作补齐分支。

MIT 精选改写，Copyright (c) 2026 Matt Pocock、Copyright (c) 2026 OpenMinis。全文见 LICENSE.matt-pocock.txt、LICENSE.openminis.txt，范围见仓库 skills-sources.md。
