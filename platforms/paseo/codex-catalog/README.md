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
- 不使用调用方提供的任何目的地址、查询值或额外头。客户端带来的查询参数（如 `client_version`）不会转发。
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
| `routes.<path>.nativeCatalog.url` | 否 | 可选原生目录**完整** URL（固定带一个 `client_version` 查询值）；须与 `upstream` 同源，只按 slug 补缺思考档，见〈按路由补缺原生思考档〉 |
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

固定 query 必须写在 `supplement.url` 里，例如 `https://gateway.example.invalid/v1/models?api_type=openai`。服务不会自己拼接 `?`；单独写 `supplement.query` 会启动失败，以免出现「URL 已带 query 再拼一次」的歧义。原生目录同理：`client_version` 只能作为 `nativeCatalog.url` 中唯一且固定的一项查询参数，调用方请求里的 `client_version` 或其他参数绝不参与拼接，也不会透传。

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

`service_tiers` 每个字段在 Codex 侧都是字符串类型（`id`/`name`/`description`）；`description` 在配置里可省略，省略时归一为 `""`。从 `baseCatalog` 模板继承来的档位也做同样归一，因此响应里不会出现 `null`、缺失或非字符串的 `description`。

速度档位是**按路由、按模型**声明的，不做跨网关继承：

- 有上游证据时显式写 `serviceTiers`（例：`priority`「Fast」、`ultrafast`「Ultrafast」）；
- 没有证据就什么都不写，该路由不会因此继承别的路由的档位；
- `inheritBaseTiers` 只在希望沿用 `baseCatalog` 中同一模型的速度字段时设为 `true`。

即使档位相同，各路由也须独立声明，不能借 `inheritBaseTiers` 或共享常量跨网关复用。见[样例](catalog.example.json)两条路由的 `models`：两款 GPT 都逐路由声明 Fast/Ultrafast，`/beta/v1/models` 禁用档位继承；`deepseek-flash` 也逐路由声明思考档位和默认值。网关实际支持须另测。

`gpt-6.2-sol` 与 `gpt-6.3-astra` 的六档推理（`low/medium/high/xhigh/max/ultra`，默认 `low`）不写在样例里，而是从 `baseCatalog` 模板继承。这只在 `baseCatalog` 确实指向含这两个型号的官方 `models.json` 时成立：模板缺失时它们会退化成无推理档的最小条目，认不出既有能力。样例的 `baseCatalog` 路径只是占位，部署时须换成真实文件。

若提供 `baseCatalog`，未覆盖的字段沿用上游模板里的官方能力（例如 `context_window`、`input_modalities`）。未知模型只输出最小的结构必填项，不推断上下文窗口或提示词正文。

## 可选能力：模板刷新、同系列借用与逐路由速度筛选

以下三项均默认关闭。启用后，模板只能补充能力，不改变鉴权、模型顺序或可见范围。刷新时如发现上下文窗口不是正整数、思考档未知或重复、默认思考档不在列表中，服务会拒绝整批模板并保留上一版。

**旧配置升级注意事项**。即使三项都关闭，显式配置的 `reasoningLevels` 或 `serviceTiers` 如果排除了模板默认项，新版也会清除继承来的对应默认值。例如 `serviceTiers: []` 会移除继承的 `priority` 默认速度。手动指定的 `defaultReasoningLevel` 和 `defaultServiceTier` 仍优先。升级前请核对这些默认值。

### 刷新内置模板

可信来源是**安装副本同目录的静态策略模块** `deployment-policy.mjs`：它导出冻结的 `TRUSTED_CODEX_CLIS`（可信 Codex CLI 绝对路径白名单）与 `TRUSTED_CLAUDE_SYNC_URLS`（Claude 同步可信 HTTPS 端点白名单），默认均为空数组、对应功能默认禁用。部署时由操作者在安装副本中编辑该文件，写入真实可信的字面量；该文件与代码同属部署者、权限相同（服务运行用户不应可写）。它不从环境变量、运行时配置或任何动态来源读取清单。服务启用刷新时用 `for...of` 逐个比对配置里的 `codexRefresh.cli` 与白名单项：空清单启动失败（退出码 2，提示 `deployment-policy.mjs` 无条目），配置不是绝对路径或不与任何条目完全相同也启动失败；命中的是白名单项自身的字面量，真正 `spawn` 只用该字面量，绝不把配置值传入路径或 `spawn`。测试在独占临时目录复制服务和配套模块，并生成写死合成路径/URL 的测试静态策略模块，不使用生产路径或环境变量。

