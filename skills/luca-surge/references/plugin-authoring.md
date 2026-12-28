# Mac 插件

仅用户明确要求 Mac 插件时使用，先完整读 `references/command-reference.md`〔分支 platform-compatibility〕。ap-controller 不适用于 iOS。开发前在用户 Mac 读官方 /Applications/Surge.app/Contents/Resources/Skills/surge/references/plugin-authoring.md，核 manifest、参数、JS API、事件、限额与产物。缺指南停相关步骤。

在线 plugin 可经 --remote 到获准 Mac。validate 和 pack 仅官方 Mac 本地 CLI 支持。配置先读 plugin parameters 的 schema。参数明文可见，list/info 的 values 先限字段。禁止把秘密放入 argv、日志或输出，无安全入口即停。保持证书与主机名校验。

configure 会运行插件验证代码，可能外联。重连会断设备，uninstall 删除持久存储须另获删除权。构建、上传、发布各核授权。分验格式、实际参数、面板数据及获准重连。
