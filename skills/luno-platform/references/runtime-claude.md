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

本端的委派按 `references/runtime-paseo.md`〔分支 paseo-dispatch〕使用已核验的 Paseo 通道；独立 Claude Code 使用 Paseo CLI 前须有明确获准的目标（同 `references/runtime-codex.md`〈派发通道〉），无已核验通道时只停依赖派发的步骤并报告。Claude 角色按 Paseo 的〈Profile 参数与权限〉或〈SDK 角色入口〉核实创建时的角色来源和实际加载。首条角色行只用于缺少创建声明的兼容入口。正式采纳须取得 Claude 线程的等效运行证据。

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

**仅安装器与独立原生 CLI 布局**：本端常驻提示词位于实际 `$CLAUDE_CONFIG_DIR/CLAUDE.md`（未设置时默认 `~/.claude/CLAUDE.md`），由安装器以 `--ends claude --claude-home <CLAUDE_CONFIG_DIR>` 登记渲染。现行 Paseo 插件布局不运行安装器重建这个文件，共享提示词与角色声明分别由 `paseo-agent-setup` 启动件和角色 Profile 提供，见 `references/runtime-paseo.md`〔分支 paseo-startup〕；现场若仍有旧生成文件，其是否被实际入口加载须另行核对。安装器布局的渲染入口如下：renderer `claude-main` 把角色启动段与 `prompt/LUNO.md` 生成到安装根的受管生成目录，再在该处建公开软链。启动段固定先认创建声明，无声明才认首条精确角色行，选定角色后再适用 LUNO 职责段。现行五专业角色及旧 LENS/FORGE 仅在创建信道注入并逐字核准 Profile 完整形态时免另读原文；总控单句声明由启动件提供职责；旧单句声明或角色行不免读，正式 SDK 或原生完整原文仅供识别，仍须完整读取部署原文并加载 `luno-core`。现行五专业角色只接受逐字核准的完整 Profile 或 SDK 对应完整原文，总控 SDK 原文按 `prompt/DISPATCH.md` 全文判等（首行是通用回复风格），旧单句仅旧入口迁移/回退。LUNO 完整形态的职责段只适用一次。Claude 与 Codex 共用同一套按网关和角色登记的角色 Profile 及同一启动段，不按运行时另复制一份；各条 Profile 的 `provider` 和角色正文按现场登记与 Paseo 的〈Profile 参数与权限〉核对；没有角色来源且入口明确允许裸创建时才默认总控；已知受管创建缺声明、专业角色正文或总控共享职责段，以及角色未知、来源冲突、声明与正文或预期角色错配时停依赖，不回退总控（旧安装器布局保留 LUNO 首行兼容）。生成件不含私人正文，原生 Claude Code 不经 daemon 接收该字段；来源与维护按 `luno-core/references/sync.md`〔分支 sync-host〕。项目级 `CLAUDE.md` 与企业级指令另按 Claude Code 官方发现规则加载；文件一致不证明未被遮蔽或实际加载。

`claude` 端是可选端，默认安装不处理，只有显式选择并给出安装根内的配置目录才启用；`--ends` 须只含 `claude`，不与 Codex 端同次执行。
<!-- END claude-install -->
