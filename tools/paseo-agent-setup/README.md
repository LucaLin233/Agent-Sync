# Paseo 统一会话配置

本插件是 Paseo 现行中央部署的会话装配入口。Paseo Profile 保存角色来源：两条 LUNO 是精确单句声明 `受管会话角色：LUNO。`，四条 LENS/FORGE 是渲染出的完整形态；插件在会话启动时追加共享启动件和受管技能索引，并连接受信配置指定的 MCP 服务。LUNO 正文由共享启动件提供，启动件从 `prompt/LUNO.md` 渲染，含角色限定后的 LUNO 全文，不带私人 GLOBAL；GLOBAL 仍只在 `daemon.appendSystemPrompt`。Codex 与 Claude 继续作为 Paseo 的运行时。技能正文与 `references/` 留在 Agent-Sync，模型按索引读取原文。CLI 的技能菜单不会出现这些索引项。

## 界面设置

Paseo「设置 → 插件 → Paseo 统一会话装配」可编辑共享提示词、管理技能，并逐项启停 MCP。
保存值写入 daemon 侧设置文档，只覆盖下列字段；未保存或字段缺省时沿用 `agent-setup.json`。

| 字段 | 界面 | 约束 |
|---|---|---|
| 共享启动提示词 | 独立开关 | 默认注入到所有已登记 provider；正文默认读受信 `startupArtifact`，可在「查看或编辑共享提示词」里自定义；空白保存即恢复默认 |
| 技能索引 | 独立开关 | 单独决定是否追加技能索引，不再要求共享启动同时开启；两开时启动正文在前、索引在后 |
| MCP 服务 | 每服务一个开关 | 打开后注入到该服务在受信配置允许的全部 provider，与共享 provider 范围相互独立 |
| 无认证服务加/改/删 | 折叠表单 | 只接受 https、无 userinfo/query/fragment；无 headers/env/command/argv 字段 |
| 认证目标、变量名、header/prefix、命令、argv | 只读 | 只从受信配置读，界面不可改 |
| 认证变量值 | 不提供 | 只显示变量名与固定端点，值从 daemon 启动环境读取 |

「配置来源与范围」是展开/收起动作（不再用开关，避免被误读成生效设置），展开后显示共享与 MCP 两条
provider 范围、受管检出、技能根和每个服务的只读详情（目标、变量名、认证头、传输、注入范围）。

### 从仓库安装或切换来源

从 `main` 安装，使用固定运行 ID：

```sh
paseo plugin install github:LucaLin233/Agent-Sync:tools/paseo-agent-setup --id paseo-agent-setup --ref main
```

从本地目录切换前，保存同一 daemon 的 `agent-setup.json` 和该 ID 的设置文档，并记录原目录和启用状态。
移除本地安装会清除插件设置。用同一 ID 装好 Git 来源后恢复设置。启用 HTTP 桥接时，将 `mcp.bridgeEntry`
设为同版本受管检出中 `tools/paseo-agent-setup/bridge/mcp_http_bridge.py` 的绝对路径，再重载插件。技能导入目录
在插件源码目录外，沿用同一个 `PASEO_HOME`。

回读安装来源、提交、运行状态及设置，并核对已安装提交。Paseo 0.18.1 的默认更新检查使用仓库的 `main`。
可在插件列表更新，或显式指定目标：

```sh
paseo plugin update paseo-agent-setup --ref main
```

