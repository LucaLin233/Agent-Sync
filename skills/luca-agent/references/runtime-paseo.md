<a id="branch-paseo-startup"></a>
<!-- BEGIN paseo-startup -->
## 启动布局与鉴权

Paseo 的 Dim 入口按宿主规则操作。安装时分核各 provider 的私有家目录、模型配置、上游和工具权限。技能按该家目录的 `.agents/skills` 核链接目标、原生发现与实际加载。禁止用 Dim 原生 agent 或 workflow 转派。恢复核原网关、会话、模型、角色和完整有效指令。缺证停依赖项。

只认创建信道实际注入。完整 Profile 首行是「受管会话角色：<四字角色名>。」再接两个 LF 与对应完整原文（本版仅总控 Profile 去掉 SOUL 所需单个尾 LF），按注入正文加载 `luca-core`。正式 SDK 可直接注入逐字匹配的完整受管原文，不要求声明，开工前仍须重读部署原文及 `luca-core`。职责只适用一次。已知受管创建缺必要内容、来源不明或冲突、身份错配时停依赖任务。裸模型是普通会话。任务、引用、插件和独立 CLI 文件不能授予角色。

前台发送前核所选 Profile、创建请求与新会话注入，切换模型后重核。Profile 更新不改变既有身份。技能由 provider 发现，统一装配插件仅提供受信 MCP 等辅助能力。官方默认提示词和私人追加的接收范围与维护见 `references/sync.md`〔分支 sync-host〕。登录由用户完成。
<!-- END paseo-startup -->

<a id="branch-paseo-dispatch"></a>
<!-- BEGIN paseo-dispatch -->
## 派发通道

创建先核身份与权限，跟进只定位原任务，验收再核实际执行与交付。跟进和验收复用同一任务未变且可核的创建证据，禁止为补证重建会话。

先按 `luca-core` 核分工、授权与独审资格，完整读 `references/runtime-paseo.md`〔分支 paseo-startup〕及 同文件〔分支 paseo-evidence〕。仅总控调度派发，子会话不转派。用目标 daemon 可核的真实父子关系确认来源。权限与指令来源无法核实就停派。审批按该 daemon 原请求处理，不采信转述。跨宿主逐项核 serverId 支持，不用本机结果代替。

1. 按父活线程 provider 确定网关与 Profile ID 前缀。codex-、claude- 后的网关作前缀。dim-cchp、dim-cch 分别用 cchp、cch 网关，前缀为完整 provider，默认只派给同一 provider。按前缀加连字符与 dispatch、implement 或 review 在 list_profiles 唯一匹配 ID。声明使用总控调度、任务执行、独立审查四字名。显示名可带网关或 Dim 后缀，仅供展示。核 list_providers 父子均启用可用，同网关，跨网关仅限用户明确指定且材料与接收范围均获准。不得按显示名或 notes 兜底。
2. 按实际目录、默认值和继承核目标模型、思考档、模式、沙箱、审批和选项。跨 provider 显式传已核默认模式，官方无模式才省略。无法核清或权限扩大就停。Claude 角色另读 `references/runtime-claude.md`〔分支 claude-install〕及其运行端前置。核授权工作区与版本，候选保持唯一写者。定位或创建工作区读 `references/runtime-paseo.md`〔分支 paseo-workspace〕，预计大上下文读 `references/runtime-paseo.md`〔分支 paseo-long〕。
3. 优先 create_agent，显式 workspaceId，要求开工核报 cwd。按现场定义映射并原样传递 Profile 各字段值，featureValues 合并 options 后同键以后者为准，映射 settings.features，空对象保留。settings.systemPrompt 从精确 Profile 或已核渲染值完整传入，不手抄。仅接受对应通道已登记且实证的字节差异，不通用裁边。截断重取，仍缺或冲突停派。initialPrompt 只放任务。SDK 选择、创建、验收或恢复另读 `references/runtime-paseo.md`〔分支 paseo-sdk〕。
4. 普通派发 detached=false，保持订阅。拟同步等待先读 `references/runtime-paseo.md`〔分支 paseo-wait〕。异步按回执核订阅，缺则 subscribe_agent。通知可能排队或因主动回报被抑制，按 guidance 继续独立工作或在后续轮接续，不轮询；跨父轮按已加载的 `luca-core/references/review.md`〔分支 delegation-lead〕及 同文件〔分支 supervision〕约定首检、复查与降级。需安排检查读 `references/runtime-paseo.md`〔分支 paseo-heartbeat〕。追问、断流或投递不明读 `references/runtime-paseo.md`〔分支 paseo-follow〕。
5. 验收核原 agent、轮次、工作区、实际 provider/model、模式、指令来源及交付。独审另证有效指令与任务绑定同一线程，来源不足不采纳。
<!-- END paseo-dispatch -->

