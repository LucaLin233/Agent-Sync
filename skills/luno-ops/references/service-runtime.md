分支：service-runtime、remote-files-backup、ssh。读法见 luno-core 入口〈加载〉。

<a id="branch-service-runtime"></a>
<!-- BEGIN service-runtime -->
# 服务运行与排障

命令语义以目标上的 `--help`/`man` 和官方文档为准（systemctl/journalctl、PM2、Docker Compose、nginx）；这里只写本端的取证和变更纪律。

## 取证

- 先认托管方式（systemd、PM2 还是 Compose），再按症状分类取证，不混在一起试。日志用 `-n`、`--tail` 或 `--since` 限定窗口，**默认不用 `-f` 跟随**。
- Web 请求逐跳核对（应用监听 → 反代 → DNS → TLS），每跳记下结论；末端 502 不等于 `proxy_pass` 写错了，不能据此直接改配置。
- **读环境和配置只取声明的键**：只核声明的指定键是否存在和长度，不取全量再脱敏。
  - 容器或主机环境：按声明的指定键，在容器内只输出键名、长度和是否已设值，如 `docker exec <容器> sh -c 'for k in "$@"; do eval "v=\${$k}"; printf "%s len=%s state=%s\n" "$k" "${#v}" "$([ -n "$v" ] && echo set || echo unset)"; done' sh API_KEY DB_PASSWORD`
  - 普通的非凭据配置文件或 env 文件，只列键名 `awk -F= '/^[A-Za-z_][A-Za-z0-9_]*=/{print $1}' <文件>`，或只取声明的指定键的长度 `awk -F= '$1=="KEY"{print $1, length(substr($0,index($0,"=")+1))}' <文件>`（按第一个 `=` 之后的整段计长，值里含 `=` 也不会算错）。
  - **已确认不含凭据的 JSON 配置**，用目标上已有的工具（新安装另行确认）按逐个声明的字段路径投影：`jq '{port: .server.port, log_level: .logging.level}' <文件>`。
  - 凭据 env 文件不由助手解析取值，只通过配置持有方已有的投影接口核验（如 `docker compose config --quiet` 只校验可解析，`docker compose config --services` 只列服务名）；没有这类接口就停止依赖它的部分并报告缺口。
  - 不用 `env`、`printenv`，不取 `docker inspect` 的 `.Config.Env` 全量，不整文件 `cat`。

## 变更

- 配置先过校验（如 `nginx -t`）再生效；`restart` 和 `reload` 语义不同，不互相代替。凡是让改动生效的命令都算变更，按本技能〈安全与测试〉确认后执行。
- 最小改动 → 分项验证 → 通过就收口。只有验证失败或命中事先约定的回滚判据时才回滚，并限在既有授权内（要用改前备份时，先读 `references/service-runtime.md`〔分支 remote-files-backup〕 的〈备份〉）。同一路径两次取不到新证据、需要扩权或越界、证据不足时停下报告缺口；授权允许时可以换另一条有依据的路径。
- **升级或回滚前的只读预检**：升级或回滚依赖同一入口时，如有适用的只读预检，切换前在服务的实际运行身份、运行时和参数下，针对拟切换到的版本及其配置执行；预检失败记录阶段、退出状态和经源头投影可定位的诊断信息，回滚仍按既有判据。预检不可用时说明限制。

## Compose 与网络暴露

- 支持 Compose 就用 `docker compose`，不擅自迁移到 systemd（系统服务除外）。Compose 服务优先走内网：不发布端口或只绑 `127.0.0.1`（指请求发起端所在的命名空间），容器之间用服务名互通，管理端口不对外。
- **带一次性迁移服务（one-shot migrate）的 Compose 项目**：watchtower 这类单容器更新器默认只重建镜像变了的运行中容器，不会重跑已退出的一次性服务。先核实更新器能否重建已退出的迁移容器，以及它是否按项目需要保证迁移与应用的启动顺序和等待。无法保证、且项目官方允许应用进程持有迁移所需权限并自行迁移时，才可依赖应用容器先迁移再 exec 主进程（watchtower 克隆容器自身的 Entrypoint/Cmd，这种写法能覆盖自动更新）；官方要求迁移独立、应用不得持有数据库属主密码时，不得把迁移并入应用启动命令，按该项目特例处理，见 `luno-platform/references/cchp.md`〈部署与升级〉。否则保留手动 Compose 流程：`docker compose pull` → `docker compose stop <app>` → `docker compose up -d`，并用应用自带的状态命令核对 schema 版本和健康检查。
<!-- END service-runtime -->

<a id="branch-remote-files-backup"></a>
<!-- BEGIN remote-files-backup -->
# 远端文件落位与备份

## 工作目录（远端）

- **过程产物**：从本端登录的主机上，过程产物的落点和目录规则按 `luno-platform`〈运行端〉当前端〈远端工作目录〉。
- **例外**：交付件和生产文件本身放在它服务的正式路径（如 `/root/<脚本>.sh`、`/usr/local/bin/`、`/etc/**`）；备份放在 `/root/backup/`（见下节）；设备和实例已有的路径（`/root/env/`、`/root/connect-device.sh`、`/root/cchp/` 等）不动。开发中的草稿在工作目录，交付和装机的版本放正式路径。
- 历史遗留的文件和备份不追溯、不清理；用户明确要求整理时才合并，原路径保留到用户确认删除。

