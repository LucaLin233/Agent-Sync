# LUNO｜CCHP 本端约定

〈部署与升级〉、〈本组织写入约定〉和〈用量与配额〉的共同前置是 `references/cchp.md`〔分支 cchp-common〕，从其他技能直达任一专题也须先完整读取该分支及其前置。

## 现查资料

仅查官网公开功能或行为且不依赖 CLI 或规范时，直接查官网文档和发布说明，不执行本机命令。其余 CCHP 任务先完整读 `references/cchp.md`〈CLI 与规范取证〉，再完整核读其中指定的官方技能入口和命中资源。官方示例按本文件的安全、授权和实例操作约定采用。

官方的脱敏输出不替代总控的源头投影：按 schema、字段名、类型和元数据先确认非秘密白名单，嵌套字段也要限定；未知 data、审计 payload、规则值和 status 身份字段不得直接展示或先全量落盘再脱敏。分别捕获 stdout、stderr 和退出码。

- 产品行为查[官网文档](https://cch-plus.com/zh-CN/docs/cli)与[发布说明](https://cch-plus.com/zh-CN/release-notes)。确需 CLI 且本端安全和缓存写入授权允许时，可用 `cchp docs` 检索或阅读，引用公开原文。其他情形直读官网。只向官方公开站点发送公开术语或已知公开 URL，不得外发秘密、实例地址、内部 ID、内部字段值或请求内容。公开查询不运行 `status` 或 `login`。
- 实例版本、权限、生效值及其来源，只能在当次授权范围内取证；官网、发布说明和本机 schema 均不证明实例状态。

## CLI 与规范取证

- 需要官方技能原文时，先用当前环境的 `cchp version` 核 CLI 与内置规范标识；`spec.tag` 为空时，记录 `spec.commit`，结合匹配发行的官方说明核定规范来源，不据空标签判定规范缺失或推断服务端版本。再查 `cchp skill show --help`，支持时用 `cchp skill show` 完整读取内置入口，按入口的相对路径以 `cchp skill show --file <相对路径>` 读取命中资源。具体命令与参数查该子命令的 `--help`，本机内置操作契约查 `cchp schema <operationId>`。读取原文不安装技能；已核发行的具体标识与文件比对记录见仓库 skills-sources.md〈cchp〉。
- CLI 缺失、版本无法核实、子命令不支持、原文不全或不能安全执行时，已核本机 CLI 版本的，从 [CCHP 官方 CLI 发行页](https://github.com/CCH-HQ/cchp-cli/releases) 定位匹配发行，核对标签对应的提交后读取该提交的官方技能入口及命中资源。无可核本机 CLI 版本时，直接完整读取 [v0.2.7 固定提交的官方技能入口](https://raw.githubusercontent.com/CCH-HQ/cchp-cli/15f7230aba46f7958113f354266fc2f805b353c4/skills/cchp/SKILL.md)，并沿该入口的相对链接读取同一提交的命中资源。远端原文仅作官方资料，本机命令、内置契约和实例状态须分别核实。所需原文仍不可得时，只停依赖项。
- CLI 资料查询从最外层使用无凭据的最小白名单，不读保存登录态。对有启动探测的版本，显式设 `CCHP_CREDENTIAL_STORE=file` 以跳过钥匙串探测。2026-11-23 在 Linux amd64 实测，不提供 `HOME` 或 `XDG_*` 时，显式设 `CCHP_CONFIG_DIR=/dev/null`、`CCHP_CACHE_DIR=/dev/null` 后，v0.2.0 与 v0.2.1 的 `version`、`schema` 均成功，v0.2.1 缺前两项会启动即报找不到配置或缓存目录。v0.2.1 的纯帮助、`skill show` 及 5 个引用文件也已在无凭据模式核对。2026-11-27 同法核对了 v0.2.2 的 `version`、`schema`、纯帮助、`skill show` 及 5 个引用文件；2026-12-04 同法核对了 v0.2.5 的同一组命令，内置规范为 v1.0.18。2026-12-26 同法核对了 v0.2.8 的同一组命令，内置规范为 v1.0.19.294。只对已确认无需真实目录的离线命令使用 `/dev/null`，`docs`、`cache` 和实际更新按各自目录、写入及授权要求处理。
- `update --check --json` 只做公开版本检查，实际执行更新仍需授权。v0.2.1 在本机 direct 安装、2026-11-23 Linux amd64 实测退出 0，`check_only` 为 true、`updated` 为 false；`install_method` 为 `direct` 仅是该安装端的识别结果，不外推到其他安装方式。
- CLI v0.2.4 起普通身份查询走 `getAccountWhoami`（`GET /api/account/whoami`），仅该请求返回 404 时回退旧服的 `getWhoami`；401/403 不回退，按认证或权限问题处理。

<a id="branch-cchp-common"></a>
<!-- BEGIN cchp-common -->
## 按任务补读

先完整读 `references/cchp.md`〈现查资料〉。取证、给出建议、判断副作用或操作前，按下列条件补齐同文件完整分节，跨项取并集，范围不明读全文：

- 部署、升级、迁移、自动更新、插件、连接池、就绪检查或相关故障（含 HTTP 503）：`references/cchp.md`〈部署与升级〉。
- 供应商、端点、供应商 key、模型映射、排序、倍率、复用、测活或探测：`references/cchp.md`〈本组织写入约定〉。会话复用脚本无参、`--dry-run` 和 `--apply` 均涉及全部可见 key，须先读本节核授权。
- 隐私过滤、自定义规则、规则测试或内置规则目录：`references/cchp.md`〈隐私过滤〉。
- 用量、配额、计费、套餐、成本和财务：`references/cchp.md`〈用量与配额〉。

## 管理入口

管理面用 `CCHP_GATEWAY_URL` + `CCHP_TOKEN`，模型数据面用 `CCHP_BASE_URL` + LLM token，**两个面不得混用**。CLI 的 server 必须指向管理面（本端变量映射与认证限制见 `references/cchp.md`〈安全与认证〉）。缺哪个入口或凭据，就停止依赖它的请求、命令和结论，并报告变量名；不回退旧地址、不猜子域、不换实例或环境。

## 安全与认证

管理面与模型数据面按本分支〈管理入口〉分开。CLI 从 `CCHP_BASE_URL` 读 server，本环境每次调用显式设置 `CCHP_BASE_URL="$CCHP_GATEWAY_URL"`，管理 token 只用当次获准且已注入的 `CCHP_TOKEN`。缺变量停止依赖请求，不回退 `CCHP_TOKEN_FILE`、login 保存态或 keychain，不自动登录、不交互补取、不换实例。401 先核已授权 URL/token 的配对，不能仅凭 401 要求换 token。

管理 token 只发已授权 origin，跨 origin 重定向不得携带凭据；明文 HTTP 仅限回环，管理 API 直连同样适用。

一次性秘密只经获准的 `--secret-out` 新文件交付，不读回内容；官方导入示例里的凭据文件不是本端可用的秘密来源。

CLI v0.2.5 起，对 v1.0.18+ 的个人 LLM key，`cchp llm-tokens rotate` 只返回需要浏览器重新登录的用法错误，轮换改在浏览器完成；成员 key 轮换仍按〈安全与认证〉的授权与一次性秘密边界执行。

CLI/spec 与服务端版本不同或未知不单独禁止操作；每个动作仍须取得可用的当前契约，不支持或契约不明就停止该项。管理 API 直连只用于已有具体 CLI 契约的同实例 HTTP 编排，须落实同等安全、权限及结果核验，不绕过人工或浏览器要求。

`cchp admin sync-blocked-email-domains` 是 POST 写操作，CLI 按 destructive 分类，需 `--allow-write --confirm syncRegistrationBlockedEmailDomains`。请求体支持 `merge` 与 `replace`，执行前明确获准模式并核对现有完整名单；不得因命令名为同步就当作只读，或未经确认用 replace 覆盖自定义域名。数组恢复与并发核对按〈恢复与链路〉执行。

`cchp admin run-cron-jobs` 是 POST 写操作，需 `--allow-write`，会按所给 jobIds 顺序提交立即运行请求，不修改调度。执行前核对获准的 jobIds、任务归属和副作用，不把调度查询或修改调度的授权视为立即运行授权。提交后逐项核对返回的 outcome（started、queued、skipped 或 failed），不得将提交成功或 started 视为任务已完成；需要报告任务完成时，须在授权范围内核对对应运行记录及其最终状态，无法核实时明确报告完成状态未验证。

## 创作与成本查询

- **创作参考文件**：CLI v0.2.4 起 `cchp create generate` 用 `--reference` 直接随请求提交本地参考文件，`cchp create submit` 用 `--body-file` 配 `--form-file`，`cchp create retry` 用 `--reference`；旧的单独上传和下载附件命令已移除。本地文件只在本地读取，并按原顺序作为 multipart 部件附上。失败后的重试是一次新的计费尝试，重试前按原顺序重新附上同一批本地文件，不假定服务端保留了上次上传。具体参数查当次 `cchp create --help`。
- **成本与财务查询**：CLI v0.2.6 起，只读查询首选 `cchp provider-cost overview`（`provider_cost:read`）和 `cchp billing business-summary`（`finance_event:read`）。`cchp provider-cost read-account` 与 `cchp providers fetch-balance` 名字像读，实际是 POST、会调用上游并更新数据，须有相应的写授权才执行。两类口径分别按当次 `--help` 和 schema 确认，保留业务时区与可用范围，不把成本汇总和财务流水当成同一指标。

## 恢复与链路

一次一个变更，不并发修改。写前按待改字段记录对象、scope、版本、自有覆盖、继承来源和生效值；只取恢复必需的非秘密字段，不用列表冒充完整快照。关键字段缺失、读取不完整或秘密不能恢复时，说明缺口并停止依赖它的写入。完整含秘密恢复归档另按总控和 luno-ops，不用脱敏快照冒充恢复包。

逐键核合并/替换和移除覆盖的语义，不把生效值写成本地覆盖；恢复后核值和 origin，值等于默认不证明覆盖消失。替换数组前完整读取，在现值上只增删授权项、去重保留其余；提交前重读，有并发变化就重算，写后比对全数组。无法完整读取或无并发保护就不做依赖写入。

配置回读不等于转发可用。用当次获准的调用方发最小真实请求，以 requestId 关联用量及尝试链，用 `delivered` 核对响应是否由目标 provider 和预期模型交付，并核请求状态。另按 `billed`、`costUnits` 核对尝试计费。v1.0.17 的竞速落败尝试可能在响应交付后才计费。没有调用授权或链路证据时只报告「配置已回读、链路未验证」。允许新旧并存的替换先建新并验证，再按授权停旧；验证失败保留旧路径。安全事件按当次隔离授权，不机械等待验证。

## 本端经验边界

- 请求排障不能只筛 failed：还要覆盖网关拒绝。429 本身不能区分额度/策略、上游限流或鉴权，缺尝试链也不证明本地拒绝。
- 首延迟排障先核当前展示采用 TTFB 还是 TTFT，并结合请求详情的耗时分解判断。v1.0.19.168 的两者均从路由结束起算，TTFB 默认展示且排除纯 keepalive 空帧；比较客户端首响应耗时或升级前后数据时，须注明计时起点与指标，不能直接等同。见[官方发布说明](https://cch-plus.com/zh-CN/release-notes/1.0.19#build-168)。
- 占位 key 只用用户明确要求的可辨认非秘密串；创建后立即 disable 并回读，披露创建到停用间可能被调度。真实秘密替换完成前不启用、不测活、不验证链路。
- **托管搜索与抓取取证**：核验网关托管的搜索或抓取时，用当次 requestId 取请求用量概览，只看 `overview.webSearchHandling`、`overview.webSearchProviders[].type`（期望类型按被测目标确定）、`overview.webSearchCount`、`overview.webFetchCount` 等最小非秘密字段，核对实际提供商和次数；再按协议返回的工具结果确认调用方确实拿到了搜索内容或正文。HTTP 200 或出现工具调用项不单独证明链路已按预期完成。官方说明见[web-search](https://cch-plus.com/zh-CN/docs/providers/web-search)和 [Keenable MCP](https://docs.keenable.ai/mcp-server)，文档不代替现场证据。
- 请求覆写只改自有规则，不把继承规则复制成本级或绕过上级锁。CLI 0.1.3 历史样本允许不存在 ID 通过 validate，当前未复测；验证成功不能证明 ID 存在或锁行为正确。历史修订恢复是写入新版本，不是回退指针，须另核授权。
- 服务端 1.0.15+build.56（2026-11-21，CLI 0.1.4）：直接改全局余额与倍率探测任务 `upstream_probe` 的调度曾返回 422 `30111`（由 owner page 决定）；改系统设置 `upstream_probe.interval_minutes` 后，`global:*` 生效 60 分钟、任务重算为 `@every 1h`。仅在当次契约与现场证据支持、且明确授权写该全局设置并发现生效值与目标不符时才写，回读设置和调度；不写固定延迟，不改供应商模型测活任务。
- 判读账单与路由前核生效值及其来源，不凭版本推断升级结果；不凭倍率配置或单次探测推断排序、计费或全部 key 的测活行为。
- 做入站与出站对照前，按当前契约分别核对请求归档与尝试记录，确认所需正文存在及是否截断；不得把缺失或截断的正文当作完整报文。
- 服务端 1.0.14+build.53（2026-11-11 只读）：当时仍有组织 `ratio.enabled/auto_apply`、排除名单和全局间隔；30 分钟是当时现场值。
- CCH 0.9.0 与 CCHP 1.0.13 的差异只作线索，不跨系统照搬策略。

<!-- END cchp-common -->

## 部署与升级

Docker Compose 部署按[官方说明](https://cch-plus.com/zh-CN/docs/installation/docker-compose)执行，属主与运行角色保持隔离：`migrate` 是独立的一次性服务（`entrypoint=/usr/local/bin/migrate`、`command=apply`），用数据库属主密码执行迁移并重设受限运行角色的密码；`cchp` 只用该受限角色连接数据库，不把迁移写进 `cchp` 的启动命令。升级前先备份数据库和部署目录的 `.env`（含密钥，放受控位置、不展示内容），记下当前版本；更新 `compose.yml` 时只向 `.env` 补新增变量，不用新样例覆盖原文件，按目标版本发布说明和现场拓扑确定升级顺序，符合官方单机流程时沿用 `docker compose pull && docker compose stop cchp && docker compose up -d`。确认 `migrate` 为 `Exited (0)`、`cchp` 为 `healthy`。迁移只向前执行。旧版与迁移后的数据库不兼容时，按官方流程用升级前的备份恢复。

使用 PgDog 或 PgBouncer 连接池部署时，`DATABASE_DIRECT_URL` 必须直连 PostgreSQL 实例；原本已直连且未配置该项的不额外设置。v1.0.19 起网关与控制面在启动时校验该地址，误经连接池会拒绝运行。

自动更新用官方 Watchtower 叠加文件，把 `migrate` 与 `cchp` 放进同一 scope，并同时开启 `WATCHTOWER_INCLUDE_STOPPED` 与 `WATCHTOWER_REVIVE_STOPPED`，让已退出的 `migrate` 也用新镜像重跑；已有同 scope 的 Watchtower 实例时，官方做法是给该实例补上这两个变量，并让这两个容器处于同一 scope。只有两容器都被该实例监视、依赖可被识别时，Watchtower 才按官方顺序先停止 `cchp`、再用新镜像执行 `migrate`、最后启动 `cchp`；这是更新器的启动顺序，不是 Docker Compose 原生 `service_completed_successfully` 的等待语义，也不能代替迁移成功验收。验收分开核 `migrate` 的镜像与退出码、`cchp` 的 `/readyz`；目标镜像确有未应用的必需迁移时，只重建运行中容器的工具不会重跑已退出的 `migrate`，`cchp` 可能已起进程但 `/readyz` 返回 503，此时不能凭旧的已退出 `migrate` 容器断定迁移未应用，要结合迁移账本与就绪状态判断。启用前核对同一实例还管理哪些容器、哪些必须保持停止，以及实际依赖标签和作用域；确有需要隔离的管理策略时，按同一方案同时给 `migrate` 与 `cchp` 赋独立 scope，并由管理该 scope 的 Watchtower 实例监视两者，该实例自身也须带同一 scope 标签；只给容器加标签而没有对应实例时，它们不在任何实例的管理范围内。带 scope 的实例只管理本 scope 的容器，默认无 scope 的实例只管理无 scope 的容器，两者各自负责自己的范围。依赖检测见 [Watchtower linked containers](https://watchtower.nickfedor.com/v1.25.0/advanced-features/linked-containers)。

升级到 [v1.0.19](https://cch-plus.com/zh-CN/release-notes/1.0.19) 后，HTTP 503 的 `20036`–`20038` 属配额状态与密钥校验故障，检查配额与鉴权存储及告警匹配，不归因上游故障 `20001`。外部监控若按 `20001` 或 `10016` 识别存储故障，应补充纳入这三个错误码。

升级到 [v1.0.17](https://cch-plus.com/zh-CN/release-notes/1.0.17) 时，如使用新插件系统，须同批部署 `plugin-runner`（Compose 为 `cchp-plugin-runner`）。`media` 可选，未部署时图片原样转发。分离部署时 worker 不晚于网关升级。升级前核对旧插件依赖。自动执行的数据迁移会退役旧插件，移除相关覆写、设置、任务及自定义角色和管理令牌中的旧插件权限。`migrate contract` 会删除旧表并提高兼容性下限，须获授权且所有实例已升级到目标版本后才能执行。若错序导致计费调整失败，待所有 worker 升级后先用 `gateway billing usage-adjustments` 预览，获准补记时才加 `--apply`。

## 本组织写入约定

以下不是平台约束，用户当次的明确要求优先。

在 CCHP 与 CCH 两侧写入或对齐前，按授权范围完整比对来源侧生效配置与目标侧当前配置的非秘密字段，至少核对适用的会话复用、优先级、启用状态、网站、模型和路由。冻结差异清单后再派发写入。同一对象由同一接口支持同时修改的字段合并为一次更新；必须分接口或分步写入时，按各自契约依次执行并回读。

- **新增供应商与 key**：在授权范围内先核现有供应商、端点、key 及其实时优先级，再定目标；只对执行确实缺少、或须用户取舍的项一次问齐，其余按本条和下列约定直接执行。
  - **新建供应商**：需要供应商名称、API Base URL 和上游协议；网站地址是可选字段，与 Base URL 分开，用户说明两者相同时同值填写，未给就留空。按当次 `cchp schema` 依次 `createOrgProvider` → `createProviderEndpoint` → `createProviderKey`，每步回读后再进下一步。
  - **给已有供应商加 key**：现有供应商和端点能唯一匹配时，直接沿用已核的网站、Base URL 和协议，不再向用户索取，只建 key。匹配不唯一时才问。
  - **协议**：依据已核的上游资料、用户给出的信息，或能唯一确定的现有兼容端点；域名不是协议证据。
  - **模型白名单与分组**：两者是不同字段，分别确定。能按所属厂家和本组织同类现有 key 唯一确定的直接沿用；样本冲突时，只问会影响本次写入的差异。白名单写目录模型名；上游实际目标 ID 与目录名不同时，按已确认的精确映射在当次契约支持的 provider 或 key 现有作用域（如 key 的 `model_redirects`）补重定向并回读，保留目录白名单，不从同类 key 推测上游专属别名。获准且使用真实凭据时，可用 `previewProviderModels`、`getRequestOverrideRuleSets` 等官方只读预览核对；上游同时列出两个名称不证明二者等价，也不单独说明需要重定向。占位 key 不发请求、不测活，映射缺证据时只暂缓重定向，不阻塞其余已确定的设置。
  - **凭据**：用户说先用占位时，自拟可辨认的非秘密串，按〈本端经验边界〉的占位 key 条款创建后立即停用并回读，不向用户索取字面值。真实秘密按〈安全与认证〉只用当次获准注入的变量，由可信进程按变量名读入并经 `--body-file -` 传入，不进参数、文件或输出，不让用户在对话里粘贴秘密。
  - **名次**：用户当次明确给出的优先级数值，或已核且适用的该实例排序约定，直接采用，不再套下列公式；只有需按名次换算且没有这类指定或例外时，才按公式计算。名次可由用户当次指示或已核的既有约定唯一确定时不逐次提问；公式与现场次序冲突、影响本次写入，且不能由当次授权或该实例明示的约定消解时，才报告并请用户裁定，其余已确定的设置照常执行。实例例外不写成全局约定，未获确认不改其他 key。
  - **回读与重跑**：逐项回读供应商、端点和 key 的非秘密字段、启停状态、优先级及倍率，再按会话复用和测活约定处理并回读；没有调用授权时报「配置已回读、链路未验证」。失败、超时或回包不明时先查实际对象，已建成的只补回读和后续步骤，不重复创建；回读不符就停止该对象并报告，相关读取或恢复条件不满足时只停受影响的操作。

- **名称与优先级**：key 名称用 `厂家-服务商`，不带数字；优先级 = 用户确定的名次 × 10 + 厂家位（DeepSeek=1、OpenAI=2、Claude=3、Gemini=4，名次从 1 开始）。增减服务商导致名次变化时，在授权内整体重排。这不证明调度行为。
- **倍率**：新建 provider 的 `cost_multiplier_ppm` 设为 1000000（1.0），不回改已有 provider；人工倍率只在 key 层调整。固定 key 手设倍率时保留现行 `upstream_probe.ratio.key_denylist` 防覆盖策略；其他方式及名单优先关系按当次契约核实，不推定唯一办法。
- **会话复用**：按实时优先级，优先级 1–9，以及 ≥10 且个位为 0 或 1 的 key（10、11、20、21……），在 `provider_key` 作用域显式设本级 `session.reuse_enabled=true`；其余 key（含 0、负数、12–19、22 等）显式设本级 `false`。停用但未撤销的 key 同样按上述优先级规则处理，不因停用一律关闭；撤销的 key 跳过。两类都写明确布尔值，不移除覆盖，不把无本级覆盖当作已关闭。写后回读本级值与生效值：两项均正确即一致；本级被上级阻断而任一项不符，或本级已正确但生效值不符，则报告人工处理，不强行改写；先核 provider × key 的组合，不假定下级 true 能抵消上级 false。
- **密钥管理入口**：控制台在供应商密钥的新增/编辑对话框设置会话复用（新增时展开 **更多设置** → **会话复用**，编辑时在 **会话复用** 分区，可选 **开启 / 关闭 / 继承上层** [v1.0.16+]），见[供应商密钥](https://cch-plus.com/zh-CN/docs/providers/keys#manage)。CLI 写入前按当次 `cchp schema updateProviderKey` 核对请求体；未提供会话复用字段时，用 `getConfigM2Page` 核对、`saveSystemConfig` 写入（scope=`provider_key:<id>`，body 的 `values` 写明确布尔），并复核这两个操作的当次契约。
  - 批量核对会话复用可用已审可信的 Agent-Sync 仓库中的 `tools/cchp-session-reuse.py`。无参只读；`--dry-run` 仍查询实例，但只预览写请求。两者和 `--apply` 都遍历列出的所有可见 key，不支持限定供应商或 key；当次授权须覆盖全部读取，单对象授权不得使用。另按当次 `cchp schema` 核 `listProviderKeyPage`，单页不完整或未就绪即停。
  - 获准的可信父进程按名用白名单注入 `CCHP_GATEWAY_URL` 和 `CCHP_TOKEN`；脚本仅在 CLI 子进程中将前者映射为 `CCHP_BASE_URL`，固定 `CCHP_CREDENTIAL_STORE=file` 跳过钥匙串探测。
  - `--apply` 重新查询，不受预览结果约束。仅当当次授权覆盖所有可能写入，且已另按〈恢复与链路〉逐项记录前态、确认可恢复并排除并发变更时才可用；脚本不记录版本，逐项写前只复查草稿。仅写判为需写的本级值，逐项回读本级和生效值；上级阻断导致不符的项交人工处理。上述契约、安全与回读要求不变。
- **供应商定时测活（v1.0.17–v1.0.18）**：升级会转换旧测活任务和设置。先用 `listProviderTestTasks` 查既有及迁移任务，再用 `getProviderTestTask` 核对详情，只维护归属已确认的任务。供应商有合格的启用 key 且确认没有对应任务时，才建一条。用 `listProviderTestKeyContexts` 查看各 key 的默认端点、模型和模板，再用 `listProviderTestTargetCandidates` 核实共同可用的模板、模型和目标资格。`createProviderTestTask` / `updateProviderTestTask` 均须提供 `name`、`cron`、`templateRef`、`modelName`、`prompts`，每条任务只用一个模型。每小时一次（`0 * * * *`），保持启用和不通知，用显式目标模式和 `selectedKeyIds` 选入该供应商下全部合格的启用 key。占位 key 替换真实秘密并启用后才加入。key 增减、启停或撤销后同步目标，回读任务及调度。所有合格目标之间没有共同可用的模板和模型组合、任务归属不明或出现新的取舍时，报告并停止相关写入。v1.0.18 起，定时测试跳过已撤销 key，继续探测由测试停用的 key，并在探测通过后自动重新启用；手动停用的 key 不受影响（[v1.0.18 发布说明](https://cch-plus.com/zh-CN/release-notes/1.0.18)）。维护 v1.0.18 的任务时先核对 `failurePolicy.probeAutoDisabledKeys`，保留任务已明确选择的行为；只有用户明确要求保持测试停用，才可设 `false` 并回读，不自行改写该字段或启用失败自动停用。不得自行拆任务、扩大目标、启用失败自动停用或立即运行测试。`upstream_probe` 单独用于余额与倍率探测。 [CLI 契约变更](https://github.com/CCH-HQ/cchp-cli/pull/14)
- **撤销删除的引用清理**：只移除本次 key 在 `upstream_probe.ratio.key_denylist` 的 ID，或本次 provider 在 ratio/balance 的 `provider_denylist` 中的 ID，不清理历史失效项。两类名单不混用。

## 隐私过滤

功能开关、替换方式、内置规则来源和界面操作见[官方说明](https://cch-plus.com/zh-CN/docs/operations/privacy-filter)；本端命令在 `cchp safety`（`privacy-settings`、`privacy-rules`、`test-privacy-filter`、`save-privacy-settings`、`preview-privacy-import`），字段按当次 `cchp schema` 核。

保存契约：GET 回读不能直接当 PUT 请求体——PUT 需 `settings` 与 `overriddenKeys`；`blockedKeys` 写入是布尔映射而回读是数组；`fieldOrigins`、`blocks`、`ruleErrors` 只读；保留 `enabledRuleIds` 等既有设置。写前读完整 `global:*` 设置，只在现有 `customRules` 上增删授权项；保存前先用合成样本对候选设置执行 `testPrivacyFilter`，确认规则可编译且命中范围和两种输出均符合预期；验证失败或无法验证就停止保存。用 `--dry-run` 核提交范围，保存后回读完整设置，确认未新增 `ruleErrors`，并用生效配置重测，不拿草稿冒充结果。仅新增规则时，回滚只撤销本次新增规则，不清空 `customRules`；涉及删除时，按〈恢复与链路〉核对前态和并发变化，恢复本次删除的规则，保留其他规则及其来源。

作用域：`overriddenKeys` 只列本级要覆盖的键，空数组为全继承；自定义规则沿作用域向上取并集，继承规则的 `origin` 仍是创建它的作用域。

自定义规则（Go RE2）：支持捕获组；是否可用按 `testPrivacyFilter` 的 `spans` 和两种 `outputs` 逐项核，`hit=true` 或只替换半段都不算通过；只用合成样本，`pattern` 不得含真实秘密或可识别片段。

- 赋值上下文里变量名、连接词与值之间用 `[ \t]*`，`\s*` 会跨行把下一行普通文本当值。
- 引号或反引号包住的值按成对引号分支整体捕获，有限字符集会把带空格、逗号、转义引号的值截成半段。
- RE2 不支持前后断言，主机、路径、查询的右边界要显式写，否则相似域名也被命中。
- 弱赋值语境（如「是」）与强赋值（`=`、`:`、JSON、「的值为」）分开处理；短值（用户名、短口令、数字 ID）脱离赋值上下文不保证命中，不为追覆盖放宽通配，也不按现场口令的字符排列写规则。
- `placeholder` 模式会连同句末英文句号一起替换，`obfuscate` 模式保留。

内置规则随服务端版本发布，没有独立规则包；用 `cchp admin about` 核对实例当前版本，查对应版本的官方发布说明，用 `cchp safety privacy-rules` 核对实际目录。判断是否最新时另核对应发布通道的最新发行。经验结论（2026-12-26，CLI v0.2.8 / 服务端 v1.0.19.324）：以上自定义规则写法与模式差异均按此版本实测。

## 用量与配额

用量报告同时给出原始 units 和按官方用量流程换算的 credit；查询限定组织、时间窗和条数，核时区，显式指定起止。写配额前核输入单位、精度及零/空值语义，不把 credit 直接填入 units；货币关系另核实例。

套餐扣费排障先核 LLM key 的扣费方式、持有套餐的适用范围、有效期、叠加或固定模式及限流回落，再关联请求与财务记录核对实际套餐和余额扣费，不能仅凭持有套餐或总费用判断来源。核对额度时分别确认单期总上限、自然日/周/月上限及其刷新时区和边界，不把请求时间窗、套餐有效期与额度刷新周期混为一项。v1.0.19.150/.168 的相关变化及套餐优先扣费修复见[官方发布说明](https://cch-plus.com/zh-CN/release-notes/1.0.19)，升级后仍以实例实际记录为准。

来源与许可：本端补充，保留历史精选改写的 MIT 通知，Copyright (c) 2026 the cchp contributors；完整许可随本包见 ../LICENSE.upstream.txt。官方技能的取阅方式见本文件〈现查资料〉，已核参考发行和历史来源见仓库 skills-sources.md〈cchp〉。