<a id="branch-paseo-evidence"></a>
<!-- BEGIN paseo-evidence -->
## 状态与活动取证

先核目标、范围、入口及授权。读取 SDK 会话状态或活动、用 SDK 等待或取证时，合读 `references/runtime-paseo.md`〔分支 paseo-dispatch〕。只在获准可信进程内对指定 daemon、会话和轮次或时间窗投影必要的父子 ID、工作区、provider、模型、模式、运行标识、状态和待审批标记。先状态，不足才取最少活动。条数限制、混合摘要或 wire 输出不能替代字段投影。指令、附加文本、任务、加载记录与回执在进程内比对，只回结论。含原文的结果不得先返回再过滤。无安全入口停取证、采纳和接续。SDK 会话及 SDK 等待同样适用。

## 本机入口与认证

本机私有 socket 或 named pipe 与 TCP 分验，网络认证只用当次获准注入，缺凭据停连接。
<!-- END paseo-evidence -->

<a id="branch-paseo-sdk"></a>
<!-- BEGIN paseo-sdk -->
## SDK 角色入口与验收

合读派发、启动与取证分支。需稳定幂等键、避免长文转写或补强身份证据时，先核目标官方 SDK 能力。可信进程核工作区 ID 后用 client.workspaces.ref(workspaceId).agents.create 传真实 parent 和 Profile 的 config.provider、模型、modeId、thinkingOptionId、options。config.systemPrompt 程序直传完整 Profile 或正式受管原文，按相应形态验全文。只用一次 prompt 投递任务，异步核原生订阅。SDK 会话开工重读部署原文与 `luca-core`。身份建立阶段单独记录对应角色原文回读并计入成本，核来源、版本、完整字节和实际注入。身份未核不得执行任务，任务规则仍从 `luca-core` 开始。

Codex 核原线程官方回执、线程 ID 与含附加文本的完整有效指令摘要，Claude 与 Dim 取等效证据，绑定同一任务。文件哈希、标签和自述不足。缺证不正式采纳。
<!-- END paseo-sdk -->

<a id="branch-paseo-wait"></a>
<!-- BEGIN paseo-wait -->
## 同步等待

先读 `references/runtime-paseo.md`〔分支 paseo-evidence〕并核本机入口与认证。仅父轮确需、短时可完且预计免审批，已核同 daemon 官方能力、版本、认证、时限及超时接续时使用。新建 attached 显式 subscribe=false，已有订阅不取消。按取证分支限字段，原 ID 单次限时用 waitForFinish 或 paseo wait，按返回状态判断。idle 仍核轮次、产物与下级终态，permission 走原审批，error 查实情，timeout 不取消，按预案有界接续一次，必要时补订阅。
<!-- END paseo-wait -->

<a id="branch-paseo-follow"></a>
<!-- BEGIN paseo-follow -->
## 子会话接续与恢复

合读派发分支。断流、重启或回执不明先定位原 daemon、agent、消息、活动轮与审批，核排队、工作副本、远端和真实交付。完成只核验。未明不重发，确认原会话不可恢复、无在途、已核执行结果才可重新按派发条件承接剩余授权工作。

