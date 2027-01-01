# Codex 动态模型目录适配器

一个仅监听本机回环的 Node 服务，把若干**固定**网关目录转换成本机 Codex 可读的动态模型目录。它只负责「目录发现」，不代理推理请求。

适用范围：本机运维自行配置上游与档位，Codex 通过 `model_catalog_url` 读取本服务。它不是通用网关，也不支持远程或多租户暴露。

## 为什么需要它

Codex 允许 provider 用 `model_catalog_url` 拉取模型清单，但要求条目符合它自己的模型 schema。各网关返回的形状、可用档位和模型 ID 并不一致：

- 某个网关的目录只列出对话模型，向量模型出现在另一个接口；
- 同一模型在不同网关可用的速度档位不同，不能互相继承；
- 某些模型的思考档位由模型自身决定，必须按模型声明。

本服务把这三件事显式配置化，每条路由独立，互不影响。

## 安全边界

- 只监听回环：`listen.host` 必须是 `127.0.0.1` 或 `::1`，其他值启动即拒绝；不支持远程监听。
- 只接受 `GET` 和精确匹配的已配置路径；其余请求在发出任何出站请求前就返回 401/404/405。
- 必须有调用方 `Bearer`；该令牌只转发给**该路由**配置的上游。令牌不记录、不落盘、不回显。
- 不使用调用方提供的任何目的地址或额外头。默认 `queryMode: "ignore"` 下客户端带来的查询参数一律忽略且不转发；只有显式设置 `queryMode: "client_version"` 时，才按严格白名单语法校验 `client_version` 并原样转给已配置的原生目录补缺端点（见〈client_version 查询策略与动态原生补缺〉）。
- 所有上游调用都 `redirect: 'error'`（拒绝跟随重定向），响应体有长度上限；主 upstream、匿名 metadata、supplement 和可选原生目录共用一个请求截止时间（`totalBudgetMs`），每跳同时受自身超时和剩余预算约束，合法配置的较大单项超时也不会让请求越过总预算。
- 配置里的 URL 不得内嵌用户名或密码（`userinfo`），也不得带 `#fragment`；凭据只有调用方 `Bearer` 一个来源。
- 需要同一个 `Bearer` 的补充目录必须与主目录**同源**；匿名元数据允许跨源，因为它不带凭据。

## 配置字段

配置文件的路径由启动参数给出，因此有明确的输入边界：必须是**绝对路径**；解析软链后必须位于默认目录 `/etc/codex-catalog/`，或位于**服务的工作目录**之内（工作目录由启动器决定，不来自请求或参数；工作目录为 `/` 时它不额外放宽任何路径，默认目录照旧可用）；必须是常规文件、不超过 256 KiB，且读取时对最后一段使用 `O_NOFOLLOW`，防止检查后把文件换成软链。越界、相对路径、目录或超限都在启动时以退出码 2 拒绝。

完整样例见 [`catalog.example.json`](catalog.example.json)。样例里的 `baseCatalog` 路径只作示意，启动前要换成目标机器上真实存在的官方 `models.json`，或删掉该字段。未知字段一律在启动时拒绝（退出码 2），不会悄悄忽略，以免拼写错误看起来「生效」。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `listen.host` | 否 | 回环地址，默认 `127.0.0.1`；非回环会被拒绝 |
| `listen.port` | 否 | 默认 `18923`；`0` 表示由系统分配（仅测试用） |
| `baseCatalog` | 否 | 上游 Codex `models.json` 的路径，作为官方模板来源 |
| `limits.*` | 否 | 各超时与长度上限，见下表 |
| `routes.<path>` | 是 | 路由键就是客户端请求路径，必须精确匹配且以 `/` 开头；含 `?` 或 `#` 的路由键启动即拒绝 |
| `routes.<path>.gatewayLabel` | 是 | 出现在未知模型的描述里，例如 `Listed by the <label> gateway.` |
| `routes.<path>.upstream` | 是 | 主目录固定 URL；`https`，或指向回环 `127.0.0.1`/`[::1]` 的 `http` |
| `routes.<path>.inheritBaseTiers` | 否 | 默认 `false`：不从 `baseCatalog` 继承 `service_tiers` 等速度字段；对同系列借用也控制是否借用 Fast 速度档 |
| `routes.<path>.inheritLowerFamilyTemplates` | 否 | 默认 `false`：匹配不到同名模板时，只借用同系列严格较低版本模板的思考档及其默认值和允许的 Fast 选项，见〈同系列较低版本临时继承〉 |
| `routes.<path>.speedTierFilter` | 否 | 按路由筛选模板继承来的速度档，见〈逐路由速度筛选〉 |
| `routes.<path>.nativeCatalog.url` | 否 | 可选原生目录 URL；须与 `upstream` 同源，只按 slug 补缺思考档，见〈按路由补缺原生思考档〉 |
| `routes.<path>.queryMode` | 否 | `ignore`（默认，忽略调用方查询）或 `client_version`（严格校验查询串） |
| `routes.<path>.nativeCatalog.clientVersionFromQuery` | 否 | 默认 `false`（URL 固定一个合法 `client_version`）；为 `true` 时 URL 不得自带查询串，且要求 `queryMode: "client_version"`（调用方带合法版本时转给原生补缺端点） |
| `routes.<path>.modelRules` | 否 | 按 `pattern`/`flags` 匹配模型 ID 的参数化覆盖规则数组，见〈模型规则与家族别名〉 |
| `routes.<path>.equivalenceMode` | 否 | 默认 `false` 保持通用契约；设为 `true` 时按〈等价模式〉对齐先截断后过滤、原生补缺与家族借用语义，并切换该路刷新模板形状 |
| `routes.<path>.manualSpeedTiersReplace` | 否 | 默认 `false`；为 `true` 时手动 `serviceTiers` 覆盖先清空全部三个速度字段再设置（用于 CCH 手动目标等价） |
| `routes.<path>.nativeCatalog.timeoutMs` | 否 | 覆盖 `limits.nativeCatalogTimeoutMs` |
| `routes.<path>.modelFilter.excludeClaude` | 否 | 默认 `false`；设为 `true` 时过滤 IDs 中 Claude 家族的模型（含带命名空间前缀的 ID） |
| `routes.<path>.modelFilter.excludeEmbedding` | 否 | 默认 `false`；设为 `true` 时过滤 embedding 模型 |
| `routes.<path>.metadata.url` | 否 | 匿名公共元数据 URL，只补充数值，不增删模型 |
| `routes.<path>.metadata.timeoutMs` | 否 | 覆盖 `limits.metadataTimeoutMs` |
| `routes.<path>.supplement.url` | 否 | 补充目录**完整** URL（含固定 query）；须与 `upstream` 同源 |
| `routes.<path>.supplement.allowIds` | 是 | 允许从补充目录追加的精确 ID 白名单，非空 |
| `routes.<path>.supplement.modelDescriptions` | 否 | 为补充模型给出明确描述 |
| `routes.<path>.supplement.timeoutMs` | 否 | 覆盖 `limits.supplementTimeoutMs` |
| `routes.<path>.models.<id>.*` | 否 | 按模型覆盖，见〈模型元数据与档位〉；显式覆盖优先于模板继承、同系列借用和路由速度筛选 |
| `codexRefresh` | 否 | 可选的可信本地 Codex CLI 模板刷新，见〈刷新内置模板〉 |
| `codexRefresh.enabled` | 否 | 默认 `false`（缺省或 `false` 均不开启）；只有显式 `true` 才启动本地 CLI 刷新 |
| `codexRefresh.cli` | 是（启用时） | 受信 Codex CLI 的**绝对路径**；必须与安装副本 `deployment-policy.mjs` 的 `TRUSTED_CODEX_CLIS` 某一项逐字符相同，真正 spawn 只用清单项自身的字面量 |
| `codexRefresh.timeoutMs` | 否 | 单次提取超时，只能取显式常量 `150`（快速测试/低延迟场景）或 `3000`（默认）；其他值启动即拒绝，计时器只使用这两个有限常量 |
| `codexRefresh.maxBytes` | 否 | 单次提取 stdout 上限（字节），默认 `4194304`（4 MiB），允许范围 `256`–`4194304` |
| `codexRefresh.retryIntervalMs` | 否 | 同一安装提取失败后的重试间隔，默认 `30000`，允许范围 `10`–`86400000` 毫秒 |

`limits` 默认值：`upstreamTimeoutMs` 4000、`metadataTimeoutMs` 1200、`supplementTimeoutMs` 2500、`nativeCatalogTimeoutMs` 2500、`totalBudgetMs` 4500、`maxBodyBytes` 524288、`maxMetadataBytes` 131072、`maxModels` 200。

Codex 用 5 秒预算刷新目录，所以主请求超时取 4 秒，`totalBudgetMs` 封顶 4.5 秒。补充与元数据请求与主请求**并行**发出，不累加延迟；超出预算即放弃该跳，主列表照常返回，metadata 缺席时按无 vendor metadata 降级。主请求自身失败时不再等待这两个可选跳。

固定 query 必须写在 `supplement.url` 里，例如 `https://gateway.example.invalid/v1/models?api_type=openai`。服务不会自己拼接 `?`；单独写 `supplement.query` 会启动失败，以免出现「URL 已带 query 再拼一次」的歧义。原生目录同理：默认固定模式下，`client_version` 只能作为 `nativeCatalog.url` 中唯一且固定的一项查询参数，调用方请求里的 `client_version` 或其他参数绝不参与拼接，也不会透传；只有显式开启 `queryMode: "client_version"` 与 `nativeCatalog.clientVersionFromQuery: true` 的动态模式，才把严格白名单校验后的单个调用方 `client_version` 交给原生补缺端点（见〈client_version 查询策略与动态原生补缺〉）。

## 模型元数据与档位

每条路由可对单个模型覆盖以下字段：

