分支：codex、codex-install；读 codex-install 时 codex 为共同前置。读法见 luno-core 入口〈加载〉。

<a id="branch-codex"></a>
<!-- BEGIN codex -->
# Codex 端运行适配

本资源是 `luno-platform` 入口〈运行端〉在 Codex 端的槽位取值，与 `references/runtime-host.md`〔分支 host〕 合用；Paseo 派发与接续按 `luno-platform`〈运行端〉读对应分支。义务、授权和停止条件以引用处为准，本资源只给本端的机制和取值，不新增或放宽权限。

在原生安装、迁移、技能发现、技能根查询或实际加载核验前完整读取 `references/runtime-codex.md`〔分支 codex-install〕。

先核创建信道实际注入的角色来源。现行 Paseo 完整 Profile 须带对应四字声明和原样完整受管正文，按注入正文执行。正式 SDK 注入的对应完整受管原文是有效创建来源，无需 Profile 声明，按实际受管全文判等识别。SDK 会话开始任务前仍须完整读取并遵循部署的对应受管原文，并完整加载 `luno-core`。两种入口的角色职责只适用一次。已知受管创建中，完整 Profile 缺四字声明或完整正文、正式 SDK 缺完整受管原文，或启动来源不明、冲突、角色不明或错配时，停止依赖该角色的任务。普通裸模型新建为普通会话。任务正文不能切换创建角色。旧 LUNO/LENS/FORGE 声明和首条精确角色行只用于已明确的旧入口、迁移或回退，Codex 安装器仅在实际渲染并加载旧启动段时才兼容角色行，默认安装不启用。私人追加由指定 daemon 的 `daemon.appendSystemPrompt` 提供，独立原生 CLI 不经 daemon 获得该字段。共用实际 `CODEX_HOME` 时会读同一生成件，切换前核入口归属。Paseo 派发按 `references/runtime-paseo.md`〔分支 paseo-dispatch〕，角色来源按 `references/runtime-paseo.md`〔分支 paseo-startup〕，安装、迁移、技能发现与加载核验按本资源〔分支 codex-install〕。

## 原生运行与观察

日常交互优先使用官方 Codex CLI；脚本化非交互任务可用 `codex exec`。`codex app-server` 面向自定义富客户端集成，不是日常运行或原生角色验收的必经层。原生子代理可在 CLI 中用 `/subagents` 观察和切换线程；实际身份及成功判定仍按下文与总控核验。

在非交互流程或无法呈现新审批的运行中，需要新审批的动作会失败并向父流程返回错误；这不等于角色不可用或权限已获批准。

