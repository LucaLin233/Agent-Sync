<a id="branch-execution-environment"></a>
<!-- BEGIN execution-environment -->
## Minis 执行选址

历史测量仅用于识别待核风险，不证明当前能力。从 `luca-agent` 入口读当前端执行环境，分别核实际 Shell 的位置、系统、libc、架构、文件视图和网络路径。不预设 iSH，不借裸宿主。候选仅限获准的本机与通过已配置 MCP 核实可用的 OnlyBoxes。依次判断。

1. **准入**。2026-10-18 取证 0.14.1 时，容器 UID 0、Docker 默认能力且无磁盘配额，可填满宿主根分区。worker 持 Docker socket 可达宿主 root，host 网络可达宿主回环，风险未解除。沙箱只接来源版本可追溯、入口与依赖已核的任务，生成代码同审。禁止未审动态下载执行、秘密、生产凭据和数据。默认不访问宿主与私网，公网限必需目标，禁止扫描、洪泛和代理转发。不可信代码本机仅静态只读，执行须另有独立隔离环境。
2. **归属**。编译构建、转码、x86_64 wheel、glibc 行为及按输入输出、耗时和资源判断的大批统计、解析、转换优先沙箱。本机源文件批处理、可续长任务或公共 HTTP 抓取确需远算时，本机取数编排落盘，分段计算回传。小处理、App 文件与能力、记忆、已有浏览器、规则仓库测试（TMPDIR 避开共享目录）、敏感任务和获准的主机私网核对留本机，真实服务器操作走获准 SSH。特定系统、libc 或架构硬要求、生产同构验收和无法完整校验的大产物不迁移。禁止 computerUse 和 CU:<worker_id>，worker-sys 可直接在宿主执行，工具可见性不能证明隔离或授权。
3. **资源**。派前实测当前版本和镜像的 vCPU、内存、pids、磁盘和回传界限。核任务时长、磁盘、日志、解压、缓存及并发上界。换版换镜像重核，不沿用历史值或外推。缺界、超限或会压满宿主就不派，不压测或完整试跑探上限。
4. **完整性**。先确认可核长度、序号、哈希与解码。缺块、截断或校验失败不交付。协议或工具报错、执行状态不明或 lease 到期视作结果未知，禁止盲重试或跨协议重跑。
5. **成本**。只在合格候选间比较传输、启动、计算和回传校验总成本。未知明示，不为估算先跑整单。
6. **失败**。任一端能力、路径或结果缺证，报缺口，限于可证部分或暂停，不静默换端。

选定沙箱后完整读 `references/execution-environment.md`〔分支 onlyboxes〕。
<!-- END execution-environment -->

<a id="branch-onlyboxes"></a>
<!-- BEGIN onlyboxes -->
## OnlyBoxes 调用

先完整读 `references/execution-environment.md`〔分支 execution-environment〕。核 [MCP](https://onlybox.es/en/docs/mcp-tools/) 和实际 tools/list 定义，不猜工具、参数或端点。隐藏工具仍可能可调。认证仅由配置连接引用 ONLYBOXES_API_KEY，不交给沙箱代码。

MCP 依次核协议、isError、exit_code、stderr 和截断。协议与工具无错、退出 0 且产物完整才成功。失败回传非秘密错误。2026-11-05 Minis 1.16 (21) 合成样本中，terminalExec 同 session_id 保留文件和 cwd，export 不跨调用，仍用绝对路径并当次设变量。pythonExec 异常退出 1，traceback 在 stderr，不能用 REST 状态代判。readImage 的 base64 先解码核 MIME、长度或哈希再本机看图。新会话、截断、超时、lease 与并发现状另核。

长任务追踪恢复且明确获准才用 [REST Task](https://onlybox.es/en/docs/console-api/)。2026-11-01 未知版本实测 mode=async 返回 task_id 和同源 status_url。每个新 Task 用唯一 request_id，同认证限时限总预算查询。502/504 或查询失败有 ID 先查，无 ID 或无终态按未知处理，不依赖幂等重投。须 status=succeeded、exit_code=0、核 result.output、result.stderr 和产物。关闭或 404 无法证明容器回收。

依赖须核来源、版本、行为、安装边界及实例能力，不能只信 PEP 723 文档。保留退出码和安全错误，用同一解释器验证导入。分块记序号、总长和整件 SHA-256，逐块与整件都通过才落盘。
<!-- END onlyboxes -->
