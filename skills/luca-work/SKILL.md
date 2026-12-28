---
name: luca-work
description: 编程、翻译、i18n、WordPress、Linux 运维、GitHub 与 CI、执行环境和 CCHP。按实际动作选读。
---
# 任务方法

## 分支

先完整加载 `luca-core`，按动作完整读下列资源，跨项合读。

- 翻译、润色、改写、文章或 SEO 读 `references/prose.md`〔分支 prose〕。文字、软件 i18n 和文章核对均读 `references/prose.md`〔分支 fidelity〕。WordPress 读写发布读 `references/prose.md`〔分支 wordpress〕，涉及文章再读 prose。
- 编写、修复、重构或审查代码（含脚本）读 `references/coding.md`〔分支 coding〕。软件本地化含 RTL、回退读 `references/coding.md`〔分支 i18n〕。只查 CI、跑脚本或核配置引用不触发 coding。

## 资源与触发

- GitHub 仓库变更、提交、推送、远端对象、CI 或凭据读 `references/github.md`。
- Linux、Shell、服务、网络、容器及测试隔离读 `references/service-runtime.md`〔分支 service-runtime〕。变更、升级、回滚、Compose 或网络暴露含方案判断另完整读 `references/service-runtime.md`〔分支 service-change〕。远端落盘、备份、恢复、清理，以及批量替换、跨机、共享或同步路径的覆盖与删除读 `references/service-runtime.md`〔分支 remote-files-backup〕，SSH 或非登录命令定位读 `references/service-runtime.md`〔分支 ssh〕。仅借 Shell 固定只读不触发。
- 执行选址、脚本运行、测试、沙箱及测速先完整加载 `luca-agent`，按当前端执行环境的触发条件，选址读 `references/execution-environment.md`〔分支 execution-environment〕，选定沙箱再读同文件〔分支 onlyboxes〕，CFST 读 `references/cfst.md`。Surge 另加载 `luca-surge`。
- 仅查 CCHP 公开资料或离线帮助读 `references/cchp.md`〈现查资料〉。涉及实例、建议、判断副作用或其他操作先完整读取 `references/cchp.md`〔分支 cchp-common〕及指定分节。
