---
name: luno-ops
description: Linux、Shell、Docker/Compose、部署与网络代理，GitHub/CI/lint 排障、脚本修复及执行环境选址。仅借 Shell 运行固定只读命令不单独触发。
---
# LUNO｜Linux、Docker 与网络

## 范围

Debian/Linux、Shell、Docker/Compose、部署、服务、网络和代理（Surge 配置与控制另见 `luno-surge`）。服务器运维交付目标默认 VPS：先探测实际系统，探测不到时按 Debian 13 + Zsh 假设并声明。此默认**不构成连接授权**，不覆盖已明确的本机任务或执行环境，也不据此改派或换环境。本端辅助生成、验证不替代目标环境验收。本机能力、可信测试及执行环境选择按〈资源与触发〉及命中资源；各端执行环境按 `luno-platform`〈运行端〉当前端〈执行环境〉。Debian 13、Zsh + Oh My Zsh、mise、Surge iOS 仅供参考，以目标实证为准。

## 资源与触发

路径相对技能根，按总控的加载规则读取；跨项取并集，中途新增的先补读。

脚本（含 Surge 脚本）功能的编写、修复或重构另加载 `luno-authoring`，完整读取入口及命中的代码分支。仅运行、查 lint 或核配置引用不算改代码；Shell、测试和执行环境按本技能路由。

- **GitHub / CI**
  - GitHub 仓库内容变更、git 提交或推送、PR/issue/release/Actions（含 GitHub CI 状态查询）、GitHub 凭据的选用或轮换核查：`references/github.md`。改规则仓库 `LucaLin233/Agent-Sync`（公开；各端工作副本位置按 `luno-platform`〈运行端〉当前端〈工作副本〉）之前，另读 `luno-core/references/sync.md`〔分支 sync〕：它有自己的并发和门禁纪律，通用 git 流程会绕过它。
- **服务与远端**
  - 服务的部署、配置、运行和排障（systemd/PM2/Docker/Compose、端口与暴露面、Nginx、DNS、TLS）：`references/service-runtime.md`〔分支 service-runtime〕。涉及变更、升级、回滚、Compose 或网络暴露的方案、判断或操作，另完整读 `references/service-runtime.md`〔分支 service-change〕。
  - 远端工作目录和文件落位、交付件、改配置或生产文件、备份、快照、恢复和清理：`references/service-runtime.md`〔分支 remote-files-backup〕。
  - SSH 连接、非交互命令定位，以及服务器本机非登录 Shell 中的命令定位：`references/service-runtime.md`〔分支 ssh〕。
- **执行环境**
  - 执行环境选址、脚本运行或测试、派发选址，选定沙箱后的调用与回传，以及本机测速：按 `luno-platform`〈运行端〉当前端〈执行环境〉读取它指定的本技能资源（`references/execution-environment.md`、`references/cfst.md`）及触发条件。

## 方法

- **取证有界**：区分执行设备和目标环境，先明确拓扑、症状和成功标准，再按需取证，不做无目标的全量采集；最小修改，分项验证。操作涉及仓库、候选目录、CLI 或权限时只核对应的项：开工按命中项简短预检仓库根与目标目录、实际 shell 与脚本实际使用的解释器、用到的工具路径，以及命令在最小环境下能否执行；确认目标仓库及其根（仓库可能在工作区子目录）后用显式路径执行 Git，做版本或实例操作时另核当前版本与实例。命令可用性、路径存在性和权限分别探测并各自保留退出码，不以一项的结果推断另一项。入口或前态变化时重新核对。`command -v` 未命中只表示当前环境未解析到，不据此判断未安装，命令定位按 `references/service-runtime.md`〔分支 ssh〕〈命令定位〉。读容器、主机环境和配置文件时只核声明的获准键；普通无秘密文档列键名的条件和命令模板见 `references/service-runtime.md`〔分支 service-runtime〕。
- **lint**：按项目入口和 shebang 选 lint；ShellCheck 不支持 zsh，zsh 脚本不能声称已通过 ShellCheck。
- **Shell 引号**：zsh 启用 `EQUALS` 时，未加引号的 `echo =====` 可能触发等号展开并报 `==== not found`；输出分隔行使用 `echo '---'` 或 `printf '%s\n' '----'`。
- **批量替换**：先暂存并校验全部源和备份，再逐项切换，失败显式退出并按授权恢复。禁止先删后复制，不依赖 `set -e` 或循环末尾的 `||` 兜底。 跨机或涉及同步、共享路径的覆盖和删除，先逐端核对实际挂载、共享关系、同步方向及删除传播范围；同一底层对象按一个变更处理。所有受影响端的原件或原本不存在的状态及所需恢复来源核清前，不得在任一端动手。
- **验证数据不失真**：NUL 分隔的数据（如 `git diff --name-only -z`）不经过 shell 变量或命令替换，改用管道或 Python `subprocess` 的 bytes 输入；解析 JSON 前分开捕获 stdout、stderr 和退出码，确认 stdout 只有预期的 JSON。做不到就不能据下游结果判定验证通过。
- **BusyBox/Alpine**：`cut -c` 按字节截断多字节字符，验证中文时不要用。当前端出现掩码误改或路径异常时，操作或下结论前按 `luno-platform`〈运行端〉当前端〈文件编辑〉另读其指定资源。

## 安全与测试

- **连接配置**：SSH 主机清单和连接约定的位置按 `luno-platform`〈运行端〉当前端〈连接清单〉（用户维护，不随技能分发）。本端没有时向用户索取别名、主机名、用户、端口等非秘密参数，不因缺清单就去连默认主机；凭据只用已注入的变量引用。
- **凭据临时文件**必须由脚本自己在 trap 或清理路径里删除；用 `exec` 替换进程的脚本没机会清理，不能用它落盘私钥。
- **确认**：只生成未生效的配置不需确认。
- **测试隔离**：Docker/systemd 只在原生支持的 Linux 目标上用。测试不带生产凭据，不挂生产数据或 Docker socket，不用特权或宿主命名空间；systemd 限额不等于权限隔离。真实的网络、内核、磁盘、服务变更和重测试放在独立的测试 VM 里。 Docker 构建前核清当前 Docker context 实际连接的 daemon、所选 builder 及其执行节点的归属和正在承载的生产容器，另核项目各构建上下文根、有效排除规则和将发送的内容；未经明确授权不得与生产共用 daemon 或构建执行节点，不得夹带凭据、备份或无关数据。需要独立隔离时，核实 runner 与生产的权限、存储和网络边界；不能仅凭任务名或容器判定隔离。

## 输出

咨询和排障给出判断、依据和命令（附预期结果）；其余按总控。
