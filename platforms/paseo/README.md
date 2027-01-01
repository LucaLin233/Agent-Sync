# Paseo 官方原版 CCHP 与 CCH 部署

本目录提供 Paseo 的配置示例与迁移说明，使用官方配置和 MCP 工具。维护者先在与目标 daemon 同版本的隔离实例核对示例，再到目标实例合并配置并验收。

## 仓库分支与插件发布

- `main` 是共享提示词、技能、平台适配和插件的源码主线，也是 Paseo 插件的发布来源。开发与串行合并按[同步顺序](../../skills/luca-agent/references/sync.md#同步顺序)执行。宿主受管检出仍按既有同步流程更新，插件按各自说明独立安装和更新。
- [Paseo 工具箱](../../tools/paseo-tools/README.md) 与 [统一会话装配](../../tools/paseo-agent-setup/README.md) 使用独立的目录与运行 ID。Paseo 0.18.1 的 Git 插件从仓库 `main` 安装并检查更新。更新提示按仓库提交产生，更新前可检查目标插件目录在两个提交间的差分。需要固定版本时使用已核对的完整提交 SHA。
- 修改共享规则正文走主线 PR。修改安装、版本切换和回退步骤时更新本节及对应插件 README。角色 Profile、provider 原生技能发现与插件 MCP 装配按目标 daemon 的实际设置验收。

## 目录适配器

[`codex-catalog/`](codex-catalog/README.md) 提供仅监听回环的 Codex 目录适配器。各路由可单独配置思考档、速度档、原生目录补缺、模型过滤和同系列低版本模板继承；可选开启 `queryMode: "client_version"`（严格校验调用方查询后才转发该单个值给原生补缺）与 `modelRules`（正则家族档位/速度规则），以及默认关闭的 `equivalenceMode` 等价对齐。Codex CLI 自动刷新和文件式 Claude 远端拉取默认关闭，启用时必须在安装副本的 `deployment-policy.mjs` 中分别登记受信 CLI 绝对路径和完整 HTTPS 地址（`TRUSTED_CLAUDE_SYNC_URLS`），配置必须与清单精确匹配。

`codex-catalog/` 内三个 Claude 模型工具边界不同，互不替代：

- `claude-models-preview.mjs`：只读离线预览本地快照，不访问网络、不写文件、不接触 daemon。
- `claude-models-sync.mjs`：可定时运行的**本地配置文件写入**同步。默认预览，显式 `--apply` 才原子写文件；远端拉取只走 `deployment-policy.mjs` 的静态 `TRUSTED_CLAUDE_SYNC_URLS` 白名单（无凭据请求），不读网关密钥、不连接或修改运行中的 daemon；保留已有行和未知字段、从不删除已下架模型；提供漂移检测、排他锁与备份，回滚用该工具自己的 `--restore`（离线快照和恢复可使用默认的空清单）。
- `claude-daemon-sync.mjs`：可选的 **daemon RPC 精确同步**（配套 `exec-whitelist.py` 与 `paseo-claude-sync` timer/service 示例）。默认预览，只有 `apply` 严格为布尔 `true`（CLI `--apply`）才经官方 Paseo client 的 `getDaemonConfig`/`patchDaemonConfig` 修改运行中 daemon 的 `providers.<id>.models`。它不使用 `TRUSTED_CLAUDE_SYNC_URLS`：上游来源为配置内固定 HTTPS origin 或 `baseUrlEnv` 加可选 `originSha256` 固定摘要（并防 origin 碰撞），Bearer 密钥从指定环境变量经白名单包装器注入；上游返回完整响应（`has_more` 为布尔 `false`、非空且有 Claude 模型）时才精确同步并下架已移除 ID，单路缺密钥/部分/失败只保留该路旧行并记入顶层 `degraded`，另一路照常。它校验 pid 文件与 owner socket 属主、`serverId`、配置漂移、写后回读与基于内核 `flock` 的跨进程互斥锁（不删除/替换锁文件，进程退出由内核释放）；写后确认异常时按 `patch_failed`/`readback_failed`/`write_unverified` 报告并以退出码 1 结束，恢复靠预览核实和重跑幂等收敛（或事先备份 models 后经官方 RPC 恢复），**不能**用文件工具的 `--restore`。详见 [`codex-catalog/README.md`](codex-catalog/README.md)。

## 固定来源

下列接口的原始依据取自 Paseo v0.17.1 固定提交 `043f0995d4d7e91ab12f3eecef1afce055a81972`。派发使用的清单和 Profile 字段沿用相同接口，现场按实际版本回读。

- [agent-profile.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/protocol/src/agent-profile.ts)：Profile 字段是 `id`、`name`、`provider`、可选的 `model`、`modeId`、`thinkingOptionId`、`featureValues`/`options`、`notes`。Paseo v0.18.0 起另有创建时生效的可选 `systemPrompt`（[发布说明](https://github.com/getpaseo/paseo/releases/tag/v0.18.0)、[PR #10996](https://github.com/getpaseo/paseo/pull/10996)、[v0.18.0 agent-profile.ts](https://github.com/getpaseo/paseo/blob/v0.18.0/packages/protocol/src/agent-profile.ts)），只作用于新建 agent，不能改写已在运行的会话。
- [provider-config.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/protocol/src/provider-config.ts)：自定义 provider 用 `extends`、`label`、`command`、`env`、`enabled` 等字段；内置 ID 为 `claude`、`codex`、`copilot`、`opencode`、`pi`、`omp`。
- [provider-registry.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/provider-registry.ts)：派生 provider 先解析 `extends` 基座，再应用自身 `enabled`。内置入口可禁用，派生 provider 仍能继承对应基座。
- [codex/options.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/providers/codex/options.ts)：Codex options 是严格对象；`service_tier` 是受支持的 composer 控制项，`paseo_role`/`paseo_upstream` 等未知键会被拒绝。
- [paseo-tools.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/tools/paseo-tools.ts)：`list_profiles` 与 `create_agent` 的接口；同 provider 的子会话继承父 `providerOptions`，显式 `settings.features` 覆盖同名键。Paseo 0.19.0 的 `list_profiles` 说明要求把 Profile 的 `options` 抄成 `settings.features`、`systemPrompt` 抄成 `settings.systemPrompt`（[v0.19.0 实现](https://github.com/getpaseo/paseo/blob/8c2c5d510379de557721022f5af3c38e27960498/packages/server/src/server/agent/tools/paseo-tools.ts#L3390-L3412)）；旧 Profile 的 `featureValues` 仍按兼容值读取，同键以 `options` 为准。
- [agent-manager.ts（v0.23.0）](https://github.com/getpaseo/paseo/blob/v0.23.0/packages/server/src/server/agent/agent-manager.ts)、[system-prompt.ts（v0.23.0）](https://github.com/getpaseo/paseo/blob/v0.23.0/packages/server/src/server/agent/system-prompt.ts)：`daemon.appendSystemPrompt` trim 后作为额外 developer instructions 送到该 daemon 的非内部交互式会话，官方默认提示词 `daemon.defaultSystemPrompt` 缺省关闭、与私人追加独立，不改写 `AGENTS.md`。v0.17.4 复核同一 `trim()` 行为（[实现](https://github.com/getpaseo/paseo/blob/v0.17.4/packages/server/src/server/agent/system-prompt.ts)）。v0.18.0 同文件把 Profile 的 `systemPrompt`、daemon 的 append 文本和插件附加文本依次 trim 后以空行拼接（[实现](https://github.com/getpaseo/paseo/blob/v0.18.0/packages/server/src/server/agent/system-prompt.ts)）。该字段是私人追加提示词的唯一真源，由用户在主力 daemon 维护并适用于该 daemon 的非内部交互式会话，不来自本仓库示例，维护按 [sync-host](../../skills/luca-agent/references/sync.md#branch-sync-host)。
- [config.ts](https://github.com/getpaseo/paseo/blob/8c2c5d510379de557721022f5af3c38e27960498/packages/server/src/server/config.ts#L521-L549)：Paseo 0.19.0 优先读 `daemon.tools.enabled` 与 `daemon.tools.groups`，缺失时回退旧 `daemon.mcp.enabled`/`injectIntoAgents`（任一为 false 即关闭）；工具组默认 `orchestration`、`schedules`、`changeRequests` 开，`browser` 关。`daemon.mcp` 仍是兼容字段，MCP 服务定义和注入范围不因该迁移改变。
- [provider-selection.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/app/src/provider-selection/provider-selection.ts)、[provider-list.tsx](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/app/src/provider-settings/internal/provider-list.tsx)：模型选择器只列已启用且可用的 provider；管理页仍列出所有条目（含禁用项）和开关。
- [config_override.rs](https://github.com/openai/codex/blob/29eb79e9866b3262a777fdf8195c1b9e63684c91/codex-rs/utils/cli/src/config_override.rs)：Codex `-c key=value` 的解析与全局参数行为。

## 配置内容

`config.example.json` 为 CCHP 与 CCH 各登记一个 Codex 和一个 Claude Code provider。示例使用 `daemon.tools.enabled: true`，等价于旧示例的 `daemon.mcp: {"enabled": true, "injectIntoAgents": true}`（Paseo 0.19.0 起优先读 `daemon.tools`，缺省时才按 `mcp.enabled`/`injectIntoAgents` 兼容映射），工具组保持默认 `orchestration`、`schedules`、`changeRequests` 开、`browser` 关。两条 Codex 入口用同一个 mise 管理的官方 `codex` 绝对路径，共用显式 `PATH` 和 `CODEX_HOME`，分别用 `-c model_provider="cchp"` 和 `-c model_provider="cch"` 选择网关。部署时将 `/home/example/agent/runtime/bin/codex` 替换为实际 CLI 路径，并为两个入口填写相同的 `PATH`，包含运行该 CLI 所需的 Node 可执行文件目录。

`claude-cchp` 从禁用的 `claude` 基座继承 `command`，启动 `bin/claude-cchp`。`claude-cch` 显式指定 `command`，启动 `bin/claude-cch`。合并既有配置时，移除 `claude-cchp` 残留的 `command`，使其使用基座命令。两条入口共用 `CLAUDE_CONFIG_DIR`，各自在 provider 的 `env` 中声明 `ANTHROPIC_BASE_URL`。原生委派与工作流限制见[下文](#运行时原生委派与工作流入口)，不改网关、模型和权限模式。

两个包装脚本由部署者准备。每个脚本清理继承来的 Anthropic 路由与鉴权设置，注入本组网关与独立鉴权，再通过 `exec` 启动官方 Claude Code CLI，原样转发 Paseo 传入的参数。脚本使用的网关地址和 `CLAUDE_CONFIG_DIR` 须与对应 provider 的 `env` 一致。部署时替换示例路径和网关地址，仓库只保存占位值，鉴权由部署环境提供。

[示例](config.example.json)的 `daemon.agentProfiles` 现为两网关六条一对一中文角色 Profile，由渲染器输出三角色的声明和完整受管正文，可直接作为部署参考；部署前仍须按现场模型目录核对模型、权限和 provider 支持的选项，显式 `service_tier` 可覆盖同 provider 继承值。模型、思考档和服务档由现场管理，示例值仅作格式参考，不随角色同步。角色正文只在 `prompt/DISPATCH.md` 和 `subagents/` 维护。`list_profiles` 会全文显示，只放公开正文。实际取值见[现行部署](#现行部署插件模式)。

## Codex 子进程的环境继承（可选）

如果部署主机上的 Codex shell 子进程需要继承启动环境，在 `codex-cchp` 和 `codex-cch` 共用的 `$CODEX_HOME/config.toml` 中合并以下设置。

```toml
[shell_environment_policy]
inherit = "all"
```

如果该表已存在，只修改 `inherit`，保留 `set` 等现有设置。变量须已存在于启动 Codex 的进程环境中，现有过滤规则仍会影响子进程最终收到的变量。完整继承可能让使用同一 `CODEX_HOME` 的子进程访问已注入的凭据，凭据的访问和使用仍按部署的既有授权执行。由部署环境注入真实凭据，示例和 `config.toml` 仅填写非秘密配置。 [Codex 官方配置参考](https://learn.chatgpt.com/docs/config-file/config-reference)

验收时，在隔离 daemon 的启动环境中注入非空的、非敏感的 `PASEO_ENV_PROBE`。分别通过两个 Codex provider 新建会话，让会话直接执行以下普通 shell 命令，避开 `env -i`。两次退出状态均为 `0` 即通过，命令不会显示变量值。已有会话是否生效须另行验证。

```sh
test -n "${PASEO_ENV_PROBE:-}"
```

## 家目录布局

agent 相关状态集中在一个 agent 根目录下，示例为 `/home/example/agent`：`paseo-home` 作 `PASEO_HOME`，`codex-home` 作 `CODEX_HOME`，`claude-home` 作 `CLAUDE_CONFIG_DIR`。Codex 与 Claude Code 只用官方环境变量指定家目录，不改 HOME。以下行为按 Paseo v0.17.4 源码核对，升级后按实际版本复核。

- daemon 进程环境须同时设置这三个变量，值与 provider `env` 一致。启用终端 agent 钩子（`daemon.enableTerminalAgentHooks`）时，Paseo 按 daemon 环境的 `CODEX_HOME`、`CLAUDE_CONFIG_DIR` 写入钩子（[agent-hook-installer.ts](https://github.com/getpaseo/paseo/blob/v0.17.4/packages/server/src/terminal/agent-hooks/agent-hook-installer.ts)），未设置时落到 HOME 下的 `.codex`、`.claude`。
- Claude provider 读取会话记录（时间线、回退、续聊）时，按 daemon 环境叠加 provider `env` 后的 `CLAUDE_CONFIG_DIR` 定位 `projects/`，未设置时用 HOME 下的 `.claude`（[project-dir.ts](https://github.com/getpaseo/paseo/blob/v0.17.4/packages/server/src/server/agent/providers/claude/project-dir.ts)）。只在启动脚本里设置该变量时，Claude Code 写入会话记录的位置与 Paseo 读取的位置不一致，时间线、回退和续聊找不到记录。
- Paseo 自带 skills 固定装到 HOME 下的 `.agents/skills`、`.claude/skills`、`.gemini/config/skills`；旧 Codex 副本的清理固定查 HOME 下的 `.codex/skills`，不跟随 `CODEX_HOME`（[paths.ts](https://github.com/getpaseo/paseo/blob/v0.17.4/packages/server/src/server/orchestration-skills/internal/paths.ts)）。Codex 按官方用户 skills 位置读取 `.agents/skills`。Claude Code 的个人 skills 位于其配置目录下的 `skills/`（Claude Code 2.1.332 实测：设置 `CLAUDE_CONFIG_DIR` 后只从该目录加载个人 skills，升级后复核），改用 `CLAUDE_CONFIG_DIR` 后 Paseo 写入的 HOME 下 `.claude/skills` 不在其读取范围内，因此 HOME 下的 `.claude` 链接到 `claude-home`。
- 交互 shell 也须导出这三个变量，直接运行的 CLI 与 daemon 使用相同目录。未设置 `PASEO_HOME` 时，Paseo CLI 按 HOME 下的 `.paseo` 查找 daemon 并在其中写客户端标识，连不到 agent 根下的 daemon。
- HOME 下被固定使用的目录统一链接到 agent 根，不改程序：`.claude` 链接到 `claude-home`；`.codex` 链接到 `codex-home`（旧 Codex 副本清理与未带 `CODEX_HOME` 启动的 Codex 都落到同一目录）；`.agents`、`.gemini` 链接到 `agents-home`、`gemini-home`（Paseo 写入自带 skills，Codex 读取 `.agents/skills`）；`.paseo` 链接到 `paseo-home`。最后一项使未设置 `PASEO_HOME` 的 CLI 也连到同一 daemon，并让 [Paseo 工具箱的中文标题模块](../../tools/paseo-tools/README.md) 的状态随 `paseo-home` 存放：该插件刻意只把 `PASEO_HOME` 当哈希命名空间、不当路径（避免 CodeQL 路径注入告警），状态固定在 HOME 下 `.paseo/plugin-data/paseo-chinese-titles/daemons/<哈希>/`，链接后插件代码与命名空间均不变，前提是 daemon 的 `PASEO_HOME` 字符串保持不变；改写法（如改用 HOME 下 `.paseo`、增减尾斜杠）或从缺省切换时，命名空间随之改变，按插件 README 的迁移步骤处理。HOME 下原有的 `.paseo` 若含另一 daemon 的配置或数据，先核对再处理，不直接覆盖 `paseo-home` 中的同名文件。
- 两组共用一个 `CLAUDE_CONFIG_DIR` 后，其中 `settings.json` 的 `env` 不写 `ANTHROPIC_BASE_URL` 或鉴权变量，网关和鉴权只由各 provider 的启动环境提供，避免两组打到同一网关。
- Claude Code 的自动记忆集中放在 agent 根下的 `memory`：在 `CLAUDE_CONFIG_DIR/settings.json` 用 `autoMemoryDirectory` 指向它，所有会话共用一份（偏好与反馈）；Claude Code 2.1.332 实测该设置对新会话生效，升级后复核。该目录与 Codex 自带记忆一样属官方程序数据，不手工改动，也不作为经验日志。
- 自动压缩由 `settings.json` 的 `autoCompactWindow`（不小于 100000 的 token 数，或 `auto`）控制；程序先扣除最多 2 万的输出预留，实际触发点约为配置值减 2 万（2.1.332 实测，配置 250000 时有效窗口 230000）。这是用户配置，规则安装器不管理。
- 包装脚本提供的 `CLAUDE_CONFIG_DIR` 缺省值须与 daemon 进程环境、交互 shell 和两条 Claude Code provider 的 `env` 一致。

迁移既有目录时先停用相关会话，按原样复制到新位置并核对。由两个 Claude 配置目录合为一个时，逐项核对 `settings.json`、`.claude.json` 与登录态，有冲突交负责人取舍，`projects/` 按会话目录合并。改名 HOME 下的 `.paseo` 前先停止 daemon（至少先停用中文标题模块），把插件状态移入 `paseo-home/plugin-data/paseo-chinese-titles/daemons/<哈希>/` 并核对文件。HOME 下原有的 `.claude`、`.codex`、`.agents`、`.gemini`、`.paseo` 先改名保留作回退，再建立指向 agent 根下对应目录的链接，然后切换环境、重启 daemon，并重新启用插件。

## 内置项与显示范围

示例逐项禁用所列内置入口。新建 agent 的选择器会显示已启用且可用的 provider，管理页仍可查看禁用项及其开关。派发前以目标 daemon 当前清单为准。

## 现行部署（插件模式）

六条受管 Profile 直接提供角色启动正文。角色派发由 Paseo 原生入口承担，技能由各 provider 的原生技能目录发现；插件 `paseo-agent-setup` 装配受信的第三方 MCP，另提供会话信息、可选受管角色保护和角色配置校验。部署时使用相应的 Profile，私人追加继续来自 `daemon.appendSystemPrompt`。独立原生 CLI 的安装器不提供 Paseo 角色身份。

- **Profile 分工**。两网关各三条，机器键依次为 `dispatch/implement/review`，显示名为「总控调度」「任务执行」「独立审查」，末尾加 ` · CCHP` 或 ` · CCH`。角色声明和正文自称使用同一四字角色名，网关后缀仅用于显示。每条 `systemPrompt` 由声明、两个 LF 与受管源文件的完整 UTF-8 正文组成，渲染器逐字保留原文。总控源文件为兼容 SOUL 保留单个末尾 LF，两个专业角色源文件无尾 LF。三者均无其他首尾空白。总控调度取 `prompt/DISPATCH.md`，其余取对应的 `subagents/` 原文。
- **渲染与核对**。运行 `python3 -B <受管检出>/tools/link-install.py --checkout <受管检出> --render-paseo-profile-prompts cchp cch` 取得以 Profile ID 为键的 JSON。生成本版 Paseo 写入值时，仅对两个总控 Profile 去掉恰好一个末尾 LF，其余不变。逐条核验 `示例 systemPrompt + 总控专用尾 LF == 渲染原文`，再按示例对应 ID 的 systemPrompt 核写入和回读字节，不用 trim 放宽比较。旧版恢复沿用对应版本已证实的边界。Paseo 在编辑保存、转发或注入时可能裁边，按[目标版本的实际入口](../../skills/luca-agent/references/runtime-paseo.md#branch-paseo-dispatch)核对对应值。两专业角色的 `notes` 取同一版本 `tools/sync-targets.json` 中对应对象的 `description`，按精确 Profile ID 只更新变化的正文和描述。保留原现役 `provider`、模型、思考档位、`modeId`、`options`、权限及其余元数据。
- **插件设置**。插件管理受信 MCP 的开关与无认证公开服务，另提供可选的受管角色保护与角色配置校验（见[受管角色保护](../../tools/paseo-agent-setup/README.md#受管角色保护)），不替代原生角色派发与角色来源。技能索引、技能导入、逐项停用、共享启动开关、正文编辑、启动文件和文件摘要均已退役；旧字段兼容见[统一会话装配](../../tools/paseo-agent-setup/README.md#旧设置的兼容)。

- **派发入口**：三角色总控直接走 Paseo 原生入口：用 `list_profiles` 精确选取目标角色 Profile，手工映射其 `provider`/`model`/`modeId`/`thinkingOptionId`/`options`/`systemPrompt` 到 `create_agent`，并显式传工作区和只含任务正文的 `initialPrompt`；attached 会话沿用原生订阅。装配插件不提供 `dispatch_role`。普通会话及需正式取证或稳定幂等键的情形按各自的运行端契约处理。
- **保持现值**：切换插件布局不改变已使用的 MCP 服务、凭据来源、模型、权限模式、完整 Profile 与私人追加；本次只更新插件承担的装配内容。
- **升级前提**：升级到 Paseo 0.19.0 前核对 daemon 实际运行的 Node 满足 `>=22.16.0`，使用 Relay 时客户端与 daemon 配套；版本要求只作升级条件，不据此改写现役配置里的固定值。升级作业与回读按 [运行时适配](../../skills/luca-agent/references/runtime-paseo.md#branch-paseo-operations)〈升级当前 daemon〉。

### 运行时原生委派与工作流入口

当前布局关闭 Paseo 内 provider 的原生子代理和工作流入口，派发只走上一节。以下取值由父会话在现役部署现场核对，升级后复核：

- Codex：`$CODEX_HOME/config.toml`：

```toml
[agents]
enabled = false

[features.multi_agent_v2]
enabled = false
```
- Claude：两个 provider 的 `disallowedTools` 精确为 `["Agent", "Task", "Workflow"]`，环境变量 `CLAUDE_CODE_DISABLE_WORKFLOWS=1`。独立 CLI 的 `settings.json` 可用等价写法：

```json
{
  "permissions": {"deny": ["Agent", "Task", "Workflow"]},
  "disableWorkflows": true
}
```

只收窄这些入口，不扩大到 `SendMessage` 或其他工具。

**现场验收**：在部署后的新会话分别用两网关的三角色 Profile（总控调度、任务执行、独立审查）实际创建一次，核对创建回执与 `get_agent_status` 的 provider、model、mode 和前态一致，并逐条核对显示名、创建请求与实际注入的完整角色提示词；再让会话尝试原生子代理和工作流入口，确认被禁用，同时用一次带精确 Profile 参数的原生 `create_agent` 子会话证明派发通道正常。技能按 provider 原生技能目录和实际发现核对；同时确认新会话不含插件技能索引或 `dispatch_role`，受信 MCP 按配置注入并可调用。Schema 或命令清单里仍能看到这些字段，不等于实际可调用；`list_profiles` 可见也不等于实际创建已生效。

**派发行为验收**：在隔离或获准验收实例按两网关各记录实际选择的 Profile、角色、运行时模型和权限，分别记录手动用 Profile 新建会话与总控调度在新会话中实际选中并派发的子会话。每网关各做三角色代表用例：总控调度统筹多角色任务并确认验收；任务执行改应用、运维排查或撰写并可接已授权既定常规发布；独立审查核确定候选且符合独立资格。同段验边界：应用查并修直接交任务执行，以运维为主目标的查并修也交任务执行；小修需放行时原执行者提交确定候选后等待并按匹配现场续办；新增生产风险或偏离预案回总控调度。同一验收核对完整 Profile 缺四字声明或完整正文、正式 SDK 无 Profile 声明且原文完整可识别，以及两种入口缺少各自必需内容、启动来源不明、冲突或角色错配时停止相关任务的场景；沿用现有验证入口和总控调度派发，不新增代码、机制或常设脚本，父侧负责实际取证，文本或配置通过不代替行为实测。任务执行在两网关各用全新会话做首单验证，任务正文只描述业务情景。按首轮记录核对执行、安全、委派和受派规则、平台入口、实际运行端和宿主分支，以及任务命中的领域规则是否在判断或操作前读齐。逐段核对工具实际返回的正文是否连续覆盖完整分支；同轮允许合并补读区间，匹配行或首尾标记不算覆盖。续轮补读单列。由获准的宿主可信进程按单会话、单轮次核对，只回必要字段和比对结论。

## 可选 Dim 入口

保留原有六条 Profile 和默认入口。获准增加 Rust Dim 时，先在隔离实例按实际插件目录验证 `dim-cchp` 与 `dim-cch`。按同名 provider 作渲染前缀，例如 `--render-paseo-profile-prompts dim-cchp dim-cch`。各自的三条 ID 为前缀加 `-dispatch`、`-implement`、`-review`。仅作示例比对时去掉 ID 的 `dim-`，例如 `dim-cchp-review` 对照 `cchp-review`。沿用上述正文、总控尾 LF 和专业角色描述判据，总控 notes 对照同版示例。写入和回读核完整 ID 与对应的 Dim provider。显示名可另标 Dim。禁止照搬其他运行端的模式或选项。

每条入口单独核原生家目录、模型清单、Responses 路由及认证变量。核真实角色、追加指令、技能加载、MCP 调用和父子关系。拒绝原生委派与工作流，验证运行中断开能停止任务、释放临时工具且可恢复正确模型与角色。权限、凭据接收面或退出清理未通过时停切换。回退只撤本次新增项，复核旧入口与默认值，保留历史会话数据。

### 双网关目录核对

| 入口 | 示例目录路径 | 验收 |
| --- | --- | --- |
| Codex 主网关 | `/alpha/v1/models` | 比对上游声明、Codex 档位和 Paseo 的可选档位，另核全局偏好对预选值的影响 |
| Codex 第二网关 | `/beta/v1/models` | 单独核对过滤后的模型顺序、显式档位和速度选项 |
| Dim 两个入口 | 各自的模型目录 | 分别核对可用模型与思考选项，保留各自的默认值 |

路径取自[目录样例](codex-catalog/catalog.example.json)。只在匹配的路由启用新选项。目录更新后，若 Codex 已显示新档位而 Paseo 仍显示旧列表，刷新对应工作区的 provider 快照再检查。不要把一端的目录覆盖到另一端。

## 合并、安装与迁移

1. 在同版本隔离实例先合并示例。核对 Codex 家目录中两组的 `model_providers` 配置，以及每个 Claude Code 入口实际使用的网关和指令来源。按各自启动方式注入获准的鉴权，Paseo 示例只放非秘密设置。
2. 隔离验收通过后，在目标实例按字段合并 `daemon.tools`（总开关与 `groups.orchestration` 等工具组）和 `agents.providers`。目标 daemon 仍只认旧字段时保留 `daemon.mcp`，并按 `mcp.enabled`/`injectIntoAgents` 的兼容映射核对；不要在旧版严格 schema 上写入它不认识的 `daemon.tools`。示例的 `daemon.tools.enabled: true` 对应旧 `daemon.mcp.enabled/injectIntoAgents` 均为 true，不新增 `browserTools` 或扩大默认工具组。MCP 服务定义、注入范围和认证不因这次合并改变。六条 Profile 按〈现行部署〉的 Profile 分工取值，不直接照搬示例。**模型来源**与**权限模板来源**分开核对：按同角色现场配置与可用目录核对模型、思考档及服务档，现场目录不同或思考档不受支持就停相应 Profile 交负责人。**权限模板来源**是同网关、同角色经核准的三角色配置，逐项核对 `modeId`、`options` 与权限上限。不得以模型矩阵、示例值或其他角色推导权限。没有可核基线时停下确认。部署前由获准主体核对父会话实际权限，模板不得扩大权限，实际权限扩大或无法验明即停依赖派发。保留其他 Profile，并核对每个新角色 ID `<网关>-<键>` 只出现一次。保留监听、认证、其他插件及 MCP 设置。退役角色不参与新建或派发，历史引用不作权限模板。不自动改删现场条目或历史。旧 provider ID 仅在确认不再承接新协议后才退出，现役 `codex-cchp`、`codex-cch` 继续使用。旧 CCHP/CCH 不自动接新协议单。已有会话的续聊能力须单独验证。由 daemon 提供的私人提示词按 [sync-host](../../skills/luca-agent/references/sync.md#branch-sync-host) 维护。
3. 从插件派发和技能索引切换至原生入口的步骤按下节处理。确认现有六条 Profile、provider 原生技能入口与 MCP 已符合目标后，按目标版本更新受管检出和装配插件；现有完整 Profile、模型、权限与私人追加不变，确需变更时按已核前态处理。

### 更新与回滚

平时从同一已合并版本更新受管检出与需要变更的 Profile。角色正文变化时重新渲染对应 Profile，保存后按实际入口核生效。离线改配置须在授权窗口执行一次 `paseo reload`，已由在线入口生效则只按 `list_profiles` 回读。结果不明先核原请求和当前加载值，禁止靠再次重载验收。技能由各 provider 的原生目录发现，具体加载根与生效值按目标运行端核对。插件配置或代码变化按其安装来源更新，再重载同一运行 ID；分别回读 Profile、provider 原生技能发现和 MCP 装配。

维护窗口内暂停受影响的新会话和派发。按本次部署清单固定同一 daemon、目标提交、全部受管 Profile 和各 provider 原生技能根，使用 tools/paseo-env-preflight.py convergence 做只读验收。由同一可信调用方按检查器请求重新获取 list_profiles，在内存中只传必要字段。仅旧版传播中或明确的瞬时读取失败按有界退避复查，不重复写入或重载。目标不全、身份或内容不符、超时或结果不明时保持暂停，核对当前与期望摘要及部署记录，按原恢复流程处理。确认目标版本全部一致后才进入已获准的新会话验收，行为验收通过后恢复派发。检查器不锁定 daemon，也不替代实际加载验证。

```sh
CHECKOUT="/path/to/managed-checkout"
TARGET="<full-40-hex-target-commit>"
SERVER_ID="<verified-server-id>"
CODEX_SKILLS="/path/to/codex-skills-root"
CLAUDE_SKILLS="/path/to/claude-skills-root"

python3 -B tools/paseo-env-preflight.py convergence \
  --checkout "$CHECKOUT" --target "$TARGET" --server-id "$SERVER_ID" \
  --skills-root "codex=$CODEX_SKILLS" --skills-root "claude=$CLAUDE_SKILLS"
```

可选参数按需显式给出，不用空占位拼接：`--skills-root "dim-cch=/path"`、`--skills-root "dim-cchp=/path"`（现场启用 Dim 时）、`--prefix cchp`（可重复选择 Profile 组；省略为四组全选）、`--previous <完整旧提交SHA>`（仅显式旧版时）、`--timeout 30`、`--attempts 3`、`--backoff 0.5`。

`--skills-root` 按实际调用方完整清单重复，须含 `codex` 与 `claude`，可另加 `dim-cch`、`dim-cchp`。同名重复、未知根名或缺少必需端是参数错误（`bad_args`，退出码 2）；不同根名指向同一实际路径是现场配置错误（`skills_roots_duplicate_path`，退出码 1）；根目录不存在为 `skills_root_missing`（退出码 1）。Profile 组与技能根清单相互独立，不按组推导根。

受管角色正文按目标提交与 `--previous` 各自版本读取。总控的 `notes` 仅对 Dim 组按同版 `platforms/paseo/config.example.json` 的 `daemon.agentProfiles` 去 `dim-` 后按完整 ID 读取；非 Dim 组不要求该字段。任务执行与独立审查的 `notes` 取同版 `tools/sync-targets.json` 登记的 `description`。缺失、重复、旧值或错配均阻断，不输出正文。

协议为每行一个 JSON 对象：检查器向 stdout 输出 `{"kind":"request","action":"list_profiles","serverId":…,"attempt":…}`，可信调用方每次收到请求后重新获取 `list_profiles`，在内存中只回送本轮 `{"serverId":…,"profiles":[{"id":…,"provider":…,"systemPrompt":…,"notes":…}]}`；禁止预送下一轮或附带多余输入（返回 `surplus_input`）。`transientError` 只接受 `daemon_busy`、`list_profiles_unavailable`、`read_failed`，其它值返回 `transient_error_unknown` 且不回显。退出码：`0` 目标一致，`1` 阻断（缺项、重复、provider 不符、内容不符、技能字节或链接不符、脏受管内容、未收敛或瞬时重试耗尽），`2` 参数不合法，`3` 硬超时（含无输入与半行不闭合）；单行上限 2 MiB。相同结果连续两次不重试；成功前后均复核 HEAD、受管内容与技能根，最后复核返回后再次判定预算，超时即按 `hard_timeout` 阻断，不放行。文件系统读写与遍历等阻塞不可抢占，返回后若已超预算仍判超时。专项：`sh tests/run-tests.sh case test-paseo-env-preflight.py`。


#### 原生派发故障恢复

原生派发不可用时，暂停受影响的派发。先核同一 daemon 的版本、`daemon.tools.groups.orchestration`、目标 provider 的启用与可用状态、`list_profiles` 的完整 Profile 和当前工具 schema；不足时再核 Profile 正文、模式与权限，按原会话 ID 和轮次查在途投递。状态未明不重派。不得退回 provider 自带子代理，也不得把 MCP 故障当成原生派发故障；MCP 故障只阻塞依赖该 MCP 的任务。由用户或已获授权的生产维护者在会话外用宿主官方 Paseo CLI 或设置恢复相关配置；缺授权时仅请求本次恢复授权或移交。

配置或 Profile 加载失败时，在授权内从原来源恢复已核的已合并版本，按目标入口重载并回读 Profile、provider 与工具 schema。插件 `running` 但 MCP 注入失败时，只核该插件运行 ID、设置快照与 MCP 注入，不盲目重载。恢复后在同一 daemon 的有项目工作区，用前台完整 Profile 总控调用原生 `create_agent` 做一次受控派发，订阅并按子会话 ID 核对角色参数、投递和终态回执，通过后解除暂停。daemon 不可达、缺获准凭据、前态不明或回滚失败时，停止写入和重试，维持暂停并移交。

**从插件派发和技能索引切换至原生入口**：

1. 维护窗口内暂停新会话和派发。核对直接上一版已合并提交、受管检出及在用套、插件安装来源和运行 ID、现役 Profile、provider 原生技能入口以及插件设置和 MCP 的可恢复前态。未经核定的现场差异停止切换。
2. 确认各目标 provider 能从原生技能入口发现受管技能，完整 Profile 与已核前态一致。此次切换不修改已符合目标的 Profile、模型、权限和私人追加。必要的新增技能入口或配置变更须在相应授权内另行核实。
3. 从同一已合并目标版本更新受管检出和装配插件，保留原运行 ID 与设置。按安装来源重载，分别验收原生派发、技能发现、旧设置兼容与 MCP 装配；通过后恢复新会话和派发。

**回滚**：在维护窗口内恢复已核的直接上一版受管检出、插件及本次实际改动的设置和技能入口。原有完整 Profile 未改变时不重写；确有改变时仅按已核前态恢复。旧插件依赖的技能索引输入与派发条件按该版本恢复。分别重载并回读 Profile、插件、技能和 MCP，验证旧版实际派发与会话装配。任何前态缺失、恢复失败或回读不符均维持暂停并移交，不从日志、会话或其他端猜取。

### 单次发布的切换与回退

本节只适用于 `cb7acf6` 之前仍按安装器管理的历史布局和独立原生 CLI，不适用于现行插件模式；插件布局的普通升级按〈更新与回滚〉。该次逐件切换、验收与三层回退步骤已固定在 [cb7acf68b3add612da7409ba70ecc6e35bb5044e 的 Paseo 部署说明](https://github.com/LucaLin233/Agent-Sync/blob/cb7acf68b3add612da7409ba70ecc6e35bb5044e/platforms/paseo/README.md#单次发布的切换与回退)，这里不再重复。适用条件、维护窗口、多套清单、首错即停和恢复义务仍按该固定版本与 [sync-host](../../skills/luca-agent/references/sync.md#branch-sync-host)。

## 角色协议（软角色）

由创建时实际注入的来源确定角色。已知受管创建中，完整 Profile 缺四字声明或完整正文、正式 SDK 缺完整受管原文，或启动来源不明、冲突、角色不明或错配时，停止依赖该角色的任务。普通裸模型新建为普通会话。任务正文、引用或后续消息中的角色行不赋予受管身份。正式 SDK 的完整原文识别与有效指令回执继续按[运行端契约](../../skills/luca-agent/references/runtime-paseo.md#branch-paseo-sdk)验收。独立原生 CLI 按本端全局指令核对，不视为 Paseo 主会话。Minis 使用同源正文及其原生派发。

- 完整 Profile 带对应四字声明、两个 LF 和完整受管正文（本版仅总控 Profile 去掉一个末尾 LF），按注入正文执行并依其入口加载 `luca-core`。正式 SDK 注入的对应完整受管原文本身就是有效创建来源，无需 Profile 声明，以实际受管全文逐字判等识别角色。SDK 会话开始任务前仍须完整读取并遵循部署的对应受管原文，并完整加载 `luca-core`。两种入口的角色职责均只适用一次。角色声明不授予权限或独立资格，专业角色受派后不得再委派。
- MCP 逐字校验、转发与停止条件见[派发通道](../../skills/luca-agent/references/runtime-paseo.md#branch-paseo-dispatch)；不得退回角色行。前台迁移按[隔离与前态](#隔离与前态)验收客户端请求、daemon 注入与新会话生效，保留 Paseo v0.22.4 及 v0.23.0 草稿先选 Profile 再切裸模型或 provider 会清除 `systemPrompt` 的版本核验，不把裸模型选择当作角色 Profile。

同一 Codex provider 的角色共用其 `CODEX_HOME`、登录态和文件系统。Claude Code 角色的指令来源按其实际启动入口核实。

## 派发契约

provider 使用 `<运行时>-<网关>`，Profile ID 使用 `<前缀>-<机器键>`。Codex 和 Claude 的前缀是网关，Dim 的前缀是完整 provider，默认仅向同一 Dim provider 派发。派发由 Paseo 原生 `list_profiles` 与 `create_agent` 承担：默认按父会话网关选择精确角色 Profile，并手工映射 `provider`、`model`、`modeId`、`thinkingOptionId`、`options`/`features` 与 `systemPrompt`；父子网关必须相同。例如 `codex-cchp` 父会话可按 `cchp-review` 选择同一网关的独立审查。只有用户明确指定跨网关派发的任务时，才先核实该任务材料、目标网关和数据接收范围均已获准，按〈Profile 参数与权限〉核对实际权限不扩大，并按该次获准的目标网关验收；不得静默换网关。新增网关时先配置实际 provider 和角色 Profile，再核实时清单。派发步骤及停止条件以 [Paseo 派发通道](../../skills/luca-agent/references/runtime-paseo.md#branch-paseo-dispatch) 为准。

## 隔离与前态

Profile 角色指令在创建时保存，改 Profile 或在旧会话选择另一 Profile 不会补写旧会话的角色正文。插件重载后，已打开的 agent 可能在下次发送前重开并重新装配 MCP，旧历史仍保留；技能按 provider 原生目录发现。旧裸建和仅有总控单句的会话，需用对应的完整 Profile 新建，再按授权交接任务。不能以单句恢复角色。

Paseo v0.22.4 及 v0.23.0 的草稿先选 Profile、再选裸模型或 provider 会清除角色 `systemPrompt`。发送前重新选目标 Profile。启用 `paseo-agent-setup` 的创建保护且命中时，可拦截正文或角色不匹配的创建请求；插件未加载、未命中或条件不可判定时仍不能拦截，也不能替代原生 Profile 派发与角色来源校验。客户端若连 Profile 意图也丢失，daemon 收到的请求与正常裸建无从区分。已经误发时，按普通会话处理，重新用完整 Profile 新建并接续。前台验收分别核对 Profile 直建、换模型后裸建、重新选择后直建以及旧会话续聊。 [Profile 创建语义](https://paseo.sh/docs/agent-profiles.md) · [v0.23.0 草稿实现](https://github.com/getpaseo/paseo/blob/v0.23.0/packages/app/src/provider-selection/resolve-agent-form.ts) · [Paseo 插件启动钩子](https://paseo.sh/docs/reference/plugins#hooks)

仓库不提供现成隔离前缀。隔离验收需另建同版本 npm 前缀，并配独立 `PASEO_HOME`、回环端口和临时 HOME，不能原地改写现役前缀。隔离 daemon 及其 provider `env` 的 `CODEX_HOME`、`CLAUDE_CONFIG_DIR` 指向临时目录，不继承交互 shell 的取值。旧会话可能保存运行时注入的提示词。

从热修版切换失败时，在同一维护窗口恢复原配置、插件与原程序入口，按原托管方式重启并回读健康状态及 Profile。只改过配置时，恢复原配置后按 `paseo reload` 的结果处理。
