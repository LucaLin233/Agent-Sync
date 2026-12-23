分支：engine-check、profile-config、command-reference、command-observation、command-network、command-inspection、command-mutation、command-automation、command-environment、output-safety、controller-cli、platform-compatibility、diagnostics、diagnostics-coredevice。读法见 luno-core 入口〈加载〉。

<a id="branch-engine-check"></a>
<!-- BEGIN engine-check -->
## 实例预检与异常

按入口 §2 触发。先用已核实且能在源头限定非秘密字段的入口核对当前实例的引擎、VPN 和 Suspend 状态；没有这样的入口时，请用户在 Surge 界面核对并报告必要状态，不先完整读取 `environment` 或 `status` 再过滤。遇到 EOF 或超时后重新核对；切换策略、模块或功能之前，先确认目标存在。

Controller 或 API 能响应，不等于引擎在正常处理流量：要核对 Suspend 和 VPN/引擎状态，不假定暂停字段的名字；证据不够就标「未确认」，请用户看界面。EOF 或超时也不能证明是暂停、节点、凭据或目标的故障；不要自行恢复、重启、换模式或换实例。获准后重读状态再试，仍失败再依次查路由、DNS、节点和目标；不默认全量读取 `dump policy`、日志或 Profile。
<!-- END engine-check -->

<a id="branch-profile-config"></a>
<!-- BEGIN profile-config -->
## 配置核对与交付

逐项核对：section 和行语法、选项、最低版本和平台、策略和策略组成员、hostname 引用（MITM、Rewrite、Script）、远程资源格式、规则顺序和 `FINAL`、DNS 循环和绕过、模块的 `%APPEND%`/`%INSERT%`、脚本的 `$done()` 路径，以及有没有无关的数据收集。

