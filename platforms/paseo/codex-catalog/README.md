# Codex 动态模型目录适配器

一个仅监听本机回环的 Node 服务，把若干**固定**网关目录转换成本机 Codex 可读的动态模型目录。它只负责「目录发现」，不代理推理请求。

适用范围：本机运维自行配置上游与档位，Codex 通过 `model_catalog_url` 读取本服务。它不是通用网关，也不支持远程或多租户暴露。

## 为什么需要它

Codex 允许 provider 用 `model_catalog_url` 拉取模型清单，但要求条目符合它自己的模型 schema。各网关返回的形状、可用档位和模型 ID 并不一致：

- 某个网关的目录只列出对话模型，向量模型出现在另一个接口；
- 同一模型在不同网关可用的速度档位不同，不能互相继承；
- 某些模型的思考档位由模型自身决定，必须按模型声明。

本服务把这三件事显式配置化，每条路由独立，互不影响。

## 安全边界

- 只监听回环：`listen.host` 必须是 `127.0.0.1` 或 `::1`，其他值启动即拒绝；不支持远程监听。
- 只接受 `GET` 和精确匹配的已配置路径；其余请求在发出任何出站请求前就返回 401/404/405。
- 必须有调用方 `Bearer`；该令牌只转发给**该路由**配置的上游。令牌不记录、不落盘、不回显。
- 不使用调用方提供的任何目的地址、查询值或额外头。客户端带来的查询参数（如 `client_version`）不会转发。
- 所有上游调用都 `redirect: 'error'`（拒绝跟随重定向），响应体有长度上限；主 upstream、匿名 metadata、supplement 和可选原生目录共用一个请求截止时间（`totalBudgetMs`），每跳同时受自身超时和剩余预算约束，合法配置的较大单项超时也不会让请求越过总预算。
- 配置里的 URL 不得内嵌用户名或密码（`userinfo`），也不得带 `#fragment`；凭据只有调用方 `Bearer` 一个来源。
- 需要同一个 `Bearer` 的补充目录必须与主目录**同源**；匿名元数据允许跨源，因为它不带凭据。

## 配置字段

配置文件的路径由启动参数给出，因此有明确的输入边界：必须是**绝对路径**；解析软链后必须位于默认目录 `/etc/codex-catalog/`，或位于**服务的工作目录**之内（工作目录由启动器决定，不来自请求或参数；工作目录为 `/` 时它不额外放宽任何路径，默认目录照旧可用）；必须是常规文件、不超过 256 KiB，且读取时对最后一段使用 `O_NOFOLLOW`，防止检查后把文件换成软链。越界、相对路径、目录或超限都在启动时以退出码 2 拒绝。

完整样例见 [`catalog.example.json`](catalog.example.json)。样例里的 `baseCatalog` 路径只作示意，启动前要换成目标机器上真实存在的官方 `models.json`，或删掉该字段。未知字段一律在启动时拒绝（退出码 2），不会悄悄忽略，以免拼写错误看起来「生效」。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `listen.host` | 否 | 回环地址，默认 `127.0.0.1`；非回环会被拒绝 |
| `listen.port` | 否 | 默认 `18923`；`0` 表示由系统分配（仅测试用） |
| `baseCatalog` | 否 | 上游 Codex `models.json` 的路径，作为官方模板来源 |
| `limits.*` | 否 | 各超时与长度上限，见下表 |
| `routes.<path>` | 是 | 路由键就是客户端请求路径，必须精确匹配且以 `/` 开头；含 `?` 或 `#` 的路由键启动即拒绝 |
| `routes.<path>.gatewayLabel` | 是 | 出现在未知模型的描述里，例如 `Listed by the <label> gateway.` |
| `routes.<path>.upstream` | 是 | 主目录固定 URL；`https`，或指向回环 `127.0.0.1`/`[::1]` 的 `http` |
| `routes.<path>.inheritBaseTiers` | 否 | 默认 `false`：不从 `baseCatalog` 继承 `service_tiers` 等速度字段 |
| `routes.<path>.nativeCatalog.url` | 否 | 可选原生目录**完整** URL（固定带一个 `client_version` 查询值）；须与 `upstream` 同源，只按 slug 补缺思考档，见〈按路由补缺原生思考档〉 |
| `routes.<path>.nativeCatalog.timeoutMs` | 否 | 覆盖 `limits.nativeCatalogTimeoutMs` |
| `routes.<path>.modelFilter.excludeClaude` | 否 | 默认 `false`；设为 `true` 时过滤 IDs 中 Claude 家族的模型（含带命名空间前缀的 ID） |
| `routes.<path>.modelFilter.excludeEmbedding` | 否 | 默认 `false`；设为 `true` 时过滤 embedding 模型 |
| `routes.<path>.metadata.url` | 否 | 匿名公共元数据 URL，只补充数值，不增删模型 |
| `routes.<path>.metadata.timeoutMs` | 否 | 覆盖 `limits.metadataTimeoutMs` |
| `routes.<path>.supplement.url` | 否 | 补充目录**完整** URL（含固定 query）；须与 `upstream` 同源 |
| `routes.<path>.supplement.allowIds` | 是 | 允许从补充目录追加的精确 ID 白名单，非空 |
| `routes.<path>.supplement.modelDescriptions` | 否 | 为补充模型给出明确描述 |
| `routes.<path>.supplement.timeoutMs` | 否 | 覆盖 `limits.supplementTimeoutMs` |
| `routes.<path>.models.<id>.*` | 否 | 按模型覆盖，见〈模型元数据与档位〉 |