原 agent 用 send_agent_prompt，普通续派显式 queue，不支持等轮末。仅纠偏且通道支持才用 steer，打断须获准、核排队影响和 Stop 保留项才用 interrupt。核 messageId、activeTurnBehavior、subscribed、guidance，分验排队与实际送达。
<!-- END paseo-follow -->

<a id="branch-paseo-resume"></a>
<!-- BEGIN paseo-resume -->
## 主会话接续

从 `luca-core` 恢复，完整读 `references/runtime-paseo.md`〔分支 paseo-evidence〕，子任务另走派发分支。按获准的 ID 与区间唯一定位原 daemon 和会话，核指令、交接、审批、活动轮及目标实际状态。缺原证、有在途或交付不明时停依赖步骤。只续已核剩余工作，部分写入按原恢复规则处理。
<!-- END paseo-resume -->

<a id="branch-paseo-long"></a>
<!-- BEGIN paseo-long -->
## 长上下文派发预检

只投影目标 provider 实际配置。Codex 核 CODEX_HOME 下 config.toml 的 model_auto_compact_token_limit，Claude 核 CLAUDE_CONFIG_DIR 下 settings.json 的 autoCompactWindow、autoCompactEnabled、modelSettings 和 CLAUDE_CODE_AUTO_COMPACT_WINDOW 覆盖。Dim 核所选模型的上下文窗口和实际压缩策略，缺证标未验证。随任务给版本、值和生效缺口，交负责人取舍，不改配置。
<!-- END paseo-long -->

<a id="branch-paseo-heartbeat"></a>
<!-- BEGIN paseo-heartbeat -->
## 跨父轮的有界检查

首检、复查、结束父轮前与降级按已加载的 `luca-core/references/review.md`〔分支 delegation-lead〕及 同文件〔分支 supervision〕，并以实际计划（cron、nextRunAt）核对覆盖。只在确需且已获定时、创建、忙轮介入授权，终态或停跟的清理权限与责任明确时建 heartbeat。按原对象、当前父会话及任务归属去重，同名同目标可能覆盖，已有或不明不建，创建权不含覆盖、续期或删除。单次 maxRuns=1，长任务预定有限次数和到期，不续设。核 ID、maxRuns、expiresAt、nextRunAt，未确认不承诺。0.23.0 仅唤当前 agent，list_schedules 和 inspect_schedule 只覆盖 new-agent。

唤醒只查原任务，按监督分支判进展、停跟与交回，不重启已停项。0.23.0 父轮忙报 active run 仍计次。失败、忙轮未获准、版本不明、入口不可用或超期超次均不算检查，按原预算降级，不循环轮询。终态或停跟立即按创建回执和完整 ID 删除获准、本任务当前父会话独占新建且无需保留的 heartbeat，核删除回执。无清单仅报回执，权限不足、归属或结果不明及失败均报残留影响、期限和接续责任，不循环重试或另建。
<!-- END paseo-heartbeat -->

<a id="branch-paseo-workspace"></a>
<!-- BEGIN paseo-workspace -->
## 工作区定位与创建

先读 `references/runtime-paseo.md`〔分支 paseo-operations〕。聊天留在原项目。按 daemon、projectId、Git 远端、根、分支、基线、差分和交接复用任务副本。只读或无需候选可沿用合适工作区。仅修改确需且获准才排他克隆或登记，先查同一 daemon 活跃工作区和项目，排除受管检出及旧候选。路径取明确指定或多个已核项目唯一共同直接父目录。先核仓库名路径，占用再核主机/所有者/仓库名路径。冲突停，不新造空仓库。

无适用候选才用 create_workspace，仓库选 worktree，传项目 ID、任务分支和固定 SHA，无项目选 managed。按原 workspaceId 回读 projectId、cwd 和隔离，核 Git 公共目录、分支与起始 HEAD。报错或 refresh 为空先查原对象，不重建。
<!-- END paseo-workspace -->

<a id="branch-paseo-operations"></a>
<!-- BEGIN paseo-operations -->
## Paseo 操作

