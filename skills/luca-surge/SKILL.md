---
name: luca-surge
description: Surge 配置、模块、脚本、网络诊断、Controller 与 HTTP API。默认 iOS。离线编辑不连接实例，实际控制另核目标与授权。
---
# Surge

## 1. 路由

先完整加载 `luca-core`。默认 iOS。本项目非官方，Surge 名称与官方资料归 Surge Networks。命令与插件资料为重组的中文接口事实摘要，无原文摘录，来源范围见 `references/SOURCE.md`。

不得编造节点、策略、证书、订阅或控制结果。保留用户顺序、注释、策略名和资源 URL。仅用户指定、有 Mac 专属证据或跨平台需要时才用 Mac 规则，不将 Gateway、系统代理、增强模式或 Mac 文件路径套用到 iOS。共享配置用 #!IOS-ONLY、#!MACOS-ONLY、#!TVOS-ONLY 隔离。版本或语义敏感时读 `references/official-sources.md`，缺证停该项。

纯文档和本桥离线帮助不连接实例，不跑 `version`。仅改给定配置走 §4 的离线核对，交付文本和静态验证范围，不取认证、不上传、不触发 reload。在线方案判断先核规则，不凭方案请求试连。在线观测和变更分别核实例与授权。本桥本地帮助先按 §5 读命令参考和输出安全，只用〈调用与证据〉的纯帮助形式。判断在线操作方案、观测或变更（CLI、HTTP API 或脚本）之前，完整读 `references/command-reference.md`〔分支 platform-compatibility〕，以该分支为门槛，未知或不满足不执行。

## 2. 引擎状态预检

依赖 Surge 联网、代理、DNS、脚本或 API 时，先完整读 `references/command-reference.md`〔分支 engine-check〕并预检。认证失败停试。先只读、最小改动、立即复验。

## 3. 安全与平台边界

- 从 `luca-agent` 入口核当前端控制目标与秘密注入。外部实例必须明确指定并授权，不凭环境变量换主机。认证只用当次获准且已注入的 SURGE_API_KEY，--password-stdin 仅由可信进程传同一值。缺失只给设置入口，不交互补取。不读凭据文件，秘密禁止进入 argv、磁盘、输出和日志。
- 节点、订阅、正文、日志和 Profile 只按需安全投影，不进支持包。开启 MITM、Rewrite、脚本、抓包或远程控制先说明影响，hostname 不默认用 *。本桥 --check 会上传官方服务，先告知并核上传授权，禁止自动上传活动配置。
- stop、restart-engine、切换或更新 profile、批量断连、改变模式或策略（含 policy-avoid）即使整批已批准也须再次单独确认。stop 还须明确要求。开关 HTTP capture（feature set capture 或 set Replica）会断开全部连接，按批量断连处理。
- reload 通常差量，可能转完整重启。直接或间接触发前核改动与实例版本，不能排除完整重启时，整批获批仍须就断连接、清缓存和临时规则再次单独确认。restart-engine 总是完整重启。
- 探测会产生真实流量或负载，按需限时。临时规则立即优先于 Profile，引擎停止失效。只移除本次新增项，禁止默认 flush 或猜索引。

## 4. 配置

配置核对、设计、修改、验证或模块推送前，完整读 `references/command-reference.md`〔分支 profile-config〕。分节读取、编辑、恢复或相关方案判断之前，完整读 `references/http-api.md`〔分支 http-sections〕及其共同前置，整节替换会校验并 reload，须再次单独确认。脚本编写、修复、审查或运维另加载 `luca-work`。

## 5. CLI

本桥为 scripts/surge_cli.py。涉及传输、认证或 --check 先完整读 `references/command-reference.md`〔分支 controller-cli〕。使用本包的 CLI、HTTP API 或 policy-descriptor 助手，或判读、整理、分享其输出前，完整读 同文件〔分支 output-safety〕。优先 --raw，输出已由客户端脱敏。

判断命令方案、选择命令、查语法、key-path 或响应字段时，先完整读 `references/command-reference.md`〔分支 command-reference〕，再按目录完整读命中分支。路由、DNS、临时规则及清理、多帧、性能、Tailscale 或 WireGuard 读 同文件〔分支 diagnostics〕。CoreDevice/RSD、RemotePairing 或同机回环另读 同文件〔分支 diagnostics-coredevice〕及前置。Mac 插件开发或配置读 `references/plugin-authoring.md`。

## 6. HTTP API

使用 HTTP 时单独核平台、版本、接口、权益与实例证据，不借 Controller 协议版本证明 HTTP 可用。仅用 HTTP 时不试连 Controller。Controller 不可用、需 /v1/*、Metrics 或描述符助手时，先完整读 `references/http-api.md`〔分支 http-api〕及命中分支。policy-descriptor 可含密码或 PSK，只经受控 stdin，不落盘、不写配置，认证变量不得另用。

## 7. 维护

本技能包运行资料维护、安装、验收、取源、追新、打包、投递或恢复前，完整读 `references/SOURCE.md`〈共同前置〉及〈来源与许可范围〉，再按动作读〈安装和验收〉、〈官方来源和追新〉或〈打包、投递及恢复〉。交付分清建议、推演与实测，说明验证范围和恢复限制。
