# Paseo 统一会话装配

本插件提供第三方 MCP 装配、会话信息和可选的新工作区角色校验。受信配置决定可接收装配的 provider、认证目标、变量名、命令与桥接脚本；设置页可启停已登记服务及管理无认证 HTTPS 服务，不能改变认证目的地或命令。角色派发与技能由 Paseo 与各 provider 的原生能力承担，本插件不再提供角色派发工具、技能索引、技能导入或停用管理。

角色派发按 [Paseo 派发通道](../../skills/luno-platform/references/runtime-paseo.md#branch-paseo-dispatch)：总控从 `list_profiles` 选择目标角色 Profile，手工映射到 `create_agent` 的 `provider` 与 `settings`（`systemPrompt`、`modeId`、`thinkingOptionId`、`options` 对应 `features`）。技能通过 provider 原生技能目录发现（例如 Codex `$CODEX_HOME/skills` 或用户技能根、Claude `$CLAUDE_CONFIG_DIR/skills`）。[角色 Profile](../../platforms/paseo/README.md#现行部署插件模式)在创建时提供完整角色正文；私人追加仍在 `daemon.appendSystemPrompt`。

## 受管角色保护

在受信配置中将 `shared.checkout` 指向 Agent-Sync 受管检出，并在 `providers` 登记需要保护的提供方。插件重载后，打开「设置 → 插件 → Paseo 统一会话装配 → 受管角色」，选择提供方并保存。设置页的「创建保护」和「装配诊断」可单独开启。仅开启诊断时，错误不会阻止创建。设置保存后对后续创建生效，不追改已有会话。

未保存角色设置时，以下受信配置示例会为四个提供方启用保护。省略 `requireWorkspaceProfile` 默认关闭。只合并需要的字段并保留现有配置。已保存的插件设置优先，关闭时在设置页取消两个开关并保存。

```json
{
  "providers": ["codex-cchp", "codex-cch", "claude-cchp", "claude-cch"],
  "requireWorkspaceProfile": ["codex-cchp", "codex-cch", "claude-cchp", "claude-cch"],
  "shared": { "checkout": "/home/example/agent-sync" }
}
```

- **创建保护**要求受管声明和全文与当前六角色之一匹配，仅忽略首尾空白。缺失时重新选择 Profile 再发送。正文不一致时核对部署版本。Codex 会拦截旧正文、自定义提示词和未选角色。Claude 只在正文带受管声明或工作区阶段已确认受管意图时校验，普通聊天仍可创建。若最初就缺少整个声明和正文，无法区分普通 Claude 会话。插件不会按模型猜测或替换角色，不能判断另一份有效正文是否符合用户原意。
- **阶段核对**使用原生聊天草稿的 `agent.metadata.paseoAgentSetupDraft` 关联工作区提交、会话创建和创建后回读。已有工作区只核对后两阶段。每次创建分配独立标记，在打开前排除后台和带父会话标签的请求，再对前台聊天执行校验。并发复用标记时，无法区分的工作区阶段显示未验证。标记仅用于关联，不含正文或授权信息。0.22.4 新工作区即使没有标记，仍按 `clientMessageId` 的 `:initial-message` 后缀检查非后台、无调用方的首条聊天请求。该格式不是身份凭据。已有工作区若插件组件未挂载、标记写入失败或发送早于写入，无法保证拦截。无标记的程序派发不按手动草稿处理。
- **跨网关切换**沿用原生会话。已消费的创建标记必须与原会话快照的会话、工作区、标记一致，且目标提供方不同。无法确认的过期标记仍会被拒绝。切换时记录来源角色，打开或刷新「会话信息」时按当前快照比对目标端持久化正文。无项目 Codex 双向切换后、首条消息发送前目标线程可能尚未写入 persistence，此时显示「待核验」并提示待首条消息后验证，不等同于真实缺失；首次交互后刷新按实际持久化核对，恢复匹配仍需实际正文一致。已写入持久化但正文为空或缺失仍标真实缺失；切换后的持久化不匹配只作告警提示，不拦截打开，创建时的角色拦截按上述创建保护。异常只提示，不改写或回滚会话。无创建标记的会话只能核对当前正文。
- **无项目工作区**在 0.22.4 的插件连接中，普通会话查询可能返回空，0.23.0 现场对无项目会话的普通查询仍可能返回空。仅在返回空时，插件通过官方时间线接口请求末尾一条记录附带的会话快照，用于创建后回读、切换前核对和面板刷新。该请求可能触发宿主加载历史。插件只取快照，不读取、记录或转发时间线消息。返回错误、会话 ID 不一致或缺少证据时，不能据此确认角色或放行过期标记。
- **核验范围**为 Paseo 保存的角色正文。模型能否按角色执行还需通过实际任务验证，模型自报角色名称也不能单独证明正文是否送达。
- **会话信息**正常时只显示角色名称，异常时显示可关联的核验结果。持久化核对异步进行，首轮可能已经启动。当前快照尚未写入 persistence 时显示待核验（「待首条消息验证」/「待核验」），只表示当前快照尚无可核记录，不据此推断所有提供方均未发首条消息，也不永久等待；后续刷新按当前快照重算，正文仍未写入或缺失时继续如实显示。真实缺失仍显示「未识别到受管角色」与「缺少正文」。未捕获、未验证和正文缺失分别展示。创建记录只保存在有限的插件内存中，重载或淘汰后仍可使用面板原有的当前正文核验。诊断日志不含正文。插件未加载时无保护。

## 工作区「新建总控」快捷入口

当前工作区标题栏新增「新建总控」快捷入口，与原生「新建会话」并列，不替换、不拦截原入口。入口按当前工作区活跃、非归档、非后台、非内部、非子代理的顶层会话 provider 去重得到网关；列表分页会读完，未完整读取时不自动选择网关。只把与受管检出总控正文一致的已核 dispatch Profile 用于创建；原始配置中重复的 Profile id 整组不参与候选，其余唯一 id 正常候选。唯一网关预选单个按钮，多网关、无活跃会话或列表未读完时提供明确选择，不猜测。

**当前为两步操作**：先点击工作区标题「新建总控」打开弹层，再点击弹层内按钮创建并打开会话。0.23.0 的宿主 `popover` 仅在打开时挂载内容，弹层保留重激活或重挂载不保证有新点击，不能仅凭挂载自动创建；原生 `action` 的 `onPress()` 不接收宿主 `navigation`，`PluginClientContext` 也无公开导航，无法在不改本体、不扩权限的前提下可靠一步创建并打开，因此保留安全的两步显式点击。

创建调用 `workspaces.ref(workspaceId).agents.create()`，仅带 `idempotencyKey` 与白名单启动 `config`（`provider`、`modeId`、`thinkingOptionId`、`systemPrompt`，以及合并后的 `options`；`featureValues` 先并入、显式 `options` 覆盖，不透传 `toolPolicy`、`mcpServers` 或未知字段），不传 `prompt`（不发任务）、不设 `parent`（顶层会话）与 `background`，不修改权限、信任、daemon 配置或项目限制。创建前确认宿主导航可用；连点、弹层重挂载和创建中卸载后完成再重挂共享同一次操作，按 daemon、工作区与 Profile 隔离；同一操作重试复用幂等键，创建成功但尚未打开时保留待打开 ID，只重试打开、不重复创建。界面与日志只给出固定安全提示，不回显原始错误或角色正文。桌面显示在工作区标题栏，紧凑/移动端由宿主 `⋯` 菜单承载。插件重载会清空内存防重状态。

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

旧受信配置中的 `shared`（`checkout`、`skillsRoot`、`includeSkillIndex`、`includeBackground`、`startupArtifact`、`startupSha256`）除「当前会话信息」和新工作区角色校验只读使用 `shared.checkout` 比对角色提示词外，其余解析后忽略；插件不据此读取技能或共享正文。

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

设置页首次打开用 `setup-metadata` 返回的有效值作初值。首次会话装配前等待已保存设置初始化；非法更新保留上一有效快照和固定诊断码；初读失败且无有效快照时，命中受信 provider 且未明确声明不支持 MCP 的交互式打开请求以 `settings_unavailable` 失败，历史会话与未命中 provider 的请求保持原行为。保存使用当前有效 revision，冲突要求重载；保存不会中断当前正在运行的会话，新设置在下一次交互式打开会话时装配，旧会话重开与切换提供方后重开也可能采用新设置。会话信息与元数据口径一致：有受信配置但尚无有效设置快照时，`mcp.declared` 为 `ok:false`、带固定诊断码且不把受信默认合并值显示为已启用；已有有效快照后后续更新失败时保留上一有效结果，`ok:true` 并带固定诊断码与「沿用上一有效设置」说明；没有受信配置时仍为正常空声明。

展开「配置来源与范围」只显示 MCP 的 provider 范围、配置边界与各服务只读详情。

## 启动注入

`agent.open.before` 在交互式打开会话时按 provider 与有效配置（受信配置及设置保存的公开服务）注入已启用的 MCP，包含新建会话、旧会话重开（`resume`/`refresh`）与 `background=true` 的隐藏会话；保留请求原有的 `appendSystemPrompt` 与 `mcpServers`，历史打开（`purpose=history`）不注入。打开请求明确声明 `capabilities.mcpServers=false` 时不创建桥、不贡献 MCP，保留原请求、其他追加指令与能力捕获；`true` 或未知/缺省能力仍按原行为尝试装配。公开服务只接受无认证 HTTPS 地址。切换提供方后重开时会按目标 provider 的范围重新装配 MCP。插件重载后，已打开的 agent 可能在下次发送前重开并重新装配 MCP；旧历史保留。

## MCP 认证

无认证服务可使用 `http` 或 `stdio`。带认证的 Streamable HTTP 服务用 `bridge-http`。Paseo 为每个服务在 0700 目录中创建 Unix socket。两种 provider 收到同一个 stdio 客户端的 Python 脚本和 socket 路径；只有连接固定上游的 Python worker 接收受信配置指定的认证变量，变量值留在 daemon 到 worker 的环境传递及上游认证头中。遇到缺变量时跳过相应服务并在插件日志中显示变量名，不回显值。

出站请求带固定 `User-Agent: Paseo-MCP-Bridge/0.3`；桥接支持 POST 与 JSON 或单次 SSE 响应，拒绝 HTTP 重定向。长连接推送、GET 事件流和会话恢复不在当前范围。部署时用目标服务的 `initialize`、`tools/list` 和实际工具调用验证兼容性。

## 当前会话信息

每个可见会话的输入框上方有「会话信息」胶囊。点击后，桌面宽屏通过官方 `addAgentPanel` 与 `workspaceLayout.open(..., { intent: "reveal" })` 打开原生独立标签页；同一会话重复点击复用并聚焦已有标签（`revision` 递增触发刷新），不创建新标签或 AI 会话。紧凑模式（`layout.compact`）通过官方 `Modal` 打开弹出层，标题字号由宿主控制；非 compact 的宽屏移动（`layout.platform` 为 `ios`/`android`）仍由宿主沿用原底部弹出式面板和关闭按钮；`platform` 为 `web` 且 `compact` 为 false 时才打开原生标签。面板沿用宿主主题色与表面/状态色，字号按桌面/手机统一的 Prism 排版规则定制（页面标题 20、卡片标题 18、正文/名称 16、状态徽标与辅助标签 14、用量百分比 30），并在百分比、图标等局部使用蓝/青强调色；外层内边距按稳定策略取值（紧凑 12、非紧凑固定 16），窗口加宽时内容宽度只增不减，不会因跨阈值收缩而布局降级，内部网格仍按实测内容宽度自适应，字号采用固定规格，同时避免内边距与 `onLayout` 相互反馈导致宽度/高度循环。信息行和卡片头部可换行并设最小伸缩宽度，长值在窄面板不挤坏标签列，暗色沿用宿主主题前景/表面/状态色。

面板首屏按最终定稿的 Prism 结构展示，不再提供高级详情入口：桌面原生标签页不再重复「当前会话信息」页内标题（原生标签名仍为「当前会话信息」），也不新增「概览」标题行，刷新按钮直接融入概览字段区末尾（不额外占行，无上下文占用时同样可见）；紧凑弹层使用官方 `Modal`：宿主头部同一行左侧为刷新按钮、中间为「当前会话信息」、右侧为宿主关闭按钮，标题字号由宿主控制，正文与概览内不重复刷新按钮；非 compact 的宽屏移动（`ios`/`android`）仍保留宿主弹出层；**需要留意**（仅异常时置顶，不折叠）；上方概览摘要卡（角色与匹配状态、中文会话状态、工作目录、本地创建时间、官方默认提示词开关实际状态；上下文占用有可靠数据时在同卡下方显示醒目百分比与蓝青进度条；Web 使用单节点标准 `backgroundImage` 线性渐变并保留底色，非 Web 以连续底色配少量插值覆盖，保持实际比例不露暗缝）；下方宽屏为左侧双列方底编号技能卡与右侧叠放的 MCP、原生工具两张配置卡，中等宽度自动降为两列概览与自适应卡片，390 宽手机为单列。桌面与手机统一使用卡片标题 18、正文与技能/MCP/工具名称 16、状态徽标 14、辅助标签 14、用量百分比 30，技能序号方框 26、最小行高 36，MCP 名称与工具名称同为 500 字重（较原 600 降低一级）；非紧凑宿主弹出层保留页面标题 20（紧凑 Modal 标题字号由宿主控制）；概览留白、配置行与状态徽标适度收紧，按钮保留点击目标。**角色**匹配时只显示名称，异常保留黄（较旧或未确认）/红（不一致）判定，等宽只读状态框配合勾/横图标；旧版本只由黄色徽标表示。**技能**使用淡蓝圆角数字徽标显示实时技能真实数量，成功且为空时明确显示 `0`，读取失败不显示数量、首屏只保留一次告警，不显示伪零；宽屏双列按 01–17 方底编号展示，窄屏单列，任意数量与长名称不裁切；只列当前会话实时技能，不显示目录声明或「已发现」徽标。**MCP** 左侧有服务差异线性图标（OnlyBoxes 方盒、Keenable 钥匙、Exa 放大镜，未知服务用通用插头图标），只列当前提供方适用的服务及配置启停（含停用），正常停用为灰色不标黄；标题右侧在有完整适用清单且本次打开未明确拒绝 MCP 时显示「1/3 已启用」等配置统计（分母仅当前适用项，分子与逐行启停判定一致，保留配置语义、不误称已加载），本次打开明确 `capabilities.mcpServers=false`、未知提供方、未捕获、截断或空列表时不虚报统计而保留「配置」语义，并保留一处自然中文短提示区分配置与本次打开不支持。**原生工具**用线性终端图标和日常名称展示启停（会话派发 / 定时任务与心跳 / PR 跟踪 / 浏览器），总开关、提供方策略或当前打开明确不支持时分类灰显为「已停用」并给出一处限制说明，未知不猜；标题右侧仅在本次打开能力已确认（`openingCapabilities.tools` 明确为 `true` 或 `false`）、未受限制且分类状态均可判定时显示「2/3 已启用」等配置统计，分子始终与逐行启停判定一致；已捕获但 `openingCapabilities.tools` 缺失/为空、未受限且分类状态可判定时保留配置语义与一处提示，不显示确定统计；受限、空列表或未知时不虚报而保留「配置」语义。各卡片、长文本与长列表均设最小伸缩宽度（`minWidth: 0`、`flexShrink: 1`、`maxWidth: "100%"`），宽屏左右比例约 3:2，顶部对齐、不撑出空白卡。深色沿用宿主炭灰表面与高对比前景，并依据 `surface0` 亮度与主题色自动适配浅色。技术说明、哈希、内部 ID、路径明细、环境变量键名、插件列表与固定诊断码均不在首屏展示。

**字体**：插件自绘界面使用本地字体栈，只作用于本插件 `Text`/`TextInput`，不覆盖宿主或其他插件。英文字母限定为 `U+002D,U+002F,U+0041-005A,U+0061-007A`（数字不在此范围），JetBrains Mono 变量 woff2 以 base64 内嵌于 `client/fonts/jetbrains-mono-data.ts`（不再保留独立 `.woff2` 文件），完整 SIL OFL 1.1 见 `client/fonts/JETBRAINS-MONO-OFL.txt`；`@font-face` 与文本栈统一使用本插件私有家族名 `PaseoAgentSetupLatin`，不占用公开的 `JetBrains Mono` 家族名。中文回退到系统 `Microsoft YaHei`（不随包分发，缺失回退 Segoe UI / PingFang SC / 系统无衬线）；独立数字走无衬线字体，Web 通过默认 `fontVariant: ["tabular-nums"]` 呈等宽数字，调用方传入样式可覆盖。Web 仅在客户端入口挂载与卸载本插件自有的 `@font-face` 样式表（不注入远程链接、不改宿主全局字体）；原生端不使用该字体栈，样式原样透传并沿用系统字体。

字段依据：`createdAt` 与 `lastUsage.contextWindowUsedTokens / contextWindowMaxTokens` 来自官方 0.23.0 `AgentSnapshotPayload`；上下文占用仅在 `contextWindowUsedTokens` 为合法非负数时显示（无上限只显示已用值），缺失或非法时不显示该行，不用上一轮 input/output Tokens 充当累计。`lastUsage` 语义是最近一次 usage 记录，协议未提供可靠的累计 Token 或压缩次数，故省略累计 Token 与压缩次数，不把末轮当累计。MCP 列表来自本插件声明与设置快照，逐服务按提供方范围过滤；原生工具分组来自 `config.get()` 的 `tools.groups` 与 `browserTools.enabled` 兼容映射。

采集通过插件 RPC `session-info` 走官方 0.23.0 公共 API，并明确区分三层：

- **配置声明**：`config.get()` 白名单投影（官方默认提示词开关 `daemon.defaultSystemPrompt`、daemon 私人追加提示词仅长度/sha256、`agentProfiles`、daemon 的 `skills` 选择（配置声明，不代表本插件注入）、旧 `mcp.enabled`/`injectIntoAgents` 兼容开关、`tools.enabled`/`groups` 与 `browserTools`、`providers.<id>.paseoTools` 的 `enabled`/`disabledTools`、`pluginsEnabled`/`plugins`、`envOverrides` 仅键名）、受信 `agent-setup.json` 的 MCP 声明（`url` 只投影 `scheme`/`host`/`hasQuery`，不含用户名、路径、query、fragment）。旧 `mcp.enabled` 仅作兼容配置，不据此证明第三方 MCP 已加载。
- **本插件贡献**：`agent.open.before` 每次打开时捕获本插件实际写入的 `appendSystemPrompt`、MCP 服务归属（有可信归属记录时按实际写入且仍在返回请求中的服务 ID、规范化目标名、提供方与声明范围计贡献，含覆盖已有同名目标；缺少归属记录时退回键名差集并保留未确认）与打开请求的 `capabilities`（`tools`/`disabledTools`/`appendSystemPrompt`/`mcpServers`）。记录按 provider、workspace、打开目的核对当前会话，历史打开或切换提供方后的旧记录只作提示（`stale_context`），不当作当前证据；输出与 MCP 捕获段均保留实际总数与截断标记，未捕获时总数为 `null` 而非确定零。重载插件后已打开会话需下一次打开才重新捕获，捕获缺失显示「未验证」而不是推断为空或未加载。
- **最终可核对**：`agents.ref(id).refresh()` 的会话基础信息与 capabilities、`agents.ref(id).commands()` 的实时 skill/命令、`providers.snapshot({cwd})` 的 provider 目录与模型/模式声明，以及 `persistence.metadata.systemPrompt` 与受信配置所指受管检出中角色正文源的比对：持久化会话分别支持声明包装全文（声明检测副本先去前导空白，全文仍按原内容判等）或正式 SDK 纯角色正文唯一完整匹配，纯正文匹配不写入声明角色；仅首尾空白不同的 `trimmed` 视为正常匹配、不触发告警，不改变内部字节，也不放过声明错配、正文改变、缺失或截断；保存的受管 Profile 先按当前提供方网关与精确 Profile ID 唯一定位，再判断正文是否缺失：缺失字段或空字符串标 `missing` 并提示缺少完整提示词，与「未找到对应的角色配置」区分；有正文时始终只与当前部署声明包装全文比较；历史证据不影响 Profile，旧 Profile 仍红标 `mismatch`（Profile 契约不含 `older`）。历史版本判定只认受信 `agent-setup.json` 的 `shared.deployedRoleHistory`（按角色键手填整篇已确认实际部署过的旧正文，每角色仅一版，默认无证据）；当前部署无匹配时才比对该历史，可识别声明包装与纯角色正文及首尾空白差异并标 `older`（黄标「会话版本较旧」，来源 `history`）；空白历史正文剔除，bare 跨角色 trim 重合时保守标歧义。无此项或其他 Git 历史不算证据：声明包装仍按 `mismatch` 红标「不一致」，无声明的纯正文无证据时仍按 `missing`（不冒充受管角色）。`config`/源不可读、无受管检出或部分角色源缺失时标为 `unverified`，不把无声明当作普通会话；若当前部署源不可读但历史命中，只能标未验证而非直接判定较旧。仓库当前没有可由 Git 直接证明实际部署过的历史正文清单（Git 提交不证明部署），故保留上述可选输入，未配置时不会自动黄标。本插件不再维护技能索引，采集时技能目录输入为空（`skills: null`）；技能卡片只展示提供方返回的实时 skill 类命令名称与数量。
- **未暴露/未证明**：0.23.0 公共 API 不暴露最终合成 prompt、官方默认提示词/daemon 私人追加是否实际进入当前会话（两者配置独立，均只适用于该 daemon 的非内部交互式会话）、MCP 是否被 provider 接受并加载、其它插件的工具列表；界面按配置维度展示，不冒充已加载。`tools`/`mcpServers` 的 hook 请求对每个插件为空，所以贡献只表示本插件增量。

输出只含白名单字段与长度/摘要/角色枚举名，不返回私人正文、认证值或完整 env 值。MCP 贡献按服务 ID 与提供方记录，不从规范化目标名反推归属；缺少归属元数据的捕获保留为未确认。SDK / provider / RPC 异常统一转为固定诊断码；各段独立容错（`agent.ok`、`daemon.ok`、`live.ok`、目录错误状态分别分支），单段失败不会让整个 RPC 失败；失败段在首屏只显示未验证与短提示，不渲染空数组、零计数或缺省布尔结论。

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
- **会话信息**：核对桌面原生标签复用、移动弹层、刷新防竞态、四类状态与长列表布局；真实客户端与浅色外观以总控验收为准。
- **设置页**：开关、公开服务增删、保存、重载与冲突反馈可用；页面不再有技能索引或导入入口。
- **角色与技能边界**：确认新会话不含插件注入的技能索引或 `dispatch_role`，角色 Profile 与技能由 Paseo/provider 原生承担。

本地开发可用仓库 `tests/plugin-deps.py` 按锁文件准备依赖，再运行 `tests/run-tests.sh case test-paseo-agent-setup.sh`。测试覆盖配置与设置 schema、MCP 注入与旧设置兼容、认证桥接、设置页保存与真实持久化；真实持久化默认从锁定的 `@getpaseo/server` devDependency 解析 `PluginSettingsStore`，也可用 `PASEO_SERVER_SETTINGS_STORE` 指向指定版本的实现，缺失时显式跳过。

## 已知限制

- 设置页是 Paseo 应用内的 React 界面，测试用组件级夹具与真实设置存储核对保存和 hook，未在桌面/移动客户端逐项点按截图核对布局。
- 认证桥接只实现 POST JSON 与单次 SSE 响应；未覆盖长连接、GET 事件流与响应中的 GET 恢复。
- 不提供插件级角色派发、准入恢复或技能管理；这些职责由 Paseo 原生入口承担。
