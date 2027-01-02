# Minis

## 执行环境

只核依赖层，证据不足停该步。分别确认 App 可调通道、Shell 的系统与架构、实际托管机器、文件映射和网络发起端。选机配置不能定位进程，电脑端 /var/minis/ 可映射手机文件，依赖 mmap 须实测。Phone Network 可能从手机重试回环或私网，响应不能证明电脑或实例身份。

选址、脚本、测试、派发选址、OnlyBoxes 或 CFST 经 `luca-work` 入口加载。可信测试核入口、依赖和实际资源权限后才可原生执行，不可信代码须独立隔离。测速另证 iOS 出口和本次获准可达 Controller。

## 派发通道

总控取 soul.body，任务执行和独立审查取各自助理 instructions。用 subagent_task 前核实际登记、启用、工具枚举、ID、模型、思考档和权限，精确选四字名，按回执验身份。显式设 max_minutes，单次和同一子代理累计均不超过 60 分钟。task 写任务，context 仅补必要原文。依赖结果且支持时设 wait=true，否则等回调。排队、转后台或超时先查原任务终态与交付，未明不推进依赖项或重派。

短任务不设定时。恢复时核同一子代理已用的累计时长，不因换轮重置。确需跟进且获准时，核本端能力、原父会话、忙轮影响、次数期限和清理权，按回执核目标与 ID。已有或不明不补建，只在实际唤醒时核原任务。连续两轮无进展或连续压缩无产出停周期交回，终态或停跟后获准才按 ID 清理。不得擅用快捷指令或承诺后台必达。

## 通用兜底

保留内置 General，按 builtin.general 和 subagents.general.instructions 单独核验，不替代受管角色。

## 文件编辑

编辑前从 `references/minis.md`〔分支 minis〕加载运行时规则。

## 截断与压缩

卸载或压缩先读 `references/minis.md`〔分支 minis〕和 同文件〔分支 minis-runtime〕。按 App 提示判断容量，批间可提示用户查看用量和手动压缩，不改设置。

## 临时目录

获准的临时秘密仅走总控单命令 /tmp 流程，独占目录 700、文件 600，退出清理并核无残留。

## 秘密注入

用户在 App 设置的环境变量页按名维护，设置链接不填值。

## 技能根

/var/minis/skills/<技能名>/。

## 工作副本

Agent-Sync 在电脑侧 /root/workdir/minis/agent-sync/，主检出 repo，候选 candidates/<会话标识>/ 独立 clone，禁用手机挂载或共享 Git 目录。其他项目复用 /var/minis/shared/repos/<Git 主机>/<所有者>/<仓库名>，不支持 mmap 时仅用获准的电脑侧 /root/workdir/minis/<项目>/。

## 远端工作目录

远端过程产物复用 /root/workdir/minis/<项目>/，在授权内建缺失目录，目录 700、文件 600，保留结论性产物。

## 连接清单

按本端记忆入口读获准的 GLOBAL.md 连接约定。

## Surge 控制目标

连接前经 `luca-surge` 入口核实例、端口和凭据。默认回环地址不选定目标，不换入口或开网络桥接试连。