| 字段 | 说明 |
| --- | --- |
| `description` | 模型描述 |
| `reasoningLevels` | `supported_reasoning_levels`，数组，每项 `{effort, description}` |
| `defaultReasoningLevel` | `default_reasoning_level` |
| `serviceTiers` | `service_tiers`，数组，每项 `{id, name, description}` |
| `additionalSpeedTiers` | `additional_speed_tiers`，字符串数组 |
| `defaultServiceTier` | `default_service_tier` |

`service_tiers` 每个字段在 Codex 侧都是字符串类型（`id`/`name`/`description`）；通用模式下配置与 `baseCatalog` 模板里省略的 `description` 归一为 `""`，响应不会出现缺失的 `description`。等价模式保留模板原有字段形状（模板缺少 `description` 时响应也缺少该字段，不补空串），但仍剔除非法结构（见〈等价模式〉）。

速度档位是**按路由、按模型**声明的，不做跨网关继承：

- 有上游证据时显式写 `serviceTiers`（例：`priority`「Fast」、`ultrafast`「Ultrafast」）；
- 没有证据就什么都不写，该路由不会因此继承别的路由的档位；
- `inheritBaseTiers` 只在希望沿用 `baseCatalog` 中同一模型的速度字段时设为 `true`。

即使档位相同，各路由也须独立声明，不能借 `inheritBaseTiers` 或共享常量跨网关复用。见[样例](catalog.example.json)两条路由的 `models`：两款 GPT 都逐路由声明 Fast/Ultrafast，`/beta/v1/models` 禁用档位继承；`deepseek-flash` 也逐路由声明思考档位和默认值。网关实际支持须另测。

`gpt-6.2-sol` 与 `gpt-6.3-astra` 的六档推理（`low/medium/high/xhigh/max/ultra`，默认 `low`）不写在样例里，而是从 `baseCatalog` 模板继承。这只在 `baseCatalog` 确实指向含这两个型号的官方 `models.json` 时成立：模板缺失时它们会退化成无推理档的最小条目，认不出既有能力。样例的 `baseCatalog` 路径只是占位，部署时须换成真实文件。

若提供 `baseCatalog`，未覆盖的字段沿用上游模板里的官方能力（例如 `context_window`、`input_modalities`）。未知模型只输出最小的结构必填项，不推断上下文窗口或提示词正文。

## 可选能力：模板刷新、同系列借用与逐路由速度筛选

以下三项均默认关闭。启用后，模板只能补充能力，不改变鉴权、模型顺序或可见范围。刷新校验按路由组合分三种契约（纯通用、纯等价、混合），具体接受、拒绝与回退见〈刷新内置模板〉及〈等价模式〉；任一失败均整批拒绝并保留上一版。

**旧配置升级注意事项**。即使三项都关闭，显式配置的 `reasoningLevels` 或 `serviceTiers` 如果排除了模板默认项，新版也会清除继承来的对应默认值。例如 `serviceTiers: []` 会移除继承的 `priority` 默认速度。手动指定的 `defaultReasoningLevel` 和 `defaultServiceTier` 仍优先。升级前请核对这些默认值。

### 刷新内置模板

可信来源是**安装副本同目录的静态策略模块** `deployment-policy.mjs`：它导出冻结的 `TRUSTED_CODEX_CLIS`（可信 Codex CLI 绝对路径白名单）与 `TRUSTED_CLAUDE_SYNC_URLS`（文件式同步 `claude-models-sync.mjs` 的可信 HTTPS 端点白名单；daemon RPC 同步不使用该清单），默认均为空数组、对应功能默认禁用。部署时由操作者在安装副本中编辑该文件，写入真实可信的字面量；该文件与代码同属部署者、权限相同（服务运行用户不应可写）。它不从环境变量、运行时配置或任何动态来源读取清单。服务启用刷新时用 `for...of` 逐个比对配置里的 `codexRefresh.cli` 与白名单项：空清单启动失败（退出码 2，提示 `deployment-policy.mjs` 无条目），配置不是绝对路径或不与任何条目完全相同也启动失败；命中的是白名单项自身的字面量，真正 `spawn` 只用该字面量，绝不把配置值传入路径或 `spawn`。测试在独占临时目录复制服务和配套模块，并生成写死合成路径/URL 的测试静态策略模块，不使用生产路径或环境变量。

在顶层配置 `codexRefresh` 并设置 `enabled: true` 后，服务在启动时以及每个带有效 `Bearer` 的目录请求前检查受信 CLI 解析后的真实路径与包版本（从 CLI 解析路径向上查找最近的 `package.json`）：

- 路径、包版本、文件修改时间和大小均未变化时复用内存缓存；
- 变化时调用该 CLI 执行 `debug models --bundled`；并发目录请求共用同一次进行中的提取，不会重复拉起子进程；
- 子进程不经过 Shell，直接以最小白名单环境启动（无继承的网关凭据；`PATH` 含运行本服务的 Node 目录，使 `#!/usr/bin/env node` 的受信 CLI 在最小环境中也能定位 `node`），stdout 按字节收齐后再统一解码为 UTF-8。POSIX 上子进程作为独立进程组启动；超时、输出超限或启动失败时向整个进程组发 `SIGKILL`，连同 `#!/usr/bin/env node` 包装脚本和它派生的辅助子进程一起清理（正常 `close` 后不会再次对已退出 PID 发信号，避免 PID 回收误杀）；`timeoutMs` 只映射到显式有限常量 `150`/`3000`，`maxBytes` 限制在 `256`–`4 MiB`，`retryIntervalMs` 限制在 `10 ms`–`24 h`；
- 单次提取受自己的 `timeoutMs` 与 `maxBytes` 约束：超时、超限、非零退出、非法 JSON、缺 `models`、条目结构或速度字段不合法时保留上次有效模板和静态 `baseCatalog`，返回 200 且不附带错误字段。刷新契约按路由组合分三种（下表；行数边界分别为纯通用 1–5000、纯等价 1–2000、混合按交集 1–2000），任一失败都整批拒绝、保留上一份有效模板（无上版时回退静态 `baseCatalog`），不会只丢弃坏条目。
- 请求计时在检查本地 CLI 安装之前开始，共用同一个 `totalBudgetMs` 截止时间；某个目录请求耗尽预算只停止等待，不会取消其他请求共用的在途提取，该提取继续在自己的 `timeoutMs` 内完成或被清理，后续请求可看到结果；
- 输出通过严格校验后才原子替换内存模板表。刷新出的同名条目优先于 `baseCatalog`；刷新表缺项时仍回退静态基线；
- 同一安装失败后间隔 `retryIntervalMs` 再试；升级后安装签名变化不受旧安装退避影响。成功签名只记录实际生成当前模板的安装，升级后的新安装首次失败会保留旧模板并在下次请求重试，不会因为旧模板仍在而被误判为已成功；
- 若提取期间 CLI 安装再次变化，在途结果被丢弃并重新提取。

刷新契约逐项对照（`接受`/`拒绝`均为整批；`回退`指拒绝后沿用上一份好模板，无则用静态 `baseCatalog`；混合批次先按等价契约 1–2000 条与字段形状校验，再按通用契约交集校验，因此通用归一化仍作用于混合路由中的通用路由）：

| 刷新批次内容 | 纯通用（仅 `equivalenceMode: false`） | 纯等价（全部 `equivalenceMode: true`） | 混合（两种路由并存） |
| --- | --- | --- | --- |
| `display_name: ""`（空串或仅空白） | 拒绝 | 接受（仅检查为字符串） | 拒绝（交集） |
| `display_name: null` 或非字符串 | 拒绝 | 拒绝 | 拒绝 |
| 速度 `service_tiers` 项的 `id: ""` / `name: ""`（或仅空白） | 拒绝 | 接受（只检查为字符串） | 拒绝（交集） |
| 速度 `service_tiers: null` / `additional_speed_tiers: null` | 接受（`null` 字段移除） | 拒绝（存在时必须为数组） | 拒绝（交集） |
| 未知思考档 `effort`（不在 `none/minimal/low/medium/high/xhigh/max/ultra/persistent`）或重复 `effort` | 拒绝 | 接受（仅检查非空字符串，不判白名单、不查重） | 拒绝（交集） |
| 空 `effort: ""` | 拒绝 | 拒绝（非空字符串要求） | 拒绝（交集） |
| 仅空白 `effort`（如 `"   "`） | 拒绝（不在白名单） | 接受（非空字符串，不判白名单） | 拒绝（交集） |
| 非法默认思考档（如 `default_reasoning_level: "max"` 但不在 `supported_reasoning_levels` 中） | 拒绝 | 接受（仅检查为字符串或 `null`） | 拒绝（交集） |
| `description: null`、`default_reasoning_level: null` | 接受（字段移除） | 接受（原样保留 `null` 形状） | 接受；通用路由输出移除该字段，等价路由保留 `null` |
| 思考档缺 `description` | 接受（补为 `""`） | 接受（保留缺失形状） | 接受；通用路由补 `""`，等价路由保留缺失 |
| 行数 | 1–5000 | 1–2000 | 1–2000 |
| 同数值版本遍历（如 `6.2` 与 `6.2.0`） | 静态基线优先 | 刷新表优先（再由静态基线补缺） | 各路由按其模式 |

新模板也可匹配静态基线之外的模型，但模板本身不会向菜单添加 ID。服务从本地安装读取包版本。请将 CLI 路径和静态基线固定在受信目录，确保调用方无法修改。

本节描述通用模式契约；`equivalenceMode: true` 下刷新批次校验与同版本不同写法（如 `6.2` 与 `6.2.0`）的优先遍历顺序不同，见〈等价模式〉。

### 同系列较低版本临时继承

