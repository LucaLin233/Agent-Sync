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
LOAD_RE = re.compile(r'(先加载|先完整加载|另加载|必须加载|必须完整加载|一律加载|按需加载|条件加载)\s*`?(luno-[a-z0-9-]+|cchp)(?![a-z0-9/-])`?')
REQUIRED_VERBS = {'先加载','先完整加载','必须加载','必须完整加载','一律加载'}
RESOURCE_RE = re.compile(r'`((?:luno-[a-z0-9-]+/)?references/[A-Za-z0-9_./-]+)`')
CROSS_RESOURCE_RE = re.compile(r'luno-[a-z0-9-]+/references/[A-Za-z0-9_./-]+\Z')
REGISTRY = 'tools/sync-targets.json'
HOST_ENDS = ('codex','paseo')
# 「必须加载」的入口义务：正文只写动词，被改成条件加载时无法自证，故保留原有必需加载行。
REQUIRED_LOADS = (('subagents/minis-general-fallback.md', 'luno-core'),
                  ('prompt/DISPATCH.md', 'luno-core'),
                  ('prompt/DISPATCH.md', 'luno-platform'),
                  ('subagents/IMPLEMENT.md', 'luno-core'),
                  ('subagents/DEPLOY.md', 'luno-core'),
                  ('subagents/DEPLOY.md', 'luno-platform'),
                  ('subagents/DEPLOY.md', 'luno-ops'),
                  ('subagents/REVIEW.md', 'luno-core'),
                  ('subagents/INVESTIGATE.md', 'luno-core'),
                  ('subagents/INVESTIGATE.md', 'luno-platform'),
                  ('subagents/INVESTIGATE.md', 'luno-ops'),
                  ('subagents/WRITE.md', 'luno-core'),
                  ('skills/luno-core/SKILL.md', 'luno-platform'),
                  ('skills/luno-core/SKILL.md', 'references/review.md'),
                  ('skills/luno-core/references/execution.md', 'luno-core'))
