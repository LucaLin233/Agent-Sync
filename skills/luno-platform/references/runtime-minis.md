# Minis 端运行适配

本资源是 `luno-platform` 入口〈运行端〉在 Minis 端（App 侧能力面，实际执行位置与 Shell 按〈执行环境〉核）的槽位取值。中立规则按〈槽位名〉引用这里；义务、授权和停止条件以引用处为准，本资源只给本端的机制、取值和必读资源，不新增或放宽权限。

## 派发通道

Minis 的六角色入口使用与 Paseo 共用的角色正文和技能。总控调度从本端生效的 `soul.body` 加载，五个专业角色由各自助理的 `instructions` 加载。总控用 `subagent_task` 选当前工具枚举中的精确四字名称（编码实施、生产运维、独立审查、故障排查、文稿撰写），按本端的等待和回包语义验收；模型、思考档、角色 ID 和权限由 Minis 实际配置及回执核定。切换六角色前核对新入口完整可用。已使用六角色的会话发现角色缺失或错配时，停止该派发并报告。旧 LUNO/LENS/FORGE 会话按其已登记的入口处理。


- Minis `subagent_task` 的参数、等待、进度、轮询和回包语义按当前工具定义；本端显式设置 max_minutes，task 只交必需信息，context 只放必要原文，不重复整份派单。
- Minis 单个子代理累计最多 60 分钟，单次 max_minutes 不超过 60。
- 任务下一步或最终交付依赖子代理结果、当前 schema 支持 `wait` 且场景适用时，显式设置 `wait=true`，并以工具返回的实际终态和结果推进后续步骤。上游 OpenMinis 公开源码（固定提交 `1a71df0f381cefde80bf912b723de6f9831bc177`，`src/ios/Agent/Jobs/HelperRunner.swift`）中 `wait` 缺省为 `false`：调用立即返回，结果稍后作为新消息投递父会话。走异步回包时，父会话告知正在等待哪项交付，期间继续可独立推进的工作，收到本端回调后再验收，不把重复查询当等待。
- 排队或已转后台（例如用户新消息使等待模式转为后台）的回执只表示已受理，仍需等本端回调取得结果；回执不代替回包，也不作为重复派单的理由。只看到进度、收到回执、失败、超时或没有回包时，不推进依赖该结果的下一步，按既有 `max_minutes` 上限和超时恢复义务核实实际终态与交付后再接续。
- 装机版本未确认，以上只是上游固定提交的源码行为；实际参数与回包以当前工具 schema 和真实回传为准，不套用 Paseo 的队列机制。

## 通用兜底

旧入口的其余任务在 Minis 角色不可用时，可以明确改用内置通用执行兜底并核对主体。

## 文件编辑

使用 Minis 文件编辑工具前加载 `references/minis.md`〔分支 minis〕及其完整运行时共同规则。Minis/iSH 上的掩码误改或路径异常，操作或下结论前另读 `references/minis.md`〔分支 minis〕 及其运行时资源。

## 截断与压缩

- Minis 工具结果自动卸载按 `references/minis.md`〔分支 minis-runtime-context〕。
- 批次间收口时提示用户查看输入框用量，在约30%（约300K）时手动压缩；该数值只是用户操作参考，不是助手可估算的余量或平台硬限。容量事件包括收到 App 实际容量提示；不改 App 自动压缩设置，自动压缩只作平台兜底。

## 临时目录

含秘密的临时文件在本端（无论实际执行面是不是 iSH）一律使用 `/tmp`，用 `mktemp -d` 创建独占目录（700），文件 600，用完即删，并满足 `luno-core/references/execution.md`〔分支 writing-safety〕中「`/tmp` 默认范围」一条的创建、清理和核验条件。

## 执行环境

- **执行环境按五层判据取证**：判断一段命令、产物或连接实际落在哪一侧，分五层各取证据，层与层不互相替代；只对本次任务依赖的层取证，没取证的层按未知处理，不要求跑全套探针。取证限本次授权内、低负载、无写入副作用的检查，需要写入、安装或扩大访问时另核授权。
  - **会话/App 能力**：`minis-*`、`apple-*`、App 配置和 MCP 在本会话是否实际可调用，以当次工具结果为准。Shell 里缺某个二进制不等于 App 侧没有该功能。
  - **当前 Shell**：操作入口这一侧实际运行的操作系统、架构、libc、内核和可用命令，按当次现查取证，不凭端名或历史观测。Minis Bot 的 Shell 可在会话选到的电脑上运行，不预设系统、架构或是否为 iSH。
  - **托管/宿主**：Shell 进程实际落在哪台机器或哪个容器，按可核的运行元数据判断。`session.computer` 为空时跟随默认，可指定电脑或电脑组；`minis-sessions-cli computers` 可列出两者。手册 `config/topics/session.md` 的 `local` 指手机自身 Shell，不适用于 Minis Bot。选机配置、电脑登记、主机名或端口约定都只是线索，不构成物理执行位置的充分证据。
  - **文件视图**：`/var/minis/*` 与产物落点是否可读写、是否映射到同一侧。电脑执行面上的 `/var/minis/*` 映射的是手机文件；可读写只说明这一层的映射，不表示能力面或物理位置，也不代替 App 能力层的结论。2026-12-25 UTC 在一套 Minis Bot 实例（App 1.17 (26)，手册 `manual-e505d35793c6`）只读实测：手机文件经 `minis-phone` netfs 挂载，`docs/VERSION` 的 `mmap` 返回 `ENODEV`，电脑侧工作副本内的样本可映射。不外推到其他实例或版本；按当次挂载核实 `mmap` 能力，不支持时，依赖它的操作在已获准的电脑侧普通盘执行。
  - **网络路径**：连接从哪一侧发出。回环、私网地址、直连和代理的含义随发起端变化，请求发起端所见才是该次连接的边界。启用 Phone Network 时，电脑侧回环或受支持的私网连接被拒绝、不可达或无响应后，会自动从手机重试。回环应答不能证明对端在电脑侧，也不能作为电脑身份证据。
