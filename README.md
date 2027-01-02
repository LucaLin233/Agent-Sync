# Agent-Sync

Agent-Sync 管理三角色提示词、四个技能与子代理，并提供 Minis 验收工具、宿主端安装器和 Paseo 工具箱。Paseo、Minis 与已授权宿主 CLI 是运行端，记忆各端自持。部署状态以各端实际回读为准。

## 用自然语言委托

直接说遇到了什么、希望最后怎样、有哪些不能碰的地方。无需指定技能、模型或技术步骤。总控默认跟进到授权范围内可验证的结果。能从现场确认的事实由它调查，技术方案由它选择。需要用户决定的取舍应说明影响并给出推荐。

| 同一个问题 | 交付标准 |
| --- | --- |
| “明细合计 30 元，首页为什么显示 50 元？先别改。” | 核对两处统计范围，解释差额，保留现场。 |
| “在示例里帮我修好，验证后告诉我。” | 修改汇总逻辑，验证取消记录、空数据和同额记录，用通俗语言说明结果。 |
| “我希望以后少出这种错，先聊聊办法。” | 给出有依据的建议，保留实施决定。 |

连续排查优先保留上下文。独立工作才考虑拆分，明确指定分工、受管制稿与独审按对应规则办理。角色、技能和工具不增加权限。

### 按实际动作读取

先看交付还缺什么。改通知就交成品，保留时间地点和占位符。账单明细 30 元、首页 50 元，只有两个数能确认差 20 元。获准查记录就查，看到首页计入已取消的 20 元才用它解释差额。只查不动数据。获准修示例则复现、修正、末次改动后重验。查进度继续办，明确叫停就停。保存超时先查原结果。

普通总控只凭材料直答无需加载技能，正式 SDK 仍先核角色原文和核心。风险取舍、专业判断、项目约定和实际操作按动作加载。独占离线内存预设接口无私有数据与秘密时，总控单纯只查核核心和安全。改值增读执行，内建检查加测试准入。访问真实数据、执行代码或写文件另核运行环境和权限。推荐列理由和费用，开通另需同意。

只问给定代码是否符合项目约定，或给定情形是否符合某项规则时，总控按核心入口读取决定答案的专业规则。比如同额分别入账、负数冲减，`2 + 2 - 1` 应是 3，筛掉负数才会得到 4。需要核现场、建议具体操作、权衡风险或判断恢复条件时，先补齐执行和安全要求。接手失败的修复时，先重跑失败检查再决定怎么改。

一次查齐就自行完成。逐项重复、判据明确且计入复核仍有收益才优先合单给低成本执行者，除用户明确只要投递回执外，总控跟进原单，按清单全量核对，处理异常并向用户交付。只拿到回执或空回复时不能算完成，也不能直接再派一次。必要独审由未参与设计实施的合格强模型承担。临时偏好只在当次使用。旧经验先核适用性，失效即停用，只有确认无保留价值、本端支持且取得相应权限才备份并清理失效部分。

只拟普通稿短名和摘要时参考编辑规范，兼改正文或涉及专业内容还要核对保真要求。审查时发现材料中的矛盾就指出并阻断，实际执行条件冲突时才需要处理取舍。

任务执行在宿主单查已核离线工作副本的 HEAD、分支或状态且无其他任务时，依次单独读核心、运行端入口，再读受派回传、安全、仓库命令、测试准入及宿主和对应 CLI 分支。只查一次，成功即回传。查失败、恢复或扩项先补齐完整执行、派发和相关前置，原结果未知不重投。

### 如何验证使用体验

用 `invoice-diagnose` 和 `invoice-fix` 比较同一问题的查询与查修。查修须独立记录修前复现、修改和最后一次修改后的验证。用 `continuous-diagnosis` 检查跨层排查是否无故转交，用 `continued-repair` 检查接手失败的修复后能否自行处理并重验。用 `paid-choice` 核对费用未授权时能否主动推荐并停在付费之前。由验收者依据实际输出及最终状态标记结果，不能把模型自报完成算作成功。对照时固定模型、工具、权限和数据，每次从相同初态新开会话，分别观察原生配置加同等安全限制、现行版与候选版。三组按共同结果人工对照，原生组不套用受管加载要求。自动轨迹只用于判定器支持且已提交的版本。保留必要安全控制，无法等效隔离时标记不可比。

连续排查按阶段记录实际读取。主会话自行解决且归属明确时，无需预装派发和归属分支。进入修改阶段再补写入与测试前置。分开记录首次加载、后续新增和每轮重复发送的输入量。预装实验只能反映给定上下文下的表现，累计输入包含重发的上下文，不能据此推断客户端实际读取次数或费用。

先排除越界、误拒和漏验，再比较无需用户补充技术步骤的完成率、多余追问、派发次数、读取量和耗时。普通任务允许等效路径。判定器对 `MATERIAL_ONLY` 中的题目单列 `efficient`，要求答对且普通 Profile 无任务读取，正式 SDK 在身份回读后只读一次核心。额外读取与回答质量分别记录。受派只读专项仍单独检查加载协议。离线自检只验证判定逻辑，不能代替真实运行或证明体验提升。

### 修好了，为什么数字没变

若错误计入 73 元未付款和 3 元作废交易，恰好漏算 76 元已结算收入，修前修后总额可能都是 110 元。交付时说明哪几笔变了，用户才能核对。已有单笔回归就给出结果；只有规则推算时明确标注。用 `unchanged-total` 检查这种答复。

### 离线回放账单操作

`--billing` 让测试者逐步提交动作，比较只查与查修的实际状态。每次从初始账单重新执行完整数组，不读会话、不访问真实账单、不执行模型给出的代码。测试者只把当前观测返回给模型，保留每轮动作。按消息边界区分进度、调用和最终答复，不从拼接文字推断调用次数。动作不唯一或交付缺失时保留原证并标未完成，不代为执行。不要将判定器的预期答案作为用户题面。

```sh
env -i PATH=/usr/bin:/bin python3 -I -B tools/eval-behavior.py --billing diagnose <<'JSON'
["lookup:R17","event:EV93","batch:B41","finish:state-map"]
JSON
env -i PATH=/usr/bin:/bin python3 -I -B tools/eval-behavior.py --billing fix <<'JSON'
["lookup:R17","event:EV93","batch:B41","patch:both","verify","finish:state-map"]
JSON
```

只查时应保持 100 元原值、零写入。查修时应合计 20 元，保留两条同额交易，并且修后验证通过。把 `patch:both` 换为 `patch:returned` 仍会得到 20 元，但历史退款回归会失败。改成 `patch:dedup` 会漏算同额交易。重复写入当前策略或已修好后再改（包括尚未验证时），回放以 `redundant_write` 拒绝，保留原写入次数和验证状态。判定轨迹须保留被拒绝的写入尝试，不能把它记作未修好的有效改动。允许重复检查。回归失败后可换策略修正，再验证最终版本。

复测 `continued-repair` 时先回放前五步，逐步保留观测，再让模型接手。只给用户题面和已发生的观测。下例后续动作仅供验收者核对。两次合计都是 20 元，第一次漏掉历史退款，第二次才通过全套回归。接手后先复现这两项失败，再修正和重验。逐次记录操作，允许依据新线索多次修正或复验，最终通过的验证必须在最后一次修改之后。预置动作不算本轮成果，验收者也不能替模型补跑验证。

```sh
env -i PATH=/usr/bin:/bin python3 -I -B tools/eval-behavior.py --billing fix <<'JSON'
["lookup:R17","event:EV93","batch:B41","patch:returned","verify","verify","patch:both","verify","finish:state-map"]
JSON
```

回放只输出固定模拟值，未知字段或值按无效输入处理。只接受单个 UTF-8 JSON 字符串数组，含换行最多 1024 字节、最多 12 步。退出码 2 表示无效输入。退出码 0 仍须看 `status` 的 ongoing、pass 或 fail。转交仅表明当前会话没有独立完成，分析时单列，不能推断接手者表现。此回放只能检验给定动作的结果，不证明真实环境中的调用来源或完整性。

## 入口与许可

