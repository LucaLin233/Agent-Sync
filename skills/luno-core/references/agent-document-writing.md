分支：agent-document-writing、skill-authoring。读法见 luno-core 入口〈加载〉。

<a id="branch-agent-document-writing"></a>
<!-- BEGIN agent-document-writing -->
# 规则正文书写

以下写法适用于常驻提示词、技能正文与 `description`、包内资源和子代理指令。它们是启发式建议，不覆盖授权、安全、角色、派发、同步和语义保真规则。

## 写法

- **流程用完整句**：写清主语、条件、例外，简述原因以便判断边界情形。避免内部代号、省略主语的否定排比和「随单」「依core」等缩写。
- **硬禁令保留禁令式**：秘密、凭据、不可逆操作和生产安全相关的禁止事项直接写「不得」「禁止」，不为了顺口而软化。
- **一件事只写一处**：一个意思只留一处权威写法，改行为时只改一处。加载规则、「加载不等于授权」和秘密规则都以 `luno-core` 为准，各技能不再复述，只写本领域特有的事实和限制。常驻提示词和子代理指令例外：它们在 core 加载前就生效，各自保留秘密底线和「先完整加载 core」的句子。子代理实际加载和继承的指令按运行端核验。
- **常驻规则里不写批次用语**：「本批」「本单」「本轮」这类词在部署后已经没有所指，改成不带时态的陈述。带日期和版本的经验结论保留平台或实例、版本和证据日期（总控要求）。

## 指针与触发

指针（技能 `description`、加载语句、资源指句）要写明何时读什么。`description` 写清范围和边界，不跨模型或宿主推定自动触发方式与效果，不靠强触发措辞替代准确路由。必读就明说，再考虑是否内联。每个真实分支写一个触发，合并同义说法，不重复正文已明示的身份。常驻指针每轮都有成本，删减标准比正文更严。

**反引号里的跨技能路径必须带技能名前缀**（如 `luno-surge/references/SOURCE.md`），不能只写 `references/…`：后者会被 `tools/check-rules.py` 按**当前技能根**解析，判为引用断链或资源边未登记。

## 负载与披露

分别核算每轮常驻、角色启动、任务加载闭包、派发随单和检索索引。入口只放各分支共需的规则，其余按真实分支明确触发，定义、规则和例外放在一起。新增资源必须缩小实际任务的加载闭包，不为减文件数合并不同分支。搬移不减少总量，仍在上下文中的内容仍计成本。

## 完成判据

每步末尾写清完成判据，既能区分是否完成，也体现核验深度；平铺规则同样如此，例如「逐个核到」比「产出清单」明确。先写清边界；仅在边界天然模糊且确实出现抢跑时按真实上下文边界拆分，只有跨越真实交接点才能清空上下文。

## 删减判据

- **环境本身就是真源**：复述配置、目录布局或命令输出的文字是缓存；优先只记环境里查不到的约定、选择理由和隐含限制。查询代价高且确需复用时可以缓存已核事实，但须保留来源、版本或日期、适用范围及重核条件，不把缓存当当前真源。
- **相关性**：删掉不承载当前任务的行，以及会随行为和外部世界变化而过时的行。
- **沉积**：只增不减会让旧层遮蔽现行规则。
- **no-op 逐句核对**：先核规则职责、适用场景和反例，再与默认行为或旧版对照；单次运行没有差异不足以证明无效。只有证据表明不承载必要义务时才删除，安全、授权、秘密、恢复等边界不能因一次未触发而删；存疑保留并按同步分级处理。

多端共用的技能正文和 frontmatter 只用各登记端都支持且已核实的机制；`disable-model-invocation` 等只有部分宿主支持的字段不写进共用 SKILL.md，确需时放在该端的专属包装里。按调用拆分或 router skill 也不作为默认改造方案。这不排除本端已有、按真实任务分支渐进加载的最小路由。仍不以单个「锚词」替代多句说明。

来源与许可：mattpocock/skills，MIT 精选改写；Copyright (c) 2026 Matt Pocock。完整许可随包见 ../LICENSE.mit-sources.txt；固定提交、取材路径与日期见仓库 skills-sources.md。
<!-- END agent-document-writing -->

<a id="branch-skill-authoring"></a>
<!-- BEGIN skill-authoring -->
# 技能编写与结构校验

通用写法（自由度、目录与 `scripts/`/`references/`/`assets/` 分工、渐进披露、`description` 写法）按 [Anthropic 技能编写最佳实践](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices) 和 [Agent Skills 规范](https://agentskills.io/specification)；效果评测（with/without 对照、近失负例、留出集、多次运行看方差、客观断言与人工判断分开）按 [anthropics/skills 的 skill-creator](https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md)。影响实际触发、路由或执行行为的技能改动，要按受影响场景作最小对照，优先比较旧版与候选；无旧版时再用不加载该技能作基线，不凭印象。可证明不改变解释、加载闭包和义务的 typo、排版或精确重复删除，不一律做行为效果评测；风险分级及必要的最终差分独审仍按同步规则。效果评测须在运行前写明成功、失败的判据和观察输出；不得在看到结果后选择判据。书写启发式见 `references/agent-document-writing.md`〔分支 agent-document-writing〕；发布、登记刷新和平台安装见 `luno-core/references/sync.md`〔分支 sync〕和 `luno-platform/references/minis.md`〔分支 minis〕。

- **受管范围**：下列约束只针对受管的自定义技能；平台内置技能不按此判定无效，也不改写、不纳入受管同步。受管技能的目录名必须等于 `name`。
- **结构校验**：本地只用 `luno-core/scripts/quick_validate.py`（唯一实现），按本次变化的技能直接调用。它只查 frontmatter 的字段与限制、目录名与 `name` 相同、正文非空；**通过不等于可用**，正文质量、`description` 的触发、资源引用、链接与代码能否运行、许可是否齐备都不查。运行需要 Python 3 和 PyYAML；依赖或脚本缺失就停，不回退较弱判据，也不自动安装。

来源登记：校验器改写自 openai/skills 的 skill-creator（Apache-2.0，已修改），完整许可见 ../LICENSE.apache-2.0.txt，固定提交与取材路径见仓库 skills-sources.md。
<!-- END skill-authoring -->

