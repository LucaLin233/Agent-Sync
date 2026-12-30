<a id="branch-sync"></a>
<!-- BEGIN sync -->
# 受管规则

LucaLin233/Agent-Sync 已合并 main 是常驻提示词、角色和技能的唯一发布源。按 tools/sync-targets.json 核登记对象、资源和落点，Paseo 另核实际 Profile、provider 发现路径和插件。登记不证明生效。Minis 内置技能和未纳管第三方内容不自动同步。各端记忆独立，私人追加只供用户指定的主力 daemon 的非内部交互式会话，接收范围见本文件〔分支 sync-host〕。私人正文、字段值、副本及私有定位不得进仓库、稿件、报告、派单、日志或公开记录；公开仓库、PR 及记录不得含实例私有主机名或本机私有路径，只用仓库相对路径和公开标识。

## 资源与触发

- 规则增改、退役、恢复、仓库副本、同步、巡检及发布前读 `references/sync.md`〔分支 sync-workflow〕。宿主安装、部署、私人追加与相应核验或规划另读 `references/sync.md`〔分支 sync-host〕。
- 改写提示词、规则、描述或包内文字读 `references/agent-document-writing.md`〔分支 agent-document-writing〕。新建或调整技能结构、触发、行为或校验另读 `references/agent-document-writing.md`〔分支 skill-authoring〕。
- 编写、退休或分层登记仓库测试，裁定预算或选择验收环境读 `references/test-authoring.md`。

## 真源与落点

已授权修改既有受管对象，默认在校验、必要独审和负责人采纳后提交、开 PR、合并、同步变化对象到登记端并逐端回读。遵守用户更窄的阶段和范围。新增或删除同步对象、新端或环境、权限或访问扩大、其他生产数据变更、不可逆操作和跨端冲突取舍均须明确确认。禁止向旧角色或旧技能名回退派发，回滚须按已核旧版整套恢复。制稿、查询和加载不授予实施权。

上游更新核 GitHub 默认分支 HEAD、目标末次提交、哈希和逐字差分，市场不作依据。Surge 官方应用包例外只按 `luca-surge` 入口及取源规则。
<!-- END sync -->

<a id="branch-sync-workflow"></a>
<!-- BEGIN sync-workflow -->
## 风险分级

普通任务自验。高风险、用户要求、重要规则行为变化必须对确定版本独审。授权、安全、秘密、身份、派发、加载、执行门禁、恢复以及本流程变化或影响存疑均按高风险。总控可自行简单查改，复杂工作除受管制稿外交任务执行，制稿分工按 `luca-core/references/review.md`〔分支 ownership〕，查不含修。讨论不排除独立资格，实质制稿、实现、决定验收逻辑或负责交付测试者不得独审同版。经 `luca-core` 核资格与放行。提供基线、完整差分、逐项义务变化、自验和回滚。独审可与 CI 并行，合并部署前必须通过必要检查、独审及负责人核验。候选不改变现役规则。

## 同步顺序

1. 生产操作先核授权、影响、前态、窗口、恢复与现场验证，新增风险或偏离预案停交总控。核仓库身份、分支、确定基线和写者。只读指定提交不更新。共享主工作副本仅收口者在开工与合并后取远端 main，核本地 main、索引和树干净且可快进才 ff-only，回读 HEAD 与干净状态。取源失败、分叉或独有修改停，不重置。受管检出只供加载，不借此更新。候选按运行端隔离，每任务独立分支，交接保持单一写者。
2. 核 PENDING.md、实际差分、引用、登记及消费者。资源变化同步登记，加载边与分支路由同步 tools/check-rules.py 的 REQUIRED_ROUTES（按源、类型、精确目标与分支、触发词结构化核对）。按 tests/test_paths.py 用 tests/run-tests.sh 跑命中并集，公共工具和登记覆盖实际消费者。tools/sync-all.sh 只查结构及包，退出 1 或 3 阻断，2 提示。语义另验。逐字一致须按指定边界程序比对 UTF-8 原字节。
3. GitHub 操作先经 `luca-work` 加载对应规则，署名先经 `luca-core` 加载。按明确路径暂存、审暂存差分并普通提交。只推任务分支，不强推，用原生 PR。发布前列提交、目的、依赖及批次，合并前重核 head 和最新 main。基线前进就合并 main 到分支，逐处解冲突并重验影响项，不整份选边。收口者逐个合并，同一现场串行部署。
4. 只从已合并版本同步授权变化。逐端核实际 ID、绑定、元数据、正文、完整资源集与仓库历史明确旧提交及路径。既有受管内容以该旧版恢复，不做例行重复备份。新目标核未占用。现场独有差异、并发、身份或恢复来源不明停相关对象交用户决定。此例外不及私人内容、数据和系统备份。
5. 临写复核生效值未变，按本端支持入口逐件写入，按索引核 mode，不整目录覆盖。改名直接退役旧入口，不设别名。删除另核授权与归属，保留旧版恢复路径。Minis 走本技能配置分支，核 SOUL 文件与 soul.body、助理 instructions 与 description、General 独立字段、技能正文资源及元数据。两专业角色描述及各网关 notes 取同版登记，不覆盖模型、思考档或服务档。可按 README 用 tools/minis-verify.py 核指定版本与安全字段投影。
6. 逐端回读变化对象的完整字节、路径集、字段及新 ID 和绑定。实际加载另证，未验明示。失败停相关对象，核已写和未写，获准后按旧版本恢复并复核。重装不保证恢复旧 ID。分开报本地与仓库、平台与仓库差异。