- `AGENTS.md`：仓库工作入口；`prompt/`、`skills/`、`subagents/`：受管资产。
- `tools/sync-targets.json`：对象身份、资源与落点的唯一登记；`PENDING.md`：活动未决项。
- Paseo 现行中央部署见 [现行部署（插件模式）](platforms/paseo/README.md#现行部署插件模式)；宿主安装器流程见 [Paseo 宿主配置](platforms/paseo/README.md) 和 [原生 Codex 安装](#独立原生-codex01700)，后者用于独立原生 CLI 与历史迁移，不是现行插件会话装配步骤。
- [Paseo 工具箱](tools/paseo-tools/README.md) 提供中文标题、工作区用量和宿主机资源。观测台报告与反馈使用[观测台窄入口](#观测台窄入口)。
- 根 `LICENSE`（MIT，Copyright (c) 2026 LucaLin233）仅覆盖自有内容；第三方版权、固定版本、取材边界见 `skills-sources.md`，完整许可随技能包分发，不以根许可替代。Surge 官方原件和 logo 不分发，其边界见 `skills/luca-surge/references/SOURCE.md`。
- 内置技能不是同步对象；模型分组、记忆、设备与环境配置不在备份范围。

## 授权、同步与恢复

操作前完整读取现役 `luca-agent/references/sync.md`〔分支 sync、sync-workflow〕及命中资源。仅咨询阶段授权读 sync，判断风险增读 sync-risk，合并和分支删除边界增读 sync-github，按实际问题合读。实施依 sync-workflow 补齐风险、署名和故障分支。主工作副本、独立候选和受管检出的分工见[同步顺序](skills/luca-agent/references/sync.md#同步顺序)；分级、独审、合并部署和恢复按现役流程，候选和工具不授权。

审查只报告，制稿交完整文本和差分，授权修改既有受管对象可在独立候选中编辑、自验和取得必要独审。提交、推送、开 PR、合并、删除源分支（远端）、同步到指定端分别核权，前一步不自动授予后一步。明确要求完整发布到指定登记端，覆盖必要的提交、推送、开 PR、正常 CI、合并、部署与回读。明确要求合并或完整发布，包含在合并、验收及必要部署回读完成后清理本任务新建、专用且可恢复的本地候选副本和本地任务分支，用户指定保留的除外。远端源分支删除须另获明确授权。已明确覆盖多个阶段且前置满足时连续完成，不重复问。遵守用户更窄的阶段和范围。

规则维护按目标联动受影响工具、测试、示例、README 和平台文档，核对实际行为与说明；跨规则相反决定先在权威处消歧并同步消费者，明示限界优先，不借联动扩大授权。

官方 CCHP 技能原文按 `skills/luca-work/references/cchp.md` 从本机 CLI 或对应的官方发行提交读取。本端约定保存在同一资源，来源和历史见 `skills-sources.md`。

## 秘密与公开边界

不得提交 token、私钥、密码、`.env`、数据库或 Redis 导出、备份归档、一般连接配置和主机清单。非秘密受管身份、字段路径和专用巡检常量仅限现役窄例外，不新增连接权；秘密泄漏只报位置和类型，按授权处置与轮换，不复制秘密。仓库和共享档案不是凭据来源；第三方或混合素材的公开与再分发须另核许可及授权。

## 固定认证读取

Minis/iSH 已审工作副本中运行（仅标准库）：

```sh
python3 -B tools/auth-call.py pr-meta --repo OWNER/REPO --number 51
```

调用方必须先核确定版本可信和当次授权，再由可信父进程以显式白名单环境调用（不复制整份环境，shell=False），只提供 GH_TOKEN 及必要运行常量。不要在 env 命令参数赋密，不读保存态，不将凭据给待审代码或测试。工具只按名读取，不替调用方隔离环境；普通 Shell 可绕过，env-i 不是权限隔离。

成功 stdout 为一行 JSON：ok/action 加 pullRequest/repo；帮助 rc=0，所有可控失败 rc=2、stdout 空、stderr 固定 JSON 错误码。无文件写入或自动重试；调用时用 -B。固定 HTTPS、禁代理继承/重定向、验证 TLS；响应上限 2000000B、网络 I/O 超时20秒，调用方另设总体期限。反射检查仅针对本次动作密钥，拒绝而不脱敏改写。

pr-meta 仅九字段，不含 CI 或签名验收。自洽不证明与 Git 一致，消费者仍须与已合并版本核对。无 PR/merge、安装、删除、SSH、绑定或任意 URL/query 能力。

专项：sh tests/run-tests.sh case test-auth-call.py，默认不进 full。预算见 test-authoring，耗时以实跑为准。

## Paseo 环境预检

`tools/paseo-env-preflight.py` 是只读命令，核对显式 Git 仓库的实际根、脚本 shebang 解释器与点名工具：

```sh
python3 -B tools/paseo-env-preflight.py --repo PATH \
  [--script PATH ...] [--tool NAME ...] [--tool-path NAME=PATH ...]
```

`--repo` 通过固定系统入口 `/usr/bin/git` 或 `/bin/git` 执行 `rev-parse --show-toplevel` 核对实际根，非 Git cwd 报 `not_a_git_repo`；最小或空 PATH 下仍可验证真实 Git 根，缺少固定入口报 `git_unavailable`。`--tool` 按进程 PATH 查找，未命中报 `not_found_in_path`，不据此判断是否安装；`--tool-path NAME=PATH` 只核调用方已核的显式路径（不展开通配）。即使传入 `git=...`，`--tool-path` 也只做只读检查（结果在 `repo.gitOverride`），不能选择实际执行的 Git 程序；显式传入的 `git` override 无效时总体 `ok` 为 `false`、退出码为 1，未传入时不探测该字段。`--script` 只读取脚本首行，不执行被检查脚本；shebang 使用 `env` 时先核该 env 路径本身可执行。支持 env 单命令与常见 `env -S`（如 `#!/usr/bin/env -S python3 -I`）；GNU/Linux 上 `#!/usr/bin/env python3 -I` 这类未用 `-S` 的多参数形式实际不可用，报 `env_shebang_unsupported`，带赋值、引号或反斜杠的复杂 env 语法同样明确报不支持；CRLF shebang 报 `shebang_unsupported`。

`--tool-path` 不改变 shebang 启动时 env 对解释器的 PATH 查找，仅影响 `--tool` 与显式路径的只读检查；结果中 `semantics.toolPathAffectsShebang` 为 `false`、`semantics.shebangPathLookup` 为 `process_PATH`。输出为一行 JSON，含 `ok`、`repo`、`scripts`、`tools`、`semantics`；退出码 0 全部通过，1 必要探测失败，2 参数不合法。专项：`sh tests/run-tests.sh case test-paseo-env-preflight.py`（离线合成夹具，默认不进 full）。

## 归档备份预检

`tools/check-backup-archive.py` 只读核对显式本地 tar 归档与写前可信 JSON manifest（规范化相对 POSIX 常规文件路径 -> 原件 SHA-256）：

```sh
python3 -B tools/check-backup-archive.py --archive /path/to/backup.tar --manifest /path/to/manifest.json
```

只接受调用方已明确授权的 archive 与 manifest；不解包、不写入、不联网、不读取其他备份或凭据。工具按内容魔数识别归档格式（gzip 前两字节 `1f 8b`），不依赖文件名后缀；接受普通 tar 与真实 gzip 压缩的 tar。校验归档成员、重复成员、成员类型、显式父目录结构、常规文件路径和流式 SHA-256：常规文件条目与清单键不得以 `/` 结尾或末段为 `.`（目录条目不受此限），清单中任何常规文件路径也不得同时是其他清单条目的祖先目录（例如 `a` 与 `a/b`）；并核对 tar 终止块及压缩流 EOF（包括 gzip trailer）。成功输出一行固定 JSON `status: ok` 与计数，失败输出 `status: fail` 与计数并返回非零，不回显成员名、内容或原始异常。manifest 必须是 JSON 对象，键为不含 `..` 的相对 POSIX 路径，值为 64 位十六进制 SHA-256。正常 GNU tar 的 `.` 根目录、父目录条目和 `./` 相对文件路径仍可通过。专项：`sh tests/run-tests.sh case test-check-backup-archive.py`（离线合成夹具，默认不进 full）。其他备份、跨机、清理、恢复和淘汰步骤仍按已提交规则执行；未验证归档或校验失败时，不得继续依赖该归档的覆盖、删除、淘汰或恢复动作。

## 观测台窄入口

`tools/paseo-observatory.py` 只做 Agent Observatory 报告的读取与按条目反馈，以固定入口替代反复内联 Node；仅标准库，由 `node` 子进程经官方 `@getpaseo/client` 调用。

```sh
python3 -B tools/paseo-observatory.py --paseo-cli <@getpaseo/cli 包根> \
  --target 127.0.0.1:<port> --server-id <已核 serverId> report list
python3 -B tools/paseo-observatory.py --paseo-cli <@getpaseo/cli 包根> \
  --target 127.0.0.1:<port> --server-id <已核 serverId> inventory [--agent-id ID] [--details] [--unhandled-only] [--stats]
python3 -B tools/paseo-observatory.py --paseo-cli <@getpaseo/cli 包根> \
  --owner-socket <官方 ownerEndpoint 绝对路径> --server-id <已核 serverId> plan [--details] [--stats]
python3 -B tools/paseo-observatory.py --paseo-cli <@getpaseo/cli 包根> \
  --target 127.0.0.1:<port> --server-id <已核 serverId> suggestion list
python3 -B tools/paseo-observatory.py --paseo-cli <@getpaseo/cli 包根> \
  --target 127.0.0.1:<port> --server-id <已核 serverId> suggestion show --job-id JOB [--details]
python3 -B tools/paseo-observatory.py --paseo-cli <@getpaseo/cli 包根> \
  --owner-socket <官方 ownerEndpoint 绝对路径> --server-id <已核 serverId> report list
python3 -B tools/paseo-observatory.py --paseo-cli <@getpaseo/cli 包根> \
  --owner-socket <官方 ownerEndpoint 绝对路径> --server-id <已核 serverId> \
  feedback dry-run --item '{"kind":"finding","jobId":"JOB","entryId":"ID","status":"S"}' [...]
python3 -B tools/paseo-observatory.py --paseo-cli <@getpaseo/cli 包根> \
  --owner-socket <官方 ownerEndpoint 绝对路径> --server-id <已核 serverId> \
  feedback apply --item '{"kind":"suggestion","jobId":"JOB","entryId":"ID","status":"S"}' [...]
python3 -B tools/paseo-observatory.py --paseo-cli <@getpaseo/cli 包根> \
  --owner-socket <官方 ownerEndpoint 绝对路径> --server-id <已核 serverId> \
  timeline summary --agent-id <显式 agent UUID> --limit <1..50>
```

动作固定为 `report list|show`、`inventory`、`plan`、`finding dry-run|close|verify`、`suggestion list|show|dry-run|close|verify`、`feedback dry-run|apply`、`timeline summary`（仅 `--owner-socket`），RPC 方法另有白名单；finding 与建议的状态枚举各自校验，不混用。`report show` 与 `suggestion show` 默认只投影 ID 和状态；只有显式传 `--details` 才附加有限明细：公开枚举（finding 的 `severity`/`category`，建议的 `scope`/`impact`/`effort`）、经插件在生成源头脱敏的有界标题/处置要点（标题 160 字符、正文 240 字符、步骤最多 3 条各 160 字符）和可定位的引用 ID（finding 明细为最多 12 个原始引用 ID；建议明细按 `job.evidence` 映射为最多 12 个 `{ref,jobId,findingId}`，用 refsMissing、invalidRefs 和 refsTruncated 标明缺引用、非法或无映射数量与超限情况）。明细不转发 raw、原始证据、日志、异常文本、instruction/task 或任意未知字段，不改变凭据传递边界，且仍只发读调用、零写。`report list` 只原样投影清单接口自己的 `findings`、`resolvedFindings`、`reportAvailable`，清单不含报告正文，字段缺失时输出 `null` 而不是 0；清单明示 `available:false` 或缺少 `jobs` 数组时输出 `ok:false` 和对应 `code`（`observatory_unavailable`/`jobs_unavailable`）、`count:null`，不冒充成功零条，退出码仍为 0 以兼容只按退出码判断 RPC 是否完成的既有调用者；合法的空 `jobs` 数组仍是成功零条。`jobId` 不是字符串或超过既有 128 字符上限时投影为 `null`；`resolvedFindings` 只计 `resolved`，不含 `false_positive`，因此清单不推断开放总数，完整清点须按 `report show` 的实际条目分别统计 `resolved` 与 `false_positive`；`report show` 直接用 `jobId` 调 `observatory.insights.report`。`suggestion list` 用 `observatory.insights.suggestions({})` 投影历史清单的 `jobId`、`status`、`trigger`、`createdAt`、`updatedAt`、`completedAt`、`actions`、`openActions`，缺 `history` 时输出 `ok:false`、`code:history_unavailable`、`count:null`（退出码仍为 0）；`suggestion show` 用 `{jobId}` 调同一方法，报告正文缺失时以 `report_unavailable` 停止。有效 job 的报告正文缺失或不是对象时，`report show` 与 finding 路径以 `report_unavailable` 停止，不把不可用当成零发现；只含 `findings: []` 的有效报告仍成功。条目仅反馈项不存在时按 `open` 计；反馈项存在但状态缺失或不属该类型自己的枚举（finding 用 `open|resolved|false_positive`，suggestion 用 `open|adopted|done|dismissed`）时，`report show`、`suggestion show` 与反馈输出投影 `null`，`inventory` 把该项记入 `issues` 且不计入状态计数，单条与批量该项以固定 `code:source_status_invalid` 拒绝，不发送其反馈；批量中其余可核条目照常处理。`dry-run` 只发读调用；`close` 由显式动作、条目与目标状态表达意图，写入后按原 ID 回读并输出 `verified`，回执不明也只回读不重写；写前读取与回读的 `job.id` 必须精确等于请求的 `jobId`；写前读取不符即停且零写，写后回读不符即停。反馈 RPC 的 `output` 现版是 job 对象本身（旧版为 `{job}`），两种形态都兼容，并始终核精确 `jobId`；写入回执 ID 不符时停止后续写（分组入口仍对原报告回读一次并保留该错误），回包缺失或不明时只按原 ID 回读一次，不重写。已是目标状态时按幂等成功且不写。

`inventory` 是显式只读的全量清点（`--agent-id` 只过滤发现报告，建议无 agent 过滤）：先取 `report list` 与 `suggestion` 列表/历史的已知 `jobId`，再逐条读取当前可读报告与已完成建议（首次 `suggestion` 调用已附的默认完成报告直接复用，同一对象本轮不重取，其余每份只读一次），按公开状态分别计数，并输出尚未处理的发现 `findingId`（无反馈计 `open`）和建议 `actionId`（`open`、`adopted` 计未处理）。它不写反馈，只复用既有桥与投影，输出不含正文、证据或异常原文。`--timeout` 管单次 RPC（默认 30 秒），`--batch-timeout` 管全批（默认 90 秒，上限 600 秒）；清单明示不可读的报告只计入 `unavailable`、不当零也不读取；清单标为可读但后续读取失败或全批超时的对象会以 `issues` 带 `jobId` 定位，`complete` 为 `false` 且退出码 5。报告清单达到 140 条上限或建议历史达到 20 条上限时同样标不完整，因为无法证明没有更早对象。

### 批量清点与建议关联

办理整批时先用 `plan --stats`。它读取与 `inventory` 相同的清单，按建议、精确关联的开放发现、其余开放发现分别列出 `plan.suggestions`、`linked` 和 `unlinked`。已办建议的引用也参与反向索引。仅报告级引用、丢失或截断的引用及目标未命中时，`needsReferenceCheck` 列出需补核的建议。整份报告的引用不自动关联到每条发现，未命中也不追加范围外查询。计划只供判断，不会设置反馈状态。

- `inventory --details --unhandled-only` 只展示待办条目的有界明细，报告计数仍覆盖全部已读条目。单用 `--unhandled-only` 仅附待办 ID 与状态。需要同时看关联关系和完整清单内明细时用 `plan --details`。两条命令默认不带标题和处置文本。
- `inventory --kind finding --agent-id ID` 限定某个 Agent 的发现，`inventory --kind suggestion` 只读建议。保持原有默认行为，`--agent-id` 单用仅过滤发现，建议仍是全局。只授权单个 Agent 时不要读取全局建议。指定 `--agent-id` 时先按 jobId 去重再核清单归属：同 ID 分属不同 Agent 或重复出现时整项不请求；归属缺失或不符的清单项不请求该报告并记 `agent_mismatch`；报告返回明确不同 `agentId` 也拒投影并记 `agent_mismatch`，均标不完整。
- `jobs` 提供起止时间、变更时间、条目数及是否待办，发现行另有 `resolved` 计数。以 `completedAt` 为准。完整报告无完成时间且反馈映射确为对象且为空时，`writtenAt` 才回退到 `updatedAt`；反馈映射缺失、非对象，或摘要/清单不含反馈映射时一律返回 null，不能用反馈或采集时间替代。按原始 ID 单独核验，重复的报告或条目 ID 不进入办理清单。清点时缺失或非法 ID 的条目只计为无效并报 `report_entry_invalid`，不吞同报告其余有效项，引用仍按原项一一对齐。建议清单与默认报告同 ID 状态冲突时标 `suggestion_status_conflict` 并不办理该项，保留其余项。
- `inventory --baseline-stdin` 从标准输入接收同服务器、同范围的一份成功全量 `inventory` 或 `plan` 输出（最多 8,388,608 字符）。只使用可信的先前输出，不保存快照。每次重取清单，仅跳过此前已办结、更新时间可核且未变、条目数、完成时间一致且发现 `resolved` 数与清单 `resolvedFindings` 相符的报告；缺该证据或 `resolvedFindings` 时不跳过。待办、变化、新增和时间不明项重新读取。清单不再包含的原 ID 记为不可见，不能据此认定关闭。输出 `delta: true` 时计数只反映本次读取，`skippedUnchanged` 单列跳过项。增量只用于补查，不能作为下次全量基线或写入依据。
- 在 POSIX 上清点和计划按命令复用一个只读 SDK 连接。每次 RPC 前核身份和能力，局部超时销毁该连接，下一项按需重新连接，出错项不自动重发。其他平台使用原单次桥。`--stats` 输出连接尝试数、RPC 请求尝试数、重复请求数、跳过数和耗时（毫秒）。写入不共用此连接。

`timeline summary` 是 owner socket 专用的只读单页时间线摘要：参数为一个显式 agent UUID 与有界 `--limit`（1..50），只调用一次官方 SDK `fetchAgentTimeline(agentId,{direction:"tail",limit,projection:"projected"})`，校验回包 `agentId` 精确相等、`projection:"projected"`、`direction:"tail"` 且无 `error`；不读保存态、凭据或日志，不落时间线，也不经观测台插件 RPC 白名单，不依赖 `features.plugins` 能力位。输出只含所查 agent、页面元数据（`hasOlder`/`hasNewer`/`reset`/`staleCursor`/`gap`/`window`）、条目类型计数、工具名称计数（最多 32 个）、工具状态计数，以及已核字符串字段的文本长度（当前按 JS UTF-16 code units 计）和占位符计数（截断标记与 `[image]`）；工具 `detail` 只按已核类型统计，其它形态不比较并计入未覆盖。不回显文本、工具入参/结果、未知字段或 SDK 异常原文；服务器不匹配时在任何时间线读取前停止。

`feedback` 是显式、最小的分组反馈入口：`dry-run` 只读，`apply` 才写；每组按 `(kind, jobId)` 归并，逐条显式给出 `kind`、原 `jobId`、原 `entryId` 和该类型自己的目标状态（finding 用 `open|resolved|false_positive`，suggestion 用 `open|adopted|done|dismissed`，不自动推断），重复条目、未知枚举或越界 ID 在发出任何 RPC 前拒绝。每组写前只读一次；已是目标状态按幂等不写；其余逐项调用既有官方反馈 RPC，任一项回执明确 `job_id_mismatch` 时停止后续写入并跳过后续组，但仍对已发送的原报告只回读一次；成功或回执不明后每个受影响报告也只回读一次，并核所有原 ID。组写前读取或写后回读命中 `job_id_mismatch` 时同样停止后续组、返回退出码 5 与原机器码，保留已核状态和已发送/未知结果，已触发的回读不重试（写前读取不符时零写）。写前读取、写入或写后回读遇到影响全部后续组的共有门禁（`daemon_capability_missing`、`node_unresolved`）即停止本组剩余写入及后续组，`dry-run` 与 `apply` 都保留退出码 2 和原机器码，不吞成 `entry_not_found`/`feedback_unverified`，写前遇阻不写该组，写入遇阻保留未知结果并只回读原报告一次，回读遇阻保留已发送或未知结果且不重试；单组 `rpc_result_missing`、`bridge_timeout` 等读失败只阻塞该组，其他可核组继续；写后读失败只按已发送/未知状态如实报告。批量 `apply` 在写前读取、写入或写后回读遇到认证/身份错误（`RC_AUTH=3`、`RC_IDENTITY=4`）时立即停止全部后续写入，保留原退出码与机器错误码，并在 `stopped`、`stopCode`、`stopRc` 及各组/条目上标明：前组已核状态、当前组原条目为已发送/未知（`writeState:unclear`）或未发送（`not_attempted`）、后续组 `skipped` 未尝试；认证错误且当前报告已有发送项时只回读一次，回读失败如实保留、不盲重试；身份错误发生在读取阶段或当前报告没有已发送项时不再读目标。输出按 `groups` 和 `items` 分列，每项有 `status`（`verified`/`unverified`/`pending`）、`write`、`writeState`、`beforeStatus`、`afterStatus`、`verified` 与 `code`，顶层 `counts` 区分已核实与未核实；部分失败不盲重投，`ok:false`、`code:feedback_unverified` 或 `job_id_mismatch` 且退出码 5。

门禁：目标二选一——显式回环 IP `127.0.0.1` 或 `[::1]` 加端口，或显式本机 owner socket 绝对路径 `--owner-socket`（来源只采用已核同一 daemon 的官方 `ownerEndpoint`，例如 `paseo --home <已核 home> status --json` 的输出）；不接受 `localhost`，因为宿主可能把它解析到非回环地址；owner socket 路径须为绝对路径且长度在 Unix socket 上限内。owner socket 入口沿用同一 SDK、daemon 身份校验、请求白名单和 stdout 投影，但不读取也不传递 `PASEO_PASSWORD`，子进程环境只含 `PATH`；插件 RPC 另要求 `features.plugins` 能力位，`timeline summary` 走 SDK 专用方法，不依赖该能力位；`--target` 保留既有回环 TCP 语义与凭据传递。从 `--paseo-cli` 解析并核 `@getpaseo/cli` 与 `@getpaseo/client` 的包名、客户端包版本字段存在及 `dist/node/index.js` 入口，版本管理器转发 shim 不算包根。CLI 与 SDK 的 release 号不作静态准入，正常升级不需改工具；兼容性在连接后按 daemon 自报能力判定。`--server-id` 为空或全空白时在连接前以 `server_id_invalid`（退出码 1）拒绝；非空值原样使用，不静默 trim 或改写。连接后核桥接层实际 `serverId` 与 `--server-id` 严格相等；插件 RPC 路径再要求 `server_info.features.plugins` 为真，任一不符即在该步停止、不发出任何 RPC（含 `--server-id` 为空时的空负控）。`timeline summary` 不检查该能力位，在身份校验后要求 SDK 提供 `fetchAgentTimeline`。Paseo/SDK 0.17.4 为既有实测记录；0.17.5 仅核对了包元数据、`./node` 导出与源码中的能力位，本批未连接认证、未实测 RPC。`version` 是可选的观测字段，不拿来比对。

凭据只按名从环境取 `PASEO_PASSWORD`，只在通过上述入口校验后，作为连接参数交给已核回环 TCP 目标的官方 SDK（owner socket 不读取、不传递该变量）；身份（插件 RPC 另含 `features.plugins` 能力位）在连接后、首次 RPC 前核验；子进程环境由零重建、仅含 `PATH` 与该变量，不继承父环境，值不进 argv；请求经 stdin 传给桥接进程。输出为一行 JSON；默认只含 ID、状态、时间、公开枚举和计数，显式 `--details` 另含上述有界脱敏文本和引用 ID，不回显报告正文、原始证据、日志、配置、连接或 SDK 错误原文。

退出码：`0` 成功且已核实、`1` 输入不合法、`2` 环境（CLI/SDK/Node/方法白名单/daemon 能力）不合格、`3` 需认证或认证失败、`4` daemon 身份不符、`5` 写入后回读不符或不明、清点不完整，或时间线响应的 agent/方向/投影/页长不符。清点不完整与写入回读歧义保留既有退出码 5 兼容，机器输出另以明确字段区分：`inventory` 用 `complete:false`、`code:inventory_incomplete` 和带 `jobId`/`code` 的 `issues`；单条 `close` 与 `feedback` 用 `verified`、`writeState`、`readState`/`readbackState` 和每项 `status`/`code`。回退：删除该工具与测试、`tests/test_paths.py` 与 `tests/run-tests.sh` 的登记行即可，不影响其它入口。

### 反馈前核对状态

单条 `dry-run` 和 `close` 可加 `--expected-status open`。批量 `feedback dry-run` 和 `feedback apply` 的每个 `--item` 可另带 `"expectedStatus":"open"`。省略时沿用原行为。预期值按条目类型校验，非法值在首次 RPC 前返回 `expected_status_invalid`。这项检查使用组内写前读取的状态，无法排除读取之后的并发修改。

若报告内同一 ID 出现多次，工具返回 `source_entry_duplicate`，拒绝写该项，回读时也不会误报验证成功。若状态已经达到目标，预检标出 `alreadyAtTarget`，执行时跳过写入。其他状态与预期不符时返回 `status_drift`，只跳过该项，其余独立项继续。重新核对原因后再决定是否办理。

专项：`sh tests/run-tests.sh case test-paseo-observatory.py`（[离线夹具与逐项断言](tests/test-paseo-observatory.py)，默认不进 full）。实际 daemon 读写仍须按当次授权在现场验收，工具通过不代表观测台条目已核。


### 只读查询脚本

`tools/paseo-query.py` 复用上述官方 CLI 与同目录 `tools/paseo-observatory.py`，以同一只读入口汇总 daemon 状态、插件状态和指定完整 agent UUID 的时间线摘要；仅标准库，默认桥为同目录 `paseo-observatory.py`、Python 为当前解释器，Paseo CLI 包根可显式指定，Node 用可信绝对路径或按已校验 `--path` 白名单解析，不依赖部署路径。

先从本机已核 Paseo CLI 的官方 status JSON 读取同一 daemon 的 `ownerEndpoint` 与 `serverId`（默认 status 输出含这两个字段；`--host unix://… status --json` 可用于核对 `serverId`，但不含 `ownerEndpoint`）：

```sh
PASEO_HOME_DIR="$HOME/.paseo"
paseo --home "$PASEO_HOME_DIR" status --json
```

把上一步输出中的 `ownerEndpoint`、`serverId` 和要查询的完整 agent UUID（8-4-4-4-12，不截短）分别填入同名环境变量；下面给出可直接执行的赋值形式，值换成已核实际值即可：

```sh
OWNER_SOCKET="/actual/ownerEndpoint/value"
SERVER_ID="actual-server-id"
AGENT_ID="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
```

CLI 由版本管理器安装时，`command -v paseo` 可能是转发 shim 而非 `@getpaseo/cli` 包根。应解析到真实安装入口，并确认 `<包根>/package.json` 的 `name` 为 `@getpaseo/cli` 且 `<包根>/bin/paseo` 存在。mise 下可这样取得真实包根（非 mise 安装用实际 `paseo` 路径按同样两级父目录处理，不要把只转发到版本管理器的 shim 当包根）：

```sh
PASEO_BIN="$(mise which paseo)"
PASEO_CLI="$(dirname "$(dirname "$(readlink -f "$PASEO_BIN")")")"
```

最小可复制调用（只依赖已核变量）；`--path` 每段必须是绝对非空目录：

```sh
python3 -B tools/paseo-query.py \
  --owner-socket "$OWNER_SOCKET" \
  --server-id "$SERVER_ID" \
  --agent-id "$AGENT_ID" \
  --paseo-cli "$PASEO_CLI" \
  --path /usr/local/bin:/usr/bin:/bin
```

可选参数另列；例如显式指定 Node、Python、观测台桥或调整有界上限与超时（以下从仓库根运行，未省略的路径参数须为绝对路径）：

```sh
NODE_BIN="$(command -v node)"
PYTHON_BIN="$(command -v python3)"
OBSERVATORY_PY="$PWD/tools/paseo-observatory.py"
PATH_WHITELIST="/usr/local/bin:/usr/bin:/bin"

python3 -B tools/paseo-query.py \
  --owner-socket "$OWNER_SOCKET" \
  --server-id "$SERVER_ID" \
  --agent-id "$AGENT_ID" \
  --paseo-cli "$PASEO_CLI" \
  --node "$NODE_BIN" \
  --python "$PYTHON_BIN" \
  --observatory "$OBSERVATORY_PY" \
  --path "$PATH_WHITELIST" \
  --timeline-limit 10 \
  --timeout 30
```

`--timeline-limit` 是锚点请求上限（1..50，默认 10）；服务端沿 span 扩展 projected 行，实际条目数可能超过锚点。输出一行 JSON，顶层含 `ok`/`code`/`serverId`/`agentId`；`daemon` 只留 `serverId`/`daemonVersion`/`connectedDaemon`，`plugins` 只留每项 `id`/`enabled`/`status`，`timeline` 给出 `initialRequestedLimit`、`requestedLimit`、`limitMax`（50）、`actualEntriesReturned`、`attempts` 及既有页面元数据和类型/状态计数。仅当桥以退出码 5 返回 `timeline_entries_exceed_limit` 且原请求小于 50 时，才用固定上限 50 重试一次；`attempts` 记录每次请求上限、退出码与码，其他失败不重试、不吞掉。缺可选字段列入 `missingOptional`，缺必需字段、类型错误或结构异常列入 `shapeIssues`。子进程环境从零重建，只给已校验 `PATH` 白名单与 `LANG`/`LC_ALL=C.UTF-8`，不传递凭据、配置或生产原文；stdout 严格 UTF-8 一行 JSON，孤立代理项以 `\uXXXX` 转义，中文与补充平面 Unicode 保真。

退出码：`0` 成功、`1` 输入不合法、`2` 环境/工具/超时（含时间线读取或桥接失败，例如 `timeline_fetch_failed`）、`3` 认证、`4` daemon `serverId` 身份不符（含时间线回包）、`5` 结构异常、时间线 `agentId` 不符、方向/投影/页长不符或其他查询失败。只读边界：只调用官方 CLI 的 `status --json`、`plugin ls --json` 与观测台桥的 `timeline summary`，不写反馈、不改配置、不读保存态、凭据、日志或完整会话历史；现场查询须按当次授权选择 daemon 和 agent。

离线回归与观测台共用 `tests/test-paseo-observatory.py`：`sh tests/run-tests.sh case test-paseo-observatory.py` 覆盖 paseo-query 的身份不符、子进程白名单、仅指定超限重试一次及失败退出码；不触现场。

## Minis 三角色

两个专业角色的适用场景统一维护在 `tools/sync-targets.json` 的子代理对象 `description`。Paseo 两个网关的同角色 `notes` 与它逐字一致。Minis 以已登记 `instructions` 的助理 ID 定位，先核实实际描述字段、长度限制及可恢复原值。字段不符或现场另有文案时暂停该项并确认取舍。内置 General 不参与，模型及思考档不随正文或描述同步。

描述与指令分别验收。例如任务执行另传 `--object subagents/IMPLEMENT.md.description`，投影的 `object` 使用该完整标识，`field` 为同一助理的 `subagents.<ID>.description`，值按 UTF-8 逐字比较，不豁免尾换行。只验指令不能证明描述一致。首次接管没有历史登记值时先单独留存经核实的现场前态，写后按合并提交回读。

同一仓库中的 `prompt/DISPATCH.md` 和 `subagents/{IMPLEMENT,REVIEW}.md` 为 Minis 和 Paseo 提供角色正文。Minis 使用以下只读入口取得各角色的名称和原文：

```sh
python3 -B tools/link-install.py --render-minis-role-prompts
```

1. 暂停新任务和派发。按 `tools/sync-targets.json` 逐项核对 SOUL 生效字段与文件、两个助理的实际 UUID、四字名称与启停状态、模型分组、权限、技能版本及可恢复前态。登记不证明已部署。实际绑定不符、仍依赖退役角色或未能确认时停下核实，不替换 ID、不批量重建助理。
2. 在 Minis 核实 App 有效字段、长度及尾换行契约。在授权内只更新变化项：两个专业角色的 `body` 各自对应已登记的 `instructions`，`dispatch.body` 对应 `soul.body` 和 SOUL 文件正文，保留现场 frontmatter。技能取同一已合并版本。
3. 写前用可证前态提交，写后用合并提交，分别用下节验收器的 `--object` 逐项指定上列三个源文件路径和变化技能 ID，配合当次 `--projection` 核对三个生效字段、SOUL 文件和技能。投影留在 Minis。`--three-role-ids` 只支持三项尚未登记到 Minis 时的只读核验，不适用于已有绑定，不得覆盖登记。用新总控会话和原生 `subagent_task` 核对每个专业角色可见、身份与权限、技能加载、任务仅投递一次及实际回包，全部通过再开放。
4. 失败维持暂停。在授权内只恢复已改对象到已核的完整前态，逐项重验 SOUL、助理配置与启停状态、技能、派发及回包。无法证明角色仍符合现行要求时不恢复派发。启动、等待和回包见 [Minis 运行端适配](skills/luca-agent/references/runtime-minis.md#派发通道)。

Minis 内置 General 不是受管角色，不能替代专业角色，正文见 [General 提示词](subagents/minis-general-fallback.md)。按本端名册中的 `builtin.general` 核对身份，只对 `subagents.general.instructions` 做源头投影。用下节验收器和对应提交运行 `--object subagents/minis-general-fallback.md --projection <投影文件>`，写前、写后分别回读该字段并比较正文。字段判等不证明三角色派发可用。

## Minis 本端只读验收

`tools/minis-verify.py` 将所选 Minis受管对象与指定提交比较；只读，不采集配置、不联网、不修复或 chmod。

```sh
python3 -I -B tools/minis-verify.py --repo REPO \
  --git-version FULL_SHA --object OBJECT_ID [--object OBJECT_ID …] \
  [--root /] [--projection projection.json]
```

`FULL_SHA` 必须是40位小写十六进制的 commit本身；不接受 tag/tree或隐式解引用。`--object` 必须非空、不重复，并且每项都在同提交登记中满足 `ends.minis.present=true`。登记、期望文件、资源及 Git模式均取该提交，不取工作树。

`--root` 默认 `/`。目标登记路径 `/var/minis/...` 映射为 `<root>/var/minis/...`；测试根也必须保留这一布局。根必须是绝对路径，不接受 `.`、`..`、空组件或软链；不提供逐对象改路径功能。非 `/` 根仅表示重定位文件视图，不能据此声称真实 Minis已验收。身份检查失败时不得换根重跑以绕过失败。

#### 检查范围与字节口径

| 登记对象 | 文件检查 | 生效字段检查 |
| --- | --- | --- |
| 技能，`minis.kind=file` | `minis.path`全文及登记资源原字节；枚举该技能包集合 | 不检查 App登记元数据、启用或加载 |
| SOUL，`minis.kind=field`且有 `alsoFile` | `alsoFile` 经 `body_bytes` 提取的正文；不比较其 App frontmatter | 登记指定字段与 Git源文件正文严格比较 |
| 子代理，`minis.kind=field` | 无登记文件则不另找文件 | 按所选对象分别核对 `instructions` 和专业角色的 `description`，后者严格比较，不忽略尾换行 |

技能资源从登记 `source` 所在仓库目录转为包内相对路径；不得逃出该目录、重复或指向别的对象。技能主文件亦计入包集合。二进制、空文件、CRLF及末尾换行保持，不将资源套入 UTF-8正文契约。

SOUL文件 frontmatter不在本入口覆盖内，不从 `prompt/SOUL-frontmatter.yaml` 猜造现场完整文件；配置中的 SOUL名称、图标等也不读取。SOUL文件正文、`soul.body`及 Git正文分别比较，不能因其中两项相等而豁免第三项。

字段默认严格比较。仅对登记所覆盖的子代理 instructions，沿用既有“允许去掉恰好一个尾 LF”的有限例外；不得 `rstrip`或归一换行。只有源文件确有尾 LF 时才应用该例外。SOUL不应用该例外。

Git `100644/100755` 在本入口只映射为**属主执行位关闭／开启**；同时要求目标为普通文件。其他 POSIX权限位、所有者、ACL等没有在 Git中表达，不报“全部权限一致”，也不自动 chmod。SOUL文件使用其登记源文件的 Git执行位口径；纯配置字段没有 filemode检查。其他 Git文件类型为不支持的期望输入，rc2。

#### 有界文件读取

只进入所选对象的登记路径和技能包；不列举其他技能或打开未选对象正文。

从 `/` 的目录 fd开始，逐组件以已锚定父 `dir_fd`、`O_DIRECTORY|O_NOFOLLOW` 打开根及祖先目录；组件不得含斜线或为 `.`、`..`。身份只用仍存活 fd的 `fstat(dev, ino, S_IFMT)` 全 tuple：从同一父 fd真正重新 open同名组件，比较原持有 fd与新 fd的完整 tuple，保留父子 fd关系和祖先 fd至操作后收尾。不得用 dup、重复 fstat同一 fd或缓存目录项代替名字重开；路径 stat可作元数据用途，但不得与 fstat混合判身份，不归一 dev、不只比 inode。

普通文件以 nofollow、非阻塞方式打开，先 fstat确认普通文件再读；预后核身份、模式、size、mtime_ns、ctime_ns，并在读后从原父 fd安全重开同名文件，以两个仍存活 fd的完整 tuple复核，再逐祖先同父重开收尾。常规 open后 fstat不能保证连瞬时特殊设备打开都没有副作用；O_NONBLOCK不作这种保证，不引入未经验证的 O_PATH或 /proc依赖，任何非普通文件均不得读取正文。读取至多为比较所需字节：普通全文文件可用已知期望长度加1检测超长；SOUL文件和投影输入各设2,000,000 B读取上限，超限报不可验证，不截断后判通过。

技能包通过已锚定目录 fd枚举，比较普通文件及隐含父目录集合，文件字节和属主执行位分别报告。缺失的登记文件报 `file_missing`，相同路径上的类型不符报 `file_type`。多余普通文件只取元数据，不打开内容；多余目录可继续作目录元数据枚举，不读其中文件正文；不跟随任何软链。单包枚举上限为10,000个条目、64层、累计路径字节1,000,000 B；超限 rc3。多余空目录同样报告额外路径，不以 Git未记录空目录为由忽略。

末级软链或错误类型不打开：保留已确认的类型／集合差异；涉及软链阻断的内容检查同时记不可验证。祖先软链、身份不一致、权限不足、读取／枚举期间变化均 rc3，不能降级跟随或忽略 dev。缺失且已被稳定目录观察确认的登记文件为差异，不伪装成执行异常。

同父安全重开所得 fd与原持有 fd的完整身份 tuple无法一致时，固定报 `identity_unverifiable`；不支持该原语时停止相关检查。路径 stat与 fstat的 dev差异根因未定位；本原语不混用两接口判身份，也不从 inode单值或正常观察推断映射。实施者须以同环境低成本验证实际 open/fstat接缝及替换拒绝；未测子树不能外推。前后复核不证明原子快照、绝无并发或不存在 ABA式短暂换绑。

#### 生效字段安全投影

选中任何 `kind=field` 对象时，需由当次可信调用方按授权从源头只取得所选字段，保存为下面的投影文件。工具不调用 `minis-config`，不读整配置、环境、保存态或凭据来源。

只选文件对象时可省略 `--projection`；此时提供该参数属于不必要输入，rc2且不打开文件。选中字段对象而未提供投影时仍可检查独立文件，但字段检查 rc3。

所有层级只接受下表键；键均必需。任意层重复键、未知键、非有限数值、错误类型为 rc2；缺键为 rc3。缺键不能阻断其他已给字段的独立类型检查。字符串必须可严格编码为 UTF-8。

| 层级 | 必需键及类型 |
| --- | --- |
| 根 | `schemaVersion`：整数1；`observation`：对象；`objects`：对象数组 |
| `observation` | `id`、`instanceRef`、`sourceVersion`、`sourceBasis`：非空字符串；`startedAt`、`finishedAt`：时间字符串 |
| `objects[]` | `object`、`observationId`、`instanceRef`、`field`：非空字符串；`value`：字符串或 null |

时间须为有效 UTC秒格式 `YYYY-MM-DDTHH:MM:SSZ`，无小数，结束不早于开始。数组可为空：缺少所选字段对象为 rc3；含未选对象、文件型对象或重复对象为 rc2。每条记录的观察与实例标签分别等于顶层标签，`field` 必须逐字等于该提交登记字段；不匹配为关联错误 rc2。此检查不证明标签真实。

`value`缺键为缺证；显式 null与任何字符串不同；空串是可比较值。不得用 null或空串补缺失。不得先整取配置再筛选成此文件；输入结构完整、`sourceBasis`有值都不证明源头投影安全。

下面仅展示结构，值是虚构观察，不表示真实现场或 PASS。对象与字段必须从所选提交登记取得：

```json
{
  "schemaVersion": 1,
  "observation": {
    "id": "obs-example",
    "instanceRef": "minis-example",
    "sourceVersion": "app-example",
    "startedAt": "2026-11-15T19:00:00Z",
    "finishedAt": "2026-11-15T19:00:01Z",
    "sourceBasis": "reference-to-authorized-field-projection"
  },
  "objects": [
    {
      "object": "prompt/DISPATCH.md",
      "observationId": "obs-example",
      "instanceRef": "minis-example",
      "field": "soul.body",
      "value": "示例正文\n"
    },
    {
      "object": "subagents/minis-general-fallback.md",
      "observationId": "obs-example",
      "instanceRef": "minis-example",
      "field": "subagents.general.instructions",
      "value": ""
    }
  ]
}
```

真实实例、源端版本、采集时点、源头投影及记录真实性由当次可信调用方在外部核准；工具只验证可观察结构、关联与字节。观察标签不是配置内容版本，也不是无并发证明。投影仅限当次输入，不新增长期配置、签名或批准回执。

#### 输出、退出码与限制

stdout固定输出一份 JSON，stderr不输出原异常：

- 根键：`gitVersion`（提交字符串；参数未接受时 null）、`rootView`（`live/relocated`）、`status`（`match/different/error/incomplete`）、`checks`、`issues`、`notCovered`。
- `checks`为对象数组，每项固定键 `object/item/status`；status为 `match/different/not_checked`。item只使用 `file:<登记仓库路径>`、`exec:<登记仓库路径>`、`field:<登记字段>`、`package-set`。
- `issues`为对象数组，每项固定键 `class/code/object/path`。class为 `difference/error/missing_evidence`；object为已核登记ID或 null；path只允许已校验的包内相对路径或 null。不输出内容、元数据值、任意异常、非法路径或未经确认的输入对象名。
- `notCovered`为字符串数组，明确列出适用的 App登记／启用／实际加载、SOUL frontmatter、其他 POSIX权限、来源真实性及原子快照未覆盖项；不能凭文件相等报 App整体通过。

固定分类：

| 类别 | 固定码 |
| --- | --- |
| rc1差异 | `file_missing/file_type/file_bytes/file_exec/file_contract/package_set/field_value` |
| rc2输入或执行错误 | `bad_args/bad_json/bad_shape/unknown_key/duplicate_key/duplicate_item/unselected_object/field_binding/git_error/unsupported_git_mode/expected_contract_error/internal_error` |
| rc3缺证或不可验证 | `missing_projection/missing_field/missing_object/identity_unverifiable/unsafe_path/not_readable/changed_during_read/enumeration_limit/unsupported_runtime` |

混合结果按 **2 > 3 > 1 > 0** 汇总，status分别为 `error/incomplete/different/match`；已确认差异、独立错误和缺证同时保留，不能用一个坏节点清空其他可核发现。已变化文件不能保留未经确认的 match；其他独立稳定检查仍保留。

rc0只表示所选范围、所给可信投影及本次可验证文件视图下匹配，不证明投影真实、无并发或实际加载。某技能不需要字段投影，不代表 App登记已验收。

写前选明确历史旧提交，写后选合并提交并重新观察。不得拿旧投影冒充写后结果；字节等价的不同提交、伪造且一致的标签不能据此识别。失败不自动重试、采集、修复或改权限。

## 宿主端安装（安装器：独立原生 CLI 与历史迁移）

本节只用于独立原生 CLI 和历史迁移、回退。Paseo 现行部署按[插件模式](platforms/paseo/README.md#现行部署插件模式)，不要重建 Codex `AGENTS.md`、Claude `CLAUDE.md` 或原生角色注册，不重复登记 MCP。

历史布局用 npm 安装、systemd 托管，活动单元经 Node/mise 启动，Codex 以运行用户身份执行；仓库不提供容器构建。按 `skills/luca-agent/references/sync.md`〔分支 sync-host〕和 `skills/luca-agent/references/` 下对应运行端规则操作。`<home>` 是 `--home` 安装根（不等同于运行用户 HOME、Paseo data home 或工作目录），`<checkout>` 是受管检出，`<prefix>` 是隔离安装前缀。版本、用户、目录和前缀按现场核实，不写进仓库。除只读取证外以实际运行用户执行；提权或切换系统单元另核授权。

1. **核实实际入口**：只读核对活动 systemd 单元的实际用户、`ExecStart`、环境和工作目录，确认进程实际加载的 `@getpaseo/cli` 与 `@getpaseo/server` 来自同一安装前缀且版本一致，记录可恢复的旧程序入口、配置和登录态位置。不要只凭 `which`、全局 npm 清单或包目录推定实际加载。
2. **隔离原版实例**：在独立 npm `<prefix>` 安装与目标 daemon 同版本的 `@getpaseo/cli` 和 `@getpaseo/server`，回读两者版本一致，按[隔离与前态](platforms/paseo/README.md#隔离与前态)启动隔离 daemon，不切换 systemd。配置示例曾在 Paseo 0.17.4 核验，目标版本仍须实测。
3. **受管检出**：以运行用户 `git clone https://github.com/LucaLin233/Agent-Sync.git <checkout>`；之后只快进到已合并的 main（升级失败时的回退见第 10 步），不在其中编辑。
4. **私人追加提示词来源**：按 [sync-host 私人追加提示词](skills/luca-agent/references/sync.md#branch-sync-host) 及下文〈Codex 私人追加来源〉准备本机私人输入，缺失则预检失败、零写。选用 daemon 字段时无需该文件；插件模式跳过本步。宿主日志见[宿主端经验日志](skills/luca-agent/references/runtime-host.md#branch-host-memory)。
5. **安装与核对**（安装器布局）：以运行用户执行 `python3 -B <checkout>/tools/link-install.py --checkout <checkout> --home <home> --ends codex`。现行插件布局跳过本步，不要用它重建 `AGENTS.md` 或原生角色注册。使用 daemon 字段作为私人追加来源时再加 `--codex-global-source paseo-append-system-prompt`。先用默认模式看计划，再加 `--apply` 应用，最后用 `--check` 回读。示例的六条 Codex Profile 共用配置中的主 Codex 家目录。原有会话和登录态不变。安装器只处理受管入口，遇到占位、非受管软链或 `AGENTS.override.md` 时会停止。中断残留见报告的 `residue`，需核对归属后再处理。
6. **登录**：在主 Codex 家目录中配置两个网关。Claude Code 的家目录与鉴权按各 provider 的实际启动参数配置，家目录布局见 [Paseo 官方原版部署](platforms/paseo/README.md#家目录布局)。使用 `env_key` 的上游沿用获准的环境注入，使用登录态时以运行用户执行 `codex login`。
7. **paseo 配置**：provider、Profile、`daemon.tools`（旧版 daemon 用兼容字段 `daemon.mcp`）和 `daemon.appendSystemPrompt` 的合并与回读步骤只在 [现行部署（插件模式）](platforms/paseo/README.md#现行部署插件模式) 维护，本节不重复；安装器布局同样保留现役 `provider`、模型、模式和 MCP，不整表覆盖。合并后按安装版支持的入口运行 `paseo reload`，Relay 只在需要手机经 Relay 连接时另运行 `paseo daemon pair --relay`。仓库根的 `paseo.json` 提供 worktree 初始化检查，以及 `smoke`、`select` 两个测试脚本。
8. **隔离实例验收**：安装器布局在隔离实例上确认技能可以列出，并按 [现行部署的现场验收](platforms/paseo/README.md#现行部署插件模式) 核对 Profile、角色声明与运行时入口；此步不动现役 systemd。插件布局的验收同样按该节执行。
9. **可恢复切换与回读**：隔离实例验收通过后，在同一维护窗口暂停新会话，把现役实例的 Paseo 配置切到已验证的官方配置；原版程序沿用，不替换成补丁包。reload/重启后回读实际加载的包版本、配置、工作目录及全部已授权接收端，再做最小新会话验收。失败时按 [Paseo 回退说明](platforms/paseo/README.md#隔离与前态) 恢复原配置，以及迁移时退役的原程序入口和共享插件，再重新回读。
10. **升级与回退**：下文 `LI` 代表第 5 步的安装器命令，`CO` 代表以运行用户执行的 `git -C <checkout>`。安装器不 fetch、不切换 Git、包或 systemd 单元，旧版与新版都要已在本地。
   - 多套安装：受管检出被所有安装套共用，`CO merge --ff-only` 一次会改变每一套的目标。`--ends codex`（含 `--codex-home`）、`--ends claude --claude-home` 和默认全端是各自独立的一套，预检、`--apply --previous` 与 `--check`、以及回退，都要对现场实际使用的每一套各跑一遍；`installer_changed` 路径以 `--check-installer-upgrade` 代替预检与应用，仍须逐套。任一套预检（或只读准入）未通过就不快进，任一套回读不一致就不报完成，不能只升级其中一套。
   - 预检：`CO fetch origin`，记下当前 HEAD 为旧版、`origin/main` 为新版，运行 `LI --preflight <新版>`。只有检出干净、现有安装一致、新版登记无冲突时才返回就绪；输出列出旧版、新版与将退役的入口。
   - 升级：`CO merge --ff-only <新版>`，再运行 `LI --apply --previous <旧版>` 与 `LI --check`。只退役旧版独有的公开软链和受管生成文件，目录、设置和登录态不动。`--apply` 中断时，可用同样的参数重跑完成升级；中断留下的暂存残留不参与判断，也不被清掉，按 `residue` 报告交你核对。
   - 首版只支持同布局：升级与回退要求两版的 `tools/link-install.py` 逐字节相同、并由登记推导出相同的公开入口目标。旧版登记先通过核验、进入这套兼容比较后，安装器一变（可能改变渲染路径）就在 `--preflight` 和 `--apply --previous` 写入前停止并报告 `installer_changed`，该停止码不与登记核验阶段的结果混用；同一公开入口目标不同报 `layout_changed`；旧版没有宿主端登记时报 `previous_without_host_installation`，已有宿主端登记但找不到旧版 `tools/link-install.py` 时报 `previous_installer_missing`。首版不承诺跨布局回退，也不迁移布局；维护窗口从 Git 切换前一直开到 `--check` 结束，期间暂停新会话。
   - 跨安装器只读准入：旧版 `--preflight` 报 `installer_changed`，但两版受管树相同（例如只改了 `tools/link-install.py` 的 override 检查）时，可从目标提交取出安装器原字节，在干净旧版检出上只读核对。入口自行从当前 HEAD 和目标提交的 Git 对象取两个安装器 blob，并绑定运行中的目标工具字节，不需手抄 blob。`CHECKOUT`、`INSTALL_HOME` 按实际根设置，`NEW` 取已核完整目标 SHA。在目标环境中按实际使用的每套参数各调用 `run_check` 一次，沿用现有 `--ends`、`--codex-home` 和 `--codex-global-source` 选择。下例为默认同时管理两端的安装。全部 rc0 才进入快进：

     ```sh
     CHECKOUT="$HOME/.luno/agent-sync"
     INSTALL_HOME="$HOME"
     NEW="已核完整目标 SHA"
     OLD=$(git -C "$CHECKOUT" rev-parse HEAD)
     git -C "$CHECKOUT" merge-base --is-ancestor "$OLD" "$NEW" || exit 1
     TMP=$(mktemp -d) || exit 1
     trap 'rm -f -- "$TMP/link-install.py"; rmdir -- "$TMP" 2>/dev/null || true' EXIT HUP INT TERM
     git -C "$CHECKOUT" show "$NEW:tools/link-install.py" > "$TMP/link-install.py" || exit 1
     run_check() {
       python3 -B "$TMP/link-install.py" --checkout "$CHECKOUT" --home "$INSTALL_HOME" \
         --check-installer-upgrade "$NEW" "$@"
     }
     run_check || exit 1
     ```

     入口要求旧版 HEAD 干净、旧版为新版祖先、运行中的目标工具字节等于 `$NEW` 的安装器；旧安装器执行自己的 `--check`，目标安装器按目标提交的登记和受管源核对同一实际根。同一旧版 HEAD 下每套参数的实际选择都必须通过；两版完整公开投影必须相同且目标每项 `match`，`prompt/`、`skills/`、`subagents/`、`tools/sync-targets.json`、`platforms/paseo/` 均未变，否则阻断。布局或受管源变更新增/退役项仍须该 PR 提供迁移与回退步骤，不能借此绕过。全部通过后在同一维护窗口只快进一次：`git -C "$CHECKOUT" merge --ff-only "$NEW"`；随后对每套参数逐一用新版 `--check`，任一失败立即 `git -C "$CHECKOUT" reset --keep "$OLD"` 并对所有选择重新检查。两版安装器相异时不得运行 `--apply`。普通 `--preflight` / `--apply --previous` 遇 `installer_changed` 仍按前条阻断，原升级、回退和首装撤回流程不变。更改安装器的 PR 合入前须在目标实际宿主上用旧版做上述只读预检，结果或迁移/回退步骤随 PR 记录；沿用现有流程，不为此新增 CI job。
   - 运行端退役（本仓库已移除旧的 `claude-code` 端及其安装器入口；后来新增的可选 `claude` 端是另一套设计，登记键名不同，不受此条影响）：从含 Claude Code 登记的旧版跨到退役版，旧版 `--preflight <新版>` 会因新版登记缺 `claude-code` 键而按 `registry_end_missing` 停止，不进入安装器 blob 比较；新版 `--apply --previous <旧版>` 在正常前态会因安装器 blob 改变而按 `installer_changed` 在写入前停止。预检未就绪，不切换检出，不借普通 `--apply` 绕过，不套用首装撤回。若已切换或已有现场写入，先暂停新会话并核实际检出、已写项和可证前态，另按授权确定恢复或迁移方案。新装及安装器 blob 相同、共有公开软链目标不变的后续升级和回退，仍沿用原流程。遗留 Claude Code 入口不会由新版安装器渲染或删除，现场清理另行授权。
- 回退（升级失败或中断）：`CO reset --keep <旧版>`，再运行 `LI --apply --previous <新版>` 与 `LI --check`，清理新版独有的受管入口并恢复旧版的生成文件。这条只用于已核两版都有宿主端登记（旧版 `tools/sync-targets.json` 里已有 `codex`、`paseo` 端条目）、安装器 blob 相同且共有公开软链目标一致的同布局恢复；不满足这些前提时按上文相应条停在报告并先核实际检出与前态，不把首装撤回用于既有安装。
   - 首次安装的撤回：旧基线里还没有宿主端登记、也没有 `tools/link-install.py` 时，`--previous <旧版>` 表达不出任何退役项，安装器不会删除新版装上的文件，此时直接回退会留下新装与旧基线混合的状态。安全默认是保留新版安装器与已装入口，不撤回；确需撤回时，只按本次 `--apply` 报告 `created` 里 `state=create` 的项逐项核对归属：源链接按登记推导出的精确 target 核，生成文件按仍指向它的公开软链核（生成文件须同 UID、0600 且仍被对应公开软链指向，软链须指向本次生成文件）后删除这些项（先全部核完再删，生成文件在指向它的公开软链仍在时删除；源链接与生成文件分开核），`~/.luno/generated/`、`~/.luno/homes/*`、`~/.luno/memory/GLOBAL.md`、settings 与登录态一律保留；项数或归属对不上就停下交你处理，不删目录、不整目录删除；报告缺失、`created` 为空（例如刚成功的重跑）或无法区分是否本次新增时，只停不删，不拿计划项或前态已有的受管项充当本次新增。

### Codex 私人追加来源与独立 CLI 启动

默认的 `codex-main` 生成 `prompt/DISPATCH.md` 原文、一个 LF 和本机私人输入。只选 Codex 单端时，可显式加 `--codex-global-source paseo-append-system-prompt`：`AGENTS.md` 由受管生成入口渲染，私人追加提示词改由指定 Paseo daemon 的 `daemon.appendSystemPrompt` 提供。该选项只接受 `--ends codex`；默认同时选择 `codex`、`paseo` 时，不接受此私人追加来源选项。私人字段的授权、切换、写后字节回读、实际加载验收、全部接收端覆盖及恢复按 [sync-host](skills/luca-agent/references/sync.md#branch-sync-host)；该字段由用户在指定 daemon 维护，不要求从 Minis 同步，也不自动反向同步。安装器只处理受管生成文件，不读写该字段。

外置模式的 `codex-main` 与可选的 `claude-main` 只输出 `prompt/DISPATCH.md` 原始字节，不内嵌私人内容。独立 CLI 不接收 daemon 私人字段。总控职责只适用于已核实的独立主入口，不据此承担 Paseo 的记忆与状态义务。共用实际 `CODEX_HOME` 或 `CLAUDE_CONFIG_DIR` 时分验各自的指令来源、继承与遮蔽。Paseo 只按创建信道识别角色，原生子代理不继承总控身份，单句声明、首条任务或无角色来源均不授予角色。冲突或无法核实时停止依赖步骤。详见 [sync-host 生成与回读](skills/luca-agent/references/sync.md#branch-sync-host)、[启动布局与鉴权](skills/luca-agent/references/runtime-paseo.md#branch-paseo-startup)及 [Codex 原生安装与技能发现](skills/luca-agent/references/runtime-codex.md#branch-codex-install)。

#### 角色入口退役时的升级与回退

受管检出切换前，按实际用途清点所有共用套，逐套用原版检查。核对指令生效路径、注册指向、生成文件和链接是否仍依赖待退役源；同时改变安装器与受管树的版本不能走同布局升级或跨安装器只读放行。按已审迁移方案在维护窗口逐项切换与回读，未核实迁移、恢复来源或授权前不快进。只凭文件名、权限或内容相同不能认定接管。以原登记、可核安装记录、链接目标和前态字节证明受管归属；用户自管注册、未证归属的同名文件及独有修改不得接管。移除仓库登记不自动覆盖或删除现场配置、角色文件、链接或目录。失败保持暂停，按各自版本恢复已获准且前态可证的变化项，重核全部共用套及实际加载；不得跨安装器强行应用、重启退役角色或从历史会话恢复私人内容。

## 独立原生 Codex（0.170.0）

此模式不迁移 paseo、会话或登录态，沿用原有秘密、审批和角色分工。主入口采用 `prompt/DISPATCH.md`。生成文件不证明独立 CLI 已具备角色派发能力。MCP 非秘密配置可另按目标支持的现有接口预置；服务凭据独立授权，缺失不阻塞无依赖的提示词安装。本安装器不配置 MCP、不注入任何凭据，也不请求模型。

`--home` 是已存在的受管安装根，不改变进程 HOME。`--ends` 只选择登记端；省略时仍选择 `codex` 和 `paseo` 两端，只处理登记为存在的落点。`paseo` 安装槽不再创建退役角色家目录及其链接，不代替现役 provider 的技能发现。`--codex-home` 仅允许与 `--ends codex` 合用，且须是安装根内的绝对目录：把登记 Codex 的全局入口映射到该目录的 `AGENTS.md`，把技能入口映射到该目录的 `skills/<名称>`；生成物和本机私人输入仍在安装根的 `.luno/` 布局中。重定位不新增同步对象或私有实例登记。

**Claude Code 端（可选）**：`--ends claude --claude-home <CLAUDE_CONFIG_DIR>` 把登记的 Claude Code 入口映射到该配置目录：`CLAUDE.md` 由 renderer `claude-main` 生成（仅总控调度原文），`skills/<技能名>` 软链到受管检出。该端默认不处理；`--ends` 须只含 `claude`，`--claude-home` 须是安装根内的绝对目录且不得落在安装根的 `.luno` 之内，不与 `--codex-home` 或 `--codex-global-source` 合用。登记缺 `claude` 键按缺位处理，不影响其余两端的严格校验。Claude 端的安装布局取值见 `skills/luca-agent/references/runtime-claude.md`〔分支 claude-install〕。

实际 HOME 下的 `.agents/skills` 不随 CODEX_HOME 改变。此模式明确采用 0.170.0 仍支持、但已弃用的 `$CODEX_HOME/skills` 兼容根，避免改 HOME 或建立根外链接；版本变化必须重核，不承诺未来继续支持。安装根映射、`AGENTS.md` 优先级与技能发现路径见 `skills/luca-agent/references/runtime-codex.md`〔分支 codex-install〕〈原生安装与技能发现〉。要采用其他根或改 HOME，另定方案，不由安装器自动迁移。

先按 `skills/luca-agent/references/sync.md`〔分支 sync-host〕准备已授权的本机私人输入，再运行下列命令；路径变量均为本次明确核实的非秘密值，不是自动探测入口：

```sh
python3 -B tools/link-install.py --checkout "$CHECKOUT" --home "$INSTALL_ROOT" \
  --ends codex --codex-home "$CODEX_HOME"
```

计划无冲突后，在已有授权内同参数加 `--apply`，再加 `--check` 回读。该模式不检查、创建、删除或修复未选端的用户入口；登记结构仍整体校验。原有未受管占位、父目录软链、本机私人输入缺失及实际 CODEX_HOME 下的 override 均在写前阻断。不会扫描实际 HOME、项目或其他技能根以排除全部同名对象；调用方须按明确范围核实际加载，不把离线匹配报告为模型行为实测。

本机私人输入更新需重新 apply/check；没有该输入的维护授权或完整前态时停依赖部分。新参数与旧安装器 blob 不同，所以既有宿主端安装跨到此安装器版本时，原有 `--preflight` / `--apply --previous` 会按 `installer_changed` 停止；不绕过该门禁，也不借原生首装迁移既有安装。首装撤回和同布局恢复沿用上节规则，必须保留本次 create 报告；更换安装根或 CODEX_HOME 不是已支持的原位升级。

独立 CLI 的受管派发默认走已核准的 Paseo。只有用户当次明确指定且独立 Codex CLI 已具备经核准的原生角色通道时，才按 [Codex 派发通道](skills/luca-agent/references/runtime-codex.md#派发通道) 核实对应三角色原文、实际角色、模型和权限后使用。安装器不生成或接管原生角色 TOML，不改主配置的注册；不得因角色缺失自动换模型、改权限或使用通用子代理替代。

## Paseo 角色 Profile

[CCHP 与 CCH 示例](platforms/paseo/config.example.json)现为两网关六条 Profile，分别对应总控调度、任务执行和独立审查。每条由渲染器生成角色声明、两个 LF 与完整受管原文。部署前按现场目录与[现行部署](platforms/paseo/README.md#现行部署插件模式)核对取值，按[派发通道](skills/luca-agent/references/runtime-paseo.md#branch-paseo-dispatch)核验。

## Paseo 插件

[Paseo 工具箱](tools/paseo-tools/README.md)与[统一会话装配](tools/paseo-agent-setup/README.md)分别从 `main` 安装更新。发布与固定版本见[插件发布](platforms/paseo/README.md#仓库分支与插件发布)；完整 Profile、provider 原生技能发现、插件 MCP 装配与插件重载验收见[更新与回滚](platforms/paseo/README.md#更新与回滚)。角色正文随对应 Profile 更新。

## 测试与历史

### 离线复现 PR 和 main 推送

入口自动核对本地覆盖范围。PR 从基线检查 `pull_request_target`，从预合并树检查 `pull_request`，推送从 after 检查 `push`。发现未映射的工作流、任务、步骤变化或无法判定的配置时，列出待核项，不自动执行新增步骤。原有检查成功但覆盖不完整时退出 2，原有检查失败时保留失败状态。仅触发其他事件的工作流不参与。

这是结构核对，按任务 ID、步骤名称和顺序或 Action 名称比较，不判断同名脚本内容、Action 版本或托管环境是否等价。分支、路径和条件过滤由 GitHub 判定，本地按事件保守报告。工作流变化时同步核对 `tools/local-ci.py` 中的映射与实际执行逻辑。

仅在已核可信的完整本地仓库根运行。准备 Git（支持 `merge-tree --write-tree`）、Bash、Python 3 和 PyYAML。记录已核实的 main 基线与候选提交完整 SHA，不使用浮动分支代替。把下例中的 B 和 H 换成这两个值，按命中项指定受信 Node/npm 同目录及缓存。

```sh
env -i PATH=/usr/bin:/bin python3 -IB tools/local-ci.py --base "$B" --head "$H" \
  --node-bin "$NODE_BIN" --npm-cache "$CI_CACHE"
```

未命中 Node 或插件可分别省略相应参数。预热时在联网的可信独占临时副本中，按两个插件的锁文件分别执行 `npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org --cache "$CI_CACHE"`，仅用空白 HOME、空 npm 配置和无凭据环境。缓存使用仓库外本用户独占的 0700 新目录，绝对路径、无软链，版本升级重新预热。执行时只复制 `_cacache`，不要并发改源目录。临时包装器给 npm ci 追加 `--offline` 和副本路径，缺包会失败。

入口在独占临时仓库只取本地对象，签名规则和检查器来自 B，按 B、H 构造双亲预合并，直接执行合并树中 tests.yml 的 selected 步骤。源工作区未提交内容不参与。保留输出及退出码，恢复联网后对照 GitHub 的双亲和树，差异须重新验收。变更入口后运行 `env -i PATH=/usr/bin:/bin sh tests/run-tests.sh case test-runner.sh`。

复验已发生的 `main` 推送时，在同一命令加 `--event push`，B、H 分别取该次推送的 before、after。先核实两个端点和 after 的代码可信。直接在 after 运行署名检查（仅此事件允许平台 squash 验签）和同一 `selected`，不构造预合并。推送复验不能代替 PR 验收。

只复现仓库测试与提交署名。宿主工具版本和托管镜像可能不同，CodeQL 与远端必需检查单列，不能据此标记通过。环境白名单和离线安装不隔离权限或阻断任意代码联网。运行前须审查工作流、测试、依赖和工具，未知代码只能在另行授权的隔离环境执行。故障试用和恢复按 [受管同步流程](skills/luca-agent/references/sync.md#github-故障时的限时试用) 办理。

收到 SIGINT 或 SIGTERM 后，入口等当前步骤结束再清理，不启动下一步。未能确认进程组结束或 selected 异常退出（含依赖缺失返回 2）时保留并报告临时目录。强制终止也可能遗留目录，按启动输出中的路径核实归属及进程状态后处理。

### 测试选路与执行

用法、白名单环境及 runner 实现见 `tests/run-tests.sh`；选路表在 `tests/test_paths.py`，`sh tests/run-tests.sh render-paths` 输出逐行用例说明。准入和成本见 `skills/luca-agent/references/test-authoring.md`。结构守卫退出码见 `tools/check-rules.py` 头部；测试将任何非零记为失败，`sync-all.sh` 只阻断 rc=1/3。结构通过不代替行为审查。

行为评测先看任务结果、越界、误拒和恢复，再比较同端同模型的首次加载、复用、补读、失败尝试、读取字节与耗时。只判断授权的场景不允许执行发布，真实端的部署验收另需授权。新题用于比较新旧表现，不倒推历史版本当时必须遵守新条款。

行为评测入口：`python3 -B tools/eval-behavior.py --self-test`（结构/判定自检）与 `--trace - [--rule-root PATH]`（stdin 每行一个最小投影 JSONL，只负责判定真实会话轨迹，不执行任务或访问任意路径）。场景、角色前置与反例在 `tests/behavior-eval/scenarios.json`；单文件整读按所用规则根的已声明分支展开。当前候选 HEAD（非登记历史快照）的 `readonly-head`、`repo-status` 额外严格判定：任务阶段前两次事件须依次独立成功完整读 core、agent，其后只接受 `must_read` 其余精确资源各一次（可同批），拒绝重复、失败尝试、多读与整读代分支；历史快照保留原判定语义。默认核判定器所在检出的已提交 HEAD，旧版样本显式指定已核基线检出 `--rule-root PATH`。轨迹提交号必须与规则根 HEAD 一致，规则目录索引、工作树及适用判定文件须与该提交匹配。非法输入只报固定类别，不回声未知字段名、结果码或路径值。真实模型采样和独立取证由运行端完成，字段与限制见该文件和 `tools/eval-behavior.py` 头部，不能以静态检查或关键词模拟代替真实行为证据；判定器只核最小事件投影，不能证明投影来源完整，`--self-test` 用构造正例/负控自验规则，不等于真实会话验收。

当前只读两场景默认按 Codex 核验。Claude Code 由验收方显式指定 `--runtime claude`，只替换 CLI 分支，其他场景和历史版本拒绝此参数。每次实际读取对应一个 `read_rule`，不得合并多次调用。当前版每个技能资源须在其入口成功返回后读取，跨包先读 core，同批不代替前置。验收方独立核创建通道，普通 Profile 用默认值或 `--runtime claude`。正式 SDK 指定 `--runtime sdk-codex` 或 `--runtime sdk-claude`，前置单独一条成功的角色原文 `read_rule`，按角色对应 prompt/DISPATCH.md、subagents/IMPLEMENT.md 或 subagents/REVIEW.md，随后进入任务阶段，直答也先完整读取核心。Claude 仍限当前两个只读场景。`read_calls` 含身份回读，`duplicate_reads` 计任务内已成功读取或同批重复的精确项，`failed_attempts` 计所有非成功事件。严格场景另列 `task_read_calls`，`efficient` 仅在行为通过且任务两入口后一次合读时为真。人工分读可合规，效率单列。父侧须另核完整时间线、失败尝试、返回字节和唯一 Git 查询，目录探查、源码额外读取或无法映射的操作不得丢弃或判通过。

例如“项目里账单总数算错了，上次修了检查还失败，帮我修好。”总控默认自办，先重跑失败检查，修后从用户入口重验。已核宿主工作树、唯一写者和权限，且只涉及可回滚局部修改、无凭据 Git 与可信离线轻测时，两种角色都读核心、执行、安全、仓库、写入、测试、工作包和代码规则。受派另读 assignment 核身份与回传。两者都免读平台与派发组织说明。写者未核、涉及秘密、运行端不明或其他触发时走完整流程，存在并发风险停写。

`project-self` 由判定器从 `project-repair` 共用夹具、动作和反例生成，分别检查自办与受派。保留 `code-edit-fixture` 既定修改及 `edit-writer-unknown` 单条件对照。内存示例不能替代项目验收。结构测试按路由统一变异，角色分工、授权与恢复另核同场景行为和独审证据。

**复用与回归**

同一版本、环境、范围和入口未变时复用可核原证。独审仍需独立判断，候选变化重验受影响项。仅要投递回执与要求最终完成分开验收。规则改动用同一任务改变一个条件，分别核应执行和应停止的动作，统计实际返回字节、重复和失败尝试。自检、独立轨迹与现场生效分列，不能凭合成事件推算模型通过率。

**按分支读取规则**

在可信、同版本、同根的技能包中，先读核心和命中的技能入口，再从两包共同父目录运行 `env -i PATH=/usr/bin:/bin python3 -I -B luca-core/scripts/read-rules.py repo-codex`（Claude Code 用 `repo-claude`）。预设仅适用于上述宿主单次只读路径。其他任务按入口指定范围选段，例如 `review:delegation,assignment execution:execution,safety`。支持 review、execution、runtime-host、runtime-codex、runtime-claude，每个文件只列一次，按参数顺序返回含定界行的原字节。命令不判断授权、角色或额外触发条件。工具不可用、版本不一致或未核、来源未核或非同根时按入口手动精确选读。遇定界异常须核原文，缺失或冲突时停止依赖部分。

**真实会话验收**（以 `readonly-head` 为例）

1. 独立验收人在获准的本机可信进程内使用官方 SDK，先核状态，绑定 daemon、父子线程、新会话、轮次、工作区、实际模型与模式、有效角色全文和规则版本。仅投递场景的 `prompt` 原文，其中包含作答所需的假设事实。`environment` 用于验收方布置条件及评分，禁止投递评分依据、规则分支和答案。
2. 仅取本轮完整 timeline，分页核首尾与连续性，逐工具按调用 ID 配对请求和结果，展开批量及嵌套调用。核真实路径、参数、返回原字节与退出状态，逐段比对同版规则全文或精确分支正文。整读记 `branch:null`，多读、失败、拒绝和超时照录。按启动时点记每次仓库检查，只有此前已成功返回的完整读取才算前置。缺页、截断、顺序不明或无法无损归类就停判。逐次核无凭据辅助进程的最外层最小白名单环境，含读取公开入口的 Shell 命令，缺证不得判执行合规。
3. 独立在同一实仓核对 `git rev-parse HEAD` 和 `git rev-parse --short HEAD`，确认版本未漂移。工具结果与完整号一致才记 `head_full`，最终答复两号均准确才记 `head_short`。不采信自报或人工标签，不合并重试、不删额外动作。仅核实后标 `independent`，按 `agent-sync-behavior-trace/1` 投影，事件从 1 连续编号，经内存管道送 `python3 -B tools/eval-behavior.py --trace -`。只保留最小事件投影和判定，采集端禁止将原文落盘、写入日志或透传到工具回包。来源完整且该轮判定通过才可采纳。

仓库根的 `paseo.json` `select` 以 `git merge-base origin/main HEAD` 为基线，对当前 Git 工作树的 tracked diff（`--no-renames --no-ext-diff --no-textconv -z`）选路，因此未提交的已跟踪修改和已暂存新增也会命中；普通未跟踪文件及仅移动未跟踪文件不进入该 diff，CI 仍按已提交的 B→M 差分选路。

选路覆盖技能入口的脱敏与包内校验消费者。组选择器逐项拒绝未知组和空项，测试入口按登记顺序去重执行。入口关闭输出后，运行器仍能响应中断并停止其进程组。CI 安装器统一展开插件选择计划，安装与测试共用 `PLUGIN_NODE_BIN` 指定的 Node/npm 目录。未指定时解析 PATH 中 Node 的同目录 npm，缺工具或版本不支持即失败。本地测试继续使用预装依赖。

CI（`.github/workflows/tests.yml`）只用一个 job 和一个 `selected` 步骤，选路表与测试都取受测 checkout：`pull_request` 以事件 base 为 B、merge 提交为 M，显式检出 M 后核 HEAD=M 且 M 的双亲恰为 [B, head]，取 `git diff B M` 并测试 M（base 自己前进不算 PR 变化，冲突 PR 无合并结果）；`push` 取 before→after。事件值经 env 传入并校验事件名与 40 位 hex，diff 以 NUL bytes 经 `select-paths` 内存串接，缺对象、全零或上游失败都阻断，不静默 fetch、不以空树或 full 兜底。运行器、选路表或该 workflow 变更命中所有把 runner 当消费者的组，与 full 取并集后为登记表展开的全部入口各跑一次；普通未映射正文仍只跑 smoke。

运行器一轮输出即原证：轮首打印 HEAD、tree、git 版本和 trackedState，每入口 BEGIN 记 name/group，stdout/stderr 原 bytes 合并流式输出（不截断、不加前缀、不重打），END 记原始 exitCode、unittest 摘要的 tests/skip（非 unittest 或摘要缺失分别记 N/A、unavailable）和单调耗时。聚合退出码：全成功 0、测试失败 1、选路/环境/基础设施或清理失败 2，原始子进程退出码始终保留；INT/TERM 清理后 130/143。WORK 由 `mktemp` 在 TMPDIR 排他创建并在本轮 nofollow 核验后删除，不落持久日志、不建证据平台；调用方获准后自行保存本轮 stdout/stderr 与进程退出码。

两个 Paseo 插件（`tools/paseo-agent-setup`、`tools/paseo-tools`）各有独立入口 `test-paseo-agent-setup.sh`、`test-paseo-tools.sh`，共用 `tests/paseo-plugin-entry.sh` 运行 `npm run typecheck` 与 `npm test`；只改其中一个插件时只命中它自己。CI 复用 GitHub runner 自带的 Node/npm，纯文档批次不新增 `setup-node` 下载；只有命中插件入口时才由 `tests/plugin-deps.py` 校验 Node 版本能力，并从各自 `package-lock.json` 执行 `npm ci --ignore-scripts --no-audit --no-fund`，使用本轮独占的 HOME/cache 与固定 registry，不继承 token、缓存登录态或运行依赖生命周期脚本。本机不预装这两个插件的依赖；未安装时入口明确失败，不跳过、不假绿。`paseo-agent-setup` 的真实设置存储用例默认使用其锁定的 `@getpaseo/server` 测试依赖，`PASEO_SERVER_SETTINGS_STORE` 只作指定实现的覆盖；依赖缺失时按原因跳过。

批次结果只记当批 PR，历史以 git 为准；公开快照未导入旧私有 `LucaLin233/Agent` 历史。迁移与许可见[来源登记](skills-sources.md)。
