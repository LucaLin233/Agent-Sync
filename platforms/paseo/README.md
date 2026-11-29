# Paseo 官方原版 CCHP 与 CCH 部署

本目录提供 Paseo 的配置示例与迁移说明，使用官方配置和 MCP 工具。维护者先在与目标 daemon 同版本的隔离实例核对示例，再到目标实例合并配置并验收。

## 仓库分支与插件发布

- `main` 是共享提示词、技能、平台适配和插件源码的开发主线。宿主的受管检出按既有同步流程从 `main` 选择版本。插件的安装与更新独立进行。
- `paseo` 是 Paseo 插件的发布分支。通常先将源码变更通过 PR 合入 `main`，验证选定提交后，再快进 `paseo`。本次「统一会话装配」应部署需求先发布到 `paseo`。后续回流 `main` 时应保留这批提交的祖先关系，再继续快进发布分支，避免两边分别维护。
- [Paseo 工具箱](../../tools/paseo-tools/README.md) 与 [统一会话装配](../../tools/paseo-agent-setup/README.md) 使用独立的目录与运行 ID。发布分支指向仓库提交，某个插件的更新提示也可能来自其他目录的改动。更新前检查目标插件目录在两个提交间的差分。需要独立固定版本的实例可按完整提交 SHA 安装和更新。Paseo 0.18.1 的默认更新检查可能比较 `main`，更新时显式选择 `paseo` 或已核对的发布提交。
- 修改共享规则正文时在主线修改现有真源。修改安装、版本切换和回退步骤时更新本节及对应插件 README。共享提示词、技能索引与角色 Profile 的装配仍按目标 daemon 的实际设置验收。

## 目录适配器

[`codex-catalog/`](codex-catalog/README.md) 是一个仅监听回环的目录适配器，把若干固定网关的模型目录转换成 Codex 的 `model_catalog_url` 格式，并显式表达按路由、按模型的思考档位与速度档位（Fast/Ultrafast 等）。它与本目录的 Paseo provider 示例配合使用：本目录管 provider/Profile，适配器管模型清单与能力声明。部署、字段与回滚见该目录的 [README](codex-catalog/README.md)。

## 固定来源

下列接口的原始依据取自 Paseo v0.17.1 固定提交 `043f0995d4d7e91ab12f3eecef1afce055a81972`。派发使用的清单和 Profile 字段沿用相同接口，现场按实际版本回读。