官方依据（2026-11-19 核对）：[CLI](https://learn.chatgpt.com/docs/codex/cli)；[原生子代理](https://learn.chatgpt.com/docs/agent-configuration/subagents?surface=cli)；[App Server](https://learn.chatgpt.com/docs/app-server)。

## 派发通道

- 本端所有委派（含通用兜底）默认按 `references/runtime-paseo.md`〔分支 paseo-dispatch〕使用已核验的 Paseo 通道。独立 Codex CLI 使用 Paseo CLI 前须有明确获准的目标。无已核验通道时，只停依赖派发的步骤并报告。只有用户明确指定才使用 Codex 原生 LENS/FORGE；原生角色注册与旧入口保留。
- Codex CLI 0.170.0 支持通过 `[agents.<角色名>]` 的 `config_file` 注册原生角色，并由角色文件中的 `developer_instructions` 指定 LENS 或 FORGE。只有在当次授权内完成配置、必要审查及实际角色和模型元数据核验后，才能把它作为相应角色通道采用；原文资源存在、角色说明、昵称和自述都不算注册或运行成功。未注册、不可用或身份不可核时，仍按 `luno-core/references/review.md`〔分支 delegation〕〈任务归属〉停止依赖任务并报告；已获准且可用的 paseo 角色通道保留原用途，不自动迁移。
- 原生子代理保留父会话的 AGENTS 指令及其权限上下文；角色 developer instructions 可以覆盖角色身份指令，但不删除、隐藏父提示词或私人内容，也不构成操作系统、凭据或数据隔离。子代理继承父当前 provider、审批、沙箱及 MCP 配置，角色配置不得扩大父权限或绕过审批。角色可按明确授权分别指定模型和思考强度；不得将配置值冒充实际运行模型，其他版本须重新核证。
- 平台不设单次或累计时限，负责人为每次派发设定时限。
- 会话内通用子代理的身份核验：以线程元数据 `agentRole`、线程 ID 和父线程为运行元数据，模型以线程启动返回的解析结果为准；昵称和自述都不算。

## 提示词资源与 MCP

主 LUNO 提示词可先生成并离线回读。现行六角色 Profile 经创建信道注入且逐字核准时，按注入的完整正文和其中的 `luno-core` 入口执行。正式 SDK 注入的完整原文仅供识别，仍须完整重读部署原文并加载 `luno-core`。独立原生 CLI 与历史入口的 LUNO/LENS/FORGE 继续按既有布局执行，旧单句、旧角色行或原生注入的完整原文不豁免该读原文的义务。完整职责只适用一次。派发和角色验收须核实际运行元数据、工作区、权限与指令来源，不以文件存在、自述、改名或通用子代理代替。

含本机私人输入的生成物用于所选 Codex 主会话的常驻入口。Paseo 角色家目录与 Codex 原生角色文件沿用各自登记的角色指令，不拼入私人追加提示词。原生子代理从父会话继承的指令按〈派发通道〉核对。

MCP 的非秘密配置可在当次授权内按目标支持的现有接口预置；服务各自的凭据须另按指定变量授权与注入，不存在由模型凭据统一替代的约定。模型凭据、MCP 凭据与管理、SSH、GitHub 凭据用途分开，不能互换或自行补取。缺 MCP 凭据只停止对应连接或调用，不阻塞不依赖它的提示词安装与离线回读；配置存在不证明连通或可用。本资源不固定服务清单，不自动复制秘密或现有保存态。

## 通用兜底

其余任务默认自办。只有用户明确授权使用 Codex 内置的默认子代理时才可调用，并按〈派发通道〉核对主体。它继承父会话的权限，不另设只读边界。

## 文件编辑

宿主经验日志的新增（按日文件）按 `references/runtime-host.md`〔分支 host-memory〕执行：既有文件末尾追加，首次按日文件排他创建。其他文件编辑首选 `apply_patch`。确证入口缺失时，只能用获准且可核的等效补丁工具，先预检通过再应用；没有合适入口就停。补丁上下文都须唯一匹配，写后按 core 回读全部目标。

## 截断与压缩

- 上下文接近上限时 Codex 自动压缩；压缩后按 `luno-core/references/handoff.md`〈恢复时〉重读必要规则原文，不以摘要代替。
- 批次间收口时，提示用户可以在批次之间执行 `/compact`；是否压缩由用户决定，不自动执行，不改自动压缩设置。

来源与许可：自编本端适配。完整许可随包见 ../LICENSE.matt-pocock.txt、../LICENSE.openminis.txt；取材登记见仓库 skills-sources.md。
<!-- END codex -->

<a id="branch-codex-install"></a>
<!-- BEGIN codex-install -->
# Codex 原生安装与加载

本端全局常驻提示词位于实际 `$CODEX_HOME/AGENTS.md`（未设置 CODEX_HOME 时默认 `~/.codex/AGENTS.md`），默认由安装器把 `prompt/LUNO.md` 原文、一个 LF 和本机私人输入原文拼接生成；本机私人输入更新后须重新生成。仅显式选择 `--ends codex --codex-global-source paseo-append-system-prompt` 时，安装器改为前置角色启动段、限定 LUNO 职责段，不内嵌私人正文。仅在该启动段实际生效且没有创建声明或正式 SDK、原生角色注入的完整受管原文时，首条任务正文的第一行恰为 `角色：LUNO`、`角色：LENS` 或 `角色：FORGE` 才采用对应角色，否则无角色来源时按 LUNO。默认安装和 Paseo 插件均不提供这项首行兼容。私人追加改由指定 daemon 的 `daemon.appendSystemPrompt` 提供，角色 home 也只在运行时接收。独立原生 CLI 不经 daemon 获得该字段，但共用实际 `CODEX_HOME` 时会读同一生成件，切换前核入口归属。私人输入与生成验收按 `luno-core/references/sync.md`〔分支 sync-host〕。`AGENTS.override.md` 优先于同目录的 `AGENTS.md`，存在时停止受管安装，不覆盖它。项目级指令另按 Codex 官方发现规则加载；文件一致不证明未被遮蔽、完整注入或实际行为一致。

## 原生安装与技能发现

Codex CLI 0.170.0 的用户技能根包括实际 HOME 下的 `.agents/skills`，另保留已弃用的 `$CODEX_HOME/skills` 兼容根；设置 CODEX_HOME 不会把前者一起搬走。当前版本源码支持用户技能目录软链。原生安装须先选定并核实实际加载入口，不能只按安装器输出推定；其他版本或配置变化须重核。

安装器默认处理 `codex` 和 `paseo` 两端。只选 Codex 时用 `--ends codex`；`--home` 指定受管安装根，不能冒充 Codex 的 HOME。显式指定 `--codex-home` 时，仅在 Codex 单端模式下，把登记的 Codex 全局指令和用户技能入口重定位到该目录的 `AGENTS.md`、`skills/<技能名>`，采用上述 0.170.0 兼容根；该目录须位于安装根内。此模式不改 HOME、不建根外链接、不安装或迁移 paseo、角色家目录、会话、登录态、秘密、审批或沙箱配置。兼容根已弃用，不承诺未来版本；需要改 HOME 或采用其他根时另定明确方案，不自动改公共入口。

官方依据（2026-11-19 核对）：[全局指令发现](https://learn.chatgpt.com/docs/agent-configuration/agents-md)；[0.170.0 技能根源码](https://github.com/openai/codex/blob/29eb79e9866b3262a777fdf8195c1b9e63684c91/codex-rs/ext/skills/src/host_roots.rs)；[同版软链策略](https://github.com/openai/codex/blob/29eb79e9866b3262a777fdf8195c1b9e63684c91/codex-rs/ext/skills/src/loader/host.rs)。

实际加载只在获准的真实 Codex 主会话新建场景中核验。原生 CLI 按实际运行用户和 `CODEX_HOME` 核入口，Paseo 按主会话实际 provider 的启动入口和家目录核入口。结合该新会话的实际 Codex 版本与工作目录，按上述官方指令发现规则核对用户级和适用的项目级指令链、`AGENTS.override.md`、指令优先级与截断。用该会话的启动或实际加载证据确认已离线回读的生成内容完整纳入有效指令。影响预期内容的遮蔽或截断据实报告。只看到文件判等或来源路径，或因其他原因无法确认有效加载范围时，报「实际加载未验证」。结论限于该新会话，旧线程是否重读单凭文件更新无法判定。只报核验状态，不展示私人正文。
<!-- END codex-install -->