`limits` 默认值：`upstreamTimeoutMs` 4000、`metadataTimeoutMs` 1200、`supplementTimeoutMs` 2500、`nativeCatalogTimeoutMs` 2500、`totalBudgetMs` 4500、`maxBodyBytes` 524288、`maxMetadataBytes` 131072、`maxModels` 200。

Codex 用 5 秒预算刷新目录，所以主请求超时取 4 秒，`totalBudgetMs` 封顶 4.5 秒。补充与元数据请求与主请求**并行**发出，不累加延迟；超出预算即放弃该跳，主列表照常返回，metadata 缺席时按无 vendor metadata 降级。主请求自身失败时不再等待这两个可选跳。

固定 query 必须写在 `supplement.url` 里，例如 `https://gateway.example.invalid/v1/models?api_type=openai`。服务不会自己拼接 `?`；单独写 `supplement.query` 会启动失败，以免出现「URL 已带 query 再拼一次」的歧义。原生目录同理：`client_version` 只能作为 `nativeCatalog.url` 中唯一且固定的一项查询参数，调用方请求里的 `client_version` 或其他参数绝不参与拼接，也不会透传。

## 模型元数据与档位

每条路由可对单个模型覆盖以下字段：

| 字段 | 说明 |
| --- | --- |
| `description` | 模型描述 |
| `reasoningLevels` | `supported_reasoning_levels`，数组，每项 `{effort, description}` |
| `defaultReasoningLevel` | `default_reasoning_level` |
| `serviceTiers` | `service_tiers`，数组，每项 `{id, name, description}` |
| `additionalSpeedTiers` | `additional_speed_tiers`，字符串数组 |
| `defaultServiceTier` | `default_service_tier` |

`service_tiers` 每个字段在 Codex 侧都是字符串类型（`id`/`name`/`description`）；`description` 在配置里可省略，省略时归一为 `""`。从 `baseCatalog` 模板继承来的档位也做同样归一，因此响应里不会出现 `null`、缺失或非字符串的 `description`。

速度档位是**按路由、按模型**声明的，不做跨网关继承：

- 有上游证据时显式写 `serviceTiers`（例：`priority`「Fast」、`ultrafast`「Ultrafast」）；
- 没有证据就什么都不写，该路由不会因此继承别的路由的档位；
- `inheritBaseTiers` 只在希望沿用 `baseCatalog` 中同一模型的速度字段时设为 `true`。

即使档位相同，各路由也须独立声明，不能借 `inheritBaseTiers` 或共享常量跨网关复用。见[样例](catalog.example.json)两条路由的 `models`：两款 GPT 都逐路由声明 Fast/Ultrafast，`/beta/v1/models` 禁用档位继承；`deepseek-flash` 也逐路由声明思考档位和默认值。网关实际支持须另测。

`gpt-6.2-sol` 与 `gpt-6.3-astra` 的六档推理（`low/medium/high/xhigh/max/ultra`，默认 `low`）不写在样例里，而是从 `baseCatalog` 模板继承。这只在 `baseCatalog` 确实指向含这两个型号的官方 `models.json` 时成立：模板缺失时它们会退化成无推理档的最小条目，认不出既有能力。样例的 `baseCatalog` 路径只是占位，部署时须换成真实文件。

若提供 `baseCatalog`，未覆盖的字段沿用上游模板里的官方能力（例如 `context_window`、`input_modalities`）。未知模型只输出最小的结构必填项，不推断上下文窗口或提示词正文。

## 补充目录

补充请求与主请求共用调用方的 `Bearer`，因此 `supplement.url` 必须与 `upstream` 同源。只追加 `supplement.allowIds` 中精确匹配的 ID，配置见 [catalog.example.json](catalog.example.json)。

上游返回的其他 ID 一律丢弃，已在主列表中的不重复追加。补充请求的 500、解析失败、重定向、超时都只让补充项缺席，主列表与状态码不受影响；主请求自身的错误语义（401/403 透传，其余 502）保持不变。

匿名 `metadata` 与补充目录不同：它不带凭据，可跨源，只用于给主列表已有 ID 补充厂商数值。

