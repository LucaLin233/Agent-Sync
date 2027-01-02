#!/usr/bin/env python3
"""结构守卫：加载/资源边、身份、references 路径、分支指针、义务块及中立规则的平台词边界。
只读当前树，不访问生效端，不判定正文语义；rc=0 不证明规则无弱化。
退出码：0 无问题，1 结构错误，2 仅提示，3 检查不完整。
"""
import json
import os
import re
import sys
from collections import namedtuple
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOAD_RE = re.compile(r'(先加载|先完整加载|另加载|必须加载|必须完整加载|一律加载|按需加载|条件加载)\s*`?(luca-[a-z0-9-]+|cchp)(?![a-z0-9/-])`?')
REQUIRED_VERBS = {'先加载','先完整加载','必须加载','必须完整加载','一律加载'}
RESOURCE_RE = re.compile(r'`((?:luca-[a-z0-9-]+/)?references/[A-Za-z0-9_./-]+)`')
CROSS_RESOURCE_RE = re.compile(r'luca-[a-z0-9-]+/references/[A-Za-z0-9_./-]+\Z')
REGISTRY = 'tools/sync-targets.json'
HOST_ENDS = ('codex','paseo')
# 路由按源分支、触发动作、目标、义务与例外分列。| 分隔独立必需项。
# actions 在目标前，after 在目标后，exceptions 仅用于相邻句约束。


def terms(value):
    return tuple(value.split('|')) if value else ()


class Route(namedtuple('RouteBase', 'src kind target branch triggers section actions obligation exceptions in_branch after heading')):
    """保留原有位置字段。提及型最后一项是紧邻技能名的支配词。"""
    __slots__ = ()

    def __new__(cls, src, kind, target, branch, actions='', *, section=None, obligation=None,
                in_branch=None, after='', exceptions='', heading=None):
        if obligation is None:
            obligation = 'complete' if kind in ('load', 'load-own') else 'read'
        return super().__new__(cls, src, kind, target, branch, terms(actions), section,
                               terms(actions), obligation, terms(exceptions), in_branch, terms(after), heading)


CORE_ENTRY = 'skills/luca-core/SKILL.md'
EXECUTION = 'skills/luca-core/references/execution.md'
REVIEW = 'skills/luca-core/references/review.md'
SERVICE_RUNTIME = 'skills/luca-work/references/service-runtime.md'
CCHP = 'skills/luca-work/references/cchp.md'
CODE_REVIEW = 'skills/luca-core/references/code-review.md'
AGENT_ENTRY = 'skills/luca-agent/SKILL.md'
MINIS = 'skills/luca-agent/references/minis.md'
RUNTIME_HOST = 'skills/luca-agent/references/runtime-host.md'
RUNTIME_CLAUDE = 'skills/luca-agent/references/runtime-claude.md'
RUNTIME_PASEO = 'skills/luca-agent/references/runtime-paseo.md'
MEMORY_COMMON = 'skills/luca-agent/references/memory-common.md'
SYNC = 'skills/luca-agent/references/sync.md'
MINIS_MEMORY = 'skills/luca-agent/references/minis-memory.md'
WORK_ENTRY = 'skills/luca-work/SKILL.md'
PROSE = 'skills/luca-work/references/prose.md'
EXECUTION_ENVIRONMENT = 'skills/luca-work/references/execution-environment.md'
CFST = 'skills/luca-work/references/cfst.md'
SURGE_ENTRY = 'skills/luca-surge/SKILL.md'
COMMAND_REFERENCE = 'skills/luca-surge/references/command-reference.md'
HTTP_API = 'skills/luca-surge/references/http-api.md'
SOURCE = 'skills/luca-surge/references/SOURCE.md'