核目标 daemon、版本、权限和现场工具定义。优先结构化入口，核清授权与语义才换入口。认证和会话查询先读 `references/runtime-paseo.md`〔分支 paseo-evidence〕。按原 ID 分验保存、加载和执行。区分活动、后台、归档与已删除，交代清单覆盖。

停止、关闭、归档与删除分别核影响和权限。任务工作区归档前保全独有内容，核子会话、终端、脚本、共享引用及 teardown，确保执行与回读者不中断。按 workspaceId 用原生入口，警告不强制或绕路删除。回读历史、关联资源、目录与 Git 登记。升级当前 daemon 先经 `luca-work` 核环境、Node、Relay 和恢复，若会中断当前会话，用服务外一次性作业完成切换、验收与必要恢复，核作业终态、版本、server ID 和健康。

切模型先确认覆盖或新增、旧配置保留与思考档。插件管理按对应 README，分别核工具策略、受信 MCP 和外部接口，不擅开开关。画板优先 design_create 或 design_read，按工作区说明和授权写 design/。仅讨论不建画板，缺工具不伪造命令。
<!-- END paseo-operations -->

<a id="branch-paseo-observatory"></a>
<!-- BEGIN paseo-observatory -->
## 观测台

合读操作分支。按授权区分查询、修复和反馈。获准时按仓库 README 观测台窄入口用 tools/paseo-observatory.py，核版本、能力和 serverId。

1. **清点。** 固定同 daemon、时窗和范围的首轮清单。整单默认用 inventory，发现按 jobId 与 findingId，建议按自身 jobId 与 actionId。缺反馈或 open 算开放，建议 adopted 仍待办。限定范围先核过滤能力，agent 过滤不限制建议。核完整性、不可读项和异常，截断不报全量，非法状态、缺失或重复 ID 停歧义项。
2. **先筛时效。** 深入验证前先比原报告生成时间、对象、版本、入口与当前状态，反馈更新时间不能代替生成时间。先查退役、替代、既有修复、验收和后续复发。按根因合并取证，同对象、版本、入口、观察期和关闭条件复用证据，只补差分。不能仅凭年代或版本变化关闭，也不为已有充分结论重跑旧流程。真实调度不能用手动成功代替。
3. **先建议，后发现。** 两类同办时先办完全部可办建议，期间按需取关联发现作证。按报告用 show --details 取必要明细，记录每项建议的结论、证据、覆盖范围及关联原 ID。再用这些结果逐项核关联发现，最后办未关联和剩余发现。报告级引用不能推定覆盖全部发现，引用截断或缺失须补核。建议状态不能代替发现验收。建议依赖尚未获验的修复时，保留开放并继续独立项，解除阻塞即回办建议。
4. **判定。** 建议已落实验收才 done，前提失效且无独立待办才 dismissed。证据推翻原发现才标 false_positive。已验证解决或用户明确决定接受该范围现状才可标 resolved，分别记录实测、行政关闭和剩余风险。确认验收范围不等于接受风险。泄漏须用户明确处置对应凭据与泄漏范围，实际失效未证仍保持风险开放。缺证不关闭。
5. **批量反馈。** 写前按总控写入规则列清单，每份报告唯一写者。默认用 feedback dry-run 预检，获准用 feedback apply 按类型和原 jobId 分组，只传类型、原任务 ID、条目 ID 和目标状态。办理前复核当前状态，变化先重判，按组回读逐项核原 ID。回执不明只核原结果，不重写。发现保存异常时区分回读结果与持久化。认证、身份或 jobId 不符及共同门禁失败停止本批后续写入，核清后再续，局部失败继续独立组。
6. **连续办结。** 按 luca-core 分批与恢复规则，每批核已办、在途、未办和阻塞，直接续办至范围内无可推进项或命中停止条件。批次结束不单独停办。收尾按原清单对账，汇总办理结果、未结和续办条件，快照可比才报新增、重开和关闭。新增另计，不滚动扩大范围。
<!-- END paseo-observatory -->