路由设置 `inheritLowerFamilyTemplates: true` 后，若主列表中的模型 ID 精确匹配 `gpt-<点分数字版本>-<系列>`、且当前模板表（刷新后或静态 `baseCatalog`）没有它的同名精确模板，就临时借用同一系列（系列名精确相同）中**严格低于**目标版本的最高版本模板。版本逐段按数字比较，缺位补零（如 6.9 < 6.10 < 6.11）。没有严格较低的同系列版本时不借用，保持最小描述；同名模板出现后立即停止借用。

借用只复制以下内容，目标 `slug` 保持不变：

- `supported_reasoning_levels` 与对应的 `default_reasoning_level`；
- 当路由还开启 `inheritBaseTiers: true` 时，`service_tiers` 中名称精确为 `Fast` 且 ID 为 `fast` 或 `priority` 的项（大小写敏感；不借 Ultrafast、Flex 或其他 ID/名称），以及 `additional_speed_tiers` 中精确为 `Fast` 的项；
- 不复制上下文窗口、`base_instructions`、工具、图片能力、`default_service_tier` 或任何其他字段。

模板赋值先完成，随后应用路由速度筛选，再应用路由 `models.<id>` 的显式声明；显式声明永远优先（包括显式空档位数组与显式默认档）。无论继承来自同系列借用还是同系列精确模板，显式给出 `reasoningLevels` 时都会检查继承来的默认档：若同时未给出 `defaultReasoningLevel` 且显式档位不包含该默认档，则移除它；显式给出的 `defaultReasoningLevel` 始终保留。显式给出 `serviceTiers` 时同样检查继承来的 `default_service_tier`，不在显式档位列表中则移除；显式给出的 `defaultServiceTier` 始终保留。已有继承档位的模型不会再被原生目录补缺覆盖。借用的档位仍需在目标网关实测确认；`nativeCatalog` 的精确补缺只在没有借用档位时才填补空档。

### 逐路由速度筛选

路由设置 `speedTierFilter` 后，只对模板继承（`inheritBaseTiers` 或同系列借用）得到的速度字段做筛选：

| 字段 | 说明 |
| --- | --- |
| `allowServiceTierIds` | 字符串数组；只保留 `id` 在此列表中的 `service_tiers` |
| `allowServiceTierNames` | 字符串数组；只保留 `name` 在此列表中的 `service_tiers` |
| `allowAdditionalSpeedTiers` | 字符串数组；只保留此列表中的 `additional_speed_tiers` |
| `dropDefaultServiceTier` | 默认 `false`；设为 `true` 时移除模板/借用的 `default_service_tier`，让 Normal 成为隐式默认 |

两个 `service_tiers` 白名单同时满足才保留；未写的白名单字段不限制该维度。默认速度档对应的 tier 被筛掉时，`default_service_tier` 自动移除。筛选先于显式模型声明，因此 `routes.<path>.models.<id>` 中手动写出的 `serviceTiers`、`additionalSpeedTiers`、`defaultServiceTier` 原样生效，可用于已验证的个别模型例外。

每条路由独立配置 `inheritBaseTiers`、`inheritLowerFamilyTemplates` 与 `speedTierFilter`。未配置筛选器时不额外过滤，显式覆盖仍会清除失效的继承默认值。

### 迁移核对

旧配置可以继续使用。请先按上文核对默认档位，再按下表启用所需能力。

| 场景 | 通用版配置 |
| --- | --- |
| Codex 升级后重载内置模板 | 在安装副本 `deployment-policy.mjs` 的 `TRUSTED_CODEX_CLIS` 中加入 `<可信 CLI 绝对路径>`；配置 `codexRefresh: { enabled: true, cli: <同一绝对路径> }` |
| 网关先上架新版本 GPT | 路由 `inheritLowerFamilyTemplates: true`（速度还需 `inheritBaseTiers: true`） |
| 按路由筛选模板速度档 | 路由 `inheritBaseTiers: true` + `speedTierFilter` |
| 个别模型手动例外 | `routes.<path>.models.<id>` 显式声明，始终优先 |

迁移前记录每条路由的模型顺序、思考档和默认值、两种速度字段及默认速度。用同一个模型分别测试多条路由，再测试无同名模板、同系列借用、手动例外和上游撤销档位。分别核对目录返回值与 Paseo 选中值（客户端偏好可能改变界面默认项）。无法复现原有策略时保留原服务，按下文回滚步骤恢复接入。

## client_version 查询策略与动态原生补缺

默认 `queryMode: "ignore"` 保持原有行为：调用方带任何查询串都忽略，`nativeCatalog.url` 使用配置里固定的唯一 `client_version`。

设置 `queryMode: "client_version"` 后，在进入鉴权、上游与元数据请求**之前**先做严格查询校验：

- 允许的查询串只有空串、裸 `?`，或唯一一个 `client_version=<值>`（值匹配 `^[A-Za-z0-9._-]{1,32}$`，URL 总长不超过 256）。其余任何键、重复 `client_version`、空值、非法字符或超长值一律返回 `404 {"error":"not_found"}`，零出站请求；合法查询下非 GET 仍返回 405。
- `queryMode` 开启后，`client_version` 仍会原样保留在原生补缺请求上；开启 `nativeCatalog.clientVersionFromQuery: true` 时，仅当调用方带合法 `client_version` 才发起原生补缺请求（原生 URL 查询值由服务端用已校验值设置，不做字符串拼接），调用方未带 `client_version` 时跳过原生补缺、直接返回非补缺结果。未开启 `clientVersionFromQuery` 时原生请求仍用配置固定的 `client_version`。

## 模型规则与家族别名

`modelRules` 按数组顺序取**第一条**匹配（`pattern` 必须 `^...$` 锚定、长度 2–256，可选 `flags: "i"`），`models.<slug>` 精确覆盖优先于 `modelRules`。每条规则支持的覆盖字段与 `models.<slug>` 相同：`description`、`reasoningLevels`、`defaultReasoningLevel`、`serviceTiers`、`additionalSpeedTiers`、`defaultServiceTier`。显式 `reasoningLevels` 替换原档位列表；若未给 `defaultReasoningLevel` 且继承来的默认值不在新列表内，会删除该无效默认值，绝不猜测默认值。规则默认不会串到不同的精确列表：当精确覆盖提供了 `reasoningLevels`（或 `serviceTiers`）但未显式给出 `defaultReasoningLevel`（或 `defaultServiceTier`）时，先丢弃规则里的对应默认值，再按档位有效性清理；若精确覆盖在同一处显式写出了 `defaultReasoningLevel`，仍按既有「显式默认优先」契约保留。

DeepSeek Flash 家族（含带厂商前缀、版本号及日期后缀的别名）可用一条通用规则统一声明思考档（规则中的档位与默认值只是示例，按上游实际能力调整）：

```json
{
  "pattern": "^(?:[a-z0-9_.-]+/)*deepseek-(?:v\\d+(?:\\.\\d+)*-)?flash(?:-(?:\\d{4}|\\d{8}|\\d{4}-\\d{2}-\\d{2}))?$",
  "flags": "i",
  "reasoningLevels": [
    { "effort": "none", "description": "No extra reasoning; fastest responses" },
    { "effort": "low", "description": "Fast responses with lighter reasoning" },
    { "effort": "high", "description": "Greater reasoning depth for complex problems" },
    { "effort": "max", "description": "Maximum reasoning depth for the hardest problems" }
  ],
  "defaultReasoningLevel": "none"
}
```

完整双网关配置样例（含两路 `queryMode`、主路动态原生补缺、两路不同 `speedTierFilter`、Flash 别名与 GPT 显式速度档覆盖）见 [`catalog.dual-gateway.example.json`](catalog.dual-gateway.example.json)。`gatewayLabel`、`metadata`、`codexRefresh.enabled` 都按目标环境自行配置；样例保持 `codexRefresh.enabled: false` 安全默认，启用模板刷新前仍须先在 `deployment-policy.mjs` 的静态信任清单登记 CLI 字面量。

原生补缺得到的思考档按模式投影：通用模式保留上游描述（为空时回退 effort）、修剪 effort，并透传上游声明的 `supported_reasoning_levels` 与合法 `default_reasoning_level`（上游给五档就输出五档，默认 `max` 就输出 `max`、默认 `high` 就输出 `high`，缺失或非法默认不输出该字段）；等价模式下 effort 不修剪、描述统一为 effort，同名多条取最后一条有效项（见〈等价模式〉）。客户端（如 Paseo provider Profile 的 `thinkingOption: "high"`）的偏好是客户端选择，不会也不应被目录服务改写成上游默认。

## 等价模式（`equivalenceMode` 与 `manualSpeedTiersReplace`）

通用模式（默认，`equivalenceMode` 缺省或为 `false`）的所有契约保持不变。样例 [`catalog.dual-gateway.example.json`](catalog.dual-gateway.example.json) 两条路由显式开启 `equivalenceMode: true`，次路由 `/cch/v1/models` 另开启 `manualSpeedTiersReplace: true`。等价模式是有明确边界的选择性对齐，**并非逐字节等价**：通用模式仍保留缺失或 `null` 的思考档 `description` 归一为 `""`、`service_tiers: null` 刷新兼容与最多 5000 条刷新等既有契约。含等价路由的混合批次按两者更严格的交集校验（1–2000 条），但通用归一化不会被丢弃：`description: null`、`default_reasoning_level: null` 与缺 `description` 的思考档在混合批次的通用路由上仍分别按通用契约移除字段和补 `""`，同一批在等价路由上保留原形；三种契约的完整接受/拒绝/回退对照见〈刷新内置模板〉表格。差异与契约如下：

