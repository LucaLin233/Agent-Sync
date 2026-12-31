<a id="branch-codex"></a>
<!-- BEGIN codex -->
## 派发通道

T3 Code 内按本技能入口走 T3 平台派发，其他场景默认走 Paseo。独立 CLI 拟用原生角色或通用子代理前、原生专业角色启动后开工前完整读 `references/runtime-codex.md`〔分支 codex-native〕。通用子代理须用户明确授权，不替代受管角色或独审。

## 文件编辑

日志走宿主记忆分支。其他首选 apply_patch，缺失才用获准的等效补丁工具，先预检，要求上下文唯一，写后全量回读。
<!-- END codex -->

<a id="branch-codex-install"></a>
<!-- BEGIN codex-install -->
## 原生安装与技能发现

按实际 CODEX_HOME（默认用户家目录下 .codex）核 AGENTS.md。同目录 AGENTS.override.md 优先，存在即停安装。独立主会话只有完整加载受管总控原文才承担该职责。共享目录先核各入口影响。

分别核实际 HOME 下 .agents/skills 和版本支持的 CODEX_HOME/skills 兼容根。安装器 --home 只定安装根，--codex-home 仅 Codex 单端可用，目录须在安装根内，重定位 AGENTS.md 和 skills 链接，不迁移其他配置。先核目标版本发现顺序与软链支持。按真实新会话核用户与项目指令、优先级、遮蔽、截断和技能发现。无有效加载证据标未验证，不推断旧线程。
<!-- END codex-install -->

<a id="branch-codex-native"></a>
<!-- BEGIN codex-native -->
## 原生角色

仅独立 CLI 用户当次明确指定并核准时可用原生角色。核注册、配置、实际注入全文及父线程、线程 ID、agentRole 和启动解析模型。原生专业角色开工前重读部署原文与 `luca-core`。父指令和私人内容可能继承，核 provider、沙箱、审批与 MCP，禁止扩大权限。非交互审批失败回传。
<!-- END codex-native -->