应用更新前核对预览提交，也可将 `main` 换成已核对的完整提交 SHA。对照目标版本确认受管检出里的桥接脚本
内容一致。若旧配置指向插件安装目录，先把桥接路径改到受管检出，避免更新替换安装目录后脚本丢失。
更新后回读提交与运行状态，并在新会话中调用一个通过桥接接入的 MCP 工具。
如需回退，移除 Git 安装，用原 ID 装回原本地目录，恢复设置与桥接路径，然后重载并回读。
分支维护见 [Paseo 发布说明](../../platforms/paseo/README.md#仓库分支与插件发布)。部署布局、角色分工、运行时原生委派禁用和更新/回滚见 [现行部署（插件模式）](../../platforms/paseo/README.md#现行部署插件模式)。

### 共享提示词查看与编辑

在「提示词正文」行点「查看与编辑」可打开编辑窗，查看本插件追加的共享正文。默认正文来自受信配置的启动件
（daemon 端按 `readStartup` 的锚点、哈希和大小校验读取），已自定义时显示自定义正文。可在多行输入框里
修改并随其它设置一起保存；留空保存或点「恢复默认」会重新读取启动件。自定义只替换本插件追加的共享段，
不改角色 Profile、`daemon.appendSystemPrompt`/GLOBAL 或其它 prompt，也不会随客户端保存把默认大段原文
固化成覆盖。读取失败时只显示错误码，不显示半段内容。

### 导入技能

「技能」列出受管技能和手动导入的技能。通过链接导入可使用公开 GitHub 技能目录、单个
`SKILL.md` 的 GitHub 页面或直链，以及 `skills.sh` 的技能详情页。目录导入会保留配套的
`references/` 和 `scripts/` 等 UTF-8 文本资源。单文件链接只导入 `SKILL.md`。在
`skills.sh` 来源无法唯一定位技能时，请使用 GitHub 技能目录链接。

技能保存到 `<PASEO_HOME>/paseo-agent-setup/skills`。导入不执行包内脚本。同名、软链、越界路径和
超过 100 个文件或 1 MiB 的目录包会被拒绝。导入与删除使用同一同名锁，导入成功后一次发布整个目录。

关闭某个已导入技能的开关并保存后，新会话索引将跳过该技能，文件保留，可以随时重新启用。
点「⋯」并确认删除可移除导入副本。受管技能没有删除入口。删除后再次导入同名技能时沿用已保存的停用状态。

设置页首次打开时用服务端 `setup-metadata` 返回的有效值（受信配置与已保存设置合并后）作表单初值，
不会从空对象起步；没有受信配置时显示空表单且不装配会话。保存用当前受控快照的 revision，
并发修改返回冲突并要求重载；连续保存以每次的保存回执为准。

### 旧设置的兼容

- 共享 provider 名单与逐服务 provider 绑定在 schema 里保留为可选字段，只用于读取旧值。
  新版界面不写这两类字段：共享缺省即全部已登记 provider，MCP 缺省即该服务在受信配置里的全部允许项。
- 旧版总开关 `mcpEnabled=false` 视为「保存时全部逐项关闭」，会压过同一份快照里的 `enabled:true`，
  不会因为在新界面打开一项就把其它旧停用服务一起复活。新版保存不写 `mcpEnabled`，以逐项布尔值为准。
- 初次安装时 host 级 `mcp.enabled=false` 仍让逐项默认全关；受信服务的 `enabled:true` 只有在
  host 级 MCP 开启时才默认生效。
- 旧版显式收窄过的 provider 绑定会原样回写，继续按原 allowlist 取交集；等于全部允许项的绑定则省略，
  重新跟随受信配置。

MCP 名会把 `-` 归一为 `_`，所以 `foo-bar` 与 `foo_bar` 是同一个名字。受信服务优先，客户端条目
归一后重名会被忽略并通过 `ignored` 回传原因（`id_conflicts_with_trusted_server` /
`server_name_conflicts`），界面在「服务端未接受的条目」里照实显示，不会覆盖已有服务。

设置 schema 是 strictObject，没有 target/tokenEnv/headers/command/args 键，所以手工 RPC 写入
同名键会被拒绝；`server/overlay.ts` 合并时也只从受信配置取这些字段。保存后新会话生效，
正在运行的会话保持原指令。若 daemon 没有自动重载设置订阅，用「重载」按钮或 Paseo 插件页 reload。

## 试用

需要 Paseo 0.18.0 或更高版本。带认证的 MCP 需要 Linux 或 macOS 和 Python 3.8+，且 daemon 和 provider 都可以从 `PATH` 找到 `python3`。

1. 参考 [配置示例](config.example.json)，在测试 daemon 的 home 下创建 `agent-setup.json`。设置实际 provider ID、受管检出、共享指令文件和桥接脚本的绝对路径。共享指令和 MCP 可各自关闭。单个服务可用 `providers` 缩小接收范围，省略则采用顶层名单；共享提示词与 MCP 的范围分别判定。
2. 需要认证时，将对应变量注入 daemon 的启动环境。配置只保存变量名、非秘密地址和启动参数。`PASEO_AGENT_SETUP_CONFIG` 可指定其他配置文件。使用默认文件时，保存配置后 reload 插件即可应用。
3. 在启用了可信插件的测试 daemon 上运行 `paseo --home <测试目录> plugin install <本目录绝对路径>`，再用 `paseo --home <测试目录> plugin ls` 确认状态。改配置后对同一 daemon 执行 `plugin reload paseo-agent-setup`。
4. 给 Codex 与 Claude 使用干净的 provider 家目录，各新建会话核对角色正文、共享指令、技能索引与 MCP 调用。处理完当前 MCP 调用再 reload 或禁用，旧 socket 会随插件关闭。插件禁用后的新会话会停止接收本插件内容。已有会话历史保留原指令。

验收先看客户端是否已按宿主（`serverId`）和插件 ID 批准该插件的客户端执行；未批准时设置页与贡献不会出现，不能据此判断插件失效。manifest 下限保持 `>=0.18.0`，不要添加 `requirements.app`：旧 daemon 的严格 schema 会拒绝这个新字段。

从与 Profile 同版本的受管检出生成一份公开共享指令，将 stdout 保存到 `startupArtifact`。共享指令或渲染代码（包括 `tools/link-install.py` 的角色启动段）更新后重新渲染：插件 Git 更新、受管检出快进或只跑 `--check` 都不代替这一步。若校验后的渲染字节与现场制品相同，可以只做验收；否则新会话会继续读取旧启动件。配置启用 `startupSha256` 时，替换制品必须在同一次写入中更新摘要，再重载同一 daemon 的本插件（`paseo plugin reload paseo-agent-setup`）并回读；插件只在初始化时读取 `agent-setup.json` 里的启动件路径和期望摘要，制品与摘要按该路径在每次会话启动时校验读取；`paseo reload` 只重读 daemon 的 `config.json`，不能代替插件重载。只换文件不同步摘要会按 `startup_sha_mismatch` 拒绝，回退时也须把制品和摘要成对恢复为旧值。完整更新、回读与回滚步骤见 [Paseo 现行部署](../../platforms/paseo/README.md#更新与回滚)。已有的 `daemon.appendSystemPrompt` 可继续承载宿主私有指令。

```sh
tmp="$(mktemp -d)" || exit 1
trap 'rm -rf -- "$tmp"' EXIT
python3 -B "$CHECKOUT/tools/link-install.py" --checkout "$CHECKOUT" \
  --render-paseo-startup-artifact > "$tmp/startup.md" || exit 1
test -s "$tmp/startup.md" || exit 1
grep -q '创建会话时可能经启动信道注入角色来源' "$tmp/startup.md" || exit 1
grep -q '仅当前会话角色为 LUNO 时适用本段。你' "$tmp/startup.md" || exit 1
# 校验通过后，再按〈更新与回滚〉成对切换制品与摘要。
```

`CHECKOUT` 是本次核实的非秘密受管检出路径。

该入口只向 stdout 输出，不直接改写现役 `startupArtifact`；`>` 直写会在渲染失败时先截断旧制品并造成摘要失配。先在独占临时目标校验渲染字节，确认后再按〈更新与回滚〉替换制品，启用 `startupSha256` 时在同一次写入更新摘要并回读。该入口复用安装器同一渲染逻辑，但采用插件布局：没有创建信道的角色声明时按 LUNO，不按首条正文的角色行选择；角色 Profile 的完整形态仍由 `--render-paseo-profile-prompts` 输出。

插件默认跳过后台会话和历史读取。后台共享上下文可通过 `shared.includeBackground` 启用。共享指令或受管核心技能不可用时，会话启动返回错误。

## 子任务同步等待

插件为显式选择加入的受管父会话提供一个服务端 Agent Tool：

| 项 | 值 |
|---|---|
| 工具名 | `paseo_wait_child` |
| 入参 | `agentId`：`create_agent` 返回的直接子会话 ID；`timeoutMs`：可选，1000–540000，默认 120000 |
| 注入条件 | provider 在受信 `providers` 名单内、交互式前台会话（非 `history`、非后台），且会话 label `paseo.child-wait=true` |

调用时用工具上下文的调用者 ID、同 daemon 的 `paseo.agents.ref()` 和官方时间线核对：

- 子会话必须有插件进程记录的官方 `agent.create.after` 创建事实，且创建时的 `parentAgentId` 等于调用者；
  没有创建事实（例如插件重载前已存在）或创建父关系不符时返回 `insufficient_evidence`，不凭当前标签授权；
- 每次读取子时间线之前都先 `refresh()` 同 daemon 权威快照并核对创建事实、同 daemon 地址与创建时点；
  关系不成立时不读子时间线；时间线响应附带的最新快照也会复核；
- 父轮与子轮都用 `turnId` 归属；父轮开始后子会话必须恰好只有一轮，多轮、截断或轮次不可见都返回 `insufficient_evidence`。

完成与失败只认官方轮次终态：`agent.turn.after` 的 `turnId`（进程内证据表，不持久化）或等待期间收到的
`turn_completed` / `turn_failed` / `turn_canceled`。`idle` 加一条 assistant 文本本身不算完成，避免把旧回复当本轮结果。

输出状态：`completed`（附 `finalText` 本轮最后一条 `assistant_message`）、`failed`、`approval_required`（附 `permissionId`）、
`timeout`、`insufficient_evidence`、`canceled_observation`、`observation_ended`。超时、工具取消、插件重载或断线只结束观察
并释放时间线订阅；子任务照常运行，通知与原任务不变，工具不重派、不代答、不取消子任务。

时间线订阅只送建立后的事件，所以订阅 `ready` 后会做一次有界补读：先查已记录的官方终态，再 `refresh()`
当前快照核对同一 `turnId` 的终态、待审批和活动轮次；只读一次，不轮询。收到 `subscription_restored`
（断线恢复，中间事件可能丢失）或时间线错误/替换时结束并释放观察。

创建事实与终态只记录 `agent.create.after` 见过的子任务，进程内有界（最多 500 条），不持久化；插件重载或
daemon 重启后，重载前创建的子会话只能返回 `insufficient_evidence`。跨 daemon 的父关系无法核验；同一 Agent
的多轮排队留待可靠关联后再支持。父轮可用 `paseo_wait_child` 之外的原通知路径继续，不因本工具改变。

## MCP 认证

无认证服务可使用 `http` 或 `stdio`。带认证的 Streamable HTTP 服务用 `bridge-http`。Paseo 为每个服务在 0700 目录中创建 Unix socket。两种 provider 收到同一个 stdio 客户端的脚本和 socket 路径。只有连接固定上游的 Python worker 接收配置指定的认证变量。变量值留在 daemon 到 worker 的环境传递及上游认证头中。遇到缺变量，跳过相应服务并在插件日志中显示变量名。

出站请求带固定 `User-Agent: Paseo-MCP-Bridge/0.3`；默认的 Python-urllib UA 会被部分服务（如 Exa）直接 403。桥接支持 POST 请求与 JSON 或单次 SSE 响应。长连接推送、GET 事件流和会话恢复暂未实现。桥接会拒绝 HTTP 重定向。部署时用目标服务的 `initialize`、`tools/list` 和实际工具调用验证兼容性。

## 验收

先在客户端按宿主（`serverId`）和插件 ID 批准本插件的客户端执行，再逐项核对下列实际场景；页面或贡献不出现时先看批准状态，再查插件状态。

- **切换 provider**：沿用同一 `agentId` 切换 provider 时，保留原 `systemPrompt`（创建时角色来源不变），切换后重跑 `agent.open.before` 启动 hook，新会话仍应带上共享启动件与技能索引。
- **受管角色**：需要换角色时新建对应角色 Profile（保留完整形态 `systemPrompt`），不要改写已运行会话的 `systemPrompt`；从新 Profile 新建会话后按启动验收核对角色声明与正文。
- **目标 provider 的共享启动件**：在该 provider 的新会话核对共享启动件正文逐字一致，技能索引在其后；两开关独立时分别核对只开其一的形态。
- **技能索引**：核对实际注入的受管技能清单与停用项，索引项能定位到受管检出中的原文。
- **MCP 与 opt-in 等待工具**：核对受信 MCP 服务按该 provider 的注入范围出现并能完成一次调用；只有 `paseo.child-wait=true` 的受管前台父会话才出现 `paseo_wait_child`，普通新会话没有该工具。
- **普通新会话**：不走任何 opt-in 标签，确认只收到共享启动件、技能索引和 MCP，不额外获得等待工具或角色切换能力。

## 验证

在隔离的 Paseo 0.18.1 上，通过真实 Codex CLI 0.172.0 和 Claude Code 2.1.332 各跑了一次会话。回环测试服务核对了角色正文、共享启动指令、技能索引、认证工具调用与返回。Claude 的工具调用经 Paseo 单次审批。两个 provider 的测试家目录都没有共享提示词或技能链接。

本地开发可运行 `npm install`、`npm run typecheck` 与 `npm test`。`test/settings.test.mjs` 覆盖
设置 schema 的拒绝面、合并优先级、只读元数据不含认证值和保存后参与下次会话装配；
`test/features.test.mjs` 覆盖四种开关组合与旧配对状态、自定义共享正文、链接导入、同名冲突、停用和删除。

## 已知限制

- 设置页只在受信配置存在时注册；没有 `agent-setup.json` 时插件保持旧的空行为，不显示设置页。
- provider 名单与服务 ID 列表来自受信配置，界面不能新增受信服务或改认证目标。
- 设置页本身是 Paseo 应用内的 React 界面，本轮只在隔离 daemon 上用真实 SDK 验证 RPC、持久化与重载；
  未在 Paseo 桌面/移动客户端里实际点开该页面截图核对布局。
- 受信服务的绑定按该服务原许可的 provider 逐项开关，可多选；不在受信许可内的 provider 不能添加。