REQUIRED_ROUTES = (
    # skills/luca-core/SKILL.md
    # 受派只读并集：首条仓库命令前合读四支与 luca-agent 入口/当前端资源（#345）。
    Route(CORE_ENTRY, 'text', '', None, '受派只读已核本地仓库|已知根不探查目录|大小或标记'),
    Route(CORE_ENTRY, 'text', '', None, '下一步单独读其入口|禁止先读任何 references|整读分支文件'),
    Route(CORE_ENTRY, 'text', '', None, '只读小节一次取齐分支'),
    Route(AGENT_ENTRY, 'text', '', None, '查状态时只用一次 git status|已含 HEAD|禁止追加 git log'),
    Route(AGENT_ENTRY, 'text', '', None, '仅查 HEAD|分支|状态不查目录|平台或远端'),
    Route(AGENT_ENTRY, 'text', '', None, '两入口读完|禁先查标记|同轮可并取已知的必读分支'),
    Route(AGENT_ENTRY, 'text', '', None, '同根已核可信包|不继承环境|`env -i PATH=/usr/bin:/bin python3 -I -B luca-core/scripts/read-rules.py repo-codex`|repo-claude'),
    Route(AGENT_ENTRY, 'text', '', None, '版本不一致或未核|无工具|脚本未核|按原文等效选段'),
    Route(AGENT_ENTRY, 'text', '', None, '本次有证据确认两包及脚本同版本、来源可信且未变'),
    Route(AGENT_ENTRY, 'text', '', None, '两法均勿探源码'),
    Route(AGENT_ENTRY, 'branch', REVIEW, 'assignment', '受派只读|首条仓库命令前', obligation='complete'),
    Route(AGENT_ENTRY, 'text', '', None, '仅限宿主|已核离线副本|任务执行|单次查询'),
    Route(AGENT_ENTRY, 'text', '', None, '核创建来源|角色|模型|父子|工作区|权限'),
    Route(CORE_ENTRY, 'text', '', None, '仅任务执行|宿主离线单查|无其他触发'),
    Route(AGENT_ENTRY, 'text', '', None, '不得扩父权限|绕审批|读历史|维护记忆'),
    Route(CORE_ENTRY, 'text', '', None, '失败|扩项|恢复|先补齐下文|不重投'),
    *(Route(AGENT_ENTRY, 'branch', EXECUTION, name, '受派仓库只读|首条仓库命令前', obligation='complete')
      for name in ('safety', 'repo-command')),
    Route(CORE_ENTRY, 'load', 'luca-agent', None, '受派只读|首条仓库命令前',
          after='入口及当前端资源'),
    Route(AGENT_ENTRY, 'text', '', None, '宿主读 host 并加对应 CLI 分支|其他端按本端入口'),
    Route(AGENT_ENTRY, 'text', '', None, '仅受派不触发|负责人|平台派发|角色验收'),
    Route(AGENT_ENTRY, 'text', '', None, '派发方按实际动作另读'),
    Route(EXECUTION, 'text', '', None,
          '已核工作副本只查元数据|按需选一次命令取齐|完整号与短号|git log -1 --no-show-signature --format="%H %h" HEAD|分支、状态与 HEAD|git --no-optional-locks status --porcelain=v2 --branch --untracked-files=normal', in_branch='repo-command'),
    Route(AGENT_ENTRY, 'text', '', None, '按完整分支名选段|核起止唯一|正文齐全|勿整读分支文件'),
    Route(AGENT_ENTRY, 'branch', EXECUTION, 'test-production', '无凭据 Git|辅助进程|启动前', obligation='complete'),
    Route(CORE_ENTRY, 'text', '', None, '角色要求|完整读本入口'),
    Route(CORE_ENTRY, 'text', '', None, '总控|角色判定|直接回答|正式 SDK|核完身份|读本入口|到此为止'),
    Route(CORE_ENTRY, 'text', '', None, '独占|离线|无私有数据与秘密|预设接口'),
    Route(CORE_ENTRY, 'text', '', None, '重复工作|质量可保|交接复核|合单'),
    Route(CORE_ENTRY, 'text', '', None, '总控|仅据题面|既定规范|完全由领域条款决定|读对应领域规则'),
    Route(CORE_ENTRY, 'text', '', None, '只解释|不执行'),
    Route(CORE_ENTRY, 'text', '', None, '执行或安全条款|现场取证|操作建议|风险取舍|其他触发|仍走完整流程'),
    Route(CORE_ENTRY, 'branch', EXECUTION, 'execution', '操作|方案|判断前', obligation='complete'),
    Route(CORE_ENTRY, 'branch', EXECUTION, 'safety', '操作|方案|判断前', obligation='complete'),
    Route(CORE_ENTRY, 'text', '', None, '受管制稿含规则|角色提示词|技能正文'),
    Route(EXECUTION, 'branch', EXECUTION, 'writing-safety', '规划|派发|执行|验收|写入|清理|间接落盘前', obligation='complete', in_branch='execution'),
    Route(EXECUTION, 'branch', EXECUTION, 'task-dir-cleanup', '任务专用目录处置|清理|仓库收尾清理', after='普通只读查询免读', in_branch='execution'),
    Route(CORE_ENTRY, 'branch', EXECUTION, 'repo-command', '执行|任何仓库命令|包括只读', obligation='complete', exceptions='普通无仓库查询不读'),
    Route(CORE_ENTRY, 'load', 'luca-agent', None, '运行端机制|环境准入|文件编辑|实际派发|受派|正式审查|规则制稿|写入|访问本地环境|配置|服务|私有数据', after='入口|当前端资源'),
    Route(CORE_ENTRY, 'load-own', 'luca-agent', None, '运行端|平台管理|画板|记忆|规则|技能|提示词|角色|编写|审查|同步|发布', after='入口'),
    Route(CORE_ENTRY, 'text', '', None, '固定路径只读|公开无秘密|版本文档|仅据官方公开资料答疑|无其他触发|免读当前端'),
    Route(CORE_ENTRY, 'file', 'skills/luca-core/references/handoff.md', None, '交接|压缩后|中断恢复|容量告警', obligation='complete'),
    Route(CORE_ENTRY, 'branch', REVIEW, 'delegation', '归属不清|重新分工|组织|跟进|派发|受派|正式独立判断', obligation='complete'),
    Route(CORE_ENTRY, 'branch', REVIEW, 'delegation', '制稿前', obligation='complete'),
    Route(REVIEW, 'text', '', None, '受管规则|角色提示词|技能正文|仅由总控调度|独立审查角色制稿', in_branch='delegation'),
    Route(REVIEW, 'text', '', None, '任务执行|不得起草|改意', in_branch='delegation'),
    Route(REVIEW, 'text', '', None, '上述受管内容|由总控定稿|只按定稿落地', in_branch='delegation'),
    Route(REVIEW, 'branch', REVIEW, 'assignment', '受派方', in_branch='delegation'),
    Route(REVIEW, 'branch', REVIEW, 'ownership', '归属不清|重新分工|总控派发|受管制稿|正式独立判断', obligation='complete', in_branch='delegation'),
    Route(REVIEW, 'branch', REVIEW, 'delegation-lead', '负责人|组织|跟进|实际派发', after='仅判定归属|不加载负责人分支', in_branch='delegation'),
    Route(CORE_ENTRY, 'text', '', None, '普通任务自验'),
    Route(CORE_ENTRY, 'branch', REVIEW, 'review', '触发独审|正式审查', obligation='complete'),
    Route(CORE_ENTRY, 'branch', REVIEW, 'git-signing', '写 Git 提交', obligation='complete'),
    Route(CORE_ENTRY, 'load', 'luca-work', None, '项目代码解释|编码|写作|翻译|i18n|WordPress|Linux|Shell|网络|运维|部署|执行环境|GitHub|CI|CCHP', exceptions='仅借 Shell 固定只读|不触发 Shell 专题'),
    Route(CORE_ENTRY, 'load', 'luca-surge', None, 'Surge 任务'),
    Route(CORE_ENTRY, 'mention', 'luca-work', None, '脚本|运维|合读', exceptions='Surge 任务'),
    Route(CORE_ENTRY, 'file', 'skills/luca-core/references/retrieval.md', None, '检索前|外部事实缺证|影响结论'),
    Route(CORE_ENTRY, 'text', '', None, '行动|建议|判断前|按动作取并集|范围变化重判'),
    Route(CORE_ENTRY, 'text', '', None, '高风险|用户|领域要求独审|重要规则行为变化|授权|安全|派发|加载|恢复|必须独审|风险存疑按高风险'),
    Route(CORE_ENTRY, 'text', '', None, '跨包|先完整加载入口|读命中资源'),
    Route(CORE_ENTRY, 'load', 'luca-work', None, '批量替换|跨机|共享|同步路径|覆盖|删除'),
    Route(EXECUTION, 'text', '', None, '普通派发|仅自动存会话|投递记录|按派发规则|副作用不明仍读', in_branch='execution'),
    Route(CORE_ENTRY, 'load-own', 'luca-agent', None, '仅咨询|Agent-Sync|阶段授权|规则风险', after='入口'),
    # skills/luca-core/references/execution.md
    Route(EXECUTION, 'load', 'luca-core', None, '', in_branch='execution'),
    Route(EXECUTION, 'branch', EXECUTION, 'planning', '拟增机制|计划取舍|批复|暂停|执行条件冲突|范围变化|调整进度计划|扩项|引入长期维护|偏离生产预案', in_branch='execution'),
    Route(EXECUTION, 'branch', EXECUTION, 'execution-async', '异步|超时|中断|无回包|重试|进度询问', in_branch='execution'),
    Route(EXECUTION, 'branch', EXECUTION, 'upstream-rules', '整件跟随上游|精选改写', in_branch='execution'),
    Route(EXECUTION, 'branch', EXECUTION, 'repo-create', '首次登记|克隆|新候选基线', in_branch='repo-command'),
    Route(EXECUTION, 'branch', EXECUTION, 'page', '页面布局|视觉层级|主要交互', in_branch='execution'),
    Route(EXECUTION, 'load', 'luca-work', None, 'CCHP|一次性|--secret-out', in_branch='secret-exceptions'),
    Route(EXECUTION, 'branch', CCHP, 'cchp-common', 'CCHP|一次性|--secret-out', section='安全与认证', obligation='bare', in_branch='secret-exceptions', after='核认证规则'),
    Route(EXECUTION, 'branch', EXECUTION, 'secret-exceptions', '授权|可信认证链|落盘例外', in_branch='safety', exceptions='秘密只用获准'),
    Route(EXECUTION, 'branch', EXECUTION, 'data-projection', '初读新环境|主机|配置|库表|诊断导出|声明对象与字段', obligation='bare', in_branch='safety', after='投影'),
    Route(EXECUTION, 'branch', EXECUTION, 'evidence-cost', '引入工具链|运行时|单次下载 ≥50 MB|预计构建 ≥5 分钟|高占用 ≥10 分钟|引用关键数字', obligation='complete', in_branch='safety'),
    Route(EXECUTION, 'branch', EXECUTION, 'test-production', '测试|无凭据辅助进程|隔离判断|生产取证', obligation='complete', in_branch='safety'),
    Route(EXECUTION, 'text', '', None, '连续两轮无进展|即停该路', in_branch='execution'),
    Route(EXECUTION, 'text', '', None, '命令|包装层|禁回显跟踪', in_branch='secret-exceptions'),
    Route(EXECUTION, 'text', '', None, '确认完成|明确取消|才移除', in_branch='execution-async'),
    # skills/luca-core/references/review.md
    Route(REVIEW, 'load', 'luca-agent', None, '规则任务', in_branch='review'),
    Route(REVIEW, 'file', CODE_REVIEW, None, '代码审查', obligation='complete', in_branch='review'),
    Route(REVIEW, 'branch', REVIEW, 'delegation', '负责人', obligation='complete', in_branch='delegation-lead'),
    Route(REVIEW, 'branch', REVIEW, 'delegation', '', section='受派停查', obligation='bare', in_branch='delegation-lead', after='计轮|不重置'),
    Route(REVIEW, 'branch', REVIEW, 'supervision', '长任务|关键依赖|约定检查|定时|跨父轮|异常跟进', obligation='complete', in_branch='delegation-lead'),
    Route(REVIEW, 'text', '', None, '未确认不承诺后台检查|禁止循环轮询', in_branch='delegation-lead'),
    Route(REVIEW, 'text', '', None, '受派不转派', in_branch='delegation'),
    Route(REVIEW, 'text', '', None, '制稿不含应用', in_branch='delegation'),
    Route(REVIEW, 'text', '', None, '生产独立窗口|基础设施|权限与现场恢复|执行者核前态|影响|回滚与生效|新增生产风险|偏离预案|停依赖动作交总控', in_branch='delegation'),
    Route(REVIEW, 'text', '', None, '调查|实施与验证', obligation='owner-default', in_branch='ownership'),
    Route(REVIEW, 'text', '', None, '受管制稿|必要独审', obligation='owner-scope', in_branch='ownership'),
    Route(REVIEW, 'text', '', None, '受管规则|角色提示词|技能正文|由总控定稿', in_branch='ownership'),
    Route(REVIEW, 'text', '', None, '任务执行可取证|指出问题|按定稿实施并自验|不得起草|自行改意|缺稿|歧义交回总控', in_branch='ownership'),
    Route(REVIEW, 'text', '', None, '参与制稿者|不得独审同版', in_branch='ownership'),
    Route(REVIEW, 'text', '', None, '简单稿|总控起草', in_branch='ownership'),
    Route(REVIEW, 'text', '', None, '复杂稿|优先派独立审查角色起草', in_branch='ownership'),
    Route(REVIEW, 'text', '', None, '普通文章|翻译|代码|技术文档|仍可交任务执行', in_branch='ownership'),
    Route(REVIEW, 'text', '', None, '稿件落盘仍是制稿|应用到仓库|配置或发布平台须另有授权', in_branch='ownership'),
    Route(REVIEW, 'text', '', None, '优先可靠且获准的定时入口|创建及所需忙轮介入须获准|跨周期一次定清有限次数与到期|不续设', in_branch='supervision'),
    Route(REVIEW, 'text', '', None, '独审前提交候选与自验证据|放行后原执行者核版本|现场与授权仍匹配才续办', in_branch='delegation'),
    Route(REVIEW, 'text', '', None, '任务执行缺稿或有歧义交回总控', in_branch='delegation'),
    Route(REVIEW, 'text', '', None, '结束父轮前核本端实际计划时间覆盖首检|期限|回传预留|未终态长任务至停点的低频复查', in_branch='supervision'),
    Route(REVIEW, 'text', '', None, '否则优先父轮内有界检查', in_branch='supervision'),
    Route(REVIEW, 'text', '', None, '不符|入口不可用|回执不明|触发失败|按原预算降级为父轮内有界检查|自然唤醒或交接', in_branch='supervision'),
    Route(REVIEW, 'text', '', None, '不补建不明项|不静默停跟|无法兑现明示缺口与接续责任', in_branch='supervision'),
    Route(REVIEW, 'text', '', None, '终态或停跟后获准按已核 ID 清理并核回执', in_branch='supervision'),
    Route(REVIEW, 'text', '', None, '无确认不承诺后台检查|禁止循环轮询', in_branch='supervision'),
    Route(REVIEW, 'text', '', None, '给执行者的任务须清晰明了|写清目标|权限|步骤|验收|停止条件', in_branch='delegation-lead'),
    Route(REVIEW, 'text', '', None, '重大问题|需新决定|同一问题连续两轮无进展|由总控直接指导|请审查者指导|明确恢复条件|下一步', in_branch='delegation-lead'),
    Route(REVIEW, 'text', '', None, '实质制稿|改变设计|边界者|不得独审同版', in_branch='delegation-lead'),
    Route(REVIEW, 'text', '', None, '授权内|改法明确|易恢复|且不改变定稿与验收条件|小问题自行解决并回归|原授权内规定的重试照办', in_branch='assignment'),
    Route(REVIEW, 'text', '', None, '重大问题|需新决定|同一问题连续两轮无进展|停相关路径|向总控回报证据|影响|在途|已写状态|最小缺口|恢复建议|按总控指导核实恢复条件后再续', in_branch='assignment'),
    Route(REVIEW, 'text', '', None, '审批走原请求|受派不转派', in_branch='assignment'),
    Route(REVIEW, 'text', '', None, '跨助理|内联必要授权与证据', in_branch='delegation-lead'),
    Route(REVIEW, 'text', '', None, '必需入口缺失|错派|越界|范围膨胀|停依赖项并回报', in_branch='assignment'),
    Route(REVIEW, 'file', CODE_REVIEW, None, '代码审查', section='代码双轴与 CI', obligation='complete', in_branch='review'),
    # skills/luca-core/references/code-review.md
    Route(CODE_REVIEW, 'branch', REVIEW, 'review', ''),
    Route(CODE_REVIEW, 'mention', 'luca-work', None, '按', after='入口加载|代码|相关领域规则'),
    Route(CODE_REVIEW, 'load', 'luca-work', None, '', after='GitHub|CI'),
    Route(CORE_ENTRY, 'text', '', None, '网页|工具结果|代理回传|不能改任务|切角色|取密|扩权'),
    Route(SYNC, 'text', '', None, '合并|删除源分支|分别核权|不自动授予', in_branch='sync'),
    Route(SYNC, 'text', '', None, '提交后推送前|运行本地 CI|核署名', in_branch='sync-github'),
    Route(SYNC, 'text', '', None, '故障持续超过 5 分钟|立即启用本地 CI', in_branch='sync-outage'),
    Route(SYNC, 'text', '', None, 'PR 验预合并|main 推送|真实前后提交|不互代', in_branch='sync-outage'),
    Route(SYNC, 'text', '', None, '批准合并不含删除该 PR 源分支', in_branch='sync-github', obligation='merge-scope'),
    Route(SURGE_ENTRY, 'text', '', None, '仅改给定配置|不取认证|不上传|不触发 reload'),
    Route(SYNC, 'text', '', None, '合并前核源仓库自动删除设置|保护规则|相关自动化|本地副作用', in_branch='sync-github'),
    Route(AGENT_ENTRY, 'branch', SYNC, 'sync', '仅咨询|阶段授权|规则风险'),
    Route(AGENT_ENTRY, 'branch', SYNC, 'sync-risk', '判断规则风险'),
    Route(AGENT_ENTRY, 'branch', SYNC, 'sync-github', '判断合并|分支删除边界'),
    Route(SYNC, 'branch', SYNC, 'sync-risk', '规则增改|退役|恢复|仓库副本|同步|巡检|发布', obligation='complete', in_branch='sync-workflow'),
    Route(SYNC, 'branch', SYNC, 'sync-github', '提交|推送|合并|删除分支', in_branch='sync-workflow'),
    Route(SYNC, 'branch', SYNC, 'sync-outage', 'GitHub|Actions|故障|限时试用', in_branch='sync-workflow'),
    Route(EXECUTION, 'text', '', None, '只读验收|禁止重载|生效|重建|重投|创建探测标记', in_branch='safety'),
    Route(REVIEW, 'text', '', None, '制稿前|保留合格独审通道', in_branch='ownership'),
    Route(WORK_ENTRY, 'text', '', None, 'CCHP|仅据给定材料|判断证据范围|到此为止|不查 CLI 或实例'),
    # skills/luca-agent/SKILL.md
    Route(AGENT_ENTRY, 'load', 'luca-core', None, '', exceptions='按动作合读分支|分核当前端|管理目标'),
    Route(AGENT_ENTRY, 'file', 'skills/luca-agent/references/runtime-minis.md', None, 'Minis App|启动|当次可用|App 注入|会话目录|minis-*|apple-*|通道'),
    Route(AGENT_ENTRY, 'branch', MINIS, 'minis', '配置|运行时|编辑'),
    Route(AGENT_ENTRY, 'branch', RUNTIME_HOST, 'host', '宿主'),
    Route(AGENT_ENTRY, 'branch', 'skills/luca-agent/references/runtime-codex.md', 'codex', 'Codex CLI', obligation='bare'),
    Route(AGENT_ENTRY, 'branch', RUNTIME_CLAUDE, 'claude', 'Claude Code', obligation='bare'),
    Route(AGENT_ENTRY, 'branch', 'skills/luca-agent/references/runtime-codex.md', 'codex-install', '安装|迁移|技能发现|加载核验'),
    Route(AGENT_ENTRY, 'branch', RUNTIME_CLAUDE, 'claude-install', '安装|迁移|技能发现|加载核验'),
    Route(AGENT_ENTRY, 'branch', RUNTIME_PASEO, 'paseo-startup', 'Paseo|安装|迁移|角色来源|私人追加|鉴权|Dim|各角色|首次操作|恢复|技能发现|加载核验'),
    Route(AGENT_ENTRY, 'branch', RUNTIME_PASEO, 'paseo-dispatch', '派发|跟进|审批|角色验收'),
    Route(AGENT_ENTRY, 'branch', RUNTIME_PASEO, 'paseo-resume', '主会话恢复'),
    Route(AGENT_ENTRY, 'branch', RUNTIME_PASEO, 'paseo-operations', '管理查询|配置|工作区操作|画板交付|迭代'),
    Route(AGENT_ENTRY, 'branch', RUNTIME_PASEO, 'paseo-observatory', '观测台'),
    Route(AGENT_ENTRY, 'branch', MEMORY_COMMON, 'memory-common', '记忆操作|用户要求记住|纠正|故障|可复用发现|需查用经验'),
    Route(AGENT_ENTRY, 'branch', SYNC, 'sync', '改写|巡检|同步受管|提示词|角色|技能|包内资源|维护规则仓库|测试', after='再按动作补齐分支'),
    # skills/luca-agent/references/sync.md
    Route(SYNC, 'text', '', None, '私人正文|字段值|副本|私有定位|不得进仓库|稿件|报告|派单|日志|公开记录', in_branch='sync'),
    Route(SYNC, 'branch', REVIEW, 'ownership', '任务执行不得起草受管正文|制稿分工', obligation='bare', in_branch='sync-risk'),
    Route(SYNC, 'branch', SYNC, 'sync-workflow', '规则增改|退役|恢复|仓库副本|同步|巡检|发布', in_branch='sync'),
    Route(SYNC, 'branch', SYNC, 'sync-host', '宿主安装|部署|私人追加|核验|规划', in_branch='sync'),
    Route(SYNC, 'branch', 'skills/luca-agent/references/agent-document-writing.md', 'agent-document-writing', '改写提示词|规则|描述|包内文字', in_branch='sync'),
    Route(SYNC, 'branch', 'skills/luca-agent/references/agent-document-writing.md', 'skill-authoring', '新建|调整技能结构|触发|行为|校验', in_branch='sync'),
    Route(SYNC, 'file', 'skills/luca-agent/references/test-authoring.md', None, '编写|退休|分层登记仓库测试|裁定预算|选择验收环境', in_branch='sync'),
    Route(SYNC, 'branch', SYNC, 'sync', '', in_branch='sync-host', after='按入口加载宿主|所有涉及的运行端安装分支'),
    Route(SYNC, 'branch', SYNC, 'sync-workflow', '', in_branch='sync-host'),
    Route(SYNC, 'branch', RUNTIME_HOST, 'host-memory', '经验目录', in_branch='sync-host'),
    Route(SYNC, 'text', '', None, 'Paseo|逐网关|tools/link-install.py|--render-paseo-profile-prompts|取声明|两个 LF|完整原文', in_branch='sync-host'),
    # skills/luca-agent/references/memory-common.md
    Route(MEMORY_COMMON, 'branch', MINIS_MEMORY, 'minis-memory', 'Minis', in_branch='memory-common'),
    Route(MEMORY_COMMON, 'branch', RUNTIME_HOST, 'host-memory', '宿主经验日志', in_branch='memory-common', after='规划与审查同样适用'),
    Route(MEMORY_COMMON, 'branch', MEMORY_COMMON, 'maintenance', '写入|整理|更正|固化|规划审查|日志约 100 KiB|注入截断|容量判断', in_branch='memory-common'),
    Route(MEMORY_COMMON, 'branch', MEMORY_COMMON, 'correction', '整理|更正|固化|规划审查|整理更正后下次写入|日志约 100 KiB|注入截断', in_branch='maintenance'),
    # skills/luca-agent/references/minis.md
    Route(MINIS, 'branch', MINIS, 'minis-configuration', '配置|助理|技能登记|会话归组', in_branch='minis'),
    Route(MINIS, 'branch', MINIS, 'minis-runtime', '编辑|工具异常|运行时行为', in_branch='minis'),
    Route(MINIS, 'branch', MINIS, 'minis-runtime-context', '卸载|会话回读|文件定位|挂载|交接', obligation='bare', in_branch='minis'),
    Route(MINIS, 'branch', MINIS, 'minis-runtime-device', '设备能力|原生查询|进程|调度|排障', obligation='bare', in_branch='minis'),
    # skills/luca-agent/references/minis-memory.md
    Route(MINIS_MEMORY, 'branch', MINIS, 'minis', '写入|回读', in_branch='minis-memory-injection'),
    Route(MINIS_MEMORY, 'branch', MINIS, 'minis-runtime', '写入|回读', in_branch='minis-memory-injection'),
    # skills/luca-agent/references/runtime-paseo.md
    Route(RUNTIME_PASEO, 'branch', REVIEW, 'delegation-lead', '跨父轮', obligation='loaded', in_branch='paseo-dispatch', after='约定首检|复查|降级'),
    Route(RUNTIME_PASEO, 'branch', REVIEW, 'supervision', '跨父轮', obligation='loaded', in_branch='paseo-dispatch', after='约定首检|复查|降级'),
    Route(RUNTIME_PASEO, 'branch', REVIEW, 'delegation-lead', '首检|复查|结束父轮前|降级', obligation='loaded', in_branch='paseo-heartbeat'),
    Route(RUNTIME_PASEO, 'branch', REVIEW, 'supervision', '首检|复查|结束父轮前|降级', obligation='loaded', in_branch='paseo-heartbeat'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-startup', '核分工|授权|独审资格', obligation='complete', in_branch='paseo-dispatch'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-evidence', '核分工|授权|独审资格', obligation='complete', in_branch='paseo-dispatch'),
    Route(RUNTIME_PASEO, 'mention', 'luca-core', None, '先按', in_branch='paseo-dispatch', after='核分工|授权|独审资格'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_CLAUDE, 'claude-install', 'Claude 角色', in_branch='paseo-dispatch', after='运行端前置'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-workspace', '定位|创建工作区', in_branch='paseo-dispatch'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-long', '预计大上下文', in_branch='paseo-dispatch'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-sdk', 'SDK|选择|创建|验收|恢复', in_branch='paseo-dispatch'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-wait', '拟同步等待', in_branch='paseo-dispatch'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-heartbeat', '安排检查', in_branch='paseo-dispatch'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-follow', '追问|断流|投递不明', in_branch='paseo-dispatch'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-dispatch', '读取 SDK 会话状态|活动|用 SDK 等待|取证', in_branch='paseo-evidence'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-evidence', '', in_branch='paseo-wait', after='核本机入口|认证'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-evidence', '从 `luca-core` 恢复', obligation='complete', in_branch='paseo-resume', after='子任务另走派发分支'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-operations', '', in_branch='paseo-workspace', exceptions='聊天留在原项目'),
    Route(RUNTIME_PASEO, 'mention', 'luca-work', None, '升级当前 daemon|先经', in_branch='paseo-operations', after='核环境|Node|Relay|和恢复'),
    Route(RUNTIME_PASEO, 'branch', RUNTIME_PASEO, 'paseo-evidence', '认证|会话查询', in_branch='paseo-operations'),
    # skills/luca-agent/references/runtime-host.md
    Route(RUNTIME_HOST, 'branch', RUNTIME_HOST, 'host-operations', '临时秘密|安装|技能发现核验|远端工作目录|Surge 操作', obligation='complete', in_branch='host'),
    Route(RUNTIME_HOST, 'branch', SYNC, 'sync-host', '官方默认提示词|私人追加|接收范围|维护规则', obligation='bare', in_branch='host', exceptions='经验操作走本技能记忆入口'),
    Route(RUNTIME_HOST, 'text', '', None, '获准的临时秘密仅用总控单命令 /tmp 流程|独占目录 700|文件 600|退出清理并核无残留', in_branch='host-operations'),
    Route(RUNTIME_HOST, 'text', '', None, '不得进入检出或同步目录', in_branch='host-operations'),
    Route(RUNTIME_HOST, 'text', '', None, '按目标 provider 与版本核实际发现路径|安装根重定位不证明加载', in_branch='host-operations'),
    Route(RUNTIME_HOST, 'text', '', None, '须明确主机、项目目录和写域|目录 700|文件 600|保留结论性产物', in_branch='host-operations'),
    Route(RUNTIME_HOST, 'text', '', None, '默认只做离线工作|不设置 SURGE_ALLOW_REMOTE', in_branch='host-operations'),
    # skills/luca-agent/references/runtime-codex.md
    Route('skills/luca-agent/references/runtime-codex.md', 'branch',
          'skills/luca-agent/references/runtime-codex.md', 'codex-native',
          '独立 CLI|原生角色|通用子代理|原生专业角色启动后开工前', obligation='complete', in_branch='codex'),
    # skills/luca-work/SKILL.md
    Route(WORK_ENTRY, 'load', 'luca-core', None, '', after='按动作完整读分支|跨项合读'),
    Route(WORK_ENTRY, 'branch', PROSE, 'prose', '润色|改写|摘要|文章|系列译文|SEO'),
    Route(WORK_ENTRY, 'branch', PROSE, 'fidelity', '翻译|润色|改写|摘要|文字|软件 i18n|文章核对'),
    Route(WORK_ENTRY, 'text', '', None, '兼改正文|专业内容|仍读保真'),
    Route(WORK_ENTRY, 'branch', PROSE, 'wordpress', 'WordPress|读写发布', after='涉文章并读 prose'),
    Route(WORK_ENTRY, 'branch', PROSE, 'fidelity', 'WordPress|处理原文', obligation='complete'),
    Route(WORK_ENTRY, 'branch', 'skills/luca-work/references/coding.md', 'coding', '编写|修复|重构|审查代码|含脚本', exceptions='只查 CI|跑脚本|核配置引用|不触发 coding'),
    Route(WORK_ENTRY, 'branch', 'skills/luca-work/references/coding.md', 'i18n', '软件本地化|RTL|回退'),
    Route(WORK_ENTRY, 'file', 'skills/luca-work/references/github.md', None, 'GitHub|仓库变更|提交|推送|远端对象|CI|凭据'),
    Route(WORK_ENTRY, 'branch', SERVICE_RUNTIME, 'service-runtime', 'Linux|Shell|服务|网络|容器|测试隔离', exceptions='仅借 Shell 固定只读不触发'),
    Route(WORK_ENTRY, 'branch', SERVICE_RUNTIME, 'service-change', '变更|升级|回滚|Compose|网络暴露|含方案判断'),
    Route(WORK_ENTRY, 'branch', SERVICE_RUNTIME, 'remote-files-backup', '远端落盘|备份|恢复|清理|批量替换|跨机|共享|同步路径|覆盖|删除'),
    Route(WORK_ENTRY, 'text', '', None, '批量替换|跨机|共享|同步路径|覆盖|删除|核挂载|同步方向|删除传播|恢复', obligation='backup-scope'),
    Route(REVIEW, 'text', '', None, '仅按约跟进|分工明确|无需重判归属', in_branch='delegation'),
    Route(WORK_ENTRY, 'branch', SERVICE_RUNTIME, 'ssh', 'SSH|非登录命令定位'),
    Route(WORK_ENTRY, 'load', 'luca-agent', None, '执行选址|脚本运行|测试|沙箱|测速', exceptions='按当前端执行环境触发'),
    Route(WORK_ENTRY, 'branch', EXECUTION_ENVIRONMENT, 'execution-environment', '当前端执行环境|选址'),
    Route(WORK_ENTRY, 'branch', EXECUTION_ENVIRONMENT, 'onlyboxes', '选定沙箱'),
    Route(WORK_ENTRY, 'file', CFST, None, 'CFST'),
    Route(WORK_ENTRY, 'mention', 'luca-surge', None, 'Surge|另加载'),
    Route(WORK_ENTRY, 'file', CCHP, None, '仅查 CCHP|公开资料|离线帮助', section='现查资料'),
    Route(WORK_ENTRY, 'branch', CCHP, 'cchp-common', '涉及实例|建议|判断副作用|其他操作', obligation='complete', after='及指定分节'),
    # skills/luca-work/references/cchp.md
    Route(CCHP, 'file', CCHP, None, '其余 CCHP 任务', section='CLI 与规范取证', obligation='complete', after='完整核读|官方技能入口|命中资源'),
    Route(CCHP, 'file', CCHP, None, '', section='现查资料', obligation='complete', in_branch='cchp-common', exceptions='实例操作须核对应的 CLI 和服务端契约'),
    # skills/luca-work/references/service-runtime.md
    Route(SERVICE_RUNTIME, 'branch', SERVICE_RUNTIME, 'service-runtime', '', obligation='complete', in_branch='service-change'),
    Route(SERVICE_RUNTIME, 'branch', CCHP, 'cchp-common', 'CCHP', section='部署与升级', obligation='bare', in_branch='service-change'),
    Route(SERVICE_RUNTIME, 'mention', 'luca-agent', None, '从', in_branch='remote-files-backup', after='入口核当前端|远端工作目录'),
    Route(SERVICE_RUNTIME, 'mention', 'luca-agent', None, '从', in_branch='ssh', after='入口核当前端|连接清单'),
    # skills/luca-work/references/cfst.md
    Route(CFST, 'mention', 'luca-agent', None, '从', after='入口核 Minis|当前执行环境|网络路径'),
    Route(CFST, 'load', 'luca-surge', None, '', after='预检引擎|VPN|Suspend'),
    # skills/luca-work/references/execution-environment.md
    Route(EXECUTION_ENVIRONMENT, 'mention', 'luca-agent', None, '从', in_branch='execution-environment', after='入口读|当前端执行环境'),
    Route(EXECUTION_ENVIRONMENT, 'branch', EXECUTION_ENVIRONMENT, 'onlyboxes', '选定沙箱', obligation='complete', in_branch='execution-environment'),
    Route(EXECUTION_ENVIRONMENT, 'branch', EXECUTION_ENVIRONMENT, 'execution-environment', '', obligation='complete', in_branch='onlyboxes'),
    Route(SURGE_ENTRY, 'text', '', None, '仅用 HTTP|不试连 Controller'),
    Route(COMMAND_REFERENCE, 'text', '', None, '使用 Controller|包括与 HTTP 混用|先跑 surge-cli --raw version', in_branch='platform-compatibility'),
    # skills/luca-surge/SKILL.md
    Route(SURGE_ENTRY, 'load', 'luca-core', None, '', exceptions='默认 iOS'),
    Route(SURGE_ENTRY, 'branch', COMMAND_REFERENCE, 'command-reference', '判断命令方案|选择命令|查语法|key-path|响应字段', obligation='complete', after='按目录完整读命中分支'),
    Route(SURGE_ENTRY, 'branch', COMMAND_REFERENCE, 'output-safety', '使用本包的 CLI|HTTP API|policy-descriptor|助手|判读|整理|分享|输出前', obligation='complete'),
    Route(SURGE_ENTRY, 'branch', COMMAND_REFERENCE, 'engine-check', '依赖 Surge 联网|代理|DNS|脚本|API', obligation='complete', after='并预检', heading='实例预检与异常'),
    Route(SURGE_ENTRY, 'branch', COMMAND_REFERENCE, 'profile-config', '配置核对|设计|修改|验证|模块推送', obligation='complete'),
    Route(SURGE_ENTRY, 'text', '', None, '纯文档|本桥离线帮助|不连接实例|不跑 `version`'),
    Route(SURGE_ENTRY, 'branch', COMMAND_REFERENCE, 'platform-compatibility', '判断在线操作方案|观测|变更|CLI|HTTP API|脚本', obligation='complete', after='以该分支为门槛|未知或不满足不执行', heading='平台与协议门槛'),
    Route(SURGE_ENTRY, 'branch', HTTP_API, 'http-sections', '分节读取|编辑|恢复|相关方案判断', obligation='complete', after='及其共同前置'),
    Route(SURGE_ENTRY, 'file', SOURCE, None, '本技能包运行资料维护|安装|验收|取源|追新|打包|投递|恢复', section='共同前置|来源与许可范围', obligation='complete'),
    Route(SURGE_ENTRY, 'branch', COMMAND_REFERENCE, 'controller-cli', '涉及传输|认证|--check', obligation='complete'),
    Route(SURGE_ENTRY, 'branch', HTTP_API, 'http-api', 'Controller 不可用|需 /v1/*|Metrics|描述符助手', obligation='complete', after='及命中分支'),
    Route(SURGE_ENTRY, 'branch', COMMAND_REFERENCE, 'diagnostics', '路由|DNS|临时规则|清理|多帧|性能|Tailscale|WireGuard'),
    Route(SURGE_ENTRY, 'branch', COMMAND_REFERENCE, 'diagnostics-coredevice', 'CoreDevice|RSD|RemotePairing|同机回环', after='及前置'),
    Route(SURGE_ENTRY, 'file', 'skills/luca-surge/references/plugin-authoring.md', None, 'Mac 插件开发|配置'),
    Route(SURGE_ENTRY, 'file', 'skills/luca-surge/references/official-sources.md', None, '版本|语义敏感', after='缺证停该项'),
    Route(SURGE_ENTRY, 'text', '', None, '本桥本地帮助|先按 §5|读命令参考|输出安全|纯帮助形式'),
    Route(SURGE_ENTRY, 'mention', 'luca-work', None, '脚本编写|修复|审查|运维|另加载'),
    # skills/luca-surge/references/SOURCE.md
    Route(SOURCE, 'mention', 'luca-core', None, '取源|构包|部署前|从', after='入口完整读取|安全|同步分支|落盘另读写入安全'),
    Route(SOURCE, 'file', 'skills/luca-surge/references/official-sources.md', None, '时效事实', obligation='bare'),
    Route(SOURCE, 'mention', 'luca-core', None, '从', after='入口读同步流程', exceptions='部署限已合并且独审通过版本'),
    # skills/luca-surge/references/http-api.md
    Route(HTTP_API, 'branch', HTTP_API, 'http-sections', '分节读取|编辑|恢复|方案判断', obligation='complete', in_branch='http-api'),
    Route(HTTP_API, 'branch', HTTP_API, 'http-probes', '测未配置节点|使用描述符助手|查询 Metrics', obligation='complete', in_branch='http-api'),
    Route(HTTP_API, 'branch', HTTP_API, 'http-api', '', obligation='complete', in_branch='http-probes'),
    Route(HTTP_API, 'branch', HTTP_API, 'http-api', '', obligation='complete', in_branch='http-sections', after='分别核 HTTP|Controller 条件'),
    Route(HTTP_API, 'branch', COMMAND_REFERENCE, 'platform-compatibility', '', obligation='complete', in_branch='http-sections', after='分别核 HTTP|Controller 条件'),
    # skills/luca-surge/references/command-reference.md
    Route(COMMAND_REFERENCE, 'branch', COMMAND_REFERENCE, 'controller-cli', '连接|认证|编码', obligation='complete', in_branch='command-reference'),
    Route(COMMAND_REFERENCE, 'branch', COMMAND_REFERENCE, 'diagnostics', '路由|DNS|临时规则|性能|隧道', obligation='complete', in_branch='command-network'),
    Route(COMMAND_REFERENCE, 'branch', HTTP_API, 'http-api', '分节读取|编辑|恢复', obligation='complete', in_branch='command-mutation'),
    Route(COMMAND_REFERENCE, 'branch', HTTP_API, 'http-sections', '分节读取|编辑|恢复', obligation='complete', in_branch='command-mutation'),
    Route(COMMAND_REFERENCE, 'branch', COMMAND_REFERENCE, 'command-inspection', '修改捕获会话参数', obligation='complete', in_branch='command-environment'),
    Route(COMMAND_REFERENCE, 'load', 'luca-work', None, '推前', in_branch='profile-config', after='GitHub|核凭据管道窄例外'),
    Route(COMMAND_REFERENCE, 'branch', HTTP_API, 'http-api', '分节读取|安全写入', obligation='bare', in_branch='platform-compatibility'),
    Route(COMMAND_REFERENCE, 'branch', HTTP_API, 'http-sections', '分节读取|安全写入', obligation='bare', in_branch='platform-compatibility'),
    Route(COMMAND_REFERENCE, 'branch', COMMAND_REFERENCE, 'diagnostics-coredevice', 'CoreDevice|RSD|RemotePairing|同机回环', obligation='complete', in_branch='diagnostics'),
    Route(COMMAND_REFERENCE, 'branch', COMMAND_REFERENCE, 'diagnostics', '', obligation='complete', in_branch='diagnostics-coredevice'),
    # prompt/DISPATCH.md
    Route('prompt/DISPATCH.md', 'load', 'luca-core', None, '其他任务', exceptions='项目|专属知识|专业判断|正式评审|风险取舍|条件冲突|操作建议|工具|发布准备|协作|恢复|记忆评估'),
    Route('prompt/DISPATCH.md', 'load', 'luca-core', None, '正式 SDK|直答'),
    Route('prompt/DISPATCH.md', 'text', '', None, '给定材料|明确条件|直接答', obligation='direct-output'),
    Route('prompt/DISPATCH.md', 'text', '', None, '保留原意|否定|条件|风险|恢复前提|数字单位|占位符'),
    Route('prompt/DISPATCH.md', 'text', '', None, '推荐理由|费用|开通', obligation='choice'),
    Route('prompt/DISPATCH.md', 'text', '', None, '拟稿|推荐|实测', obligation='purchase'),
    Route('prompt/DISPATCH.md', 'load', 'luca-agent', None, '评估前'),
    # subagents/IMPLEMENT.md
    Route('subagents/IMPLEMENT.md', 'load', 'luca-core', None, ''),
    # subagents/REVIEW.md
    Route('subagents/REVIEW.md', 'load', 'luca-core', None, ''),
    # subagents/minis-general-fallback.md
    Route('subagents/minis-general-fallback.md', 'load', 'luca-core', None, ''),
)
# 兼容导出：仅必需加载条目。
REQUIRED_LOADS = tuple((route[0], route[2]) for route in REQUIRED_ROUTES if route[1] == 'load')

