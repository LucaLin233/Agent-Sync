# 来源、维护与交付

## 共同前置

取源、构包或部署前从 `luca-core` 入口完整读取安全和同步分支，落盘另读写入安全。候选、取源、安装与投递分别核授权。仅在已核 origin 的独占候选 clone 串行实施，不在生效目录维护。必需资料随包，普通安装和使用无须官方原件。差异人工更新，不整体覆盖入口、参考或脚本。时效事实按 `references/official-sources.md` 核。

## 来源与许可范围

本项目非官方。Surge 名称与官方材料归 Surge Networks。command-reference.md 和 plugin-authoring.md 依据官方资料按任务重组接口事实，无原文摘录，非译本，不宣称事实独创。除下列第三方改写外，其余流程和 agents/openai.yaml 自编。根 MIT 和 OpenMinis 附件不覆盖 Surge。

禁止分发官方整文件、整篇译文或 logo，私有 ZIP、拆分、运行时补件或托管也不得绕过。凭据、Profile、抓包、请求正文、数据库与运行输出不入技能目录或发布包。已有原件另做受控迁移。若需短摘，逐项登记来源、版本日期、位置、长度、用途与改编范围，复核新版差异及全套历次累计，不设虚构额度。负责人发布前核许可证据和披露范围，不公开私信、身份或邮件，有争议即排除。

## 安装和验收

scripts/install.sh 将 scripts 下 *.py、*.sh 设为 755 并链接 surge_cli.py 到安装点。核包内及包外写权，用 scripts/acceptance.sh --installed 查实际链接。--offline 仅核语法和相对链接。--controller 连接实例，--network 还上传合成无秘密 Profile 并发 DNS 请求。联机前逐项核目标、网络、上传、工作根和输出权限。临时目录单命令独占创建，退出清理逐路径核验，SIGKILL 可能绕过 trap。缺变量只报名称，缺证不报成功。

## 官方来源和追新

仅用 [Surge Mac 应用包](https://manual.nssurge.com/tools/cli.html)，[beta appcast](https://nssurge.com/mac/latest/appcast-signed-beta.xml) 只发现 Mac 版本，不用第三方仓库。下载及独占证据根另获授权，仅私人维护查阅，原件和 logo 禁入候选发布目录、公开 Git、补丁和托管包。用户在自有 Mac 直接使用已装官方 Skill 与再分发分开。

2026-11-14 只读核 Mac 6.12.0 build 12810 已装包，无下载包摘要。历史 12710、12680 见 `references/upstream-manifest.json`，12680 于 2026-11-03 取自 [官方 ZIP](https://dl.nssurge.com/mac/v6/Surge-6.11.0-12680-482248c03e2f359522830a18ee52b1f2.zip)，SHA-256 为 37e72b8e31917c2f9a4f0f350147c8d59abd3c4b9eefd59d585521c99cffba85。

核 Info.plist 的 com.nssurge.surge-mac、版本与 build。用 shasum -a 256 对 Skills/surge 下 SKILL.md、references/command-reference.md、references/plugin-authoring.md、agents/openai.yaml、assets/logo.png 与 manifest 末项逐一比。先核差异和发布说明，更新受影响事实与流程，再按 build 只追加，raw_sha256 只记原件。签名目录或摘要不足以认证来源、分发权或运行效果。缺来源、身份不符、漂移或平台语义不明即停。追新不自动部署、重启或清规则。

## 打包、投递及恢复

独立包只在仓库根用 `python3 -B tools/package_release.py <包外输出路径>`，ZIP 无顶层目录。打包器拒绝链接、非常规条目及所有 build 哈希命中的官方整件，用同次读取的字节扫描已知秘密模式并归档。另核源端漂移、秘密、审批和许可。

部署限已合并且独审通过版本。从 `luca-core` 入口读同步流程，先按端列出现存资源（Minis 列技能目录），逐项比候选。原位安装可能保留旧件，目标集合必须完全相等。特别查 http-metrics.md、http-descriptor.md、adapt_upstream_reference.py、sync_upstream.sh、update_upstream.py、旧 package_release.py 与 references 下 upstream-SKILL.md、upstream-command-reference.md。Minis 未核实。

删除单独批准，先核身份、路径、原字节对应的历史版本、恢复能力及平台限制，按授权先处理明确退役路径再部署，不递归删父目录。独有资源、未入库差异、并发漂移、部分失败或结果未知时停相关项，报告实际覆盖，不盲重投。逐端回读字节，恢复规则不替代业务和配置备份。

旧 prepare/apply 事务不自动迁移、清理或续跑。state=applying 中断先停新维护，另获准核 backup、记录与原 mode，逐项恢复旧目标，不回写自编候选。

## 第三方精选改写

CoreDevice/RSD 同机回环内容精选改写自 `OpenMinis/MinisSkills@164395f193a56e3507ca98415383c7c16780da00`，2026-10-25 本地核对；不是 Surge 官方更新，在线可取性和当前设备行为未复核。版权为 Copyright (c) 2026 OpenMinis、Copyright (c) 2026 OpenMinis contributors。依既有本地决定按 MIT 处理，根 LICENSE 与 README 标 Apache-2.0 的冲突仍保留；完整通知随包保留 `LICENSE.openminis.txt`、`LICENSE.openminis-ios-dev.txt`，详细范围见仓库 skills-sources.md。本地决定不作法律适用结论，也不扩大分发权。

## luca-surge 输出脱敏的保证边界

2026-09-16 订立使用契约，2026-10-11 三助手统一使用 scripts/_privacy.py，增加结构化认证整值、驼峰和复数键、代理行、转义 JSON 与 JSON 嵌套处理。代理协议位置表未对照官方手册。历史记录不证明当前端覆盖。运行前读 `references/command-reference.md`〔分支 output-safety〕，详细沿革见 Agent-Sync 提交 dfa59f283cfbbcd212858d34940de1593ec954d6 对应 SOURCE.md。

## 本地帮助证据

2026-11-10 Minis 桥 4e58a2411a6af6ef271a1f68fcb749cfd0a9daee5f29e8a520fe2e3e1fb20732 清凭据、禁写和网络时核过静态 HELP，plugin、capture-filter 当时回落主帮助。后续版 0ff3ef70080190856e435f57957afa14a995dbed6ffffbe91ddf99729b9bdd72 补 reload 说明。帮助变更后重核覆盖和无连接路径，记受测脚本哈希，部署按已审字节回读，不能据此推断远端能力。
