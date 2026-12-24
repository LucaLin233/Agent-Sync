# Paseo 统一会话配置

本插件为 Paseo 中的 Codex 与 Claude 装配技能索引和受信 MCP。[角色 Profile](../../platforms/paseo/README.md#现行部署插件模式)在创建时提供完整角色正文。私人追加只在 `daemon.appendSystemPrompt`。模型按索引读取 Agent-Sync 的技能正文和 `references/`；索引不进入 CLI 技能菜单。

六角色总控调度通过 `dispatch_role` 派发。插件用受信配置中的 `shared.checkout` 核对创建时的总控正文，以及调用时的专业角色正文。总控从完整 Profile 新建，插件自动识别角色。该入口使用 Paseo 0.22.4 已验证的插件工具与 SDK，适用于配置允许的网关，同一网关的总控模型可分别验收。模型提交角色及任务正文，需要跨工作区时只提交同一 daemon 上已核准的工作区 ID。厂商、模型、模式和选项由保存的 Profile 决定；父子须使用同一 provider 和模式，并核对实际生效选项。启动回读通过后才投递任务。工具返回子会话 ID、状态、待审批标记和本次订阅调用字段（`subscriptionCreated:false`、`waitFor:"subscribe_agent"` 及等待提示）；`dispatch_role` 本次调用不建立持久订阅，也不查询已有订阅状态，父会话须在取得 ID 后立即调用官方 `subscribe_agent`，以该入口的实际回执为准，已订阅后按通知接续或结束当前轮，不固定休眠或反复查状态。成功回执的待审批标记仅在投递后状态回读成功时提供；未获确认的投递仍须先核对原投递。插件或 daemon 重启后，已有总控在下次交互打开时可恢复准入：插件经官方 SDK 只读回读持久化 `systemPrompt`，按保存边界的 `trim()` 口径与当前完整总控 Profile 或正式 SDK 原文逐字比较，并核对实际 agent ID、provider、工作区及当前总控 Profile 的正文和模式。恢复仅适用于允许网关中具备工具能力的前台交互顶层会话；归档、子会话、正文缺失或错配时拒绝。metadata 标记只关联新建流程，恢复依据为持久化完整正文。旧任务沿原子会话 ID 接续。详细操作与恢复见 [Paseo 运行端适配](../../skills/luno-platform/references/runtime-paseo.md#branch-paseo-dispatch)。

## 界面设置

Paseo「设置 → 插件 → Paseo 统一会话装配」可管理技能索引、导入和逐项停用技能，并逐项启停 MCP。
保存值写入 daemon 侧设置文档，只覆盖下列字段；未保存或字段缺省时沿用 `agent-setup.json`。

| 字段 | 界面 | 约束 |
|---|---|---|
| 技能索引 | 开关 | 决定是否向受信配置指定的 provider 追加技能索引 |
| MCP 服务 | 每服务一个开关 | 只设开关；打开后注入到该服务在受信配置允许的全部 provider，与技能索引的 provider 范围独立 |
| 无认证服务加/改/删 | 折叠表单 | 只接受 https、无 userinfo/query/fragment；无 headers/env/command/argv 字段 |
| 认证目标、变量名、header/prefix、命令、argv | 只读 | 只从受信配置读，界面不可改 |
| 认证变量值 | 不提供 | 只显示变量名与固定端点，值从 daemon 启动环境读取 |

展开「配置来源与范围」可查看技能索引与 MCP 的 provider 范围、受管检出、技能根和每个服务的只读详情（目标、变量名、认证头、传输、注入范围）。

### 从仓库安装或切换来源

从 `main` 安装，使用固定运行 ID：

```sh
paseo plugin install github:LucaLin233/Agent-Sync:tools/paseo-agent-setup --id paseo-agent-setup --ref main
```

从本地目录切换前，保存同一 daemon 的 `agent-setup.json` 和该 ID 的设置文档，并记录原目录和启用状态。
移除本地安装会清除插件设置。用同一 ID 装好 Git 来源后恢复设置。启用 HTTP 桥接时，将 `mcp.bridgeEntry`
设为同版本受管检出中 `tools/paseo-agent-setup/bridge/mcp_http_bridge.py` 的绝对路径，再重载插件。技能导入目录
在插件源码目录外，沿用同一个 `PASEO_HOME`。

回读安装来源、提交、运行状态及设置，并核对已安装提交。Paseo 0.18.1 的默认更新检查使用仓库的 `main`。
可在插件列表更新，或显式指定目标：

```sh
paseo plugin update paseo-agent-setup --ref main
```

应用更新前核对预览提交，也可将 `main` 换成已核对的完整提交 SHA。对照目标版本确认受管检出里的桥接脚本
内容一致。若旧配置指向插件安装目录，先把桥接路径改到受管检出，避免更新替换安装目录后脚本丢失。
更新后回读提交与运行状态，并在新会话中调用一个通过桥接接入的 MCP 工具。
如需回退，移除 Git 安装，用原 ID 装回原本地目录，恢复设置与桥接路径，然后重载并回读。
分支维护见 [Paseo 发布说明](../../platforms/paseo/README.md#仓库分支与插件发布)。部署布局、角色分工、运行时原生委派禁用和更新/回滚见 [现行部署（插件模式）](../../platforms/paseo/README.md#现行部署插件模式)。

### 导入技能

「技能」列出受管技能和手动导入的技能。通过链接导入可使用公开 GitHub 技能目录、单个
`SKILL.md` 的 GitHub 页面或直链，以及 `skills.sh` 的技能详情页。目录导入会保留配套的
`references/` 和 `scripts/` 等 UTF-8 文本资源。单文件链接只导入 `SKILL.md`。GitHub 目录和 `skills.sh`
来源先通过 GitHub Get a Commit 解析固定提交与树，正文按该提交 SHA 下载，避免同次导入混入分支更新后的文件。在
`skills.sh` 来源无法唯一定位技能时，请使用 GitHub 技能目录链接。

技能保存到 `<PASEO_HOME>/paseo-agent-setup/skills`。导入不执行包内脚本。同名、软链、越界路径和
超过 100 个文件或 1 MiB 的目录包会被拒绝。导入与删除使用同一同名锁，导入成功后一次发布整个目录。

受管技能与已导入技能各有逐项开关。关闭某项并保存后，新会话索引将跳过该技能，文件保留，可以随时
重新启用；`luno-core` 是索引与加载顺序的锚点，不能停用。受管技能不提供删除入口。点「⋯」并确认删除
可移除导入副本；删除后再次导入同名技能时沿用已保存的停用状态。

设置页首次打开时用服务端 `setup-metadata` 返回的有效值（受信配置与已保存设置合并后）作表单初值，
不会从空对象起步；没有受信配置时仍注册设置页，只返回空元数据且不装配技能索引或 MCP。
首次会话装配前会等待已保存设置初始化完成：订阅先到达的新快照不会被迟到的初读覆盖；非法更新保留
上一有效快照和固定诊断码，不把旧元数据当新保存成功；初始化失败且尚无有效快照时，本应受管的请求
以 `settings_unavailable` 明确失败，未命中受管范围的请求保持原行为。保存用当前受控快照的 revision，
并发修改返回冲突并要求重载；连续保存以每次的保存回执为准。其它页面保存后只推送新 revision 时，
干净表单会重新读取并在同一批更新里采用新快照与 revision；已编辑的草稿保留旧快照和旧 revision，
保存时如实报冲突，刷新中的慢回包不会覆盖正在编辑的草稿。

### 旧设置的兼容

- 保存了 `skillsEnabled` 时优先使用该值；否则旧技能状态取
  `(saved.sharedEnabled ?? trusted.shared.enabled) && (saved.includeSkillIndex ?? trusted.shared.includeSkillIndex)`。
  已保存的顶层 `providers` 保留原有的索引范围。新设置保存技能开关和逐项停用状态。
- 旧设置的 `sharedPrompt` 只供兼容解析，解析后的设置、元数据和界面保存均不带该键。
  旧受信文件的 `startupArtifact` 和 `startupSha256` 可原地留存，插件忽略这两个字段。
- 旧版总开关 `mcpEnabled=false` 视为「保存时全部逐项关闭」，会压过同一份快照里的 `enabled:true`，
  不会因为在新界面打开一项就把其它旧停用服务一起复活。新版保存不写 `mcpEnabled`，以逐项布尔值为准。
- 初次安装时 host 级 `mcp.enabled=false` 仍让逐项默认全关；受信服务的 `enabled:true` 只有在
  host 级 MCP 开启时才默认生效。
- 旧版显式收窄过的 provider 绑定会原样回写，继续按原 allowlist 取交集；等于全部允许项的绑定则省略，
  重新跟随受信配置。

MCP 名会把 `-` 归一为 `_`，所以 `foo-bar` 与 `foo_bar` 是同一个名字。受信服务优先，客户端条目
归一后重名会被忽略并通过 `ignored` 回传原因（`id_conflicts_with_trusted_server` /
`server_name_conflicts`），界面在「服务端未接受的条目」里照实显示，不会覆盖已有服务。
受信配置里的两个服务若归一后同名且 provider 范围重叠（包括已登记但当前禁用的项），加载时以 `ConfigError`（`server_scope_conflict`）拒绝，避免同一 provider 上出现重名 MCP；范围不重叠时允许。

设置 schema 是 strictObject，没有 target/tokenEnv/headers/command/args 键，所以手工 RPC 写入
同名键会被拒绝；`server/overlay.ts` 合并时也只从受信配置取这些字段。保存后，新会话按有效设置装配。插件重载后，已打开的 agent 可能在下次发送前重开并重新装配附加内容。若 daemon 没有自动重载设置订阅，用「重载」按钮或 Paseo 插件页 reload。

## 试用

需要 Paseo 0.18.0 或更高版本。带认证的 MCP 需要 Linux 或 macOS 和 Python 3.8+，且 daemon 和 provider 都可以从 `PATH` 找到 `python3`。

1. 参考 [配置示例](config.example.json)，在测试 daemon 的 home 下创建 `agent-setup.json`。设置实际 provider ID、受管检出和桥接脚本的绝对路径。技能索引和 MCP 可各自关闭。单个服务可用 `providers` 缩小接收范围，省略则采用顶层名单。技能索引与 MCP 的范围分别判定。
2. 需要认证时，将对应变量注入 daemon 的启动环境。配置只保存变量名、非秘密地址和启动参数。`PASEO_AGENT_SETUP_CONFIG` 可指定其他配置文件。使用默认文件时，保存配置后 reload 插件即可应用。
3. 在启用了可信插件的测试 daemon 上运行 `paseo --home <测试目录> plugin install <本目录绝对路径>`，再用 `paseo --home <测试目录> plugin ls` 确认状态。改配置后对同一 daemon 执行 `plugin reload paseo-agent-setup`。
4. 给 Codex 与 Claude 使用干净的 provider 家目录，各用完整 Profile 新建会话，核对角色正文、技能索引与 MCP 调用。处理完当前 MCP 调用再 reload 或禁用，旧 socket 会随插件关闭。插件禁用后的新会话会停止接收本插件内容。旧会话的历史仍保留。

验收先看客户端是否已按宿主（`serverId`）和插件 ID 批准该插件的客户端执行；未批准时设置页与贡献不会出现，不能据此判断插件失效。manifest 下限保持 `>=0.18.0`，不要添加 `requirements.app`：旧 daemon 的严格 schema 会拒绝这个新字段。

按[更新与回滚](../../platforms/paseo/README.md#更新与回滚)生成并回读十二条完整 Profile，再切换同 ID 的插件。

技能索引默认跳过后台会话和历史读取。`shared.includeBackground` 可启用后台索引。
启用索引且受管核心技能不可用时，会话启动返回错误。

## 子任务接续

插件不提供同轮等待工具。常规接续使用 Paseo 的原生完成通知，由下一轮处理结果；
父轮确需在同一轮拿到结果时，按 [Paseo 派发通道](../../skills/luno-platform/references/runtime-paseo.md#branch-paseo-dispatch) 的
同步等待入口使用官方 SDK/CLI，并沿用原有的授权、父子关系、审批、恢复和通知队列规则。

## MCP 认证

无认证服务可使用 `http` 或 `stdio`。带认证的 Streamable HTTP 服务用 `bridge-http`。Paseo 为每个服务在 0700 目录中创建 Unix socket。两种 provider 收到同一个 stdio 客户端的脚本和 socket 路径。只有连接固定上游的 Python worker 接收配置指定的认证变量。变量值留在 daemon 到 worker 的环境传递及上游认证头中。遇到缺变量，跳过相应服务并在插件日志中显示变量名。

出站请求带固定 `User-Agent: Paseo-MCP-Bridge/0.3`；默认的 Python-urllib UA 会被部分服务（如 Exa）直接 403。桥接支持 POST 请求与 JSON 或单次 SSE 响应。长连接推送、GET 事件流和会话恢复暂未实现。桥接会拒绝 HTTP 重定向。部署时用目标服务的 `initialize`、`tools/list` 和实际工具调用验证兼容性。

## 验收

先在客户端按宿主（`serverId`）和插件 ID 批准本插件的客户端执行，再逐项核对下列实际场景；页面或贡献不出现时先看批准状态，再查插件状态。

- **切换 provider**：沿用同一 `agentId` 切换 provider 时，保留原 `systemPrompt`（创建时角色来源不变），切换后重跑 `agent.open.before` 启动 hook，重开时按目标 provider 的范围装配技能索引与 MCP。
- **受管角色**：换角色须从对应 Profile 新建会话，按[现行部署](../../platforms/paseo/README.md#现行部署插件模式)核对声明与正文，不改已运行会话的 `systemPrompt`。
- **技能索引**：核对实际注入的受管技能清单与停用项，索引项能定位到受管检出中的原文。
- **MCP**：核对受信 MCP 服务按该 provider 的注入范围出现并能完成一次调用。
- **普通新会话**：核对没有受管角色正文，按 provider 范围装配技能索引与 MCP。

## 验证

旧共享启动件版本在隔离的 Paseo 0.18.1 上，通过真实 Codex CLI 0.172.0 和 Claude Code 2.1.332 各跑了一次会话。回环测试服务核对了角色正文、共享启动指令、技能索引、认证工具调用与返回。Claude 的工具调用经 Paseo 单次审批。两个 provider 的测试家目录都没有共享提示词或技能链接。

旧共享启动件版本另在隔离的 Paseo 0.22.4 上，用本地模拟的 Codex app-server 与回环 MCP 服务复核统一会话装配：Profile `systemPrompt`、完整共享启动件、受管技能索引与 MCP 注入顺序一致，并通过注入的 MCP 完成 `initialize`、`tools/list` 与实际 `tools/call` 返回。该验证不替代真实 provider 与桌面/移动客户端的验收。

本地开发可用仓库 `tests/plugin-deps.py` 按锁文件准备依赖，再运行 `tests/run-tests.sh case test-paseo-agent-setup.sh`。`test/settings.test.mjs` 覆盖
设置 schema 的拒绝面、合并优先级、只读元数据不含认证值和保存后参与下次会话装配；
`test/features.test.mjs` 覆盖索引开关和旧配对状态、链接导入、同名冲突、受管与
导入技能停用和删除；`test/plugin.test.mjs` 覆盖旧正文键经过 schema 和 JSON 校验后被剔除；`test/client-save.test.mjs` 与 `test/settings-ui.test.mjs` 覆盖保存入口收到
Pressable 事件、技能开关和失败反馈；`test/persistence.test.mjs` 与 `test/persistence-ui.test.mjs`
用 daemon 真实设置存储实现（经 `PASEO_SERVER_SETTINGS_STORE` 指定，未指定时跳过）核对保存、重读、
冲突、MCP 与技能开关，以及 hook 生效。

## 已知限制

- 设置页始终注册；没有受信配置时只返回空元数据，不装配任何技能、MCP 或共享启动内容。
- provider 名单与服务 ID 列表来自受信配置，界面不能新增受信服务或改认证目标。
- 设置页本身是 Paseo 应用内的 React 界面，本轮用组件级夹具按 Pressable 的事件参数调用真实保存入口，
  并用 daemon 真实设置存储实现核对持久化与 hook；未在 Paseo 桌面/移动客户端里实际点开该页面截图核对布局。