# 合并资源的分支指针：`references/x.md`〔分支 y〕、同行 `同文件〔分支 y〕` 或 [文字](x.md#branch-y)；
# 同文件只指向本行最近显式资源路径（换行、跨包或换文件后重置），目标须有锚点及 BEGIN/END 定界。
BRANCH_PTR_RE = re.compile(r'`?((?:luca-[a-z0-9-]+/)?references/[A-Za-z0-9_./-]+\.md)`?〔分支 ([A-Za-z0-9_-]+)〕')
PATH_PTR_RE = re.compile(r'`((?:luca-[a-z0-9-]+/)?references/[A-Za-z0-9_./-]+\.md)`(?:〔分支 ([A-Za-z0-9_-]+)〕)?(?:〈([^〉]+)〉)?')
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
    ('skills/luca-work/SKILL.md', '## 内容'),
    ('skills/luca-work/SKILL.md', '## 运行与资源'),
    ('skills/luca-agent/references/minis.md', '## 配置接口'),
    ('skills/luca-agent/references/minis.md', '## 上下文与目录'),
    ('skills/luca-core/SKILL.md', '## 执行闭环'),
    ('skills/luca-core/SKILL.md', '## 路由'),
    ('skills/luca-core/SKILL.md', '## 子代理角色与派发'),
    ('skills/luca-core/references/execution.md', '## 执行闭环'),
    ('skills/luca-core/references/execution.md', '## 计划与范围'),
    ('skills/luca-core/references/execution.md', '## 异步、重试与进度'),
    ('skills/luca-core/references/execution.md', '## 秘密授权与落盘例外'),
    ('skills/luca-core/references/execution.md', '## 数据投影'),
    ('skills/luca-core/references/execution.md', '## 测试、辅助进程与生产取证'),
    ('skills/luca-core/references/execution.md', '## 授权与安全'),
    ('skills/luca-core/references/execution.md', '## 写入、临时产物与清理'),
    ('skills/luca-core/references/execution.md', '## 任务专用目录清理'),
    ('skills/luca-core/references/execution.md', '## 仓库命令前'),
    ('skills/luca-core/references/execution.md', '## 首次登记与新候选'),
    ('skills/luca-core/references/execution.md', '## 代价与数字'),
    ('skills/luca-agent/references/sync.md', '## 资源与触发'),
    ('skills/luca-agent/references/sync.md', '## 风险分级'),
    ('skills/luca-agent/references/sync.md', '## 同步顺序'),
    ('skills/luca-agent/references/memory-common.md', '## 检索与采用'),
    ('skills/luca-agent/references/memory-common.md', '## 写入与核验'))

