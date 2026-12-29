#!/usr/bin/env python3
"""结构守卫：加载/资源边、身份、references 路径、分支指针、义务块及中立规则的平台词边界。
只读当前树，不访问生效端，不判定正文语义；rc=0 不证明规则无弱化。
退出码：0 无问题，1 结构错误，2 仅提示，3 检查不完整。
"""
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOAD_RE = re.compile(r'(先加载|先完整加载|另加载|必须加载|必须完整加载|一律加载|按需加载|条件加载)\s*`?(luca-[a-z0-9-]+|cchp)(?![a-z0-9/-])`?')
REQUIRED_VERBS = {'先加载','先完整加载','必须加载','必须完整加载','一律加载'}
RESOURCE_RE = re.compile(r'`((?:luca-[a-z0-9-]+/)?references/[A-Za-z0-9_./-]+)`')
CROSS_RESOURCE_RE = re.compile(r'luca-[a-z0-9-]+/references/[A-Za-z0-9_./-]+\Z')
REGISTRY = 'tools/sync-targets.json'
HOST_ENDS = ('codex','paseo')
# 「必须加载」的入口义务：正文只写动词，被改成条件加载时无法自证，故保留原有必需加载行。
REQUIRED_LOADS = (('subagents/minis-general-fallback.md', 'luca-core'),
                  ('prompt/DISPATCH.md', 'luca-core'),
                  ('prompt/DISPATCH.md', 'luca-agent'),
                  ('subagents/IMPLEMENT.md', 'luca-core'),
                  ('subagents/REVIEW.md', 'luca-core'),
                  ('skills/luca-core/SKILL.md', 'luca-agent'),
                  ('skills/luca-core/SKILL.md', 'luca-work'),
                  ('skills/luca-core/SKILL.md', 'luca-surge'),
                  ('skills/luca-core/SKILL.md', 'references/review.md'),
                  ('skills/luca-core/references/execution.md', 'luca-core'),
                  ('skills/luca-core/references/code-review.md', 'luca-work'),
                  ('skills/luca-core/references/review.md', 'luca-agent'),
                  ('skills/luca-work/SKILL.md', 'luca-core'),
                  ('skills/luca-work/SKILL.md', 'luca-agent'),
                  ('skills/luca-surge/SKILL.md', 'luca-core'),
                  ('skills/luca-agent/SKILL.md', 'luca-core'))