## 本仓库的合并与署名

提交后推送前通过 `python3 -B tools/check-commit-identities.py --base <基线> --head HEAD`。仅 squash，批准合并含删除该 PR 源分支，用户要求保留时除外。固定原始提交范围与 head，用 git cat-file commit 的 Author 和合法 Co-authored-by 原始姓名邮箱对去重，全部写入 squash 正文尾行。仅 squash 允许与 Author 重复。尾行前保留角色与模型 ID 对应，后参与者另记职责，不更改身份集合。

用 gh pr merge --squash --delete-branch（保留分支时去掉删除参数），显式传 --body 或 --body-file。合并前核实际传入正文，合并后用 gh api 核落库正文、身份集合、角色、merged、main 单父提交、GitHub web-flow Committer、签名及源分支状态。范围或分工变更重算复核。检查器或评论不能替代。历史违规在原 PR 说明影响与处置，不改历史。

## 记录与恢复

PR 记录分级依据、义务差分、行数和 UTF-8 字节净差、实跑范围耗时、独审版本和脱敏结论、部署回读实况。公开仓库、PR 及记录不得含实例私有主机名或本机私有路径，只用仓库相对路径和公开标识；私有交接仅可留恢复与清理核验必要的非秘密路径。未决事项只在 PENDING.md 留对象、条件、责任人和恢复定位，被动观察只披露未验证。中断先核工作区、远端与目标，不盲重投。

## 变更纪律

精简以实际加载和总量为准。保留第三方署名、许可、改写声明及随包全文，Apache-2.0 修改须明示。固定版本、路径、日期、取材范围和可取性登记在 skills-sources.md 或包内来源文件。新增或退役核授权。主动补规则仅限当前会话已有后果、已证因果且该文件获准维护。
<!-- END sync-workflow -->

<a id="branch-sync-host"></a>
<!-- BEGIN sync-host -->
## 宿主端规则与私人追加

先读 `references/sync.md`〔分支 sync〕与 `references/sync.md`〔分支 sync-workflow〕，按入口加载宿主和所有涉及的运行端安装分支。涉及经验目录另读 `references/runtime-host.md`〔分支 host-memory〕。按仓库 README 的安装、升级与回退说明及 platforms/paseo/README.md 的更新与回滚操作。维护窗口暂停新会话至离线回读完成，验收会话单独核准。核共享检出所有实际使用套、参数、受管入口、遗留角色和链接。任一未核、未迁移、混用或预检失败停切换，退役不授权清除用户配置。

Paseo 逐网关用 tools/link-install.py 的 --render-paseo-profile-prompts 取声明、两个 LF 和完整原文，总控来自 prompt/DISPATCH.md，另两角色来自 subagents/。渲染不安装。本版 Paseo 写入值仅总控去掉 SOUL 所需的单个尾 LF，逐 ID 与示例正文、回读值严格比对，不做通用裁边。按启动与派发入口分验保存、转发、新会话注入、原生技能发现与 MCP 装配，不靠安装器 --check 判断。仅用作 provider 不自动算独立安装。

原生 CLI 同布局更新逐套旧版 --check，再对目标 --preflight，全部通过才快进一次，逐套 --apply --previous 和 --check。installer_changed 且受管树未变时，仅用目标安装器在干净旧检出逐套 --check-installer-upgrade，全过再快进并逐套新版 --check，不 apply。其他跨版按合并中间版本分段或已审迁移方案，不绕停止码。逐件核生成字节、链接和新会话实际加载。

私人追加由用户维护，唯一真源是指定主力 Paseo daemon 的 `daemon.appendSystemPrompt`。官方默认提示词 `daemon.defaultSystemPrompt` 缺省关闭，与私人追加相互独立。两者均只适用于该 daemon 的非内部交互式会话，含受管角色和普通会话，不按 provider 过滤。内部或非交互式会话、其他 daemon、独立原生 CLI 和不经该 daemon 的历史布局均不接收该 daemon 的这两项提示词。

写入私人追加的授权须明确覆盖字段、目标和全部接收端，核完整可恢复私人前态，变化或冲突停写。保存按原 UTF-8 字节回读，加载按实证 trim 边界逐端验，持久化历史不随回退清除。不得跨端复制或从日志、会话补取。私人正文、字段值及副本不得进入报告；公开仓库、PR 及记录不得含实例私有主机名或本机私有路径，只用仓库相对路径和公开标识。

独立 Codex 默认生成总控原文、一个 LF 与安装器指定的本机私人 GLOBAL.md 原文，用户持有，目录 700 文件 600。换输入同窗口重新生成并核两者。单端显式 --codex-global-source paseo-append-system-prompt 或 Claude 只生成总控原文。独立 CLI 不接收 daemon 字段。

首错停相关对象，按旧提交和实际套逐套恢复并复查。私人项仅用已核且获准的私人前态。首装只撤回已核本次创建项，不删目录、登录态或私人记忆。无真实会话证据只报离线结果。
<!-- END sync-host -->
