# Paseo 工具箱（a-paseo-tools）

一个 Paseo 插件，含原先三个独立插件的能力：**中文标题**、**工作区用量**、**宿主机资源**。合并的原因是按 commit 检测会让三个插件一起跟更；现在只有一个 manifest、一份依赖、一个设置页，三项各有 host 级总开关，关闭即停止该项的后台工作与界面入口。

运行 ID（manifest `id`）为 `a-paseo-tools`。源码目录名是 `tools/paseo-tools`，与运行 ID 不同，安装时以 `--id` 固定。

## 分支与发布状态

- 工具箱的源码和安装版本都从 `main` 取用。改动经验证后通过 PR 合入 `main`；需要固定版本时，将安装示例中的 `REF` 设为已核对的完整提交 SHA。
- 三个旧目录（`tools/paseo-chinese-titles`、`tools/paseo-workspace-metrics`、`tools/paseo-daemon-monitor`）已退役。回退与恢复可从基线提交 [`cb7acf6`](https://github.com/LucaLin233/Agent-Sync/tree/cb7acf68b3add612da7409ba70ecc6e35bb5044e/tools) 读取对应源码。已按旧 ID 安装的实例按下文迁移。

## 安装与更新

安装、更新、重载都会写入目标 daemon，视为需要单独确认的操作；先确认目标 daemon、运行 ID 和本次写授权。

首次从 `main` 安装：

```sh
paseo plugin install github:LucaLin233/Agent-Sync:tools/paseo-tools --id a-paseo-tools --ref main
```

要钉住某一个已核对的版本，把分支换成完整提交 SHA：

```sh
REF=${REF:?填已核对的已合并完整 SHA}
paseo plugin install github:LucaLin233/Agent-Sync:tools/paseo-tools --id a-paseo-tools --ref "$REF"
```

更新到选定提交（Paseo 0.17.5 支持 `update --ref`，其他版本以 `paseo plugin update --help` 为准）：

```sh
paseo plugin update "$PLUGIN_ID" --ref "$REF"
```

本地开发：在插件目录内执行 `npm install --ignore-scripts`、`npm run typecheck`、`npm test`，再用
`paseo plugin install "$PWD" --id a-paseo-tools` 与 `paseo plugin reload a-paseo-tools`。源码修改只在本地目录生效，不要改 Git/npm/registry 安装的管理目录。

验证：`paseo plugin ls` 中该 ID 应为 `running`；Git 安装或更新后核已安装修订等于选定提交。回读只取运行 ID、来源、已安装修订和运行状态，不转储完整记录或错误原文。

切换与回滚：回到旧插件时，**先停用 `a-paseo-tools`**（至少停用其中的中文标题），再启用旧插件；旧安装从未移除的直接 `paseo plugin enable <旧ID>`。已移除旧安装的，按原 ID 从仍含该源码的基线提交重装，例如：

```sh
OLD=cb7acf68b3add612da7409ba70ecc6e35bb5044e   # 旧三插件仍在的基线提交，按实际核对结果替换
paseo plugin install github:LucaLin233/Agent-Sync:tools/paseo-chinese-titles --id paseo-chinese-titles --ref "$OLD"
```

工作区用量与宿主机资源同理，把路径与 `--id` 换成 `tools/paseo-workspace-metrics` / `tools/paseo-daemon-monitor` 及其旧 ID。两个插件同时启用中文标题会双写同一个标题，不要并行运行。

### 从旧的三插件迁移

Paseo 的插件设置按**插件 ID** 分目录存放（`plugin-settings/<插件ID>/<设置ID>.json`），所以旧插件保存的设置不会自动被新插件读到；新插件从默认值开始，需要重新填写：

1. 记录旧安装的实际运行 ID、启用状态和各项设置，再停用要迁移的旧插件。迁移中文标题期间暂停新建项目、工作区和会话，以及新的会话轮次。
2. 安装 `a-paseo-tools`。三项总开关缺省全开；把不打算使用的模块关掉，并填回旧设置。工作区用量先恢复旧的累计开关、workspace 范围和数据根。中文标题的模型列表如需在开启后加载，在恢复日常使用前填回并核对。
3. 中文标题的插件数据在 `$HOME/.paseo/plugin-data/paseo-chinese-titles/daemons/<哈希>/state.json`（`plugin-data` 与 `plugin-settings` 是两个目录）。新插件沿用同一路径与同一哈希命名空间，只要 daemon 的 `PASEO_HOME` 字符串不变，已生成的中文标题和已消耗的重试次数都保留，不需要迁移。改 `PASEO_HOME` 写法会改变命名空间，那时按旧中文标题插件 README（[基线版本](https://github.com/LucaLin233/Agent-Sync/blob/cb7acf68b3add612da7409ba70ecc6e35bb5044e/tools/paseo-chinese-titles/README.md)）的步骤手工复制。
4. 回滚期间保留停用的旧安装及其设置。Paseo 移除插件时会删除该安装的设置；确认不再使用原安装回滚后再移除。

## 设置页

设置 → 插件 → Paseo 工具箱，一页三段：

| 段 | 总开关 | 其余设置 |
| --- | --- | --- |
| 自动命名 | 启用中文标题 | 新项目侧栏名称、新工作区标题、新会话标题；Provider / Model / Thinking 档位 |
| 工作区用量 | 启用工作区用量 | 累计统计、高级设置（限定 workspace 名单、Codex home、Claude home） |
| 宿主机资源 | 启用宿主机资源 | 采样间隔（2/5/10 秒）、在底栏显示网速 |

中文标题的设置页只列出总开关、三项自动命名开关以及 Provider / Model / Thinking 档位；名称长度（`projectMaxChars`、`titleMaxChars`）和 paseo CLI 路径（`paseoBin`）仍是可保存的设置键，只通过设置文档的高级键配置，不在设置页显示。

所有值都保存在所选 daemon 的 host 作用域（`scope: "host"`），只影响这一份安装；连接同一 daemon 的所有客户端看到同一组值，多 daemon 各自独立生效。

## 开关行为

- **客户端**：bundle 入口订阅 daemon 推送的三项开关状态，按需 `start`/`stop` 各模块。关闭即移除该模块的面板、命令中心项、斜杠命令、输入框按钮、标题按钮或侧栏底栏行，并清掉它的定时器与订阅。
- **服务端**：daemon 只在插件启动时记录 hook、RPC 与方法名，因此入口一次性注册所有钩子与 RPC，每个处理函数先看本模块的开关；关闭时直接返回「已关闭」形状，不读任何 Codex/Claude 数据根、不采样、不再注册新的钩子。中文标题关闭时销毁引擎实例，取消对账定时器与在跑的重命名任务，await 之后不再写标题；重新打开构建新的引擎实例，不会重复注册钩子。
- 关闭不清除数据：已有中文标题、用量设置与历史都在原位置。重新打开从零开始采样，不伪造历史。
- 新装缺省全开：三项总开关、自动会话命名与累计统计（累计覆盖本机全部 workspace）都默认开启；显式保存过 `false` 的保持关闭，旧设置文件中可识别的关闭形态也保持关闭。

## 功能与数据口径

中文标题：为新登记项目生成一次中文侧栏名称，为工作区/新会话在首个真实任务时生成一次中文标题；只写显示覆盖，不改目录、仓库或分支。项目写 `customName`，工作区与会话写 `title`。工作区面板可按次重新生成，Provider/Model/Thinking 只列 daemon 上已就绪、已启用且有可选模型的 provider；留空时按 daemon 的 provider 顺序自动选择。

工作区用量：面板汇总当前工作区会话的 Token 用量、缓存命中率、首个可见回复耗时与整轮输出速率；输入框显示累计缓存率按钮，命令中心与 `/metrics` 打开面板。累计统计默认开启并覆盖本机全部 workspace，可在高级设置限定名单；它只汇总各会话当前 provider 的会话数据，切换 provider 前的历史段不计入：面板卡片标为「当前 provider 会话用量」，输入框按钮提示为「当前 provider 会话缓存」。Paseo 0.19.0 在切换 provider 时保留同一 agent ID、createdAt 和原 `systemPrompt`，旧段句柄只存在服务端 `previousSessions`；公开快照只暴露当前 `persistence`（含 `nativeHandle`），不提供历史各段的 provider、句柄和时间，因此插件不读 daemon 私有状态，也不把旧段拼入合计。关闭累计统计后服务端不访问任何累计数据。

宿主机资源：侧栏底部一行显示 daemon 所在主机的 CPU、内存、硬盘与网速，点击看采样详情。栏内用可见标签「CPU / 内存 / 硬盘」加百分比与短进度条；窄宽度先收进度条、再收标签，百分比始终保留，网速只在标签和进度条都放得下时出现。详情弹窗的硬盘卡仍用「系统盘」等明确术语。数据来自 daemon 本机的 `/proc`、`os` 与 `statfs`，不外传主机地址；无客户端请求约 30 秒后停止采样。

### 字体

工具箱自绘界面（设置页、用量面板、标题面板、宿主资源侧栏与详情）使用本地字体栈，只作用于本插件自绘文本，不覆盖宿主或其他插件；由宿主绘制的输入框旁用量胶囊文字（如 `button.label`）沿用宿主字体，插件只改自绘文本。英文字母限定为 `U+002D,U+002F,U+0041-005A,U+0061-007A`（数字不在此范围），JetBrains Mono 变量 woff2 以 base64 内嵌于 `client/fonts/jetbrains-mono-data.ts`（不再保留独立 `.woff2` 文件），完整 SIL OFL 1.1 见 `client/fonts/JETBRAINS-MONO-OFL.txt`；`@font-face` 与文本栈统一使用本插件私有家族名 `PaseoAgentToolsLatin`，不占用公开的 `JetBrains Mono` 家族名。中文回退到系统 `Microsoft YaHei`（不随包分发，缺失回退 Segoe UI / PingFang SC / 系统无衬线）；独立数字走无衬线字体，Web 通过默认 `fontVariant: ["tabular-nums"]` 呈等宽数字，调用方传入样式可覆盖。Web 仅在客户端入口挂载与卸载本插件自有的 `@font-face` 样式表（不注入远程链接、不改宿主全局字体）；原生端不使用该字体栈，样式原样透传并沿用系统字体。`client/web.ts` 原有的 Chat Polish 胶囊样式匹配保持不变。

## 兼容与自验

- 目标与类型检查：Paseo **0.23.0**（`@getpaseo/client`、`@getpaseo/plugin`、`@getpaseo/protocol` 均为 0.23.0，`zod` 4.6.7），已在本地通过 `npm run typecheck` 与 `npm test`。运行下限仍由 manifest 保持 `>=0.17.3`；已在官方 0.17.3 与 0.22.4 daemon 上做真实入口回归（三项都用 `registerSettings`、`addHook`、`defineSubscription` 与原生设置组件），0.23.0 真实 daemon 入口回归尚未做。0.23.0 起，受保护宿主上的插件 RPC 与订阅默认需要 `daemon.manage` 权限；插件前端代码变更后需在设备上重新批准。
- 插件按 client / server / shared 分目录打包：`client/**`、`server/**`、`shared/**`，入口是 `index.client.tsx` 与 `index.server.ts`。
- 客户端验收：先在目标宿主批准该插件的客户端执行（客户端按宿主 `serverId` 与插件 ID 记录批准），再核对设置页、工作区面板、命令中心项、斜杠命令和输入框按钮等贡献是否出现。宿主或插件未批准时页面与贡献不出现，不算插件故障。
- 无项目工作区限制：0.23.0 中，同一无项目工作区及会话在官方 `createHostClient` 默认连接配置下，`workspaces.ref` 与 `agents.ref` 的 `refresh()` 均返回空；连接配置包含 `capabilities: {projectless_workspaces:true}` 后两者均可读到（`projectId === null`）。官方服务端 `plugins/plugin-process.js` 固定使用不含该声明的 `SDK_CLIENT_CAPABILITIES`，而工具箱标题列表与累计用量依赖 `refresh()`，因此实测该无项目工作区列表为空、指定会话显示 unavailable。插件不绕过权限、不直连或修改主程序，也不扩大数据访问范围。
- 后台对账与调用方作用域：Paseo 0.23.0 的 RPC handler 收到调用方作用域 `context.paseo`，handler 返回即销毁；因此中文标题区分两条链：
  - **自动对账与 CLI 基线**：20 秒对账定时器与 CLI 基线属于插件后台任务，使用长期 `server.paseo`（插件服务账号），不依赖某一次客户端调用；`reconcile` RPC 在当次请求内直接使用当次调用方的 `context.paseo`，不借用 `server.paseo`。
  - **手动标题面板**：`chinese-titles.caller` 订阅在面板挂载期间保持一个调用方作用域的 `context.paseo`（`PluginSubscriptionContext`，含服务端取消信号 `signal`），面板关闭、断开或插件停止时由 daemon 释放并销毁。`regenerate-start` 注册的后台任务必须使用订阅租约；缺失时在注册前返回 `caller_unavailable`，客户端做有界重连。后台启动的有效权限受当前 RPC 的调用者权限、订阅租约权限上限和实时账户权限三者交集约束；结果查询（`jobId`/`workspaceId`）与显式 `apply-preview` 直接使用当次 RPC 的调用方客户端和权限，不再退到 `server.paseo` 或旧租约。生成前按当前有效权限检查 `daemon.read`、`workspace.read`、`workspace.write`、`workspace.manage`，六项既有 RPC 与订阅契约均要求 `daemon.manage`；0.23.0 权限数组为 OR，`access.status` 是账户权限而会话上限在 handler 的 `account.permissions` 中，两者取交集，`hub.execute` 不替代 `workspace.*`。并实时确认目标工作区/会话在当前 scope 内；生成中每次写前、状态交付前再次核验当前权限与目标可见性。状态按 `jobId` 或 `workspaceId` 重挂载时均绑定调用者（account + client session）与目标；撤权、换调用者、换客户端会话或范围外目标一律不交付（`unknown` 或 `permission_denied`）。`regenerate-start` 与 `apply-preview` 都在入口固定当前引擎实例，权限与目标读取完成后若模块已关闭或重启则返回 `disabled`，不向新实例注册任务或写入；四处写前授权检查后再次核取消与剩余预算；读取异常为 `read_failed`，空工作区/会话为 `workspace_not_found`/`session_not_found`（`apply-preview` 保留旧形状 `skipped`/`not_found`/`session_not_found`），拒绝访问为 `permission_denied`；权限复核读失败与普通读失败都保持 `read_failed` 并在双目标中保留已写入标志返回 `partial`，不把非权限读取失败误报为无权或目标缺失，均不携带原始错误文本；时间线读取拒绝沿真实入口报 `permission_denied`，不吞成空会话或部分成功。旧宿主没有作用域内 `agent.update` 时不得改用 CLI 的 daemon owner 凭据代写。缺少必要权限、范围受限或运行中被撤权都不会改用高权限账号绕过。旧宿主无 `access.status` 时回退到 handler 的 account 快照；旧客户端在 `regeneration-status`/`apply-preview` 无订阅租约时使用当次 RPC 的调用方客户端；`regenerate-start` 的后台任务始终需要有效订阅租约。模块 stop/start 保留仍存活的订阅租约并重绑定到新引擎，旧引擎保持取消；订阅释放立即通过租约 `isActive` 使在途任务失效，时间线读取或模型等待期间断开都不会再启动模型或写迟到标题。面板的重连计数与订阅输入分离：服务端在 ready 事件中回传输入 attempt，客户端只认与当前订阅代次匹配的 ready（旧 live 状态或旧代次事件不能清零失败计数），成功重连后刷新此前失败的会话列表；成功（live）只清空失败计数与耗尽标记，不改动订阅标识，成功不会触发再次订阅；连续失败达到上限后进入明确失败态并停止自动重连，仅在用户显式点击“重新连接当前账户”后重新订阅。
- 标题列表与基线分页：插件通过 SDK 的 `page: {limit: 200, cursor}` 读取全部工作区（保持原工作区过滤，不传 `includeBackground`）和全部会话（`includeBackground: true`）；`hasMore` 为 true 却缺少/重复游标，或 50 页后仍未结束，按读取失败处理，不会把部分列表标记为基线。`paseo` CLI 的 JSON 输出按原始字节累积并在完整读取后统一解码，8 MiB 上限（超限报 `too_large`），大列表不会在 16 KiB 处截断或切坏 UTF-8。
- manifest 下限保持 `>=0.17.3`；不要添加 `requirements.app`，旧 daemon 的严格 schema 会拒绝这个新字段。

```sh
npm install --ignore-scripts
npm run typecheck
npm test
```

测试是原三个插件的单元测试（平移路径后运行），外加开关生命周期与中文标题回归：关闭/重启时悬停的工作区读取与会话读取不注册到新实例、不启动模型、不写迟到标题（含 `regenerate-start` 入口的 `workspace.refresh`/`agent.refresh` 悬停）；普通单会话、首会话已归档选第二个会话、三种范围预览均不写标题、显式应用、调用方订阅租约与 `server.paseo` 隔离、缺权限/范围限制/运行中撤权、按 `jobId` 与 `workspaceId` 重挂载的状态绑定、空对象、读异常、拒绝访问分开且不泄露范围外文本（含 `regenerate-start` 入口及客户端固定文案）。未在真实客户端做按钮级黑盒验收，也未操作现役 daemon 数据。