1. **过滤与数量边界**：先对有效、去重的上游 ID 截取前 `limits.maxModels` 个，再应用 `excludeClaude`/`excludeEmbedding`；若过滤后为空则返回 `502 {"error":"upstream_no_codex_models"}`。通用模式仍是先过滤再按 `maxModels` 截断。
2. **原生思考档补缺**：
   - 同 slug 多条有效条目时取**最后一条有效条目**（通用模式取第一条）；
   - `effort` 原样校验、**不修剪首尾空白**（如 `" high "` 判为非法跳过），输出项的 `description` 统一为 `effort` 本身（通用模式保留上游描述并修剪 effort）；
   - 模型原本思考档为空时，合法的 `native.default_reasoning_level` 会覆盖模板残留的旧默认值；显式配置的 `models.<id>.defaultReasoningLevel` 始终优先。通用模式同样保留模板原有默认值不被原生默认覆盖，只在其缺失（包括刷新模板的 `default_reasoning_level: null` 已按通用契约移除）时接受原生合法默认；
   - **数量边界**：等价模式不额外设 2000 条原生模型条数上限，但仍严格受原有安全字节上限 `limits.maxBodyBytes`（默认 512 KiB）与共享总时限 `totalBudgetMs`/每跳超时约束，超限或超时仍整体降级为不补缺；通用模式保留 2000 条上限。
3. **家族借用与速度筛选**：
   - 仅匹配 `^gpt-(\d+(?:\.\d+)*)-([a-z][a-z0-9]*)$`（小写字母开头的纯字母数字系列，连字符、点号或大写系列不借用）；通用模式仍用较宽的系列正则；
   - 借用时 Fast 判断大小写不敏感：`id` 匹配 `^(fast|priority)$`（不区分大小写）且 `name` 匹配 `^fast$`（不区分大小写）；`speedTierFilter` 的白名单值在等价模式下也不区分大小写（保留原字符串大小写输出）；
   - 显式白名单过滤把 `service_tiers` 或 `additional_speed_tiers` 筛空时**删除该字段**（字段不存在，而非输出 `[]`）；仅开启 `dropDefaultServiceTier` 的主网关没有白名单过滤，模板原有的空数组字段仍保留；`default_service_tier` 由 `dropDefaultServiceTier` 去除。等价模式借用不会合成空数组字段。
   - **刷新契约**：纯等价与混合批次要求 1–2000 条，速度字段存在时必须为数组（`service_tiers: null` 等整批拒绝并保留上一份好模板），并保留模板原字段形状（模板缺少 `description` 时响应不补空串）；通用模式接受 1–5000 条并兼容 `null` 字段，混合批次的通用路由仍执行通用归一化（`description: null`、`default_reasoning_level: null` 移除，缺思考档 `description` 补 `""`）。逐项对照见〈刷新内置模板〉的契约表。
   - **刷新遍历优先级**：借用同数值版本但写法不同（如 `6.2` 与 `6.2.0`）的模板时，等价模式先遍历刷新表、再由静态 `baseCatalog` 补缺，因此由刷新表条目决定档位；通用模式先遍历静态基线。
4. **手动速度档替换**：`manualSpeedTiersReplace: true`（次网关样例）时，显式手动 `serviceTiers` 先删除继承来的 `service_tiers`、`additional_speed_tiers` 和 `default_service_tier` 再设置手动档（等价参考实现的 `withoutTiers`）；主网关不开启该项，手动 `serviceTiers` 只替换 `service_tiers`、保留模板 `additional_speed_tiers`（等价参考实现的 `withUserTiers`）。原生补缺后的模型若已有显式/模板档位不被覆盖的逻辑仅在非等价分支注释中描述——两种模式下原生补缺都只作用于空档位模型，优先级规则如上所述。

## 补充目录

补充请求与主请求共用调用方的 `Bearer`，因此 `supplement.url` 必须与 `upstream` 同源。只追加 `supplement.allowIds` 中精确匹配的 ID，配置见 [catalog.example.json](catalog.example.json)。

上游返回的其他 ID 一律丢弃，已在主列表中的不重复追加。补充请求的 500、解析失败、重定向、超时都只让补充项缺席，主列表与状态码不受影响；主请求自身的错误语义（401/403 透传，其余 502）保持不变。

匿名 `metadata` 与补充目录不同：它不带凭据，可跨源，只用于给主列表已有 ID 补充厂商数值。

## 按路由补缺原生思考档

> 本节描述固定 `client_version` 模式（`clientVersionFromQuery` 默认 `false`）；动态模式见上文。

某些网关的主目录只返回模型 ID，思考档要另查带版本号的**原生目录**（`models[].slug` 与 `supported_reasoning_levels`）。在路由里配置 `nativeCatalog` 即可在主请求**并行**补查，默认关闭：

- 仅在配置后发出该请求；与主目录同源、复用调用方的 `Bearer`、`redirect: 'error'`、受 `maxBodyBytes` 与共享 `totalBudgetMs` 约束；响应体或状态异常只让该跳缺席，主列表与状态码不变。
- 主列表 `data[].id` 决定原始顺序和可见范围，`supplement` 仍可按白名单追加。原生目录只能按 `slug` **精确匹配**主列表已有 ID 来补缺，不新增模型、不改变顺序、不影响 supplement 与速度档位。
- 只补缺：仅当该模型在路由配置中没有显式 `reasoningLevels`，模板也没有任何思考档时，才写入原生目录提供的 `supported_reasoning_levels`（每项 `{effort, description}`）；默认档仅在原生目录给出**合法** `default_reasoning_level`（属于该模型档位之一）且没有显式 `defaultReasoningLevel` 时才写入。缺失或非法值一律不推断、不硬编码。已有档位的模型，其档位与默认值都保持不动。
- 仅主列表中已有的 ID 会被补缺；只因 `supplement.allowIds` 追加的 ID 不会被补。
- 原生目录中不合法的 effort（白名单 `none/minimal/low/medium/high/xhigh/max/ultra/persistent`）、重复项、非对象项会被丢弃；非法 `default_reasoning_level` 被忽略。

Kimi 的 `low/medium/high/xhigh/max` 五档和默认 `max` 是上游原生目录正确返回时的实测结果，服务不按模型名推断或补写：若上游省略或写错默认档，响应中就不会出现 `default_reasoning_level`。DeepSeek Flash 继续使用路由 `models` 中逐路由声明的四档模板，不因开启原生目录而改变。GPT 能力只按确切证据（模板或路由显式声明），不跨版本猜测继承。

## 可选模型过滤

默认不过滤，保持与旧版一致。需要隐藏 Claude 或 embedding 模型时，按路由设置 `modelFilter.excludeClaude` 或 `modelFilter.excludeEmbedding`：

- 匹配 `(^|[/.:_-])claude([/.:_-]|$)` 与 `(^|[/.:_-])embeddings?([/.:_-]|$)`，同时覆盖 `vendor/claude-x`、`text-embedding-3-small` 这类带前缀的 ID；
- 通用模式下过滤在 `maxModels` 截断**之前**执行，被排除的条目不会占用可见配额；等价模式先截取前 `maxModels` 再过滤（见〈等价模式〉）。主列表与 supplement 的过滤规则一致；
- 仅当过滤开关启用且主列表过滤后为空时，返回 `502 {"error":"upstream_no_codex_models"}`（fail closed，避免误配把全部模型隐藏后仍发布空目录）；过滤关闭时的空列表仍按原行为返回 200 空目录。
- 只影响目录可见性，不改变鉴权、上游请求或任何模型能力字段。

## Claude 模型目录同步

同目录提供三个边界不同、互不替代的 Claude 模型工具。离线预览与文件同步不使用网关凭据，远端拉取仍需安装副本静态策略模块 `deployment-policy.mjs` 的受信端点白名单；daemon RPC 同步则从指定环境变量（经白名单包装器）读取 Bearer，来源为配置内固定 HTTPS origin 或 `baseUrlEnv` 加可选 `originSha256`，不使用该白名单。

- `claude-models-preview.mjs`：只读离线预览。读取操作者提供的本地配置快照与 Anthropic 风格 `/v1/models` 响应快照，严格校验后输出合并计划 JSON，不访问网络、不写任何文件。
- `claude-models-sync.mjs`：可定时调用的完整单次流程。一次调用完成读取同步配置、拉取（或读取离线快照）、计算合并、预览或原子写入。默认只预览，只有显式 `--apply` 才写目标配置；`--restore` 用备份恢复。**不支持也不提供删除旧模型的能力**（没有 `--prune` 之类的开关），已有模型行始终保留。

### 离线预览

```json
{"agents":{"providers":{"claude-cchp":{"extends":"claude","models":[{"id":"claude-example","isDefault":true}]}}}}
```

```json
{"has_more":false,"data":[{"id":"claude-example"},{"id":"claude-new"}]}
```

```sh
node platforms/paseo/codex-catalog/claude-models-preview.mjs \
  --config config.snapshot.json --upstream models.snapshot.json --provider claude-cchp
```

配置快照同时接受 Paseo 真实的 `agents.providers` 布局（含 `config.agents.providers` 包装）以及旧快照的 `config.providers`/`providers` 形状。上游响应必须显式 `has_more: false`，非空、不超过 200 行、每行结构严格；任一不满足即整体拒绝（退出码 1），旧列表不被修改。只保留严格 `claude-*` ID。拒绝不完整响应、字段类型异常与提供者形状不符（非 `extends: "claude"`）；`stableModels` 不会把真实的默认项变化当成未变。

注意两种工具的预览语义不同：**旧离线预览**（`claude-models-preview.mjs`）把合并结果投影为 `id`、`label`、`description`、`thinkingOptions`、`isDefault` 并输出完整 `models`，按上游顺序丢弃已下架项，只用于核对计划；**同步工具**（`claude-models-sync.mjs`）的合并保留全部已有行及未知字段，只追加新 ID 的 `{id, label}`，其默认预览只输出不带 `models` 的摘要、不做删除，真正写入时也按此规则追加，二者结果不能互相替代。

### 定时同步与原子写入