- 本次依赖的层没取到证据就只按未知处理：暂停依赖该层的步骤并具体指出缺哪一层，不静默按某个端、某台机器或某种架构继续，也不因某个入口不可用就换到另一层充数。
- 来源可信（含助手或模型生成但来源与版本可追溯）、入口及依赖的执行行为已静态核对、且已确认适配本次测试实际所用执行环境的测试，可以在本端按原生环境运行，同时仍须满足 `luno-core/references/execution.md`〔分支 safety〕〈资源〉对工具链、资源占用、权限面与实际影响的一般要求。这条只说明可在该环境原生运行，不构成安全隔离、权限边界或宿主权限的保证，也不改变不可信代码须先有独立隔离环境的要求。并行执行在 iSH 上的收益没有验证过，不作推荐手段。
- 下列资源属于 `luno-ops`，读取前先完整读该技能入口：
  - Minis 端的执行环境选址、脚本运行或测试、派发选址：`luno-ops/references/execution-environment.md`〔分支 execution-environment〕；纯咨询，或已确定在本机做的静态只读检查不必读。
  - 已选定 OnlyBoxes 之后的调用、会话、依赖和回传：`luno-ops/references/execution-environment.md`〔分支 onlyboxes〕。
  - Minis 端的 CFST（CloudflareSpeedTest）测速，须分别核到 iOS 侧出口与本出口可达的本次授权 Controller：`luno-ops/references/cfst.md`。

## 秘密注入

环境变量在 Minis「设置 → 环境变量」中设置。需要给出设置入口时，用 `minis://settings/environments?create_key=<变量名>&create_value=` 形式的链接（如 Surge 的 [设置入口](minis://settings/environments?create_key=SURGE_API_KEY&create_value=)）。

## 技能根

技能安装在 `/var/minis/skills/<技能名>/`；例如 `luno-surge` 的脚本在 `/var/minis/skills/luno-surge/scripts/`。

## 工作副本

规则仓库 `LucaLin233/Agent-Sync` 的 Minis 主工作副本在电脑侧 `/root/workdir/minis/agent-sync/repo`。任务候选用独立 clone，放在电脑侧 `/root/workdir/minis/agent-sync/candidates/<会话标识>/`，不放 `/var/minis/`（含 `workspace/`），不用共享 `.git` 的 worktree。旧 `/var/minis/shared/agent-sync` 因该手机挂载不支持 Git 所需的 `mmap` 退役，不再作为工作副本。

其他仓库在 Minis 本端按 `/var/minis/shared/repos/<Git 主机>/<所有者>/<仓库名>` 复用开发检出。依赖 `mmap` 的 Git 操作先实测该挂载；不支持时，在已获准的电脑侧 `/root/workdir/minis/<项目>/` 克隆或复用检出。修改确需且获准时才首次克隆；按实际任务目录执行和派发，不套用 Paseo 登记。

## 远端工作目录

- **Minis 端登录的所有主机**：过程产物（脚本草稿和被测副本、夹具、日志、克隆副本、样本、临时快照）统一放在 `/root/workdir/minis/<项目>/`，根目录不存在就 `install -d -m 700 /root/workdir/minis`。**项目目录按任务对象命名，同一对象始终复用，不在 `/root` 顶层散落文件。**目录 700、文件 600；保留结论性产物。

## 连接清单

SSH 主机清单和连接约定在 Minis 端的 `GLOBAL.md`。

## Surge 控制目标

脚本默认地址 `127.0.0.1` 只是客户端参数，不是已选定的实例，也不证明目标正确或已有授权。连接与认证前按 `luno-surge` 入口〈安全与平台边界〉核本次授权的实例、端口与凭据；未证目标就不发起连接或认证。回环可能经网络桥接、转发或端口映射落到别处，能连上只表示该路径上有人应答。不确认就停，不猜地址，不以更改地址、入口或认证方式、或开启 Phone Network 来兜底，也不因此新增授权。

来源与许可：自编本端适配。自 `luno-core` 迁入的句子沿用原文件的 MIT 精选改写性质（Copyright (c) 2026 Matt Pocock；Copyright (c) 2026 OpenMinis），完整许可随包见 ../LICENSE.matt-pocock.txt、../LICENSE.openminis.txt；取材登记见仓库 skills-sources.md。
