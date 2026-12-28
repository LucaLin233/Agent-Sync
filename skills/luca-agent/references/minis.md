<a id="branch-minis"></a>
<!-- BEGIN minis -->
## 手册优先

先按 /var/minis/docs/ 的 VERSION 和相关页核机制，命令查当前 --help，现场冲突注明证据。区分手机 iSH 与电脑执行面。

配置、助理、技能登记和会话归组读 `references/minis.md`〔分支 minis-configuration〕。编辑、工具异常或运行时行为读 `references/minis.md`〔分支 minis-runtime〕，卸载、会话回读、文件定位、挂载和交接加 `references/minis.md`〔分支 minis-runtime-context〕，设备能力、原生查询、进程、调度和排障加 `references/minis.md`〔分支 minis-runtime-device〕。记忆按技能入口，受管变更先走同步流程。
<!-- END minis -->

<a id="branch-minis-configuration"></a>
<!-- BEGIN minis-configuration -->
## 配置接口

先核 minis-config 帮助、list-topics 和 topic-help 的字段、审计与恢复。set-batch 的 value_json 传 JSON 文本，失败逐项回读后只补缺失。新增助理走 App，General 单独保留。模型按分组核 contextLimitTokens 优先级和关闭限制后的条目回落，分别核保存、绑定和调用。

soul.body 是生效值，按 FIELD I/O 传 JSON 字符串。SOUL.md 保留 frontmatter，按 body_contract.body_bytes 比较文件正文、生效字段和仓库原字节，不补换行。冲突停写。

技能正文改文件。新增核 name、description 和登记。元数据刷新会经技能页删除整个目录，先核删除权、逐件清点附件，凭据只记位置。受管对象按同步流程核已合并恢复版本与哈希，未受管须安全完整备份并验哈希。无法恢复就停。重建后核文件、App 登记、排序及新会话清单，不靠磁盘删除或重启刷新。

## 会话归组

按用户分组选择 CCHP、Minis 与技能、Surge 与模块开发（含 aiapi）、服务器运维、容器与部署、仓库与工具链、网络与隧道或创作与素材。改派前核原会话与目标组。
<!-- END minis-configuration -->

<a id="branch-minis-runtime"></a>
<!-- BEGIN minis-runtime -->
## 编辑与隐私掩码

同文件 file_edit 串行，失配停写。文件、命令输出、日志注入和回包可能有隐私占位符，不可写回或据此排除泄漏。仅用获准的非秘密原文核字节，秘密只核存在和长度。结果污染时独立回读，无法区分展示与实际状态就停。MCP 改配置后按授权 shutdown 再 ping，OAuth 由用户在 App 授权。
<!-- END minis-runtime -->

<a id="branch-minis-runtime-context"></a>
<!-- BEGIN minis-runtime-context -->
## 上下文与目录

先限制输出字段。自动卸载只报确切路径，另获授权才读删，拒读不等于不存在。会话回读按手册用完整 UUID，核截断与实存范围，父会话及跨会话另核授权。长结果仅按授权归档。找用户文件先查 mounts/，拒写不换落点。跨话题交接在获准 shared/ 项目目录，备份带校验清单，不放临时物或活动检出。
<!-- END minis-runtime-context -->

<a id="branch-minis-runtime-device"></a>
<!-- BEGIN minis-runtime-device -->
## 本机特性

原生命令按实际侧帮助核能力。查询只对已读页下结论，缺页或无排序时不能推定全量、最新或不存在。只在原授权内补页。调度核进程归属、App 运行状态和实际 delivery，必达需求另核快捷指令授权。Bonjour 不扩扫，debug 只投影获准字段。

iSH 复制异常时区分内容和元数据，另核权限与目标字节。进程退出用独立状态证据交叉确认。TLS 故障核版本和原错，不自行降级、关校验、安装中间人或伪装版本。

OpenMinis/MinisSkills，MIT 精选改写，Copyright (c) 2026 OpenMinis，Copyright (c) 2026 OpenMinis contributors。见 ../LICENSE.openminis.txt 和仓库 skills-sources.md 的许可差异记录。
<!-- END minis-runtime-device -->