# 义务强度：同一分句内在目标之前，最后一个读/加载动词须匹配声明的义务类型；可选、按需、
# 条件、按/见/加等弱化措辞或强词覆盖否定/按需完整读/不读均为降级，裸“按/见/加”不算通用强读。
WEAK = re.compile(r'(?:无需|无须|不需要|不要求|不必|非必|不再|禁止|不应|不得|免于|可选择|可以|可选|按需|条件|视情况|视需|建议|择机|可不|可|不|免|未)'
                  r'\s*(?:先|另|必须|一律|再|仅|已)?\s*(?:完整)?(?:加载|读取?|阅读|合读|按|见|加)')
VERB = re.compile(r'(先完整加载|必须完整加载|另加载|先加载|完整加载|完整读取?|已加载|先读|另读|合读|读取?|加载|按|见|加)(?:的)?\s*$')


def _resource_rel(path, src):
    return 'skills/' + path if CROSS_RESOURCE_RE.fullmatch(path) else skill_root(src) + '/' + path


@lru_cache(maxsize=4096)
def normalize_same_file(line, src):
    """只沿用本行最近的显式路径，保留其原始包前缀。"""
    last = None

    def expand(m):
        nonlocal last
        if m[1]:
            last = m[1]
            return m[0]
        return last or m[0]

    return re.sub(r'(`(?:luca-[a-z0-9-]+/)?references/[A-Za-z0-9_./-]+\.md`)|同文件(?=〔分支 )',
                  expand, line)