同步配置是操作者提供的固定 JSON 文件（见 [`claude-sync.example.json`](claude-sync.example.json)），字段严格：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `target` | 是 | 目标 Paseo 配置 JSON 的**绝对路径** |
| `provider` | 是 | 目标 Claude provider ID（该 provider 必须 `extends: "claude"` 且有合法 `models` 数组） |
| `upstream` | 是 | 固定可信的 **HTTPS** 完整目录端点；必须与安装副本 `deployment-policy.mjs` 的 `TRUSTED_CLAUDE_SYNC_URLS` 某一项逐字符相同，真正 `fetch` 只用清单项自身的字面量。拒绝 `http`、URL userinfo、`#fragment` 以及**任何查询串**（含空 `?`），请求前拒绝且不回显 URL |
| `timeoutMs` | 否 | 拉取超时，默认 `8000`；只能取显式常量 `3000`/`5000`/`8000`/`15000`/`30000`，其他值以 `timeout_invalid` 拒绝 |
| `maxBytes` | 否 | 上游响应体与本地快照的大小上限，默认 `524288`，允许范围 `256`–`4194304`（4 MiB），越界以 `max_bytes_invalid` 拒绝 |
| `backup` | 否 | 备份绝对路径，默认 `<target>.bak`；不得等于 `target`，也不得与 `target`/锁路径互为别名 |

远端拉取只允许使用安装目录 `deployment-policy.mjs` 中 `TRUSTED_CLAUDE_SYNC_URLS` 列出的完整 HTTPS 地址。地址不能含凭据、查询串或片段。`upstream` 必须逐字符匹配。清单为空时返回 `upstream_trust_missing`，未命中时返回 `upstream_not_trusted`。两种情况都不会发送请求或回显端点。请求使用 GET，拒绝重定向，不发送认证头。离线快照与 `--restore` 仍需保留策略文件，但允许清单为空。

同步配置与目标配置都必须是不含凭据的配置：任何层级出现 `api_key`、`token`、`secret`、`password`、`authorization`、`credential`、`private_key` 等字段名（以及 provider `env` 中类似 `*_KEY`/`*_TOKEN` 的键）都会整体拒绝，且不写入、不打印敏感值。**真实模型目录端点通常需要认证**：本工具不接收也不使用认证信息，因此要同步真实目录，应由外部受信组件用其既有授权把目录导出成**不含秘密的本地快照**，再以离线快照输入（`--snapshot`）运行；快照文件与同步配置一样属于受信输入，只放模型 ID/显示名，不放凭据、令牌、私有地址或完整生产配置。`--snapshot` 指定的是一个显式有效文件，可与 `--apply` 一起使用以把离线快照按完整写入流程落地；选项解析严格，`--snapshot` 后紧跟 `--apply` 等选项会被视为缺少文件名（退出码 2），不会被误当成名为 `--apply` 的快照；`--snapshot` 不能与 `--restore` 同用。

一次调用：

```sh
# 预览（默认，零写入；可用 --snapshot 读取离线响应文件，无需在策略里登记端点）
node platforms/paseo/codex-catalog/claude-models-sync.mjs --config sync.json
node platforms/paseo/codex-catalog/claude-models-sync.mjs --config sync.json --snapshot models.snapshot.json
# 显式启用写入（先在安装副本 deployment-policy.mjs 的 TRUSTED_CLAUDE_SYNC_URLS 中登记同一端点；
# 配置的 upstream 必须与该字面量完全相同）
node platforms/paseo/codex-catalog/claude-models-sync.mjs --config sync.json --apply
# 显式离线快照配合写入（先预览确认，再 --apply）
node platforms/paseo/codex-catalog/claude-models-sync.mjs --config sync.json --snapshot models.snapshot.json --apply
# 从备份恢复
node platforms/paseo/codex-catalog/claude-models-sync.mjs --config sync.json --restore
```

计划调用：由 cron、systemd timer 或等价调度器按固定间隔执行同一条命令（例如每 6 小时一次 `--apply`，或先只跑预览核对计划）。一次调用即完成一轮全部步骤，不需要常驻进程。

行为与安全约束（全部离线回归覆盖）：

- **默认预览、摘要输出**：不带 `--apply` 时不创建锁、不写备份、不修改目标，只向 stdout 输出**摘要** JSON（字段限于 `mode`、`action`、`ok`、`provider`、`reason`、计数、`added` 等；已不提供删除功能，`removed` 恒为空），**不回显完整 `models` 列表或未知字段/偏好值**；退出码 0 表示计划成功、1 表示拒绝、2 表示参数错误。
- **保留未知字段与偏好**：目标是完整 JSON 文档时，只替换指定 provider 的 `models` 数组；其余顶层字段（含 `$schema`、`daemon` 等）、其他 provider、`env`、`disallowedTools` 等原样保留。已有模型行按原对象原样保留（含未知字段、`label`/`description`/`thinkingOptions`/`isDefault` 等偏好及原顺序），只在上游出现新 ID 时追加 `{id, label}`，标签取上游 `display_name` 或回退生成。**不默认删除旧模型，也不提供删除开关**；上游目录缺少某个已有 ID 时该行继续保留。
- **完整目录校验**：上游必须显式 `has_more: false`、非空、不超过 200 行且结构严格；不完整、空集、404/5xx、超大响应、非法 JSON、超时、重定向一律拒绝并保持目标不变。
- **路径与别名保护**：`target`、`backup`、`<target>.lock` 任一为软链即拒绝；三者规范化后必须互不相同（包括备份指向锁路径、备份等于目标、已有硬链接共享同一 inode）否则以 `path_alias_forbidden` 拒绝。`--restore` 同样拒绝软链与别名。
- **漂移检测（两次）**：初始读取后、备份前重读目标并比较 SHA-256，被外部改动则 `target_drift` 拒绝且不写备份；写入备份后再重读目标一次，仍有变化同样拒绝（报告 `backupWritten: true`，目标保持外部内容）。写入完成后回读并比对期望字节；如果此时已被其他写者改动，回报 `target_drift` / `targetState: "diverged"` 且**不会覆盖**对方内容。
- **并发锁**：写操作在 `<target>.lock` 上用 `O_CREAT|O_EXCL` 排他创建锁（记录工具标识、PID、目标路径与时间）；并发运行中另一个进程返回 `lock_busy` 且不写目标。**任何已存在的锁一律视为占用**：活进程锁、外来锁、畸形锁和“记录 PID 已不存在”的陈锁都不自动检查、抢占或删除，因此不会出现两个进程同时回收同一陈锁而误删对方新锁的情况。遇到 `lock_busy` 时，部署方应先停止该目标的定时调度，确认没有同步进程在运行，再由操作者手工删除锁文件；恢复后下一次调用即可正常写入。`atomicWrite` 只删除本次调用自己创建的独占临时文件，从不按 `.tmp-` 前缀通配删除其他文件；遗留临时文件不会在后续运行中被自动删除。
- **原子写与恢复**：同目录排他创建临时文件，写入、`fsync`、关闭后 `rename` 覆盖目标，继承原权限；本工具自己的失败会删除该临时文件与锁。替换前把原始字节原样写入备份（默认 `<target>.bak`，`0600`）。`--restore` 在持锁下先确认当前目标可读、结构合法且无凭据，再写回备份，最后**真实回读比对 SHA-256 成功才报告成功**；目标当前不可读（如缺失或软链）直接拒绝，不重建。备份写入失败不修改目标。
- **异常安全与写失败恢复**：写入抛错后，仅当目标当前哈希仍等于本次写入的内容时才回退到原始字节，并在回读确认后报告 `targetState: "restored"`；若目标已是其他写者的内容则报告 `targetState: "diverged"` 且不覆盖；无法读取则报告 `unknown`。进程被杀可能留下锁与它自己的独占临时文件：后续运行遇到遗留锁只返回 `lock_busy`，不自动清理，由操作者确认无进程后手工删除；不按前缀批量清理遗留临时文件（`atomicWrite` 只删除本次调用自己创建的临时文件），遗留物由操作者确认归属后处理。
- **输出大小与回读一致**。最终 UTF-8 内容超过 4 MiB 时，工具返回 `target_too_large` 并释放本次取得的锁，目标和备份保持不变。`--restore` 读取的备份超过 4 MiB 时，在写回前返回 `backup_too_large`。
- **数值保真**：写前扫描目标文本中的 JSON 数字字面量，凡不能经解析再序列化保持原值的（超过安全整数范围的大整数、高位精度小数、溢出为非有限值等）一律以 `target_number_not_lossless` 拒绝且不写任何文件、不回显数值，防止未知字段被重序列化悄悄改写。
- **选项解析**：未知选项、重复选项（如两个 `--apply` 或两个 `--config`）以及把后续选项当作 `--config`/`--snapshot` 值的情况都以退出码 2 拒绝。

**协调限制**：锁是协作式的，只约束本工具对同一 `target` 的并发调用。Paseo daemon、其他编辑器或手写配置不会获取该锁；两次漂移检查能发现绝大多数竞态，而且失败恢复不会覆盖其他写者的字节，但在最后一次比对到 `rename` 之间的窄窗口内无法阻止外部同时写入。**请勿在同步执行期间编辑目标配置**，并在写入后按 Paseo 实际入口重载/回读（本工具不调用 daemon、不重载服务）。若其他自动化也会写同一配置文件，应由部署方串行化或指定单一写者，本工具不提供跨工具锁或合并语义。

### 经 Paseo daemon RPC 的多路精确同步（可选）

仓库另提供 [`claude-daemon-sync.mjs`](claude-daemon-sync.mjs)，与上面的 `claude-models-sync.mjs` 互补、互不改写：

