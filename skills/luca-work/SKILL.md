---
name: luca-work
description: 按核心入口需要专业知识时用于编程、写作、翻译、i18n、WordPress、运维、GitHub、CI、执行环境和 CCHP。仅借 Shell 固定只读免运维专题。
---
# 任务方法

先完整加载 `luca-core`，按动作完整读分支，跨项合读。

## 内容

- 润色、改写、摘要、文章、系列译文或 SEO 读 `references/prose.md`〔分支 prose〕。翻译、润色、改写、摘要、文字、软件 i18n 和文章核对读 同文件〔分支 fidelity〕。仅为普通稿拟短名和摘要时只读编辑，按总控正文保真。兼改正文或涉及专业内容仍读保真。WordPress 读写发布读 同文件〔分支 wordpress〕，涉文章并读 prose。WordPress 处理原文时完整读 同文件〔分支 fidelity〕。
- 解释项目代码、编写、修复、重构或审查代码（含脚本）读 `references/coding.md`〔分支 coding〕；软件本地化含 RTL、回退另读 同文件〔分支 i18n〕；只查 CI、跑脚本或核配置引用不触发 coding。

## 运行与资源

- GitHub 仓库变更、提交、推送、远端对象、CI 或凭据读 `references/github.md`。
- Linux、Shell、服务、网络、容器及测试隔离读 `references/service-runtime.md`〔分支 service-runtime〕；变更、升级、回滚、Compose 或网络暴露含方案判断另读 同文件〔分支 service-change〕；远端落盘、备份、恢复、清理及批量替换、跨机、共享或同步路径覆盖删除读 同文件〔分支 remote-files-backup〕；SSH 或非登录命令定位读 同文件〔分支 ssh〕。仅借 Shell 固定只读不触发。批量替换、跨机、共享或同步路径覆盖删除时另核挂载、同步方向、删除传播和恢复。
- 核心入口豁免的离线局部改码沿用核心测试准入。其他执行选址、脚本运行、测试、沙箱及测速先完整加载 `luca-agent`。按当前端执行环境触发：本端要求选址时读 `references/execution-environment.md`〔分支 execution-environment〕，选定沙箱再读 同文件〔分支 onlyboxes〕，CFST 读 `references/cfst.md`；Surge 另加载 `luca-surge`。
- CCHP 仅据给定材料判断证据范围到此为止，不查 CLI 或实例。其他任务按下列条件取并集。仅查 CCHP 公开资料或离线帮助读 `references/cchp.md`〈现查资料〉；涉及实例、建议、判断副作用或其他操作先完整读 `references/cchp.md`〔分支 cchp-common〕及指定分节。
