<a id="branch-http-api"></a>
<!-- BEGIN http-api -->
## HTTP API

先区分接口文档、查询、主动探测与配置写入。接口说明不授予联网，探测不授予保存配置，分节恢复与首次写入分别核权。

按[官方契约](https://manual.nssurge.com/tools/http-api.md)核平台、版本、端点、方法、参数、响应及 scripts/surge_ios.py 支持。iOS 4.4.0+ 每请求带 X-Key。按入口 §2 预检，意外 EOF 或超时重核 Suspend、VPN 和引擎。

目标按入口 §3，活动实例须用户指定。远程明文 HTTP 暴露 key 和描述符秘密，仅限获准可信局域网，其余用 HTTPS，分节写入更严。不自动开监听、MCP 或 MITM，不关证书校验。POST /v1/mcp 默认关，http-api-mcp=true 启用，共用 API key。另核启用授权和 iOS 6 订阅权益，工具注解不授权。

分节读取、编辑、恢复或方案判断先完整读 `references/http-api.md`〔分支 http-sections〕。测未配置节点、使用描述符助手或查询 Metrics 前，另完整读 `references/http-api.md`〔分支 http-probes〕。
<!-- END http-api -->

<a id="branch-http-probes"></a>
<!-- BEGIN http-probes -->
先完整读 `references/http-api.md`〔分支 http-api〕。

## 描述符与 Metrics

POST /v1/policies/test 仅收已配置策略名。新节点用 scripts/test_policy_descriptor.py --descriptor-file - --url `<获准目标>`，经 /v1/scripting/evaluate 运行 cron，以 $httpClient 发送真实请求。policy-descriptor 是完整策略行，优先于 policy。只用已授权注入变量经 stdin 传一行，禁止文件、聊天、历史或写入 Profile。助手不打印描述符，状态、正文、延迟与错误仍须限定投影。

只在单命令设获准的 SURGE_HTTP_API_BASE，限无 userinfo 的 HTTP(S)。除 127.0.0.1、localhost、::1 外还需当次远程授权及同命令 SURGE_ALLOW_REMOTE=1。脚本只从 SURGE_API_KEY 取认证值。

iOS 5.22.0+ 用 scripts/surge_ios.py metrics 查询 GET /v1/metrics，X-Key 认证，返回 Prometheus 文本。2026-09-02 iOS 5.22.0 build 3830 曾测，重启引擎流量计数归零。禁止 x-key 查询值进入对话、日志或共享配置。
<!-- END http-probes -->

<a id="branch-http-sections"></a>
<!-- BEGIN http-sections -->
先完整读 `references/http-api.md`〔分支 http-api〕及 `references/command-reference.md`〔分支 platform-compatibility〕，分别核 HTTP 与 Controller 条件、版本、build、平台和权益。

## 安全分节写入

[HTTP](https://manual.nssurge.com/tools/http-api.md) 与 [CLI](https://manual.nssurge.com/tools/cli.md) 手册（2026-11-12）分开判断。托管、企业、URL、多文件拼接或自身行混 include 的节只读。官方 CLI 文件和 stdin 转换不适用于本桥。本端仅替换已有节，禁止创建、清空和删除。服务端校验完整 Profile 后写文件并 reload，按入口再确认。

先核实例与活动 Profile 绑定、读写权、目标节及含云同步和其他编辑端的独占窗口。revision 不能代锁。只读预先确认无秘密且获准的完整单节，不读整份、未知节或凭据文件。禁止用 --raw、profile diff、sensitive=0 回写。条件无法维持即停。

唯一写入口 `python3 -B scripts/surge_ios.py --confirm-dangerous section replace --input -`。stdin 仅 UTF-8 JSON 的 name、revision、original、content、backup_dir。原稿不含节头，保留注释、空行与换行，不 trim、不脱敏。用户数据不进 argv 或日志。只输出固定状态和错误类别。

1. X-Key 只用 SURGE_API_KEY，禁重定向和代理环境。仅精确回环 IP 可用 HTTP，其他须远程授权、可信 HTTPS、证书和主机名校验，MITM CA 信任须预先具备，不自动安装。
2. 联网前逐级打开并持有本用户所有、恰好 0700 的真实备份目录，无软链、//、. 或 .. 路径段。GET 比原文和 revision，变化即停，不自动刷新重发。将实读单节和 revision 以 0600 新建备份、fsync 并回读。任一步失败禁 POST。文件级备份另按需要安排。
3. POST 带 name、content、revision，再 GET 同节核 content 和 revision，不依赖列表或成功体。

## 错误与恢复

POST 超时、EOF 或写后核验失败时，按「可能已经写入」处理，不盲目重投，也不自动回滚。固定 token 和退出码按请求阶段区分：输入、确认、配置、备份目录或联网前门禁失败为 2（`E_INPUT`、`E_CONFIRM`、`E_BASE`、`E_KEY`、`E_TLS_REQUIRED`、`E_BACKUP_DIR`；argv 形状不合格或 stdin 不合规只回 `E_INPUT`，不回显 argv）；写前 GET 的传输失败为 `E_READ_FAILED`/4、解码失败为 `E_READ_DECODE`/4，原稿或 revision 不符为 `E_ORIGINAL_CHANGED`/3、`E_REVISION_CHANGED`/3；写前 GET 之后、POST 之前备份写失败为 `E_BACKUP_WRITE`/2，不改远端；POST 被明确拒绝为 `E_REJECTED`/4，写后结果不明为 `E_WRITE_UNKNOWN`/5，写后 GET 失败、解码失败或内容不符为 `E_VERIFY_FAILED`/5。普通 `request POST` 命中分节路由时，在解析 JSON、取密和联网之前就以 `E_SECTION_WRITE_REQUIRES_SAFE_ENTRY`/2 拒绝。

恢复：先核对是同一个实例和 profile、当前的单节不含秘密；当前内容仍等于本次写入的内容、且没有后续编辑时，用当前的 revision 和当前原稿经同一入口写回备份的原文，再 GET 验证。有新改动或绑定不明就停，不能强制覆盖。恢复同样需要授权和再次确认；备份撤销不了 reload 的副作用和云同步。

按官方 CLI 手册，iOS 改动立即传 iCloud Drive，Dropbox 下次打开主 App 上传。Surge 的 iCloud Drive 目录文件与文件夹超过 200 个，后台同步不可用，主 App 关闭时不能分节改其中配置。HTTP 行为另核。E_REJECTED 不重试或换入口，必要时请用户在 App 查报错、状态和目录数量。
<!-- END http-sections -->
