# 技能来源登记

登记固定版本、取材路径与边界、许可和恢复线索；活身份以 `tools/sync-targets.json` 为准。哈希仅为所注日期的历史取证，不作当前部署判等，不自动跟版。公开快照未导入旧私有 `LucaLin233/Agent` 历史。

## 约定

- 运行正文保留最短必要作者/许可、改写性质及来源指针，完整来源细节集中本文件；正文中的运行限制和加载触发不因来源下沉而删除。Apache-2.0 改写内容另保留修改声明，现有文件为：`skills/luca-core/scripts/quick_validate.py`、`skills/luca-core/references/code-review.md`。
- 许可全文随技能包分发，文件名为 `skills/<技能>/LICENSE.*.txt`；本文件不是许可原文。对外分发含第三方改写内容的产物时，必须随附对应的版权行和许可全文。
- 「精选改写」指按本端需要用中文改写选定的判据，不是原文翻译，也不整段照抄。
- 「核对」指所注日期的本地或在线取证。标「在线可取性未复核」的条目此后没有再访问上游；整理本文件时也没有重新访问任何上游。
- 新增或退役吸收件、改动取材范围时，按 `skills/luca-agent/references/sync.md`〔分支 sync-workflow〕〈变更纪律〉中的来源与许可规则同步更新本文件，缺少登记不算完成。
- 各节按现役技能归组，相对路径按该技能根解析；旧技能名（luno-*）仅作取材与迁移时的历史坐标，不是现役别名。

## 总览

| 技能 | 性质 | 随包许可文件 |
|---|---|---|
| luca-core（承接原 luno-core 的执行、审查与来源资源，并入原 luno-review） | 自编＋精选改写 | `LICENSE.mit-sources.txt`、`LICENSE.apache-2.0.txt` |
| luca-agent（承接原 luno-platform 运行端与记忆、原 luno-core 的同步与书写资源，并入原 luno-minis、luno-memory、luno-sync） | 自编＋精选改写，各端自持 | `LICENSE.matt-pocock.txt`、`LICENSE.openminis.txt` |
| luca-work（承接原 luno-ops、luno-authoring 及原 luno-platform 的 CCHP，并入原 luno-coding、luno-writing、luno-cchp） | 自编＋精选改写（含 CCHP 历史余段） | `LICENSE.davila7.txt`、`LICENSE.matt-pocock.txt`、`LICENSE.openclaw.txt`、`LICENSE.upstream.txt` |
| luca-surge（承接原 luno-surge） | 自编运行资料＋历史来源证据＋精选改写 | `LICENSE.openminis.txt`、`LICENSE.openminis-ios-dev.txt` |

已移除和已退役的来源见文末〈已移除与退役的来源〉。

## 共用上游

### mattpocock/skills

许可为 MIT，版权行 `Copyright (c) 2026 Matt Pocock`；用到它的技能各自随包附 MIT 通知：luca-core 合并为 `LICENSE.mit-sources.txt`，luca-agent 与 luca-work 为 `LICENSE.matt-pocock.txt`。涉及三个固定提交：

- `5beb35b040e3de97e54fa9e386d7e42d15c295c2`：2026-10-19 的提交，2026-10-25 本地核对，在线可取性未复核。用于原 luno-authoring（原 luno-coding，今 luca-work）、原 luno-core（原 luno-review，今 luca-core）、原 luno-platform 的记忆资源（原 luno-memory，今 luca-agent）。
- `6fd947921b935b7e1e69293a200400f0fdd5c15f`：依据 2026-10-07 的记录。用于原 luno-core（原 luno-sync，今 luca-agent 同步资源）。
- `4ae2317ddb22b046e26455e4f9c9b3aaaf62212d`：2026-11-05（原 luno-core、luno-review、luno-writing）和 2026-11-06（原 luno-coding）核对时上游可取。

### obra/superpowers

固定提交 `22f0b463e7a5e579904dd6211a520321035526f7`，MIT，版权行 `Copyright (c) 2025 Jesse Vincent`，现役取材只在 luca-core（原 luno-core 的审查资源），随包通知合并为 `LICENSE.mit-sources.txt`；原 luno-authoring 的该来源贡献及附件已退役。2026-11-05（原 luno-review）和 2026-11-06（原 luno-coding）核对时上游可取。

### OpenMinis/MinisSkills

固定提交 `164395f193a56e3507ca98415383c7c16780da00`，2026-10-25 本地核对；所有取自它的条目，在线可取性和本机行为都未复核。用于 luca-agent（原 luno-platform、原 luno-minis）、luca-surge（原 luno-surge）、luca-core（原 luno-core 的检索与审查资源）。

**许可事实**：该提交的根 `LICENSE`（1,066 B，sha256 `2858f336d8173207aa079c4711085a28d22615d464b6a387363f7824116d00f0`，版权行 `Copyright (c) 2026 OpenMinis`）和 `ios-dev/LICENSE`（1,770 B，sha256 `06dfb33ed30ecda0338b8318d8243f36c501281a5d44398a7e3425ce149bd4f3`，版权行 `Copyright (c) 2026 OpenMinis contributors`）都记载 MIT，而 `README.md` 标的是 Apache-2.0。这是上游文件自身的不一致，作为事实保留。

**裁定（2026-10-25，已决）**：本地维护者按 MIT 处理，不随 README 改标。分发改写须附 MIT 版权和全文；内部决定不是法律结论、不扩大分发权。附件仅供通知及溯源，不授权发布；公开副本仍由负责人核原裁定对象与范围。

**随包附件**（根 LICENSE 与 ios-dev/LICENSE 的哈希见上述许可事实；Surge 两份原件取自该固定提交的公开 raw URL）：