# 必读入口：分支触发、端判定与合用指针按原句片段核对，漏掉、改为可选或
# 改写判定时报必需加载降级；措辞有意改动时同步更新这里。
REQUIRED_READS = (
    ('skills/luca-core/SKILL.md',
     '专业任务或操作前完整读本入口。行动、建议或判断前按实际动作取并集，范围变化重判。跨包先完整加载对应技能入口'),
    ('skills/luca-core/SKILL.md',
     '操作、方案或判断前完整读 `references/execution.md`〔分支 execution〕和 `references/execution.md`〔分支 safety〕'),
    ('skills/luca-core/SKILL.md',
     '规划、派发、执行或验收写入、清理及间接落盘前，另完整读 `references/execution.md`〔分支 writing-safety〕'),
    ('skills/luca-core/SKILL.md',
     '任务专用目录处置、清理或仓库收尾清理读 `references/execution.md`〔分支 task-dir-cleanup〕，普通只读查询免读。'),
    ('skills/luca-core/SKILL.md',
     '执行任何仓库命令（包括只读）前另完整读 `references/execution.md`〔分支 repo-command〕，普通无仓库查询不读。'),
    ('skills/luca-core/SKILL.md',
     '涉及运行端机制、环境准入、文件编辑、实际派发、受派、正式审查、规则制稿、写入或访问本地环境、配置、服务、私有数据前，先完整加载 `luca-agent` 的入口和当前端资源。'),
    ('skills/luca-core/SKILL.md',
     '运行端、平台管理、画板、记忆，以及规则、技能、提示词或角色的编写、审查、同步与发布前，先完整加载 `luca-agent` 入口。'),
    ('skills/luca-core/SKILL.md',
     '分批推进、交接、压缩后或中断恢复前完整读 `references/handoff.md`'),
    ('skills/luca-core/SKILL.md',
     '归属不清、派发、受派或正式独立判断前先完整读取 `references/review.md`〔分支 delegation〕'),
    ('skills/luca-core/SKILL.md',
     '受派方另完整读取 `references/review.md`〔分支 assignment〕'),
    ('skills/luca-core/SKILL.md',
     '负责人在组织或跟进实际派发前另完整读取 `references/review.md`〔分支 delegation-lead〕，仅判定任务归属不因此加载负责人分支'),
    ('skills/luca-core/SKILL.md',
     '普通任务自验。高风险任务、用户或领域明确要求独审的任务、重要规则行为变化（包括授权、安全、派发、加载、恢复）必须独审'),
    ('skills/luca-core/SKILL.md',
     '触发独审或正式审查时完整读 `references/review.md`〔分支 review〕'),
    ('skills/luca-core/SKILL.md',
     '写 Git 提交前另完整读取 `references/review.md`〔分支 git-signing〕'),
    ('skills/luca-core/SKILL.md',
     '编码、写作、翻译、i18n、WordPress、Linux、Shell、网络、运维、部署、执行环境、GitHub、CI 和 CCHP，先完整加载 `luca-work`。仅借 Shell 作固定只读查询不触发 Shell 专题。批量替换、跨机、共享或同步路径的覆盖与删除先完整加载 `luca-work`，按 `luca-work/references/service-runtime.md`〔分支 remote-files-backup〕核挂载、同步方向、删除传播和恢复'),
    ('skills/luca-core/SKILL.md',
     'Surge 任务先完整加载 `luca-surge`，涉及脚本或运维合读 `luca-work`'),
    ('skills/luca-core/SKILL.md',
     '检索前或外部事实缺证影响结论时，完整读 `references/retrieval.md`'),
    ('skills/luca-core/references/execution.md',
     'CCHP 一次性 `--secret-out` 先完整加载 `luca-work`，按 `luca-work/references/cchp.md`〔分支 cchp-common〕〈安全与认证〉核认证规则。'),
    ('skills/luca-core/references/execution.md',
     '涉及页面布局、视觉层级或主要交互时，先完整读取 `references/execution.md`〔分支 page〕。'),
    ('skills/luca-core/references/review.md',
     '规则任务先完整加载 `luca-agent`。代码审查完整读 `references/code-review.md`，仅核 CI 读其〈代码双轴与 CI〉'),
    ('skills/luca-core/references/review.md',
     '负责人先完整读取 `references/review.md`〔分支 delegation〕。'),
    ('skills/luca-core/references/review.md',
     '计轮、进展与停路按〔分支 delegation〕〈受派停查〉'),
    ('skills/luca-core/references/code-review.md',
     '先读 `references/review.md`〔分支 review〕，按 `luca-work` 入口加载代码与相关领域规则。'),
    ('skills/luca-agent/SKILL.md',
     '先完整加载 `luca-core`。以下按实际动作合读，管理目标与当前运行端分开核实。'),
    ('skills/luca-agent/SKILL.md',
     'Minis App 启动且当次可用 App 注入的会话目录或 minis-*、apple-* 通道，读 `references/runtime-minis.md`'),
    ('skills/luca-agent/SKILL.md',
     '配置、运行时和编辑另读 `references/minis.md`〔分支 minis〕'),
    ('skills/luca-agent/SKILL.md',
     '宿主读 `references/runtime-host.md`〔分支 host〕，Codex CLI 加 `references/runtime-codex.md`〔分支 codex〕，Claude Code 加 `references/runtime-claude.md`〔分支 claude〕'),
    ('skills/luca-agent/SKILL.md',
     '安装、迁移、技能发现或加载核验另读对应 `references/runtime-codex.md`〔分支 codex-install〕或 `references/runtime-claude.md`〔分支 claude-install〕'),
    ('skills/luca-agent/SKILL.md',
     'Paseo 安装、迁移、角色来源、私人追加或鉴权读 `references/runtime-paseo.md`〔分支 paseo-startup〕'),
    ('skills/luca-agent/SKILL.md',
     '派发、跟进、审批和角色验收读 `references/runtime-paseo.md`〔分支 paseo-dispatch〕'),
    ('skills/luca-agent/SKILL.md',
     '主会话恢复读 `references/runtime-paseo.md`〔分支 paseo-resume〕'),
    ('skills/luca-agent/SKILL.md',
     '管理查询、配置、工作区操作及画板交付或迭代读 `references/runtime-paseo.md`〔分支 paseo-operations〕，观测台另读 `references/runtime-paseo.md`〔分支 paseo-observatory〕'),
    ('skills/luca-agent/SKILL.md',
     '记忆操作、用户要求记住或因纠正、故障、可复用发现需查用经验时读 `references/memory-common.md`〔分支 memory-common〕'),
    ('skills/luca-agent/SKILL.md',
     '改写、巡检或同步受管提示词、角色、技能和包内资源，维护规则仓库或其测试时读 `references/sync.md`〔分支 sync〕，再按动作补齐分支'),
    ('skills/luca-agent/references/sync.md',
     '私人正文、字段值、副本及私有定位不得进仓库、稿件、报告、派单、日志或公开记录'),
    ('skills/luca-agent/references/sync.md',
     '规则增改、退役、恢复、仓库副本、同步、巡检及发布前读 `references/sync.md`〔分支 sync-workflow〕。宿主安装、部署、私人追加与相应核验或规划另读 `references/sync.md`〔分支 sync-host〕。'),
    ('skills/luca-agent/references/sync.md',
     '改写提示词、规则、描述或包内文字读 `references/agent-document-writing.md`〔分支 agent-document-writing〕。新建或调整技能结构、触发、行为或校验另读 `references/agent-document-writing.md`〔分支 skill-authoring〕。'),
    ('skills/luca-agent/references/sync.md',
     '编写、退休或分层登记仓库测试，裁定预算或选择验收环境读 `references/test-authoring.md`。'),
    ('skills/luca-agent/references/sync.md',
     '先读 `references/sync.md`〔分支 sync〕与 `references/sync.md`〔分支 sync-workflow〕，按入口加载宿主和所有涉及的运行端安装分支。涉及经验目录另读 `references/runtime-host.md`〔分支 host-memory〕。'),
    ('skills/luca-agent/references/sync.md',
     'Paseo 逐网关用 tools/link-install.py 的 --render-paseo-profile-prompts 取声明、两个 LF 和完整原文'),
    ('skills/luca-agent/references/memory-common.md',
     'Minis 先读 `references/minis-memory.md`〔分支 minis-memory〕，宿主经验日志先读 `references/runtime-host.md`〔分支 host-memory〕，规划与审查同样适用。'),
    ('skills/luca-agent/references/memory-common.md',
     '写入、整理、更正、固化及其规划审查，或遇日志约 100 KiB、注入截断和容量判断，另读 `references/memory-common.md`〔分支 maintenance〕。'),
    ('skills/luca-agent/references/memory-common.md',
     '整理、更正、固化及其规划审查、整理更正后下次写入、日志约 100 KiB 或注入截断，另读 `references/memory-common.md`〔分支 correction〕。'),
    ('skills/luca-agent/references/minis.md',
     '配置、助理、技能登记和会话归组读 `references/minis.md`〔分支 minis-configuration〕。编辑、工具异常或运行时行为读 `references/minis.md`〔分支 minis-runtime〕，卸载、会话回读、文件定位、挂载和交接加 `references/minis.md`〔分支 minis-runtime-context〕，设备能力、原生查询、进程、调度和排障加 `references/minis.md`〔分支 minis-runtime-device〕。'),
    ('skills/luca-agent/references/minis-memory.md',
     '写入和回读先读 `references/minis.md`〔分支 minis〕与 `references/minis.md`〔分支 minis-runtime〕。'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '跨父轮按已加载的 `luca-core/references/review.md`〔分支 delegation-lead〕约定首检、复查与降级'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '首检、复查、结束父轮前与降级按已加载的 `luca-core/references/review.md`〔分支 delegation-lead〕'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '先按 `luca-core` 核分工、授权与独审资格，完整读 `references/runtime-paseo.md`〔分支 paseo-startup〕及 `references/runtime-paseo.md`〔分支 paseo-evidence〕。'),
    ('skills/luca-agent/references/runtime-paseo.md',
     'Claude 角色另读 `references/runtime-claude.md`〔分支 claude-install〕及其运行端前置。'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '定位或创建工作区读 `references/runtime-paseo.md`〔分支 paseo-workspace〕，预计大上下文读 `references/runtime-paseo.md`〔分支 paseo-long〕。'),
    ('skills/luca-agent/references/runtime-paseo.md',
     'SDK 选择、创建、验收或恢复另读 `references/runtime-paseo.md`〔分支 paseo-sdk〕。'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '拟同步等待先读 `references/runtime-paseo.md`〔分支 paseo-wait〕。'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '需安排检查读 `references/runtime-paseo.md`〔分支 paseo-heartbeat〕。'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '追问、断流或投递不明读 `references/runtime-paseo.md`〔分支 paseo-follow〕。'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '读取 SDK 会话状态或活动、用 SDK 等待或取证时，合读 `references/runtime-paseo.md`〔分支 paseo-dispatch〕。'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '先读 `references/runtime-paseo.md`〔分支 paseo-evidence〕并核本机入口与认证。'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '从 `luca-core` 恢复，完整读 `references/runtime-paseo.md`〔分支 paseo-evidence〕，子任务另走派发分支。'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '先读 `references/runtime-paseo.md`〔分支 paseo-operations〕。'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '升级当前 daemon 先经 `luca-work` 核环境、Node、Relay 和恢复'),
    ('skills/luca-agent/references/runtime-paseo.md',
     '认证和会话查询先读 `references/runtime-paseo.md`〔分支 paseo-evidence〕。'),
    ('skills/luca-agent/references/runtime-host.md',
     '经验操作走本技能记忆入口。官方默认提示词与私人追加的接收范围及维护规则见 `references/sync.md`〔分支 sync-host〕。'),
    ('skills/luca-work/SKILL.md',
     '先完整加载 `luca-core`，按动作完整读下列资源，跨项合读。'),
    ('skills/luca-work/SKILL.md',
     '翻译、润色、改写、文章或 SEO 读 `references/prose.md`〔分支 prose〕。文字、软件 i18n 和文章核对均读 `references/prose.md`〔分支 fidelity〕。WordPress 读写发布读 `references/prose.md`〔分支 wordpress〕'),
    ('skills/luca-work/SKILL.md',
     '编写、修复、重构或审查代码（含脚本）读 `references/coding.md`〔分支 coding〕。软件本地化含 RTL、回退读 `references/coding.md`〔分支 i18n〕'),
    ('skills/luca-work/SKILL.md',
     'GitHub 仓库变更、提交、推送、远端对象、CI 或凭据读 `references/github.md`。'),
    ('skills/luca-work/SKILL.md',
     'Linux、Shell、服务、网络、容器及测试隔离读 `references/service-runtime.md`〔分支 service-runtime〕。变更、升级、回滚、Compose 或网络暴露含方案判断另完整读 `references/service-runtime.md`〔分支 service-change〕。远端落盘、备份、恢复、清理，以及批量替换、跨机、共享或同步路径的覆盖与删除读 `references/service-runtime.md`〔分支 remote-files-backup〕，SSH 或非登录命令定位读 `references/service-runtime.md`〔分支 ssh〕。'),
    ('skills/luca-work/SKILL.md',
     '执行选址、脚本运行、测试、沙箱及测速先完整加载 `luca-agent`，按当前端执行环境的触发条件，选址读 `references/execution-environment.md`〔分支 execution-environment〕，选定沙箱再读同文件〔分支 onlyboxes〕，CFST 读 `references/cfst.md`。Surge 另加载 `luca-surge`。'),
    ('skills/luca-work/SKILL.md',
     '仅查 CCHP 公开资料或离线帮助读 `references/cchp.md`〈现查资料〉。涉及实例、建议、判断副作用或其他操作先完整读取 `references/cchp.md`〔分支 cchp-common〕及指定分节。'),
    ('skills/luca-work/references/cchp.md',
     '其余 CCHP 任务先完整读 `references/cchp.md`〈CLI 与规范取证〉，再完整核读其中指定的官方技能入口和命中资源。'),
    ('skills/luca-work/references/cchp.md',
     '先完整读 `references/cchp.md`〈现查资料〉。实例操作须核对应的 CLI 和服务端契约'),
    ('skills/luca-work/references/service-runtime.md',
     '先完整读 `references/service-runtime.md`〔分支 service-runtime〕。'),
    ('skills/luca-work/references/service-runtime.md',
     'CCHP 按 `references/cchp.md`〔分支 cchp-common〕及〈部署与升级〉。'),
    ('skills/luca-work/references/service-runtime.md',
     '从 `luca-agent` 入口核当前端远端工作目录。'),
    ('skills/luca-work/references/service-runtime.md',
     '从 `luca-agent` 入口核当前端连接清单'),
    ('skills/luca-work/references/cfst.md',
     '从 `luca-agent` 入口核 Minis 当前执行环境及网络路径。'),
    ('skills/luca-work/references/cfst.md',
     '先完整加载 `luca-surge`，预检引擎、VPN 与 Suspend。'),
    ('skills/luca-work/references/execution-environment.md',
     '从 `luca-agent` 入口读当前端执行环境'),
    ('skills/luca-work/references/execution-environment.md',
     '选定沙箱后完整读 `references/execution-environment.md`〔分支 onlyboxes〕。'),
    ('skills/luca-work/references/execution-environment.md',
     '先完整读 `references/execution-environment.md`〔分支 execution-environment〕。'),
    ('skills/luca-surge/SKILL.md',
     '先完整加载 `luca-core`。默认 iOS。'),
    ('skills/luca-surge/SKILL.md',
     '判断命令方案、选择命令、查语法、key-path 或响应字段时，先完整读 `references/command-reference.md`〔分支 command-reference〕'),
    ('skills/luca-surge/SKILL.md',
     '使用本包的 CLI、HTTP API 或 policy-descriptor 助手，或判读、整理、分享其输出前，完整读 `references/command-reference.md`〔分支 output-safety〕'),
    ('skills/luca-surge/SKILL.md',
     '依赖 Surge 联网、代理、DNS、脚本或 API 时，先完整读 `references/command-reference.md`〔分支 engine-check〕并预检。'),
    ('skills/luca-surge/SKILL.md',
     '配置核对、设计、修改、验证或模块推送前，完整读 `references/command-reference.md`〔分支 profile-config〕'),
    ('skills/luca-surge/SKILL.md',
     '纯文档和本桥离线帮助不连接实例，不跑 `version`。本桥本地帮助先按 §5 读命令参考和输出安全'),
    ('skills/luca-surge/SKILL.md',
     '判断在线操作方案、观测或变更（CLI、HTTP API 或脚本）之前，完整读 `references/command-reference.md`〔分支 platform-compatibility〕'),
    ('skills/luca-surge/SKILL.md',
     '分节读取、编辑、恢复或相关方案判断之前，完整读 `references/http-api.md`〔分支 http-sections〕及其共同前置'),
    ('skills/luca-surge/SKILL.md',
     '本技能包运行资料维护、安装、验收、取源、追新、打包、投递或恢复前，完整读 `references/SOURCE.md`〈共同前置〉及〈来源与许可范围〉'),
    ('skills/luca-surge/SKILL.md',
     '涉及传输、认证或 --check 先完整读 `references/command-reference.md`〔分支 controller-cli〕'),
    ('skills/luca-surge/SKILL.md',
     'Controller 不可用、需 /v1/*、Metrics 或描述符助手时，先完整读 `references/http-api.md`〔分支 http-api〕及命中分支'),
    ('skills/luca-surge/SKILL.md',
     '路由、DNS、临时规则及清理、多帧、性能、Tailscale 或 WireGuard 读 `references/command-reference.md`〔分支 diagnostics〕'),
    ('skills/luca-surge/SKILL.md',
     'CoreDevice/RSD、RemotePairing 或同机回环另读 `references/command-reference.md`〔分支 diagnostics-coredevice〕及前置'),
    ('skills/luca-surge/SKILL.md',
     'Mac 插件开发或配置读 `references/plugin-authoring.md`'),
    ('skills/luca-surge/SKILL.md',
     '版本或语义敏感时读 `references/official-sources.md`，缺证停该项'),
    ('skills/luca-surge/references/SOURCE.md',
     '取源、构包或部署前从 `luca-core` 入口完整读取安全和同步分支，落盘另读写入安全。'),
    ('skills/luca-surge/references/SOURCE.md',
     '时效事实按 `references/official-sources.md` 核。'),
    ('skills/luca-surge/references/SOURCE.md',
     '部署限已合并且独审通过版本。从 `luca-core` 入口读同步流程'),
    ('skills/luca-surge/references/http-api.md',
     '分节读取、编辑、恢复或方案判断先完整读 `references/http-api.md`〔分支 http-sections〕。测未配置节点、使用描述符助手或查询 Metrics 前，另完整读 `references/http-api.md`〔分支 http-probes〕。'),
    ('skills/luca-surge/references/http-api.md',
     '先完整读 `references/http-api.md`〔分支 http-api〕。'),
    ('skills/luca-surge/references/http-api.md',
     '先完整读 `references/http-api.md`〔分支 http-api〕及 `references/command-reference.md`〔分支 platform-compatibility〕'),
    ('skills/luca-surge/references/command-reference.md',
     '连接、认证、编码先完整读 `references/command-reference.md`〔分支 controller-cli〕'),
    ('skills/luca-surge/references/command-reference.md',
     '路由、DNS、临时规则、性能或隧道先完整读 `references/command-reference.md`〔分支 diagnostics〕'),
    ('skills/luca-surge/references/command-reference.md',
     '分节读取、编辑、恢复先完整读 `references/http-api.md`〔分支 http-api〕 和 `references/http-api.md`〔分支 http-sections〕'),
    ('skills/luca-surge/references/command-reference.md',
     '修改捕获会话参数前另完整读 `references/command-reference.md`〔分支 command-inspection〕'),
    ('skills/luca-surge/references/command-reference.md',
     '推前先完整加载 `luca-work` 并按 GitHub 入口核凭据管道窄例外。'),
    ('skills/luca-surge/references/command-reference.md',
     '分节读取和安全写入按 `references/http-api.md`〔分支 http-api〕 和 `references/http-api.md`〔分支 http-sections〕。'),
    ('skills/luca-surge/references/command-reference.md',
     'CoreDevice/RSD、RemotePairing 或同机回环另完整读 `references/command-reference.md`〔分支 diagnostics-coredevice〕。'),
    ('skills/luca-surge/references/command-reference.md',
     '先完整读取 `references/command-reference.md`〔分支 diagnostics〕。'),
    ('prompt/DISPATCH.md',
     '专业任务、操作或经验评估前，先完整加载 `luca-core`'),
    ('prompt/DISPATCH.md',
     '评估前必须完整加载 `luca-agent`'))