| 维度 | `claude-models-sync.mjs`（既有，保留不动） | `claude-daemon-sync.mjs`（新增） |
| --- | --- | --- |
| 写入通道 | 本地 JSON 文件原子写 | Paseo 官方 client 的 `getDaemonConfig` / `patchDaemonConfig`（owner socket RPC，仅改 `providers.<id>.models`） |
| 删除下架模型 | 永不删除，也不接受删除开关 | 仅在上游**完整响应**（`has_more` 严格等于布尔 `false`、非空、有 Claude 模型）时做精确同步并移除已下架 ID；失败/部分响应/空响应只跳过该 provider、保留旧列表 |
| 默认动作 | 默认预览，`--apply` 才写文件 | 默认预览（`would_update`，零 patch）；显式 `--apply`（或 `runSync({ apply: true })`）才写 |
| 行字段 | 保留本地未知字段 | 保留已有行的 `id`/`label`/`description`/`thinkingOptions`（与上游标签相同时保留本地标签），剔除其他临时字段；`isDefault` 优先保留原默认，其次第一个 Opus，再次首行 |
| 信任来源 | `deployment-policy.mjs` 静态 URL 白名单 | 配置文件内固定 HTTPS origin 或 `baseUrlEnv`（仅 origin，不含 path/query/userinfo）+ 可选 `originSha256` 固定摘要；两路解析后 origin 相同视为 `provider_origin_collision` 全部拒取 |

生命周期与失败保护（全部有离线测试）：

1. 配置加载：`--config` 或环境变量 `CLAUDE_DAEMON_SYNC_CONFIG` 指定绝对路径（`O_NOFOLLOW`、≤64 KiB、严格键白名单；未知字段/相对路径/非法 env 名/重复 provider/非枚举超时 `fetchTimeoutMs`（只允许 3000/5000/8000/15000，默认 8000）一律退出码 2 报 `config_invalid`，不回显配置内容）。配置校验幂等：`loadSyncConfig` 的输出再传给 `validateSyncConfig`/`runSync` 不会二次失败。凭据只从环境变量名（`apiKeyEnv`）读取，禁止出现在配置值或 argv。
2. 受保护路径与互斥锁（内核 `flock` 方案，替代按文件年龄 unlink/rename 的旧回收逻辑）：
   - `lockFile` 必须与 `pidFile`、`clientModule` 以及（经 `loadSyncConfig`/`runCli` 加载时的）配置文件本身路径不同，且不得通过 `..` 规范化、软链 realpath 或已存在文件的 inode/硬链接指向这些文件；已存在的 `lockFile` 本身不能是软链/非普通文件（`O_NOFOLLOW` 打开并核对 `fstat` 为普通文件）。程序接口 `runSync` 同样执行上述检查，预览不会删改这些文件。
   - **跨进程互斥由内核 `flock(LOCK_EX|LOCK_NB)` 保证**：Node 自己打开并持有 `lockFile` 的 fd（0600、`O_RDWR|O_CREAT|O_NOFOLLOW`），通过 `spawnSync('/usr/bin/python3', ['-I', '-B', '-c', ...])` 把该 fd 继承为子进程 fd 3，短命 Python 标准库助手只做 `os.fstat(3)` 核对 `dev`/`ino` 后调用 `fcntl.flock(3, LOCK_EX|LOCK_NB)`，**不调用 `LOCK_UN`、不写文件即退出**。Linux `flock` 绑定在共享的 open file description 上，Python 助手退出后锁仍由 Node 持有的打开 fd 保持。
   - **不存在「检查 inode → 替换锁文件」竞态**：`lockFile` 一经创建**永不截断、永不写内容、永不 rename、永不按路径 unlink**。所有竞争者都在同一个持久 inode 上由内核仲裁；后到者（即使看到很旧的 mtime）一律得到 `locked` 跳过，绝不可能覆盖正在在途 patch 的写者。
   - **进程死亡恢复**：父 Node 进程无论正常退出、异常退出还是被 `SIGKILL`，内核都会在其最后一个 fd 关闭时立即释放 `flock`（不依赖任何长驻助手进程存活，也不依赖 `staleLockMs` 超时）。`staleLockMs` 仍保留原有配置校验契约（只允许 `0` 或 `30000`–`3600000` 整数），但内核锁不按文件年龄回收。
   - 释放操作幂等（重复调用 `release()` 只关一次 fd），关闭 fd 即释放锁；`lockFile` 作为持久锁文件保留在磁盘上属正常现象，外部若删除/替换该路径，`stillHeld()` 会因 inode/dev 变化返回 `false`。每次真正 `patchDaemonConfig` 前都会用 `stillHeld()` 栅栏复核，路径被替换时立即中止后续写入（`lock_lost`）。
3. 上游拉取：`GET <origin>/v1/models?limit=1000`，带 `Authorization: Bearer`、`anthropic-version: 2023-06-01`，`redirect: 'error'`，限制响应体 512 KiB、最多 200 行；只保留符合 `^claude-[a-z0-9](?:[a-z0-9._-]{0,91}[a-z0-9])?$` 的 ID 并去重。`has_more` 非 `false`、空 data、无 Claude 模型、非 JSON/UTF-8、超限或 HTTP 非 200 均判失败。
4. 身份与连接：解析 `pidFile` JSON 的 `ownerEndpoint`（必须形如 `/tmp/paseo-<uid>/owner-<id>.sock`）与 `serverId`；校验 socket 属主为 `expectedUid`、父目录非他人可写；客户端连接后核对 `getDaemonStatus().serverId` 与 pid 文件一致（不一致报 `server_id_mismatch`）。`clientModule` 延迟动态加载官方 client 包的 `createHostClient`，`reconnect: { enabled: false }`。
5. 两路独立写入、回读与失败恢复边界：
   - 先读一次确认 provider 存在且 `extends` 为 `'claude'`，合并后无差异则 `unchanged` 不写；写前第二次读取比对 `stableModels`，有并发改动则 `config_drift` 跳过。
   - `apply` **严格等于布尔 `true`** 才进入写入分支；`"false"`、`1`、对象等任何非布尔值一律按预览处理（`would_update`、零 patch）。程序接口和 `runSync` 同样如此。
   - `patchDaemonConfig({ providers: { [id]: { models } } })` 与第三次回读的状态语义：
     - patch 正常、回读一致：`updated`；回读不一致：`readback_mismatch`（`ok:false`，退出码 1）。
     - patch 抛异常：内部尝试一次回读确认——若已变为目标状态说明实际已写入，返回 `updated` 并附 `recoveredAfterError: true`；若回读成功但不是目标状态，返回 `patch_failed`（写入未生效/被拒绝，`ok:false`、退出码 1）；若回读也抛异常无法确认是否已写，返回 `write_unverified`（状态未知，`ok:false`、退出码 1）。
     - patch 正常但回读抛异常：返回 `readback_failed`（**写操作很可能已经生效**，只是回读失败，`ok:false`、退出码 1）。
   - **恢复入口与 `--restore` 的严格界限**：文件同步工具 `claude-models-sync.mjs` 的 `--restore` 只恢复本地 JSON 文件，**绝对不能用于 `claude-daemon-sync.mjs` 的 daemon RPC 状态**。RPC 恢复方法：①核对当前实际状态——`claude-daemon-sync.mjs` 的默认预览只输出每个 provider 的 `action`（`would_update`/`unchanged` 等）与计数并明确标注零 patch，**不会打印实际 `models` 数组**；要看到真实 `models`，须用官方 `getDaemonConfig` 直接读运行中 daemon 的 `providers.<id>.models`（或先用预览确认 `unchanged` 以证明目标已与上游一致）；②`patch_failed`/`readback_failed`/`write_unverified` 后直接重跑同步即可幂等收敛——若上次写入实际已生效则报 `unchanged`（不重复 patch），未生效则按当前完整上游目录重新合并写入；③若需要回滚到同步前的人为选择列表，应在同步前用官方 `getDaemonConfig` 备份 models 数组，再通过 Paseo 官方配置入口或显式 `patchDaemonConfig` 写回备份，不能调用文件工具 `--restore`。
   - 非致命降级与 `degraded`：任一 provider 的 origin 解析失败、`originSha256` 不匹配（`origin_mismatch`）、origin 碰撞、**缺少或非法密钥（`missing_or_invalid_key`）**、HTTP 非 200、超时、响应非 JSON/不完整/空等导致该路 `skip` 时，首个失败原因都会写入日志和返回值的顶层 `degraded`（全部成功时为 `null`），其余正常路由仍继续同步；只要没有上述写入类失败或致命错误（`config_invalid`、`server_id_mismatch`、`lock_error`、`lock_lost` 等），整体 `ok` 仍为 `true`、进程退出码 0（定时器下一周期会继续重试失败的路由）。
   - RPC 抛出的异常文本绝不进日志，只输出固定原因码；正常日志只含 `t`/`event`/`mode`/`results`/`degraded`（`results` 每项只含 `provider`/`action`/`count` 或固定 `reason`）。
6. 白名单包装器与 systemd：[`exec-whitelist.py`](exec-whitelist.py) 配合既有登录 shell 凭据注入链（例如 `zsh -lc`）使用，`sync` 模式只经 `os.execve` 传递 `HOME`、`PATH` 及四个网关 URL/Key 环境名给 Node 脚本；`test` 模式只传 `HOME`、`PATH`、`TMPDIR` 运行离线测试，绝不把网关凭据交给测试进程。注意本机私有实现包装器的 `sync` 不转发 `CCH_BASE_URL` 且默认即写；通用版多转发 `CCH_BASE_URL` 以支持配置化 origin，并把真实写入收敛到显式 `--apply`。配套示例单元：
   - [`paseo-claude-sync.service.example`](paseo-claude-sync.service.example)：`Type=oneshot`、`After=network-online.target paseo.service`、`Wants=network-online.target`、`TimeoutStartSec=30`（与现役一致，保留 30 秒而非放宽到 45 秒）、`Nice=10`。工作目录和脚本安装目录统一为 `/opt/paseo-claude-sync`（`exec-whitelist.py` 按自身真实路径同目录找 `claude-daemon-sync.mjs`），ExecStart 经 `/usr/bin/zsh -lc` 调用 `python3 -IBS exec-whitelist.py sync --config /etc/paseo-claude-sync/sync.json --apply`（去掉 `--apply` 即预览）。超时预算：两路 `Promise.all` 并行拉取，单跳最长 `fetchTimeoutMs`（示例 8000ms，上限 15000ms），加锁本身是一次性约 15–25ms 的 `spawnSync` Python `fcntl` 调用，释放仅 `closeSync`（亚毫秒级），因此在 30 秒 `TimeoutStartSec` 内仍可预留 15–22 秒给 daemon 连接、状态查询、三次配置读写和锁释放。
   - [`paseo-claude-sync.timer.example`](paseo-claude-sync.timer.example)：`OnBootSec=2min`、`OnUnitActiveSec=5min`、`AccuracySec=15s`、`Persistent=false`、`Unit=paseo-claude-sync.service`、`WantedBy=timers.target`。
   - [`codex-catalog.service.example`](codex-catalog.service.example)：`Type=simple`、`Restart=on-failure`、`RestartSec=3`。注意通用版 `catalog-server.mjs` 用 `--config`（或 `CATALOG_CONFIG`）读取配置文件；`CATALOG_PORT`/`BASE_CATALOG` 只对另一套单文件本机脚本有效，不能混用。

