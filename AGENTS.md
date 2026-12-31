# Agent-Sync 仓库入口

加载技能时，已知根路径就直接读入口，再按入口精确取段。禁止先用 ls、find、wc、grep、rg 等探查目录、大小或标记，也不把探查夹在读取命令中。路径确实不明时仅定位缺失项。

规则变更、发布前须按运行端完整加载现役 `luca-core`、`luca-agent/references/sync.md`〔分支 sync〕 及命中资源，GitHub 操作叠加 `luca-work`。仓库内同名规则是变更对象，不覆盖现役授权。独立副本、变化对象同步与普通 Git 收口的流程主落点为 `skills/luca-agent/references/sync.md`〔分支 sync-workflow〕；加载不授权、不扩大角色权限。

规则维护按目标识别必要联动：同步核对工具、测试、示例、README 与平台说明，保持实际行为和字节契约一致；跨规则相反决定先在权威处消歧并同步消费者，不因点名文件而漏掉配套。

Paseo 插件经普通 PR 合入 `main`，从 `main` 安装和更新。修改发布方式时同步核对 [Paseo 发布说明](platforms/paseo/README.md#仓库分支与插件发布)和对应插件 README。