# 合并资源的分支指针：`references/x.md`〔分支 y〕或 [文字](x.md#branch-y)；目标须有锚点及 BEGIN/END 定界。
BRANCH_PTR_RE = re.compile(r'`?((?:luca-[a-z0-9-]+/)?references/[A-Za-z0-9_./-]+\.md)`?〔分支 ([A-Za-z0-9_-]+)〕')
BRANCH_LINK_RE = re.compile(r'\]\(([A-Za-z0-9_.-]+\.md)#branch-([A-Za-z0-9_-]+)\)')
# Whole official files are not runtime resources; plugin-authoring.md is now self-authored.
RETIRED_RESOURCES = ('skills/luca-surge/references/upstream-SKILL.md',
                     'skills/luca-surge/references/upstream-command-reference.md',
                     'skills/luca-surge/assets/logo.png')
PLATFORM_WORD_RE = re.compile(r'(?<![A-Za-z])(?:Minis|iSH|LobeHub|OnlyBoxes)(?![A-Za-z])'
                              r'|/var/minis|minis://|subagent_task|max_minutes')
PLATFORM_WORD_ALLOWED = (
    'skills/luca-work/references/execution-environment.md',
    'skills/luca-work/references/cfst.md',
    'skills/luca-surge/references/command-reference.md',
    'skills/luca-surge/references/SOURCE.md',
    'skills/luca-surge/references/official-sources.md',
)
# __OBLIGATIONS__
OBLIGATIONS = (
    ('skills/luca-surge/references/command-reference.md', '## 实例预检与异常'),
    ('skills/luca-surge/references/command-reference.md', '## 配置核对与交付'),
    ('skills/luca-surge/references/command-reference.md', '## 运行数据、日志与事件'),
    ('skills/luca-surge/references/command-reference.md', '## 变更与隐含影响'),
    ('skills/luca-surge/references/command-reference.md', '## 桥接输出'),
    ('skills/luca-surge/references/command-reference.md', '## 平台与协议门槛'),
    ('skills/luca-agent/references/runtime-paseo.md', '## 启动布局与鉴权'),
    ('skills/luca-agent/references/runtime-paseo.md', '## SDK 角色入口与验收'),
    ('skills/luca-agent/references/runtime-paseo.md', '## 同步等待'),
    ('skills/luca-agent/references/runtime-paseo.md', '## 状态与活动取证'),
    ('skills/luca-agent/references/runtime-paseo.md', '## 子会话接续与恢复'),
    ('skills/luca-agent/references/runtime-paseo.md', '## 主会话接续'),
    ('skills/luca-agent/references/runtime-paseo.md', '## 工作区定位与创建'),
    ('skills/luca-agent/references/runtime-paseo.md', '## 观测台'),
    ('skills/luca-work/references/cchp.md', '## CLI 与规范取证'),
    ('skills/luca-work/references/cchp.md', '## 管理入口'),
    ('skills/luca-work/references/cchp.md', '## 安全与认证'),
    ('skills/luca-work/references/cchp.md', '## 隐私过滤'),
    ('skills/luca-agent/SKILL.md', '## 运行端'),
    ('skills/luca-agent/references/runtime-minis.md', '## 派发通道'),
    ('skills/luca-agent/references/runtime-minis.md', '## 执行环境'),
    ('skills/luca-core/references/review.md', '## 审查'),
    ('skills/luca-core/references/review.md', '## 任务归属'),
    ('skills/luca-core/references/review.md', '## 受派：执行与回传'),
    ('skills/luca-core/references/review.md', '## 受派停查'),
    ('skills/luca-core/references/review.md', '## Git 提交署名'),
    ('skills/luca-work/SKILL.md', '## 分支'),
    ('skills/luca-work/SKILL.md', '## 资源与触发'),
    ('skills/luca-agent/references/minis.md', '## 配置接口'),
    ('skills/luca-agent/references/minis.md', '## 上下文与目录'),
    ('skills/luca-core/SKILL.md', '## 执行闭环'),
    ('skills/luca-core/SKILL.md', '## 路由'),
    ('skills/luca-core/SKILL.md', '## 子代理角色与派发'),
    ('skills/luca-core/references/execution.md', '## 执行闭环'),
    ('skills/luca-core/references/execution.md', '## 授权与安全'),
    ('skills/luca-core/references/execution.md', '## 写入、临时产物与清理'),
    ('skills/luca-core/references/execution.md', '## 任务专用目录清理'),
    ('skills/luca-core/references/execution.md', '## 仓库命令前'),
    ('skills/luca-agent/references/sync.md', '## 资源与触发'),
    ('skills/luca-agent/references/sync.md', '## 风险分级'),
    ('skills/luca-agent/references/sync.md', '## 同步顺序'),
    ('skills/luca-agent/references/memory-common.md', '## 检索与采用'),
    ('skills/luca-agent/references/memory-common.md', '## 写入与核验'))

