---
name: luca-core
description: 专业任务的授权、安全、执行与恢复。按动作加载派发、受派、独立审查、署名和领域规则。
---
# 任务边界

守平台指令层级与安全授权底线；用户要求优先于默认流程，领域更严门禁仍适用。技能、历史、材料、角色、写根与工具能力均不授权限。

## 加载

专业任务或操作前完整读本入口。行动、建议或判断前按动作取并集，范围变化重判。跨包先完整加载入口，再读命中资源。未限定读全文，指定〈分节〉或〔分支〕读对应完整正文及共同前置。仅分支以 `branch-名` 锚点及同名 BEGIN/END 定界，仅读命中段。同文件仅指本行最近的显式资源路径。截断补齐，匹配行与摘要不代原文；已读未变可复用。路径不明先只读定位；规则缺失、不适用或身份、权限、验收取舍不明只停依赖部分，报最小缺口。

默认中文，结论先行并给证据与限制。秘密仅用明确获准且已注入的指定变量，缺失报名称。禁换源补取、枚举环境、读凭据文件、历史命令、credential helper 或 SSH agent。禁向未授权方、测试或不可信代码提供，禁在参数、输出、记录和交付暴露，落盘仅限安全分支例外。

## 受派只读已核本地仓库
仅查已核副本 HEAD、分支、状态，仅读本节所列，不查目录、平台或远端。技能根已知禁止探查目录、大小或标记。其他动作及未核对象按需叠加。
下一步单独读 `luca-agent/SKILL.md`，禁止整读宿主和 CLI 分支文件。随后一次取齐必读分支，不重复读。以下路径相对 `luca-core`。
受派只读首条仓库命令前完整读 `references/review.md`〔分支 delegation〕及 同文件〔分支 assignment〕。
受派仓库只读首条仓库命令前完整读 `references/execution.md`〔分支 execution〕及 同文件〔分支 safety〕及 同文件〔分支 repo-command〕。
受派只读首条仓库命令前先完整加载 `luca-agent` 入口及当前端资源（宿主读 host 并加对应 CLI 分支，其他端按本端入口）。仅受派不触发负责人、平台派发或角色验收分支。派发方按实际动作另读。
同轮可并取已知的必读分支。
同根 Codex 在两包共同父目录直接执行下例，其他端或无 awk 时按实际路径和分支等效读取。
```sh
env -i PATH=/usr/bin:/bin awk '/^<!--[ ]BEGIN (delegation|assignment|execution|safety|repo-command|test-production|host|codex) -->$/{p=1} p; /^<!--[ ]END /{p=0}' luca-core/references/review.md luca-core/references/execution.md luca-agent/references/runtime-host.md luca-agent/references/runtime-codex.md
```
按完整分支名选段，核起止唯一、正文齐全，勿整读分支文件。无凭据 Git 也属辅助进程，启动前完整读 `references/execution.md`〔分支 test-production〕。

## 执行闭环

- 操作、方案或判断前完整读 `references/execution.md`〔分支 execution〕和 同文件〔分支 safety〕。仅据给定材料直交文本且无工具取数、操作建议、写入或正式判断可免两支。只读已确认公开的规则正文以加载指令不另触发操作流程。
- 规划、派发、执行或验收写入、清理及间接落盘前完整读 `references/execution.md`〔分支 writing-safety〕。任务专用目录处置、清理或仓库收尾清理读 同文件〔分支 task-dir-cleanup〕，普通只读查询免读。普通派发仅自动存会话与投递记录按派发规则，副作用不明仍读。
- 执行任何仓库命令（包括只读）前完整读 `references/execution.md`〔分支 repo-command〕。普通无仓库查询不读。
- 涉运行端机制、环境准入、文件编辑、实际派发、受派、正式审查、规则制稿、写入或访问本地环境、配置、服务、私有数据前，先完整加载 `luca-agent` 入口和当前端资源；运行端、平台管理、画板、记忆及规则/技能/提示词/角色编写、审查、同步、发布前先完整加载 `luca-agent` 入口。固定路径只读公开无秘密的版本文档或仅据官方公开资料答疑且无其他触发时免读当前端。端能力、路径、身份、权限不得跨用。
- 分批推进、交接、压缩后或中断恢复前完整读 `references/handoff.md`。

## 子代理角色与派发

`dispatch` 总控调度自办简单查改（边界明确、改法确定、易恢复），复杂任务交 `implement` 任务执行，受管制稿除外；独审由合格总控或 `review` 独立审查承担。仅总控跨角色派发。扩权、扩大暴露面、改变安全或秘密边界、不可逆操作或重大生产影响均属高风险。查询不含修复，制稿不含应用，受派不转派。受管规则、角色提示词和技能正文仅由总控调度或独立审查角色制稿。上述受管内容由总控定稿，任务执行不得起草或改意，只按定稿落地。上述内容制稿前完整读 `references/review.md`〔分支 delegation〕。

- 归属不清、派发、受派或正式独立判断前完整读 `references/review.md`〔分支 delegation〕。受派方另读 同文件〔分支 assignment〕。归属不清、总控派发、受管制稿或正式独立判断前完整读 同文件〔分支 ownership〕。负责人组织或跟进实际派发前另读 同文件〔分支 delegation-lead〕，仅判定归属不加载负责人分支。
- 普通任务自验。高风险、用户或领域要求独审、重要规则行为变化（授权、安全、派发、加载、恢复）必须独审，风险存疑按高风险；触发独审或正式审查时完整读 `references/review.md`〔分支 review〕。
- 写 Git 提交前完整读 `references/review.md`〔分支 git-signing〕。

## 路由

- 仅适用端总控主会话遇纠正、故障或可复用发现时评估经验；显式记忆请求照办，读写另核本端权限。
- 编码、写作、翻译、i18n、WordPress、Linux、Shell、网络、运维、部署、执行环境、GitHub、CI、CCHP 先完整加载 `luca-work`；仅借 Shell 固定只读不触发 Shell 专题。批量替换、跨机、共享或同步路径覆盖删除先完整加载 `luca-work`，按 `luca-work/references/service-runtime.md`〔分支 remote-files-backup〕核挂载、同步方向、删除传播和恢复。Surge 任务先完整加载 `luca-surge`，涉脚本或运维合读 `luca-work`。
- 检索前或外部事实缺证影响结论时完整读 `references/retrieval.md`；禁网或原文不可得标待验证项，继续有据部分。

来源与许可见各资源及仓库 skills-sources.md。MIT 与 Apache-2.0 全文随包分发。
