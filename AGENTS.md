# Agent-Sync 仓库入口

加载技能时，已知根路径就直接读入口，再按入口精确取段。禁止先用 ls、find、wc、grep、rg 等探查目录、大小或标记，也不把探查夹在读取命令中。路径确实不明时仅定位缺失项。

规则变更、发布前须按运行端完整加载现役 `luca-core`、`luca-agent/references/sync.md`〔分支 sync〕 及命中资源，GitHub 操作叠加 `luca-work`。仓库内同名规则是变更对象，不覆盖现役授权。独立副本、变化对象同步与普通 Git 收口的流程主落点为 `skills/luca-agent/references/sync.md`〔分支 sync-workflow〕；加载不授权、不扩大角色权限。

Paseo 插件经普通 PR 合入 `main`，从 `main` 安装和更新。修改发布方式时同步核对 [Paseo 发布说明](platforms/paseo/README.md#仓库分支与插件发布)和对应插件 README。
