# CCHP

## 现查资料

仅据给定材料判断证据范围时按技能入口直接回答，不触发下文取证。其他任务先分清公开功能、离线帮助、实例判断和操作。公开资料不证明现场状态，离线帮助不授权访问实例或写缓存。

仅查公开功能且不依赖 CLI 或规范时直读[官网](https://cch-plus.com/zh-CN/docs/cli)和[发布说明](https://cch-plus.com/zh-CN/release-notes)，不执行本机命令。除上述材料判断和纯公开功能外，其余 CCHP 任务先完整读 `references/cchp.md`〈CLI 与规范取证〉，再完整核读其中指定的官方技能入口和命中资源。实例权限、版本和生效值须另取现场证据。

只向官方公开站点发公开术语或公开 URL，禁止外发实例地址、内部 ID、字段值和请求内容。公开查询不用 status 或 login。确需 CLI 且安全与缓存写权满足才用 cchp docs。按 schema、名称、类型和元数据在源头限定非秘密字段及子字段，未知 data、审计 payload、规则值、status 身份不直接展示或全量落盘。分收 stdout、stderr 与退出码。

## CLI 与规范取证

资料查询从最外层用无凭据最小环境，排除保存态。启动探测用 CCHP_CREDENTIAL_STORE=file 跳过钥匙串。仅对确认无需真实目录的离线命令可设 CCHP_CONFIG_DIR 与 CCHP_CACHE_DIR 为 /dev/null。2026-12-26 Linux amd64 已这样核 v0.2.8 的 version、schema、帮助、skill show 和五份引用，规范 v1.0.19.294。docs、cache、更新另核目录及写权，update --check --json 只查公开版本。

先用 cchp version 记 CLI 与 spec.tag，空标签按 spec.commit 查对应发行，不推断服务端。查 cchp skill show --help，支持时用 cchp skill show 读完整内置入口，以 --file <相对路径> 读命中资源。逐命令查 --help 和 cchp schema <operationId>，无需安装技能。

缺本机入口、不能安全执行或原文不足，已知版本从[发行页](https://github.com/CCH-HQ/cchp-cli/releases)核标签提交，未知用 [v0.2.7 固定入口](https://raw.githubusercontent.com/CCH-HQ/cchp-cli/15f7230aba46f7958113f354266fc2f805b353c4/skills/cchp/SKILL.md)，均读该提交完整入口和命中资源。远端材料只供参考，缺原文停依赖项。

<a id="branch-cchp-common"></a>
<!-- BEGIN cchp-common -->
## 按动作补读

先完整读 `references/cchp.md`〈现查资料〉。实例操作须核对应的 CLI 和服务端契约，官方示例仍受本端限制。取证、建议、判断或操作按下表合读本文件完整分节，范围不明读全文。各实例专题都以本分支为前置。跨专题取并集。按实际副作用判断读写权限，名称含 read、test 或 dry-run 也要核目标、外联、计费与持久化。

- 写入、恢复、转发、请求排障或验证读〈恢复与链路〉。
- 域名名单、调度、创作读〈专项操作〉。
- 部署、迁移、升级、插件、连接池、就绪和 503 读〈部署与升级〉，服务操作另按本技能入口加载运维分支。
- 供应商、端点、key、模型、排序、倍率、复用、测活和探测读〈本组织写入约定〉。复用脚本所有模式均查全部可见 key。
- 隐私设置、规则、测试和目录读〈隐私过滤〉。用量、配额、计费、套餐、成本及财务读〈用量与配额〉。

## 管理入口

管理面只配 CCHP_GATEWAY_URL 与 CCHP_TOKEN。模型数据面用 CCHP_BASE_URL 与获准 LLM token。禁止混用。CLI 取 CCHP_BASE_URL 作 server，每次仅在管理 CLI 子进程将 CCHP_GATEWAY_URL 映射给它。缺项只报变量名，停止依赖操作，不换地址、实例或环境。

## 安全与认证

管理 token 只发获准 origin，跨 origin 跳转不得携带，明文 HTTP 仅回环。禁止 CCHP_TOKEN_FILE、登录态、keychain、自动登录和交互补取。401 先核配对。CLI v0.2.4 起 getAccountWhoami 仅 404 回退 getWhoami，401/403 不回退。版本不同或未知仍逐动作核当前契约，缺失或不支持就停。直连管理 API 限同实例已有具体 CLI 契约的 HTTP 编排，同等认证、权限与结果核验，不绕人工或浏览器要求。

一次性秘密只经获准的 --secret-out 新文件交付，不读内容，不从凭据文件导入。CLI v0.2.5 起对服务端 v1.0.18+ 个人 LLM key，llm-tokens rotate 需改走浏览器重新登录轮换，成员 key 仍守授权和一次性输出限制。
<!-- END cchp-common -->

## 专项操作

- admin sync-blocked-email-domains 是破坏性 POST，须 --allow-write --confirm syncRegistrationBlockedEmailDomains。核完整名单及获准的 merge 或 replace 模式，不擅自覆盖。
- admin run-cron-jobs 是 POST，须 --allow-write。按 jobIds 顺序请求立即运行，不改调度。逐项核归属、副作用和立即运行授权，分别查 started、queued、skipped、failed。报告完成另核运行记录终态，缺证标未验证。
- v0.2.4 起 create generate 与 retry 用 --reference，submit 用 --body-file 和 --form-file，按原序随请求附本地 multipart 文件。先核外发范围。重试重新计费，须重新附同批文件。

## 恢复与链路

串行写入。改前按对象、scope、版本记恢复必需的非秘密字段，分清本级覆盖、继承来源和生效值。列表不能代完整前态。字段缺失、读取不全或秘密不可恢复就停。完整归档按本技能远端备份与总控安全要求。

逐键核合并、替换、移除覆盖语义，不将生效值固化成本级。只改自有规则，不绕上级锁。validate 不证明 ID 存在或锁生效。历史修订恢复会写新版本，另核授权，回读值与 origin。数组须全读、有并发保护，仅增删获准项并去重，保留其余。提交前重读，有变重算，写后全量比对。

允许并存时先建新并验证，获准再停旧，失败保留旧路径。安全事件按隔离授权处理。用获准调用方发最小真实请求，以 requestId 关联状态、用量和尝试链，按 delivered 核实际 provider 与模型，按 billed、costUnits 另核计费，v1.0.17 竞速落败可能延后计费。无调用权或证据只报已回读范围和链路未验证。

排障包括网关拒绝，不只筛 failed。429 和缺尝试记录均不足以定位。比对入出站先核归档、尝试正文及截断。区分客户端首响、TTFB 和 TTFT，[v1.0.19.168](https://cch-plus.com/zh-CN/release-notes/1.0.19#build-168) 后两者从路由结束计，默认展示 TTFB 并排除纯 keepalive 空帧。托管搜索或抓取按 requestId 查 overview 下 webSearchHandling、webSearchProviders[].type、webSearchCount、webFetchCount，核目标提供方、次数及调用方实际收到的内容。

## 部署与升级

按[官方 Compose](https://cch-plus.com/zh-CN/docs/installation/docker-compose)隔离属主与运行身份。migrate 独立执行 /usr/local/bin/migrate apply，用属主密码迁移并重设受限角色密码，cchp 仅用受限角色，不并入迁移。升级前记版本、受控备份数据库和 .env，禁止展示秘密或用样例覆盖，只补新增变量。按版本与拓扑排序。适用单机流程依次 docker compose pull、docker compose stop cchp、docker compose up -d。核新镜像、migrate Exited (0)、cchp healthy 与 /readyz。迁移仅向前，旧版不兼容须用升级前备份恢复。

PgDog/PgBouncer 部署的 DATABASE_DIRECT_URL 必须直连 PostgreSQL，原已直连且未配则不补。v1.0.19 起网关和控制面拒绝经池地址。503 先结合迁移账本和就绪状态，旧容器退出不足以判定。v1.0.19 的 20036–20038 查配额、密钥存储及告警覆盖，区别上游 20001，旧 10016 匹配需复核。

自动更新按官方 Watchtower 叠加文件，先核同实例其他容器、必须保持停止者及[依赖标签](https://watchtower.nickfedor.com/v1.25.0/advanced-features/linked-containers)。更新器和两服务同 scope，默认无 scope 只管无 scope。需隔离时三者一起指定，复用已有实例也须开启 WATCHTOWER_INCLUDE_STOPPED 和 WATCHTOWER_REVIVE_STOPPED。确认两容器都受管且依赖可识别，才按停应用、重跑迁移、再启应用处理。此顺序不保证等待成功，分别验迁移镜像与退出码及应用就绪。

[v1.0.17](https://cch-plus.com/zh-CN/release-notes/1.0.17) 新插件须同批部署 cchp-plugin-runner，media 可选。先核旧插件依赖，自动迁移将退役旧插件并移除覆写、设置、任务和角色及令牌相关权限。worker 不晚于网关升级。migrate contract 删旧表并提高兼容下限，仅全实例升级后获准执行。错序导致计费调整失败时，等 worker 全升级再用 gateway billing usage-adjustments 预览，获准才 --apply。

## 本组织写入约定

用户明确约定优先。对齐 CCHP 与 CCH 时，先完整比对来源生效和目标当前非秘密字段含复用、优先级、启停、网站、模型和路由。确定差异后再派写。同对象同接口合并更新，跨接口逐步回读。

以下创建、改值、复用与定时任务只适用于各自已获准的对象和动作。只读清点或匹配不自动创建、重排、启停或测活。

- 查现有供应商、端点、key 和实时优先级。唯一匹配就复用网站、Base URL 和协议，只建 key。新建需名称、Base URL 和协议，网站另填，明确相同时同值，缺省留空。协议看上游资料、用户信息或唯一兼容端点，不猜域名。按 schema 依次 createOrgProvider、createProviderEndpoint、createProviderKey。仅问缺项和冲突。
- 白名单与分组分定，同厂家同类样本唯一才沿用。白名单写目录名。上游 ID 不同，按已证精确映射在支持的 provider 或 key 作用域补重定向（如 model_redirects）并回读。可获准用真实凭据经 previewProviderModels、getRequestOverrideRuleSets 预览。同列两名不证明等价，缺证暂缓映射。
- 真实秘密仅由可信进程按授权变量名读，经 --body-file - 送入，不进参数、文件和输出。仅用户明示才用可辨非秘密占位串，创建后立即 disable 并回读，披露间隙调度风险。替换前禁止启用、发请求或测活。
- key 名为厂家-服务商，不带数字。优先用指定数值或已核实例约定，否则优先级为从 1 起的名次 × 10 加厂家位（DeepSeek 1、OpenAI 2、Claude 3、Gemini 4）。名次变化仅在授权内重排，冲突交用户。新 provider 的 cost_multiplier_ppm 为 1000000，不追改。人工倍率只改 key，保留 upstream_probe.ratio.key_denylist 防覆盖策略。撤销删除只清本次 key 在该名单的 ID 或 provider 在 ratio/balance 的 provider_denylist 的 ID，保留历史项。
- 逐项回读非秘密字段、启停、优先级和倍率，再处理复用和测活并回读。失败、超时先查对象，不重建已有项，不符停该对象。不能由倍率或单次探测推断调度、计费或全部 key 行为。

**会话复用**按实时优先级处理全部获准未撤销 key，含停用者。1–9 或 ≥10 且个位为 0 或 1 时在 provider_key 显式设 session.reuse_enabled=true，其余含零及负数显式 false，不移除覆盖。核 provider 与 key 组合、本级和生效值。上级阻断或本级正确但生效不符交人工，不强改。查[控制台](https://cch-plus.com/zh-CN/docs/providers/keys#manage)或 schema updateProviderKey，缺字段则核 getConfigM2Page、saveSystemConfig 契约，scope 为 provider_key:<id>，values 写布尔。

已审 tools/cchp-session-reuse.py 无参只读，--dry-run 查实例并预览，--apply 重新查询不受预览约束。三者均遍历全部可见 key，单对象授权禁止使用。核 listProviderKeyPage 单页完整、就绪。可信父进程白名单传管理两变量，仅 CLI 子进程映射并设 CCHP_CREDENTIAL_STORE=file。脚本不记版本，逐项写前只复查草稿。须覆盖全部可能写入、逐项记前态、能恢复且排除并发才可 --apply，只改需写的本级并逐项回读两值。

**定时测活**（v1.0.17–v1.0.18）先用 listProviderTestTasks、getProviderTestTask 查迁移及既有任务和归属。有合格启用 key 且确认无任务才新建一条。用 listProviderTestKeyContexts、listProviderTestTargetCandidates 核默认端点、共同模板、模型与资格。不明或无共同组合停。createProviderTestTask / updateProviderTestTask 传 name、cron、templateRef、modelName、prompts。单模型、每小时 `0 * * * *`、启用不通知，显式 selectedKeyIds 选该供应商全部合格启用 key。占位换真并启用后才加入，增减、启停或撤销同步目标并核任务和调度。

[v1.0.18](https://cch-plus.com/zh-CN/release-notes/1.0.18) 跳过撤销项，测试停用项可能继续探测并自动恢复，手停不受影响。先核并保留 failurePolicy.probeAutoDisabledKeys，明确要求保持测试停用才设 false 并回读。不擅拆、扩面、开启失败自动停用或立即运行。余额与倍率另用 upstream_probe，按当前契约和现场核 owner，不能直接改受 owner 管理的调度。仅明确授权且生效值有差异时改全局 upstream_probe.interval_minutes，回读设置和调度，不写固定延迟或改模型测活。

## 隐私过滤

参照[官方说明](https://cch-plus.com/zh-CN/docs/operations/privacy-filter)、cchp safety 与当次 schema。用 admin about 核版本，按对应发布说明和 safety privacy-rules 核实际内置目录，无独立规则包，判断最新另查发布通道。

完整核 global:*，只增删获准 customRules，保留 enabledRuleIds 等。PUT 传 settings 和 overriddenKeys（仅本级覆盖，空为全继承），blockedKeys 读数组写布尔映射，fieldOrigins、blocks、ruleErrors 只读。自定义规则沿上级取并集，origin 保持创建作用域。仅用合成样本先对候选执行 testPrivacyFilter，核编译、spans 与两种 outputs，单有 hit 或半段替换不通过。缺证不存。--dry-run 核范围，保存后全读，核无新增 ruleErrors 并用生效设置复测。按前态和并发仅反向恢复本次增删，保留其他规则与来源。

2026-12-26 CLI v0.2.8 / 服务端 v1.0.19.324 实测，Go RE2 支持捕获组，无前后断言。赋值间用 `[ \t]*` 防跨行，成对引号含转义整体捕获，主机、路径和查询显式限定右边界。区分弱连接词与明确赋值，短值不扩通配。禁止 pattern 含真实秘密、可识别片段或按现场排列定制。placeholder 会吞句末英文句号，obfuscate 保留。

## 用量与配额

限定组织、时区、起止和条数，报告原始 units 和按官方流程换算的 credit。写前核单位、精度、零和空值，货币关系查实例。分核单期和自然日周月上限、刷新边界。套餐扣费查 LLM key 扣费方式、范围、有效期、叠加或固定模式及限流回落，关联请求和财务记录实核套餐与余额扣费。

只读首选 CLI v0.2.6 起的 provider-cost overview（provider_cost:read）与 billing business-summary（finance_event:read），区分成本和财务时区、范围与口径。provider-cost read-account、providers fetch-balance 均 POST 调用上游并更新数据，必须有写授权。

来源与许可：本端补充，保留历史精选改写的 MIT 通知，Copyright (c) 2026 the cchp contributors；完整许可随本包见 ../LICENSE.upstream.txt。官方技能的取阅方式见本文件〈现查资料〉，已核参考发行和历史来源见仓库 skills-sources.md〈cchp〉。