## 按路由补缺原生思考档

某些网关的主目录只返回模型 ID，思考档要另查带版本号的**原生目录**（`models[].slug` 与 `supported_reasoning_levels`）。在路由里配置 `nativeCatalog` 即可在主请求**并行**补查，默认关闭：

- 仅在配置后发出该请求；与主目录同源、复用调用方的 `Bearer`、`redirect: 'error'`、受 `maxBodyBytes` 与共享 `totalBudgetMs` 约束；响应体或状态异常只让该跳缺席，主列表与状态码不变。
- 主列表 `data[].id` 决定原始顺序和可见范围，`supplement` 仍可按白名单追加。原生目录只能按 `slug` **精确匹配**主列表已有 ID 来补缺，不新增模型、不改变顺序、不影响 supplement 与速度档位。
- 只补缺：仅当该模型在路由配置中没有显式 `reasoningLevels`，模板也没有任何思考档时，才写入原生目录提供的 `supported_reasoning_levels`（每项 `{effort, description}`）；默认档仅在原生目录给出**合法** `default_reasoning_level`（属于该模型档位之一）且没有显式 `defaultReasoningLevel` 时才写入。缺失或非法值一律不推断、不硬编码。已有档位的模型，其档位与默认值都保持不动。
- 仅主列表中已有的 ID 会被补缺；只因 `supplement.allowIds` 追加的 ID 不会被补。
- 原生目录中不合法的 effort（白名单 `none/minimal/low/medium/high/xhigh/max/ultra/persistent`）、重复项、非对象项会被丢弃；非法 `default_reasoning_level` 被忽略。

Kimi 的 `low/medium/high/xhigh/max` 五档和默认 `max` 是上游原生目录正确返回时的实测结果，服务不按模型名推断或补写：若上游省略或写错默认档，响应中就不会出现 `default_reasoning_level`。DeepSeek Flash 继续使用路由 `models` 中逐路由声明的四档模板，不因开启原生目录而改变。GPT 能力只按确切证据（模板或路由显式声明），不跨版本猜测继承。

## 可选模型过滤

默认不过滤，保持与旧版一致。需要隐藏 Claude 或 embedding 模型时，按路由设置 `modelFilter.excludeClaude` 或 `modelFilter.excludeEmbedding`：

- 匹配 `(^|[/.:_-])claude([/.:_-]|$)` 与 `(^|[/.:_-])embeddings?([/.:_-]|$)`，同时覆盖 `vendor/claude-x`、`text-embedding-3-small` 这类带前缀的 ID；
- 过滤在 `maxModels` 截断**之前**执行，被排除的条目不会占用可见配额；主列表与 supplement 的过滤规则一致；
- 仅当过滤开关启用且主列表过滤后为空时，返回 `502 {"error":"upstream_no_codex_models"}`（fail closed，避免误配把全部模型隐藏后仍发布空目录）；过滤关闭时的空列表仍按原行为返回 200 空目录。
- 只影响目录可见性，不改变鉴权、上游请求或任何模型能力字段。

## Claude 模型同步离线预览

`claude-models-preview.mjs` 是一个独立的**只读**预览工具，不访问网络、不读取凭据、不写入任何文件。它读取操作者提供的两份本地快照（Paseo 配置片段与 Anthropic 风格 `/v1/models` 原始响应），严格校验上游响应后，计算合并后的 Claude 模型列表并输出计划 JSON。以下两个文件均为最小示例。

```json
{"providers":{"claude-cchp":{"extends":"claude","models":[{"id":"claude-example","isDefault":true}]}}}
```

```json
{"has_more":false,"data":[{"id":"claude-example"},{"id":"claude-new"}]}
```

```sh
node platforms/paseo/codex-catalog/claude-models-preview.mjs \
  --config config.snapshot.json --upstream models.snapshot.json --provider claude-cchp
```

安全约束：

- 上游响应必须显式 `has_more: false`，非空、不超过 200 行、每行结构严格；任一不满足即整体拒绝（退出码 1），旧列表不被修改；
- 只保留严格 `claude-*` ID。合并结果对每个条目只投影 `id`、`label`、`description`、`thinkingOptions`、`isDefault` 这几个字段；既有项的其他字段不会进入结果，列表按上游顺序排列，新项只生成 `id` 和 `label`，并保留原默认项（缺失时取首个 Opus，再退首个模型）。因此这里只是风险预览：若上游缺少某个已有 ID，它会出现在 `removed` 中提示可能被移除，而不是自动确认删除。
- 拒绝不完整响应、字段类型异常与提供者形状不符（非 `extends: "claude"`）；`stableModels` 不会把真实的默认项变化当成未变。
- 输入快照由操作者准备，必须是不含敏感字段的本地 JSON 文件（不得包含凭据、令牌、私有地址或完整生产配置）；工具只读取这两份本地文件并向 stdout 打印计划 JSON，不访问网络、不读取环境变量、不写任何文件。

