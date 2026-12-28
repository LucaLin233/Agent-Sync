<a id="branch-agent-document-writing"></a>
<!-- BEGIN agent-document-writing -->
## 规则正文

围绕一次实际决策写清谁在什么条件下做什么、何时停止、怎样验收。把限制和例外留在同一读取范围。安全禁令用明确的禁止语句。常驻和角色指令在总控加载前生效，保留秘密底线和完整加载 `luca-core` 的要求。其余规则只在权威入口维护。

删句前用可能改变决定的场景核影响。去掉可现查的配置副本和重复叙述，保留适用版本、必要证据与恢复条件。分别比较常驻、角色启动、派单和典型任务实际读取量，另算全包净差。

mattpocock/skills，MIT 精选改写，Copyright (c) 2026 Matt Pocock。全文见 ../LICENSE.matt-pocock.txt，取材见仓库 skills-sources.md。
<!-- END agent-document-writing -->

<a id="branch-skill-authoring"></a>
<!-- BEGIN skill-authoring -->
## 技能编写与结构校验

受管自定义技能的目录与 name 一致。description 点明触发与排除场景，共用字段仅用各登记端支持的交集。入口只列共需约束及按动作加载的指针。包内写相对路径、完整分支及共同前置，跨包先经技能入口。核引用、登记、许可与消费者。

用仓库唯一 quick_validate.py 核变化包的 frontmatter、目录名和非空正文，需 Python 3 与 PyYAML，缺依赖停该项。触发、路由或行为改变先定场景、预期输出与失败条件，对照旧版和候选，无旧版才对照未加载状态。核应触发与不应触发两侧，结构通过不能证明实际可用。
<!-- END skill-authoring -->