在顶层配置 `codexRefresh` 并设置 `enabled: true` 后，服务在启动时以及每个带有效 `Bearer` 的目录请求前检查受信 CLI 解析后的真实路径与包版本（从 CLI 解析路径向上查找最近的 `package.json`）：

- 路径、包版本、文件修改时间和大小均未变化时复用内存缓存；
- 变化时调用该 CLI 执行 `debug models --bundled`；并发目录请求共用同一次进行中的提取，不会重复拉起子进程；
- 子进程不经过 Shell，直接以最小白名单环境启动（无继承的网关凭据；`PATH` 含运行本服务的 Node 目录，使 `#!/usr/bin/env node` 的受信 CLI 在最小环境中也能定位 `node`），stdout 按字节收齐后再统一解码为 UTF-8。POSIX 上子进程作为独立进程组启动；超时、输出超限或启动失败时向整个进程组发 `SIGKILL`，连同 `#!/usr/bin/env node` 包装脚本和它派生的辅助子进程一起清理（正常 `close` 后不会再次对已退出 PID 发信号，避免 PID 回收误杀）；`timeoutMs` 只映射到显式有限常量 `150`/`3000`，`maxBytes` 限制在 `256`–`4 MiB`，`retryIntervalMs` 限制在 `10 ms`–`24 h`；
- 单次提取受自己的 `timeoutMs` 与 `maxBytes` 约束：超时、超限、非零退出、非法 JSON、缺 `models`、条目结构或速度字段不合法时保留上次有效模板和静态 `baseCatalog`，返回 200 且不附带错误字段。校验兼容 `null` 或缺省的 `description`/速度字段（归一为缺省），但拒绝 `display_name` 类型错误或空串、空 `effort`、空 `id`/`name` 等无效条目——整批拒绝，不会只丢弃坏条目；
- 请求计时在检查本地 CLI 安装之前开始，共用同一个 `totalBudgetMs` 截止时间；某个目录请求耗尽预算只停止等待，不会取消其他请求共用的在途提取，该提取继续在自己的 `timeoutMs` 内完成或被清理，后续请求可看到结果；
- 输出通过严格校验后才原子替换内存模板表。刷新出的同名条目优先于 `baseCatalog`；刷新表缺项时仍回退静态基线；
- 同一安装失败后间隔 `retryIntervalMs` 再试；升级后安装签名变化不受旧安装退避影响。成功签名只记录实际生成当前模板的安装，升级后的新安装首次失败会保留旧模板并在下次请求重试，不会因为旧模板仍在而被误判为已成功；
- 若提取期间 CLI 安装再次变化，在途结果被丢弃并重新提取。

新模板也可匹配静态基线之外的模型，但模板本身不会向菜单添加 ID。服务从本地安装读取包版本。请将 CLI 路径和静态基线固定在受信目录，确保调用方无法修改。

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

## 补充目录

补充请求与主请求共用调用方的 `Bearer`，因此 `supplement.url` 必须与 `upstream` 同源。只追加 `supplement.allowIds` 中精确匹配的 ID，配置见 [catalog.example.json](catalog.example.json)。

上游返回的其他 ID 一律丢弃，已在主列表中的不重复追加。补充请求的 500、解析失败、重定向、超时都只让补充项缺席，主列表与状态码不受影响；主请求自身的错误语义（401/403 透传，其余 502）保持不变。

匿名 `metadata` 与补充目录不同：它不带凭据，可跨源，只用于给主列表已有 ID 补充厂商数值。

## 按路由补缺原生思考档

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
- 过滤在 `maxModels` 截断**之前**执行，被排除的条目不会占用可见配额；主列表与 supplement 的过滤规则一致；
- 仅当过滤开关启用且主列表过滤后为空时，返回 `502 {"error":"upstream_no_codex_models"}`（fail closed，避免误配把全部模型隐藏后仍发布空目录）；过滤关闭时的空列表仍按原行为返回 200 空目录。
- 只影响目录可见性，不改变鉴权、上游请求或任何模型能力字段。

## Claude 模型目录同步

同目录提供两个独立工具。两者均不使用凭据。只有同步工具远端拉取时需要安装副本静态策略模块 `deployment-policy.mjs` 中的受信端点白名单。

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