- `skills/luca-surge/LICENSE.openminis.txt`：根 `LICENSE` 原字节。
- `skills/luca-surge/LICENSE.openminis-ios-dev.txt`：`ios-dev/LICENSE` 原字节，保留目录范围、第三方排除和致谢。
- luca-core 原 `LICENSE.openminis.txt`（原 luno-review 附件）的版权行及完整 MIT 条款现合并到 `skills/luca-core/LICENSE.mit-sources.txt`；上列根许可哈希只作原始来源证据。
- `skills/luca-agent/LICENSE.openminis.txt`（原 luno-minis 附件）：完整 MIT 正文，附件 sha256 `78a0f6fa39ad99be9494b462b98081023fc3fd21616a9eaa20924ef9332d2005`。
- luca-core 原 `LICENSE.retrieval-sources.txt` 的各条版权行及完整 MIT 条款同样承接到 `skills/luca-core/LICENSE.mit-sources.txt`，见〈luca-core〉。

## luca-core

**mattpocock/skills（2026-11 固定提交，见〈共用上游〉）**（2026-11-05 核对，上游可取）：

- `skills/engineering/triage/SKILL.md`、`skills/engineering/triage/AGENT-BRIEF.md`、`skills/engineering/triage/OUT-OF-SCOPE.md` → `references/execution.md`〔分支 execution〕〈执行闭环〉：只吸收按行为概念查找既有实现和拒绝理由的判据。
- `skills/productivity/handoff/SKILL.md` → `references/handoff.md`：只吸收交接时引用既有 spec、issue、diff 并保留必要恢复信息的判据。

**OpenMinis/MinisSkills（共用固定提交，见〈共用上游〉）**（服务可用性也未复核）：`web-content-extractor/SKILL.md` → `references/retrieval.md`〈公开代理回退〉。内容是既有抓取方式都失败后依次回退到 Defuddle、Jina，保留上游两者的相对顺序，并限于 URL 和内容都获准公开披露的页面。许可依据根 `LICENSE`（MIT），见〈OpenMinis/MinisSkills〉。

**S1–S5** → `references/retrieval.md`：核查日 2026-11-01，当日固定原文与 LICENSE 公开可取；基线见首次公开快照，旧私有 `LucaLin233/Agent@ff4ce212…` 仅作溯源。编号和仓库名不是调用契约，历史验证不证明当前 MCP 可用或行为一致。末改日期由固定提交的逐路径 commits API 取 committer 日期，非目录、HEAD 或 release 日期。

- **S1** `exa-labs/agent-skills@aa6d5e6f7315b215c20bf15930367d61f86cc268`，`skills/build-with-exa/references/search.md`（末次提交 2026-10-02T02:21:12Z），原文 sha256 `150606d9b144863ea8b780fa06bc0f491a29b783f5869451901af50e4f553a7a`。历史取材为字段层级、无内容时的默认、内容模式以及缓存和历史条件；精简后现役保留按缺口检索、按工具定义选用入口及逐 URL 核原文，未搬参数大表、全产品路由、固定条数和强制用户批准过滤。原取材细节可退役，仍作来源溯源。
- **S2** 同一仓库与提交，`skills/build-with-exa/references/contents.md`（末次提交 2026-10-14T07:37:13Z），原文 sha256 `08bfdf43c5a2b3652223985aa4738a36714336fac633374aa950c5daa64db5f4`。历史取材为顶层提取与新鲜度、只选一种模式、逐 URL 的 statuses；精简后现役改为按原文与来源逐项核对，未搬 SDK 和重复的默认模式。原 S1 与 S2 默认模式冲突，现按事实所需选择，不强定默认。
- **S3** `keenableai/keenable-hermes-plugin@99ddccbd5ba37f3dc3f7b8c8bf24bed01ddf5ac7`，`skills/keenable-search/SKILL.md`（末次提交 2026-10-25T06:38:10Z），原文 sha256 `8dd37283380f7335d03017385f5d8eb9aa43be06c580d32e02f5681b8cb4c363`。现役保留检索入口选择、定向检索、原文与日期核对及 401/429 处置等通用方法；原精确引文深读、prompt 定向等细腻分为历史取材。没有搬匿名降级、摘要足够即定论、固定数量、客户端传输和参数表。
- **S4** 同一仓库与提交，`skills/keenable-research/SKILL.md`（末次提交 2026-10-25T06:38:10Z），原文 sha256 `3169a23e86ed0c167814dff0b8f850a092e5dde9eb7af7bf93dea5ec6d5dbc9e`。历史取材为已答、冲突、未答三种状态与只补缺口；精简后现役以“关键冲突交叉核实、证据充分或无法推进就停”表达，不再逐项列出三种状态与限流循环。未搬固定 3–6 题、只跟进一次、固定轮数或并发要求。
- **S5** `exa-labs/exa-mcp-server@55cc85c7305117aea538ea0b9dc7d19523be0c6a`，`skills/search/SKILL.md`（末次提交 2026-04-22T04:27:41Z），原文 sha256 `0aacd119c70b57144e7358c5829061a0d25a734ea29afb668392861250c9e42f`。历史取材为其 Gotchas 的“候选不等于验证”；精简后现役保留逐 URL 核目标、版本、正文和日期及关键冲突交叉核实，未见“候选不等于验证”原句，标为历史取材、待核或可退役。没有搬厂商独占与禁止换源、强制子代理和模型、以 numResults 冒充审过的来源数。

