# Paseo 官方原版 CCHP 与 CCH 部署

本目录提供 Paseo 的配置示例与迁移说明，使用官方配置和 MCP 工具。维护者先在与目标 daemon 同版本的隔离实例核对示例，再到目标实例合并配置并验收。

## 仓库分支与插件发布

- `main` 是共享提示词、技能、平台适配和插件的源码主线，也是 Paseo 插件的发布来源。开发时从 `main` 取确定基线，在独立候选（独立 clone，或经核实、获准且适合该任务的隔离 worktree）开任务分支，保持单一写入者，验证后通过 PR 合回 `main`。宿主受管检出仍按既有同步流程更新，插件按各自说明独立安装和更新。
- [Paseo 工具箱](../../tools/paseo-tools/README.md) 与 [统一会话装配](../../tools/paseo-agent-setup/README.md) 使用独立的目录与运行 ID。Paseo 0.18.1 的 Git 插件从仓库 `main` 安装并检查更新。更新提示按仓库提交产生，更新前可检查目标插件目录在两个提交间的差分。需要固定版本时使用已核对的完整提交 SHA。
- 修改共享规则正文时在主线修改现有真源。修改安装、版本切换和回退步骤时更新本节及对应插件 README。共享提示词、技能索引与角色 Profile 的装配仍按目标 daemon 的实际设置验收。

## 目录适配器

[`codex-catalog/`](codex-catalog/README.md) 是一个仅监听回环的目录适配器，把若干固定网关的模型目录转换成 Codex 的 `model_catalog_url` 格式，并显式表达按路由、按模型的思考档位与速度档位（Fast/Ultrafast 等）。它与本目录的 Paseo provider 示例配合使用：本目录管 provider/Profile，适配器管模型清单与能力声明。部署、字段与回滚见该目录的 [README](codex-catalog/README.md)。

## 固定来源

下列接口的原始依据取自 Paseo v0.17.1 固定提交 `043f0995d4d7e91ab12f3eecef1afce055a81972`。派发使用的清单和 Profile 字段沿用相同接口，现场按实际版本回读。

