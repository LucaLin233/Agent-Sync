<a id="branch-service-runtime"></a>
<!-- BEGIN service-runtime -->
## 取证与测试

服务器运维默认目标为 VPS，探测不到才声明假设 Debian 13 + Zsh，不据此连接或换环境。分清执行地与验收地。按需核仓库根、目标目录、Shell、解释器、工具路径、版本、实例和最小环境。用明确路径，分别记录可用性、存在性和权限的退出码。找不到命令按本文件〔分支 ssh〕定位。

按目标帮助及托管方式查 systemd、PM2 或 Compose，限日志时间和条数，不默认跟随。Web 按请求链定位失败的一跳，区分 DNS、TLS、反代与应用监听。只查时说明可区分原因的下一项证据，不凭 502 改配置。咨询排障给判断、依据、命令和预期。

先声明对象与字段，禁止枚举环境或先全读再过滤。
  - 容器或主机环境：只传当次获准且已声明的指定键，先核实键名都是合法变量名，在容器内只输出键名、长度和设置状态（空值也算已设置），如 `docker exec <容器> sh -c 'for k in "$@"; do (eval "n=\${#$k} state=\${$k+set}"; printf "%s len=%s state=%s\n" "$k" "$n" "${state:-unset}"); done' sh API_KEY DB_PASSWORD`
  - 仅对明确获准列出全部键名、已确认无秘密的普通键值文档，可用 `awk -F= '/^[A-Za-z_][A-Za-z0-9_]*=/{print $1}' <文件>`。不适用于环境、env 文件或只授权部分键的文档。已确认无秘密的普通键值配置只核当次获准且已声明的指定键的长度时用 `awk -F= '$1=="KEY"{print $1, length(substr($0,index($0,"=")+1))}' <文件>`（按首个 `=` 分隔）。
  - **已确认不含凭据的 JSON 配置**，用目标上已有的工具（新安装另行确认）按逐个声明的字段路径投影：`jq '{port: .server.port, log_level: .logging.level}' <文件>`。
  - 凭据 env 文件不由助手解析取值，只通过配置持有方已有的投影接口核验（如 `docker compose config --quiet` 只校验可解析，`docker compose config --services` 只列服务名）；没有这类接口就停止依赖它的部分并报告缺口。

按项目及 shebang 选 lint，ShellCheck 不支持 zsh。zsh 下引号包住等号分隔行。多字节文本避免 BusyBox cut -c，NUL 数据走管道或 bytes，禁经 shell 变量或命令替换。JSON 分收退出码、stderr 与纯净 stdout 再解析。掩码误改或路径异常先从 `luca-agent` 入口读当前端文件编辑规则。

Docker/systemd 限原生支持的 Linux。测试不得带生产凭据、挂生产数据或 Docker socket、用特权或宿主命名空间。真实网络、内核、磁盘、服务变更测试及重测试用独立测试 VM。核 runner 与生产的权限、存储和网络隔离，容器名和 systemd 限额不能证明隔离。构建前查 Docker context 的 daemon、builder、执行节点归属和在跑的生产容器，未经明确授权不与生产共享 daemon 或节点。逐项目核上下文根、有效排除规则和发送内容，排除凭据、备份与无关数据。
<!-- END service-runtime -->

<a id="branch-service-change"></a>
<!-- BEGIN service-change -->
先完整读 `references/service-runtime.md`〔分支 service-runtime〕。

## 变更

生成未生效配置无需另确认。生效算变更，先校验配置，区分 reload 与 restart。升级和回滚前用服务实际身份、运行时和参数对目标版本与配置做适用的只读预检，失败记阶段、退出状态和安全诊断，缺入口报限制。分项验证，仅失败或命中约定判据且获准时回滚，使用备份先读本文件〔分支 remote-files-backup〕。

按目标平台核远端镜像清单及摘要、默认用户、实际身份和配置兼容性，缺证或不兼容保留现服务。生产变更逐机记自动更新器状态、覆盖范围、容器 ID 和镜像摘要。窗口与授权允许可暂停相关更新器，退出含故障时恢复原状态。否则写前复核 ID 和摘要，漂移先停并重核。