#### `claude-daemon-sync` 首次部署与完整使用入口

示例配置 [`claude-daemon-sync.example.json`](claude-daemon-sync.example.json) 只是字段模板，首次部署前必须按现场替换并核对前置条件：

1. **安装文件与目录**（均离线准备、root 属主）：
   - 把 `claude-daemon-sync.mjs`（0644）和 `exec-whitelist.py`（0755）一起放入 `/opt/paseo-claude-sync/`（与示例 `WorkingDirectory` 一致）；替换其中的 Node 查找 PATH（systemd `Environment=PATH=` 要包含部署的 node 可执行文件所在目录，例如 mise node bin 目录）。
   - `mkdir -p /etc/paseo-claude-sync /var/lib/paseo-claude-sync`：配置目录 0750/0755 root，`/var/lib/paseo-claude-sync` 锁目录必须 root 700。
   - 配置放到 `/etc/paseo-claude-sync/sync.json`（0600 root）：`pidFile` 指向现场 Paseo pid JSON 文件（含 `ownerEndpoint`、`serverId` 的真实 pid 文件路径，先确认存在）；`clientModule` 指向部署实际安装的官方 `@getpaseo/client` 的 Node 入口文件（导出 `createHostClient`，部署时核实路径，示例 `/opt/paseo-client/...` 是占位）；`lockFile` 保持独立锁文件，绝不指向 `pidFile`、配置或 `clientModule`。
2. **origin 与摘要同步替换**：示例 `origin` / `baseUrlEnv` 值均为 `.example.invalid` 占位。把 provider 换成固定 `origin`（不带末尾 `/` 的 HTTPS origin）或 `baseUrlEnv` 环境名后，若配置了 `originSha256`，必须按**规范化后的 origin 字符串**（`new URL(raw).origin`，不含末尾 `/`）重新计算 SHA-256，可用 `printf '%s' 'https://替换后的origin' | sha256sum` 生成小写十六进制并填入；改了地址不重算摘要会导致该路每次 `origin_mismatch` 持续跳过（另一路不受影响）。`originSha256` 可省略以关闭 pin（仅校验 HTTPS origin 语法），`baseUrlEnv` 与 `origin` 二选一。
3. **环境变量名与包装器对应**：示例两路使用的 `apiKeyEnv` 为 `CCHP_LLM_KEY`、`CCH_LLM_KEY`，`baseUrlEnv` 为 `CCHP_BASE_URL`（第二路若固定写 `origin` 则不读 `CCH_BASE_URL`）。`exec-whitelist.py` 的 `sync` 模式只转发 `HOME`、`PATH`、`CCHP_BASE_URL`、`CCHP_LLM_KEY`、`CCH_BASE_URL`、`CCH_LLM_KEY`；如果自定义了其他 `baseUrlEnv`/`apiKeyEnv` 名字，必须同步把这 4 个网关变量名改成对应名称（仅改包装器里的变量名白名单，值仍由登录 shell 注入链提供，绝不写进配置或 argv）。
4. **手动预览 → 核对 → 手动应用**（在部署机上用 root 执行；先在预览确认差异再 `--apply`）：

```sh
# 直接经白名单包装器（已含登录 shell 注入链，输出 JSON 日志，不含密钥或 origin）
/usr/bin/zsh -lc 'exec /usr/bin/python3 -IBS /opt/paseo-claude-sync/exec-whitelist.py sync --config /etc/paseo-claude-sync/sync.json'
# 预览结果确认无误后显式应用（也可通过 systemctl start paseo-claude-sync.service 触发一次应用）
/usr/bin/zsh -lc 'exec /usr/bin/python3 -IBS /opt/paseo-claude-sync/exec-whitelist.py sync --config /etc/paseo-claude-sync/sync.json --apply'
```

退出码约定：`claude-daemon-sync.mjs` 参数或配置非法为 `2`（stderr 只输出固定 `config_invalid` 或 usage）；同步/读取/锁等运行期失败或写后确认失败为 `1`（stdout JSON 日志给出 `error` 或带失败 `action` 的 `results`/`degraded`）；成功（含带非致命 `degraded` 的部分成功与 `locked` 跳过）为 `0`。安装好示例单元与 `.timer` 后再 `systemctl daemon-reload` 并按部署运维流程启用；本仓库示例不自动启用任何定时任务。

## 服务启动

```sh
node /opt/codex-catalog/catalog-server.mjs --config /etc/codex-catalog/catalog.json
```

也可用环境变量指定配置：`CATALOG_CONFIG=/etc/codex-catalog/catalog.json node catalog-server.mjs`。监听地址与端口来自配置，不读取命令行参数。

配置不必放在默认目录：把配置目录设为服务的**工作目录**即可，不新增环境变量。

```sh
cd /srv/codex-catalog && node /opt/codex-catalog/catalog-server.mjs --config /srv/codex-catalog/catalog.json
```

这两条边界只约束**配置文件自身**的读取位置，不影响 `baseCatalog`、上游 URL 或任何出站请求，也不放宽监听与路由。工作目录由启动器决定，不从请求或 `--config` 参数推导；`--config` 与 `CATALOG_CONFIG` 两个入口都仍然可用，且都必须写绝对路径。默认部署（配置放 `/etc/codex-catalog/`）在任意工作目录下都可用。

安装副本必须同时包含同目录的 `deployment-policy.mjs`（默认导出空冻结数组，两项目标功能均禁用）。需要启用时由部署者编辑**安装副本**中的该文件，写入可信 CLI 绝对路径或完整无认证 HTTPS 端点字面量（示例仅为占位；不要把仓库工作树中的文件当成生产配置，也不要通过环境变量注入），并与代码保持相同属主与权限：

```js
// /opt/codex-catalog/deployment-policy.mjs（安装副本；按实际可信值填写）
export const TRUSTED_CODEX_CLIS = Object.freeze(['/opt/trusted-codex/bin/codex']);
export const TRUSTED_CLAUDE_SYNC_URLS = Object.freeze(['https://models.example.invalid/v1/models']);
```

systemd 单元示例（本机专用，`ProtectSystem` 等按目标环境核对）：

```ini
[Unit]
Description=Codex model catalog bridge (loopback)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=codex-catalog
Group=codex-catalog
ExecStart=/usr/bin/node /opt/codex-catalog/catalog-server.mjs --config /etc/codex-catalog/catalog.json
Restart=on-failure
RestartSec=3
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=read-only
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX

[Install]
WantedBy=multi-user.target
```

服务本身不需要任何凭据变量：它转发调用方的 `Bearer`。凭据只注入到启动 Codex 的进程，按各部署既有方式提供。部署目录需包含同目录的 `deployment-policy.mjs`；启用模板刷新或文件式 Claude 远端同步时，由部署者在安装副本中编辑该静态模块写入可信 CLI 绝对路径 / HTTPS 端点字面量（daemon RPC 同步不读该模块），并保持其属主与权限与代码一致（运行用户不可写）。环境变量不是信任源。

## 接入 Codex

在 Codex 的 provider 配置里指向本服务某条路由：

```toml
[model_providers.example]
name = "Example"
base_url = "https://gateway.example.invalid/v1"
env_key = "EXAMPLE_GATEWAY_KEY"
wire_api = "responses"
requires_openai_auth = false
model_catalog_url = "http://127.0.0.1:18923/alpha/v1/models"
```

`env_key` 写的是**变量名**，不是密钥值。宿主按获准方式把该变量注入 Codex 进程；本服务只把该进程送来的 `Bearer` 转给对应上游。

每条路由对应一个 provider。想让不同 provider 使用不同网关/档位，就在配置里各写一条路由、各配一个 `model_catalog_url`。

## 快速自检

先确认服务在监听，再带令牌取目录（令牌从已注入的变量读取，不要写进命令或日志）：

```sh
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18923/alpha/v1/models
```

未带凭据应返回 401。带凭据时可用同样的 URL 查看返回的 `models[].slug`、`service_tiers` 与 `supported_reasoning_levels`，核对是否符合配置。

## 运维与回滚

- 改配置后重启服务（`systemctl restart`）；配置非法会直接以退出码 2 失败，不会带着错误配置运行。
- 关闭单项功能时移除对应路由的 `nativeCatalog`、`modelFilter`、`inheritLowerFamilyTemplates`、`speedTierFilter`，或把顶层 `codexRefresh.enabled` 设为 `false`，重启目录服务，核对模型顺序和原有档位。回退软件时一并恢复旧配置，旧版会拒绝新字段。保留上版脚本与配置以便恢复。
- Claude 文件同步工具 `claude-models-sync.mjs` 只写操作者指定的本地配置与备份、不触碰运行中的 daemon；回退时先停止定时调用，再用其 `--restore` 或备份文件恢复目标配置并按其入口重载。`claude-daemon-sync.mjs` 则通过官方 RPC 写运行中的 daemon，恢复方式见上文〈恢复入口与 `--restore` 的严格界限〉（不用文件 `--restore`）。
- 本服务只读目录、不写业务数据；回滚不涉及数据迁移。