- [agent-profile.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/protocol/src/agent-profile.ts)：Profile 字段是 `id`、`name`、`provider`、可选的 `model`、`modeId`、`thinkingOptionId`、`featureValues`/`options`、`notes`。Paseo v0.18.0 起另有创建时生效的可选 `systemPrompt`（[发布说明](https://github.com/getpaseo/paseo/releases/tag/v0.18.0)、[PR #10996](https://github.com/getpaseo/paseo/pull/10996)、[v0.18.0 agent-profile.ts](https://github.com/getpaseo/paseo/blob/v0.18.0/packages/protocol/src/agent-profile.ts)），只作用于新建 agent，不能改写已在运行的会话。
- [provider-config.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/protocol/src/provider-config.ts)：自定义 provider 用 `extends`、`label`、`command`、`env`、`enabled` 等字段；内置 ID 为 `claude`、`codex`、`copilot`、`opencode`、`pi`、`omp`。
- [provider-registry.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/provider-registry.ts)：派生 provider 先解析 `extends` 基座，再应用自身 `enabled`。内置入口可禁用，派生 provider 仍能继承对应基座。
- [codex/options.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/providers/codex/options.ts)：Codex options 是严格对象；`service_tier` 是受支持的 composer 控制项，`paseo_role`/`paseo_upstream` 等未知键会被拒绝。
- [paseo-tools.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/tools/paseo-tools.ts)：`list_profiles` 与 `create_agent` 的接口；同 provider 的子会话继承父 `providerOptions`，显式 `settings.features` 覆盖同名键。Paseo 0.19.0 的 `list_profiles` 说明要求把 Profile 的 `options` 抄成 `settings.features`、`systemPrompt` 抄成 `settings.systemPrompt`（[v0.19.0 实现](https://github.com/getpaseo/paseo/blob/8c2c5d510379de557721022f5af3c38e27960498/packages/server/src/server/agent/tools/paseo-tools.ts#L3390-L3412)）；旧 Profile 的 `featureValues` 仍按兼容值读取，同键以 `options` 为准。
- [agent-manager.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/agent-manager.ts)、[system-prompt.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/system-prompt.ts)：`daemon.appendSystemPrompt` trim 后作为额外 developer instructions 送到该 daemon 启动的所有会话，不改写 `AGENTS.md`。v0.17.4 复核同一 `trim()` 行为（[实现](https://github.com/getpaseo/paseo/blob/v0.17.4/packages/server/src/server/agent/system-prompt.ts)）。v0.18.0 同文件把 Profile 的 `systemPrompt`、daemon 的 append 文本和插件附加文本依次 trim 后以空行拼接（[实现](https://github.com/getpaseo/paseo/blob/v0.18.0/packages/server/src/server/agent/system-prompt.ts)）。该字段是私人追加提示词的唯一真源，由用户在主力 daemon 维护并覆盖该 daemon 启动的全部 agent，不来自本仓库示例，维护按 [sync-host](../../skills/luno-core/references/sync.md#branch-sync-host)。
- [config.ts](https://github.com/getpaseo/paseo/blob/8c2c5d510379de557721022f5af3c38e27960498/packages/server/src/server/config.ts#L521-L549)：Paseo 0.19.0 优先读 `daemon.tools.enabled` 与 `daemon.tools.groups`，缺失时回退旧 `daemon.mcp.enabled`/`injectIntoAgents`（任一为 false 即关闭）；工具组默认 `orchestration`、`schedules`、`changeRequests` 开，`browser` 关。`daemon.mcp` 仍是兼容字段，MCP 服务定义和注入范围不因该迁移改变。
- [provider-selection.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/app/src/provider-selection/provider-selection.ts)、[provider-list.tsx](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/app/src/provider-settings/internal/provider-list.tsx)：模型选择器只列已启用且可用的 provider；管理页仍列出所有条目（含禁用项）和开关。
- [config_override.rs](https://github.com/openai/codex/blob/29eb79e9866b3262a777fdf8195c1b9e63684c91/codex-rs/utils/cli/src/config_override.rs)：Codex `-c key=value` 的解析与全局参数行为。

## 配置内容

`config.example.json` 为 CCHP 与 CCH 各登记一个 Codex 和一个 Claude Code provider。示例沿用旧版也认识的 `daemon.mcp` 字段；Paseo 0.19.0 优先读 `daemon.tools`，缺省时按 `mcp.enabled`/`injectIntoAgents` 兼容映射，示例在 0.19.0 上仍表达「agent 工具与 MCP 注入都开启」。两条 Codex 入口用同一个 mise 管理的官方 `codex` 绝对路径，共用显式 `PATH` 和 `CODEX_HOME`，分别用 `-c model_provider="cchp"` 和 `-c model_provider="cch"` 选择网关。部署时将 `/home/example/agent/runtime/bin/codex` 替换为实际 CLI 路径，并为两个入口填写相同的 `PATH`，包含运行该 CLI 所需的 Node 可执行文件目录。

`claude-cchp` 从禁用的 `claude` 基座继承 `command`，启动 `bin/claude-cchp`。`claude-cch` 显式指定 `command`，启动 `bin/claude-cch`。合并既有配置时，移除 `claude-cchp` 残留的 `command`，使其使用基座命令。两条入口共用 `CLAUDE_CONFIG_DIR`，各自在 provider 的 `env` 中声明 `ANTHROPIC_BASE_URL`。示例同时给两条 Claude provider 写 `disallowedTools: ["Agent", "Task", "Workflow"]` 和 `CLAUDE_CODE_DISABLE_WORKFLOWS=1`，只收窄原生委派与工作流入口，不改网关、模型和权限模式。

两个包装脚本由部署者准备。每个脚本清理继承来的 Anthropic 路由与鉴权设置，注入本组网关与独立鉴权，再通过 `exec` 启动官方 Claude Code CLI，原样转发 Paseo 传入的参数。脚本使用的网关地址和 `CLAUDE_CONFIG_DIR` 须与对应 provider 的 `env` 一致。部署时替换示例路径和网关地址，仓库只保存占位值，鉴权由部署环境提供。

每组各有 LUNO、LENS 和 FORGE 三条 Profile，示例均用该组的 Codex provider。LUNO、LENS 用 `gpt-6.2-sol`，FORGE 用 `deepseek-flash`。六条均配置 `full-access`、`high` 与 `service_tier: "default"`。部署时按父权限和目标模型能力核对这些值。显式传递 `service_tier` 可覆盖同 provider 派发时继承的父会话值。Profile 的 `options` 只放所选 provider 支持的选项。示例中六条 Profile 的 `systemPrompt` 都是旧形态的一句公开声明，只作公开样例和兼容参考；实际部署按角色分开：两条 LUNO 保留精确单句声明 `受管会话角色：LUNO。`，四条 LENS/FORGE 用已部署受管检出运行 `python3 -B <受管检出>/tools/link-install.py --checkout <受管检出> --render-paseo-profile-prompts cchp cch` 输出的完整形态（声明、两个 LF、角色正文）替换。LUNO 正文由插件共享启动件提供，因此示例不为 LUNO 复制正文；LENS/FORGE 也不在示例里重复正文，避免正文两份漂移。正文只在 `prompt/LUNO.md` 与 `subagents/` 维护；`list_profiles` 会全文显示，只放这些公开正文。它只决定新建 agent 的角色，不授予权限，旧会话不受影响。MCP 的逐字校验与转发按 [Paseo 派发通道](../../skills/luno-platform/references/runtime-paseo.md#branch-paseo-dispatch)。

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
- Claude Code 的自动记忆集中放在 agent 根下的 `memory`：在 `CLAUDE_CONFIG_DIR/settings.json` 用 `autoMemoryDirectory` 指向它，所有会话共用一份（偏好与反馈）；Claude Code 2.1.332 实测该设置对新会话生效，升级后复核。该目录与 Codex 自带记忆一样属官方程序数据，不手工改动，也不作为 LUNO 经验日志。
- 自动压缩由 `settings.json` 的 `autoCompactWindow`（不小于 100000 的 token 数，或 `auto`）控制；程序先扣除最多 2 万的输出预留，实际触发点约为配置值减 2 万（2.1.332 实测，配置 250000 时有效窗口 230000）。这是用户配置，规则安装器不管理。
- 包装脚本提供的 `CLAUDE_CONFIG_DIR` 缺省值须与 daemon 进程环境、交互 shell 和两条 Claude Code provider 的 `env` 一致。

迁移既有目录时先停用相关会话，按原样复制到新位置并核对。由两个 Claude 配置目录合为一个时，逐项核对 `settings.json`、`.claude.json` 与登录态，有冲突交负责人取舍，`projects/` 按会话目录合并。改名 HOME 下的 `.paseo` 前先停止 daemon（至少先停用中文标题模块），把插件状态移入 `paseo-home/plugin-data/paseo-chinese-titles/daemons/<哈希>/` 并核对文件。HOME 下原有的 `.claude`、`.codex`、`.agents`、`.gemini`、`.paseo` 先改名保留作回退，再建立指向 agent 根下对应目录的链接，然后切换环境、重启 daemon，并重新启用插件。

## 内置项与显示范围

示例逐项禁用所列内置入口。新建 agent 的选择器会显示已启用且可用的 provider，管理页仍可查看禁用项及其开关。派发前以目标 daemon 当前清单为准。

## 现行部署（插件模式）

当前中央部署以插件 `paseo-agent-setup` 为会话装配入口，不再由安装器在 Codex、Claude 的共享入口写入常驻提示词。插件在每个新会话启动时追加共享启动件和可选的技能索引，并按受信配置注入 MCP；Codex 与 Claude 只作为 Paseo 的运行时。这个布局下不要运行会重建 Codex `AGENTS.md`、`CLAUDE.md` 或原生角色注册的安装步骤，也不要把同一 MCP 再登记到 provider 原生配置。旧安装器流程只用于独立原生 CLI 和已登记的历史迁移与回退。

- **Profile 分工**：两条 LUNO Profile 的 `systemPrompt` 是精确单句声明 `受管会话角色：LUNO。`；四条 LENS/FORGE Profile 使用〈配置内容〉渲染输出的完整形态。LUNO 正文由插件共享启动件提供：启动件从 `prompt/LUNO.md` 渲染，含角色限定后的 LUNO 全文，不含私人追加提示词；后者仍只在 `daemon.appendSystemPrompt`。
- **开关独立**：共享启动提示词和技能索引是两个独立开关；两者都开时启动正文在前、索引在后。空白保存或「恢复默认」回到受信配置的 `startupArtifact`；自定义只替换插件追加的共享段，不改 Profile、`daemon.appendSystemPrompt` 或其它 prompt。
- **更新启动件**：`prompt/`、`subagents/` 或渲染代码（包括 `tools/link-install.py` 的角色启动段）变化后，用与 Profile 同版本的受管检出重新渲染并替换 `startupArtifact`；若启用 `startupSha256`，同一次写入要同步更新摘要，再重载同一 daemon 的 `paseo-agent-setup` 插件（`paseo plugin reload paseo-agent-setup`）并回读插件实际读取结果；`paseo reload` 只重读 daemon 的 `config.json`，不重读插件初始化时加载的 `agent-setup.json`。插件从 Git 更新、受管检出只快进或只跑检查，都不等于重新渲染；按校验后的渲染字节判断是否变化，渲染结果未变时可以只验收制品字节，渲染结果已变而未重渲染时新会话仍拿到旧启动件，自定义正文也不会自动跟随；只换文件不同步摘要会按摘要不符拒绝。
- **派发入口**：Paseo 内的角色派发只经 Paseo MCP 的 `create_agent`，或已获准、受约束、用于正式取证的等价 Paseo SDK；Profile、MCP 工具或转发字段缺失时报告缺口，不改走 Codex、Claude 等 provider 自带子代理。独立原生 CLI 的派发规则不受此限，仍按各自入口。
- **保持现值**：切换插件布局不改变已使用的 MCP 服务、凭据来源、模型和权限模式；只替换会话装配入口与角色 Profile 的 `systemPrompt`。
- **升级前提**：升级到 Paseo 0.19.0 前核对 daemon 实际运行的 Node 满足 `>=22.16.0`，使用 Relay 时客户端与 daemon 配套；版本要求只作升级条件，不据此改写现役配置里的固定值。升级作业与回读按 [运行时适配](../../skills/luno-platform/references/runtime-paseo.md#branch-paseo-operations)〈升级当前 daemon〉。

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

**现场验收**：在部署后的新会话分别用 LUNO、LENS、FORGE Profile 实际创建一次，核对创建回执与 `get_agent_status` 的 provider、model、mode 和前态一致，并按当前形态核对角色声明已注入；再让会话尝试原生子代理和工作流入口，确认被禁用，同时用一次 Paseo MCP 子会话证明派发通道正常。技能索引要核实际注入的清单。Schema 或命令清单里仍能看到这些字段，不等于实际可调用；`list_profiles` 可见也不等于实际创建已生效。

## 合并、安装与迁移

1. 在同版本隔离实例先合并示例。核对 Codex 家目录中两组的 `model_providers` 配置，以及每个 Claude Code 入口实际使用的网关和指令来源。按各自启动方式注入获准的鉴权，Paseo 示例只放非秘密设置。
2. 隔离验收通过后，在目标实例按字段合并 `daemon.tools`（总开关与 `groups.orchestration` 等工具组）和 `agents.providers`。目标 daemon 仍只认旧字段时保留 `daemon.mcp`，并按 `mcp.enabled`/`injectIntoAgents` 的兼容映射核对；不要在旧版严格 schema 上写入它不认识的 `daemon.tools`。MCP 服务定义、注入范围和认证不因这次合并改变。两条 LUNO Profile 的 `systemPrompt` 用精确单句声明 `受管会话角色：LUNO。`；四条 LENS/FORGE Profile 用渲染输出的完整形态，示例里的单句声明只作公开样例和兼容参考。现役同 ID 的 Profile 只替换 `systemPrompt`，保留现役 `provider`、`model`、`modeId`、`thinkingOptionId`、`options`（示例的 Codex 取值不得覆盖现役的 Claude `auto` 等设置），移除已退役的 `gdr-luno`、`gdr-lens`、`gdr-forge`，保留其他 Profile，并核对每个角色 ID 只出现一次。保留监听、认证、其他插件及 MCP 设置。旧 provider ID 保留原条目并设为禁用，以保留旧会话引用。已有会话的续聊能力须单独验证。由 daemon 提供的私人提示词按 [sync-host](../../skills/luno-core/references/sync.md#branch-sync-host) 维护。来自热修版的迁移仍须核对旧插件和实际程序入口，再按既有迁移与回退范围处理。
3. 合并后执行 `paseo reload`，按回执处理需要重启的路径，再回读四个 provider 的可用状态和六条 Profile，并核对两条 LUNO 逐字等于单句声明、四条 LENS/FORGE 逐字等于渲染输出（Paseo 保存和加载时会 trim，渲染值首尾无空白）。从获准的新会话验收实际 provider、模型和权限模式；角色派发时确认声明已注入，首条消息只写任务正文。Claude Code 被选作角色 provider 时，另验角色声明识别、插件共享启动件和受管原文加载。插件布局没有按安装器生成的 Codex/Claude 共享入口，不需要同步生成文件；六条 Profile 在维护窗口内一并处理，旧会话不迁移。

### 更新与回滚

现行插件布局不运行安装器的 `--apply --previous` 来切换共享入口；旧版单次切换步骤、安装器登记和 `--check` 仅保留给仍按安装器管理的独立原生 CLI 和历史布局，不能当作插件部署或验收。插件布局按下列对象分别更新，只处理本批变化对象；现场启动件、摘要、自定义正文或 Profile 有未入库改动或无法对应已核旧版本时，停止相关对象交用户决定，不自行覆盖。

插件模式下，受管内容分三处生效，更新时分别处理：

1. **技能**：受管检出快进后回读登记路径；插件技能索引读取同一检出，不需要单独复制。索引开关只影响是否追加清单，不改变技能文件。
2. **共享启动件**：`prompt/`、`subagents/` 或渲染代码（包括 `tools/link-install.py` 的角色启动段）变化后用同一受管检出重新渲染并替换 `startupArtifact`；若配置启用了 `startupSha256`，在同一写入中把摘要更新为新制品哈希，再重载同一 daemon 的 `paseo-agent-setup` 插件（`paseo plugin reload paseo-agent-setup`）并新建会话回读插件实际注入正文；插件只在初始化时读取 `agent-setup.json` 里的启动件路径和期望摘要，制品与摘要按该路径在每次会话启动时校验读取；`paseo reload` 只重读 daemon 的 `config.json`，不能代替插件重载。只用 `git pull`、插件更新、`--check` 或只替换 Profile 都不能代替这一步；若校验后的渲染字节与现场制品相同，可以只做验收。制品已换而未同步摘要时插件会拒绝该启动件，新会话不会带上新正文。
3. **Profile**：只有角色正文变化时才按〈配置内容〉重新渲染对应角色值。LUNO 保持精确单句声明，LENS/FORGE 用完整形态；改前记下六条保存值，逐条只替换 `systemPrompt`，保留 `provider`、`model`、`modeId`、`thinkingOptionId`、`options`，再执行 `paseo reload`（Profile 属 daemon 配置）并按 `list_profiles` 回读。

**回滚**按同一顺序反向进行：先回滚 Profile 保存值并 `paseo reload` 回读；再用上一版受管检出渲染的启动件覆盖 `startupArtifact`，同步把 `startupSha256` 恢复为该旧制品哈希，重载 `paseo-agent-setup` 插件后回读插件实际读取结果；最后把受管检出恢复至已核旧提交并复查技能链接。插件安装来源的回退按 [统一会话装配](../../tools/paseo-agent-setup/README.md) 的安装与切换步骤。回滚不清除旧会话已加载的指令和历史。

### 单次发布的切换与回退

本节只适用于 `cb7acf6` 之前仍按安装器管理的历史布局和独立原生 CLI，不适用于现行插件模式；插件布局的普通升级按〈更新与回滚〉。该次逐件切换、验收与三层回退步骤已固定在 [cb7acf68b3add612da7409ba70ecc6e35bb5044e 的 Paseo 部署说明](https://github.com/LucaLin233/Agent-Sync/blob/cb7acf68b3add612da7409ba70ecc6e35bb5044e/platforms/paseo/README.md#单次发布的切换与回退)，这里不再重复。适用条件、维护窗口、多套清单、首错即停和恢复义务仍按该固定版本与 [sync-host](../../skills/luno-core/references/sync.md#branch-sync-host)。

## 角色协议（软角色）

插件布局由 `startupArtifact` 提供角色启动段：它从同一渲染函数生成，启动段在前、LUNO 职责段按当前角色适用。安装器布局里，显式使用 `paseo-append-system-prompt` 且登记启用 `paseoRoleStartup` 时，安装器生成 Codex 角色启动段；Claude 由 `claude-main` 生成同一段。两种布局的 Profile 声明和识别规则相同。两个生成端再启用 `paseoProfileRoleStartup` 时，启动段先识别创建时注入的角色声明：Profile 的 `systemPrompt` 三句公开声明之一，或正式 SDK 与原生角色注入的完整受管原文（以「你是 LENS，」「你是 FORGE，」开头）；以创建时的声明确定角色，用户正文、引用及后续消息不得切换创建角色，冲突暂停依赖任务。两个生成端再启用 `paseoProfileRoleBody` 时，还识别声明后空一行接正文的完整形态：注入该形态时 LENS/FORGE 以注入正文为准、不再另读文件，LUNO 不重复适用文件内职责段；只有单句声明时仍按路径读取原文。SDK 或原生注入的完整原文仍只用于识别角色，角色原文和 `luno-core` 照常完整加载。现行插件布局只有创建信道的角色声明能选择角色：没有声明时按 LUNO，即使首条任务正文以 `角色：LUNO`、`角色：LENS` 或 `角色：FORGE` 开头也不据此选择。安装器与独立原生 CLI 布局保留首条精确角色行兼容：第一行恰为上述角色行时采用对应角色，任务正文紧随其后；没有角色行时按 LUNO。MCP 直接选择角色 Profile 时，从同一精确 Profile 取得 `systemPrompt`，逐字校验它等于该 `profile.id` 角色的渲染值或旧形态声明，再传给 `create_agent.settings.systemPrompt`，首条消息只写任务正文；缺少、值与角色不符、入口不支持或无法转发时暂停该入口派发，不退回按角色首行兜底。前台迁移验收从已核客户端选择已回读的 Profile，确认客户端把 `systemPrompt` 带入创建请求、daemon 注入，生效以新建会话为准；裸模型或缺少该字段的 Profile 不按角色 Profile 处理。角色首行只保留给没有创建声明的原生或独立入口兼容。接口与投递按 [Paseo 派发通道](../../skills/luno-platform/references/runtime-paseo.md#branch-paseo-dispatch)，生成入口的渲染与回读见 [sync-host](../../skills/luno-core/references/sync.md#branch-sync-host)。

LENS/FORGE 开始前必须完整读取部署的 `subagents/LENS.md` 或 `subagents/FORGE.md` 原文；两个生成端启用 `paseoProfileRoleBody` 后，创建时经启动信道注入、并已按上面口径逐字核对的 Profile 完整形态视为已读取，不再另读文件；只有单句声明时仍按路径读取；插件布局没有声明即按 LUNO，不按首条正文的角色行切换。SDK 或原生注入的完整受管原文不适用这条豁免，仍须完整读取部署的角色文件并加载 `luno-core`。Claude 与 Codex 共用这一套角色 Profile 和同一启动段，不按运行时另复制一份 Profile。该启动段由已核检出路径渲染，示例不再保留占位路径。角色只选择提示词，不授予新的文件、网络、凭据、审批或派发权限；受派后不得再委派；任何角色声明都不改变现行规则规定的准入。

同一 Codex provider 的角色共用其 `CODEX_HOME`、登录态和文件系统。Claude Code 角色的指令来源按其实际启动入口核实。

## 派发契约

配置使用 `<运行时>-<网关>` 和 `<网关>-<角色小写>` 登记。例如 `claude-cchp` 父会话可按 `cchp-lens` 派到同组的 `codex-cchp`。新增网关时先配置实际 provider 和角色 Profile，再核实时清单。派发步骤及停止条件以 [Paseo 派发通道](../../skills/luno-platform/references/runtime-paseo.md#branch-paseo-dispatch) 为准。

## 隔离与前态

Profile 的 `systemPrompt` 只在 v0.18.0 及以后生效，且只作用于新建 agent；迁移前记下六条现役 `systemPrompt` 的保存值，作为回退前态；它们是公开内容。旧会话继续持有创建时的指令，回退配置不会清除其历史。升级到该版本时按维护窗口一并切换插件启动件和六条 Profile；插件布局不生成 Codex/Claude 共享入口文件。

仓库不提供现成隔离前缀。隔离验收需另建同版本 npm 前缀，并配独立 `PASEO_HOME`、回环端口和临时 HOME，不能原地改写现役前缀。隔离 daemon 及其 provider `env` 的 `CODEX_HOME`、`CLAUDE_CONFIG_DIR` 指向临时目录，不继承交互 shell 的取值。旧会话可能保存运行时注入的提示词，回退设置不会清除历史。

从热修版切换失败时，在同一维护窗口恢复原配置、插件与原程序入口，按原托管方式重启并回读健康状态及 Profile。只改过配置时，恢复原配置后按 `paseo reload` 的结果处理。