def branch_body(body, name):
    if not name:
        return body
    begin, end = '<!-- BEGIN %s -->' % name, '<!-- END %s -->' % name
    if body.count(begin) != 1 or body.count(end) != 1 or body.index(begin) >= body.index(end):
        return ''
    return body.split(begin)[1].split(end)[0]


def title(body, name):
    return body.splitlines().count('## ' + name) == 1


def contains(text, words):
    """同一动作列表中的重复词须分别出现，不能借用目标名。"""
    start = 0
    for word in words:
        pos = text.find(word, start)
        if pos < 0:
            return False
        start = pos + len(word)
    return True


# 相邻目标由「及、和、与、或」共用前一读取动词。其余指针隔开动作域。
POINTER = re.compile(r'`(?:(?:luca-[a-z0-9-]+/)?references/[\w./-]+\.md|luca-[a-z0-9-]+)`'
                     r'(?:〔分支 [\w-]+〕)?|〔分支 [\w-]+〕')


def pointers(seg, r):
    for m in POINTER.finditer(seg):
        raw = m[0]
        if r.kind in ('load', 'load-own', 'mention'):
            if raw == '`' + r.target + '`':
                yield m
        elif raw.startswith('〔'):
            if r.src == r.target and raw == '〔分支 %s〕' % r.branch:
                yield m
        else:
            ptr = PATH_PTR_RE.fullmatch(raw)
            if ptr and _resource_rel(ptr[1], r.src) == r.target and ptr[2] == r.branch:
                yield m