服务本身不需要任何凭据变量：它转发调用方的 `Bearer`。凭据只注入到启动 Codex 的进程，按各部署既有方式提供。部署目录需包含同目录的 `deployment-policy.mjs`；启用模板刷新或 Claude 远端同步时，由部署者在安装副本中编辑该静态模块写入可信 CLI 绝对路径 / HTTPS 端点字面量，并保持其属主与权限与代码一致（运行用户不可写）。环境变量不是信任源。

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
- Claude 同步只写操作者指定的本地配置与备份，不触碰运行中的 daemon；回退时先停止定时调用，再用 `--restore` 或备份文件恢复目标配置并按其入口重载。
- 本服务只读目录、不写业务数据；回滚不涉及数据迁移。

## 测试

离线回归只用 Node 标准库，全部使用合成输入与回环夹具，不需要网络或生产环境：

```sh
node --test platforms/paseo/codex-catalog/test/*.test.mjs
```

覆盖：路由与鉴权隔离（未通过鉴权的请求零出站调用）、不转发客户端查询、配置里固定的 query 原样送达且不被二次拼接、补充目录的同源/白名单/失败降级与 `maxModels` 上限、主请求错误语义、按路由区分的思考档位与速度档位、继承模板档位的字符串归一与畸形档位剔除、匿名元数据不带凭据、URL 内嵌凭据/`#fragment`/未知字段/跨源补充被拒、非回环监听被拒、日志不含令牌或上游 URL；可选原生目录的同源/固定 `client_version`/并行/预算/失败降级/只补缺（含显式空值与已有档位反例、slug 精确匹配、不推断默认值、不补 supplement-only ID、不改速度档），以及可选的 Claude/embedding 过滤与过滤后 `maxModels` 配额、空集 fail closed。这些是配置与协议层的行为测试，不证明任何真实网关的能力。

覆盖还包含：模板刷新（默认关闭、启动与请求触发、升级后首次失败重试、并发共用、超时/非法输出/超限降级、在途变更重新提取、整批拒绝 `display_name`/空 `effort` 等非法字段且升级失败后旧模板仍在、请求预算耗尽不取消共享提取、POSIX 包装 CLI 的进程组在超时与超输出时连同辅助子进程一起清理）、同系列较低版本借用（严格低版本、Fast 大小写与 ID 精确匹配、显式空/部分 `reasoningLevels`/`serviceTiers` 不残留无效继承默认、显式默认保留、借用转精确模板、不覆盖已有档位、不借其他字段）、逐路由速度筛选（白名单、默认速度移除、显式例外优先、跨路由独立、显式档位覆盖移除无效继承默认）以及 Claude 同步（配置与凭据拒绝、URL 无查询串且请求前拒绝不回显、路径别名/软链/硬链接拒绝、真实 `agents.providers` 与旧快照兼容、摘要输出不回显模型与未知字段、预览零写入、原子写与未知字段保留、不默认删除且拒绝删除开关、两次漂移检查、任何已存在锁（含陈锁）一律 busy 不抢占、两个独立进程争抢同一陈锁均不写且手工清除后单一写者备份正确、4 MiB 输出边界与膨胀/备份超限拒绝、数值不保真拒绝、超时/失败降级、失败恢复不覆盖他人、`--restore` 回读确认、不批量删临时文件、未知/重复选项拒绝、显式快照可配合写入以及备份恢复）。

`claude-models-preview.mjs`（只读预览）与 `claude-models-sync.mjs`（可选定时同步）的回归也在同一目录。所有测试都在离线夹具与合成数据上运行，信任值使用独占临时目录中的测试静态策略模块（写死的合成路径/URL 字面量）与假 CLI，不使用生产路径或环境变量。

覆盖还包含部署信任源：Codex 刷新只 spawn `deployment-policy.mjs` 静态白名单项自身的字面量（空清单/配置不一致/相对路径均启动失败且零 spawn，配置值与白名单不一致时即使配置指向可执行文件也不会被调用）；Claude 同步远端拉取只在 `TRUSTED_CLAUDE_SYNC_URLS` 某一条目与配置完全一致时以该条目字面量发起请求（空清单/不一致/非法均在请求前拒绝、不回显、零 fetch），离线快照与 `--restore` 不依赖策略；超时只接受显式常量集合，`maxBytes`/`retryIntervalMs` 有明确上下限。