改动要最小并保持原有的路由意图，交付完整文件或精确定位的 patch。模块语法与参数按官方 [Module](https://manual.nssurge.com/profile/module.md)；本仓库约定参数名带 `<面板名>_` 前缀。模块保持单一目的、可逆，说明覆盖、插入或追加及前提条件；多值参数用 `|` 避免默认值中的逗号。没有 Controller 时的验证流程：导入或应用 → 查 parser warning → 复现 → 在请求查看器核对命中的规则和策略；交付时附验证和回滚方法。

模块只推到用户自有的 `LucaLin233/Proxy` 源：推送前完整读 `luno-ops/references/github.md`，凭据不进 argv；Git 推送只在总控及 GitHub 分支的秘密来源窄例外条件满足时执行。推送和发布分别核授权，以远端回读为准，CDN 延迟不算成功。
<!-- END profile-config -->

<a id="branch-command-reference"></a>
<!-- BEGIN command-reference -->
# Surge 命令知识与操作参考（非官方摘要）

这是本端差异与查证入口；官方手册已覆盖的命令和字段直接查原文，未公开的 dump/watch/key-path 目录保留离线事实摘要。非官方、非译本，无原文摘录；依据 Mac 6.12.0（12810）包内参考复核。取证版本见 `references/upstream-manifest.json`；不是当前设备验收。下列命令即使列出也不等于 Python 桥实现了所有本地转换。协议和平台以 `references/command-reference.md`〔分支 platform-compatibility〕 为执行门槛；连接、认证和编码先完整读 `references/command-reference.md`〔分支 controller-cli〕；安全与再次确认以入口为准。没有证据的参数、输出字段或新版本变化必须停止相关步骤，不用猜测补全。

## 调用与证据

基本调用、全局参数和常用子命令的参数说明，先在本端读 `surge-cli --help` 和 `surge-cli help <command>`，不在本参考复刻。帮助证据的版本和范围见 `references/SOURCE.md`〈本地帮助证据〉。安全读取示例：`env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/nonexistent PYTHONDONTWRITEBYTECODE=1 surge-cli help rule`，不附 --check、远端或认证参数。目标无精确帮助时可能回退到父级或主帮助，且仍正常返回（rc=0）；必须检查输出是否实际覆盖目标用法，不能把父帮助当成目标子命令的完整说明，也不以退出码证明覆盖。

本地帮助足够的用法入口：status、summary、version、mode、global-policy、policy-group、rule、rule temp、profile、module、feature、dns、geoip、http、test、diagnostics、flush、log、logbook、benchmark、vmnet、kill、stop、environment、set、set-log-level。dump/watch/script 只给部分用法。capture-filter、capture-session、policy-avoid、profile section 和 module show 提供本地帮助；plugin 帮助仅列在线子命令及实现边界，个别参数仍须核当前官方 Mac 帮助，取不到就停止依赖参数的步骤。以下只补帮助未覆盖的知识，本地帮助不证明所连实例支持命令。

本端 default 同机不授予远程连接权；IPv6 地址使用方括号加端口，参数含 CR/LF 会在本地拒绝。凭据来源和传递方式按入口 §3，不采纳官方客户端的密码文件、其他凭据变量和交互提示。

**本桥的纯帮助调用仅保证：无命令、以 `help` 为首个命令词，或 `-h`/`--help` 出现在首个命令词之前时，走本地帮助而不连接 Controller；不要混入 `--check`、远端或认证参数。命令词之后的 `-h`/`--help` 不保证本地截获，可能进入认证及 Controller 路径，禁止用这种位置做无连接帮助取证，例如不得为此执行 `version --help` 或 `rule match -h`。本地帮助不能证明远端支持该命令。** 不要换 `--raw` 绕过。需官方帮助时，在用户明确指定且获准的 Mac 上先确认是官方应用包内 `/Applications/Surge.app/Contents/Applications/surge-cli`、核应用身份/版本，再读该二进制的帮助；帮助是否需要远程认证由该工具实际契约决定，不自动连接或换实例。没有获准 Mac 时用 `references/official-sources.md` 路由的官方正文；取不到就停缺证部分。查帮助不豁免身份、平台、网络和秘密门禁。

结果通常是含 `result`、`error` 与任务载荷的 JSON 对象；`hasMore=true` 表示后续还有块。本端优先 `--raw`，但该 JSON 已经客户端脱敏，既不是服务端原始字节，也不保证可以公开。变更需回读同一对象；脱敏的 profile、diff 或单节正文不能回写。

连接超时 8 秒；认证、普通命令及有限流的 socket 读超时 30 秒，均不是任务总时限。有限流包括带宽、加密 benchmark 和 test-ponte；watch、log watch、diagnostics 在认证后无 socket 读超时，首帧也须外部限时。流完成应核 `hasMore=false` 或该命令明确终态，不以首帧当完成。

## 按任务加载

本分支是下表各命令知识分支的共同前置；按任务完整读命中分支，跨项取并集。实际执行仍先满足入口 §1–§3，桥接脚本及其输出另完整读 `references/command-reference.md`〔分支 output-safety〕；纯文档工作不因此连接实例。未知字段、参数、payload 或安全写入口仍按下文停止边界处理，不因目录中未列出就推定不支持。

| 任务 | 完整读取的分支 |
|---|---|
| 状态、版本、被动 summary、Gateway 设备概览 | `references/command-reference.md`〔分支 command-observation〕 |
| rule match/explain、临时规则命令、DNS/GeoIP、主动网络测试与 benchmark | `references/command-reference.md`〔分支 command-network〕；涉及路由、DNS、临时规则或性能时另读 diagnostics |
| 请求、日志、抓包会话、统计、dump/watch | `references/command-reference.md`〔分支 command-inspection〕；处理多帧输出另读 diagnostics |
| 模式、策略、功能、模块、profile、capture-filter、reload 等运行状态变更 | `references/command-reference.md`〔分支 command-mutation〕；临时规则同时命中 command-network；分节编辑另按该分支指针加载 HTTP 资源 |
| 脚本执行、Mac 插件和维护命令 | `references/command-reference.md`〔分支 command-automation〕；Mac 插件开发另读 plugin-authoring.md |
| 原始 set、环境 key-path、数组/字典、捕获会话参数与过滤字典 | `references/command-reference.md`〔分支 command-environment〕；任务同时涉及功能变更时并读 command-mutation |

目录中的其他资源仍须按技能根路径和完整分支读取；表内简写 diagnostics 指 `references/command-reference.md`〔分支 diagnostics〕，plugin-authoring.md 指 `references/plugin-authoring.md`。所有授权、再次确认、平台/协议条件、输出限制及恢复要求不因分支细化而减少。

## 查证与停止边界

- 命令族、参数、版本与产品行为：<https://manual.nssurge.com/tools/cli.md>；抓包流程、选项与返回字段：<https://manual.nssurge.com/tools/http-capture.md>；其他主题按 `references/official-sources.md`。
- dump 类型全集、watch 事件和内部 key-path 的完整类型表未见公开网页版，以下保留已核离线事实。需新增或核新版时，只在获准 Mac 上查应用包内官方参考或官方 CLI 帮助；取不到就停依赖该项的步骤。
- 数据通道 payload、未定义事件字段、旧版或所连实例尚未核实的日志级别枚举、provider-message 消息格式和复杂值的安全写入口仍是缺口；不猜参数或字段，不因目录未列而推定不支持，也不把官方能力归给本桥。本桥格式化以实现为准，未支持的结果可能只美化 JSON。

来源与许可按 `references/SOURCE.md`；离线事实和帮助覆盖不等于设备实测，也不扩大整件、译文、拆分转载或 logo 的分发边界。
<!-- END command-reference -->

<a id="branch-command-observation"></a>
<!-- BEGIN command-observation -->
共同前置：先完整读 `references/command-reference.md`〔分支 command-reference〕；实际操作仍按入口与其中的平台、传输和输出安全指针。

## 先观察，再决定变更

以下读取也须先限定已确认非秘密的字段和实际需要的量；本表不授权全量导出。

|任务|离线调用知识与结果判读|
|---|---|
|识别实例|通过 help version/status 取字段概览；`profile-path` 为本地文件路径，非文件来源可无路径；`environment` 是环境字典，不默认全量展示。Controller 响应不能证明引擎/VPN 正在处理流量。|
|被动网络概览|summary 的用法/被动查询性质已在 help；桥把它转为 `dump summary`。Network Indicators 不是新测量。`canPingRouter`、`canTestDNS`、`canTestEncryptDNS` 只表示后续测试资格。`network` 中 type/ssid/interface/ipv4-address/ipv4-router、后增 ipv4/ipv6 与 encrypted-dns 的协议门槛见平台表。|
|读取模式与组|语法分别查 help mode/global-policy/policy-group。组结果中的 line-hash 可用于单代理诊断，不从 dump policy 猜 line-hash。|
|配置与模块|语法查 help profile；本桥 diff 会取原始与有效配置并在本地比较，可能含秘密。profile 的 list/check 仅 Mac；check 不合格是命令错误。模块/特性语法查 help module/feature。|
|外部资源|`external-resource list` 含 ready，远程资源可含 updatedAt。|
|单代理/隧道|`show-policy <policy-name>` 查看策略详情；`proxy-runtime-status <policy-name|line-hash>` 观察流量/速率、UDP relay、测试能力、近期连接错误。WireGuard 还看有效底层策略、活动 TCP/UDP 数与 peer 握手；Tailscale 看会话错误、本地地址、Exit Node、DERP、peer path 和 MagicDNS 等实际提供的信息。先此项，后定向日志。|
|设备/网关|仅 Mac：`device list|show <identifier|mac>` 和 VMNET 各表；语法查 help vmnet，字段按〈调用与证据〉取官方 Mac 资料。status 在 VMNET 未运行时仍返回 running=false，其他表会报错。|
|数据通道|抓包正文用〈抓包会话〉的 `capture-session`；旧的 `retrieve-data <record-id> <request|response> [replica-dir]` 走原始数据通道，本桥不渲染，已被前者取代。`get-resource device-icon <id...>` 返回 Base64 图标；两者不是普通状态查询，正文/资源须单独授权和限制，不进入支持包。`provider-message <base64-data>` 发 Packet Tunnel Provider 消息，不支持 Mac，不能当只读探测。|

<!-- END command-observation -->

<a id="branch-command-network"></a>
<!-- BEGIN command-network -->
共同前置：先完整读 `references/command-reference.md`〔分支 command-reference〕；实际操作仍按入口与其中的平台、传输和输出安全指针。

## 路由、DNS 和主动测量

路由/DNS/临时规则/性能/Tailscale/WireGuard 工作先完整读 `references/command-reference.md`〔分支 diagnostics〕。

rule 的基本形式查 help rule；match/explain 的返回和行为查官方 CLI 手册，覆盖键与排查示例见 diagnostics。两者只评估规则，不建立业务连接；未知参数仍停查，不按返回猜新键。

DNS 参数查 help dns；经过 Surge DNS 流程会产生查询流量；lookup 看 A/AAAA、回答服务器、接口/路径、耗时与缓存到期，trace 增加解析轨迹。指定接口不存在会失败。GeoIP 用法查 help geoip；它本地查询国家/ASN/组织及两个数据库日期，无记录字段可为 null。

|测量目标|语法、负载与限制|
|---|---|
|当前网络|环境测试类型和调用查 help test；test-network 返回 time。它们不属于 dump，也不是 test-policy 的子命令。|
|策略 RTT/组|调用查 help test；当前历史 Controller 支持 test-policy 多个策略参数，不把单参数帮助当上限。test-group 立即重测组，test-all-policies 重测所有策略，影响范围更大，不能默认替代单策略测试。|
|UDP/STUN|UDP 调用查 help test，支持多个策略参数且需 Internet 出网；P2P Tailscale/WireGuard 的 rtt-only 返回 not-applicable 不证明隧道坏，改用 RTT。external-ip/nat-type 的策略测试为 STUN 探测。|
|真实 HTTP|用法查 help http；probe 发 HEAD，未给策略则按规则选路；结果看状态、时序、路由及 headers，非无副作用模拟。|
|带宽/Ponte|语法查 help test；带宽和 Ponte 测试是流，必须限时并核终态。|
|本地计算负载|基本调用查 help benchmark；encryption 测 Surge 所在设备而非 CLI 主机的加密吞吐/正确性，不是网络带宽；默认 100 MiB，整数 1–1024，块 type=start/line/complete，中断后当前 primitive 完成才取消。rule-matching 对随机 hostname 做最坏全扫描，返回单个 average-ns，不是流。|

<!-- END command-network -->

<a id="branch-command-inspection"></a>
<!-- BEGIN command-inspection -->
共同前置：先完整读 `references/command-reference.md`〔分支 command-reference〕；实际操作仍按入口与其中的平台、传输和输出安全指针。

## 运行数据、日志与事件

`dump <type> [extra]` 的历史类型全集按用途列在下表；某类型不提供更细字段契约时只能承认其目录存在，不能自造 payload。多数原始运行数据具有隐私面，先定字段、数量和时间窗。

|用途|type 及已核说明|
|---|---|
|请求/地址|active、recent、request、dns；dns-lookup-times 为最近 24 次实际发往服务器的查询耗时（ms，旧到新，协议≥28）；virtual-ip-db 是全库，优先 `virtual-ip <ip|domain-substring>`：IPv4 精确匹配、域名不区分大小写子串匹配。|
|策略/配置|policy、auto-test-group-result、policy-group-sub-policies、smart-group-info、rule、map-remote、map-local、temp-rule、profile、event；`dump profile original|effective` 分别看原始与有效配置，可能含秘密，不默认读取。|
|流量/使用度|traffic（testBytes 是策略测试产生的字节，协议≥35）；traffic-stat 可加 prefix；traffic-stat-host；traffic-stat-hourly 是本地今日逐小时 total/DIRECT（协议≥28），其中 policy 映射是今日有流量的策略分小时数据（协议≥29）；policy-usage 按 line-hash 给近期使用分数，最后使用十分钟后衰减为零（协议≥29）；`traffic-stat-breakdown <主> <次>` 按 host、policy、interface、process、device 中两个不同维度交叉汇总今日、本月和上月，process/device 区分本机进程路径与其他设备 MAC；`traffic-stat-records <today|this-month|last-month>` 给该期按 host、policy、interface 合并的记录，只有它带 requestCount；这两项的版本及当前实例支持条件见平台表，不使用未核实的 Controller Protocol 数字作门槛。|
|概览/性能|summary；performance 含 memory-bytes、运行时长、活动请求/DNS cache/virtual IP/临时规则/封禁数量；rule-usage 是两次 App 收集间的命中计数，App 会定期取走（历史 iOS 每六小时），dump 本身不清空，不应误称自启动累计。|

日志基本调用查 help log；省略为 file/100，单给数量沿用 file，范围 1–10000，旧到新。memory 保留近期各级，file 受运行日志级别限制。log 的 watch 只订阅新日志，不重放旧内容，可能一直无事件；外部限时。保留日志的字段为 source、requested-line-count、line-count、log，事件字段为 level、module、log。

**日志级别**：按[官方诊断设置](https://manual.nssurge.com/tools/cli.html#diagnostic-settings)（2026-12-23 核），iOS 6.1.0+ / Mac 6.13.0+ 的 `diagnostic-setting` 持久保存在设备上。`set-log-level` 是 `diagnostic-setting set log-level` 的别名，拒绝未知级别。可选 `warning`、`notify`（默认）、`info`、`verbose`、`trace`；`info` 及以上会降低性能。临时调整前先核实原值，完成后按授权恢复原值并回读，不用默认值代替原值。旧版资料只确认改变运行级别、不写 Profile，不据此推定持久性。本桥 `help set-log-level` 只说明语法，不证明支持新命令、所连版本或可用级别；按目标版本核实，不猜枚举。所需 Controller Protocol 未知时不执行，在线门槛见 `references/command-reference.md`〔分支 platform-compatibility〕。

用法查 help logbook；它返回 records 与 truncated，新到旧；协议≥27 的响应大小上限历史约 iOS 3 MB/Mac 15 MB，会跳过放不下的记录，truncated=true 不是所有记录已取到。`script-log <log-name> <session-id>` 定位单次脚本记录。

**抓包会话**：用法、限额、分页和正文解码完整读 <https://manual.nssurge.com/tools/http-capture.md>，平台/协议按平台分支。本端另要求：

- 开始前按入口 §3 再确认：开关 HTTP capture 会断开全部现有连接；MITM override 名单中的主机即使 MITM 关闭也会被解密，前提是设备信任 Profile 的 CA。只解密 `[MITM]` 主机时设 `ReplicaSessionParameters.mitmOverride=0`。
- 限额在开始前设置；会话中途修改 `ReplicaSessionParameters.*` 会结束当前会话并另起一个。限额保留在运行环境中，用户未要求保留就事后恢复原值。
- `include-size` 会读遍文件，非必要不加；按会话 name、请求 key 定位，不用引擎重启后可能重复的请求 id。读取正文和会话仍须获准、限量，不进支持包；输出按 output-safety。


订阅的已知基本形式查 help watch，但该帮助未列全事件；支持多个 event 参数；无参数表示取消订阅，本桥 `watch speed` 转 real-time-speed。离线事件名全集按用途为：速度/策略 real-time-speed、auto-test-group、policy-benchmark；流量 request、request-update、traffic、dns；状态 summary、environment、reload、shutdown、network-changed；设备 device-name-map、device-info；诊断 diagnostics、dns-flush、log。network-changed 在新网络稳定后发送，无 payload，协议≥29；log 推荐走 log watch。未在原资料定义的事件字段不在此臆造。诊断用法查 help diagnostics；它启动诊断流，配合 `stop-diagnostics` 停止；长期流按外部限时及真实终态处理。

<!-- END command-inspection -->

<a id="branch-command-mutation"></a>
<!-- BEGIN command-mutation -->
共同前置：先完整读 `references/command-reference.md`〔分支 command-reference〕；实际操作仍按入口与其中的平台、传输和输出安全指针。

## 变更路径与隐含副作用

下列是语法知识，不是授权。模式/策略、profile 切换或更新、批量连接终止、stop/restart 等保持入口的再次单独确认；其他操作按实际影响核授权。

|目标|语法与变化契约|
|---|---|
|模式/策略|语法分别查 help mode/global-policy/policy-group；auto 清自动组 override。任务型命令优先于内部 set；返回变化后的状态，仍要同对象回读。|
|临时避用策略|`policy-avoid list/add/remove/clear` 的语法与语义查官方 CLI 手册；它改变自动组的选择，add/remove/clear 均按入口 §3 的「改变策略」再次单独确认。|
|特性|共享名及基本用法查 help feature；Mac 才有 system-proxy/enhanced-mode，后两者等待实际切换，未完成报错。启 MITM/Rewrite/脚本/抓包先说明隐私影响；开关抓包会断开全部现有连接，按入口 §3 再确认。|
|捕获范围|`capture-filter` 的 scope、选项、顺序与返回字段完整读官方 HTTP 抓包页；隐藏项、http-only 和关键词过滤共同决定记录范围，不决定网络是否通。协议门槛按平台分支；不猜内部字段与 CLI 字段的对应。|
|模块/资源|语法查 help module；改变模块状态会安排 profile reload；`external-resource update <key|all>` 会更新资源，all 不作为默认；Mac 的 `managed-profile update` 强制检查活动托管配置，等待下载/校验/替换，变化才安排 reload，返回 updated/unchanged。|
|配置/重载|profile 的基本语法查 help profile；底层 `switch-profile <profile-name>` 同为切配置；Mac 的 `update-profile <base64-rule-section>` 为旧 Rule 更新入口，已由分节入口替代，不能借它绕本桥分节禁令。`reload` 优先差量应用；它与 `restart-engine`、`stop` 的影响和再确认按入口 §3。|
|临时规则|语法查 help rule temp；其 list/add/remove/set-policy/flush 在桥内分别转 dump temp-rule/add-temp-rule/del-temp-rule/update-temp-rule/flush-temp-rule；直接底层命令参数相同。生效范围和清理限制按入口 §3；先列已有项，按实际规则标识删除。|
|连接与封禁|语法查 help kill；它断连接，批量断开按入口 §3。用法查 help flush；它清 DNS 数据，其他 type 未核。`security ban list|clear` 查看/清除未授权访问封禁；clear 不作默认测试恢复。|
|Mac 设备/升级|`set-dhcp-device`、`remove-device-record`、`reconnect-device`、`unattended-upgrade` 仅 Mac，参数按官方 Mac 资料；它们改设备记录、断开客户端或升级，不套到 iOS，也不因在目录出现而获准。|

分节读取、编辑、恢复先完整读 `references/http-api.md`〔分支 http-api〕 和 `references/http-api.md`〔分支 http-sections〕；官方 CLI 手册的分节说明只作语法依据。**本桥在连接、读文件和取密前拒绝 `profile section set`（含 --raw），禁止绕过**；list/get 仍可只读转发，但返回正文可能含密码，经本桥脱敏的正文不能回写。云同步和恢复条件按 HTTP 分节分支，不重复维护。

<!-- END command-mutation -->

<a id="branch-command-automation"></a>
<!-- BEGIN command-automation -->
共同前置：先完整读 `references/command-reference.md`〔分支 command-reference〕；实际操作仍按入口与其中的平台、传输和输出安全指针。

## 脚本、Mac 插件与本地能力

基础语法查 help script；run 可执行已启用或已禁用的配置 cron，返回输出与结果/异常，并非只读。桥的 `script evaluate <file> [mock-type] [timeout] [engine] [argument]` 读取显式 JS 文件，转 Base64 并转换 mock 名：http-request/http-response/cron/event/rule/dns/generic；engine=auto/jsc/webview。Controller 接口本身为 evaluate <base64-js> 等后续位置参数；不能把 Controller 编码与本地文件入口混用。先审脚本/读取授权，评估可有真实网络或修改行为，mock 不保证隔离。

Mac 插件在线命令的子命令和门槛见平台表，输出字段按官方 Mac 资料；list/info 的 values 可能含秘密，先限制读取。configure、load-unpacked、uninstall 的影响和开发流程先读 `references/plugin-authoring.md`。

`plugin validate`、`plugin pack` 和 `lsp` 是官方 Mac 本地能力（pack 产物见插件指南，lsp 是编辑器长驻服务），本桥不实现，不能发 Controller。`--check` 的上传风险按入口 §3。

<!-- END command-automation -->

<a id="branch-command-environment"></a>
<!-- BEGIN command-environment -->
共同前置：先完整读 `references/command-reference.md`〔分支 command-reference〕；实际操作仍按入口与其中的平台、传输和输出安全指针。

## 环境 key-path：类型、合并与回读

基本语法查 help set；可一次多项，缺等号报 Illegal parameter；值经 CLI 作为字符串传输，bool/int 靠运行时转换，不表示任意 JSON 会解析。`<nil>`/`(null)` 为 null，含 `<nil>` 的整项须 shell 引用，避免重定向。普通键走 key-path 赋值；ProxyGroupSelection. 和 AutoPolicyGroupOverride. 特殊处理为映射合并，不是整个字典替换。复杂数组/字典不直接塞 shell 字面量；只有核实具体 JSON/SDK 入口、类型及授权后才用，不虚构本桥的 JSON 支持。先确认相关现值，只改必要叶子，不默认导出环境全文。

|key 或字典|离线类型与语义|
|---|---|
|ProxyGroupSelection|dict<string,string>；`ProxyGroupSelection.<group>=<policy>` 指定 select 组选择。|
|AutoPolicyGroupOverride|dict<string,string或null>；`AutoPolicyGroupOverride.<group>=<policy>` 强制自动组，引用的 `<nil>` 清 override。组名含点或其他歧义的编码没有本历史契约，不猜。|
|ProxyMode|int；0=Direct、1=Global Proxy、2=Rule；优先 mode。|
|AllProxyModePolicyNameKey|string；全局代理策略名，优先 global-policy。全局模式下非法值可能自动退到有效策略或 DIRECT，不能以发送值当生效值。|
|MitMEnabled、RewriteEnabled、ScriptingEnabled、Replica|bool，分别为 MITM、Rewrite、脚本、HTTP capture 开关；MITM 条件不满足时会自动纠正回 0。|
|PacketCaptureEnabled|bool；历史仅 iOS/tvOS 有效；不是打开 capture 的同义词。|
|SGEnvironmentCellularModeEnabledKey|bool，蜂窝模式；优先 feature。|
|SGEnvironmentCellularModeProcessPathsKey|array<string>，蜂窝模式允许进程路径；复杂结构不拼接未经核实的 shell 值。|

捕获会话字典 `ReplicaSessionParameters`：sizeLimit:int 默认 52428800 字节，requestCountLimit:int 默认 100，timeLimit:int 默认 180 秒，mitmOverride:bool 默认 1，mitmOverrideHostnames:array<string> 为内建名单，mitmOverrideHostnamesDisabled:array<string> 默认空。扩大捕获和 MITM 范围先说明影响；数组的当前内容与安全入口要另核。iOS 6.0.0 / Mac 6.11.0 之前，App 没保存过一次捕获设置时，这类嵌套 key-path（如 `ReplicaSessionParameters.timeLimit`）会被静默丢弃，set 返回成功也要回读；会话中途修改的后果见〈抓包会话〉。

内存/磁盘过滤字典 `InMemoryCaptureFilter`、`OnDiskCaptureFilter`：httpOnly、hideCrashReporterRequest、hideAppleRequest、hideUDP 为 bool（crash reporter 默认 1）；filterType:int 的 0/1/2/3 分别为无/白名单/黑名单/pattern；keywordFilter、disabledKeywordFilter 是 array<string>。注意内部 key 的 Request 单数与 capture-filter 结果字段 Requests 复数不同，不能互相代换。协议≥36 优先任务型 capture-filter set，而非原始复杂 key-path。

`PacketCaptureParameters`：sizeLimit:int 默认 1048576 字节，packetCountLimit:int 默认 100，timeLimit:int 默认 180 秒，packetType:int 的 0/1/6/17 为 Unknown/ICMP/TCP/UDP。成功 set 会发送环境变更通知，但通知、成功回执和真实状态是三件事；必须最小回读，并核自动纠正/回退。

<!-- END command-environment -->

<a id="branch-output-safety"></a>
<!-- BEGIN output-safety -->
# 桥接脚本输出安全契约

使用 `scripts/surge_cli.py`、`scripts/surge_ios.py`、`scripts/test_policy_descriptor.py`，或判读、整理、分享它们的输出前，完整读取本分支。它只规定输出保证边界，不授权读取、连接、写入或外发；源头字段投影和秘密来源仍按总控及入口 §3。来源与历史取证留在 `references/SOURCE.md`〈luno-surge 输出脱敏的保证边界〉。

`--raw` 是客户端脱敏后的 JSON，不是服务端原始字节；脱敏的 profile、diff 或单节正文不得回写。脱敏输出不等于可以对外发布的安全日志，作为诊断输出前仍需人工检查，对外分享前还要另行核对。

- `user` 和 `username` 仍默认抹除；字段名不能证明其值永远不敏感，放宽须用户明确确认。
- 仍不覆盖：没有键名的裸方案词、Unicode 转义键名、整体编码或 Base64 载荷，以及 JSON 嵌在普通文本中时的嵌套容器。
- `surge_cli.py` 的 `--help` 和 `help <cmd>` 输出编译期帮助字面量，走不脱敏路径；该例外不适用于运行时数据，也不改变 `references/command-reference.md`〔分支 command-reference〕 中纯本地帮助的安全调用形状。

- 带键名的认证字段（`authorization`、`proxy-authorization`、`auth`、`authz`，键可带引号）分三种情形处理。① 引号值按引号配对，双引号和单引号各有自己的字符类与转义，键与值之间允许换行缩进，因此覆盖多行 JSON 和双引号内含单引号的情况。② 带方案词（`Bearer`、`Basic`、`Digest`、`Negotiate`、`NTLM`、`aws4-hmac-sha256`）时抹除该字段整行。③ 其余裸值以逗号、分号或换行为界，不以 `}`、`]` 为界，否则 `Authorization: SYNTH}SECRET` 会在闭合符处截断，泄漏尾部；值以抹除标记开头时，只保留标记和其后的结构闭合符，其余残余丢弃。

**输出契约**（2026-09-16 确立，使用方必须遵守）：

1. 裸认证行的整段都视为敏感值。冒号或等号之后的整段内容都是该字段的值，不是「凭据加诊断字段」，所以 `Authorization: <值> status=502` 里的 `status=502` 会一并丢弃。空格不是诊断字段的分隔符，写成 `key=value` 也没有例外（`Authorization: <值> status:502` 同样整段丢弃）。诊断字段只能改为独立的结构化字段或独立的行（如另起一行 `status=502`），不得与认证值同行混排。
2. 值只限同一行。换行即该字段结束，下一行是独立内容。因此冒号后直接换行的续行凭据 `Authorization:\n<裸凭据>` 不在覆盖范围内，生产者不得输出这种裸续行凭据；而 `Authorization:\nstatus=502` 这样下一行是普通内容的，按独立内容原样保留。
3. 逗号和分号只是第 ③ 种情形（其余裸值）的终止符，其后的内容视为独立字段而保留，所以契约禁止在这一情形里用 `,` 或 `;` 在值中承载凭据（`Authorization: <标记>,SECRET` 不在覆盖范围内）。第 ② 种带方案词的字段整行抹除，不适用本条：`Authorization: Bearer <值>,status=502` 里的 `status=502` 同样会被抹掉，同行的诊断信息须移到独立行或独立的结构化字段。
4. 多行结构化值与「同一行」规则不冲突。规则 2 约束的是裸值；`{"auth":\n"值"}` 这种键与值之间换行缩进的引号值属于第 ① 种情形，正常脱敏。
5. 生产者不满足上述任一条时，必须先解析和规范化认证字段再调用脱敏，或者拒绝输出有歧义的段落。
<!-- END output-safety -->


<a id="branch-controller-cli"></a>
<!-- BEGIN controller-cli -->
# Minis Surge CLI

`surge-cli --remote` 的传输和命令行面的 Python 重实现，面向 iOS 上的 iSH/Minis。

## 传输协议

External Controller 是以 CRLF 分隔的命令和结果流：

1. 客户端发送密码 + CRLF；
2. 服务端回 welcome JSON + CRLF；
3. 客户端发送一行文本命令 + CRLF：动词裸写，后面的每个参数用双引号包裹，如 `rule "match" "example.com"`；
4. 服务端回一个结果 JSON 对象，或一串 JSON 事件对象。

含 CR/LF 的参数在本地就拒绝；普通引号和反斜杠在引号字段里原样发送，和官方客户端一致。编码对齐的版本依据见 `references/command-reference.md`〔分支 platform-compatibility〕。

客户端不做 HTTP API 转换。多数命令参数由 Controller 自己解析，所以普通命令的行为随所连的 Surge 版本；客户端只复现官方 CLI 已知的本地转换：`summary`、`profile diff`、`rule temp`、`watch speed`、`script evaluate <file>`（含 mock-type 名到数字 ID 的转换）。macOS 上的在线 `plugin` 操作是普通 Controller 命令；官方 CLI 的离线 `plugin validate`/`pack` 依赖本地 macOS 工具，在 iSH 里**有意不可用**。`--raw` 返回经客户端脱敏的 Controller JSON（紧凑序列化），不保证和服务端原文逐字节一致。

## 安装与凭据

`/usr/local/bin/surge-cli` 是指向 `scripts/surge_cli.py` 的符号链接；默认 Controller 是 `127.0.0.1:6170`，可以用 `SURGE_CLI_REMOTE` 或 `--remote` 覆盖。

客户端优先读 `--password-stdin`，其次读 `SURGE_API_KEY`；两种传法都只用入口 §3 获准的同一变量。客户端非交互：不建也不读密码文件，不在 TTY 提示输入。`SURGE_API_KEY` 缺失时给出 Minis 环境变量的设置入口，不要让用户把密码发到聊天里。调用安全、危险操作再确认和数据最小化按入口 §3。

## 远程管理

可达性、Ponte、USB 和防暴力猜密的官方说明见 [Surge Remote Management](https://kb.nssurge.com/surge-knowledge-base/guidelines/remote-management.md)。和本端相关的要点：

- iOS 总是拒绝来自蜂窝网络的远程 Controller 连接，Wi-Fi 连接要开 Allow Access From Wi-Fi。这些是入站限制，不能证明同机 Minis 经 loopback 一定可用，以实际路径为准。
- 经用户授权的 Ponte 通路，`--remote <name>.sgponte:6170` 能到达远端 Mac 的 loopback Controller，凭据规则不变。官方说 HTTP API 不支持 Ponte，指的是原生远程管理集成，不否定经已有 `.sgponte` 隧道访问 HTTP 端口。
- 本桥不实现 USB 连接，也没有交互模式（不带命令时打印帮助）。
- 30 秒内 10 次密码错误会临时封禁来源 IP 或本地进程。认证失败就先停止重试，判断「服务挂了」之前先考虑是否被封禁。
- 远程功能缺失可能是版本不匹配或 Mac 专属，不一定是传输故障；先诊断，不自动升级。

## 兼容性

多数命令透明转发。status、version、mode、features、策略组、rule match/explain、DNS lookup/trace、modules、GeoIP、performance 和 macOS VMNET 等常用命令有可读的格式化输出，其余打印美化的 JSON；脚本和需要精确 Controller 数据时用 `--raw`。VMNET、`restart-engine` 的平台和协议门槛按 `references/command-reference.md`〔分支 platform-compatibility〕；`reload`、`restart-engine` 的影响和再确认按入口 §3。

`--check <path>`（`-c <path>`）使用 Surge 官方 beta HTTPS 校验服务（`https://services.nssurge.com/v1/config/validate`），因为 iSH 没有 macOS 的本地解析器。它只读显式指定的 UTF-8 文件，以 JSON 的 `profile` 字段 POST 上去，按官方 CLI 的格式打印 `OK` 或 `Failed: ...`，退出码 0 或 1。**这是上传**，限制按入口 §3。
<!-- END controller-cli -->

<a id="branch-platform-compatibility"></a>
<!-- BEGIN platform-compatibility -->
# 平台与协议门槛

执行在线命令前只按本分支判断门槛；本桥纯本地帮助按 command-reference〈调用与证据〉，不连实例也不查在线版本；其他文件和官方原文里出现的协议号都不作门槛。下表数字取自官方 Mac 应用包内的命令参考（6.11.0 build 12680 起，2026-11-14 按 6.12.0 build 12810 复核），是能力条件，不是本端设备的验收结果。

在连接授权和认证条件满足后，在线核验先跑 `surge-cli --raw version`，核对 Surge 版本、Core、平台和 Controller Protocol；App 发行版本和 Controller 内部版本是两回事。所需协议未知或不满足就不执行，不从发行版本反推协议号，也不因为命令出现在手册里就推定可用。

| 能力 | 最低 Controller Protocol | 平台 |
|---|---|---|
| `rule`、`dns`、`http probe`、`security ban` | 20 | 共享 |
| `geoip`、`dump performance`/`rule-usage`/`virtual-ip`、`benchmark rule-matching` | 22 | 共享 |
| `vmnet status`/`arp`/`ndp`/`ra` | 23 | 仅 macOS；iOS 返回 `Unsupported command` 属正常 |
| `plugin` 在线子命令 | 24 | 仅 macOS；iOS 返回 `Unknown command`；`plugin install` 未开放 |
| `restart-engine` | 24 | 共享；12810 的参考未再列此门槛，沿用 12680 的记录；影响和再确认按入口 §3 |
| logbook 的大小截断 | 27 | 共享 |
| `dump dns-lookup-times`、`dump traffic-stat-hourly`、`summary` 的 `network` | 28 | 共享 |
| `dump policy-usage`、`traffic-stat-hourly` 的 `policy`、`network-changed` 事件 | 29 | 共享 |
| `summary.network` 的 `ipv4`/`ipv6` | 30 | 共享 |
| `profile section list`/`get`/`set` | 31 | 共享；本桥拒绝 `set` |
| `summary.network` 的 `encrypted-dns` | 33 | 共享 |
| `dump traffic` 的 `testBytes` | 35 | 共享 |
| `capture-filter` | 36 | 共享 |
| `capture-session list`/`dump`/`data` | 37 | 共享；取代 `retrieve-data` |
| `dump traffic-stat-breakdown` | 38 | 共享 |
| `dump traffic-stat-records` | 39 | 共享 |
| `policy-avoid`、`policy-group` 的 avoided 标记 | 40 | 共享 |
| `rule match`/`explain` 的 `rule-source`、`matched-sub-rules` | 41 | 共享 |

仅 macOS 的命令不用到 iOS 上：`profile list`/`check`、`device`、`vmnet`、`set-dhcp-device`、`remove-device-record`、`reconnect-device`、`managed-profile`、`update-profile`、`unattended-upgrade`、`plugin`，以及 `feature` 的 `system-proxy`、`enhanced-mode`。`provider-message` 不支持 macOS。

## Surge 6 新能力

- 诊断设置的发行版本与别名见 `references/command-reference.md`〔分支 command-inspection〕〈运行数据、日志与事件〉。未核实对应的 Controller Protocol，不据手册推定本桥可执行。
- 官方 [HTTP API 手册](https://manual.nssurge.com/tools/http-api.md)〈Profile Sections〉标注 iOS 6.1.0+ / Mac 6.11.0+。上表的 Controller Protocol 31 是 `profile section` 命令门槛，不是该 HTTP 接口的版本条件。两者不能互证，达到版本门槛也不证明实例可用。
- CLI 分节编辑、内置 MCP、HTTP 抓包自动化、`policy-avoid`、`module show` 从 iOS 6.0.0 / Mac 6.11.0 起（官方手册的版本标注），仍要核对所连实例实际的平台、版本和 build。2026-11-03 时 iOS 6 只在 TestFlight 发布。
- iOS 6 的内置 MCP 还需要订阅已解锁或在有效试用期内；装了这个版本或有 TestFlight 资格，都不能证明有这项权益。
- 这些新能力都没有设备实测，历史的只读和重启验收不扩大到它们。分节读取和安全写入按 `references/http-api.md`〔分支 http-api〕 和 `references/http-api.md`〔分支 http-sections〕。

## 历史验证

| Controller build | 日期 | 平台与版本 | 覆盖范围 |
|---|---|---|---|
| 3822 | — | — | 首次验证 `reload` 和 `restart-engine` 的差异（关闭连接、清除缓存和临时规则） |
| 3830 | 2026-09-02 | 正式版 Surge iOS 5.22.0（Controller 内部版本 5.102.0），Protocol 25 | 认证、CRLF 文本命令、JSON Lines 响应和 `restart-engine` 的逐项结论 |
| 3842 | 2026-09-15 | 同上 5.22.0 / Protocol 25 | 复测认证和只读命令；`restart-engine` 未复测 |
| 3852 | 2026-09-27 | Controller 内部版本 5.102.0 | `scripts/acceptance.sh --controller` 和 `--network` 两档只读验收全部通过（握手与能力、`status`、`summary`、`dump performance`、`rule match`、`rule temp list`、`feature list`、`module list`、`watch speed` 首帧、Prometheus metrics、官方校验服务上传合成的无秘密 profile、`dns lookup`），全程没改 Surge 设置；变更类操作（`restart-engine`、切换 profile）未复测，仍按 3830/3822 |

本桥当前按 `scripts/surge_cli.py` 的文本协议实现：先发密码 + CRLF，读一行 welcome JSON 并核对 `result` 为 `Welcome to Surge CLI`；随后每次只发一行文本命令（动词裸写、其余参数逐个加双引号）+ CRLF，再逐行读回，能解析为 JSON 的按对象处理，不能解析的原文按文本结果返回。本桥不发送 JSON `argv` 请求，也不据此推定服务端对其他形态的兼容性。
<!-- END platform-compatibility -->

<a id="branch-diagnostics"></a>
<!-- BEGIN diagnostics -->
# Surge 按需诊断

按入口触发读取；实际排查前按入口 §2 做完引擎状态预检。纯文档、离线帮助不连接实例。命令语法、key-path 和响应字段先按 [共同前置与任务目录](command-reference.md#branch-command-reference) 完整读取命中分支，协议门槛和平台限制以 [平台与协议门槛](command-reference.md#branch-platform-compatibility) 为准。这里只写 Surge 特有的行为，不用其他代理软件的语法代替。

## 流量与多帧输出

- `http probe <url> [policy]` 会发真实的 HEAD 请求；DNS、节点、带宽和加密 benchmark 同样会产生真实流量或负载。只在任务需要时执行，执行前确认目标和影响。
- `diagnostics`、各种 `watch`、带宽和加密 benchmark 持续输出 JSON Lines：按 `hasMore=false` 或结束载荷判断完成，不能拿首帧当最终结果；长期订阅要限时停止。

## 路由与 DNS

```sh
surge-cli --raw rule match example.com
surge-cli --raw rule explain https://example.com
surge-cli --raw dns trace example.com
surge-cli --raw geoip 1.1.1.1
```

`rule match` 快速看命中的规则和最终策略；`rule explain` 给出完整的策略组决策路径，回答「为什么这样走」时优先用它。

需要改变路由才能验证、并且用户授权时，优先用临时规则，不改 Profile。先列出已有的规则，记下本次新增的项：

```sh
surge-cli rule temp list
# 确认 Proxy 存在且获准测试后再添加：
surge-cli rule temp add "DOMAIN-SUFFIX,example.com,Proxy"
surge-cli rule temp list
```

清理按入口 §3，只移除本次新增的规则；具体的标识和 remove 参数先核对 [命令参考](command-reference.md#branch-command-reference) 和实际返回。

## 性能与隧道

```sh
surge-cli --raw dump performance
surge-cli --raw dump rule-usage
surge-cli --raw benchmark rule-matching
surge-cli --raw benchmark encryption 25
```

`dump policy`、`dump performance`、`dump rule-usage` 和各种 benchmark 都按需读取，不作为每次任务的前置或基线。`benchmark encryption` 测的是 Surge 所在设备的本地加密性能，不是网络带宽。

排查 Tailscale/WireGuard 时，用 `proxy-runtime-status` 传策略名读取运行时状态，名称含空格要加引号。`line-hash` 仍然可用，但 `dump policy` 已经不打印它，要从 `policy-group list` 或 `dump policy-group-sub-policies` 的方括号里取：

```sh
surge-cli --raw proxy-runtime-status "<策略名>"
surge-cli --raw proxy-runtime-status POLICY::…
```

优先检查握手、底层策略、Tailscale 会话、Exit Node、DERP 和 peer path，不要先做宽泛的日志搜索。

`test-policy-udp` 需要真实的 Internet 出网：对 P2P 的 Tailscale/WireGuard 策略（`Test Capability: rtt-only`）会返回 not-applicable，这类策略改用 `test-policy` 取 RTT。这个错误**不是**隧道故障的证据。

涉及 CoreDevice/RSD、RemotePairing 或同机回环时，另完整读取 `references/command-reference.md`〔分支 diagnostics-coredevice〕。
<!-- END diagnostics -->

<a id="branch-diagnostics-coredevice"></a>
<!-- BEGIN diagnostics-coredevice -->
先完整读取 `references/command-reference.md`〔分支 diagnostics〕，沿用引擎预检、共同命令知识、平台协议和授权要求。

## CoreDevice/RSD 同机回环（第三方报告，非本机验收）

上游 OpenMinis ios-dev（2026-10-25 本地核对）报告：Surge iOS 5.23.0 可用，5.22.1 会静默丢弃 `[IP Rewrite]`，并以 ≥5.23.0 作为门槛（这里是 App 发行版本，不是 Controller 内部版本）。上游列出的验证环境是 iOS 27.0.1/27.1 和 Surge 5.23.0；流程要求 Wi-Fi、已开启开发者模式和有效的 RemotePairing 配对材料，同机只运行一个相应的 NetworkExtension VPN；49152 是该上游握手实现固定的端口。当前版本、拓扑和前提没核对时不据此执行，也不外推到其他系统、实现或全部服务端口。这是第三方报告的 App 版本条件，不是 `references/command-reference.md`〔分支 platform-compatibility〕 门槛表里的 Controller 协议门槛。

只在这个场景下评估 `[IP Rewrite]` 的目标地址 `reflect`，以及该地址 `/32` 的 `tun-included-routes`；先核对目标地址、现有路由、模块、配对前提和上述版本条件。

- 不自动改路由，不整段覆盖已有路由，也不照搬上游「无副作用」的保证。
- TCP connect 成功不等于协议成功：任意端口都能瞬间连上却没有数据，可能是假通。要分别确认 TCP、Pair-Verify、RSD 会话和获准的只读业务返回。
- 上游要求导入模块后重启 VPN。不为验证而自动导入、启停模块或重启 VPN；需要的动作先列出影响和回滚，按入口和既有授权执行。前提没满足就不能说验证通过。
- 配对凭据或设备访问缺授权时停止这一步，不读凭据文件取密。

来源与许可：OpenMinis/MinisSkills，MIT 精选改写；Copyright (c) 2026 OpenMinis；Copyright (c) 2026 OpenMinis contributors；本地许可决定与边界见本包 references/SOURCE.md〈第三方精选改写〉。完整许可随包见 ../LICENSE.openminis.txt、../LICENSE.openminis-ios-dev.txt；固定提交、取材路径与日期见仓库 skills-sources.md。
<!-- END diagnostics-coredevice -->