S1–S5 的许可都是 MIT，版权行分别为：S1 与 S2 `Copyright (c) 2026 Exa Labs, Inc.`，S5 `Copyright (c) 2025 Exa Labs`，S3 与 S4 `Copyright (c) 2026 Keenable`。这些版权行连同 OpenMinis、Matt Pocock 和 Jesse Vincent 的共六条不同版权行，合并在 `skills/luca-core/LICENSE.mit-sources.txt` 里随包分发，不能只留来源链接；旧 retrieval 附件哈希 `4053fcd4931d9730ca91f63deabb58e69c8c7a2aee6b058cfc2d32371712ce01` 只作历史取证。

**未采纳**：与 search/contents 重复的 Exa `common-mistakes.md`、`prompting-and-patterns.md`，同义客户端技能、SDK、Agent、监控、SELECT、求职、安装器；拒绝禁止换源、强制子代理/模型、固定题/条/轮数、401 匿名降级、摘要即定论、厂商独占路由。历史辨析不启用新产品。

**官方接口文档**：2026-11-01 下列 URL 返回 200；源仓库、提交、末改日期和版权行未确认，许可未决，只改写接口事实，不转载或套用 MIT。追新重取原 URL 比快照，取回日不是发布日期。

- Keenable 历史取证：`https://docs.keenable.ai/api-reference/search.md`、`https://docs.keenable.ai/api-reference/fetch.md`、`https://api.keenable.ai/openapi.json`（0.1.24）。现查 [OpenAPI](https://docs.keenable.ai/api-reference/openapi.json)（2026-12-23：0.1.88）；实际调用按工具定义，不自动改走 REST。
- `https://docs.keenable.ai/authentication.md` 与 `https://exa.ai/docs/admin/error-codes`：认证、额度与权限、401 和 429 的分流以及 Retry-After。
- OnlyBoxes 的官方文档和实测结论在 `skills/luca-work/references/execution-environment.md`〔分支 onlyboxes〕，这里不重复。

**历史成品**：2026-11-01 原 `skills/luno-core/references/retrieval.md` sha256 `4d5061133bce8061bc8e00e26dbb90e1adb7a0aef42e86e895fe1354074d7766`；当时 S1–S5 复查用各固定提交加此哈希，不用于现部署判等。

### 审查取材

**anthropics/knowledge-work-plugins@`d3ee81913e5e179273313345847a2a4f42449bd2`**（2026-09-11）：`engineering/skills/code-review/SKILL.md` → `skills/luca-core/references/code-review.md`（历史来源）。历史精选改写了上游的四维清单和输出要素；架构维、依赖纪律、结构整改和诚实与分歧是自撰或扩写的；GitHub 长版没有整体采用。现役精简后已删 Google 代码审查指南引用和四维清单，改为〈代码双轴与 CI〉的双轴核验与〈本机判据〉的测试、异常与回退、结构依赖和分歧判据；该历史取材细节可退役，仅保留来源与许可。许可 Apache-2.0，原字节现统一随包为 `skills/luca-core/LICENSE.apache-2.0.txt`（11607 B，sha256 `a6946284993aeec75c7d75906064b66210c46051e562077efb30eb6dcfe72e26`）。2026-11-18（UTC+8）匿名读取该固定提交根 LICENSE，与原 `LICENSE.code-review.txt` 逐字节相等：前11358 B 是既有 Apache 全文，后249 B 附文也来自上游；附文含义未作法律判断，完整保留，不视为本地污染删除。其余 Apache 来源共用前11358 B 条款；合并不改变取材、修改声明或分发边界。

- 2026-10-16 许可补证：从旧私有 `LucaLin233/Agent` 的 `ee75bb6` 取回原 `code-review` 市场发布物，1302 B，sha256 `3612de8f2c897f98ad20a46f5e0c9f8c6f160873b1e7f44def0bb2ff96ee3451`。实际吸收的四维清单原文 649 B，sha256 `adac810be9904bfb1e479b5bfc547b475ce4f6abab0e7ab3a3952090182bd6b5`，与[固定上游提交的同一段](https://github.com/anthropics/knowledge-work-plugins/blob/d3ee81913e5e179273313345847a2a4f42449bd2/engineering/skills/code-review/SKILL.md)逐字节相等。该提交的[完整 LICENSE](https://github.com/anthropics/knowledge-work-plugins/blob/d3ee81913e5e179273313345847a2a4f42449bd2/LICENSE) 为 Apache-2.0；目标提交根目录的 NOTICE 实读为 404。
- 这次补证只覆盖当前采用片段的可追溯许可；原市场整包的许可仍未决，不声称已核。

**anthropics/claude-plugins-official@`fa4eb54397ee2faccb6940512a19c017cb1337f3`**（2026-11-05 核对，上游可取）：`plugins/code-review/commands/code-review.md`、`plugins/pr-review-toolkit/agents/silent-failure-hunter.md`、`plugins/pr-review-toolkit/agents/pr-test-analyzer.md` → `skills/luca-core/references/code-review.md`。只吸收按适用目录核对规范、具体指出宽泛 catch 或 fallback 隐藏的错误、说明测试建议能抓住哪类回归这三条判据。许可 Apache-2.0（插件 LICENSE；根目录和目标路径的 NOTICE 实读均为 404），随包为 `LICENSE.apache-2.0.txt`。

**mattpocock/skills（2026-10 固定提交，见〈共用上游〉）**：

- `skills/productivity/grilling/SKILL.md` → `skills/luca-core/references/review.md`〔分支 review〕〈输出〉：原取材为提问按依赖分层；现役〈输出〉已精简为发现分级、最小改法与复审要求，未见对应“按依赖分层”表述，标记为历史取材、待核或可退役。
- `skills/engineering/tdd/SKILL.md` → `skills/luca-core/references/code-review.md`〈本机判据〉：只吸收期望值须有独立来源的判据；精简后现役以“从需求、独立样例或参考实现得出预期，按被测算法自证视为缺口”保留。
- 未采纳 design tree 全量穷举、自动派子代理和强制 TDD。

**mattpocock/skills（2026-11 固定提交，见〈共用上游〉）**（均进 `skills/luca-core/references/code-review.md`）：

- `skills/engineering/code-review/SKILL.md`：历史用于〈代码双轴与 CI〉的比照；现役通用检查面以当前文件为准，历史取材记录不充当现行规范。
- `skills/engineering/codebase-design/{SKILL.md,DEEPENING.md,DESIGN-IT-TWICE.md}`：只吸收删除抽象后核对复杂度去向和调用方负担的判据。
- `skills/engineering/improve-codebase-architecture/{SKILL.md,HTML-REPORT.md}`：历史取材为架构健康评估先按用户痛点和近期高频变更圈定热点；精简后现役〈本机判据〉已无热点评估表述，标为历史取材、待核或可退役。
- `skills/engineering/domain-modeling/{SKILL.md,DOMAIN-MODELING-FORMAT.md,DOMAIN-MODELING-FORMAT-EXAMPLES.md}`：历史登记的取材路径，现役文本已精简为〈本机判据〉的结构与依赖判据；对应关系待进一步核清，补齐前不得据此声称已核清取材边界或删除相关来源通知。

**obra/superpowers（共用固定提交，见〈共用上游〉）**：`skills/requesting-code-review/SKILL.md`、`skills/receiving-code-review/SKILL.md`、`skills/verification-before-completion/SKILL.md` → `skills/luca-core/references/code-review.md`。历史取材为采纳反馈前核对调用方、平台和既设计理由及无消费者不扩项；精简后现役保留〈本机判据〉的按事实处理分歧与核对作者验证范围，未见原精确表述，标记为历史取材、待核或可退役。

## luca-agent

### 技能编写与书写

**openai/skills@`49f948faa9258a0c61caceaf225e179651397431`**（提交时间 2026-06-24T02:36:12Z；2026-11-05 经公开 API 确认可取）：取自 `skills/.system/skill-creator/`，许可 Apache-2.0，许可原字节随包为 `skills/luca-core/LICENSE.apache-2.0.txt`（校验器仍随 luca-core）。

- `skills/luca-agent/references/agent-document-writing.md`〔分支 agent-document-writing〕〈技能编写与结构校验〉 现役内容为：目录与 name 一致、description 触发与排除、入口按动作加载、包内相对路径与跨包入口、核引用与登记许可、quick_validate 静态校验及行为对照。原通用自由度、资源分工与评测方法的细分表述已删减，标为历史取材；分支仍保留本端受管范围、校验器边界和最小对照约定，不整段吸收上游评测流程。
- 校验器 `skills/luca-core/scripts/quick_validate.py` 源自上游的 `quick_validate.py`，已在本地修改。
- 校验器保留 Apache-2.0 修改声明。已去掉 Codex 专用件，初始化器已退役。
- 已知缺口：历史上端侧退役的未闭合记录没有补证，不能视为已完成。

**mattpocock/skills（writing-for-agents 固定提交，见〈共用上游〉）**（直接取自上游 GitHub，不经市场）：`skills/productivity/writing-for-agents/SKILL.md`（该文件 sha256 `551adca942227b44192edba88acd4e8db911f0121ce58ad16944ccf6a896a74a`）→ `skills/luca-agent/references/agent-document-writing.md`〔分支 agent-document-writing〕，是中文适配改写，没有作为独立技能入库。上游事实取自 2026-10-07 的核对记录，补登记时没有重新取上游。

- 未移植 `SKILL-MECHANICS.md` 的宿主专属调用机制（如 `disable-model-invocation`），不默认采用按调用拆分或 router skill 改造；不据此排除本端已有的真实分支最小路由。历史环境缓存与 no-op 删减判据在现役书写分支已无对应表述，标为历史取材、可退役；必要安全边界仍保留。
- 未采纳 leading words：中文锚词没有本端证据，不推广「一词代替多句」。
- 未把 negation 当作普遍定律，不据此改写现行的禁令式表述。
- 「按序列拆分」只作启发式，不授予派发权限，派发仍按各入口和子代理的规则。

**OpenMinis/MinisSkills（共用固定提交，见〈共用上游〉）**：`evidence-chain-builder/SKILL.md` → `skills/luca-core/references/review.md`〔分支 review〕〈审查〉。历史取材为事实核证按命题逐项进行；现役已概括为“逐项对照需求、规范、原文或差分”，对应关系待核或可退役；不采用其打分脚本和二分标签门禁。许可依据根 `LICENSE`（MIT），现随包通知合并为 `LICENSE.mit-sources.txt`。

### 运行端适配

`skills/luca-agent/references/runtime-minis.md`、`runtime-host.md`、`runtime-codex.md`、`runtime-claude.md`、`runtime-paseo.md` 为自编的本端槽位取值；宿主端两端的平台事实依据 Codex 官方文档与 paseo 公开文档（2026-11-18 核对，paseo v0.16.1，并于 2026-12-19 按 paseo v0.22.0 的 release、public-docs 与固定 tag 服务端源码复核 `runtime-paseo.md`、`runtime-claude.md` 的订阅、等待、MCP 和工作区条款），不转载上游正文。其中自原 luno-core（execution、review）、原 luno-ops（入口、github、service-runtime）和原 luno-surge（入口、http-api）迁入的本端句子，来源性质随原文件，不新增吸收件；完整 MIT 正文随包为 `LICENSE.matt-pocock.txt`、`LICENSE.openminis.txt`。

### Minis

全部来自 **OpenMinis/MinisSkills（共用固定提交，见〈共用上游〉）**，精选改写进 `skills/luca-agent/references/minis.md`〔分支 minis-runtime-device〕〈本机特性〉，许可见〈OpenMinis/MinisSkills〉，完整 MIT 正文随包为 `LICENSE.openminis.txt`。

- `ios-dev/SKILL.md` → iSH 文件与进程异常一段。许可依据 `ios-dev/LICENSE`（MIT）。正文所列复制样本之外的上游所述行为，本机未复核。
- `codex-on-ish/SKILL.md` → Codex/iSH TLS 排障一段。许可按 2026-10-25 的 MIT 裁定。
- `apple-reminders/SKILL.md` 第 94–103 行 → 原生 `apple-*` 条款之后关于原生查询完整性的一段。许可依据根 `LICENSE`（MIT，`Copyright (c) 2026 OpenMinis`）。

### 同步与测试资源

`skills/luca-agent/references/sync.md`、`agent-document-writing.md`、`test-authoring.md` 自原 luno-core 迁入：同步流程为自编并取材 Matt Pocock、OpenMinis 的审查与交接判据；书写与测试规则见上〈技能编写与书写〉及 `tools/check-rules.py` 的登记约束。随包许可沿用 `LICENSE.matt-pocock.txt`、`LICENSE.openminis.txt`，不新增吸收件。

### 记忆资源（原 luno-memory，#43 并入）

**mattpocock/skills（2026-10 固定提交，见〈共用上游〉）**：`skills/engineering/retro/SKILL.md` → `skills/luca-agent/references/memory-common.md`〔分支 correction〕。历史取材为机械可判定的编码规范违规先核既有检查是否接通；精简后现役概括为“事故核因果及现有入口是否执行，再决定是否提出修订”。不采用“没有护栏即缺陷”，也不无条件新建检查器或门禁。

memory-common.md 承接跨端共同义务；minis-memory.md 承接 Minis 文件入口、容量/注入与下次写入复核。共同义务未移入 Minis 专属分支。原 luno-memory 的 Matt Pocock MIT 全文移到平台根并继续随包分发。受管技能部署与回读按 `skills/luca-agent/references/sync.md`〔分支 sync-workflow〕执行。

## luca-work

### 运维、GitHub 与执行环境（原 luno-ops）

**openclaw/openclaw@`e4129b6375e3179be5d9ed0a56a35f2871f4e73b`**（2026-09-12）：`skills/github/SKILL.md` → `references/github.md`。精选改写时压入了凭据和远端对象的流程条款，没有搬运上游的命令示例；上游的 GitHub 版和市场版之间另有较大差异。2026-10-11 实测上游可访问。许可为 MIT：该提交根 `LICENSE` 的头三行含 `Copyright (c) 2026 OpenClaw Foundation`；2026-11-06 按该提交逐字节取回，1170 B，sha256 `73571b25…1c29d`，全文随包为 `LICENSE.openclaw.txt`。原完整快照只在 Git 历史中。

**自有表述的资源**：

- `references/service-runtime.md`〔分支 service-runtime〕 的服务排障节于 2026-11-06 依据官方文档（systemd 的 systemctl 与 journalctl、PM2、Docker Compose CLI、nginx 的运行控制与配置测试）独立重写；授权、确认和秘密投影条款是本技能的自有规则。它取代了已移除的 linux-service-triage 来源。
- `references/cfst.md` 的固定用法和脚本由用户 2026-10-30 指定，脚本行为据 2026-10-31 静态核对，没有实际执行测速。
- `references/execution-environment.md` 的 OnlyBoxes 内容是自有表述：官方文档链接和本端实测写在〔分支 onlyboxes〕，宿主风险结论写在〔分支 execution-environment〕的准入理由里。原〔分支 onlyboxes-baseline〕的取证细节（文档访问日期、宿主风险的逐项证据和加固建议）于 2026-11-12 移出运行包，只留在 Git 历史（`6756b5f` 及更早）。

### 写作与本地化（原 luno-authoring）

**davila7/claude-code-templates@`c93d4ee1e1a2ffabbc5084ccf4715d10683f4b82`**（2026-09-11）：`cli-tool/components/skills/development/i18n-localization/` → `references/coding.md`〔分支 i18n〕，要点精选并入，原脚本已退役。退役前的市场版与上游逐字节一致（2026-10-11 实测复核），2026-10-11 实测上游可访问。许可为 MIT：该提交根 `LICENSE` 的头三行含 `Copyright (c) 2025 Daniel (San) Ávila`；2026-11-06 按该提交逐字节取回，1075 B，sha256 `15cc073f…a705`，全文随包为 `LICENSE.davila7.txt`。

**mattpocock/skills（2026-11 固定提交，见〈共用上游〉）**（2026-11-05 核对，上游可取）：`skills/in-progress/writing-shape/SKILL.md` → `references/prose.md`〔分支 prose〕。只吸收原创和结构编辑时先铺陈受众未知而论证需要的概念、删去或合并没有新增作用的段落这两条判据。

**自有表述**：`references/prose.md`〔分支 wordpress〕 的接口要点于 2026-11-06 依据 [WordPress REST API Handbook](https://developer.wordpress.org/rest-api/reference/) 独立重写；授权、确认和回读条款是本技能的自有规则。它取代了已移除的 wordpress-api-gutenberg 来源。

### 代码实施（原 luno-authoring 的 coding 分支）

**mattpocock/skills（2026-11 固定提交，见〈共用上游〉）**（2026-11-06 核对）：`skills/engineering/tdd/SKILL.md`、`skills/engineering/implement/SKILL.md` → `references/coding.md`。历史取材含术语与 ADR、按纵切片推进、不为未出现用法做投机扩展和收尾完整检查；精简后现役保留于〈代码改动〉的沿领域词表、按行为贯通各层、抽象须有依据、最后跑完检查及提交前核差分。原小节名已并入〈代码改动〉。

**mattpocock/skills（2026-10 固定提交，见〈共用上游〉）**：`skills/engineering/diagnosing-bugs/SKILL.md`、`skills/engineering/to-tickets/SKILL.md`。历史改写进复现、诊断与切片条款；精简后现役保留于 `references/coding.md`〈代码改动〉（先复现同一症状、实跑记录、随机故障命中率、行为贯通与分批迁移）；原〔修正与重构〕〔动手前〕小节名及 expand–contract 表述已删减，标为历史或可退役。

**自有部分**：现役〈代码改动〉的可判定验收与先查约定、沿用风格、清本次引入的孤儿、只凭证据排除不可达状态均非上述两上游；历史〔动手前〕小节名与宽重构例外在精简中已删减或合并，标为历史。上游为英文，按句自查未发现同形句，不作更强断言。

原吸收来源已移除，见〈已移除与退役的来源〉。

### CCHP 本端层与官方来源

`references/cchp.md` 保留公开查阅与实例操作的隔离、本端认证与输出边界、组织写入约定、恢复及链路核验、带版本的现场经验。产品功能和版本变化查官网文档及发布说明；本机命令、参数和内置契约查 CLI 帮助、版本及 schema，不维护中文副本。官方技能入口和命中资源按 `references/cchp.md` 的取阅规则完整核读。本端凭据和实例取证边界也按该资源执行。原 `cchp-source.md`、`cchp-workflow-org.md`、`cchp-workflow-providers.md`、`cchp-coverage-rules.md` 已退役，历史取材见 β 前 main 提交 `217ff083cf536cf9f946ffc9a233bc748dffc44b`。本端层保留历史精选改写的 MIT 通知及 `LICENSE.upstream.txt`。

#### cchp

- **历史基线**：[`v0.2.5`](https://github.com/CCH-HQ/cchp-cli/releases/tag/v0.2.5)，标签对象 `9f8875ea0152f56107c63c29895367f9d9507e87` 解引用到提交 `4279ea17d41017841b656562a7de4b2be5ab38fd`。2026-12-04 核对：默认分支 HEAD 同为该提交，`skills/cchp/` 末次变更为 `17654e7b944d7df8d75667bc29453dfa02afb5cd`。6 个技能原件与本机内置逐字节一致，且与 v0.2.2 的对应文件逐字节相同；根 `LICENSE` 的 SHA-256 为 `481c79a8e1493001832cfb2e417e2a698f7f0b0d3b3351a10fa0750e53046cb2`，也与 v0.2.2 相同。
- **已核参考发行**：[官方仓库](https://github.com/CCH-HQ/cchp-cli)。无可核本机 CLI 版本时，取 [v0.2.7](https://github.com/CCH-HQ/cchp-cli/releases/tag/v0.2.7) 的官方资料；版本已知则取匹配发行。按 `skills/luca-work/references/cchp.md`〈现查资料〉执行，不据此推定本机安装或实例版本。2026-12-23 复核：默认分支 HEAD `35f01f69ae43a69ebd902a413645e468b3028f43` 与 v0.2.7 的六份技能文件及根 `LICENSE` 各自 SHA-256 相同。
- **历史随包范围**：在 Agent-Sync 提交 `5b3ea165bb583ad610a7cca6e00ed589101e38db`，上游 `skills/cchp/` 的 6 个原件仍随原 luno-platform 分发，仅将 `SKILL.md` 改名为 `ENTRY.md`，另附上游 MIT 全文；本文件原先登记为 `9aaf6cf1855f381860ef5e9b90fc69f2baf17a95`，两者在这些路径上字节一致。该副本退役后，原文件和精确恢复路径由该提交及下列哈希保留。
- **v0.2.6 核对**（2026-12-12）：标签 `v0.2.6` 的对象为 `92b295dc70038ce2147aaa07d612ebfd7030c181`，解引用与默认分支 HEAD 同为 `a12b2479d3cc7a39fd51ecc39a38cddd22b48256`；`skills/cchp/` 末次变更仍为 `17654e7b944d7df8d75667bc29453dfa02afb5cd`。6 个技能原件及根 `LICENSE` 与 v0.2.5 逐字节相同，上列 SHA-256 不变，当时仍回退 v0.2.5；内置规范标签为 `1.0.19`（不带 `v`）。
- **v0.2.7 核对**（2026-12-19，Linux amd64）：标签对象 `161cb63d48ad62e7ddc81375a7258802396cb135` 解引用到提交 `15f7230aba46f7958113f354266fc2f805b353c4`；该发行的 `skills/cchp/` 末次变更仍为 `17654e7b944d7df8d75667bc29453dfa02afb5cd`。6 个技能原件与本机内置逐字节相同，与根 `LICENSE` 均沿用 v0.2.5 的字节和哈希。无凭据白名单环境下，配置与缓存目录均设 `/dev/null`，已核版本、技能原文及本次涉及的离线 help/schema。`version` 输出的 `spec.tag` 为空串，`spec.commit` 为 `14b1d298ff8298af0076a1efab47d6bb006bc03f`；[官方 PR 21](https://github.com/CCH-HQ/cchp-cli/pull/21)将该规范提交标为 v1.0.19.115，此标识不证明实例版本或契约覆盖 v1.0.19.168。
- **v0.2.5 技能原件 SHA-256**（2026-12-04，固定发行提交 `4279ea17d41017841b656562a7de4b2be5ab38fd`）：`skills/cchp/SKILL.md` `1c9b578ca6df2f8a5aa966bac9bfb42a49005e6f840d42321105919df3e1077d`；`references/auth.md` `0db41d2c9142d8b63e30a0933d257233634e4bd5c0ddcf94356fdfea514af053`；`references/errors.md` `8cca46803de493de7ac75f24be098d7a5e236900a786474529627da68c9a60dc`；`references/output-contract.md` `10bf216fa42ff8ed87aa137898039c72328af10b20279e5f90ea1d0fb0c8d296`；`references/pagination.md` `a49814cd2246eeb69c8f85df2e4b3c37b2a39b7ca833d08892bdc80687760229`；`references/workflows.md` `7b25c59be461c0a2e3e28fdb5a9d3dee0e02eb80d2ad64d2f7c8cef005beb1b3`。
- **许可**：MIT，`Copyright (c) 2026 the cchp contributors`。本端历史精选改写仍随 `skills/luca-work/LICENSE.upstream.txt` 分发完整 MIT 通知。
- **追新**：在官方 GitHub 查对应发行及标签提交，核对该提交的 `skills/cchp/` 原文与许可。参考发行变化时更新本节的取证记录。
- **历史随包文件 SHA-256**（2026-11-23，固定发行提交 `28dcf3c3ae445aeb6240a211359360c475c9e15c`，当时路径在 `skills/luno-platform/references/cchp-upstream/`）：
  - `LICENSE.upstream.txt`：`481c79a8e1493001832cfb2e417e2a698f7f0b0d3b3351a10fa0750e53046cb2`
  - `ENTRY.md`：`1c9b578ca6df2f8a5aa966bac9bfb42a49005e6f840d42321105919df3e1077d`
  - `references/auth.md`：`0db41d2c9142d8b63e30a0933d257233634e4bd5c0ddcf94356fdfea514af053`
  - `references/errors.md`：`8cca46803de493de7ac75f24be098d7a5e236900a786474529627da68c9a60dc`
  - `references/output-contract.md`：`10bf216fa42ff8ed87aa137898039c72328af10b20279e5f90ea1d0fb0c8d296`
  - `references/pagination.md`：`a49814cd2246eeb69c8f85df2e4b3c37b2a39b7ca833d08892bdc80687760229`
  - `references/workflows.md`：`6d8b60137febe77566704505fe9b4e205d7e696477288036018173525bed8976`

## luca-surge

产品事实以官方手册为准；未公开的 dump/watch/key-path 离线事实及本端差异保留。自编/摘要边界、非译本与无原文摘录声明、`agents/openai.yaml` 自写、有限短摘录的逐项及累计核对义务，统一见 `skills/luca-surge/references/SOURCE.md`〈来源与许可范围〉；不得以根 MIT 或 OpenMinis 通知扩大 Surge 材料分发权。

**官方来源例外**：Surge Mac 应用包，非 GitHub 技能仓库。取源、包身份、逐文件哈希及许可按 `skills/luca-surge/references/SOURCE.md`，机器证据见 `skills/luca-surge/references/upstream-manifest.json`；普通使用不补原件，原件和 logo 不进公开 Git 或运行包。哈希不授予分发权；例外仅对该对象有效（`skills/luca-agent/references/sync.md`〈真源与落点〉）。

**OpenMinis/MinisSkills（共用固定提交，见〈共用上游〉）**：精选改写的同机回环内容，不是 Surge.app 的官方更新，与官方来源哈希无关；在线可取性和当前设备行为都未复核。

- `ios-dev/SKILL.md`、`ios-dev/references/loopback.md`、`coredevice-toolkit/references/SURGE_LOOPBACK.md` → `references/command-reference.md`〔分支 diagnostics-coredevice〕〈CoreDevice/RSD 同机回环（第三方报告，非本机验收）〉。许可依据根 `LICENSE` 和 `ios-dev/LICENSE`（均为 MIT）。
- 许可附件为 `LICENSE.openminis.txt` 和 `LICENSE.openminis-ios-dev.txt`，README 与 LICENSE 的不一致及其裁定见〈OpenMinis/MinisSkills〉。`references/SOURCE.md`〈第三方精选改写〉只保留指向本文件的简短说明。

输出脱敏的历史保证边界和使用方契约见 `skills/luca-surge/references/SOURCE.md`〈luca-surge 输出脱敏的保证边界〉。

## Paseo 官方原版配置

Paseo Profile、provider 和 MCP 的早期依据为 v0.17.1 `043f0995d4d7e91ab12f3eecef1afce055a81972`；v0.17.4 的 `trim()`、家目录路径、v0.18.0 的 `systemPrompt` 和后续接口见[固定来源](platforms/paseo/README.md#固定来源)及[家目录布局](platforms/paseo/README.md#家目录布局)。说明与[示例](platforms/paseo/config.example.json)不分发上游代码、补丁、插件或 wrapper；示例不含 `daemon.appendSystemPrompt`，接收范围见 [sync-host](skills/luca-agent/references/sync.md#branch-sync-host)。Ultrafast 依 Codex 模型目录声明；历史模拟中 `model_catalog_json` 可添加该档位，GDR 三条请求均发出 `ultrafast`。两上游使用 `model_catalog_url` 是历史记录，现场 URL/路径不入库。

## 已移除与退役的来源

- **Paseo 服务端补丁与插件**：`platforms/paseo/codex-role-verification-v0.17.1.patch`、`platforms/paseo/LICENSE.upstream.txt` 和 `platforms/paseo/plugin/` 已随官方原版方案退役；旧断言和旧来源段落同批移除，不改历史版本。
- **原 luno-authoring 的 obra/superpowers**：删除 coding 的整个〈交付〉小节（原99 B 判据及标题），而非换同义词；该包通知、`LICENSE.obra-superpowers.txt` 及资源登记同批退役。公共交付义务仍由 core 的 execution 分支承载；core 的 obra 取材和通知不退役。
- **原 luno-coding 吸收上游**（2026-11-06 公开快照时移除）：原上游没有 LICENSE 文件和版权行（2026-10-20 实查全树及 30 次提交历史），许可材料不完整，不具备公开分发条件，因此不随仓库分发其原件，来源注释和登记一并移除。〈动手前〉〈改动〉两节改按可公开取用的 MIT 上游重写，见〈luca-work〉。原快照（2518 B）只作旧私有 `LucaLin233/Agent` 的历史溯源，不是本仓库的来源。重写时按句人工对照了该原文，重写后的两节没有与之同形的句子；这是逐句比对，不是工具全量判等，不作「零相似」这样更强的断言。
- **linux-service-triage**（原 luno-ops，2026-11-06 公开快照时移除）：旧三文件已从 `02f82fb^` 找回，其中 `SKILL.md` 为 3209 B，sha256 `6029658dba3841a9503d18af2c80f448dd45795ae6b90f1aa7b23f96e7daece2`；没有 license 字段或许可证附件。元信息给出的完整提交为 `8d4113eba2202d4cbbbc66ff6c429d846fdcd800`，但原上游两个同名 skills 仓库（clawdbot 与 openclaw 名下）对该提交都返回 404。许可缺口保留，不得虚构。服务排障节已按官方文档独立重写（见〈luca-work〉）；没有持有上游原文，所以没有做逐句比对；本仓库不再含该上游文件。
- **wordpress-api-gutenberg**（原 luno-writing，2026-11-06 公开快照时移除）：原上游仓库和提交已 404，许可状态从未记录，缺口保留。接口要点已独立重写为自有表述（见〈luca-work〉），来源注释和「吸收件」标注已移除。没有持有上游原文，无法逐句对照，因此不就是否含原句作断言，只声明不再以该上游为来源。原 10 个文件只作旧私有 `LucaLin233/Agent` 的历史溯源。
- **LobeHub 端与 lh 工具链**（2026-11-21 退役，仅仓库侧）：四个平台专属资源与 sync-lobehub 分支退役，`lh-collect`／`lh-deploy`／`lh-verify`、共享 `ssh_target` 及专项测试同批删除，`auth-call` 只保留 pr-meta。原接口说明的固定版本证据可从本文件 git 历史取得，不再作为现役来源；实例与既有部署不在本批处理范围。
- **nexttrace**（2026-11-01 退役，仅仓库侧）：`nxtrace/NTrace-core@7ff73b2c51f9f37a9bc1d6139b7053948f0250db`（2026-09-13），原有八个文件，另加同一提交根 LICENSE 的包装附件；七个 references 加 LICENSE。来源以及与固定 licensed ZIP 的逐文件判等历史见 2026-09-21 的归档；不自动更新。
- **luno-* 旧技能名**：luno-core、luno-ops、luno-platform、luno-authoring、luno-surge 已整合为 luca-core、luca-agent、luca-work、luca-surge；旧名仅作历史坐标和旧版恢复标识，不是现役别名，也不再作为派发或加载目标。

## 追新核对

通用判据见 `skills/luca-agent/references/sync.md`〈真源与落点〉：只比对上游 GitHub 仓库的默认分支 HEAD、目标文件的末次提交和内容哈希，并与本地逐字 diff；CCHP 另按上述对象专属要求，Surge 按包内 SOURCE 的官方来源例外。补充做法：

- 先查默认分支的 `/commits/HEAD`，再按路径查逐文件 commits；按固定提交复查日期时，在同一查询上加 `&sha=<固定提交>`。文件日期取 committer 日期，不用目录的最后更新日期代替。
- `releases/latest` 返回 404 只说明没有 latest release，要再查同仓库的 `/releases?per_page=1`，不能把没有 tag 当作没有更新。
- 取得新提交后，在该上游的独立克隆里执行 `git diff <固定提交> <新提交> -- <文件路径>`，核对正文和 LICENSE，不自动覆盖本地取舍。
- 没有仓库的文档页，重取原 URL 并比对快照；取回日期不能当作发布日期。再分发许可未裁定时只改写接口事实，不转载正文或套用技能的 MIT。

合并及共读资源迁移历史见提交 [`484de55052413ef2004d5e588d5a0540bcf88826`](https://github.com/LucaLin233/Agent-Sync/commit/484de55052413ef2004d5e588d5a0540bcf88826) 及后续 git 历史；现役路径以本文件和 `tools/sync-targets.json` 为准。

## 独立入口合并历史

基线 `86b6f088835c8a25f2c4843bc032f4bca301f76b`：独立 cchp、luno-memory 并入原 luno-platform，不卸载 CLI、不迁移记忆数据；当时新安装只用 `skills/luno-platform/`。CCHP 当时按原字节迁入的文件及恢复点见〈cchp〉，不再随包安装。现由 luca-work 承接 CCHP、luca-agent 承接记忆资源。

受管技能部署与回读按 `skills/luca-agent/references/sync.md`〔分支 sync-workflow〕执行。