# 必读入口：分支触发、端判定与合用指针按原句片段核对，漏掉、改为可选或
# 改写判定时报必需加载降级；措辞有意改动时同步更新这里。
REQUIRED_READS = (
    ('subagents/DEPLOY.md',
     '读取命中的分支时，输出从 BEGIN 到 END 的全部连续正文。'),
    ('subagents/INVESTIGATE.md',
     '读取命中的分支时，输出从 BEGIN 到 END 的全部连续正文。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     'paseo-dispatch 与 paseo-resume 共读〈共同前置〉'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '触发检查时，先按〈状态与活动取证〉选择可限定字段和范围的入口，在已核服务器按原 `agentId` 和轮次核对状态。只有状态不足且活动入口满足相同条件时，才读取最少的相关活动。'),
    ('skills/luno-surge/SKILL.md',
     '判断命令方案、选择命令、查语法、key-path 或响应字段时，先完整读 `references/command-reference.md`〔分支 command-reference〕'),
    ('skills/luno-surge/SKILL.md',
     '使用本包的 CLI、HTTP API 或 policy-descriptor 助手，或判读、整理、分享其输出前，完整读 `references/command-reference.md`〔分支 output-safety〕'),
    ('skills/luno-surge/SKILL.md',
     '依赖 Surge 联网、代理、DNS、脚本或 API 时，先完整读 `references/command-reference.md`〔分支 engine-check〕并预检。'),
    ('skills/luno-surge/SKILL.md',
     '配置核对、设计、修改、验证或模块推送前，完整读 `references/command-reference.md`〔分支 profile-config〕。'),
    ('skills/luno-surge/SKILL.md',
     '纯文档和本桥离线帮助不连接实例，不跑 `version`。本桥本地帮助先按 §5 读命令参考和输出安全'),
    ('skills/luno-surge/SKILL.md',
     '判断在线操作方案、观测或变更（CLI、HTTP API 或脚本）之前，完整读 `references/command-reference.md`〔分支 platform-compatibility〕'),
    ('skills/luno-surge/SKILL.md',
     '分节读取、编辑、恢复或相关方案判断之前，完整读 `references/http-api.md`〔分支 http-sections〕及其共同前置'),
    ('skills/luno-surge/SKILL.md',
     '本技能包运行资料维护、安装、验收、取源、追新、打包、投递或恢复前，完整读 `references/SOURCE.md`〈共同前置〉及〈来源与许可范围〉'),
    ('skills/luno-surge/references/SOURCE.md',
     '取源、构包或部署前完整读取 `luno-core/references/execution.md`〔分支 safety〕、`luno-core/references/sync.md`〔分支 sync〕'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '读取 SDK 会话状态或活动、用 SDK 等待或取证前，另须完整读 `references/runtime-paseo.md`〔分支 paseo-evidence〕及其派发前置；无安全入口不采纳、不接续。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '选择、创建、验收或恢复 SDK 角色前，先完整读 `references/runtime-paseo.md`〔分支 paseo-evidence〕。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '- 安装、迁移、核查启动布局、私人追加或登录鉴权前，另完整读 `references/runtime-paseo.md`〔分支 paseo-startup〕。'),
    ('skills/luno-platform/SKILL.md',
     '- 核对 Paseo 的安装、迁移、角色启动布局、私人追加或登录鉴权前，完整读取 `references/runtime-paseo.md`〔分支 paseo-startup〕。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '拟同步等待时，在选定入口或派发前先完整读 `references/runtime-paseo.md`〔分支 paseo-wait〕。'),
    ('skills/luno-platform/references/cchp.md',
     '其余 CCHP 任务先完整读 `references/cchp.md`〈CLI 与规范取证〉，再完整核读其中指定的官方技能入口和命中资源。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '派发、跟进和恢复前，先完整读 `references/runtime-paseo.md`〈状态与活动取证〉。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '查询会话状态、活动或历史前，先完整读 `references/runtime-paseo.md`〈状态与活动取证〉。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '使用本机等待入口前完整读 `references/runtime-paseo.md`〈本机入口与认证〉'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '桌面前台迁移验收先完整读 `references/runtime-paseo.md`〔分支 paseo-dispatch〕'),
    ('skills/luno-core/SKILL.md',
     '受派方另完整读取 `references/review.md`〔分支 assignment〕'),
    ('skills/luno-core/references/sync.md',
     '另读 `references/agent-document-writing.md`〔分支 skill-authoring〕'),
    ('skills/luno-ops/SKILL.md',
     '另完整读 `references/service-runtime.md`〔分支 service-change〕'),
    ('skills/luno-ops/references/service-runtime.md',
     '先完整读 `references/service-runtime.md`〔分支 service-runtime〕'),
    ('skills/luno-platform/SKILL.md',
     '先完整读取 `references/cchp.md`〔分支 cchp-common〕'),
    ('skills/luno-platform/references/cchp.md',
     '先完整读 `references/cchp.md`〈现查资料〉'),
    ('skills/luno-surge/references/http-api.md',
     '另完整读 `references/http-api.md`〔分支 http-probes〕'),
    ('skills/luno-core/references/execution.md',
     '涉及页面布局、视觉层级或主要交互时，先完整读取 `references/execution.md`〔分支 page〕。'),
    ('skills/luno-core/SKILL.md',
     '普通问答不因本条单独加载派发规则。需判断是否委派或任务归属时，或制稿、改稿、实施、实际派发、受派或正式独立判断前，先完整读取 `references/review.md`〔分支 delegation〕'),
    ('skills/luno-core/SKILL.md',
     '负责人在组织或跟进实际派发前另完整读取 `references/review.md`〔分支 delegation-lead〕，仅判定任务归属不因此加载负责人分支'),
    ('skills/luno-core/SKILL.md',
     '写 Git 提交前另完整读取 `references/review.md`〔分支 git-signing〕'),
    ('skills/luno-core/references/review.md',
     '负责人先完整读取 `references/review.md`〔分支 delegation〕'),
    ('skills/luno-core/references/sync.md',
     '判定署名身份前完整读取 `luno-core/references/review.md`〔分支 git-signing〕'),
    ('skills/luno-platform/references/minis.md',
     '派发前完整读取 `luno-core/references/review.md`〔分支 delegation〕 和 `luno-core/references/review.md`〔分支 delegation-lead〕'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '负责人另完整读取 `luno-core/references/review.md`〔分支 delegation-lead〕'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '跟进按 `luno-core/references/review.md`〔分支 delegation-lead〕'),
    ('skills/luno-platform/SKILL.md',
     '观测台任务另完整读取 `references/runtime-paseo.md`〔分支 paseo-observatory〕'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '观测台查询、清点、登记、反馈、关项判断、回读或调用其插件 RPC 前，另完整读取 `references/runtime-paseo.md`〔分支 paseo-observatory〕'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '先完整读取 `references/runtime-paseo.md`〔分支 paseo-operations〕'),
    ('skills/luno-platform/SKILL.md', '按当前端完整读取对应资源：'),
    ('skills/luno-platform/SKILL.md', 'Minis 端（本会话由 Minis App 启动，且至少一项 App 侧通道当次可调用：App 注入的 `/var/minis/` 会话目录、`minis-*` 或 `apple-*`；仅有同名目录可读不算）读 `references/runtime-minis.md`'),
    ('skills/luno-platform/SKILL.md', 'Codex 端（宿主为 Codex CLI）读 `references/runtime-codex.md`〔分支 codex〕 和 `references/runtime-host.md`〔分支 host〕'),
    ('skills/luno-platform/SKILL.md', 'Codex 端的原生安装、迁移、技能发现、技能根查询或实际加载核验前，另完整读取 '
                                      '`references/runtime-codex.md`〔分支 codex-install〕'),
    ('skills/luno-platform/SKILL.md', 'Claude Code 端（宿主为 Claude Code）读 `references/runtime-claude.md`〔分支 claude〕 和 '
                                      '`references/runtime-host.md`〔分支 host〕'),
    # 同文件分支的按需入口：消费者删掉〔分支〕不会触发 branches()，按原句片段守住加载契约。
    ('skills/luno-platform/SKILL.md', '检索或写入宿主经验日志，或对其规划、审查前，另完整读取 '
                                      '`references/runtime-host.md`〔分支 host-memory〕'),
    ('skills/luno-platform/SKILL.md', 'Claude Code 端的安装器安装、同步、`CLAUDE.md` 渲染或角色启动核验前，另完整读取 '
                                      '`references/runtime-claude.md`〔分支 claude-install〕'),
    ('skills/luno-platform/SKILL.md', 'Paseo 按 `references/runtime-host.md`〔分支 host-memory〕'),
    ('skills/luno-platform/references/memory-common.md',
     '宿主端（Codex 或 Claude Code）的经验日志检索、写入、更正或整理及其规划、审查，另完整读取 '
     '`references/runtime-host.md`〔分支 host-memory〕'),
    ('skills/luno-platform/references/runtime-host.md',
     '另完整读取 `references/runtime-host.md`〔分支 host-memory〕'),
    ('skills/luno-platform/references/runtime-claude.md',
     '在安装、同步、渲染或核验角色启动前完整读取 `references/runtime-claude.md`〔分支 claude-install〕'),
    ('skills/luno-core/references/sync.md',
     '`luno-platform/references/runtime-host.md`〔分支 host〕、`luno-platform/references/runtime-host.md`〔分支 host-memory〕'),
    ('skills/luno-core/references/sync.md',
     '`luno-platform/references/runtime-claude.md`〔分支 claude〕与 `luno-platform/references/runtime-claude.md`〔分支 claude-install〕'),
    ('skills/luno-platform/SKILL.md', 'Codex 或 Claude Code 端通过 Paseo 派发、追问、处理子代理审批或核验角色前，'
                                      '完整读取 `references/runtime-paseo.md`〔分支 paseo-dispatch〕'),
    ('skills/luno-platform/SKILL.md', 'Paseo 的查询、管理、配置或恢复前，完整读取 '
                                      '`references/runtime-paseo.md`〔分支 paseo-operations〕'),
    ('skills/luno-platform/SKILL.md', '接续 Paseo 主会话前，完整读取 '
                                      '`references/runtime-paseo.md`〔分支 paseo-resume〕'),
    ('skills/luno-platform/references/runtime-codex.md',
     '在原生安装、迁移、技能发现、技能根查询或实际加载核验前完整读取 `references/runtime-codex.md`〔分支 codex-install〕'),
    ('skills/luno-platform/references/runtime-codex.md',
     '与 `references/runtime-host.md`〔分支 host〕 合用；Paseo 派发与接续按 `luno-platform`〈运行端〉读对应分支'),
    ('skills/luno-platform/references/runtime-host.md',
     '分别与 `references/runtime-codex.md`〔分支 codex〕、`references/runtime-claude.md`〔分支 claude〕 合用'),
    ('skills/luno-platform/references/runtime-claude.md',
     '与 `references/runtime-host.md`〔分支 host〕 合用'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '其余槽位 Codex 端按 `references/runtime-codex.md`〔分支 codex〕，Claude Code 端按 `references/runtime-claude.md`〔分支 claude〕，'
     '均与 `references/runtime-host.md`〔分支 host〕 合用'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '七个附加分支只在各自条件命中时完整读取，均与 `references/runtime-paseo.md`〔分支 paseo-dispatch〕及〈共同前置〉合读。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     'paseo-workspace、paseo-sdk、paseo-long、paseo-heartbeat、paseo-follow、paseo-wait 由 paseo-dispatch 按条件触发；paseo-evidence 见〈状态与活动取证〉及 paseo-sdk。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '定位工作区或项目、登记或克隆主检出、创建工作区或核验新工作区前，先完整读取 `references/runtime-paseo.md`〔分支 paseo-workspace〕。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '选择或使用 SDK 角色入口、按 SDK 角色验收取证或恢复该类派发前，先完整读取 `references/runtime-paseo.md`〔分支 paseo-sdk〕。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '预计审查或长时任务会跨越较大的上下文窗口时，创建会话前完整读取 `references/runtime-paseo.md`〔分支 paseo-long〕。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '父轮将结束且届时若仍无通知就需要检查时，先完整读取 `references/runtime-paseo.md`〔分支 paseo-heartbeat〕，再决定是否安排检查；未确认调度不承诺后台复查。'),
    ('skills/luno-platform/references/runtime-paseo.md',
     '追问、纠偏、续派或处理子会话断流、不透明回包、投递或执行状态不明前，完整读取 `references/runtime-paseo.md`〔分支 paseo-follow〕。先核原会话、投递和实际执行，未核清不得重发或重派。'))
# 合并资源的分支指针：`references/x.md`〔分支 y〕或 [文字](x.md#branch-y)；目标须有锚点及 BEGIN/END 定界。
BRANCH_PTR_RE = re.compile(r'`?((?:luno-[a-z0-9-]+/)?references/[A-Za-z0-9_./-]+\.md)`?〔分支 ([A-Za-z0-9_-]+)〕')
BRANCH_LINK_RE = re.compile(r'\]\(([A-Za-z0-9_.-]+\.md)#branch-([A-Za-z0-9_-]+)\)')
# Whole official files are not runtime resources; plugin-authoring.md is now self-authored.
RETIRED_RESOURCES = ('skills/luno-surge/references/upstream-SKILL.md',
                     'skills/luno-surge/references/upstream-command-reference.md',
                     'skills/luno-surge/assets/logo.png')
PLATFORM_WORD_RE = re.compile(r'(?<![A-Za-z])(?:Minis|iSH|LobeHub|OnlyBoxes)(?![A-Za-z])'
                              r'|/var/minis|minis://|subagent_task|max_minutes')
PLATFORM_WORD_ALLOWED = (
    'skills/luno-core/references/sync.md',
    'skills/luno-ops/references/execution-environment.md',
    'skills/luno-ops/references/cfst.md',
    'skills/luno-surge/references/command-reference.md',
    'skills/luno-surge/references/SOURCE.md',
    'skills/luno-surge/references/official-sources.md',
)
# __OBLIGATIONS__
OBLIGATIONS = (
    ('skills/luno-surge/references/command-reference.md', '## 实例预检与异常'),
    ('skills/luno-surge/references/command-reference.md', '## 配置核对与交付'),
    ('skills/luno-platform/references/runtime-paseo.md', '## SDK 取证边界'),
    ('skills/luno-platform/references/runtime-paseo.md', '## 同步等待'),
    ('skills/luno-platform/references/runtime-paseo.md', '## 启动布局与鉴权'),
    ('skills/luno-platform/references/cchp.md', '## CLI 与规范取证'),
    ('skills/luno-platform/references/runtime-paseo.md', '## 状态与活动取证'),
    ('skills/luno-platform/references/cchp.md', '## 管理入口'),
    ('skills/luno-platform/SKILL.md', '## Minis执行能力'),
    ('skills/luno-core/references/review.md', '## 审查'),
    ('skills/luno-authoring/SKILL.md', '## 分支'),
    ('skills/luno-platform/references/minis.md', '## 资源与触发'),
    ('skills/luno-platform/references/minis.md', '## 上下文行为'),
    ('skills/luno-ops/SKILL.md', '## 资源与触发'),
    ('skills/luno-core/references/sync.md', '## 资源与触发'),
    ('skills/luno-core/SKILL.md', '## 执行闭环'),
    ('skills/luno-core/references/execution.md', '## 执行闭环'),
    ('skills/luno-core/references/execution.md', '## 授权与安全'),
    ('skills/luno-core/SKILL.md', '## 路由'),
    ('skills/luno-core/SKILL.md', '## 子代理角色与派发'),
    ('skills/luno-core/references/review.md', '## 任务归属'),
    ('skills/luno-platform/references/memory-common.md', '## 资源与触发'))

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
                or rel.startswith('skills/luno-platform/') or rel in PLATFORM_WORD_ALLOWED):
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
            if name in {f'subagents/{role}.md' for role in
                        ('IMPLEMENT','DEPLOY','REVIEW','INVESTIGATE','WRITE')}:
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

def own_skill(src): return bool(re.match(r'^skills/luno-[a-z0-9-]+/',src))
def skill_root(src): return '/'.join(src.split('/')[:2])
if __name__=='__main__': sys.exit(Guard(ROOT).run())
