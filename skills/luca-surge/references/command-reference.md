<a id="branch-engine-check"></a>
<!-- BEGIN engine-check -->
## 实例预检与异常

按入口 §2 用能限定非秘密字段的入口核本实例引擎、VPN、Suspend，不能投影则请用户在界面确认，禁止全读 environment 或 status 再过滤。响应不证明转发，未知状态标未确认。切策略、模块或功能先核目标存在。

EOF 或超时重核状态，不能据此归因或自行恢复、重启、改模式或换实例。获准复查后仍失败再依次核路由、DNS、节点和目标，不默认全读策略、日志或 Profile。
<!-- END engine-check -->

<a id="branch-profile-config"></a>
<!-- BEGIN profile-config -->
## 配置核对与交付

核节与行语法、选项、平台最低版本、策略及组成员、MITM/Rewrite/Script 的 hostname、远程格式、规则顺序和 FINAL、DNS 循环与绕过、模块 %APPEND%/%INSERT%、脚本 $done() 各路径及无关采集。

保留路由意图，给完整文件或精确补丁、验证和恢复方法。[模块](https://manual.nssurge.com/profile/module.md)单一可逆，说明覆盖或插入追加及前提。参数带 `<面板名>_` 前缀，多值用 |。无 Controller 时获准导入应用后查 parser warning，复现并在请求查看器核命中规则和策略。

只推用户自有 LucaLin233/Proxy。推前先完整加载 `luca-work` 并按 GitHub 入口核凭据管道窄例外。推送与发布分验授权，远端回读确认。
<!-- END profile-config -->

<a id="branch-command-reference"></a>
<!-- BEGIN command-reference -->
## 调用与证据

先判断本次命令是否会连接、上传、写入或产生流量。只有下述纯帮助形式可按离线帮助办理。--check 按上传处理，命令名或退出 0 均不能证明离线。

非官方中文接口事实摘要，按 Mac 6.12.0 build 12810 资料重组，非译本，无原文摘录。来源见 `references/SOURCE.md`。连接、认证、编码先完整读 `references/command-reference.md`〔分支 controller-cli〕，在线门槛和输出按入口。

本桥离线取证从无凭据最小环境调用 surge-cli，限无命令、首词 help 或首命令词前的 -h/--help。禁止混入 --check、远端或认证参数。命令后的帮助选项（如 version --help）可能连接并认证，不用于离线取证，--raw 不豁免。先读主帮助及 help <command>，核确实覆盖目标。回落父级或主帮助也可能退出 0。dump/watch/script、plugin 等须补核，帮助不证明实例支持。

核[命令](https://manual.nssurge.com/tools/cli.md)、[抓包](https://manual.nssurge.com/tools/http-capture.md)或 `references/official-sources.md`。未公开的 dump/watch/key-path 新版事实只在指定获准 Mac 核应用身份版本后查包内参考或 /Applications/Surge.app/Contents/Applications/surge-cli 帮助，先确认认证要求。缺参数、字段、消息格式、日志枚举或安全入口证据就停相应步骤。

JSON 常含 result、error 和载荷。hasMore=true 须续读。连接超时 8 秒，认证、普通命令与带宽、加密 benchmark、test-ponte 等有限流读超时 30 秒。watch、log watch、diagnostics 认证后无读超时，外部总时限须覆盖首帧等待。多帧按 diagnostics 判终态。变更回读同一对象。

## 按任务加载

本分支为表中各分支的共同前置，按动作完整读并集。离线查字面帮助本身不触发在线核验。

| 任务 | 完整读取的分支 |
|---|---|
| 状态、版本、被动 summary、Gateway 设备概览 | `references/command-reference.md`〔分支 command-observation〕 |
| rule match/explain、临时规则命令、DNS/GeoIP、主动网络测试与 benchmark | `references/command-reference.md`〔分支 command-network〕；涉及路由、DNS、临时规则或性能时另读 diagnostics |
| 请求、日志、抓包会话、统计、dump/watch | `references/command-reference.md`〔分支 command-inspection〕；处理多帧输出另读 diagnostics |
| 模式、策略、功能、模块、profile、capture-filter、reload 等运行状态变更 | `references/command-reference.md`〔分支 command-mutation〕；临时规则同时命中 command-network；分节编辑另按该分支指针加载 HTTP 资源 |
| 脚本执行、Mac 插件和维护命令 | `references/command-reference.md`〔分支 command-automation〕；Mac 插件开发另读 plugin-authoring.md |
| 原始 set、环境 key-path、数组/字典、捕获会话参数与过滤字典 | `references/command-reference.md`〔分支 command-environment〕；任务同时涉及功能变更时并读 command-mutation |

目录中的其他资源仍须按技能根路径和完整分支读取；表内简写 diagnostics 指 `references/command-reference.md`〔分支 diagnostics〕，plugin-authoring.md 指 `references/plugin-authoring.md`。
<!-- END command-reference -->

<a id="branch-command-observation"></a>
<!-- BEGIN command-observation -->
先完整读 `references/command-reference.md`〔分支 command-reference〕。

## 状态与设备

先限定字段和数量。profile-path 仅文件来源可能有。environment 不全读。summary 映射 dump summary，被动 Network Indicators 及 canPingRouter、canTestDNS、canTestEncryptDNS 仅表资格。network 可含 type、ssid、interface、ipv4-address、ipv4-router，扩展字段按协议表。

组结果 line-hash 用于单代理诊断。show-policy 查详情，proxy-runtime-status 接策略名或 line-hash，查流量、速率、UDP relay、测试能力和近期错误。隧道见 diagnostics。profile diff 会取原始与有效配置本地比较，可能含秘密。Mac profile check 不合格报命令错误。external-resource list 看 ready 和远端 updatedAt。

Mac device list/show 按 identifier 或 MAC。VMNET 未跑时 status 返回 running=false，其他表报错。capture-session 已取代旧 retrieve-data 原始通道，后者本桥不渲染。get-resource device-icon 返回 Base64。正文和资源另获准限量，不入支持包。provider-message 发送 Packet Tunnel Provider 消息，非只读，Mac 不支持。
<!-- END command-observation -->

<a id="branch-command-network"></a>
<!-- BEGIN command-network -->
先完整读 `references/command-reference.md`〔分支 command-reference〕。

## 主动测量

路由、DNS、临时规则、性能或隧道先完整读 `references/command-reference.md`〔分支 diagnostics〕。DNS lookup 查 A/AAAA、服务器、路径、耗时和缓存到期，trace 加轨迹，指定不存在接口会失败。GeoIP 本地查国家、ASN、组织与库日期，缺值可为 null。

test-network 返回 time。test-policy 历史支持多策略，test-group 和 test-all-policies 会立即扩大重测范围，不默认使用。external-ip/nat-type 用 STUN。http probe 发 HEAD，未给策略按规则选路，查状态、时序、路由和 headers。带宽和 Ponte 测试须限时核终态。

benchmark encryption 测 Surge 设备加密吞吐与正确性，默认 100 MiB，整数 1–1024，块为 start/line/complete，中断需等当前 primitive 完成。rule-matching 对随机 hostname 全扫描，返回单个 average-ns。
<!-- END command-network -->

<a id="branch-command-inspection"></a>
<!-- BEGIN command-inspection -->
先完整读 `references/command-reference.md`〔分支 command-reference〕。

## 运行数据、日志与事件

`dump <type> [extra]` 先定字段、数量与时窗。目录只证类型。

|用途|type 及已核说明|
|---|---|
|请求/地址|active、recent、request、dns；dns-lookup-times 为最近 24 次实际发往服务器的查询耗时（ms，旧到新，协议≥28）；virtual-ip-db 是全库，优先 `virtual-ip <ip\|domain-substring>`：IPv4 精确匹配、域名不区分大小写子串匹配。|
|策略/配置|policy、auto-test-group-result、policy-group-sub-policies、smart-group-info、rule、map-remote、map-local、temp-rule、profile、event；`dump profile original\|effective` 分别看原始与有效配置，可能含秘密，不默认读取。|
|流量/使用度|traffic（testBytes 是策略测试产生的字节，协议≥35）；traffic-stat 可加 prefix；traffic-stat-host；traffic-stat-hourly 是本地今日逐小时 total/DIRECT（协议≥28），其中 policy 映射是今日有流量的策略分小时数据（协议≥29）；policy-usage 按 line-hash 给近期使用分数，最后使用十分钟后衰减为零（协议≥29）；`traffic-stat-breakdown <主> <次>` 按 host、policy、interface、process、device 中两个不同维度交叉汇总今日、本月和上月，process/device 区分本机进程路径与其他设备 MAC；`traffic-stat-records <today\|this-month\|last-month>` 给该期按 host、policy、interface 合并的记录，只有它带 requestCount；这两项的版本及当前实例支持条件见平台表，不使用未核实的 Controller Protocol 数字作门槛。|
|概览/性能|summary；performance 含 memory-bytes、运行时长、活动请求/DNS cache/virtual IP/临时规则/封禁数量；rule-usage 是两次 App 收集间的命中计数，App 会定期取走（历史 iOS 每六小时），dump 本身不清空，不应误称自启动累计。|

log 默认 file/100，单给数量沿用 file，范围 1–10000，旧到新。memory 保留近期各级，file 受运行日志级别限制。log 的 watch 只订阅新日志，不重放旧内容，可能一直无事件；外部限时。保留日志的字段为 source、requested-line-count、line-count、log，事件字段为 level、module、log。

**日志级别**：按[官方诊断设置](https://manual.nssurge.com/tools/cli.html#diagnostic-settings)（2026-12-23 核），iOS 6.1.0+ / Mac 6.13.0+ 的 `diagnostic-setting` 持久保存在设备上。`set-log-level` 是 `diagnostic-setting set log-level` 的别名，拒绝未知级别。可选 `warning`、`notify`（默认）、`info`、`verbose`、`trace`；`info` 及以上会降低性能。临时调整前先核实原值，完成后按授权恢复原值并回读，不用默认值代替原值。旧版资料只确认改变运行级别、不写 Profile，不据此推定持久性。本桥 `help set-log-level` 只说明语法，不证明支持新命令、所连版本或可用级别；按目标版本核实，不猜枚举。所需 Controller Protocol 未知时不执行，在线门槛见 `references/command-reference.md`〔分支 platform-compatibility〕。

logbook 返回 records 与 truncated，新到旧；协议≥27 的响应大小上限历史约 iOS 3 MB/Mac 15 MB，会跳过放不下的记录，truncated=true 不是所有记录已取到。`script-log <log-name> <session-id>` 定位单次脚本记录。

**抓包会话**：用法、限额、分页和正文解码完整读 <https://manual.nssurge.com/tools/http-capture.md>，平台/协议按平台分支。本端另要求：

- 开始前按入口 §3 再确认：开关 HTTP capture 会断开全部现有连接；MITM override 名单中的主机即使 MITM 关闭也会被解密，前提是设备信任 Profile 的 CA。只解密 `[MITM]` 主机时设 `ReplicaSessionParameters.mitmOverride=0`。
- 限额在开始前设置；会话中途修改 `ReplicaSessionParameters.*` 会结束当前会话并另起一个。限额保留在运行环境中，用户未要求保留就事后恢复原值。
- `include-size` 会读遍文件，非必要不加；按会话 name、请求 key 定位，不用引擎重启后可能重复的请求 id。读取正文和会话仍须获准、限量，不进支持包；输出按 output-safety。


watch 支持多个 event 参数；无参数表示取消订阅，本桥 `watch speed` 转 real-time-speed。离线事件名全集按用途为：速度/策略 real-time-speed、auto-test-group、policy-benchmark；流量 request、request-update、traffic、dns；状态 summary、environment、reload、shutdown、network-changed；设备 device-name-map、device-info；诊断 diagnostics、dns-flush、log。network-changed 在新网络稳定后发送，无 payload，协议≥29；log 推荐走 log watch。未在原资料定义的事件字段不在此臆造。诊断用法查 help diagnostics；它启动诊断流，配合 `stop-diagnostics` 停止；长期流按外部限时及真实终态处理。
<!-- END command-inspection -->

<a id="branch-command-mutation"></a>
<!-- BEGIN command-mutation -->
先完整读 `references/command-reference.md`〔分支 command-reference〕。

## 变更与隐含影响

按入口 §3 核影响和再次确认，优先任务型命令，写后回读。

- auto 清自动组 override。policy-avoid add/remove/clear 改自动选择，均须再确认。Mac system-proxy/enhanced-mode 等实际切换，未完成报错。
- capture-filter 先完整读官方 HTTP 抓包页。隐藏项、http-only 和关键词决定记录范围，不证明连通。启停抓包断全部连接。
- 模块状态改变安排 reload。external-resource update 不默认 all。Mac managed-profile update 等下载校验替换，变化才安排 reload，返回 updated/unchanged。
- switch-profile 同属切配置。禁止用旧 Mac update-profile 绕过分节限制。临时规则 list/add/remove/set-policy/flush 分别转 dump temp-rule、add-temp-rule、del-temp-rule、update-temp-rule、flush-temp-rule，按实际标识清理。
- kill 断连接，flush 清 DNS，其他类型未核。security ban list/clear 分别查询或清除封禁，禁止默认清除。Mac set-dhcp-device、remove-device-record、reconnect-device、unattended-upgrade 可能改记录、断设备或升级，另核参数和授权。

分节读取、编辑、恢复先完整读 `references/http-api.md`〔分支 http-api〕 和 `references/http-api.md`〔分支 http-sections〕；官方 CLI 手册的分节说明只作语法依据。**本桥在连接、读文件和取密前拒绝 `profile section set`（含 --raw），禁止绕过**；list/get 仍可只读转发，但返回正文可能含密码，经本桥脱敏的正文不能回写。云同步和恢复条件按 HTTP 分节分支，不重复维护。
<!-- END command-mutation -->

<a id="branch-command-automation"></a>
<!-- BEGIN command-automation -->
先完整读 `references/command-reference.md`〔分支 command-reference〕。

## 脚本与插件

script run 可运行已禁用或启用的 cron，返回输出和结果或异常。先审脚本和读权，mock 不隔离网络与写入。桥的 script evaluate <file> [mock-type] [timeout] [engine] [argument] 将 JS 转 Base64，将 http-request/http-response/cron/event/rule/dns/generic 转数字，engine 可为 auto/jsc/webview。Controller 直接收 evaluate <base64-js> 等参数。

Mac plugin list/info 的 values 先限字段。configure、load-unpacked、uninstall 和开发先读 `references/plugin-authoring.md`。validate、pack 和常驻 lsp 是官方 Mac 本地工具，不发 Controller。
<!-- END command-automation -->

<a id="branch-command-environment"></a>
<!-- BEGIN command-environment -->
先完整读 `references/command-reference.md`〔分支 command-reference〕。

## 环境 key-path：类型、合并与回读

set 支持多项，须带等号。传字符串，bool/int 由运行时转换。`<nil>`/`(null)` 为 null，含 `<nil>` 的整项须 shell 引用，避免重定向。普通键走 key-path 赋值；ProxyGroupSelection. 和 AutoPolicyGroupOverride. 特殊处理为映射合并，不是整个字典替换。复杂数组/字典不直接塞 shell 字面量；只有核实具体 JSON/SDK 入口、类型及授权后才用，不虚构本桥的 JSON 支持。先确认相关现值，只改必要叶子，不默认导出环境全文。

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

捕获会话字典 `ReplicaSessionParameters`：sizeLimit:int 默认 52428800 字节，requestCountLimit:int 默认 100，timeLimit:int 默认 180 秒，mitmOverride:bool 默认 1，mitmOverrideHostnames:array<string> 为内建名单，mitmOverrideHostnamesDisabled:array<string> 默认空。扩大捕获和 MITM 范围先说明影响；数组的当前内容与安全入口要另核。iOS 6.0.0 / Mac 6.11.0 之前，App 没保存过一次捕获设置时，这类嵌套 key-path（如 `ReplicaSessionParameters.timeLimit`）会被静默丢弃，set 返回成功也要回读；修改捕获会话参数前另完整读 `references/command-reference.md`〔分支 command-inspection〕。

内存/磁盘过滤字典 `InMemoryCaptureFilter`、`OnDiskCaptureFilter`：httpOnly、hideCrashReporterRequest、hideAppleRequest、hideUDP 为 bool（crash reporter 默认 1）；filterType:int 的 0/1/2/3 分别为无/白名单/黑名单/pattern；keywordFilter、disabledKeywordFilter 是 array<string>。注意内部 key 的 Request 单数与 capture-filter 结果字段 Requests 复数不同，不能互相代换。协议≥36 优先任务型 capture-filter set，而非原始复杂 key-path。

`PacketCaptureParameters`：sizeLimit:int 默认 1048576 字节，packetCountLimit:int 默认 100，timeLimit:int 默认 180 秒，packetType:int 的 0/1/6/17 为 Unknown/ICMP/TCP/UDP。成功 set 会发送环境变更通知，但通知、成功回执和真实状态是三件事；必须最小回读，并核自动纠正/回退。
<!-- END command-environment -->

<a id="branch-output-safety"></a>
<!-- BEGIN output-safety -->
## 桥接输出

scripts/surge_cli.py、scripts/surge_ios.py 和 scripts/test_policy_descriptor.py 均须源头限字段。--raw 是客户端脱敏 JSON，禁止把脱敏 profile、diff 或单节回写。诊断前人工检查，外发另核授权与内容。user、username 默认抹除，放宽须用户明确确认。无键名裸方案词、Unicode 转义键名、整体编码、Base64 及普通文本内嵌 JSON 的嵌套容器不保证覆盖。

仅 surge_cli.py 的 --help 或 help <cmd> 等静态帮助字面量可不脱敏，不含运行数据，严格按 `references/command-reference.md`〔分支 command-reference〕的纯帮助位置调用。

认证字段 authorization、proxy-authorization、auth、authz（键可带引号）的生产者必须遵守以下条件。

1. 裸值自冒号或等号后整段敏感，空格、status= 或 status: 不能分离诊断。诊断另行或用独立结构化字段。
2. 裸值只限当行，下一行独立，禁止输出裸续行凭据。
3. 带 Bearer、Basic、Digest、Negotiate、NTLM、aws4-hmac-sha256 方案词时整行抹除。其他裸值到逗号、分号或换行止，禁止其凭据内含逗号或分号。右花括号和右方括号不截断。以抹除标记开头时仅留标记及其后结构闭合符。
4. 引号值按单双引号各自配对和转义处理，键值间可以换行缩进。
5. 条件不满足先解析并规范化认证字段再脱敏，否则拒绝输出歧义段落。
<!-- END output-safety -->

<a id="branch-controller-cli"></a>
<!-- BEGIN controller-cli -->
## Controller 桥

Minis 的 /usr/local/bin/surge-cli 链接 scripts/surge_cli.py。脚本默认 127.0.0.1:6170，SURGE_CLI_REMOTE 或 --remote 只用于显式指定目标，IPv6 加方括号和端口。按入口 §3 核授权，--password-stdin 优先于 SURGE_API_KEY，非交互，不读写密码文件。

CRLF 分行。先发密码，核 welcome JSON 的 result 为 Welcome to Surge CLI。每次一行文本，动词裸写，参数逐一双引号包裹，拒绝 CR/LF，引号和反斜杠原样传。逐行读 JSON 或文本，不发送 JSON argv。普通命令由 Controller 解析，本地转换限 summary、profile diff、rule temp、watch speed 和 script evaluate 文件及 mock 类型。无 USB 或交互模式。

[远程管理](https://kb.nssurge.com/surge-knowledge-base/guidelines/remote-management.md)中，iOS 拒蜂窝入站，Wi-Fi 需 Allow Access From Wi-Fi，回环另核。获准 Ponte 可用 <name>.sgponte:6170 到 Mac 回环，原生 HTTP API 不集成 Ponte，既有隧道可达性另证。30 秒内 10 次密码错误会临时封禁来源 IP 或进程，认证失败立即停试。未知命令先核平台和版本，再查本地帮助，不自动升级。

--check 或 -c 将指定 UTF-8 文件作为 JSON 的 profile 字段 POST 到 https://services.nssurge.com/v1/config/validate ，返回 OK 或 Failed，退出 0 或 1。按入口 §3 核上传。
<!-- END controller-cli -->

<a id="branch-platform-compatibility"></a>
<!-- BEGIN platform-compatibility -->
## 平台与协议门槛

官方 Mac 6.11.0 build 12680 起资料，2026-11-14 按 6.12.0 build 12810 复核。仅此表用于 Controller 门槛。在线使用 Controller（包括与 HTTP 混用）时，授权认证满足后先跑 surge-cli --raw version，分核 App、Core、平台和 Protocol。所需协议未知或不足即停，不从发行版反推。离线帮助不连实例。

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

build 3822 核过 reload 和 restart-engine 差异。2026-09-02 iOS 5.22.0 build 3830（内部 5.102.0，Protocol 25）验认证、文本协议、JSON Lines 和重启。09-15 build 3842 仅复测认证与只读。09-27 build 3852 内部 5.102.0 的 --controller 与 --network 覆盖只读、合成上传、DNS 和 watch 首帧，未复测变更。
<!-- END platform-compatibility -->

<a id="branch-diagnostics"></a>
<!-- BEGIN diagnostics -->
## 流量与多帧输出

实际排障先按入口预检、核协议及命令目录。纯文档和离线帮助不连接。HEAD、DNS、节点、带宽和加密测试先确认目标、真实流量或负载。diagnostics、watch、带宽及加密 benchmark 限流限时读 JSON Lines 至 hasMore=false 或明确结束载荷，长期订阅外部限时停止，首帧不足以判完成。

## 路由与 DNS

rule match 看命中与最终策略，explain 看完整决策路径，均不建业务连接。必须改路由且获准时优先临时规则。前后列出规则，记新增项，核实际标识与 remove 参数后仅清本次项。禁止默认 flush。

## 性能与隧道

按需查 performance、rule-usage 和 benchmark。用 proxy-runtime-status 加策略名（有空格加引号）或 line-hash。后者从 policy-group list 或 dump policy-group-sub-policies 方括号取。先核握手、底层策略、TCP/UDP、Tailscale 会话、Exit Node、DERP、peer path，再定向查日志。test-policy-udp 需真实出网，P2P rtt-only 返回 not-applicable 时改测 RTT，不据此判隧道故障。

CoreDevice/RSD、RemotePairing 或同机回环另完整读 `references/command-reference.md`〔分支 diagnostics-coredevice〕。
<!-- END diagnostics -->

<a id="branch-diagnostics-coredevice"></a>
<!-- BEGIN diagnostics-coredevice -->
先完整读取 `references/command-reference.md`〔分支 diagnostics〕。

## CoreDevice/RSD 同机回环（第三方报告，非本机验收）

OpenMinis 在 iOS 27.0.1/27.1 报告 Surge iOS 5.22.1 静默丢弃 [IP Rewrite]，按 App ≥5.23.0 评估，另核 Controller 协议。2026-10-25 本地核材料，未复验。先核版本、拓扑、Wi-Fi、开发者模式、有效 RemotePairing、单个对应 NetworkExtension VPN 和设备访问授权。49152 仅为该实现握手端口。缺配对授权停，不读凭据文件。

只在该场景核目标地址、现有路由和模块，再评估 reflect 及目标 /32 的 tun-included-routes。不自动改路由或整段覆盖。上游要求导入后重启 VPN，导入、模块启停与重启先列影响和回滚，按入口核授权。分别验 TCP、Pair-Verify、RSD 会话及获准只读业务返回，瞬连无数据可能是假通。

来源与许可：OpenMinis/MinisSkills，MIT 精选改写；Copyright (c) 2026 OpenMinis；Copyright (c) 2026 OpenMinis contributors；本地许可决定与边界见本包 references/SOURCE.md〈第三方精选改写〉。完整许可随包见 ../LICENSE.openminis.txt、../LICENSE.openminis-ios-dev.txt；固定提交、取材路径与日期见仓库 skills-sources.md。
<!-- END diagnostics-coredevice -->