- [agent-profile.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/protocol/src/agent-profile.ts)：Profile 字段是 `id`、`name`、`provider`、可选的 `model`、`modeId`、`thinkingOptionId`、`featureValues`/`options`、`notes`。Paseo v0.18.0 起另有创建时生效的可选 `systemPrompt`（[发布说明](https://github.com/getpaseo/paseo/releases/tag/v0.18.0)、[PR #10996](https://github.com/getpaseo/paseo/pull/10996)、[v0.18.0 agent-profile.ts](https://github.com/getpaseo/paseo/blob/v0.18.0/packages/protocol/src/agent-profile.ts)），只作用于新建 agent，不能改写已在运行的会话。
- [provider-config.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/protocol/src/provider-config.ts)：自定义 provider 用 `extends`、`label`、`command`、`env`、`enabled` 等字段；内置 ID 为 `claude`、`codex`、`copilot`、`opencode`、`pi`、`omp`。
- [provider-registry.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/provider-registry.ts)：派生 provider 先解析 `extends` 基座，再应用自身 `enabled`。内置入口可禁用，派生 provider 仍能继承对应基座。
- [codex/options.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/providers/codex/options.ts)：Codex options 是严格对象；`service_tier` 是受支持的 composer 控制项，`paseo_role`/`paseo_upstream` 等未知键会被拒绝。
- [paseo-tools.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/tools/paseo-tools.ts)：`list_profiles` 与 `create_agent` 的接口；同 provider 的子会话继承父 `providerOptions`，显式 `settings.features` 覆盖同名键。
- [agent-manager.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/agent-manager.ts)、[system-prompt.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/server/src/server/agent/system-prompt.ts)：`daemon.appendSystemPrompt` trim 后作为额外 developer instructions 送到该 daemon 启动的所有会话，不改写 `AGENTS.md`。v0.17.4 复核同一 `trim()` 行为（[实现](https://github.com/getpaseo/paseo/blob/v0.17.4/packages/server/src/server/agent/system-prompt.ts)）。v0.18.0 同文件把 Profile 的 `systemPrompt`、daemon 的 append 文本和插件附加文本依次 trim 后以空行拼接（[实现](https://github.com/getpaseo/paseo/blob/v0.18.0/packages/server/src/server/agent/system-prompt.ts)）。该字段是 Codex 单端显式模式的私人配置，不来自本仓库示例，维护按 [sync-host](../../skills/luno-core/references/sync.md#branch-sync-host)。
- [provider-selection.ts](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/app/src/provider-selection/provider-selection.ts)、[provider-list.tsx](https://github.com/getpaseo/paseo/blob/043f0995d4d7e91ab12f3eecef1afce055a81972/packages/app/src/provider-settings/internal/provider-list.tsx)：模型选择器只列已启用且可用的 provider；管理页仍列出所有条目（含禁用项）和开关。
- [config_override.rs](https://github.com/openai/codex/blob/29eb79e9866b3262a777fdf8195c1b9e63684c91/codex-rs/utils/cli/src/config_override.rs)：Codex `-c key=value` 的解析与全局参数行为。

## 配置内容

`config.example.json` 为 CCHP 与 CCH 各登记一个 Codex 和一个 Claude Code provider。两条 Codex 入口用同一个 mise 管理的官方 `codex` 绝对路径，共用显式 `PATH` 和 `CODEX_HOME`，分别用 `-c model_provider="cchp"` 和 `-c model_provider="cch"` 选择网关。部署时将 `/home/example/agent/runtime/bin/codex` 替换为实际 CLI 路径，并为两个入口填写相同的 `PATH`，包含运行该 CLI 所需的 Node 可执行文件目录。

`claude-cchp` 从禁用的 `claude` 基座继承 `command`，启动 `bin/claude-cchp`。`claude-cch` 显式指定 `command`，启动 `bin/claude-cch`。合并既有配置时，移除 `claude-cchp` 残留的 `command`，使其使用基座命令。两条入口共用 `CLAUDE_CONFIG_DIR`，各自在 provider 的 `env` 中声明 `ANTHROPIC_BASE_URL`。

两个包装脚本由部署者准备。每个脚本清理继承来的 Anthropic 路由与鉴权设置，注入本组网关与独立鉴权，再通过 `exec` 启动官方 Claude Code CLI，原样转发 Paseo 传入的参数。脚本使用的网关地址和 `CLAUDE_CONFIG_DIR` 须与对应 provider 的 `env` 一致。部署时替换示例路径和网关地址，仓库只保存占位值，鉴权由部署环境提供。

每组各有 LUNO、LENS 和 FORGE 三条 Profile，示例均用该组的 Codex provider。LUNO、LENS 用 `gpt-6.2-sol`，FORGE 用 `deepseek-flash`。六条均配置 `full-access`、`high` 与 `service_tier: "default"`。部署时按父权限和目标模型能力核对这些值。显式传递 `service_tier` 可覆盖同 provider 派发时继承的父会话值。Profile 的 `options` 只放所选 provider 支持的选项。示例中六条 Profile 的 `systemPrompt` 是旧形态的一句公开声明；部署值用已部署受管检出运行 `python3 -B <受管检出>/tools/link-install.py --checkout <受管检出> --render-paseo-profile-prompts cchp cch` 输出的完整形态（声明、两个 LF、角色正文）。正文只在 `prompt/LUNO.md` 与 `subagents/` 维护；`list_profiles` 会全文显示，只放这些公开正文。它只决定新建 agent 的角色，不授予权限，旧会话不受影响。MCP 的逐字校验与转发按 [Paseo 派发通道](../../skills/luno-platform/references/runtime-paseo.md#branch-paseo-dispatch)。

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

## 合并、安装与迁移

1. 在同版本隔离实例先合并示例。核对 Codex 家目录中两组的 `model_providers` 配置，以及每个 Claude Code 入口实际使用的网关和指令来源。按各自启动方式注入获准的鉴权，Paseo 示例只放非秘密设置。
2. 隔离验收通过后，在目标实例按字段合并 `daemon.mcp` 和 `agents.providers`。在 `daemon.agentProfiles` 中新增的角色 Profile 也把 `systemPrompt` 写成渲染输出的完整形态，示例里的单句声明只作兼容参考；现役同 ID 的 Profile 只替换 `systemPrompt`，保留现役 `provider`、`model`、`modeId`、`thinkingOptionId`、`options`（示例的 Codex 取值不得覆盖现役的 Claude `auto` 等设置），移除已退役的 `gdr-luno`、`gdr-lens`、`gdr-forge`，保留其他 Profile，并核对每个角色 ID 只出现一次。保留监听、认证、其他插件及 MCP 设置。旧 provider ID 保留原条目并设为禁用，以保留旧会话引用。已有会话的续聊能力须单独验证。由 daemon 提供的私人提示词按 [sync-host](../../skills/luno-core/references/sync.md#branch-sync-host) 维护。来自热修版的迁移仍须核对旧插件和实际程序入口，再按既有迁移与回退范围处理。
3. 合并后执行 `paseo reload`，按回执处理需要重启的路径，再回读四个 provider 的可用状态和六条 Profile，并核对每条的 `systemPrompt` 逐字等于渲染输出（Paseo 保存和加载时会 trim，渲染值首尾无空白）。从获准的新会话验收实际 provider、模型和权限模式；角色派发时确认声明已注入，首条消息只写任务正文。Claude Code 被选作角色 provider 时，另验角色声明识别与受管原文加载。本机两套生成文件与六条 Profile 在维护窗口内一并处理，旧会话不迁移。

### 单次发布的切换与回退

本节只适用于从已部署旧版快进到本批 `NEW` 的这一次切换，不作为常设升级通道。本批安装器与受管源同时变化：`--check-installer-upgrade` 会按 `upgrade_sources_changed` 阻断，`--preflight` 和 `--apply --previous` 会按 `installer_changed` 阻断；现场布局还缺与本批无关的入口，旧版全套 `--check` 会报 `create`。这些守卫照旧生效，本节不绕过、不放宽，也不跨 blob 运行 `--apply`；它只把就绪门槛换成下列逐件严格判等。[sync-host](../../skills/luno-core/references/sync.md#branch-sync-host) 和根 README 的其余要求不变：多套清单记在私有侧、维护窗口内暂停新会话、首错即停、恢复义务。缺链、缺失公开 `CLAUDE.md` 这类布局问题不在本次处理，也不补齐。完成后只能报告“本批逐件切换已完成”，不能报告整套安装已升级或已验收。以后的普通升级仍按原多套规则：现场布局缺口须另行授权补齐，或另行审定一次逐件办法；在此之前，普通流程会在旧版 `--check` 处停止，这属于预期。普通只读计划可以用来定位问题，但不因此获得写权限。

1. **绑定版本**：`OLD=$(git -C "$CHECKOUT" rev-parse HEAD)`，`NEW` 取已合并提交的全哈希；切换前要求 `git -C "$CHECKOUT" status --porcelain` 为空且 `HEAD` 恰为 `OLD`，否则停。确认 `OLD` 是 `NEW` 的祖先，把两版 `tools/link-install.py` 各导出为临时文件，后面的渲染分别调用各自的 `render`/`revision_reader`。检出由收口者只快进一次。
2. **记旧字节**：只列真实在用的生成件，逐件记绝对路径、公开软链目标、owner uid、mode（须为 0600 且仍被对应公开软链指向）、磁盘 sha256 和当前 inode 的 dev/ino。用旧版安装器、旧版登记的 `render` 在**同一 `CHECKOUT` 路径**、对端登记参数算出旧渲染字节：路径参数只作渲染上下文，取源版本由旧提交的 `revision_reader` 决定，所以不能换目录解压或换临时 HOME，否则正文里的检出绝对路径不同、哈希必然不等。要求算出的路径与在用文件相同、sha256 严格相等；不等就停。没有公开入口指向的生成件（例如缺失公开 `CLAUDE.md` 时的 Claude 生成件）只登记路径和磁盘 sha256，不写入、不建链。它会留在旧字节，落后于检出；以后要建入口，必须走普通安装流程重新渲染并回读，不能直接链到这份旧件。
3. **算新字节**：同样用新版安装器和新版登记在同一 `CHECKOUT` 算出新 sha256，确认路径与第 2 步一致。
4. **先换启动件**：`git -C "$CHECKOUT" merge --ff-only "$NEW"` 后回读 `HEAD` 必须等于 `NEW`、工作树干净，否则停。对每个第 2、3 步都通过的生成件，逐件先回读当前磁盘字节：已等于第 3 步新值的只回读路径、软链目标、uid、0600 和当前 `dev/ino` 并记录，不再写；等于旧值的，写入前重核四件事：该件仍是记录的公开软链指向、仍为常规文件且 uid 与 0600 未变、`dev/ino` 仍等于第 2 步记录的旧值（未被替换或重建）、磁盘仍是记录的旧字节；四项都成立才在同目录以 0600 排他创建暂存、写入新字节并 `os.replace` 原子替换，再逐件回读路径、软链目标、sha256、uid 与 0600，要求路径不变、字节等于第 3 步新值，并记录替换后的新 `dev/ino`；旧 `dev/ino` 不要求保留。出现既非旧值也非新值的第三种字节立即停。没有通过的入口一律不写，也不跑全量 `--apply`。
5. **再改 Profile**：切换前，按第 6 步在同版本隔离实例核实目标 provider 的共享启动指令和 Profile 注入。缺少或无法证明等效受管入口时，暂停依赖该 provider 的现役 Profile 切换；该角色保持旧值，直到入口验证通过。先记下六条现役 `systemPrompt` 保存值，再用 `python3 -B <受管检出>/tools/link-install.py --checkout <受管检出> --render-paseo-profile-prompts cchp cch` 的输出，逐条只替换已通过隔离验收的目标 Profile 的 `systemPrompt`。每条写入前都从同一目标重新回读该 Profile 的当前 `systemPrompt`：只有等于本步骤记录的旧值才写入新值，已经等于新值只回读不再写，出现第三态立即停，不写其余条目；同时核 `provider`、`model`、`modeId`、`thinkingOptionId`、`options` 仍与前态一致（两条 LENS 的 Claude `auto` 等现场取值不得被示例覆盖），不符也停。`paseo reload` 后按 `list_profiles` 回读：已切换的值逐字等于渲染值，其余值与前态一致。
6. **验收**：
   - 在新会话里分别走 MCP 的 Codex、MCP 的 Claude 和桌面前台各一次。证据用 SDK 取证边界内的投影，或其他可核的运行证据，不以会话自述代替：确认注入值逐字等于渲染值；有公开入口的端，再核启动段已随生成件加载，注入 Profile 完整形态时 LENS/FORGE 不再另读原文、LUNO 职责段只适用一次。
   - Claude 的已核运行入口缺少公开 `CLAUDE.md` 时，仍可单独验证 Profile 正文到达。只有实际找到并验证等效受管共享指令入口，且与注入正文绑定到同一新会话，才能报告该入口的角色验收通过；否则暂停启用依赖它的 Profile。确认缺项后是否补齐，按普通安装流程另行确定。
   - **已在运行的父会话**：它们按切换前加载的旧规则，只接受单句声明，遇到完整形态会暂停该入口的派发。这是预期的安全停止，不改回 Profile，也不手改转发值绕过。恢复办法：确认受管检出已是 `NEW` 后，新建父会话，按新规则重新完整加载 `luno-core` 和派发分支，再由它按 Profile 派发；旧父会话已创建的子会话保持原指令，继续运行。新规则同时接受旧单句，所以回退后新父会话不会因此停住。
   - 只报告上述各处的结论，不把整套安装写成已通过。
7. **回退按相反顺序分三层恢复，三层都回读一致才算完整回滚**。全程逐件判断、不设整体前提：`git -C "$CHECKOUT" rev-parse HEAD` 必须等于 `NEW` 或已恢复的 `OLD`，其余值即第三态，停；`git -C "$CHECKOUT" status --porcelain` 须为空。每一步只处理当前状态恰好等于「本次迁移写入的新值」的对象：已等于目标旧值的只回读、不改写，任何第三态立即停，停止其余写入，不覆盖。中断后按当前实际状态从该件重入，不假定先前步骤已完成。
   1. **Profile**：逐条从同一目标回读当前 `systemPrompt`。等于本次写入的新值才写回第 5 步记录的旧值；已等于旧值只回读；第三态停。写入前另核该 Profile 的其他字段与前态一致。全部完成后 reload，按 `list_profiles` 回读逐字相等。
   2. **生成件**：逐件回读当前字节和身份。等于第 3 步新字节的，先核 `dev/ino` 等于第 4 步记录的新值、仍为常规文件、uid 与 0600 未变、公开软链指向未变，再按第 4 步同样的排他暂存、`os.replace` 写回第 2 步旧字节；已等于旧字节的只按常规文件身份、uid/0600、旧字节和公开软链核对，不要求旧 `dev/ino` 重现；第三态停。恢复后逐件回读路径、软链目标、uid、0600 与 sha256。
   3. **受管检出**：仅当上面两层都已完成时执行。执行任何 `git reset` 的紧邻写前动作重核工作树干净且 `HEAD` 等于 `NEW`；若 `HEAD` 已等于 `OLD`，只回读、不 reset，也不接受第三种 `HEAD`。reset 后回读 `HEAD` 等于 `OLD`，再用旧版安装器在同一 `CHECKOUT` 逐件重算，确认渲染值等于已写回的旧字节。技能软链指向检出，会随这一步回到旧内容，不另写。

   任一层出现第三种字节或条件不符就停下，不覆盖、不重建布局，未改过的入口不碰。只做了其中一两层时，按实际情况报告“部分回退”，列出已恢复和未恢复的层，不能把“写回旧字节”称为完整回滚。回退不迁移、也不清除窗口内新建会话的指令和历史；GLOBAL 字段本次未改，不在回退范围内。

真实活布局有多套，且缺少部分公开入口和技能链接，所以本次只能用上面的逐件办法。以前在隔离夹具上用默认全端参数做过 B→P2→B 的单步往返，只能证明同路径可逆的重新渲染可行，不能作为本流程或以后普通升级的验收依据。

## 角色协议（软角色）

显式使用 `paseo-append-system-prompt` 且登记启用 `paseoRoleStartup` 时，安装器生成 Codex 角色启动段；Claude 由 `claude-main` 生成同一段。两个生成端再启用 `paseoProfileRoleStartup` 时，启动段先识别创建时注入的角色声明：Profile 的 `systemPrompt` 三句公开声明之一，或正式 SDK 与原生角色注入的完整受管原文（以「你是 LENS，」「你是 FORGE，」开头）；以创建时的声明确定角色，用户正文、引用及后续消息不得切换创建角色，冲突暂停依赖任务。两个生成端再启用 `paseoProfileRoleBody` 时，还识别声明后空一行接正文的完整形态：注入该形态时 LENS/FORGE 以注入正文为准、不再另读文件，LUNO 不重复适用文件内职责段；只有单句声明时仍按路径读取原文。SDK 或原生注入的完整原文仍只用于识别角色，角色原文和 `luno-core` 照常完整加载。没有声明时保留首条精确角色行：第一行恰为 `角色：LUNO`、`角色：LENS` 或 `角色：FORGE` 时采用对应角色，任务正文紧随其后；没有角色行时按 LUNO。MCP 直接选择角色 Profile 时，从同一精确 Profile 取得 `systemPrompt`，逐字校验它等于该 `profile.id` 角色的渲染值或旧形态声明，再传给 `create_agent.settings.systemPrompt`，首条消息只写任务正文；缺少、值与角色不符、入口不支持或无法转发时暂停该入口派发，不退回按角色首行兜底。前台迁移验收从已核客户端选择已回读的 Profile，确认客户端把 `systemPrompt` 带入创建请求、daemon 注入，生效以新建会话为准；裸模型或缺少该字段的 Profile 不按角色 Profile 处理。角色首行只保留给没有创建声明的原生或独立入口兼容。接口与投递按 [Paseo 派发通道](../../skills/luno-platform/references/runtime-paseo.md#branch-paseo-dispatch)，生成入口的渲染与回读见 [sync-host](../../skills/luno-core/references/sync.md#branch-sync-host)。

LENS/FORGE 开始前必须完整读取部署的 `subagents/LENS.md` 或 `subagents/FORGE.md` 原文；两个生成端启用 `paseoProfileRoleBody` 后，创建时经启动信道注入、并已按上面口径逐字核对的 Profile 完整形态视为已读取，不再另读文件；只有单句声明或角色行时仍按路径读取。SDK 或原生注入的完整受管原文不适用这条豁免，仍须完整读取部署的角色文件并加载 `luno-core`。Claude 与 Codex 共用这一套角色 Profile 和同一启动段，不按运行时另复制一份 Profile。该启动段由已核检出路径渲染，示例不再保留占位路径。角色只选择提示词，不授予新的文件、网络、凭据、审批或派发权限；受派后不得再委派；任何角色声明都不改变现行规则规定的准入。

同一 Codex provider 的角色共用其 `CODEX_HOME`、登录态和文件系统。Claude Code 角色的指令来源按其实际启动入口核实。

## 派发契约

配置使用 `<运行时>-<网关>` 和 `<网关>-<角色小写>` 登记。例如 `claude-cchp` 父会话可按 `cchp-lens` 派到同组的 `codex-cchp`。新增网关时先配置实际 provider 和角色 Profile，再核实时清单。派发步骤及停止条件以 [Paseo 派发通道](../../skills/luno-platform/references/runtime-paseo.md#branch-paseo-dispatch) 为准。

## 隔离与前态

Profile 的 `systemPrompt` 只在 v0.18.0 及以后生效，且只作用于新建 agent；迁移前记下六条现役 `systemPrompt` 的保存值，作为回退前态；它们是公开内容。旧会话继续持有创建时的指令，回退配置不会清除其历史。升级到该版本时按维护窗口同时处理本机两套生成文件和六条 Profile。

仓库不提供现成隔离前缀。隔离验收需另建同版本 npm 前缀，并配独立 `PASEO_HOME`、回环端口和临时 HOME，不能原地改写现役前缀。隔离 daemon 及其 provider `env` 的 `CODEX_HOME`、`CLAUDE_CONFIG_DIR` 指向临时目录，不继承交互 shell 的取值。旧会话可能保存运行时注入的提示词，回退设置不会清除历史。

从热修版切换失败时，在同一维护窗口恢复原配置、插件与原程序入口，按原托管方式重启并回读健康状态及 Profile。只改过配置时，恢复原配置后按 `paseo reload` 的结果处理。
