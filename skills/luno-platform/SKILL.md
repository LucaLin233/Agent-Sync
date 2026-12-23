---
name: luno-platform
description: 当前运行端（Minis、宿主端 Codex、Claude Code 及 paseo）的派发、文件编辑、临时目录、截断与执行环境等端机制；跨任务记忆读写、更正、事故复发与规则固化（共同规则、Minis 端自持）；CCHP 控制面与官方 CLI；Minis/iSH 配置运行时。
---
# LUNO｜平台配置、运行时与本端记忆

现行 Paseo 六角色（机器键/角色名）：`dispatch` 总控调度、`implement` 编码实施、`deploy` 生产运维、`review` 独立审查、`investigate` 故障排查、`write` 文稿撰写。总控调度唯一跨角色派发并承担主会话记忆/状态义务；五专业角色不转派、不承担主会话派发/记忆/状态义务，开始先完整加载 `luno-core`。旧 LUNO/LENS/FORGE、原生 CLI/Minis 入口保留。详见 `references/runtime-paseo.md`。

以下各项仅适用于标明的产品，不跨用能力、入口、实例或凭据。

## 运行端

中立规则以「当前端〈槽位〉」引用下列规则类和取值类机制。按当前端完整读取对应资源：

- Minis 端（本会话由 Minis App 启动，且至少一项 App 侧通道当次可调用：App 注入的 `/var/minis/` 会话目录、`minis-*` 或 `apple-*`；仅有同名目录可读不算）读 `references/runtime-minis.md`；执行位置、Shell、宿主、文件与网络各层证据按该资源〈执行环境〉核。
- Codex 端（宿主为 Codex CLI）读 `references/runtime-codex.md`〔分支 codex〕 和 `references/runtime-host.md`〔分支 host〕。
- Codex 端的原生安装、迁移、技能发现、技能根查询或实际加载核验前，另完整读取 `references/runtime-codex.md`〔分支 codex-install〕。
- Claude Code 端（宿主为 Claude Code）读 `references/runtime-claude.md`〔分支 claude〕 和 `references/runtime-host.md`〔分支 host〕。
- Codex 或 Claude Code 端检索或写入宿主经验日志，或对其规划、审查前，另完整读取 `references/runtime-host.md`〔分支 host-memory〕。
- Claude Code 端的安装器安装、同步、`CLAUDE.md` 渲染或角色启动核验前，另完整读取 `references/runtime-claude.md`〔分支 claude-install〕。
- 核对 Paseo 的安装、迁移、角色启动布局、私人追加或登录鉴权前，完整读取 `references/runtime-paseo.md`〔分支 paseo-startup〕。核验实际角色还须读派发分支。
- Codex 或 Claude Code 端通过 Paseo 派发、追问、处理子代理审批或核验角色前，完整读取 `references/runtime-paseo.md`〔分支 paseo-dispatch〕。
- 派发所需的 Profile、provider 和原任务状态查询按派发分支及其前置，不因此加载产品管理规则。另做 Paseo 的查询、管理、配置或恢复前，完整读取 `references/runtime-paseo.md`〔分支 paseo-operations〕。观测台任务另完整读取 `references/runtime-paseo.md`〔分支 paseo-observatory〕。
- Paseo 场景要交付或比较明确画板/可视化草图、线框、原型，或迭代已有画板时，完整读取 `references/runtime-paseo.md`〔分支 paseo-operations〕；纯文字方案取舍和按定稿实现不触发。
- 接续 Paseo 主会话前，完整读取 `references/runtime-paseo.md`〔分支 paseo-resume〕。涉及子代理操作时同时读取〔分支 paseo-dispatch〕。

无法确定当前端，或当前端没有登记资源时，只停依赖这些槽位的步骤并报告。当前端资源未列出某槽位时分两类处理。

- **规则类**（派发通道、通用兜底、文件编辑、截断与压缩、临时目录、执行环境）表示本端没有补充规则，按引用处的中立规则执行。
- **取值类**（秘密注入、技能根、工作副本、远端工作目录、连接清单、Surge 控制目标）表示本端没有该取值，依赖它的操作停止并报告缺口，不猜路径，也不借用其他端的取值。

引用处另写了缺省做法的（如连接清单缺失时向用户索取、通用兜底缺失时报告不可用），按引用处执行。端资源只给本端机制和取值，不新增或削弱引用处的义务，也不授予权限。

## 管理产品

- Minis 配置或运行时任务，完整读 `references/minis.md`〔分支 minis〕。
- 仅查 CCHP 公开功能、文档或离线 CLI 帮助，不涉及实例、操作建议或副作用判断时，完整读取 `references/cchp.md`〈现查资料〉，不走管理面。其余 CCHP 任务（含部署、认证和写入）先完整读取 `references/cchp.md`〔分支 cchp-common〕及其指定分节；范围不明读全文。

跨产品取并集。

## Minis执行能力

**正文可读不等于本端有能力**：本技能的正文可以在各端只读加载，但其中的 **Minis 专属操作只在 Minis 端可用**；共同记忆仍按各自的能力和授权执行。其他端不能声称可以调用 `minis-config`、读写 `/var/minis/*`、使用 `apple-*`/`minis-*` 或刷新 App 技能元数据；遇到这类操作只在咨询层面处理，本端确有可用通道且获准时才转交。

## 处理记忆

- 实际涉及记忆读写、检索、更正、整理，或确需保存经验、实施经验固化（包括非平台任务），先完整读取 `references/memory-common.md`〔分支 memory-common〕，再按原触发读取共同维护、纠正及本端资源。
- Minis 的 LUNO 主会话和 Paseo 的总控调度或旧入口 LUNO 主会话按端写入：Minis 按 `references/minis-memory.md`〔分支 minis-memory〕，Paseo 按 `references/runtime-host.md`〔分支 host-memory〕。
