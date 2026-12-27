# Paseo 统一会话装配

本插件只负责第三方 MCP 装配。受信配置决定可接收装配的 provider、认证目标、变量名、命令与桥接脚本；设置页可启停已登记服务及管理无认证 HTTPS 服务，不能改变认证目的地或命令。角色派发与技能由 Paseo 与各 provider 的原生能力承担，本插件不再提供角色派发工具、角色准入、技能索引、技能导入或停用管理。

角色派发按 [Paseo 派发通道](../../skills/luno-platform/references/runtime-paseo.md#branch-paseo-dispatch)：总控从 `list_profiles` 选择目标角色 Profile，手工映射到 `create_agent` 的 `provider` 与 `settings`（`systemPrompt`、`modeId`、`thinkingOptionId`、`options` 对应 `features`）。技能通过 provider 原生技能目录发现（例如 Codex `$CODEX_HOME/skills` 或用户技能根、Claude `$CLAUDE_CONFIG_DIR/skills`）。[角色 Profile](../../platforms/paseo/README.md#现行部署插件模式)在创建时提供完整角色正文；私人追加仍在 `daemon.appendSystemPrompt`。

## 受信配置与安全边界

受信配置默认是 `<PASEO_HOME>/agent-setup.json`，可用 `PASEO_AGENT_SETUP_CONFIG` 指定其他非秘密文件。配置决定 provider 名单、认证服务目标、认证变量名、传输方式和桥接脚本。认证目标、变量名、header/prefix 与命令只从该文件读取；设置文档与界面无法扩大认证目的地或读取其他宿主文件。设置页另可管理无认证 HTTPS 公开服务，它不携带认证目标、变量或命令。

```json
{
  "version": 1,
  "providers": ["codex-cchp", "claude-cchp", "codex-cch", "claude-cch"],
  "mcp": {
    "enabled": true,
    "bridgeEntry": "/absolute/path/to/checkout/tools/paseo-agent-setup/bridge/mcp_http_bridge.py",
    "servers": {
      "exa": {
        "enabled": true,
        "providers": ["codex-cchp", "claude-cchp", "codex-cch", "claude-cch"],
        "transport": "bridge-http",
        "url": "https://example.invalid/mcp",
        "tokenEnv": "EXAMPLE_API_KEY"
      }
    }
  }
}
```

`bridge-http` 必须提供 `tokenEnv`，变量值只留在 daemon 启动环境和桥接 worker 指定的认证头中。`http` 明文只允许回环地址；stdio 只接受受信配置中的绝对命令路径与参数。单个服务可用 `providers` 缩小接收范围，省略则采用顶层名单。受信服务归一为同一 MCP 名且 provider 范围重叠时，加载拒绝（`server_scope_conflict`）。

旧受信配置中的 `shared`（`checkout`、`skillsRoot`、`includeSkillIndex`、`includeBackground`、`startupArtifact`、`startupSha256`）除「当前会话信息」只读使用 `shared.checkout` 比对角色提示词外，其余解析后忽略；插件不据此读取技能或共享正文。

## 界面设置

Paseo「设置 → 插件 → Paseo 统一会话装配」只管理 MCP 服务：

| 字段 | 界面 | 约束 |
|---|---|---|
| MCP 服务 | 每服务一个开关 | 只设开关；受信服务打开后注入到该服务在受信配置允许的全部 provider |
| 无认证服务加/改/删 | 折叠表单 | 只接受 https、无 userinfo/query/fragment；无 headers/env/command/argv 字段 |
| 认证目标、变量名、header/prefix、命令、argv | 只读 | 只从受信配置读，界面不可改 |
| 认证变量值 | 不提供 | 只显示变量名与固定端点，值从 daemon 启动环境读取 |

保存值写入 daemon 侧设置文档，只覆盖下列字段；未保存或字段缺省时沿用 `agent-setup.json`：

- `servers`：受信服务的逐项开关；可带旧版收窄 `providers`，新版保存沿用等于全集时省略、收窄时保留的规则。
- `providers`：旧版技能索引的总 provider 名单，已退役；兼容读取并忽略，保存与元数据不再写出。
- `publicServers`：客户端新增的无认证 HTTPS 服务；同名或归一后同名不会覆盖受信服务，被拒条目经 `ignored` 回传并在界面显示。
- `mcpEnabled`：旧版总开关，仅兼容读取；`false` 压过同一快照内的逐项 `enabled:true`，新版保存不写入，以逐项布尔值为准。

### 旧设置的兼容

`providers`（旧顶层技能索引名单）、`sharedEnabled`、`skillsEnabled`、`includeSkillIndex`、`disabledSkills`、`sharedPrompt` 在读取时接受并由 schema transform 丢弃；保存与元数据不再包含这些字段。逐服务与公开服务里旧版收窄的 `providers` 绑定保留，避免已有 MCP 范围被扩大。没有受信配置时仍注册设置页，只返回空元数据，不装配 MCP。

设置页首次打开用 `setup-metadata` 返回的有效值作初值。首次会话装配前等待已保存设置初始化；非法更新保留上一有效快照和固定诊断码；初读失败且无有效快照时，命中受信 provider 的新建会话（含后台隐藏会话）以 `settings_unavailable` 失败，历史会话与未命中 provider 的请求保持原行为。保存使用当前有效 revision，冲突要求重载；保存后只影响新会话，已运行会话保持原指令。会话信息与元数据口径一致：有受信配置但尚无有效设置快照时，`mcp.declared` 为 `ok:false`、带固定诊断码且不把受信默认合并值显示为已启用；已有有效快照后后续更新失败时保留上一有效结果，`ok:true` 并带固定诊断码与「沿用上一有效设置」说明；没有受信配置时仍为正常空声明。

展开「配置来源与范围」只显示 MCP 的 provider 范围、配置边界与各服务只读详情。

## 启动注入

`agent.open.before` 在新建交互会话启动时按 provider 与有效配置（受信配置及设置保存的公开服务）注入已启用的 MCP，包含 `background=true` 的隐藏会话；保留请求原有的 `appendSystemPrompt` 与 `mcpServers`，历史会话（`purpose=history`）不注入。公开服务只接受无认证 HTTPS 地址。切换 provider 后重开时会按目标 provider 的范围重新装配 MCP。插件重载后，已打开的 agent 可能在下次发送前重开并重新装配 MCP；旧历史保留。

## MCP 认证

无认证服务可使用 `http` 或 `stdio`。带认证的 Streamable HTTP 服务用 `bridge-http`。Paseo 为每个服务在 0700 目录中创建 Unix socket。两种 provider 收到同一个 stdio 客户端的 Python 脚本和 socket 路径；只有连接固定上游的 Python worker 接收受信配置指定的认证变量，变量值留在 daemon 到 worker 的环境传递及上游认证头中。遇到缺变量时跳过相应服务并在插件日志中显示变量名，不回显值。

出站请求带固定 `User-Agent: Paseo-MCP-Bridge/0.3`；桥接支持 POST 与 JSON 或单次 SSE 响应，拒绝 HTTP 重定向。长连接推送、GET 事件流和会话恢复不在当前范围。部署时用目标服务的 `initialize`、`tools/list` 和实际工具调用验证兼容性。

## 当前会话信息

每个可见会话的输入框上方有「会话信息」胶囊。点击后，桌面宽屏通过官方 `addAgentPanel` 与 `workspaceLayout.open(..., { intent: "reveal" })` 打开原生独立标签页；同一会话重复点击复用并聚焦已有标签（`revision` 递增触发刷新），不创建新标签或 AI 会话。窄屏/移动端（`layout.compact`，或 `layout.platform` 为 `ios`/`android`，含宽屏移动）仍由宿主沿用底部弹出式面板和关闭按钮；`platform` 为 `web` 且 `compact` 为 false 时才打开原生标签。面板全部使用宿主主题色与字号，桌面 16DP、紧凑 12DP 内边距；信息行和卡片头部可换行并设最小伸缩宽度，长值在窄面板不挤坏标签列，暗色沿用宿主主题前景/表面/状态色。

面板首屏按确认优先级展示卡片：**需要留意**（仅有异常时出现）→ **角色提示词** → **技能** → **MCP 服务** → **工具** → **会话摘要**；卡片之后由单独的「展开高级详情」Toggle 控制高级详情折叠，不再重复 Card 标题。日常一屏只显角色状态、可证实模型和思考档、技能数量、当前提供方适用的启用 MCP 名、工具状态与会话摘要：角色提示词显示当前角色与匹配徽标，正常匹配不再重复角色配置徽标、异常时仍明示；技能显示数量与按需展开的列表；MCP 标题按声明状态显示徽标，摘要行标签为「配置启用」并明确标注配置维度，只列当前提供方适用的启用服务名，未知提供方不猜只标配置数量，长名单限前 3 项并标总数；工具只显示状态徽标与必要的未确认/截断短提示，配置开关等分层口径收进详情；会话摘要显示模型、思考档与会话状态（`running`/`idle` 等常见状态显示自然中文，详情保留原始值；模型/思考档未提供时标注「未提供 · 未证实」）。异常不折叠：告警置顶、失败/未确认状态在首屏以徽标和短中文提示明示，不显示确定性零/无；仅成功且为空时才显示「0 个 / 无」。状态用「已匹配 / 会话版本较旧 / 不一致 / 未找到 / 无法确认」「已启用 / 部分受限 / 已关闭 / 未声明」等自然中文徽标表示；仅首尾空白不同的正常匹配按「已匹配」绿色展示，不再作为告警；命中显式受信部署历史时黄标「会话版本较旧」，真错配红标「不一致」；角色提示词/Profile 状态只由角色卡片徽标承担，告警区不重复，旧版本不在首屏重复正文说明。技术说明、停用服务、逐服务状态、路径、哈希、长度、时间戳、环境变量键名、插件列表、原始诊断码、四层工具口径（配置开关 / 提供方策略 / 打开时支持 / 本插件贡献 / 实际可用未验证）与服务端私人追加提示词说明统一收进「展开高级详情」折叠区；技能列表默认仅展示「当前会话返回」，采集契约若收到可选目录声明，则另按「受管索引（声明，非注入） / 手动导入（声明，非注入）」分开展示来源。失败段在首屏只显示自然中文提示与「暂未验证」，固定诊断码仅在展开高级详情后显示；RPC 整体失败时提供「查看诊断信息」折叠。技能命令口径为提供方返回的 skill 类命令，不证明技能正文已加载，也不推断来自插件索引。MCP 追加超过列表上限时保留实际总数，截断后不在列表中的目标标为「未确认（列表已截断）」，不误判为未追加。MCP 按服务 ID、规范化目标名、提供方与声明范围核对本次实际贡献：打开时已有同名目标并由本插件覆盖写入也计为已请求追加，未被写入的原请求目标不计作贡献；同一规范化名分属不同提供方的服务不会互相串用，不属于当前提供方的声明显示「不适用于当前提供方」（未捕获时也优先按声明范围判定），无法确认归属时显示「未确认」。

采集通过插件 RPC `session-info` 走官方 0.22.4 公共 API，并明确区分三层：

- **配置声明**：`config.get()` 白名单投影（daemon 私人追加提示词仅长度/sha256、`agentProfiles`、daemon 的 `skills` 选择（配置声明，不代表本插件注入）、旧 `mcp.enabled`/`injectIntoAgents` 兼容开关、`tools.enabled`/`groups` 与 `browserTools`、`providers.<id>.paseoTools` 的 `enabled`/`disabledTools`、`pluginsEnabled`/`plugins`、`envOverrides` 仅键名）、受信 `agent-setup.json` 的 MCP 声明（`url` 只投影 `scheme`/`host`/`hasQuery`，不含用户名、路径、query、fragment）。旧 `mcp.enabled` 仅作兼容配置，不据此证明第三方 MCP 已加载。
- **本插件贡献**：`agent.open.before` 每次打开时捕获本插件实际写入的 `appendSystemPrompt`、MCP 服务归属（有可信归属记录时按实际写入且仍在返回请求中的服务 ID、规范化目标名、提供方与声明范围计贡献，含覆盖已有同名目标；缺少归属记录时退回键名差集并保留未确认）与打开请求的 `capabilities`（`tools`/`disabledTools`/`appendSystemPrompt`/`mcpServers`）。记录按 provider、workspace、打开目的核对当前会话，历史打开或切换提供方后的旧记录只作提示（`stale_context`），不当作当前证据；输出与 MCP 捕获段均保留实际总数与截断标记，未捕获时总数为 `null` 而非确定零。重载插件后已打开会话需下一次打开才重新捕获，捕获缺失显示「未验证」而不是推断为空或未加载。
- **最终可核对**：`agents.ref(id).refresh()` 的会话基础信息与 capabilities、`agents.ref(id).commands()` 的实时 skill/命令、`providers.snapshot({cwd})` 的 provider 目录与模型/模式声明，以及 `persistence.metadata.systemPrompt` 与受信配置所指受管检出中角色正文源的比对：持久化会话分别支持声明包装全文（声明检测副本先去前导空白，全文仍按原内容判等）或正式 SDK 纯角色正文唯一完整匹配，技术字段区分 `exact`/`trimmed` 与来源形式，纯正文匹配不写入声明角色；仅首尾空白不同的 `trimmed` 视为正常匹配、不触发告警，但详情保留原始 `trimmed` 与差异说明，不改变内部字节，也不放过声明错配、正文改变、缺失或截断；保存的受管 Profile 始终只与当前部署声明包装全文比较，按当前提供方网关与精确 Profile ID 匹配；历史证据不影响 Profile，旧 Profile 仍红标 `mismatch`（Profile 契约不含 `older`）。历史版本判定只认受信 `agent-setup.json` 的 `shared.deployedRoleHistory`（按角色键手填整篇已确认实际部署过的旧正文，每角色仅一版，默认无证据）；当前部署无匹配时才比对该历史，可识别声明包装与纯角色正文及首尾空白差异并标 `older`（黄标「会话版本较旧」，来源 `history`）；空白历史正文剔除，bare 跨角色 trim 重合时保守标歧义。无此项或其他 Git 历史不算证据：声明包装仍按 `mismatch` 红标「不一致」，无声明的纯正文无证据时仍按 `missing`（不冒充受管角色）。`config`/源不可读、无受管检出或部分角色源缺失时标为 `unverified`，不把无声明当作普通会话；若当前部署源不可读但历史命中，只能标未验证而非直接判定较旧。仓库当前没有可由 Git 直接证明实际部署过的历史正文清单（Git 提交不证明部署），故保留上述可选输入，未配置时不会自动黄标。本插件不再维护技能索引，采集时技能目录输入为空（`skills: null`）；技能卡片默认只显示提供方返回的实时 skill 类命令，并注明不证明技能正文已加载、不推断来自插件索引。
- **未暴露/未证明**：0.22.4 公共 API 不暴露最终合成 prompt、daemon 私人追加是否实际进入当前会话、MCP 是否被 provider 接受并加载、其它插件的工具列表；界面逐项标注，不冒充已加载。`tools`/`mcpServers` 的 hook 请求对每个插件为空，所以贡献只表示本插件增量。

输出只含白名单字段与长度/摘要/角色枚举名，不返回私人正文、认证值或完整 env 值。MCP 贡献按服务 ID 与提供方记录，不从规范化目标名反推归属；缺少归属元数据的捕获保留为未确认。SDK / provider / RPC 异常统一转为固定诊断码；各段独立容错（`agent.ok`、`daemon.ok`、`live.ok`、目录错误状态分别分支），单段失败不会让整个 RPC 失败；失败段在详情中只显示未验证与安全诊断，不渲染空数组、零计数或缺省布尔结论。

## 安装与更新

从 `main` 安装，使用固定运行 ID：

```sh
paseo plugin install github:LucaLin233/Agent-Sync:tools/paseo-agent-setup --id paseo-agent-setup --ref main
```

从本地目录切换前，保存同一 daemon 的 `agent-setup.json` 和该 ID 的设置文档，记录原目录、启用状态和 `mcp.bridgeEntry`。移除本地安装会清除插件设置；用同一 ID 装好 Git 来源后恢复设置。启用 HTTP 桥接时，将 `mcp.bridgeEntry` 设为同版本受管检出中 `tools/paseo-agent-setup/bridge/mcp_http_bridge.py` 的绝对路径，再重载插件。回读安装来源、提交、运行状态及设置。

更新入口：

```sh
paseo plugin update paseo-agent-setup --ref main
```

更新前核对预览提交；对照目标版本确认受管检出里的桥接脚本内容一致，避免指向会被更新替换的脚本路径。更新后回读提交、状态与 MCP 注入，并在新会话完成一次受信 MCP 调用。回退时移除 Git 安装、用原 ID 装回原本地目录、恢复设置与桥接路径，重载并回读。分支维护见 [Paseo 发布说明](../../platforms/paseo/README.md#仓库分支与插件发布)，部署与回滚见 [现行部署（插件模式）](../../platforms/paseo/README.md#现行部署插件模式)。

## 验收与测试

先在客户端按宿主 `serverId` 与插件 ID 批准该插件的客户端执行，再核对：

- **MCP**：核对受信 MCP 按 provider 范围出现在新会话，并能完成一次调用；认证服务只报告变量名，不显示值。
- **旧设置**：带旧技能/共享字段的现有设置文档可被读取、保存后技能字段被忽略，不阻断 MCP 装配。
- **设置页**：开关、公开服务增删、保存、重载与冲突反馈可用；页面不再有技能索引或导入入口。
- **角色与技能边界**：确认新会话不含插件注入的技能索引或 `dispatch_role`，角色 Profile 与技能由 Paseo/provider 原生承担。

本地开发可用仓库 `tests/plugin-deps.py` 按锁文件准备依赖，再运行 `tests/run-tests.sh case test-paseo-agent-setup.sh`。测试覆盖配置与设置 schema、MCP 注入与旧设置兼容、认证桥接、设置页保存与真实持久化；真实持久化默认从锁定的 `@getpaseo/server` devDependency 解析 `PluginSettingsStore`，也可用 `PASEO_SERVER_SETTINGS_STORE` 指向指定版本的实现，缺失时显式跳过。

## 已知限制

- 设置页是 Paseo 应用内的 React 界面，测试用组件级夹具与真实设置存储核对保存和 hook，未在桌面/移动客户端逐项点按截图核对布局。
- 认证桥接只实现 POST JSON 与单次 SSE 响应；未覆盖长连接、GET 事件流与响应中的 GET 恢复。
- 不提供插件级角色派发、准入恢复或技能管理；这些职责由 Paseo 原生入口承担。