**自动写暂缓**：自动写 daemon 配置还需要与现场核对配置漂移检测、并发写锁和崩溃恢复，当前不在本工具中提供，也不引入任何新凭据或写入示例。确认现场后可按同目录回归测试约束再评估自动化。

## 服务启动

```sh
node /opt/codex-catalog/catalog-server.mjs --config /etc/codex-catalog/catalog.json
```

也可用环境变量指定配置：`CATALOG_CONFIG=/etc/codex-catalog/catalog.json node catalog-server.mjs`。监听地址与端口来自配置，不读取命令行参数。

配置不必放在默认目录：把配置目录设为服务的**工作目录**即可，不新增环境变量。

```sh
cd /srv/codex-catalog && node /opt/codex-catalog/catalog-server.mjs --config /srv/codex-catalog/catalog.json
```

这两条边界只约束**配置文件自身**的读取位置，不影响 `baseCatalog`、上游 URL 或任何出站请求，也不放宽监听与路由。工作目录由启动器决定，不从请求或 `--config` 参数推导；`--config` 与 `CATALOG_CONFIG` 两个入口都仍然可用，且都必须写绝对路径。默认部署（配置放 `/etc/codex-catalog/`）在任意工作目录下都可用。

systemd 单元示例（本机专用，`ProtectSystem` 等按目标环境核对）：

```ini
[Unit]
Description=Codex model catalog bridge (loopback)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=codex-catalog
Group=codex-catalog
ExecStart=/usr/bin/node /opt/codex-catalog/catalog-server.mjs --config /etc/codex-catalog/catalog.json
Restart=on-failure
RestartSec=3
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=read-only
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX

[Install]
WantedBy=multi-user.target
```

服务本身不需要任何凭据变量：它转发调用方的 `Bearer`。凭据只注入到启动 Codex 的进程，按各部署既有方式提供。

## 接入 Codex

在 Codex 的 provider 配置里指向本服务某条路由：

```toml
[model_providers.example]
name = "Example"
base_url = "https://gateway.example.invalid/v1"
env_key = "EXAMPLE_GATEWAY_KEY"
wire_api = "responses"
requires_openai_auth = false
model_catalog_url = "http://127.0.0.1:18923/alpha/v1/models"
```

`env_key` 写的是**变量名**，不是密钥值。宿主按获准方式把该变量注入 Codex 进程；本服务只把该进程送来的 `Bearer` 转给对应上游。

每条路由对应一个 provider。想让不同 provider 使用不同网关/档位，就在配置里各写一条路由、各配一个 `model_catalog_url`。

## 快速自检

先确认服务在监听，再带令牌取目录（令牌从已注入的变量读取，不要写进命令或日志）：

```sh
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18923/alpha/v1/models
```

未带凭据应返回 401。带凭据时可用同样的 URL 查看返回的 `models[].slug`、`service_tiers` 与 `supported_reasoning_levels`，核对是否符合配置。

## 运维与回滚

- 改配置后重启服务（`systemctl restart`）；配置非法会直接以退出码 2 失败，不会带着错误配置运行。
- 关闭单项功能时移除对应路由的 `nativeCatalog` 或 `modelFilter`，重启目录服务，核对模型顺序和原有档位。回退软件时一并恢复旧配置，旧版会拒绝新字段。保留上版脚本与配置以便恢复。
- 本服务只读目录、不写业务数据；回滚不涉及数据迁移。

## 测试

离线回归只用 Node 标准库，全部使用合成输入与回环夹具，不需要网络或生产环境：

```sh
node --test platforms/paseo/codex-catalog/test/*.test.mjs
```

覆盖：路由与鉴权隔离（未通过鉴权的请求零出站调用）、不转发客户端查询、配置里固定的 query 原样送达且不被二次拼接、补充目录的同源/白名单/失败降级与 `maxModels` 上限、主请求错误语义、按路由区分的思考档位与速度档位、继承模板档位的字符串归一与畸形档位剔除、匿名元数据不带凭据、URL 内嵌凭据/`#fragment`/未知字段/跨源补充被拒、非回环监听被拒、日志不含令牌或上游 URL；可选原生目录的同源/固定 `client_version`/并行/预算/失败降级/只补缺（含显式空值与已有档位反例、slug 精确匹配、不推断默认值、不补 supplement-only ID、不改速度档），以及可选的 Claude/embedding 过滤与过滤后 `maxModels` 配额、空集 fail closed。这些是配置与协议层的行为测试，不证明任何真实网关的能力。

`claude-models-preview.mjs` 是独立的离线只读预览工具（见上文〈Claude 模型同步离线预览〉），其回归也在同一目录。
