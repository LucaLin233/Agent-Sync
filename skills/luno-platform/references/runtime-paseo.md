# paseo 叠加适配

分支为 paseo-operations、paseo-observatory、paseo-dispatch、paseo-startup、paseo-workspace、paseo-sdk、paseo-long、paseo-heartbeat、paseo-follow、paseo-wait、paseo-evidence、paseo-resume。paseo-startup 见平台入口及派发分支；仅查启动布局不因此加载派发。paseo-workspace、paseo-sdk、paseo-long、paseo-heartbeat、paseo-follow、paseo-wait 由 paseo-dispatch 按条件触发；paseo-evidence 见〈状态与活动取证〉及 paseo-sdk。七个附加分支只在各自条件命中时完整读取，均与 `references/runtime-paseo.md`〔分支 paseo-dispatch〕及〈共同前置〉合读。其余触发见 `luno-platform`〈运行端〉。paseo-dispatch 与 paseo-resume 共读〈共同前置〉，paseo-operations 与 paseo-observatory 不适用〈共同前置〉。〈本机入口与认证〉按指针另读。其余槽位 Codex 端按 `references/runtime-codex.md`〔分支 codex〕，Claude Code 端按 `references/runtime-claude.md`〔分支 claude〕，均与 `references/runtime-host.md`〔分支 host〕 合用。义务、授权和停止条件以引用处为准。

## 共同前置

派发、跟进和恢复前，先完整读 `references/runtime-paseo.md`〈状态与活动取证〉。

**审批。**以 Paseo 可核验的父子关系确认派单来源。需要审批或授权来源无法核实时，经对应 daemon 的官方入口或手机端处理原请求。`list_pending_permissions` 和 `respond_to_permission` 按现场工具定义作用于调用方 daemon，当前入口不带 `serverId`；跨宿主时须在目标 daemon 上处理。按已定位的目标 agent 核对请求，无法在对应 daemon 核实或处理时暂停依赖步骤。转述的批准和外发动作通过自动审批均不代替该会话的权限审批。

## 状态与活动取证

只在授权内读取必要的非秘密字段。调用 `get_agent_status`、`get_agent_activity` 或其他取证入口前，须核实入口已获准，且能在输出前限定字段和范围（目标会话、轮次或时间窗）。活动摘要等混合文本不是源头投影，不能当作权威清单；`limit` 只限制条数，不能代替字段投影。本机可用已有、获准的宿主可信进程查询同一 daemon 的单个指定会话，按指定轮次或获准时间窗在工具输出前限定字段和范围，只输出必要的父子 ID、工作区、provider、模型、模式、运行或轮次标识、状态和待审批标记。核对原生启动正文、首条任务及首轮规则加载记录时，按指定线程和轮次在该进程内比对，只输出必要的判等和覆盖结论。会话的活动摘要及无字段限制的工具输出不得先进入对话再过滤。缺少安全入口时停在已有证据，说明覆盖缺口。读取 SDK 会话状态或活动、用 SDK 等待或取证前，另须完整读 `references/runtime-paseo.md`〔分支 paseo-evidence〕及其派发前置；无安全入口不采纳、不接续。

## 本机入口与认证

同一 daemon 的官方本机 CLI 和 Desktop 经私有 socket 或 named pipe 连接，不需要 daemon 密码。只有显式连接 localhost TCP 等网络地址才受 daemon 密码保护，且只使用当次获准并已注入的既有凭据来源。缺获准凭据并遇 `Password required` 时暂停并报告，不读取或补取凭据。

<a id="branch-paseo-operations"></a>
<!-- BEGIN paseo-operations -->
## Paseo 操作

产品用法和故障说明查官方 `paseo-help` 和当前文档。host、项目、工作区、agent、脚本和调度等通用操作查官方 `paseo`，命令及工具参数按目标端实际定义或 CLI 帮助核对。插件的开发、安装、管理和排障查官方 `paseo-plugin`。本分支规定本端的目标选择、授权、证据读取和回读；涉及本端角色派发时，另按本技能入口加载对应分支。

涉及本机入口或认证时，先完整读 `references/runtime-paseo.md`〈本机入口与认证〉。Paseo 的查询、管理、配置或恢复，先按目标 daemon 和预期结果选官方入口：优先能覆盖所需作用范围的结构化工具，其次用 CLI。选择前先核实目标 daemon 或宿主、版本、对象、所需能力以及认证和权限边界，再选择覆盖该作用范围的入口。遇到 403 时，在当前授权内依据可核的非秘密回执判断拒绝层，证据不足时标为未定位。入口缺失、语义不明或存在版本兼容差异时，查官方文档索引和当前工具定义，在目标环境读实际 CLI、子命令的 `--help`，按需核对相关配置；仍有疑问再比对同一版本的官方实现。只有在已核实同一语义，或没有可比接口但已核对候选入口能实现预期效果，且当前授权覆盖该入口时，才改走可用的 CLI 或另一种官方入口；不默认切换到另一 daemon，不绕过权限策略补齐操作，并从目标同一 daemon 回读实际对象和效果。CLI 与 daemon 的版本、权限和宿主选择按现场读取。