class Guard:
    def __init__(self, root):
        self.root = root.resolve()
        self.hard = []; self.incomplete = []; self.soft = []

    def distribution(self, objects):
        """No source-fetch exceptions remain; normal resources must be present."""
        for obj in objects:
            if isinstance(obj, dict) and 'officialPackageResources' in obj:
                self.problem('官方取件登记已退休')
        for rel in RETIRED_RESOURCES:
            path = self.path(rel)
            if path is not None and path.exists():
                self.problem('禁止分发完整官方资源')

    def problem(self, kind, *, incomplete=False):
        (self.incomplete if incomplete else self.hard).append(kind)

    def read(self, rel):
        p = self.path(rel)
        if p is None: return None
        try: return p.read_text(encoding='utf-8')
        except (OSError, UnicodeError):
            self.problem('读取失败', incomplete=True); return None

    def path(self, rel):
        """仓库内相对路径 → Path；绝对路径、`..`、反斜杠或途经 symlink 一律拒绝。"""
        if not isinstance(rel,str) or not rel or '\\' in rel:
            self.problem('路径形态非法'); return None
        p = Path(rel)
        if p.is_absolute() or any(x in ('','.','..') for x in rel.split('/')):
            self.problem('资源引用逃逸'); return None
        q = self.root / p
        try:
            q.resolve().relative_to(self.root)
            cur = self.root
            for part in p.parts:
                cur = cur / part
                if cur.is_symlink():
                    self.problem('资源引用逃逸'); return None
        except (OSError,ValueError):
            self.problem('资源引用逃逸'); return None
        return q

    def resource(self, src, target):
        """技能内必需资源均须在仓库内存在，不再豁免官方缺件。"""
        rel = 'skills/'+target if CROSS_RESOURCE_RE.fullmatch(target) else skill_root(src)+'/'+target
        path = self.path(rel)
        if path is not None and not path.is_file():
            self.problem('资源引用断链')

    def sources(self):
        out = {}
        for top in ('skills','prompt','subagents'):
            base = self.root / top
            def err(exc): self.problem('遍历失败',incomplete=True)
            if not base.is_dir():
                self.problem('扫描范围缺失',incomplete=True); continue
            for dp, dirs, files in os.walk(base,followlinks=False,onerror=err):
                for d in list(dirs):
                    if (Path(dp)/d).is_symlink():
                        self.problem('资源引用逃逸'); dirs.remove(d)
                for fn in files:
                    if Path(fn).suffix not in ('.md','.py','.sh'): continue
                    rel=(Path(dp)/fn).relative_to(self.root).as_posix()
                    text=self.read(rel)
                    if text is not None:
                        self.platform_words(rel,text)
                        out[rel]=strip_frontmatter(text)
        if not out: self.problem('扫描范围为空',incomplete=True)
        return out

    def platform_words(self, rel, text):
        """只查技能 Markdown（含 frontmatter）；脚本中的平台协议和提示不属于规则正文。"""
        if (not rel.startswith('skills/') or not rel.endswith('.md')
                or rel.startswith('skills/luca-agent/') or rel in PLATFORM_WORD_ALLOWED):
            return
        for line, content in enumerate(text.splitlines(),1):
            for match in PLATFORM_WORD_RE.finditer(content):
                self.problem('平台词超出适配层：%s:%d: %s' % (rel,line,match[0]))

    def resources(self, objects):
        """技能包资源清单的唯一真源：登记即部署与分发面，故从登记现读。"""
        out={}
        for o in objects:
            if not isinstance(o,dict) or o.get('type')!='skill': continue
            src=o.get('source');res=o.get('resources')
            if not isinstance(src,str) or not isinstance(res,list):
                self.problem('包资源登记结构'); continue
            pkg=Path(src).parent
            if pkg.name in out:
                self.problem('技能源重复'); continue
            if any(not isinstance(r,str) or not r.startswith(pkg.as_posix()+'/') for r in res):
                self.problem('包资源不属于本包')
            out[pkg.name]={r for r in res if isinstance(r,str)}
        if not out: self.problem('资源登记不可用',incomplete=True); return None
        for entry in (self.root/'skills').glob('*/SKILL.md'):
            if entry.parent.name not in out: self.problem('技能源未登记')
        return out

    def edges(self, bodies, reg):
        """加载边、资源边与包内文件全部从正文和资源登记现读，不再有独立边登记表。"""
        load_count = resource_count = 0
        path_required_missing = 0
        for src,body in bodies.items():
            for m in LOAD_RE.finditer(body):
                load_count += 1
                if not (self.root/'skills'/m[2]/'SKILL.md').is_file():
                    self.problem('加载目标缺失')
            for target in RESOURCE_RE.findall(body):
                cross = bool(CROSS_RESOURCE_RE.fullmatch(target))
                if not own_skill(src) and not cross: continue
                resource_count += 1
                rel = 'skills/'+target if cross else skill_root(src)+'/'+target
                self.resource(src,target)
                if reg is not None and rel not in reg.get(rel.split('/')[1], ()):
                    self.problem('资源未登记')
            for target,skill in REQUIRED_LOADS:
                if target!=src: continue
                if '/' in skill:
                    # 路径形态的必需读取本身就依赖资源路径：一条资源路径都没核到时它必然缺失，
                    # 与「0 条资源路径被核对」同源，归入不完整而不是结构错误。
                    if not re.search(r'(?:先完整读取|必须完整读取)\s*`'+re.escape(skill)+r'`', body):
                        path_required_missing += 1
                elif not any(m[2]==skill and m[1] in REQUIRED_VERBS for m in LOAD_RE.finditer(body)):
                    self.problem('必需加载降级')
        # 必读片段都带资源路径，缺失与路径形态的必需读取同样计入，资源路径为空时归入不完整。
        path_required_missing += sum(fragment not in bodies.get(src,'') for src,fragment in REQUIRED_READS)
        if not load_count: self.problem("0 条加载语句被核对", incomplete=True)
        if not resource_count: self.problem("0 条资源路径被核对", incomplete=True)
        else:
            for _ in range(path_required_missing): self.problem('必需加载降级')
        for name,res in (reg or {}).items():
            pkg=self.root/'skills'/name
            for dp,dirs,files in os.walk(pkg,followlinks=False):
                for fn in files:
                    rel=(Path(dp)/fn).relative_to(self.root).as_posix()
                    if rel!='skills/'+name+'/SKILL.md' and rel not in res:
                        self.problem('包内文件未登记')
            for r in sorted(res):
                p=self.path(r)
                if p is not None and not p.is_file(): self.problem('登记的包资源缺失')

    def identities(self, objects):
        if not objects:
            self.problem('身份登记不可用',incomplete=True);return
        seen=set(); owners={}; sources=set()
        for o in objects:
            if not isinstance(o,dict): self.problem('身份登记结构');continue
            if set(o)-{'id','type','source','resources','ends','note','description'}:
                self.problem('身份登记结构');continue
            name=o.get('id');src=o.get('source');kind=o.get('type');ends=o.get('ends')
            if not isinstance(name,str) or not name or name in seen:
                self.problem('身份重复或缺失');continue
            seen.add(name)
            if name in {f'subagents/{role}.md' for role in ('IMPLEMENT','REVIEW')}:
                desc=o.get('description')
                if kind!='subagent' or not isinstance(desc,str) or not desc or desc!=desc.strip():
                    self.problem('专业角色描述缺失或格式错误')
            elif 'description' in o:
                self.problem('非专业角色不得登记描述')
            if kind not in ('skill','prompt','subagent') or not isinstance(ends,dict):
                self.problem('身份登记结构');continue
            text=self.read(src)
            if text is None: self.problem('身份源缺失');continue
            if src in sources: self.problem('身份源重复')
            sources.add(src)
            if kind=='skill':
                fm=text.split('---',2)
                m=re.search(r'^name:\s*[\'\"]?([a-z0-9-]+)[\'\"]?\s*$',fm[1],re.M) if len(fm)==3 and fm[0]=='' else None
                if m is None or m[1]!=name or Path(src).parent.name!=name:
                    self.problem('身份与技能源不一致')
                if src!='skills/'+name+'/SKILL.md':
                    self.problem('身份源不符')
            elif src!=name:
                self.problem('身份源不符')
            if not isinstance(o.get('resources'),list) or (kind!='skill' and o.get('resources')):
                self.problem('资源登记结构')
            end_keys=set(ends)
            if not {'repo','minis'}|set(HOST_ENDS)<=end_keys or end_keys-({'repo','minis'}|set(HOST_ENDS)|{'claude'}):
                self.problem('身份端结构');continue
            for end in ('repo','minis')+HOST_ENDS:
                v=ends.get(end)
                if not isinstance(v,dict) or not isinstance(v.get('present'),bool):
                    self.problem('身份端结构');continue
                if not v['present']:
                    if end=='repo':self.problem('仓库身份缺位')
                    if set(v)!={'present'}:
                        self.problem('缺位身份冲突')
                    continue
                if end in HOST_ENDS:
                    self.host_identity(end,kind,name,src,v,owners)
                    continue
                if end=='repo':
                    if set(v)!={'present'}:
                        self.problem('身份端结构')
                    continue
                if end=='minis':
                    if kind=='skill':
                        if set(v)!={'present','kind','path'} or v.get('kind')!='file' or v.get('path')!='/var/minis/skills/'+name+'/SKILL.md':
                            self.problem('Minis 身份路径冲突')
                    elif kind=='prompt':
                        if set(v)!={'present','kind','field','alsoFile'} or v.get('kind')!='field' or v.get('field')!='soul.body' or v.get('alsoFile')!='/var/minis/memory/SOUL.md':
                            self.problem('prompt 生效字段或文件冲突')
                    elif kind=='subagent':
                        if (set(v)!={'present','kind','field'} or v.get('kind')!='field'
                                or not isinstance(v.get('field'),str)
                                or not re.fullmatch(r'subagents\.(?:general|[A-Fa-f0-9-]{36})\.instructions',v['field'])):
                            self.problem('子代理字段形态')
                    endpoint=v.get('path') if kind=='skill' else v.get('field')
                    if isinstance(endpoint,str) and endpoint:
                        key=(end,endpoint)
                        if key in owners and owners[key]!=name: self.problem('Minis 身份多占')
                        owners[key]=name
            if 'claude' in ends: self.claude_identity(kind,name,src,ends['claude'],owners)
    def claude_identity(self, kind, name, src, value, owners):
        """claude 是可选宿主端：缺键即缺位；出现时只接受 skill 软链与 prompt/DISPATCH.md 的 claude-main 生成文件。"""
        if not isinstance(value,dict) or not isinstance(value.get('present'),bool):
            self.problem('身份端结构');return
        if not value['present']:
            if set(value)!={'present'}: self.problem('宿主端身份种类冲突')
            return
        if kind=='skill':
            want=('link',None,['~/.claude/skills/'+name],{'present','kind','paths'})
        elif kind=='prompt' and name=='prompt/DISPATCH.md':
            want=('generated','claude-main',['~/.claude/CLAUDE.md'],{'present','kind','paths','renderer'})
        else:
            self.problem('宿主端对象不支持');return
        self.host_target(kind,name,want[0],want[1],want[2],want[3],value,owners)
    def host_identity(self, end, kind, name, src, value, owners):
        """宿主端使用完整文件的软链或生成文件；按当前允许键、精确路径、来源和 renderer 严格校验。"""
        if not isinstance(value,dict) or not isinstance(value.get('present'),bool):
            self.problem('身份端结构');return
        if not value['present']:
            if set(value)!={'present'}: self.problem('宿主端身份种类冲突')
            return
        if end=='paseo':
            self.problem('宿主端对象不支持');return
        if kind=='skill':
            want='link';renderer=None
            paths=['~/.agents/skills/'+name] if end=='codex' else ['~/.claude/skills/'+name]
            keys={'present','kind','paths'}
        elif kind=='prompt' and name=='prompt/DISPATCH.md':
            want='generated';renderer='codex-main' if end=='codex' else 'claude-main'
            paths=['~/.codex/AGENTS.md'] if end=='codex' else ['~/.claude/CLAUDE.md']
            keys={'present','kind','paths','renderer'}
        else:
            self.problem('宿主端对象不支持');return
        self.host_target(kind,name,want,renderer,paths,keys,value,owners)
    def host_target(self, kind, name, want_kind, renderer, expected_paths, allowed_keys, value, owners):
        if set(value)!=allowed_keys:
            self.problem('宿主端身份种类冲突');return
        if value.get('kind')!=want_kind or (renderer is not None and value.get('renderer')!=renderer):
            self.problem('宿主端身份种类冲突');return
        paths=value.get('paths')
        if (not isinstance(paths,list) or not paths or any(not isinstance(p,str)
                or not p.startswith('~/') or '\\' in p
                or any(c in ('','.','..') for c in p[2:].split('/')) for p in paths)):
            self.problem('宿主端路径形态');return
        for path in paths:
            key=('host',path)
            if key in owners and owners[key]!=name:self.problem('宿主端身份多占')
            owners[key]=name
        if paths!=expected_paths:
            self.problem('宿主端身份种类冲突')

    def branches(self,bodies):
        for src,body in bodies.items():
            targets=[('skills/'+f if CROSS_RESOURCE_RE.fullmatch(f) else skill_root(src)+'/'+f,b)
                     for f,b in BRANCH_PTR_RE.findall(body)]
            targets+=[(str(Path(src).parent/f),b) for f,b in BRANCH_LINK_RE.findall(body)]
            for rel,name in targets:
                text=bodies.get(rel,'')
                span='<!-- BEGIN %s -->'%name, '<!-- END %s -->'%name
                # 分支须有锚点，且 BEGIN/END 各出现一次并成对（BEGIN 在 END 之前）。
                if ('<a id="branch-%s"></a>'%name not in text or text.count(span[0])!=1
                        or text.count(span[1])!=1 or text.find(span[0])>text.find(span[1])):
                    self.problem('分支指针失效')

    def obligations(self,bodies):
        for src,heading in OBLIGATIONS:
            body=bodies.get(src)
            if body is None:
                self.problem('义务块来源缺失',incomplete=True);continue
            lines=body.splitlines(); hits=[i for i,x in enumerate(lines) if x==heading]
            if len(hits)!=1:
                self.problem('义务块缺失或重复');continue
            i=hits[0]+1;j=i
            while j<len(lines) and not lines[j].startswith('#'): j+=1
            if not any(x.strip() for x in lines[i:j]): self.problem('义务块为空')

    def run(self):
        raw=self.read(REGISTRY)
        try: doc=json.loads(raw) if raw is not None else None
        except (ValueError,TypeError): doc=None
        objects=doc.get('objects') if isinstance(doc,dict) else None
        if not isinstance(objects,list): objects=[]
        self.distribution(objects)
        bodies=self.sources();reg=self.resources(objects);self.edges(bodies,reg)
        self.identities(objects);self.branches(bodies);self.obligations(bodies)
        for k in self.hard: print('[结构错误] '+k)
        for k in self.incomplete: print('[检查不完整] '+k)
        for k in self.soft: print('[提示] '+k)
        rc=1 if self.hard else 3 if self.incomplete else 2 if self.soft else 0
        print('[R1] '+('无问题（仅结构，不证明正文无弱化）' if rc==0 else '结构检查未通过'))
        return rc

def strip_frontmatter(text):
    lines=text.split('\n')
    if lines and lines[0].rstrip('\r')=='---':
        for i in range(1,len(lines)):
            if lines[i].rstrip('\r')=='---': return '\n'.join(lines[i+1:])
    return text

def own_skill(src): return bool(re.match(r'^skills/luca-[a-z0-9-]+/',src))
def skill_root(src): return '/'.join(src.split('/')[:2])
if __name__=='__main__': sys.exit(Guard(ROOT).run())
