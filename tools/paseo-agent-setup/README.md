# Paseo 统一会话装配

本插件只负责第三方 MCP 装配。受信配置决定可接收装配的 provider、认证目标、变量名、命令与桥接脚本；设置页可启停已登记服务及管理无认证 HTTPS 服务，不能改变认证目的地或命令。角色派发与技能由 Paseo 与各 provider 的原生能力承担，本插件不再提供角色派发工具、角色准入、技能索引、技能导入或停用管理。

角色派发按 [Paseo 派发通道](../../skills/luno-platform/references/runtime-paseo.md#branch-paseo-dispatch)：总控从 `list_profiles` 选择目标角色 Profile，手工映射到 `create_agent` 的 `provider` 与 `settings`（`systemPrompt`、`modeId`、`thinkingOptionId`、`options` 对应 `features`）。技能通过 provider 原生技能目录发现（例如 Codex `$CODEX_HOME/skills` 或用户技能根、Claude `$CLAUDE_CONFIG_DIR/skills`）。[角色 Profile](../../platforms/paseo/README.md#现行部署插件模式)在创建时提供完整角色正文；私人追加仍在 `daemon.appendSystemPrompt`。

## 受信配置与安全边界

受信配置默认是 `<PASEO_HOME>/agent-setup.json`，可用 `PASEO_AGENT_SETUP_CONFIG` 指定其他非秘密文件。配置决定 provider 名单、认证服务目标、认证变量名、传输方式和桥接脚本。认证目标、变量名、header/prefix 与命令只从该文件读取；设置文档与界面无法扩大认证目的地或读取其他宿主文件。设置页另可管理无认证 HTTPS 公开服务，它不携带认证目标、变量或命令。

```json
{
  "version": 1,
  "providers": ["codex-cchp", "claude-cchp", "codex-cch", "claude-cch"],
  "mcp": {
    "enabled": true,
    "bridgeEntry": "/absolute/path/to/checkout/tools/paseo-agent-setup/bridge/mcp_http_bridge.py",
    "servers": {
      "exa": {
        "enabled": true,
        "providers": ["codex-cchp", "claude-cchp", "codex-cch", "claude-cch"],
        "transport": "bridge-http",
        "url": "https://example.invalid/mcp",
        "tokenEnv": "EXAMPLE_API_KEY"
      }
    }
  }
}
```

`bridge-http` 必须提供 `tokenEnv`，变量值只留在 daemon 启动环境和桥接 worker 指定的认证头中。`http` 明文只允许回环地址；stdio 只接受受信配置中的绝对命令路径与参数。单个服务可用 `providers` 缩小接收范围，省略则采用顶层名单。受信服务归一为同一 MCP 名且 provider 范围重叠时，加载拒绝（`server_scope_conflict`）。

旧受信配置中的 `shared`（`checkout`、`skillsRoot`、`includeSkillIndex`、`includeBackground`、`startupArtifact`、`startupSha256`）仍可被解析并忽略；插件不读取这些路径、不检查技能或共享正文。

## 界面设置

Paseo「设置 → 插件 → Paseo 统一会话装配」只管理 MCP 服务：

| 字段 | 界面 | 约束 |
|---|---|---|
| MCP 服务 | 每服务一个开关 | 只设开关；受信服务打开后注入到该服务在受信配置允许的全部 provider |
| 无认证服务加/改/删 | 折叠表单 | 只接受 https、无 userinfo/query/fragment；无 headers/env/command/argv 字段 |
| 认证目标、变量名、header/prefix、命令、argv | 只读 | 只从受信配置读，界面不可改 |
| 认证变量值 | 不提供 | 只显示变量名与固定端点，值从 daemon 启动环境读取 |

保存值写入 daemon 侧设置文档，只覆盖下列字段；未保存或字段缺省时沿用 `agent-setup.json`：

- `servers`：受信服务的逐项开关；可带旧版收窄 `providers`，新版保存沿用等于全集时省略、收窄时保留的规则。
- `providers`：旧版技能索引的总 provider 名单，已退役；兼容读取并忽略，保存与元数据不再写出。
- `publicServers`：客户端新增的无认证 HTTPS 服务；同名或归一后同名不会覆盖受信服务，被拒条目经 `ignored` 回传并在界面显示。
- `mcpEnabled`：旧版总开关，仅兼容读取；`false` 压过同一快照内的逐项 `enabled:true`，新版保存不写入，以逐项布尔值为准。

### 旧设置的兼容

`providers`（旧顶层技能索引名单）、`sharedEnabled`、`skillsEnabled`、`includeSkillIndex`、`disabledSkills`、`sharedPrompt` 在读取时接受并由 schema transform 丢弃；保存与元数据不再包含这些字段。逐服务与公开服务里旧版收窄的 `providers` 绑定保留，避免已有 MCP 范围被扩大。没有受信配置时仍注册设置页，只返回空元数据，不装配 MCP。

设置页首次打开用 `setup-metadata` 返回的有效值作初值。首次会话装配前等待已保存设置初始化；非法更新保留上一有效快照和固定诊断码；初读失败且无有效快照时，命中受信 provider 的新建会话（含后台隐藏会话）以 `settings_unavailable` 失败，历史会话与未命中 provider 的请求保持原行为。保存使用当前有效 revision，冲突要求重载；保存后只影响新会话，已运行会话保持原指令。

展开「配置来源与范围」只显示 MCP 的 provider 范围、配置边界与各服务只读详情。

## 启动注入

`agent.open.before` 在新建交互会话启动时按 provider 与有效配置（受信配置及设置保存的公开服务）注入已启用的 MCP，包含 `background=true` 的隐藏会话；保留请求原有的 `appendSystemPrompt` 与 `mcpServers`，历史会话（`purpose=history`）不注入。公开服务只接受无认证 HTTPS 地址。切换 provider 后重开时会按目标 provider 的范围重新装配 MCP。插件重载后，已打开的 agent 可能在下次发送前重开并重新装配 MCP；旧历史保留。

## MCP 认证

无认证服务可使用 `http` 或 `stdio`。带认证的 Streamable HTTP 服务用 `bridge-http`。Paseo 为每个服务在 0700 目录中创建 Unix socket。两种 provider 收到同一个 stdio 客户端的 Python 脚本和 socket 路径；只有连接固定上游的 Python worker 接收受信配置指定的认证变量，变量值留在 daemon 到 worker 的环境传递及上游认证头中。遇到缺变量时跳过相应服务并在插件日志中显示变量名，不回显值。

出站请求带固定 `User-Agent: Paseo-MCP-Bridge/0.3`；桥接支持 POST 与 JSON 或单次 SSE 响应，拒绝 HTTP 重定向。长连接推送、GET 事件流和会话恢复不在当前范围。部署时用目标服务的 `initialize`、`tools/list` 和实际工具调用验证兼容性。

## 安装与更新

从 `main` 安装，使用固定运行 ID：

```sh
paseo plugin install github:LucaLin233/Agent-Sync:tools/paseo-agent-setup --id paseo-agent-setup --ref main
```

从本地目录切换前，保存同一 daemon 的 `agent-setup.json` 和该 ID 的设置文档，记录原目录、启用状态和 `mcp.bridgeEntry`。移除本地安装会清除插件设置；用同一 ID 装好 Git 来源后恢复设置。启用 HTTP 桥接时，将 `mcp.bridgeEntry` 设为同版本受管检出中 `tools/paseo-agent-setup/bridge/mcp_http_bridge.py` 的绝对路径，再重载插件。回读安装来源、提交、运行状态及设置。

更新入口：

```sh
paseo plugin update paseo-agent-setup --ref main
```

更新前核对预览提交；对照目标版本确认受管检出里的桥接脚本内容一致，避免指向会被更新替换的脚本路径。更新后回读提交、状态与 MCP 注入，并在新会话完成一次受信 MCP 调用。回退时移除 Git 安装、用原 ID 装回原本地目录、恢复设置与桥接路径，重载并回读。分支维护见 [Paseo 发布说明](../../platforms/paseo/README.md#仓库分支与插件发布)，部署与回滚见 [现行部署（插件模式）](../../platforms/paseo/README.md#现行部署插件模式)。

## 验收与测试

先在客户端按宿主 `serverId` 与插件 ID 批准该插件的客户端执行，再核对：

- **MCP**：核对受信 MCP 按 provider 范围出现在新会话，并能完成一次调用；认证服务只报告变量名，不显示值。
- **旧设置**：带旧技能/共享字段的现有设置文档可被读取、保存后技能字段被忽略，不阻断 MCP 装配。
- **设置页**：开关、公开服务增删、保存、重载与冲突反馈可用；页面不再有技能索引或导入入口。
- **角色与技能边界**：确认新会话不含插件注入的技能索引或 `dispatch_role`，角色 Profile 与技能由 Paseo/provider 原生承担。

本地开发可用仓库 `tests/plugin-deps.py` 按锁文件准备依赖，再运行 `tests/run-tests.sh case test-paseo-agent-setup.sh`。测试覆盖配置与设置 schema、MCP 注入与旧设置兼容、认证桥接、设置页保存与真实持久化；真实持久化默认从锁定的 `@getpaseo/server` devDependency 解析 `PluginSettingsStore`，也可用 `PASEO_SERVER_SETTINGS_STORE` 指向指定版本的实现，缺失时显式跳过。

## 已知限制

- 设置页是 Paseo 应用内的 React 界面，测试用组件级夹具与真实设置存储核对保存和 hook，未在桌面/移动客户端逐项点按截图核对布局。
- 认证桥接只实现 POST JSON 与单次 SSE 响应；未覆盖长连接、GET 事件流与响应中的 GET 恢复。
- 不提供插件级角色派发、准入恢复或技能管理；这些职责由 Paseo 原生入口承担。