## 备份

- **唯一的备份根**：远端备份统一放 `/root/backup/`，顶层只允许这一个目录（不要再出现 `/root/backups`、`/root/luno-backups` 这类平行目录）；不存在就 `install -d -m 700 /root/backup`，目录 700、文件 600。
- **目录和命名**：按对象或用途分目录（如 `db/`、`config/`、`platform/`；一次性批次用 `<批次名>-<日期>/`），最多两层，优先复用已有目录。文件名 `<对象>.<用途>.<YYYYMMDD-HHMM>`（如 `db/cchp.dump.20260915-0930`）。改配置前的就地 `.bak` 临时快照也放这里，任务结束前删除，不留在配置文件旁边。
- **有限滚动**：备份前和最新一份比对，一样就不重复备份。同一对象保留最近 1 份，数据库和整机 dump 保留 2 份。淘汰旧份前，新份必须非空、大小合理，并在目标主机上按类型只读校验可恢复性：
  - dump：工具成功结束、格式可列举、全部数据可解码，并与完成时的可信校验和一致（PostgreSQL custom/directory/tar 格式可以用 `pg_restore --list`，再不带 `--dbname` 把完整恢复脚本输出到空设备）；
  - 归档：列表可解析、压缩和成员校验通过（如 `gzip -t`、`unzip -t`），并核对完成时的可信校验和；
  - 普通副本：只由备份工具核对源和备份的校验和，不展示或解析凭据文件。

  只看列表或事后自算的校验和不能单独证明可恢复；plain SQL、快照等缺少充分只读判据的，保留旧份，真正的恢复演练放在授权的隔离环境里做。校验输出和错误原文不回传，只记路径、时间、大小、校验值和状态。未通过、没执行或证据不足都不能淘汰旧份，保留并报告；只删 `/root/backup/` 下自己产生的备份。
- **容量**：普通备份不设容量阈值，不因容量另设暂停或确认；每次备份后用 `du -sb /root/backup` 统计总大小（表观字节）并在交付中报告。全量灾备写入前，另按同一获准范围核清源、目标、活跃写入的一致性和失败恢复验收，并以目标文件系统的实际可用字节对照本批峰值需求；峰值只计实际会并存的部分（计划数据、并存暂存、保护既有数据的备份、回滚副本），不自行新建额外全量副本。估不清或放不下就在现有授权内停依赖该写入并汇报现状。
- **秘密**：诊断投影和完整恢复备份按 `luno-core/references/execution.md`〔分支 safety〕〈授权与安全〉的〈秘密面〉。完整备份文件权限 600 也不代表不含秘密；不能用脱敏导出冒充可恢复的备份。
- 流程要求备份必须放在原目录才能生效的，要在对应技能里写明原因，不作为默认例外。
<!-- END remote-files-backup -->

<a id="branch-ssh"></a>
<!-- BEGIN ssh -->
# SSH 连接与非交互探测

- **命令定位**：非交互 SSH 的 `PATH` 常缺 `/usr/local/bin` 和 mise 路径；服务器本机的非登录 Shell（脚本、`sh -c`、最小环境调用）也不保证加载登录配置，所以 `command -v` 没命中不能说明没安装。当前 PATH 不命中时，按该主机已有的 shell、运行时或已知安装路径按需复查：能确认登录 shell 可用时用它，如 `bash -lc '…'`，或直接查该主机已知安装路径下的候选文件，如 mise 的 `/root/.local/share/mise/installs/node/*/bin/<命令>`。若登录 Shell 仍未命中，且已有证据指向该主机的运行时或安装路径，继续核查该运行时或候选路径。按当前主机实际证据复查后仍未找到，报「当前环境未找到」，不据此推断目标机没有安装。fish 主机上的远端命令要显式用 `sh -c` 或 `bash -lc` 包裹，不在命令位置用 `$( )`。
- **批量与串行**：同一主机、同一授权范围和阶段的只读步骤尽量合并成一次连接执行，分别捕获各步的退出码和 stderr；同一主机的写操作串行。
- **连接参数**：非交互连接显式设置 `BatchMode=yes` 和 `StrictHostKeyChecking=yes`；主机密钥未知或变更就停下，按可信来源核对指纹，不用 `no` 或 `accept-new` 绕过。自动化连接用 `-F none` 隔离本机的 SSH 配置（用前确认客户端支持），所需的主机和跳板参数在授权内显式给出；身份显式指定本次获准的私钥，并设 `IdentitiesOnly=yes`、`IdentityAgent=none`，不回退到默认私钥或 agent。
- **超时与结果**：`ConnectTimeout` 只限制建连握手，`ServerAlive*` 不能当命令截止时间；总时限按任务另设，并给清理留余量。退出码 255 或本地超时不能证明远端没执行，要结合 stderr 和实际状态判断。
<!-- END ssh -->