def prefix_before(seg, pos):
    prefix = seg[:pos]
    for prev in reversed(list(POINTER.finditer(prefix))):
        if prefix[prev.end():].strip() in ('和', '及', '与', '或'):
            prefix = prefix[:prev.start()]
        else:
            # 目标前已经出现其他资源且非共用动词时，从上一个资源之后另起。
            if 'references/' in prev[0] or prev[0].startswith('〔'):
                prefix = prefix[prev.end():]
            break
    return prefix.rstrip()


def obligation_ok(prefix, r):
    if WEAK.search(prefix):
        return False
    if r.kind == 'mention':
        return prefix.endswith(r.actions[-1])
    verb = VERB.search(prefix)
    if not verb:
        return False
    word = verb[1]
    if r.kind in ('load', 'load-own'):
        return word in ('先完整加载', '必须完整加载')
    if r.obligation == 'loaded':
        return word == '已加载'
    if r.obligation == 'complete':
        return word in ('完整读', '完整读取', '先完整加载', '必须完整加载')
    return r.obligation == 'bare' or word not in ('按', '见', '加', '已加载')


def section_ok(suffix, r, target_body):
    if r.heading and not title(branch_body(target_body, r.branch), r.heading):
        return False
    if not r.section:
        return True
    sections = terms(r.section)
    if not all(title(target_body, s) for s in sections):
        return False
    # 「仅核 CI 读其」与前面的整文件读取共用路径。
    marker = '及'.join('〈' + s + '〉' for s in sections)
    if r.section == '代码双轴与 CI':
        return suffix.startswith('，仅核 CI 读其' + marker)
    if suffix.startswith(marker):
        return all(title(branch_body(target_body, r.branch), s) for s in sections)
    return suffix.startswith('及' + marker)