- **维护中的插件。**回答这两个插件的具体用法或排障时，按问题定位仓库真源：统一会话装配在受信配置存在且该 provider 有已启用服务时，于会话启动注入受信 MCP，服务开关在 Paseo 设置 → 插件 → Paseo 统一会话装配里选择，角色和技能由 Paseo 与 provider 原生提供，见 [统一会话装配](https://github.com/LucaLin233/Agent-Sync/blob/main/tools/paseo-agent-setup/README.md)；Paseo 工具箱的中文标题从设置 → 插件 → Paseo 工具箱开启，工作区用量在工作区面板与命令中心使用，宿主机资源在侧栏底部查看，见 [Paseo 工具箱](https://github.com/LucaLin233/Agent-Sync/blob/main/tools/paseo-tools/README.md)。两者都只作用于所选 daemon，连接哪个 daemon 就查哪个宿主；界面、数据口径和安装更新以对应 README 为准。
- **会话与工作区范围。**项目、workspace ID 和 cwd 分属不同层级，其中 workspace 是带 cwd 的稳定容器，可归属项目，也可是 Paseo 0.22.0 起的无项目 managed 工作区，`projectId` 可为空。会话还分活动、归档和后台，默认列表通常看不到后两类，按 ID 或显式包含参数才能投影出来。查询会话状态、活动或历史前，先完整读 `references/runtime-paseo.md`〈状态与活动取证〉。回读时交代实际覆盖了哪些清单和对象，从历史消息读取内容不因此获得新的操作授权。
- **生命周期与作用范围。**停止、关闭、归档和硬删除是不同层级的动作：停止通常只中止当前运行，关闭会结束会话运行时，归档把对象移出默认活动列表但保留可查记录，硬删除移除目标对象，历史和关联资源的保留范围以目标版本实现为准；具体语义和作用范围以目标版本的文档、帮助和实际状态为准，不按动作名称推测。归档会话或工作区可能连带子会话、终端或 Paseo 管理的 worktree；执行前按对象和作用域确认会牵连什么。归档后按原 ID 核归档记录；硬删除后在同一 daemon、同一权限范围内按原 ID 复核对象已移除。归档和硬删除都要按目标语义核本次操作涉及的历史和关联资源，不能只看活跃列表。只停止或关闭而按原 ID 仍能查到对象的，判断为实际停止、关闭或归档状态。
- **任务工作区归档与清理。**任务 worktree 归 Paseo 所有时，优先用当前版本已核的原生入口按单个 `workspaceId` 归档；独立 clone 或 build 已获准处置的，按精确路径处理。归档前核对关联会话、终端、脚本与 teardown 的作用范围及共享或嵌套引用，确保执行与回读主体不被本次归档中断；出现警告不自动加 `force`，也不改走直接删除。按原 ID、路径及必要的 Git 登记，分别回读归档状态和目录实际消失或留存；0.22.4 可出现归档成功但 teardown 失败，或共享引用使目录留下。如实回报剩余和恢复条件；本条不扩到现役或共享工作区。清理条件、授权与保全按 `luno-core/references/execution.md`〔分支 execution〕〈执行闭环〉及 `luno-core/references/execution.md`〔分支 writing-safety〕，不在此重复。
- **事实优先与生效判定。**以目标现场的可核证据为准，个例限于实测版本和入口。回执不明时从同一 daemon 按原对象回读，核对实际托管与运行状态（已落盘、已热加载、待重启或仍在途）。探测只核入口可用，目标会话实际使用按调用记录核验。证据分层与超时处置按 `luno-core/references/execution.md`〔分支 execution〕〈执行闭环〉。
- **升级当前 daemon。**升级当前会话所在的 daemon 时，交接复用已核实的目标、版本和入口，执行只补缺项以及临切换前会变化的状态。若已获准的升级会中断承载任务的会话，且适用入口已经核实，就由服务之外的一个一次性作业连续完成安装、切换、验收和必要恢复；满足切换前提即启动，只有真实维护窗口或协调需要才定时。作业终态和现场回读共同确认运行版本、同一 server ID 和健康状态；结果可从作业回读时不再另设心跳。升级前核对 daemon 实际运行的 Node 版本满足目标版本要求（Paseo 0.19.0 为 `>=22.16.0`），使用 Relay 时核对客户端与 daemon 配套；这些只作为升级条件，不改写现役配置里的固定版本值。预检与恢复沿用 `luno-ops`，不扩大重启授权。
- **设计画布。**用户要产出或比较可视化草图、线框、原型，或迭代现有画板时，若当前会话已提供 `design_create`、`design_read` 等设计工具，优先实际调用：新建设计先用 `design_create`，已有画板先用 `design_read` 读清单、评论和微调值，再按工作区 `design/README.md` 写画板。纯文字方案取舍、视觉方向讨论和按定稿实现页面都不触发这些工具；只在用户要求可视化产物且现有写入授权覆盖 `design/` 时写文件，纯讨论不擅自建画板。工具以当前会话目录为准。缺工具时，按已安装插件的说明核对工作区画布、agent 标签等注册条件；缺工具不是提示词故障，须分别核对两个入口：插件提供的 agent tool 受 daemon 的 agent 工具总开关 `daemon.tools.enabled` 和该 provider 的工具策略控制；旧版 daemon 只有 `daemon.mcp` 字段时按 `mcp.enabled`/`injectIntoAgents` 的兼容映射理解，任一为 false 即总开关关闭。内建编排工具（`create_agent`、`send_agent_prompt` 等）另受 `daemon.tools.groups.orchestration` 控制，与插件 agent tool 是不同入口。MCP 服务定义和注入范围仍按插件受信配置核对。这些属于配置状态，改动须由获准的负责人按显式授权处理，agent 不自行改开关。没有工具时，已有画布仍按 `design/README.md` 的文件方式工作并如实说明；首次使用由用户在应用里发 `/canvas <需求>`，agent 不得伪造斜杠命令转发。
- **前台直建与草稿 Speed。**桌面前台迁移验收先完整读 `references/runtime-paseo.md`〔分支 paseo-dispatch〕及其共同前置，并完整读 `references/runtime-paseo.md`〔分支 paseo-startup〕，从已核客户端选择已回读的 Profile，确认客户端把该 Profile 的 `systemPrompt` 带入创建请求、daemon 再注入，生效以新建会话的实际指令为准，注入值按〈Profile 参数与权限〉的口径与渲染值逐字核对；不能在启动前就把声明记为已生效，也不能从裸模型选择或缺少该字段的 Profile 回退成按角色 Profile 处理。角色正文在新会话中生效后，首条消息只写任务正文。Paseo 0.23.0 Web 中，草稿选择 Profile 后再切裸模型或 provider 仍会清空 `systemPrompt`。发送前应重新选择目标 Profile；客户端一并丢失 Profile 意图时，daemon 收到的请求与普通裸建相同。草稿中的 Speed 查询用该 provider 已登记的固定启动信息取得所选模型的能力，不建线程、不发送消息。Ultrafast 档位以实际 Codex 模型目录声明为准，没有声明时可能回落到 `default`。
- **模型切换确认。**调整总控或角色模型前先确认三件事：原地修改还是新增并行配置、旧配置是否保留为回退、目标 thinking 档位；确认结果写入变更单，不把「切换默认模型」擅自做成新增 Profile。
- **无项目 Codex 切换与持久化边界。**0.23.0 无项目 Codex 会话双向 `switchProvider` 后、发送首条消息前，目标线程的 `persistence` 可能尚未写入；会话信息此时显示待首条消息验证，而非缺失，但不据此断言所有 provider 均未发首条。首次交互后刷新按实际持久化核对，正文匹配才恢复匹配；已写入持久化但缺少角色正文仍按真实缺失处理，不得放过。
- **插件职责。**统一会话装配 `paseo-agent-setup` 的角色保护与角色配置校验是可选保护；角色正文与技能由 Paseo / provider 原生派发和发现承担，插件不替代原生派发，也不新增机制或授权。0.23.0 起，受保护宿主上的插件 RPC 与订阅默认需要 `daemon.manage` 权限；插件前端代码变更后需在设备上重新批准。
- **外部 MCP 入口。**Paseo 的 external MCP Server（daemon HTTP `/mcp`）供外部客户端调用 Paseo 顶层工具，默认关闭，独立于内部 agent 的工具开关。内部 agent 的第三方 HTTP/stdio MCP 可由插件受信配置统一装配并桥接认证。
- 观测台查询、清点、登记、反馈、关项判断、回读或调用其插件 RPC 前，另完整读取 `references/runtime-paseo.md`〔分支 paseo-observatory〕。

入口与语义参考：[文档索引](https://paseo.sh/llms.txt) · [MCP](https://paseo.sh/docs/mcp) · [CLI](https://paseo.sh/docs/cli.md)。
<!-- END paseo-operations -->

<a id="branch-paseo-observatory"></a>
<!-- BEGIN paseo-observatory -->
## 观测台

先完整读取 `references/runtime-paseo.md`〔分支 paseo-operations〕。

- **观测台关项证据。**只有在判断观测台（Agent Observatory）报告里的问题能否关闭或单独处理其改进建议时才按本段处理；常规状态查询、清点和独审门禁不变，不因本段新增审查阶段。按报告的 jobId 和报告内 finding id 定位（即 `observatory.insights.report`、`observatory.insights.feedback` 的输入字段）；界面没显示 ID 时，记下能唯一定位该报告与发现的 agent、生成时间和标题，不为此多设关项门禁。接报后先对齐原关闭条件、同一对象、适用范围（含改进建议）、版本或入口，以及报告引用的观察时段与现有证据覆盖的验收时段，核对最新可核实结论。用户明确作出收尾或处置决定时，先核决定覆盖的对象与风险范围及已有反馈授权，直接按该决定回填 `resolved` 并回读，结束对应条目的行政跟踪，并在既有交付记录中按已核实结论记明确认依据、实际证据边界和未覆盖部分；泄漏仍须满足下文凭据专有条件。重复报告已有收尾或风险接受时，旧决定仅在明确覆盖当前条目所涉对象与风险范围时可复用，决定范围未覆盖则不可复用；新凭据对象或新泄漏范围按新事实判断，需要用户明确处置；复用不扩大授权，也不宣称失效。用户明确确认验收范围时，只改变待验范围，仍须按新范围的证据逐项满足原关闭条件后才能关项。其次，已有证据符合当前原关闭条件时（含旧观察重报），直接复用证据回填并回读；报告时间更新但观察仍发生在修复前，且修复后的可核实证据覆盖当前验收条件时，同样直接复用，不据此认定问题仍存在。新报告只是重复引用旧观察或重复报告已有事项时，按关闭条件查既有同类关项和原关项证据；证据仍覆盖当前范围、版本或入口及关闭条件的，用当前条目的原始 ID 回填并回读，并沿用旧关项 ID、证据入口和适用范围，不重开已关结论。真实复发已被新证据核实时，按当前关闭条件补核受影响差分，不直接复用旧结论；证据仅部分覆盖时同样只补受影响差分。最后仅补可能改变当前关项决定的欠缺，同源材料在首次核对时集中提取并复用；日常问题只取最小实际证据，原判据要求真实调度时，手动成功只证明手动。再按事实分流：证据足以推翻原发现时，须记录可核的推翻证据，才可按授权标 `false_positive`；确认发现时在授权内修复，现场已达条件就直接核验，按原关闭条件及实际证据验收后才可按授权标 `resolved`；证据不足、关闭条件不清或有阻塞时保持开放，并写明继续条件。原始发现和改进建议分别按各自条件反馈：原始发现按上述条件区分 `resolved` 与 `false_positive`；建议已落实并验收标 `done`，前提失效且无独立待办才标 `dismissed`。这类行政关项不等于问题已修复、风险已解除或事实处置完成，事实处置和残余风险另按实际证据记录。关项回执须将「已验证修复关闭」与「用户接受现状关闭」分开写明，列出未复测的根因和后续复测触发条件，候选的保留、舍弃或提 PR 状态单独标注。历史凭据的「完成（接受风险）」须用户明确接受该条目所指凭据对象和泄漏范围的风险，才可按该处置决定回填 `resolved` 并记入既有交付记录；该状态只表示接受风险；凭据仍有效或未核实失效时，不视为风险解除，仍按 `luno-core/references/execution.md`〔分支 safety〕〈授权与安全〉对待；观测台行政状态与总控真实风险判断分别记录、同时成立，泄漏事实仍按总控保持开放。代理不得自行关闭泄漏条目，也不得以验收范围确认代替处置决定；风险接受不替代任何仍适用的授权、安全或验证。关项所需的通用验收、改进建议与原始发现的相互独立性按 `luno-core/references/review.md`〔分支 review〕〈复审〉，不在此重述。证据沿用〔分支 paseo-operations〕的分层，配置回读不冒充实际执行，未测阶段写未验证。改进建议和原始发现的反馈分别只在该建议自身的反馈入口和报告自带的 finding 反馈中按既有授权写入，并逐项回读。不另建账本、流程产物或普通状态关口。
- **观测台批量关项。**处理多条建议或原始发现时，总控调度先集中清点一次，固定该次已授权范围；处理仍按〈观测台关项证据〉的顺序逐项判断、写入反馈并逐项回读。具备独立验收条件的完整处理组按 `luno-core` 的主目标归属整组派发。应用和文件配置交编码实施，独立生产窗口、生产基础设施、权限变化或单独现场恢复交生产运维。执行者从必要取证、授权内实施、自验到满足关项条件且已获准的反馈写入和逐项回读整组处理。总控调度保留目标、授权、整合核验与须用户决定的事项，涉及独立判断沿用现有门禁。日常先处理建议项。接着定向核查仍开放的高影响或反复出现的原始发现。急需处置的高影响发现直接推进。用户明确指定范围时按该范围处理，不受默认顺序限制。按共同修复或可共用证据归并，优先处理可成批推进的高影响项。已有证据覆盖当前原关闭条件时直接复用，不重复核查实际生效值；只有不覆盖时才补核现有提示词、技能及实际生效值，且只有满足各自条件才共用证据。局部缺证、缺授权或异常回执只阻塞依赖项；同一组中受阻条目之外的独立条目继续推进，单组受阻时继续其他组。同一报告只有一个执行者写入反馈，其余执行者只在没有共享写冲突时并行。同组按既有反馈入口和已有授权，同一处理组内已具备证据和反馈授权、已按〈观测台关项证据〉达到可关条件的条目走现有 `feedback apply` 成批回填，并逐项核对工具回读结果，包括按新范围证据满足原关闭条件和用户明确作出的收尾或处置决定两种路径，使用各自原 ID。建议、原始发现、清点、汇报、回包和组结束都只是同批内的阶段，不构成收尾或暂停、另行确认的关口；建议处理完或一组阶段结束、回包后直接推进独立余项，单次已授权范围内的可推进项全部闭环后集中按组汇报关闭数、仍开放项和继续条件。容量、授权和停止仍按总控；已有授权不重复询问，不按单条另开轮次或逐条播报。

- **观测台插件 RPC。**当现有官方入口无法完成观测台清单查询、反馈或回读时，可在当次授权覆盖的本地环境使用已安装的官方 `@getpaseo/client`。从现场确认的 Paseo CLI 实际入口解析其 SDK 依赖，核对 daemon、SDK 与 Agent Observatory 的版本及插件接口。以下接口于 2026-11-25 至 2026-11-26 在 Paseo/SDK 与 Agent Observatory 的包元数据、导出和源码中核对到同一接口和 `features.plugins` 能力位，未连接认证或实测 RPC；日期只作取证记录，不作固定准入或行为选择依据，现场按目标版本与能力重核。由获准的可信进程用 `@getpaseo/client/node` 的 `createHostClient` 创建指向已核目标的客户端，调用 `client.connect()` 后确认 `client.getLastServerInfoMessage()?.serverId` 与目标一致，再用 `client.invokePluginRpc("agent-observatory", method, input)`。凭据只用当次明确授权且已注入的指定变量，禁止从配置或保存态取用。遇到 `Password required` 且缺少获准凭据时，暂停依赖调用并报告。
  - 清点观测台当前未解决项时，在同一 daemon 用 `observatory.insights.list({})` 查询未按 agent 筛选的当前清单。逐份可查报告按发现和对应反馈计数，无反馈或 `open` 计为未解决，`resolved` 和 `false_positive` 计为已关闭。改进建议按自身反馈另计。汇报查询时间、实际覆盖范围和已知保留限制。引用历史报告时，标明其统计窗口。用户追踪修复进度时，按同一 daemon、同一查询范围和状态口径，与可比快照按 `jobId` 与 `findingId` 对账；可比范围内增加的新报告照常计入。区分快照差异与已知动作，不凭首尾两点声称中间过程的逐次变化。基线足够时分别给出关闭、重开、新出现和当前开放数；证据不足时只报已确认的变动与当前覆盖，不另设账本或扩大取数。
  - 按 agent 定位报告时调用 `observatory.insights.list`，传 `{ agentId }`，从 `jobs[].id` 取报告 `jobId`。用 `observatory.insights.report` 传 `{ jobId }`，在 `job.report.findings` 定位 `findingId`。按既有关闭条件和实际证据确定状态，已有写入授权时，用 `observatory.insights.feedback` 传 `{ jobId, findingId, status }`，状态取值为 `open`、`resolved`、`false_positive`。在同一 daemon 用原 `jobId` 重查报告，逐项核对 `job.findingFeedback[findingId].status`。
  - 用 `observatory.insights.suggestions` 传建议自身的 `{ jobId }`，在 `job.report.actions` 定位 `actionId`。获准写入时，用 `observatory.insights.action-feedback` 传 `{ jobId, actionId, status }`，状态取值为 `open`、`adopted`、`done`、`dismissed`。在同一 daemon 用原建议 `jobId` 重查建议，逐项核对 `job.feedback[actionId].status`。
  - 已合并仓库的 `tools/paseo-observatory.py` 是本节的固定窄入口；动作、参数、清单与条目口径、方法与状态白名单、回环与 `serverId` 门禁、运行时版本与能力校验、凭据最小传递、响应校验、退出码和回退见仓库 README〈观测台窄入口〉。它不替代以上授权、条目判定和逐项回读义务，也不证明实际条目已验收。
  - 两个反馈接口只接收任务 ID、条目 ID 和状态。在可信进程内只投影所需的非秘密字段。关项证据、实际结果及逐项回读覆盖情况沿用本分支和〔分支 paseo-operations〕的口径向用户报告。写入回执不明时按原 ID 回读原条目，不重写，再按总控规则处理。
<!-- END paseo-observatory -->

<a id="branch-paseo-dispatch"></a>
<!-- BEGIN paseo-dispatch -->
## 派发通道

通用派发按官方 `paseo` 技能与现场 `list_profiles` 说明选取、转发 Profile（[上游 #14218](https://github.com/getpaseo/paseo/pull/14218)）。按 `notes` 选择、无匹配时发现 provider 只适用于通用派发，六角色派发按下文精确匹配。

- **原生角色派发。**现行六角色总控调度常规直接使用 Paseo 原生入口：读取目标 daemon 的 `list_profiles`（大输出中 `systemPrompt` 可能被截断），按〈选取角色 Profile〉和〈Profile 参数与权限〉区分字段映射与正文传递：`provider` 与 `settings`（`modeId`、`thinkingOptionId`、`features` 对应 `options`）逐项原样映射；`systemPrompt` 则从精确 Profile 或已核渲染值取得完整正文、原样传入，不由总控人工重写长角色正文。显式传已核的 `workspaceId` 和只含任务正文的 `initialPrompt`。常规仍优先原生 MCP；需避免长正文转写风险时，按〈SDK 角色入口〉改用官方 SDK，沿用原生订阅与现有验收，不引入封装或新机制。不再由装配插件提供 `dispatch_role`、创建前正文准入、内存准入表、随机 metadata 关联、30 秒等待或重载恢复逻辑；父会话身份、角色文本由精确 Profile、真实父子关系和工作区与原生工具回执核验，不强制投递前停止或逐字回读。普通原生 MCP 角色派发保持 attached（`detached: false`）并沿用原生默认订阅；需要无通知的独立会话时才用 `detached: true`，普通角色不得仅为省略通知改走 detached。创建、投递状态不明时按原 agent ID 与轮次核实，不盲重发；需要稳定创建/投递幂等键或正式 SDK 原文时按〈SDK 角色入口〉走官方 SDK，普通 `create_agent` 以当前原生工具 schema 为准，不假定它接受调用方幂等键。
- **其他入口。**普通会话和独立 CLI 按适用范围使用 Paseo MCP 的 `create_agent` 或官方 CLI/SDK；需要可核角色来源的正式审查或放行按〈SDK 角色入口〉核对官方 SDK 和有效指令证据。入口、Profile 或转发字段缺失时报告缺口，不改走 provider 自带子代理。独立 Codex CLI 和 Claude Code 默认使用已核 Paseo 通道，仅独立 Codex CLI 在用户当次明确指定时才可使用另经核准的原生六角色通道，并按 `references/runtime-codex.md`〔分支 codex〕〈派发通道〉核验。派发条件、角色归属和独立资格按 `luno-core/references/review.md`〔分支 delegation〕，负责人另完整读取 `luno-core/references/review.md`〔分支 delegation-lead〕；使用 Paseo 前按运行元数据核实会话归属、目标 daemon 和所需父子关系，归属不明或无已核通道时只停依赖该派发的步骤并报告缺口。选择或使用 SDK 角色入口、按 SDK 角色验收取证或恢复该类派发前，先完整读取 `references/runtime-paseo.md`〔分支 paseo-sdk〕。
- **角色入口。**在目标 daemon 登记 provider `<运行时>-<网关>`、角色 Profile `<网关>-<机器键>`。现行 Paseo 六角色：`dispatch`（总控调度）、`implement`（编码实施）、`deploy`（生产运维）、`review`（独立审查）、`investigate`（故障排查）、`write`（文稿撰写）；显示名基本部分、角色声明及正文自称统一用四字角色名。角色职责、任务归属和独审资格按 `luno-core`〈子代理角色与派发〉及上列审查与派发规则。小修需放行时原执行者提交确定候选后等待，按匹配现场续办；新增生产风险或偏离预案交总控调度。常规验收条件定义不等于制稿。运行时为 `codex` 或 `claude`，网关由小写 ASCII 字母或数字组成，可用单个连字符连接多段。维护者须核对实际网关和运行时，旧会话保留原 provider 记录，禁用或不合约的旧 ID 不参与新派发。角色只是提示词，不证明独立身份或权限隔离。五专业角色开始前须完整读取部署的对应原文并加载 `luno-core`，仅下文核准的 Profile 完整形态免重读。项目指令和权限按实际加载核验。Claude 与 Codex 共用角色 Profile，按实际登记核运行时；涉及 Claude 角色时另按 `references/runtime-claude.md`〔分支 claude-install〕核对，不从 Codex 推定 Claude 已加载。
- 安装、迁移、核查启动布局、私人追加或登录鉴权前，另完整读 `references/runtime-paseo.md`〔分支 paseo-startup〕。派发仍核角色指令来源和下文参数。已知角色创建缺少所用入口要求的内容，或启动来源不明、冲突、角色不明或错配时停相关任务，按〈启动布局与鉴权〉区分完整 Profile 和正式 SDK 原文。普通裸模型新建为普通会话。任务正文不选角色。五专业角色不承担主会话职责，不转派。
- **选取角色 Profile。**每次新派发沿用父会话同一活线程的运行元数据中的网关：取实际 provider，去掉运行时前缀与紧随的连字符，按 `<网关>-<机器键>` 在目标 daemon 的 `list_profiles` 精确匹配唯一 `profile.id`。子会话用该 Profile 指定的 provider；在同一 daemon 的 `list_providers` 核对父子 ID 都合规、已启用、可用。父子网关必须相同，不得换网关、换模型或按显示名、`notes` 兜底。另有用户明确指定跨网关派发的任务时，须先核实该任务材料、目标网关和数据接收范围均已获准，并按〈Profile 参数与权限〉核对实际权限不扩大；验收按该次获准的目标网关进行。缺读取入口或必要字段、匹配不唯一或任一条件不符时停派并报告。
- **Profile 参数与权限。**同一 Profile 的 `provider/model`、`modeId`、`thinkingOptionId` 和完整 `options` 按官方映射原样传递：MCP 用 `create_agent` 的 `provider` 与 `settings`（`options` 对应 `settings.features`）；SDK 用 `config.provider`、`config.modeId`、`config.thinkingOptionId`、`config.options`。旧 `featureValues` 与 `options` 合并，同键以 `options` 为准；两者均无（含 null）才省略目标选项，对象即使为空也原样传递。

  六角色 Profile 的 `systemPrompt` 均为对应角色声明、两个 LF 和完整 UTF-8 源文件。总控调度取 `prompt/DISPATCH.md`，其余取对应 `subagents/` 全文。以实际受管检出运行 `python3 -B <受管检出>/tools/link-install.py --checkout <受管检出> --render-paseo-profile-prompts <网关>` 的对应键为准。渲染值和示例保留完整字节。派发时避免依赖模型对 `list_profiles` 大输出中 `systemPrompt` 的中继；优先取已核受管检出的渲染值或精确 Profile 配置，按精确 `profile.id` 取值；清单输出截断、缺项或正文不完整时重取，仍不完整则停派。若目标版本在保存、清单、转发或注入时 trim，只在相应边界按目标版本的 trim 口径比较完整值；保存边界 trim 不等同实际错配，内部字节仍逐字核对。调用方从精确 Profile 取得完整 `systemPrompt`，分别原样传入 SDK 的 `config.systemPrompt` 和 `create_agent.settings.systemPrompt`。0.23.0 已修复跨主机 `create_agent` 丢弃显式 `settings.systemPrompt` 的转发（上游 [#14706](https://github.com/getpaseo/paseo/pull/14706)），但仍不解决漏传或人工转写差异；须按实际版本与目标核验。缺字段、正文截断或实际错配时停派；普通派发以所选 Profile 的显式参数传入为准，不强制投递前身份回读。MCP 的 `initialPrompt` 只包含任务正文。逐字核准的完整 Profile 以注入正文为准，仍按该正文加载 `luno-core`。正式 SDK 见〈SDK 角色入口〉。单句声明和任务首行均不能替代创建来源。

  显式模式须为目标当前官方模式目录中的受支持值。省略可选项时，按目标官方解析或目标 provider 的继承核实实际生效值。派发前比较父会话与目标实际生效的权限；即使 Profile 指定了另一网关，也按目标实际权限核对。跨运行时按模式、沙箱、审批和 provider 选项逐项核对，避免同名模式产生不同权限。子会话不得扩大父权限或绕过审批。无法核实实际权限或需要新授权时暂停相应派发，不猜模式或自动改为 unattended。
- 预计审查或长时任务会跨越较大的上下文窗口时，创建会话前完整读取 `references/runtime-paseo.md`〔分支 paseo-long〕。
- **工作区与 MCP 派单。**负责人按当前任务选择工作区，优先检查父会话已核实的 `workspaceId`。讨论、只读及无需在 Paseo 工作区形成或修改仓库候选的任务，可以在当前工作区另建子会话，前提是能在授权范围内访问所需对象和版本并完成任务。当前工作区不适用时，可选目标 daemon 上其他已核且获准的工作区。`workspaceId` 指定会话所在的工作区，`projectId` 指定工作区归属的项目（无项目 managed 工作区为空），实际读写路径和权限按任务授权核定，不能从父会话的 `cwd` 或项目归属推定。无仓库任务可用无项目 managed 工作区承载会话。

  同一任务已有合适的隔离 worktree 时，包括父工作区就是该 worktree 的情况，核对候选归属、分支、基线、当前差分和写入交接后可以沿用，保持单一写入者。续派原 agent 或另建 agent 接续，按〈追问或续派〉和〈断流或不透明回包〉处理。定位工作区或项目、登记或克隆主检出、创建工作区或核验新工作区前，先完整读取 `references/runtime-paseo.md`〔分支 paseo-workspace〕。

  派单要求 agent 操作前核实并回报运行目录与所选工作区一致。调用 `create_agent` 时显式传已核的 `workspaceId`。普通角色派发保持 attached（`detached: false`），`subscribe` 按〈时限与等待〉取值，不得为无通知改用 `detached`。创建后需要回读实际 `workspaceId`、`provider`、`model` 和生效模式（如 `snapshot.currentModeId`）时，按〈状态与活动取证〉在同一 daemon 用原 agent ID 核对；跨宿主时按目标 server 核对。官方明确无模式的 provider 以该字段为空为预期。正式独立身份、权限、沙箱、审批和恢复仍按本分支对应条款核验；普通派发以创建回执和原会话通知为准，不强制回读后再投递。
- **活线程验收。**角色核验字段以现场工具定义和实际输出为准，不得把某版本不存在的字段列为必需证据或伪造替代；MCP 缺少某字段也不等于整个通道不可用。普通角色派发按父会话网关组或该次用户明确核准的目标网关、精确 Profile、显式参数和实际 `provider`/`model` 回读验收，并核对目标运行时的角色指令来源；正式独立审查或放行需要独立身份证据时，可按〈SDK 角色验收〉取得可核的角色来源，也可采用其他等效且已核的运行证据，证明不足时只报「通道身份未验证」并停止正式采纳。启动参数、上游、模型或指令来源变化时重核。私人角色正文和绝对路径留在宿主侧。
- **非 Codex。**沿用该端已核官方入口、Profile 选择、启动核验和投递流程，核实际 provider、上游、模型及角色指令来源；上述权限、审批、工作区隔离与 Profile 合并规则不变。Profile 未设模型时从目标官方模型目录解析默认值。跨 provider 未设模式时，从目标 daemon 的已就绪 provider 条目核实默认模式属于受支持模式并显式传入，只有官方明确无模式时才省略。无法核实所需模型、模式或身份时暂停相关派发。编排工具不可用时，可核实等价已核 Paseo CLI 或官方 SDK 能读取目标 daemon 生效的同一 Profile，完整传递所需字段，且满足工作区隔离、启动核验及同一会话投递要求后采用。调用发出后失败或状态未知时，先按下述恢复规则核实原执行。
- **daemon 范围。**`list_profiles`、`list_providers`、`cancel_agent` 和审批工具按现场定义作用于调用方 daemon，当前入口不带 `serverId`；`get_agent_status` 支持 `serverId`。跨宿主须使用目标 daemon 上已核实的官方入口，支持 `serverId` 的状态查询和投递按已核服务器及 agent ID 使用。没有目标入口时只停依赖操作并报告通道缺口，不以本机结果代替目标或据此判断产品能力。
- **时限与等待。**启动按 MCP 或 SDK 对应条款核验，跟进按 `luno-core/references/review.md`〔分支 delegation-lead〕 的〈负责人：调用与采纳〉。总控与普通角色派发均使用 Paseo 原生入口，先判断父轮是否依赖结果，再按目标 daemon 的实际工具选择等待方式，不按版本号假定能力。

  - **选择等待方式。**先查当前会话的工具定义和可用的等待入口。只有父轮确实依赖结果、能在短时限内完成、预计无需审批，且派发前已有获准并核实的同 daemon 官方等待入口、实际版本、目标能力、认证方式和超时接续方案，才单次等待。Paseo 0.22.0 已从 `create_agent` 和 `send_agent_prompt` 删除 `notifyOnFinish`。参数按现场工具定义。派发按〈原生角色派发〉办理。拟同步等待时，在选定入口或派发前先完整读 `references/runtime-paseo.md`〔分支 paseo-wait〕。不考虑同步等待时只走通知后接续。
  - **通知后接续。**后台、较长、可能需审批，以及没有可用安全等待入口的派发，使用 attached 子会话并建立持久订阅。`create_agent` 对 attached 默认 `subscribe: true`，也可显式 `subscribe: true`。`send_agent_prompt` 不改变订阅，回执的 `subscribed` 须核对，需要时用 `subscribe_agent` 后补，`unsubscribe_agent` 和 `list_agent_subscriptions` 管理订阅。完成（settled 状态指 idle 且无活动工作或 PR watch）、错误、待输入/待审批和活动期间关闭的通知经 `agent-notification` 入队，投递请求设置 `activeTurnBehavior: "steer"`。父轮运行中时，可 steer 的 provider 可在下一步同轮接收，但不保证唤醒本轮。不能 steer 的 provider 由投递降级为 `queue`，只能在当前轮结束后读到更新，不应在该父轮内等待订阅。按现场 `guidance` 处理。父 provider 可 steer 时继续其他工作或结束本轮等待更新，不轮询刷状态。父 provider 不能 steer 时继续独立工作或轮末接续，父轮必须提前取结果时走已核官方等待入口或有界状态查询。父轮确需在本轮拿到结果时，仍须满足上述条件并按 `references/runtime-paseo.md`〔分支 paseo-wait〕 处理。触发检查时，先按〈状态与活动取证〉选择可限定字段和范围的入口，在已核服务器按原 `agentId` 和轮次核对状态。只有状态不足且活动入口满足相同条件时，才读取最少的相关活动。SDK 在此只用于等待和〈SDK 取证边界〉。若子会话在轮次中用 `send_agent_prompt` 主动回报，成功完成通知可能被抑制（`reportedToCaller`/report tracker），不能据通知缺失判定仍在运行。按原 `agentId` 核对原轮次和终态，再决定接续。排队消息持久化在 SQLite，daemon 重启后按历史恢复，后端按原 `messageId` 判重。这是后端恢复语义，不等于所有入口都能按 ID 重试。重启后按原会话、原投递和轮次核验，状态未明不重发。`queue`、`steer`、`interrupt` 的既有语义和审批边界不变。待审批按〈共同前置〉，纠偏按〈追问或续派〉，获准取消当前运行用 `cancel_agent`。 实现依据见〈通知与投递出处〉。

  父轮将结束且届时若仍无通知就需要检查时，先完整读取 `references/runtime-paseo.md`〔分支 paseo-heartbeat〕，再决定是否安排检查；未确认调度不承诺后台复查。

- 追问、纠偏、续派或处理子会话断流、不透明回包、投递或执行状态不明前，完整读取 `references/runtime-paseo.md`〔分支 paseo-follow〕。先核原会话、投递和实际执行，未核清不得重发或重派。

Profile 字段和工具范围以现场工具定义与 [SDK API](https://paseo.sh/docs/reference/sdk.md) 为准；角色选择、创建来源和 provider/model 回读为宿主适配。Profile 类型与工具注册的历史依据见仓库 platforms/paseo/README.md〈固定来源〉，不按版本选择行为。
<!-- END paseo-dispatch -->

<a id="branch-paseo-wait"></a>
<!-- BEGIN paseo-wait -->
## 同步等待

仅按〈时限与等待〉准入，不用等待工具发起派单。新建同步派发用 attached 子会话（`detached: false`）并显式 `subscribe: false`。已订阅会话回执不明时，先按 `references/runtime-paseo.md`〔分支 paseo-follow〕和〈状态与活动取证〉核对原会话、轮次与投递状态；符合原条件时可按原 ID 做一次有界观察，不为同步等待取消订阅、重投或重建。需要后续通知时可在派发后用 `subscribe_agent` 补持久订阅，该调用幂等且可跨宿主。可用的官方等待入口包括 SDK 的 `client.agents.ref(agentId).waitForFinish(timeoutMs)`，以及有对应能力的 CLI `paseo wait <完整 agentId> --timeout <正秒数> --json`。两者均观察同一 daemon 的原 agent，返回 `idle`、`permission`、`error` 或 `timeout`。CLI 以 JSON 的 `status` 为准，退出码不代表等到终态。`idle`/`timeout` 的 `message` 可能附带近期活动，`error` 可能带原文，只能在可信进程内按允许字段投影，不读全量输出。使用本机等待入口前完整读 `references/runtime-paseo.md`〈本机入口与认证〉。命令可用不证明认证成功，认证失败按该条处理。每次派发只限时等待一次。`idle` 只说明观察到的轮次已停，仍须在同一父轮回读本次轮次的产物或终态，并核必要的下级工作状态。`permission` 按〈共同前置〉，`error` 按原异常规则。`timeout` 不会取消任务，按预先方案对原 ID 做一次有界接续，不盲重投、不例行轮询，并写明有无已挂上的自然唤醒或获准 heartbeat。 [SDK 等待](https://paseo.sh/docs/reference/sdk.md) · [CLI 等待](https://paseo.sh/docs/cli.md)
<!-- END paseo-wait -->

<a id="branch-paseo-evidence"></a>
<!-- BEGIN paseo-evidence -->
## SDK 取证边界

对 SDK 会话以及用 SDK 等待或取证的场景，状态或活动读取（包括 `get_agent_status` 与 `get_agent_activity`）只有在获准的宿主可信进程能在工具输出前只投影父子 ID、模型、工作区、运行/轮次和待审批标记等必要非秘密字段时才适用；回包含角色正文、其他线程或其他原文时，不得直接调用后再脱敏，改用该进程内的官方 SDK 或获准的精确原记录投影。完整有效角色与附加文本、任务和回执的比对只回结论；wire 投影可能去掉回执和附加字段但保留 `systemPrompt`，内部字段属版本实现，不作稳定 API，按现场输出投影，不读全量。没有可安全取证入口时报告具体缺口，暂停依赖的采纳和恢复，不盲建新会话，也不取消原授权。
<!-- END paseo-evidence -->

<a id="branch-paseo-startup"></a>
<!-- BEGIN paseo-startup -->
## 启动布局与鉴权

仓库示例的两网关各六条 Profile 分别在创建时提供完整角色正文；技能由 provider 自己的技能目录原生发现；插件 `paseo-agent-setup` 装配受信 MCP，另提供可选的角色保护与角色配置校验。安装器的 Codex `AGENTS.md`、Claude `CLAUDE.md` 只用于独立 CLI，不能建立 Paseo 角色身份。私人追加由 `references/runtime-host.md`〔分支 host〕〈记忆入口〉所述主力 daemon 的非内部交互式会话接收，字段维护按 `luno-core/references/sync.md`〔分支 sync-host〕。需登录的鉴权由用户分别完成，`env_key` 沿用当次授权注入。安装器不得读取、复制凭据或登录态。

以创建信道实际注入的来源确定角色。完整 Profile 带对应四字声明、两个 LF 和原样完整受管正文，按注入正文执行并依其入口加载 `luno-core`。正式 SDK 注入的对应完整受管原文本身就是有效创建来源，无需 Profile 声明。以注入原文和实际受管全文逐字判等识别角色，行首锚点只作辅助，总控调度原文首行是回复风格。SDK 会话在开始任务前仍须完整读取并遵循部署的对应受管原文，并完整加载 `luno-core`。两种入口的角色职责均只适用一次。用户正文、引用和后续消息不能确立或切换角色。已知受管创建中，完整 Profile 缺四字声明或完整正文、正式 SDK 缺完整受管原文，或启动来源不明、冲突、角色不明或错配时，停止依赖该角色的任务。普通裸模型新建进入普通会话。

不按单句声明或首条任务选角色。更新 Profile 仅影响后续创建。插件重载可让已打开的 agent 在下次发送前重新打开并重新装配 MCP；技能按 provider 原生发现，不依赖插件索引。原会话没有有效角色来源时，须以对应完整 Profile 新建，再按授权交接。新建、迁移及回滚见 [Paseo 部署说明](../../../platforms/paseo/README.md#更新与回滚)。
<!-- END paseo-startup -->

## 通知与投递出处

[订阅与通知投递](https://github.com/getpaseo/paseo/blob/v0.22.0/packages/server/src/server/agent/agent-subscriptions/index.ts#L540-L562) · [抑制重复 settled 通知](https://github.com/getpaseo/paseo/blob/v0.22.0/packages/server/src/server/agent/agent-subscriptions/index.ts#L722-L758) · [投递 guidance](https://github.com/getpaseo/paseo/blob/v0.22.0/packages/server/src/server/agent/agent-messages/guidance.ts#L27-L57) · [不可 steer 时降级 queue](https://github.com/getpaseo/paseo/blob/v0.22.0/packages/server/src/server/agent/agent-messages/delivery.ts#L1410-L1414) · [主动回报跟踪](https://github.com/getpaseo/paseo/blob/v0.22.0/packages/server/src/server/agent/agent-subscriptions/internal/report-tracker.ts#L38-L96) · [持久队列恢复与原 messageId 判重](https://github.com/getpaseo/paseo/blob/v0.22.0/packages/server/src/server/agent/agent-messages/delivery.ts#L1390-L1440)

<a id="branch-paseo-long"></a>
<!-- BEGIN paseo-long -->
## 长上下文派发预检

- **长上下文派发预检。**预计审查或长时任务会跨越较大的上下文窗口时，创建会话前按目标 provider 的实际配置目录核一次自动压缩窗口，并把实际取值和版本随派单交代；普通短任务不为此逐次读配置，避免把一次性风险扩成每单开销。Claude 读该 `CLAUDE_CONFIG_DIR` 下 `settings.json` 的 `autoCompactWindow`、`autoCompactEnabled` 和按模型的 `modelSettings` 覆盖，并核 provider `env` 是否设置 `CLAUDE_CODE_AUTO_COMPACT_WINDOW`；Codex 读该 `CODEX_HOME` 下 `config.toml` 的 `model_auto_compact_token_limit`。目录取目标 daemon 上该 provider 已核的 `env`，不按当前会话的默认家目录推断，因为同一 daemon 上不同 provider 可能指向不同配置。取值语义按该运行时现役版本核对：Claude 的窗口扣减口径按现役版本核实，仓库文档记录的 2.1.332 实测只作历史取证，不写成固定阈值。字段缺失、低于该版本允许的最小值或无法确认各入口的覆盖关系与实际生效口径时，把核实到的字段和版本写进派单交负责人取舍，不自行改写自动压缩配置，也不据检查结果自行缩短任务范围。
<!-- END paseo-long -->

<a id="branch-paseo-heartbeat"></a>
<!-- BEGIN paseo-heartbeat -->
## 父轮结束前的有界检查

  父轮将结束且届时仍无通知就需要检查时，先判任务是否仍需跟进：短任务等原生完成通知，不另设周期检查。需单次或周期 heartbeat 时，均须有创建授权且入口支持，先核原父会话投递、触发时忙轮行为及可能介入运行时的授权、次数上限、期限和终态清理条件；核对回执的投递目标、ID、`maxRuns`、`expiresAt` 和 `nextRunAt`，确认后结束等待中的父轮。任务已有心跳时先核原对象，不重复创建；按需单次设 `maxRuns: 1` 和覆盖该次触发的短期 `expiresIn`；长任务在同样条件满足时，才可用有限期周期 heartbeat（`cron` 参考约 3 分钟，有限 `maxRuns` 和覆盖预计总时长的 `expiresIn`）代替反复建单次提醒。Paseo 0.22.4 的 `create_heartbeat` 仅限 agent-scoped 会话，目标固定为调用方自己的会话；调度在目标已有运行时报错，忙态检查后还可能以 `steer` 或替换新轮次启动，须按目标入口核实实际行为。单次或周期回执只确认调度，不等于已执行或已唤醒；只在任务仍需跟进且缺终态时，每个真实轮次按〈状态与活动取证〉核对原任务的实际产物、状态和进度，不轮询、不重复派发。原任务按实际容量事件发生连续压缩且无产出，或连续两轮无进展时，停止周期跟进并回传进展、在途和卡点，按 `luno-core` 要求向原会话明确获准的下一步纠偏，或要求安全收口；停止周期不授权取消在途，有证据支持的长步骤等到下一有据检查点。终态先到或停止周期且已获准删除时按原 ID 用 `delete_heartbeat` 收尾，其余由上限和期限约束。能力或授权不足、创建状态不明或唤醒失败时，按原预算在当前父轮做一次有界等待后检查（同步等待仍须满足〈时限与等待〉并先读 `references/runtime-paseo.md`〔分支 paseo-wait〕），或由后续消息等自然唤醒再查，明确没有已确认的后台复查；检查时限不超原预算。创建回执不明先按原 ID 核原对象，不补建。提示只带当前任务和已核子会话地址。 [MCP](https://paseo.sh/docs/mcp#schedules-and-heartbeats) · [Schedules](https://paseo.sh/docs/schedules) · [忙轮检查与投递实现](https://github.com/getpaseo/paseo/blob/v0.22.4/packages/server/src/server/schedule/service.ts#L1065-L1076)
<!-- END paseo-heartbeat -->

<a id="branch-paseo-follow"></a>
<!-- BEGIN paseo-follow -->
## 子会话接续与恢复

- **断流或不透明回包。**遇到 `stream disconnected before completion`、`Required opaque-content summary was unavailable` 或等价回包，先唯一定位原服务器和 agent。按〈状态与活动取证〉和〈时限与等待〉核状态、active turn 和审批标记，并从获准的工作副本、Git、PR 或已改目标核清实际执行和交付。原会话无法定位、所需活动为空或交付不明时，停止依赖的接续和重派。待审批按〈共同前置〉。已完成的只核验或回传。原授权仍适用、待审批已解除且所需新审批已办妥后，按〈追问或续派〉向原会话排队投递已核实、仍获准且未排队或在途的剩余步骤。只有确认原会话无法恢复、执行和交付已核清且无在途任务，才按原派发规则核角色、模型、上游和授权后新建会话，仅承接已核实且仍获准的剩余步骤。正式独立审查的恢复与重试按 `luno-core/references/review.md`〔分支 review〕。
- **追问或续派。**向已核验的原 agent 使用 agent-scoped `send_agent_prompt`，跨宿主传入已核的 `serverId`。先按现场工具定义核对 `activeTurnBehavior` 的 `queue`、`steer`、`interrupt` 取值和默认语义；agent-scoped 入口的默认值是 `steer`，所以普通追问和续派须显式传 `queue`，只有现场工具定义确认该入口默认排队时才省略，缺少排队能力时等目标轮结束再投递。续派按〈时限与等待〉选择等待方式。只在确需及时纠偏且已核实入口支持 `steer` 时，才显式传 `steer`；目标 provider 不能 steer 或拒绝这次 steer 时，消息等当前轮结束，不打断当前轮。确需主动打断当前轮且有相应授权时，才显式传 `interrupt`。`steer` 或 `interrupt` 会按顺序携带此前由 agent 排队的消息（不含人工排队项）。Stop 后队列（包括尚未释放的 `steer`/`interrupt`）保持 held，直到后续非命令 prompt 受理后重新打开并投递。收到回执后核对 `messageId`、`activeTurnBehavior`、`subscribed` 和 `guidance`。该 ID 只用于核对原投递，MCP 的 `send_agent_prompt` schema 不接受 `messageId`，不要求经 MCP 复传。重启恢复按〈通知后接续〉，恢复后先按原 `agentId`、原回执和轮次回读，不因重启或通知缺失直接重发。`queued` 只记为已受理排队，实际投递和任务完成分别按原会话的通知或回读核实。回执不明时先查原会话和投递状态，状态未核清前不得重发；审批仍按〈共同前置〉沿原请求处理。 [工具定义与默认语义](https://github.com/getpaseo/paseo/blob/v0.22.0/packages/server/src/server/agent/tools/paseo-tools.ts#L1547-L1565) · [回执与投递行为](https://github.com/getpaseo/paseo/blob/v0.22.0/packages/server/src/server/agent/agent-messages/guidance.ts#L27-L47) · [Stop 后 hold 与后续 prompt 重开](https://github.com/getpaseo/paseo/blob/v0.22.0/packages/server/src/server/agent/agent-messages/delivery.ts#L1270-L1303)
<!-- END paseo-follow -->

<a id="branch-paseo-workspace"></a>
<!-- BEGIN paseo-workspace -->
## 工作区定位与创建

只有需要独立仓库候选且没有合适的任务副本时，才从已核来源和确定基线调用 `create_workspace`，有项目归属时显式传入已核 `projectId`，并传任务分支和固定的基线 SHA，以 `isolation: "worktree"` 创建任务分支和工作区。无仓库任务需要独立目录时，用 `create_workspace({isolation: "managed"})` 创建无项目 managed 工作区，不传 `path` 或 `projectId`。

聊天留在原项目。需定位工作区或新建候选时，先完整读 `references/runtime-paseo.md`〔分支 paseo-operations〕，从同一 daemon 活跃工作区优先取 `projectId`，不足时查可用的完整项目清单。现有项目与 Git 检出须分别按实际身份核实，排除受管检出、旧候选和仅同名项目，优先复用已核项目与唯一匹配项。仅修改确需且获准时自动登记未登记的主检出。缺检出时，用户指定的明确目标路径优先；否则取用户已明确的实例项目目录，或同一 daemon 多个已按实际身份核实的本地项目根（布局证据可为合法非 Git 项目）所支持的唯一共同直接父目录作为项目父目录；不能从单个聊天路径、托管 worktree、旧候选或受管检出推断，歧义时只问新项目落点。克隆至 `<项目父目录>/<仓库名>`，该位置被其他对象占用则改用 `<项目父目录>/<Git 主机>/<所有者>/<仓库名>`；两个精确位置都先核可复用检出以免重复克隆。保留授权与排他、既有项目复用和 daemon 对托管 worktree 的定位。无可用 `projectId` 且清单不可用时，若用户指定或上述已核证据能唯一确定主检出，可用已核按精确根幂等登记项目的 `create_workspace({isolation: "local", path: <主检出根>})`，须获准登记和创建本地工作区，不称查全。登记后回读路径和 `projectId`；同源竞争未解、根或入口不明只停依赖动作。不得为承载会话新造空仓库，或用无关仓库代替目标仓库。远端仓库候选按目标端规则隔离并核对基线，部署既定版本到获准的现役路径时核对现场前态并回读。混合任务逐项满足对应的隔离、授权和验证要求。

新工作区建成后，在同一 daemon 按返回的 `workspaceId` 回读实际 `projectId`（可为空）、`cwd` 和隔离类型。仓库 worktree 另核对 Git 公共目录与主检出相同、分支为任务分支且起始 HEAD 等于固定 SHA。0.23.0 中 SDK 创建无项目工作区可能返回错误但实际已经创建：先按返回的 `workspaceId` 或同一 daemon 已有对象回读，不据报错直接重建。`ref(id).refresh()` 返回空时，用同一 daemon 的 MCP 核对实际原对象，不盲重建；身份或权限证据不足时仍停。0.23.0 中官方 `createHostClient` 默认连接配置下，同一无项目工作区及会话的 `workspaces.ref` 与 `agents.ref` 的 `refresh()` 均可能返回空；连接配置包含 `capabilities: {projectless_workspaces:true}` 后两者均可读到（`projectId === null`）。这属显式能力声明，仍须按同一 daemon 核对、空时不盲重建，不外推创建报错根因。
<!-- END paseo-workspace -->

<a id="branch-paseo-sdk"></a>
<!-- BEGIN paseo-sdk -->
## SDK 角色入口与验收

选择、创建、验收或恢复 SDK 角色前，先完整读 `references/runtime-paseo.md`〔分支 paseo-evidence〕。
- **SDK 角色入口。**本条适用于正式 SDK 原文、独立身份取证，以及需要避免总控人工转写长角色正文差异的场合。常规角色派发优先使用 Paseo 原生 `create_agent` 及其 attached 默认订阅；需要稳定创建/投递幂等键、正式 SDK 原文，或需避免长正文转写差异时，可用官方 SDK 创建并按本节与下文核对原生订阅和验收，不引入封装或新机制。SDK 异步创建后不假定默认已订阅，须核对原生订阅，缺则用 `subscribe_agent` 补齐；按〈同步等待〉选定同步等待并显式 `subscribe: false` 的例外保留。正式审查或放行需要可核的角色来源，而常规入口无法证明启动参数、角色指令或任务绑定时，可在目标官方版本支持相应能力的前提下改用已实测的官方 SDK：Profile 仍按〈选取角色 Profile〉取得；由获准的宿主可信进程按〈SDK 取证边界〉回读目标 daemon 与工作区，并以工作区 ID 定位对象，不以 cwd 反推工作区。用当次获准注入的连接凭据创建匹配目标版本的 SDK client，在已核工作区调用 `client.workspaces.ref(workspaceId).agents.create`，传真实 parent 地址（agent ID、`{serverId, agentId}` 或句柄）、Profile 的 `provider/model`、`modeId`、`thinkingOptionId`、`options`，并保留真实父子、工作区和权限。`config.systemPrompt` 由程序从已核完整 Profile 取得并原样传递，不人工转写。完整 Profile 形态按〈启动布局与鉴权〉识别；若程序改用不带 Profile 声明的实际受管原文（现行五专业角色为 `subagents/` 对应全文，总控调度为 `prompt/DISPATCH.md` 全文），两种形态均为有效创建来源。创建时按形态分别核对：带声明的完整 Profile 与同网关完整渲染值（声明、两个 LF 和完整源文）逐字判等，仅按已核边界 trim 口径比较；裸原文与实际受管原文逐字判等。五专业角色如「你是编码实施，」等；总控调度原文首行是通用回复风格，不要求以角色名开头；行首锚点只作辅助，不单独用于否定全文一致或判错角色。它在一次 `prompt` 中只投递完整任务正文，不另写角色行。SDK 会话在开始任务前仍须完整读取并遵循部署的对应受管原文，并完整加载 `luno-core`。角色职责只适用一次。私人追加文本、任务绑定、回执和源头投影沿用现有实现。权限、工作区、审批、私人追加和审查凭证规则不变；有效指令回执等现有验收照常执行，不因转写风险降低取证要求。SDK 能力按目标 daemon 的实际入口、工具定义和配置核对，不以版本号假定；缺能力时报告缺口。超时按现有规则先查原会话；SDK 可等待完成，或按〈SDK 取证边界〉从同一 daemon 投影必要字段后回读，不二次投递。
- **SDK 角色验收。**由获准的宿主可信进程按〈SDK 取证边界〉投影父子、`provider`/`model`、`workspaceId`、运行/轮次和待审批标记。Codex 按对应原生线程核对官方指令回执；Claude 只在取得等效的运行证据，能把有效角色指令和实际任务绑定到同一线程时，才可正式采纳。完整有效角色与附加文本、实际任务及回执的比对只在该进程内进行并只回结论。官方指令回执要核对线程 ID 与摘要对应有效完整指令，包含现有的附加部分，不能只对角色文件单独取哈希就当作已下发；回执字段、快照算法和内部路径属版本实现，不作稳定 API。MCP 未暴露该回执不构成省略本项核验的理由。启动参数、任务或证据无法绑定，或只有标签、自述时，不正式采纳。采纳按总控，换一个操作者不产生独立资格；只记录现场取值和布尔结论，不回显角色正文、其他线程历史或秘密。能力与回执参考目标版本的 [SDK API](https://paseo.sh/docs/reference/sdk.md) 和现场工具定义，版本与提交只作可更新的取证引用。
<!-- END paseo-sdk -->

<a id="branch-paseo-resume"></a>
<!-- BEGIN paseo-resume -->
## 主会话接续

主会话断流、必要的不透明摘要缺失或回包不完整，按 `luno-core/references/handoff.md`〈恢复时〉接续。跨会话时在授权内按交接的 agent ID 或 Paseo 工作区会话列表唯一定位原会话及 daemon，只回读获准范围内必要的用户指令、交接、审批原证和交付记录。

按〈状态与活动取证〉用 `get_agent_status` 核对原会话及相关 agent 的运行和 active turn，证据不足才按同一要求读取最少的相关活动。涉及 SDK 子会话时另完整读取 `references/runtime-paseo.md`〔分支 paseo-sdk〕及其前置，按〈SDK 取证边界〉核对。审批按〈共同前置〉沿原请求处理。按授权查任务工作副本、Git、PR 或已改目标，核实执行、交付和剩余步骤。无法唯一定位、缺原文、授权不清、执行或交付不明、有在途或待审批时，暂停依赖步骤并报告缺口。只接续已核实且仍获准的剩余工作。已完成写入只核验，部分写入按原恢复规则处理。

<!-- END paseo-resume -->

来源与许可：自编本端适配。完整许可随包见 ../LICENSE.matt-pocock.txt、../LICENSE.openminis.txt；取材登记见仓库 skills-sources.md。