支持 Compose 时用 docker compose，系统服务外不擅迁 systemd。容器间用服务名，管理端口不外露，优先不发布或只绑请求方命名空间内的 127.0.0.1。

一次性迁移先核更新器能否重建已退出的服务、保证顺序和等待。做不到且官方允许应用持权迁移，才考虑先迁移再 exec 主进程。必须独立迁移时禁止把属主密码交给应用，CCHP 按 `references/cchp.md`〔分支 cchp-common〕及〈部署与升级〉。否则手动依次 docker compose pull、`docker compose stop <app>`、up -d，另查 schema 版本与健康。
<!-- END service-change -->

<a id="branch-remote-files-backup"></a>
<!-- BEGIN remote-files-backup -->
## 远端工作目录

从 `luca-agent` 入口核当前端远端工作目录。草稿与过程件留工作目录，交付和生产文件放正式路径，不改既有实例布局。遗留文件和备份只按明示要求整理，原路径保留到确认删除。

批量替换先暂存并验证全部源与备份，逐项切换，失败显式退出并按授权恢复，禁止先删后复制或仅靠 set -e、循环末尾兜底。跨机、共享或同步路径先逐端核挂载、同步方向和删除传播，同一底层对象只改一次。全部原件或原本不存在的状态和恢复来源核清前不动手。

## 备份

远端唯一根 `/root/backup/`，目录 700、文件 600。按用途分至多两层，复用已有目录，命名 `<对象>.<用途>.<YYYYMMDD-HHMM>`。临时 .bak 也放这里，结束前按授权清理。原地备份例外须有领域规则说明必要性。

先比最新一份，相同不重复。普通留最近一份，数据库与整机 dump 留两份。仅按授权淘汰根下自己产生的备份。新份必须非空、大小合理，在目标机只读验证。

- dump 须工具成功、可列举、全量可解码并匹配完成时可信校验和。PostgreSQL custom/directory/tar 可先 pg_restore --list，再不带 --dbname 将完整恢复脚本导向空设备。
- 归档核列表、压缩、成员和完成时可信校验和。跨机覆盖或删除依赖恢复集合时，首次变更前逐机按类型验备份，归档另核预期成员集，缺件或不符就停。
- 普通副本仅由备份工具比源与副本校验和。禁止展示或解析凭据文件。完整归档按 `luca-core` 入口安全分支，脱敏导出不能恢复秘密。只记非秘密路径、时间、大小、校验值和状态，不回传校验输出和错误原文。

只有列表、事后摘要或证据不足（含 plain SQL、快照）均留旧份并报告，恢复演练限获准隔离环境。备份后报告 `du -sb /root/backup` 表观字节，普通备份无额外容量门槛。全量灾备写前核源、目标、活跃写入一致性与失败恢复验收。比较目标可用字节和实际并存数据、暂存、保护备份及回滚副本的峰值，不另造全量副本，估不清或不足就停。
<!-- END remote-files-backup -->

<a id="branch-ssh"></a>
<!-- BEGIN ssh -->
## SSH 与命令定位

从 `luca-agent` 入口核当前端连接清单，缺项只问非秘密连接参数。非交互设 BatchMode=yes、StrictHostKeyChecking=yes，主机密钥未知或变化先停并从可信来源核指纹。自动化先核支持 `-F none` 并用它隔离配置，显式给获准主机、跳板和私钥，设 IdentitiesOnly=yes、IdentityAgent=none，禁止默认私钥或 agent 回退。临时私钥由创建脚本 trap 清理，不用 exec 替换该进程。

同主机同阶段同授权只读尽量合并连接，分收退出码和 stderr，写入串行。ConnectTimeout 只管握手，另设总限和清理余量，ServerAlive 不作截止。255 或本地超时先核远端实况。

非登录或非交互 PATH 可缺 /usr/local/bin 和 mise。command -v 未命中时按现场证据查可用登录 Shell、运行时及已知安装路径，仍失败只报当前环境未找到。fish 远端命令显式包 sh -c 或 bash -lc，不在命令位置用 $( )。
<!-- END ssh -->