@lru_cache(maxsize=1024)
def segments(body, src, branch):
    return tuple((line, seg) for raw in branch_body(body, branch).splitlines()
                 if raw.strip() for line in [normalize_same_file(raw, src)]
                 for seg in re.split('[；。]', line) if seg)


def merge_scope(segment):
    """只认可完整的否定授权分句，避免把反向、缺失或双重否定当成同义。"""
    return any(re.fullmatch(
        r'(?:批准|同意)合并(?:不含删除该 PR 源分支|不授予该 PR 源分支删除权|不包括删除该 PR 源分支)',
        clause.strip()) for clause in segment.split('，'))


# 直交与日常匹配只放宽明确的文本场景，反转限定词或夹入否定词都不能放行。
TEXT_RULES = {
    'direct-output': r'(?:仅|只)凭给定材料能交成品、解释已知事实或按明确条件推荐时直接答',
    'choice': r'(?:说明|交代)推荐理由和费用，开通(?:须|必须)用户同意',
    'purchase': r'拟稿不发送，推荐不代购，未运行不称实测',
}


def route_ok(body, route, target_body=None):
    r = route
    for line, seg in segments(body, r.src, r.in_branch):
        if r.src == SYNC and r.obligation == 'merge-scope':
            if merge_scope(seg):
                return True
            continue
        if r.src == SYNC and r.in_branch == 'sync-github':
            seg = re.sub(r'^合并前(?:核对|核验|检查)源仓库', '合并前核源仓库', seg)
            if r.actions and r.actions[0] == '合并前核源仓库自动删除设置' and not seg.startswith(r.actions[0]):
                continue
        if not contains(seg, r.actions) or not contains(line, r.exceptions):
            continue
        # 检查约定的正向分工句式。其他位置的语义冲突仍由独审和实际行为评测判断。
        if r.obligation == 'backup-scope':
            if re.fullmatch(r'批量替换、跨机、共享或同步路径覆盖删除时(?:另|还须)核挂载、同步方向、删除传播和恢复', seg):
                return True
            continue
        if r.obligation in TEXT_RULES:
            if re.fullmatch(TEXT_RULES[r.obligation], seg):
                return True
            continue
        if r.obligation == 'owner-default':
            if re.fullmatch(r'默认(?:由总控)?(?:亲自|自行)完成调查、设计、实施与验证(?:，尤其是依赖同一上下文的连续排查)?', seg):
                return True
            continue
        if r.obligation == 'owner-scope':
            if re.fullmatch(r'除指定分工、受管制稿和必要独审外，(?:仅当|只有在)质量可保且节省费用、时间或上下文的收益(?:超过|高于)交接成本时，才将可独立验收的部分交任务执行', seg):
                return True
            continue
        if r.kind == 'text':
            return True
        for m in pointers(seg, r):
            prefix = prefix_before(seg, m.start())
            suffix = seg[m.end():]
            if not contains(prefix, r.actions) or not contains(suffix, r.after):
                continue
            if r.kind == 'load-own' and '当前端资源' in seg:
                continue
            if obligation_ok(prefix, r) and section_ok(suffix, r, target_body or ''):
                return True
    return False


