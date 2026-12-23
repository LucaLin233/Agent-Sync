分支：claude、claude-install；读 claude-install 时 claude 为共同前置。读法见 luno-core 入口〈加载〉。

<a id="branch-claude"></a>
<!-- BEGIN claude -->
# Claude Code 端运行适配

本资源是 `luno-platform` 入口〈运行端〉在 Claude Code 宿主端的槽位取值，与 `references/runtime-host.md`〔分支 host〕 合用；Paseo 的派发、操作与接续按〈运行端〉读 `references/runtime-paseo.md` 对应分支。同一槽位两处都写时以本资源为准。义务、授权和停止条件以引用处为准，本资源只给本端的机制和取值，不新增或放宽权限。

## 常驻提示词与技能

常驻提示词的来源随布局不同：现行 Paseo 插件布局见 `references/runtime-paseo.md`〔分支 paseo-startup〕；安装器与独立原生 CLI 布局的 `CLAUDE.md` 渲染、角色启动段及可选端约束，在安装、同步、渲染或核验角色启动前完整读取 `references/runtime-claude.md`〔分支 claude-install〕。

用户技能根是 `$CLAUDE_CONFIG_DIR/skills/<技能名>`，安装器把它们软链到受管检出 `skills/<技能名>/`。设置 `CLAUDE_CONFIG_DIR` 后，个人技能按该目录的官方发现规则加载；2026-11-26 现场实测该布局只从该目录加载、不再读取 HOME 下的 `.claude/skills`，升级后须按现场复核。

Paseo daemon、其启动的会话与手工运行的包装脚本必须使用同一个 `CLAUDE_CONFIG_DIR`，否则会话转录的位置与 daemon 查找的位置不一致。切换配置目录前先停止相关会话。

## 记忆边界

Claude Code 的自动记忆（`autoMemoryDirectory` 所指目录）只保存用户偏好与反馈，不作为 LUNO 记忆：不往里写 LUNO 经验，也不据此采用经验。LUNO 共用经验日志的位置、授权与写法见 `references/runtime-host.md`〔分支 host-memory〕。自动压缩等 Claude Code 自身设置属于用户配置，不由规则安装器管理或改写。

## 派发通道

本端的委派按 `references/runtime-paseo.md`〔分支 paseo-dispatch〕使用已核验的 Paseo 通道；独立 Claude Code 使用 Paseo CLI 前须有明确获准的目标（同 `references/runtime-codex.md`〈派发通道〉），无已核验通道时只停依赖派发的步骤并报告。Claude 角色按 Paseo 的〈Profile 参数与权限〉或〈SDK 角色入口〉核实创建时的角色来源和实际加载。首条精确旧角色行只用于已核旧启动布局的兼容入口。正式采纳须取得 Claude 线程的等效运行证据。

## MCP 与工具

Paseo 提供给 Claude 的内建 Paseo 工具由 Claude Agent SDK 在进程内交付，旧版 Claude Code 也可用，无需额外配置。Paseo 注入的第三方 HTTP/stdio MCP（包括自定义或插件 MCP）要求 Claude Code >= 2.1.326。旧版会在会话中警告并跳过这些外部服务，但内建 Paseo 工具和 Claude Code 自身 `.mcp.json` 仍可用。排查工具缺失时先分清内建工具、Paseo 注入的外部 MCP 与 Claude Code 自身 MCP，并核对实际 Claude Code 版本和会话警告。

## 截断与压缩

上下文接近上限时 Claude Code 自动压缩；压缩后按 `luno-core/references/handoff.md`〈恢复时〉重读必要规则原文，不以摘要代替。批次间收口时可提示用户执行 `/compact`；是否压缩由用户决定，不自动执行，不改自动压缩设置。

## 文件编辑

宿主经验日志的新增按 `references/runtime-host.md`〔分支 host-memory〕执行：既有文件末尾追加，首次按日文件排他创建。其他文件按本端编辑工具修改，改前先读取，写后回读全部目标。

来源与许可：自编本端适配；取值依据 2026-11-26 现场实测，版本只作取证记录、不作准入，不转载上游正文。完整许可随包见 ../LICENSE.matt-pocock.txt、../LICENSE.openminis.txt；取材登记见仓库 skills-sources.md。
<!-- END claude -->

<a id="branch-claude-install"></a>
<!-- BEGIN claude-install -->
# Claude Code 安装器与启动布局

**安装器与独立原生 CLI 布局**。实际 `$CLAUDE_CONFIG_DIR/CLAUDE.md`（默认 `~/.claude/CLAUDE.md`）由安装器以 `--ends claude --claude-home <CLAUDE_CONFIG_DIR>` 登记，renderer `claude-main` 把旧角色启动段与 `prompt/LUNO.md` 生成到安装根的受管目录并建立公开软链。先认创建声明，无声明才认首条精确旧角色行，然后按角色适用旧职责。LENS/FORGE 的完整 Profile 在创建信道注入并逐字核准时可免另读，旧单句、角色行、正式 SDK 或原生完整原文仍须完整读取部署原文并加载 `luno-core`。完整职责只适用一次。生成件不含私人正文，原生 Claude Code 不经 daemon 接收该字段，维护按 `luno-core/references/sync.md`〔分支 sync-host〕。项目级 `CLAUDE.md` 与企业级指令按 Claude Code 官方发现规则核实实际加载。

现行 Paseo 角色使用两网关的完整 Profile 或正式 SDK 的对应完整原文，按 `references/runtime-paseo.md`〔分支 paseo-startup〕核对角色来源与加载。Claude 与 Codex 使用同一套按网关和角色登记的 Profile，各条 `provider` 以现场为准。现行布局无需生成 `CLAUDE.md`，若还存在旧生成文件，按实际入口另查是否加载。

`claude` 端是可选端，默认安装不处理，只有显式选择并给出安装根内的配置目录才启用；`--ends` 须只含 `claude`，不与 Codex 端同次执行。
<!-- END claude-install -->