## 测试

离线回归只用 Node 标准库，全部使用合成输入与回环夹具，不需要网络或生产环境：

```sh
node --test platforms/paseo/codex-catalog/test/*.test.mjs
```

覆盖：路由与鉴权隔离（未通过鉴权的请求零出站调用）、默认 `queryMode: "ignore"` 下不转发客户端查询（显式 `client_version` 模式仅转发严格校验后的单个 `client_version`）、配置里固定的 query 原样送达且不被二次拼接、补充目录的同源/白名单/失败降级与 `maxModels` 上限、主请求错误语义、按路由区分的思考档位与速度档位、继承模板档位的字符串归一与畸形档位剔除、匿名元数据不带凭据、URL 内嵌凭据/`#fragment`/未知字段/跨源补充被拒、非回环监听被拒、日志不含令牌或上游 URL；可选原生目录的同源/固定 `client_version`/并行/预算/失败降级/只补缺（含显式空值与已有档位反例、slug 精确匹配、不推断默认值、不补 supplement-only ID、不改速度档），以及可选的 Claude/embedding 过滤与过滤后 `maxModels` 配额、空集 fail closed。这些是配置与协议层的行为测试，不证明任何真实网关的能力。

覆盖还包含：模板刷新（默认关闭、启动与请求触发、升级后首次失败重试、并发共用、超时/非法输出/超限降级、在途变更重新提取、整批拒绝 `display_name`/空 `effort` 等非法字段且升级失败后旧模板仍在、请求预算耗尽不取消共享提取、POSIX 包装 CLI 的进程组在超时与超输出时连同辅助子进程一起清理）、同系列较低版本借用（严格低版本、Fast 大小写与 ID 精确匹配、显式空/部分 `reasoningLevels`/`serviceTiers` 不残留无效继承默认、显式默认保留、借用转精确模板、不覆盖已有档位、不借其他字段）、逐路由速度筛选（白名单、默认速度移除、显式例外优先、跨路由独立、显式档位覆盖移除无效继承默认）以及 Claude 同步（配置与凭据拒绝、URL 无查询串且请求前拒绝不回显、路径别名/软链/硬链接拒绝、真实 `agents.providers` 与旧快照兼容、摘要输出不回显模型与未知字段、预览零写入、原子写与未知字段保留、不默认删除且拒绝删除开关、两次漂移检查、任何已存在锁（含陈锁）一律 busy 不抢占、两个独立进程争抢同一陈锁均不写且手工清除后单一写者备份正确、4 MiB 输出边界与膨胀/备份超限拒绝、数值不保真拒绝、超时/失败降级、失败恢复不覆盖他人、`--restore` 回读确认、不批量删临时文件、未知/重复选项拒绝、显式快照可配合写入以及备份恢复）。

测试入口、体积与耗时

- 完整入口为 `node --test platforms/paseo/codex-catalog/test/*.test.mjs`（即 `tests/run-tests.sh case catalog-server.mjs` 的同一命令）。2027-01-02 实测环境：Linux、Node v26.13.1，使用白名单环境（`env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=<专属目录> TMPDIR=<专属目录> LANG=C.UTF-8 LC_ALL=C.UTF-8`）。全量 18 个测试文件 183 项全部通过，入口耗时约 11.6 s（未设置额外单测试超时；现役 `test-authoring.md` 设计预算为入口 10 s，文件 20,480 UTF-8 字节）。
- 本次保留超出 10 秒预算的完整入口，以覆盖三种刷新模式、故障恢复和进程互斥的实际时序。
- 体积实测：`test/claude-daemon-sync.test.mjs` 46,228 B、`test/local-parity.test.mjs` 65,963 B、`test/lock-race-fixtures.mjs` 15,568 B。前两份文件超过单文件设计预算，沿用发布者既有的两文件保留裁定，保留在各自测试文件内的用例共享既有夹具（`helpers.mjs`/`generalization-helpers.mjs`/`lock-race-fixtures.mjs`），且含跨进程互斥、SIGKILL 恢复、刷新失败保留上一份好模板等跨进程/长时序故障回归，拆分会重复夹具并割裂同一故障链路。
- 降级办法：如后续需要回到预算内，按功能拆文件（等价模式刷新与借用回归 / Claude daemon RPC 与锁回归），拆分后仍须跑上述完整入口同环境全量回归，不得缩减断言或把定向子集当作完整回归。超时类问题优先拆文件而不是放宽单测试超时。

`claude-models-preview.mjs`（只读预览）与 `claude-models-sync.mjs`（可选定时同步）的回归也在同一目录。新增的 `local-parity.test.mjs` 覆盖 `queryMode: client_version` 严格校验（拒绝零出站）、动态原生补缺转发、Kimi 上游五档与默认透传（high/max/缺失/非法默认）、DeepSeek Flash 规则与精确覆盖优先级、双网关样例各路由独立速度与元数据过滤（含手动档无残留 `additional_speed_tiers`）、刷新出畸形速度档整批拒用并保留上一份好模板，以及 R04–R07 等价模式反例（大小写 Fast/非标准系列借用/三速度字段存在性、先 200 截断再过滤 502 vs 通用先过滤、重复 slug 最后有效项、非空描述归一、带空白 effort、空档旧默认覆盖、超 2000 条原生项仍受字节预算约束、规则默认与精确空/部分列表冲突）；`claude-daemon-sync.test.mjs` 与包装器测试全部使用假 fetch/假 RPC client/候选内临时锁文件（跨进程竞争测试只用候选内 `TMPDIR` 的锁与日志文件，不连真实 socket），覆盖 R01 真实 `loadSyncConfig`/`runCli` 成功链（固定/环境 origin、有无摘要、预览/应用）、R02 保护路径与别名拒绝、持锁期间永不回收与未知旧文件内容/inode 保全、8 进程共享起点屏障竞争排他验证、A 在途 patch 期间 B/C 并发只返回 locked 的审查反例确定性回归（不依赖随机时序，由门控文件与在途标记确定性复现审查者所述交错）、Node 在 patch 中被 SIGKILL 后立即释放锁恢复测试（测试用短命 Python `fcntl` `spawnSync` 加锁、无长驻助手清理等待；各子进程等待均设独立期限，父测试在成功、断言失败与启动异常时都会释放门控并回收全部子进程，见 `lock-race-fixtures.mjs`）、R03 非布尔 apply 零写入、R08 缺密钥/HTTP 失败 `degraded`、写后读回异常与下轮幂等恢复、后一路预读/写前复核 RPC 失败（第 4/5 次读取异常）与锁丢失时保留前序已确认结果并报告失败阶段/未执行范围（退出码 1、不泄露 RPC 异常原文）、R11 并发场景注入互斥失败时的限定失败（精确断言 `AssertionError` 与“broken lock allowed contender past mutual exclusion”）、全部已启动子进程 close 检查、专属临时目录清空检查，以及超时即失败的负控；负控只跟踪本次子进程与专属 `TMPDIR`，不再采集全机进程命令行。等价模式覆盖还包括刷新表优先遍历同数值版本、主次网关空速度数组字段存在性、模板缺少 `description` 的形状保留、刷新 2000/2001 条整批拒绝并保留上一份好模板（含混合路由交集）。所有测试都在离线夹具与合成数据上运行，信任值使用独占临时目录中的测试静态策略模块（写死的合成路径/URL 字面量）与假 CLI，不使用生产路径或环境变量。

覆盖还包含刷新契约矩阵回归：`local-parity.test.mjs` 的“三刷新契约”用例在纯通用、纯等价与混合三套路由下逐项实测〈刷新内置模板〉表中的 `display_name: ""`/仅空白、速度 `id`/`name` 为空串/仅空白、速度字段 `service_tiers: null`/`additional_speed_tiers: null`、未知思考档、空与仅空白 `effort`、非法默认、`description: null`、`default_reasoning_level: null` 与缺 `description` 的 high 思考档，断言接受、整批拒绝并保留上一份好模板；2000/2001 行边界由同文件“R04 mixed refresh keeps general normalization and rejects 2001…”与“R04 refresh 2000/2001…”用例覆盖，另有定向用例断言混合批次保留通用归一化且通用单独接受 2001 条，以及空档 `supported_reasoning_levels: []` 且 `default_reasoning_level: null` 的刷新行（精确与借用）在通用与混合通用经原生补缺得到 high 档与默认 high（混合通用不再丢失默认），等价路由经原生补缺同样得到 high 档与默认 high，且精确等价行保留 `description: null` 原形；`catalog-refresh.test.mjs` 另覆盖通用模式额外拒绝的 `service_tiers` 非数组/非法速度结构、空/仅空白 `effort`，以及 `default_service_tier: null` 的通用接受移除（`default_service_tier: null` 在等价/混合下的行为未单独建用例）。覆盖还包含部署信任源：Codex 刷新只 spawn `deployment-policy.mjs` 静态白名单项自身的字面量（空清单/配置不一致/相对路径均启动失败且零 spawn，配置值与白名单不一致时即使配置指向可执行文件也不会被调用）；文件同步工具 `claude-models-sync.mjs` 的远端拉取只在 `TRUSTED_CLAUDE_SYNC_URLS` 某一条目与配置完全一致时以该条目字面量发起请求（`claude-daemon-sync.mjs` 不使用该清单，而走 HTTPS origin + 可选 `originSha256` pin 与 daemon RPC 规则）（空清单/不一致/非法均在请求前拒绝、不回显、零 fetch），离线快照与 `--restore` 不依赖策略；超时只接受显式常量集合，`maxBytes`/`retryIntervalMs` 有明确上下限。