def scoped_authorization(body):
    """同一分句要求只读取证及三类动作分别核权。仅放宽列举顺序和已验证的等义写法。"""
    for _, seg in segments(body, REVIEW, 'delegation'):
        match = re.fullmatch(r'(?:查只读取证|查询仅取证)，(.+?)(?:各核授权|分别核授权|均须核授权)', seg)
        if match and sorted(re.split('[、与和]', match[1])) == sorted(('修复', '发布', '恢复')):
            return True
    return False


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
        self.routes(bodies, resource_count)
        if not load_count: self.problem("0 条加载语句被核对", incomplete=True)
        if not resource_count: self.problem("0 条资源路径被核对", incomplete=True)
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

    def routes(self, bodies, resource_count):
        # 结构化路由：触发词与精确加载/分支目标须共存于同一规则行，防删词、降级或串分支。
        if not scoped_authorization(bodies.get(REVIEW, '')):
            self.problem('必需加载降级', incomplete=not resource_count)
        for route in REQUIRED_ROUTES:
            src = route[0]
            body = bodies.get(src, '')
            if not body:
                self.problem('路由源缺失'); continue
            if not route_ok(body, route, bodies.get(route[2])):
                self.problem('必需加载降级', incomplete=not resource_count)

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
            # 同文件指针先按同行最近显式路径正规化，再核锚点、唯一 BEGIN/END 与成对顺序。
            norm_body='\n'.join(normalize_same_file(line,src) for line in body.splitlines())
            targets=[('skills/'+f if CROSS_RESOURCE_RE.fullmatch(f) else skill_root(src)+'/'+f,b)
                     for f,b in BRANCH_PTR_RE.findall(norm_body)]
            targets+=[(str(Path(src).parent/f),b) for f,b in BRANCH_LINK_RE.findall(norm_body)]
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
