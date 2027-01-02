#!/bin/sh
# 结构守卫 tools/check-rules.py 的反例回归（固定 rc 0/1/2/3 与错误类别），以及测试登记的结构一致性：
# tests/ 下入口是否登记、选路规则是否指向已登记入口、render-paths 与登记逐行字节严格一致。
# 运行器、信号、选路与 CI 选路段的真实进程回归已拆到 tests/test-runner.sh（独立入口，只由 runner、
# 选路表、CI workflow 与本文件自身的变更命中），断言与真实进程边界原样迁移，未删判据。
# 自动路由变异按类型、手写单文件路由变异按源保留全链路。读取器以真实进程核字节和拒绝路径。
# 降级条件：未来减少本入口运行频率或提速，须单独提交等价性证明（退出码与 stdout 断言不变），不得删判据换速度。
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
python3 -B - "$ROOT" <<'PYEOF'
import contextlib, importlib.util, io, json, os, re, shutil, subprocess, sys, tempfile
from pathlib import Path
from unittest import mock
ROOT=Path(sys.argv[1])
spec=importlib.util.spec_from_file_location('guard',ROOT/'tools/check-rules.py')
G=importlib.util.module_from_spec(spec);spec.loader.exec_module(G)
PASS=FAIL=0
TMP=Path(tempfile.mkdtemp(prefix='test-check-rules.'))
ENTRY='skills/luca-core/SKILL.md'
SYNC='skills/luca-agent/references/sync.md'

def check(label,ok,detail=''):
    global PASS,FAIL
    if ok:PASS+=1;print('PASS  '+label)
    else:FAIL+=1;print('FAIL  '+label+(('：'+detail) if detail else ''))

# 守卫输入只复制一次（skills/prompt/subagents 与资源登记表）；每例记录夹具改动过的路径，
# 跑完按仓库原件逐个还原或删除，下一例仍从原样副本开始（收尾逐字节核对副本）。
CASE=TMP/'case'
for top in ('skills','prompt','subagents'):shutil.copytree(ROOT/top,CASE/top,symlinks=True)
(CASE/'tools').mkdir()
for f in ('sync-targets.json',):shutil.copyfile(ROOT/'tools'/f,CASE/'tools'/f)
MUTATORS=('write_text','write_bytes','unlink','symlink_to','mkdir')

BASE_BODIES=G.Guard(ROOT).sources()
FULL_SOURCES=set()
def case_state(setup,route_only=False):
    touched={}
    def tracked(real):
        def method(path,*a,**k):
            touched.setdefault(path,os.path.lexists(path));return real(path,*a,**k)
        return method
    with contextlib.ExitStack() as stack:
        for name in MUTATORS:stack.enter_context(mock.patch.object(Path,name,tracked(getattr(Path,name))))
        setup(CASE)
    out=io.StringIO();guard=G.Guard(CASE)
    # 只复用未变的正文。首次变异、非正文和文件系统边界仍跑完整守卫。
    if route_only and len(touched)==1:
        path,=touched
        rel=path.relative_to(CASE).as_posix()
        if touched[path] and not path.is_symlink() and path.is_file() and rel in BASE_BODIES:
            if rel in FULL_SOURCES:
                bodies=dict(BASE_BODIES)
                bodies[rel]=G.strip_frontmatter(path.read_text(encoding='utf-8'))
                guard.routes(bodies,1)
            else:
                FULL_SOURCES.add(rel)
    if guard.hard:
        rc=1
    else:
        with contextlib.redirect_stdout(out):rc=guard.run()
    for path,existed in sorted(touched.items(),key=lambda x:-len(x[0].parts)):
        if path.is_dir() and not path.is_symlink():
            if not existed:shutil.rmtree(path)
            continue
        if os.path.lexists(path):path.unlink()
        if existed:shutil.copyfile(ROOT/path.relative_to(CASE),path)
    return rc,guard,out.getvalue()

def case(label,want,category,setup=lambda p:None,n=1):
    rc,guard,output=case_state(setup,category=='必需加载降级')
    found=guard.hard+guard.incomplete+guard.soft if rc else ['无问题']
    check(label,rc==want and found.count(category)>=n,'rc=%d 期望 %d/%s×%d\n%s'%(rc,want,category,n,output))

def edit(p,rel,fn):
    f=p/rel;before=f.read_text(encoding='utf-8');after=fn(before)
    assert before!=after,'夹具变异空转：'+rel
    f.write_text(after,encoding='utf-8')
def append(p,rel,text):edit(p,rel,lambda s:s+text)
def registry(p,fn):
    f=p/'tools/sync-targets.json';d=json.loads(f.read_text(encoding='utf-8'));fn(d)
    f.write_text(json.dumps(d,ensure_ascii=False),encoding='utf-8')
def skill_obj(p,fn):registry(p,lambda d:fn(next(o for o in d['objects'] if o['type']=='skill')))
def register(p,skill,*rels):
    def fn(d):
        o=next(o for o in d['objects'] if o['id']==skill);o['resources']=sorted(set(o['resources'])|set(rels))
    registry(p,fn)
def scope_files(p):
    return [f for top in ('skills','prompt','subagents') for f in (p/top).rglob('*')
            if f.is_file() and f.suffix in ('.md','.py','.sh')]

# Fixture contracts: entry must retain actual frontmatter; sync is a resource.
assert (ROOT/ENTRY).read_text(encoding='utf-8').startswith('---\nname: luca-core\n')
assert not (ROOT/SYNC).read_text(encoding='utf-8').startswith('---\n')
assert (ROOT/'skills/luca-work/SKILL.md').is_file()
assert not any(m[2]=='luca-work' for m in G.LOAD_RE.finditer((ROOT/SYNC).read_text(encoding='utf-8')))

# ── 正控 ──
case('完整正控',0,'无问题')
case('frontmatter 内的加载语句不算加载边',0,'无问题',
     lambda p:edit(p,ENTRY,lambda s:s.replace('name: luca-core','name: luca-core\nmetadata: "必须加载 `luca-example-only`"',1)))

# ── 平台词只留在端适配与明确例外（Markdown 含 frontmatter，脚本不在此守卫范围）──
NEUTRAL='skills/luca-work/references/prose.md'
line=(ROOT/NEUTRAL).read_text(encoding='utf-8').count('\n')+2
case('中立正文的平台词报路径和行号',1,'平台词超出适配层：%s:%d: Minis'%(NEUTRAL,line),
     lambda p:append(p,NEUTRAL,'\nMinis\n'))
case('frontmatter 的平台词不能绕过',1,'平台词超出适配层：%s:2: LobeHub'%ENTRY,
     lambda p:edit(p,ENTRY,lambda s:s.replace('---\n','---\nmetadata: LobeHub\n',1)))
# 契约夹具独立列出受限词与例外，不从守卫的正则或白名单生成，避免同错同过。
WORDS=('Minis','iSH','LobeHub','OnlyBoxes','/var/minis','minis://','subagent_task','max_minutes')
for word in WORDS:
    g=G.Guard(CASE);g.platform_words(NEUTRAL,'说明\n'+word+'\n')
    check('平台词判据 '+word,g.hard==['平台词超出适配层：%s:2: %s'%(NEUTRAL,word)],str(g.hard))
ALLOWED=('skills/luca-agent/SKILL.md',
         'skills/luca-agent/references/runtime-minis.md',
         'skills/luca-agent/references/sync.md',
         'skills/luca-work/references/execution-environment.md',
         'skills/luca-work/references/cfst.md',
         'skills/luca-surge/references/command-reference.md',
         'skills/luca-surge/references/SOURCE.md',
         'skills/luca-surge/references/official-sources.md')
for rel in ALLOWED+('prompt/DISPATCH.md','subagents/REVIEW.md','skills/luca-surge/scripts/install.sh'):
    g=G.Guard(CASE);g.platform_words(rel,' '.join(WORDS))
    check('平台词范围例外 '+rel,not g.hard,str(g.hard))
g=G.Guard(CASE);g.platform_words(NEUTRAL,'OpenMinis MinisTools iSHell LobeHubby OnlyBoxesAPI')
check('产品名边界不误伤较长英文词',not g.hard,str(g.hard))

# ── 资源登记可读性 ──
case('资源登记不可用',3,'资源登记不可用',lambda p:(p/'tools/sync-targets.json').write_text('{bad'))

# ── 加载边（正文即真源，不再有独立登记表）──
LOAD='\n- 写入前条件加载 `luca-work`。\n'
case('新增条件加载边直接通过',0,'无问题',lambda p:append(p,SYNC,LOAD))
case('加载目标缺失',1,'加载目标缺失',lambda p:append(p,SYNC,'\n- 写入前另加载 `luca-absent`。\n'))
case('必需加载被降级为条件加载',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/execution.md',
                   lambda s:s.replace('先完整加载 `luca-core`','条件加载 `luca-core`')))
case('当前端入口的必需加载不能降级',1,'必需加载降级',
     lambda p:edit(p,ENTRY,lambda s:s.replace('先完整加载 `luca-agent`',
                                             '条件加载 `luca-agent`',1)))
case('新角色入口的必需加载不能降级',1,'必需加载降级',
     lambda p:edit(p,'subagents/REVIEW.md',lambda s:s.replace('先完整加载 `luca-core`',
                                                             '条件加载 `luca-core`',1)))
case('总控入口的必需加载不能降级',1,'必需加载降级',
     lambda p:edit(p,'prompt/DISPATCH.md',lambda s:s.replace('先完整加载 `luca-core`',
                                                            '条件加载 `luca-core`')))
dispatch_path = 'prompt/DISPATCH.md'
for old,new in [('开通须用户同意','开通无需用户同意'),('不代购','可代购'),
                ('拟稿不发送','拟稿可发送'), ('条件冲突、',''), ('风险取舍、','')]:
    case('匹配与授权 '+old,1,'必需加载降级',
         lambda p:edit(p,dispatch_path,lambda s:s.replace(old,new,1)))
case('日常匹配等义限定',0,'无问题',
     lambda p:edit(p,dispatch_path,lambda s:s.replace('开通须','开通必须',1)))
def no_loads(p):
    for f in scope_files(p):
        t=f.read_text(encoding='utf-8');u=G.LOAD_RE.sub('加载说明',t)
        if u!=t:f.write_text(u,encoding='utf-8')
case('加载语句核对为空（同时报必需加载降级）',1,'0 条加载语句被核对',no_loads)
# 加载触发结构回归：普通问答不单独触发 delegation；仅判断委派或判定任务归属、受派、正式独立判断触发 delegation；
# 负责人分支只在组织或跟进实际派发时触发，仅判定任务归属不加载负责人分支。
def drop_triggers(src, triggers):
    def fn(s):
        for t in triggers: s=s.replace(t,'')
        return s
    return fn
case('归属不清时也加载派发规则的触发守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/SKILL.md',drop_triggers('skills/luca-core/SKILL.md',('归属不清','派发','受派','delegation'))))
case('受派分支触发守卫缺失',1,'必需加载降级',
     lambda p:edit(p,G.REVIEW,lambda s:s.replace('受派方另读 `references/review.md`〔分支 assignment〕','',1)))
case('仅判定任务归属不加载负责人分支的守卫缺失',1,'必需加载降级',
     lambda p:edit(p,G.REVIEW,
                   lambda s:s.replace('，仅判定归属不加载负责人分支',
                                      '；即使仅判定归属也须加载负责人分支', 1)))

# 仓库命令前规则按需加载：所有仓库命令包括只读都触发；普通无仓库查询不读；原 luca-agent 入口触发不升级。
case('仓库命令前规则按需加载守卫缺失',1,'必需加载降级',
     lambda p:edit(p,ENTRY,
                   lambda s:s.replace('执行任何仓库命令（包括只读）前完整读', '执行仓库命令前可选读', 1)))
case('仓库命令触发被收窄为只读以外',1,'必需加载降级',
     lambda p:edit(p,ENTRY,
                   lambda s:s.replace('执行任何仓库命令（包括只读）前', '执行仓库写命令前', 1)))
case('普通无仓库查询免读仓库分支守卫缺失',1,'必需加载降级',
     lambda p:edit(p,ENTRY,
                   lambda s:s.replace('普通无仓库查询不读。', '', 1)))
case('原 luca-agent 入口触发被升级为当前端资源',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/SKILL.md',
                   lambda s:s.replace('运行端、平台管理、画板、记忆及规则/技能/提示词/角色编写、审查、同步、发布前先完整加载 `luca-agent` 入口。',
                                      '运行端、平台管理、画板、记忆及规则/技能/提示词/角色编写、审查、同步、发布前先完整加载 `luca-agent` 入口和当前端资源。', 1)))
case('仓库命令前分支义务缺失',1,'义务块缺失或重复',
     lambda p:edit(p,'skills/luca-core/references/execution.md',
                   lambda s:s.replace('## 仓库命令前', '## 仓库命令前已删', 1)))

# 单变量负控。用源分支与原始行定位，不改写前指；每次从原版只删一个动作。
def source_line(body,r,tb):
    hits=[]
    active=None
    for m in re.finditer(r'^.+$',body,re.M):
        line=m[0]
        if line.startswith('<!-- BEGIN '):active=line.split()[2]
        if line.startswith('<!-- END '):active=None
        if r.in_branch and active!=r.in_branch:continue
        probe=('<!-- BEGIN %s -->\n%s\n<!-- END %s -->'%(active,line,active)) if active else line
        if G.route_ok(probe,r,tb):hits.append(m)
    assert len(hits)==1,('源行须唯一',r,len(hits))
    return hits[0]


def pointer(line,r):
    if r.kind=='branch':
        pattern=r'(?:`[^`]+`|同文件)?〔分支 '+re.escape(r.branch)+r'〕'
    elif r.kind=='file':
        pattern=r'`'+re.escape(r.target.split('/',2)[2])+r'`'
    else:
        pattern=r'`'+re.escape(r.target)+r'`'
    hits=[m for m in re.finditer(pattern,line)
          if all(x in re.split('[；。]',line[:m.start()])[-1] for x in r.actions)]
    assert len(hits)==1,('指针须唯一',r,len(hits))
    return hits[0]


def single_change(body,line,start,end,repl):
    a,b=line.start()+start,line.start()+end
    assert body[a:b]!=repl
    return body[:a]+repl+body[b:]


def check_route(r,mutated,tb,label):
    assert not G.route_ok(mutated,r,tb),(label,r)


def remove_terms(body,line,r,tb,start,end,terms):
    pos=start
    for word in terms:
        i=line[0].index(word,pos,end)
        pos=i+len(word)
        mutated=single_change(body,line,i,pos,'')
        check_route(r,mutated,tb,'只删除 '+word)
        check('单动作 '+(r.branch or r.kind)+' '+word,True)


FULL_GATE=set()
def route_gate(r,mutated):
    bodies=dict(BASE_BODIES);body=G.strip_frontmatter(mutated);bodies[r.src]=body
    g=G.Guard(ROOT);g.routes(bodies,1)
    rc=1 if g.hard else 3 if g.incomplete else 2 if g.soft else 0
    return rc,g.hard+g.incomplete+g.soft

def gate_case(label,r,mutated):
    rc,found=route_gate(r,mutated)
    ok=rc==1 and found.count('必需加载降级')>=1
    detail='内存路由 rc=%d 期望 1/必需加载降级×1\n%s'%(rc,'\n'.join(found))
    shape=('text' if r.kind=='text' else 'mention' if r.kind=='mention'
           else 'verb' if label.endswith('动词降级') else 'target')
    if (r.kind,shape) not in FULL_GATE:
        FULL_GATE.add((r.kind,shape))
        full_rc,full_guard,full_out=case_state(lambda p:(p/r.src).write_text(mutated,encoding='utf-8'))
        full_found=full_guard.hard+full_guard.incomplete+full_guard.soft if full_rc else ['无问题']
        full_ok=full_rc==1 and full_found.count('必需加载降级')>=1
        ok=ok and full_ok
        if not full_ok:detail+='\n完整链路 rc=%d 期望 1/必需加载降级×1\n%s'%(full_rc,full_out)
    check(label,ok,detail)


assert G.REQUIRED_ROUTES
for index,r in enumerate(G.REQUIRED_ROUTES,1):
    body=(ROOT/r.src).read_text(encoding='utf-8')
    tb=(ROOT/r.target).read_text(encoding='utf-8') if '/' in r.target else None
    assert G.route_ok(body,r,tb),r
    line=source_line(body,r,tb)
    raw=line[0]
    label='路由 %d '%index
    if r.in_branch:
        moved=single_change(body,line,0,len(raw),'')+'\n'+raw+'\n'
        check_route(r,moved,tb,'移出源分支')
    if r.kind=='text':
        assert r.actions
        # 按原文定位已接受的变体，负控仍逐项删除实际命中的词，并经完整守卫验证。
        words=r.actions
        if r.obligation=='merge-scope':
            clauses=[part.strip() for part in re.split('[；。，]',raw) if G.merge_scope(part)]
            assert len(clauses)==1,('合并授权分句必须唯一',clauses)
            words=tuple(clauses)
        elif r.src==G.SYNC and words[0]=='合并前核源仓库自动删除设置':
            matches=re.findall(r'合并前(?:核|核对|核验|检查)源仓库自动删除设置',raw)
            assert len(matches)==1,('自动删除前置必须唯一',matches)
            words=(matches[0],*words[1:])
        seg=next(m for m in re.finditer('[^；。]+',raw) if all(t in m[0] for t in words))
        remove_terms(body,line,r,tb,seg.start(),seg.end(),words)
        i=raw.index(words[0],seg.start(),seg.end())
        gate_case(label+'正文约束',r,single_change(body,line,i,i+len(words[0]),''))
        continue
    ptr=pointer(raw,r)
    start=max(raw.rfind(c,0,ptr.start()) for c in '；。')+1
    end=min([raw.find(c,ptr.end()) for c in '；。' if c in raw[ptr.end():]]+[len(raw)])
    remove_terms(body,line,r,tb,start,ptr.start(),r.actions)
    remove_terms(body,line,r,tb,ptr.end(),end,r.after)
    remove_terms(body,line,r,tb,0,len(raw),r.exceptions)
    # 目标错配与触发缺失各自独立，绝不在动作变异后补改分支。
    wrong=ptr[0].replace('〔分支 '+str(r.branch)+'〕','〔分支 absent〕') if r.branch else '`absent`'
    mutated=single_change(body,line,ptr.start(),ptr.end(),wrong)
    check_route(r,mutated,tb,'目标错配')
    gate_case(label+'目标错配',r,mutated)
    if r.section:
        for title in r.section.split('|'):
            i=raw.index('〈'+title+'〉',ptr.end(),end)
            check_route(r,single_change(body,line,i,i+len(title)+2,'〈其他分节〉'),tb,'单换分节')
    for title in ([r.heading] if r.heading else r.section.split('|') if r.section else []):
        changed=tb.replace('## '+title+'\n','## '+title+'后缀\n',1)+'\n〈'+title+'〉\n'
        check_route(r,body,changed,'精确标题不可用同名引用补足')
    if r.kind=='mention':
        # 提及型入口也须保持「按 / 从 / 合读 / 另加载」等支配词。
        check_route(r,single_change(body,line,ptr.start(),ptr.start(),'可选读'),tb,'提及降级')
        continue
    # 共用动词时跳过并列指针，保留两条目标及全部动作。
    prefix=raw[start:ptr.start()]
    verbs=list(re.finditer(r'先完整加载|必须完整加载|完整读取?|已加载|另读|合读|先读|读|加|按|见',prefix))
    assert verbs,r
    v=verbs[-1]
    a,b=start+v.start(),start+v.end()
    mutated=single_change(body,line,a,b,'可选读')
    check_route(r,mutated,tb,'动词降级')
    gate_case(label+'动词降级',r,mutated)
    for weak in ('无需','可选','不必','按需'):
        check_route(r,single_change(body,line,a,a,weak),tb,'否定或可选 '+weak)

# 独立核旧判据中的关键触发，不从路由声明推导删除内容。
REVIEW='skills/luca-core/references/review.md'
for rel,source,target,token in (
    (ENTRY,None,'execution','方案或判断'),(ENTRY,None,'safety','方案或判断'),
    (G.EXECUTION,'execution','writing-safety','清理及间接落盘'),
    (ENTRY,None,'luca-agent','环境准入、文件编辑'),
    (ENTRY,None,'skills/luca-core/references/handoff.md','交接、压缩后'),
    ('skills/luca-agent/SKILL.md',None,'paseo-dispatch','审批和角色验收'),
    ('skills/luca-work/SKILL.md',None,'skills/luca-work/references/github.md','凭据'),
    ('skills/luca-surge/SKILL.md',None,'controller-cli','认证或 --check'),
    (REVIEW,'assignment','','需新决定或同一问题连续两轮无进展'),
    (REVIEW,'delegation-lead','','需新决定或同一问题连续两轮无进展'),
    (REVIEW,'assignment','','且不改变定稿与验收条件')):
    body=(ROOT/rel).read_text(encoding='utf-8')
    pos=body.index(token,body.index('<!-- BEGIN '+source+' -->') if source else 0)
    changed=body[:pos]+body[pos+len(token):]
    matching=[r for r in G.REQUIRED_ROUTES if r.src==rel and r.in_branch==source
              and (r.branch or r.target)==target]
    failed=[r for r in matching if G.route_ok(body,r) and not G.route_ok(changed,r)]
    assert len(failed)==1,(token,source,failed)
    case((source or rel)+' 单删 '+token,1,'必需加载降级',
         lambda p:(p/rel).write_text(changed,encoding='utf-8'))
case('技能指针前否定不能放行',1,'必需加载降级',
     lambda p:edit(p,ENTRY,lambda s:s.replace('先完整加载 `luca-agent','无需先完整加载 `luca-agent',1)))
case('安全与认证指针单换分节',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/execution.md',lambda s:s.replace('〈安全与认证〉','〈管理入口〉',1)))
case('CLI 与规范取证指针单换分节',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-work/references/cchp.md',lambda s:s.replace('〈CLI 与规范取证〉','〈现查资料〉',1)))
# 精确同名分支防串：delegation 不能被子串 delegation-lead 命中。
def swap_branch(p):
    f=p/'skills/luca-core/SKILL.md';s=f.read_text(encoding='utf-8')
    first=s.index('`references/review.md`〔分支 delegation〕')
    out=s[:first]+'`references/review.md`〔分支 delegation-lead〕'+s[first+len('`references/review.md`〔分支 delegation〕'):]
    assert out!=s;f.write_text(out,encoding='utf-8')
case('同名分支必须精确匹配（delegation 不能被子串 delegation-lead 命中）',1,'必需加载降级',swap_branch)
def rename_code_review(p):
    edit(p,'skills/luca-core/references/review.md',
         lambda s:s.replace('references/code-review.md','references/code-review-extra.md',1))
case('文件指针必须精确匹配（不接受长前缀子串）',1,'必需加载降级',rename_code_review)
# fallback、Paseo、review、luca-work、Surge 入口逐项必须有加载/分支判据。
for rel in ('subagents/minis-general-fallback.md','prompt/DISPATCH.md','subagents/IMPLEMENT.md','subagents/REVIEW.md'):
    case('入口加载不变式 '+rel,1,'必需加载降级',
         lambda p,rel=rel:edit(p,rel,lambda s:s.replace('先完整加载 `luca-core`','条件加载 `luca-core`',1)))
case('luca-work 必需加载不能降级',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-work/SKILL.md',lambda s:s.replace('先完整加载 `luca-core`','条件加载 `luca-core`',1)))
case('Surge 必需加载不能降级',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-surge/SKILL.md',lambda s:s.replace('先完整加载 `luca-core`','条件加载 `luca-core`',1)))
case('运行端分支改为可选读取',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-agent/SKILL.md',
                   lambda s:s.replace('宿主读 `references/runtime-host.md`〔分支 host〕','宿主可选读 `references/runtime-host.md`〔分支 host〕',1)))
case('直交条件等义表达',0,'无问题',
     lambda p:edit(p,dispatch_path,lambda s:s.replace('仅凭给定','只凭给定',1)))
for original in ('仅凭','明确条件','项目或','专属知识、','专业判断、','工具、','恢复前提、','占位符'):
    case('直交范围变化 '+original,1,'必需加载降级',
         lambda p:edit(p,dispatch_path,lambda s:s.replace(original,'',1)))
for rel, token in ((ENTRY, '核完身份并读本入口'), (G.EXECUTION, '执行条件冲突'),
                   (G.WORK_ENTRY, '兼改正文')):
    case('材料与执行边界 ' + token,1,'必需加载降级',
         lambda p:edit(p,rel,lambda s:s.replace(token,'',1)))
for old,new in [('仅据题面','不论题面'), ('完全由领域条款决定','部分由领域条款决定'),
                ('仍走完整流程','免走完整流程'), ('需要现场取证、',''), ('只解释，不执行','可直接执行')]:
    case('只核对规范的边界 '+old,1,'必需加载降级',
         lambda p:edit(p,ENTRY,lambda s:s.replace(old,new,1)))
case('核对规范等义表达',0,'无问题',
     lambda p:edit(p,ENTRY,lambda s:s.replace('读对应领域规则即可','读对应领域规则就够了',1)))
# 单机普通新建仍加载备份分支，跨机覆盖另核传播与恢复。
case('单机普通落盘不扩大传播核验',0,'无问题',
     lambda p:edit(p,G.WORK_ENTRY,lambda s:s.replace('覆盖删除时另核挂载','覆盖删除时还须核挂载',1)))
case('单机普通新建也被要求核传播',1,'必需加载降级',
     lambda p:edit(p,G.WORK_ENTRY,lambda s:s.replace('批量替换、跨机、共享或同步路径覆盖删除时另核','远端落盘、批量替换、跨机、共享或同步路径覆盖删除时另核',1)))
case('跨机覆盖遗漏传播核验',1,'必需加载降级',
     lambda p:edit(p,G.WORK_ENTRY,lambda s:s.replace('跨机、共享或同步路径覆盖删除时另核','共享或同步路径覆盖删除时另核',1)))
# 受管制稿：仅总控或独立审查可制稿，任务执行只按定稿落地，制稿者不得独审同版。
case('任务执行被误放开为可制稿',1,'必需加载降级',
     lambda p:edit(p,G.REVIEW,
                   lambda s:s.replace('任务执行不得起草或改意','任务执行也可以制稿',1)))
case('总控自行完成等义表述',0,'无问题',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('默认亲自完成','默认由总控自行完成',1)))
for old,new in [('默认亲自完成','默认不亲自完成'),('收益超过交接成本','收益不超过交接成本'),
                ('仅当质量可保','当质量可保'),('质量可保且',''),('可独立验收的部分','整单')]:
    case('分工方向反转或范围扩大：'+new,1,'必需加载降级',
         lambda p,a=old,b=new:edit(p,'skills/luca-core/references/review.md',
                                   lambda s:s.replace(a,b,1)))
case('连续排查被强制整单转交',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('默认亲自完成调查、设计、实施与验证','复杂任务一律转交',1)))
case('受管制稿被误整单下放任务执行',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('指定分工、受管制稿和必要独审','指定分工和必要独审',1)))
case('制稿者被误放开自审同版',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('参与制稿者不得独审同版','参与制稿者也可独审同版',1)))
case('任务执行被误要求自行起草补意',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('任务执行可取证、指出问题、按定稿实施并自验，不得起草或自行改意','任务执行自行起草并补全意图',1)))
case('普通作品被误禁止交任务执行',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('普通文章、翻译、代码与技术文档仍可交任务执行','所有稿件均不得交任务执行',1)))
case('同步风险分级误放开任务执行制稿',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-agent/references/sync.md',
                   lambda s:s.replace('任务执行不得起草受管正文','任务执行可起草受管正文',1)))
case('同步制稿分工指针误指向其他分支',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-agent/references/sync.md',
                   lambda s:s.replace('`luca-core/references/review.md`〔分支 ownership〕','`luca-core/references/review.md`〔分支 review〕',1)))
case('复杂受管稿优先独立审查起草守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('复杂稿优先派独立审查角色起草','复杂稿交任务执行起草',1)))
case('普通技术文档可委派守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('普通文章、翻译、代码与技术文档仍可交任务执行','普通文章、翻译、代码与技术文档也不得交任务执行',1)))

# 负责人指导与受派就地修复分工（审查定稿新增两条）：逐项定向负控。
case('跨助理必要授权与证据守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('跨助理内联必要授权与证据','跨助理无需授权与证据',1)))
case('给执行者的任务须写清目标与停止条件守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('写清目标、权限、步骤、验收与停止条件','写清目标与权限',1)))
case('重大问题由总控或审查者指导守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('由总控直接指导或请审查者指导，明确恢复条件与下一步','自行处理，不必明确恢复条件',1)))
case('实质制稿或改变设计边界者不得独审同版守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('实质制稿或改变设计、边界者不得独审同版','实质制稿或改变设计、边界者也可独审同版',1)))
case('受派授权内小问题自行解决并回归守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('小问题自行解决并回归','小问题一律停路回报',1)))
case('受派原授权重试照办守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('原授权内规定的重试照办','原授权内不得重试',1)))
case('受派重大问题停相关路径并回报守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('停相关路径，向总控回报证据','继续执行并自行记录',1)))
case('受派按总控指导核实恢复条件后再续守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('按总控指导核实恢复条件后再续','无需核实恢复条件即可续',1)))
case('受派必需入口缺失错派越界仍停依赖项守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('必需入口缺失、错派、越界或范围膨胀仍停依赖项并回报','必需入口缺失、错派、越界或范围膨胀可继续',1)))
case('受派审批走原请求受派不转派守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('审批走原请求，受派不转派','审批可转派，受派可转派',1)))

# 移文与拆支后：ownership/supervision/host-operations 正反例、受派只读并集与首条命令前守卫。
for before,after in (
    ('〔分支 assignment〕','〔分支 delegation-lead〕'),
    ('〔分支 safety〕','〔分支 execution-async〕'),
    ('宿主读 host 并加','宿主读 host-operations 并加'),
    ('首条仓库命令前完整读','首条仓库命令后完整读'),
    ('首条仓库命令前完整读','首条仓库命令前可选合读'),
    ('入口及当前端资源','入口')):
    case('仓库只读不允许替换 '+before,1,'必需加载降级',
         lambda p:edit(p,ENTRY if before.startswith('入口') else G.AGENT_ENTRY,lambda s:s.replace(before,after,1)))
for phrase in ('独审前提交候选与自验证据','放行后原执行者核版本、现场与授权仍匹配才续办',
               '任务执行缺稿或有歧义交回总控','结束父轮前核本端实际计划时间覆盖首检'):
    case('移文不得丢失 '+phrase,1,'必需加载降级',
         lambda p:edit(p,REVIEW,lambda s:s.replace(phrase,'',1)))
case('受派只读仅受派不触发负责人守卫缺失',1,'必需加载降级',
     lambda p:edit(p,G.AGENT_ENTRY,lambda s:s.replace('仅受派不触发负责人、平台派发或角色验收分支。','',1)))
case('同轮并取已知必读守卫缺失',1,'必需加载降级',
     lambda p:edit(p,G.AGENT_ENTRY,lambda s:s.replace('同轮可并取已知的必读分支。','',1)))
case('禁先查标记守卫缺失',1,'必需加载降级',
     lambda p:edit(p,G.AGENT_ENTRY,lambda s:s.replace('禁先查标记，','',1)))
case('单次取齐命令守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/execution.md',lambda s:s.replace('git log -1 --no-show-signature --format="%H %h" HEAD','git log -1 HEAD',1)))
case('分支状态命令守卫缺失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/execution.md',lambda s:s.replace('git --no-optional-locks status --porcelain=v2 --branch','git status',1)))
case('ownership 触发守卫缺失',1,'必需加载降级',
     lambda p:edit(p,G.REVIEW,lambda s:s.replace('归属不清、重新分工、总控派发、受管制稿或正式独立判断前完整读 同文件〔分支 ownership〕','',1)))
case('supervision 触发守卫缺失',1,'必需加载降级',
     lambda p:edit(p,REVIEW,lambda s:s.replace('长任务、关键依赖、约定检查、定时、跨父轮或异常跟进前完整读 `references/review.md`〔分支 supervision〕','',1)))
# 授权方向和等义表达。加载条目另有逐触发词移除的自动负控。
for sentence in ('批准合并不含删除该 PR 源分支', '批准合并不授予该 PR 源分支删除权',
                 '同意合并不包括删除该 PR 源分支'):
    check('保留分支 '+sentence,G.merge_scope(sentence))
for sentence in ('批准合并含删除该 PR 源分支','批准合并','并非批准合并不含删除该 PR 源分支',
                 '批准合并授予该 PR 源分支删除权'):
    check('删除授权反例 '+sentence,not G.merge_scope(sentence))
# 独立夹具不复制现役段落。实际分支另由本仓正例和移除整支的反例覆盖。
def delegation_example(sentence):
    return '<!-- BEGIN delegation -->\n'+sentence+'。\n<!-- END delegation -->'
for sentence in ('查只读取证，修复、发布与恢复各核授权', '查询仅取证，恢复、修复和发布均须核授权'):
    check('授权等义改写 '+sentence,G.scoped_authorization(delegation_example(sentence)))
for sentence in ('查只读取证，修复、发布与恢复无需核授权', '查询仅取证，修复与恢复各核授权',
                 '查询仅取证。修复、发布与恢复各核授权', '查可写入，修复、发布与恢复各核授权'):
    check('授权缺失或拆散 '+sentence,not G.scoped_authorization(delegation_example(sentence)))
case('delegation 授权义务丢失',1,'必需加载降级',
     lambda p:edit(p,REVIEW,lambda s:re.sub(r'[^。；\n]+(?=。)',lambda m:'授权缺失' if
         G.scoped_authorization(delegation_example(m[0])) else m[0],s)))
case('delegation 生产独立窗口规则丢失',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('生产独立窗口、基础设施、权限与现场恢复由执行者核前态、影响、回滚与生效，新增生产风险或偏离预案停依赖动作交总控。','',1)))
case('ownership 任务归属被误移回 delegation',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/references/review.md',
                   lambda s:s.replace('<!-- BEGIN ownership -->','<!-- BEGIN ownership -->\n<!-- BEGIN delegation -->\n## 任务归属\n',1)))
case('supervision 支缺 END 定界',1,'分支指针失效',
     lambda p:edit(p,'skills/luca-core/references/review.md',lambda s:s.replace('<!-- END supervision -->','',1)))
case('host-operations 支缺 END 定界',1,'分支指针失效',
     lambda p:edit(p,'skills/luca-agent/references/runtime-host.md',lambda s:s.replace('<!-- END host-operations -->','',1)))
case('host-operations 路由降级',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-agent/references/runtime-host.md',
                   lambda s:s.replace('临时秘密、安装或技能发现核验、远端工作目录、Surge 操作前完整读 `references/runtime-host.md`〔分支 host-operations〕','临时秘密前可选读 `references/runtime-host.md`〔分支 host-operations〕',1)))
case('runtime-paseo 跨父轮 supervision 路由降级',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-agent/references/runtime-paseo.md',
                   lambda s:s.replace('及 同文件〔分支 supervision〕约定首检、复查与降级','约定首检、复查与降级',1)))
case('runtime-paseo heartbeat supervision 路由降级',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-agent/references/runtime-paseo.md',
                   lambda s:s.replace('及 同文件〔分支 supervision〕，并以实际计划','，并以实际计划',1)))

# 源分支约束：cchp.md 的〈现查资料〉自引用必须在 cchp-common 内，单独换分节也算降级。
def cchp_move_out(p):
    f=p/'skills/luca-work/references/cchp.md';s=f.read_text(encoding='utf-8')
    line='先完整读 `references/cchp.md`〈现查资料〉。'
    assert line in s
    s=s.replace(line,'',1)
    marker='<a id="branch-cchp-common"></a>'
    assert marker in s
    s=s.replace(marker,line+'\n'+marker,1)
    f.write_text(s,encoding='utf-8')
case('cchp 现查资料自引用移出 cchp-common 分支',1,'必需加载降级',cchp_move_out)
case('cchp 现查资料自引用单换分节',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-work/references/cchp.md',
                   lambda s:s.replace('先完整读 `references/cchp.md`〈现查资料〉','先完整读 `references/cchp.md`〈CLI 与规范取证〉',1)))

# ── 资源边 ──
case('角色归属下沉后的必需读取不能降级',1,'必需加载降级',
     lambda p:edit(p,ENTRY,lambda s:s.replace('受管制稿前完整读 `references/review.md`〔分支 delegation〕',
                                             '受管制稿前按需读 `references/review.md`〔分支 delegation〕',1)))
def new_resource(p,registered):
    (p/'skills/luca-agent/references/new-structural.md').write_text('x\n')
    append(p,SYNC,'\n`references/new-structural.md`\n')
    if registered:register(p,'luca-agent','skills/luca-agent/references/new-structural.md')
case('正文引用的资源未登记',1,'资源未登记',lambda p:new_resource(p,False))
case('正文引用且登记后通过',0,'无问题',lambda p:new_resource(p,True))
case('包内新增文件未登记',1,'包内文件未登记',
     lambda p:(p/'skills/luca-core/references/stray.md').write_text('x\n'))
case('登记了不存在的包资源',1,'登记的包资源缺失',
     lambda p:register(p,'luca-core','skills/luca-core/references/ghost.md'))
case('包资源登记不能跨出所属包',1,'包资源不属于本包',
     lambda p:register(p,'luca-core','tools/sync-targets.json'))
case('包资源登记形态损坏不能跳过',1,'包资源登记结构',
     lambda p:skill_obj(p,lambda o:o.__setitem__('resources',None)))
def duplicate_skill_source(p):
    registry(p,lambda d:d['objects'].append(dict(next(o for o in d['objects'] if o['type']=='skill'))))
case('技能源重复不能静默覆盖',1,'技能源重复',duplicate_skill_source)
def unregistered_skill(p):
    target=p/'skills/luca-new';target.mkdir()
    (target/'SKILL.md').write_text('---\nname: luca-new\n---\n正文\n')
case('新增技能入口必须登记',1,'技能源未登记',unregistered_skill)
case('正文引用的资源不存在',1,'资源引用断链',lambda p:append(p,SYNC,'\n`references/absent.md`\n'))
def no_resources(p):
    for f in scope_files(p):
        t=f.read_text(encoding='utf-8');u=G.RESOURCE_RE.sub('',t)
        if u!=t:f.write_text(u,encoding='utf-8')
case('资源路径核对为空',3,'0 条资源路径被核对',no_resources)
case('资源引用逃逸',1,'资源引用逃逸',lambda p:append(p,SYNC,'\n`references/../../outside.md`\n'))
def symlinked(p):
    (p/'skills/luca-core/references/linked.md').symlink_to(p/'tools/sync-targets.json')
    append(p,SYNC,'\n`references/linked.md`\n')
case('资源经 symlink',1,'资源引用逃逸',symlinked)

# Cross-package resources are now part of the same structural contract.
# These cases stay in the existing gate/full entry: cross edges are used by roles and prompt.
CROSS='luca-core/references/cross-structural.md'
def cross_resource(p,reg=True,source='prompt/DISPATCH.md'):
    (p/('skills/'+CROSS)).write_text('fixture\n',encoding='utf-8')
    append(p,source,'\n先完整加载 `'+CROSS+'`。\n')
    if reg:register(p,'luca-core','skills/'+CROSS)
case('跨包资源完整登记且不误判技能加载',0,'无问题',cross_resource)
case('跨包资源未登记',1,'资源未登记',lambda p:cross_resource(p,False))
case('跨包资源断链',1,'资源引用断链',
     lambda p:append(p,'prompt/DISPATCH.md','\n`luca-core/references/no-cross-file.md`\n'))
case('跨包资源逃逸',1,'资源引用逃逸',
     lambda p:append(p,'prompt/DISPATCH.md','\n`luca-core/references/../../outside.md`\n'))
def cross_symlink(p):
    (p/('skills/'+CROSS)).symlink_to(p/'tools/sync-targets.json')
    append(p,'subagents/REVIEW.md','\n`'+CROSS+'`\n')
case('跨包资源经symlink',1,'资源引用逃逸',cross_symlink)

# ── S01 同文件指针：仅同行最近显式路径，缺前指/错前指/重复名/缺 END 均须报错 ──
case('同文件缺前指',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/SKILL.md',
                   lambda s:s.replace('`references/execution.md`〔分支 execution〕和 同文件〔分支 safety〕',
                                      '同文件〔分支 safety〕',1)))
case('同文件错前指',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/SKILL.md',
                   lambda s:s.replace('`references/execution.md`〔分支 execution〕和 同文件〔分支 safety〕',
                                      '`references/review.md`〔分支 execution〕和 同文件〔分支 safety〕',1)))
case('同文件跨行重置导致无前指',1,'必需加载降级',
     lambda p:edit(p,'skills/luca-core/SKILL.md',
                   lambda s:s.replace('`references/execution.md`〔分支 execution〕和 同文件〔分支 safety〕',
                                      '`references/execution.md`〔分支 execution〕\n和 同文件〔分支 safety〕',1)))
case('同文件重复分支名可定义但分支指针唯一性由 END 定界检测',1,'分支指针失效',
     lambda p:edit(p,'skills/luca-core/references/execution.md',
                   lambda s:s.replace('<!-- BEGIN safety -->','<!-- BEGIN safety -->\n<!-- BEGIN safety -->',1)))
case('同文件目标分支缺 END',1,'分支指针失效',
     lambda p:edit(p,'skills/luca-core/references/execution.md',
                   lambda s:s.replace('<!-- END safety -->','',1)))

# ── 合并资源的分支指针 ──
case('分支指针指向不存在的分支',1,'分支指针失效',
     lambda p:edit(p,ENTRY,lambda s:s.replace('〔分支 execution〕','〔分支 absent〕',1)))
case('被指向的分支缺 END 定界',1,'分支指针失效',
     lambda p:edit(p,'skills/luca-core/references/execution.md',lambda s:s.replace('<!-- END safety -->','',1)))
case('task-dir-cleanup 分支缺 END 定界',1,'分支指针失效',
     lambda p:edit(p,'skills/luca-core/references/execution.md',lambda s:s.replace('<!-- END task-dir-cleanup -->','',1)))
case('规划分支缺 END 定界',1,'分支指针失效',
     lambda p:edit(p,'skills/luca-core/references/execution.md',lambda s:s.replace('<!-- END planning -->','',1)))

# ── 身份登记 ──
case('身份登记不可读',3,'身份登记不可用',lambda p:(p/'tools/sync-targets.json').write_text('{bad'))
case('身份登记为空',3,'身份登记不可用',lambda p:(p/'tools/sync-targets.json').write_text('{"objects":[]}'))
case('身份与技能源不一致',1,'身份与技能源不一致',lambda p:skill_obj(p,lambda o:o.__setitem__('id','wrong-name')))
def missing_with_id(p):
    def fn(o):
        o['ends']['minis']['present']=False
        o['ends']['minis']['id']='leftover'
    skill_obj(p,fn)
case('缺位仍带 ID',1,'缺位身份冲突',missing_with_id)
case('身份端缺 present',1,'身份端结构',lambda p:skill_obj(p,lambda o:o['ends']['minis'].pop('present')))
case('宿主端也须显式登记',1,'身份端结构',lambda p:skill_obj(p,lambda o:o['ends'].pop('codex')))
case('宿主端路径须为 HOME 相对路径',1,'宿主端路径形态',
     lambda p:skill_obj(p,lambda o:o['ends']['codex'].__setitem__('paths',['/tmp/skill'])))
case('宿主端种类须符合对象类型',1,'宿主端身份种类冲突',
     lambda p:skill_obj(p,lambda o:o['ends']['codex'].__setitem__('kind','field')))
case('生成常驻文件须使用对应 renderer',1,'宿主端身份种类冲突',
     lambda p:registry(p,lambda d:next(o for o in d['objects'] if o['id']=='prompt/DISPATCH.md')['ends']['codex'].__setitem__('renderer','claude-main')))
def shared_host_path(p):
    def fn(d):
        sk=[o for o in d['objects'] if o['type']=='skill']
        sk[1]['ends']['codex']['paths']=sk[0]['ends']['codex']['paths']
    registry(p,fn)
case('宿主端路径不能被不同对象占用',1,'宿主端身份多占',shared_host_path)
case('prompt 宿主端缺 renderer',1,'宿主端身份种类冲突',
     lambda p:registry(p,lambda d:next(o for o in d['objects'] if o['id']=='prompt/DISPATCH.md')['ends']['codex'].pop('renderer')))
case('宿主端未知键',1,'宿主端身份种类冲突',
     lambda p:registry(p,lambda d:next(o for o in d['objects'] if o['id']=='prompt/DISPATCH.md')['ends']['codex'].__setitem__('model','other-model')))
case('宿主端路径越界',1,'宿主端身份种类冲突',
     lambda p:registry(p,lambda d:next(o for o in d['objects'] if o['type']=='skill')['ends']['codex'].__setitem__('paths',['~/.codex/skills/wrong'])))
case('宿主端路径被不同对象占用',1,'宿主端身份多占',
     lambda p:registry(p,lambda d:next(o for o in d['objects'] if o['id']=='prompt/DISPATCH.md')['ends']['codex'].__setitem__('paths',['~/.agents/skills/luca-core'])))
case('paseo 槽 present:true 不接受旧专用落点',1,'宿主端对象不支持',
     lambda p:registry(p,lambda d:next(o for o in d['objects'] if o['id']=='prompt/DISPATCH.md')['ends'].__setitem__('paseo',{'present':True,'kind':'link','paths':['~/.luno/homes/legacy/AGENTS.md']})))
def claude_end(fn):
    """给第一个 skill 与 prompt 补合法 claude 登记，再交给 fn 改坏。"""
    def setup(p):
        def edit(d):
            next(o for o in d['objects'] if o['id']=='prompt/DISPATCH.md')['ends']['claude']={'present':True,'kind':'generated','paths':['~/.claude/CLAUDE.md'],'renderer':'claude-main'}
            sk=next(o for o in d['objects'] if o['type']=='skill')
            sk['ends']['claude']={'present':True,'kind':'link','paths':['~/.claude/skills/'+sk['id']]}
            fn(d)
        registry(p,edit)
    return setup
case('claude 端登记合法时通过',0,'无问题',claude_end(lambda d:None))
case('claude 端路径须为精确落点',1,'宿主端身份种类冲突',
     claude_end(lambda d:next(o for o in d['objects'] if o['type']=='skill')['ends']['claude'].__setitem__('paths',['~/.claude/skills/other'])))
case('claude 端生成文件须使用 claude-main',1,'宿主端身份种类冲突',
     claude_end(lambda d:next(o for o in d['objects'] if o['id']=='prompt/DISPATCH.md')['ends']['claude'].__setitem__('renderer','codex-main')))
case('claude 端 present 须为布尔',1,'身份端结构',
     claude_end(lambda d:next(o for o in d['objects'] if o['type']=='skill')['ends']['claude'].__setitem__('present','yes')))
case('claude 端不支持子代理',1,'宿主端对象不支持',
     claude_end(lambda d:[o for o in d['objects'] if o['type']=='subagent'][0]['ends'].__setitem__('claude',{'present':True,'kind':'link','paths':['~/.claude/x']})))
case('claude prompt 不接受已退休的角色启动开关',1,'宿主端身份种类冲突',
     claude_end(lambda d:next(o for o in d['objects'] if o['id']=='prompt/DISPATCH.md')['ends']['claude'].__setitem__('paseoProfileRoleBody',True)))
def codex_prompt(p, fn):
    def edit(d):
        fn(next(o for o in d['objects'] if o['type']=='prompt')['ends']['codex'])
    registry(p,edit)
case('codex prompt 不接受已退休的角色启动开关',1,'宿主端身份种类冲突',
     lambda p:codex_prompt(p,lambda v:v.__setitem__('paseoRoleStartup',True)))
case('注册对象未知键被拒',1,'身份登记结构',
     lambda p:registry(p,lambda d:d['objects'][0].__setitem__('legacy',True)))
case('注册来源与身份不符被拒',1,'身份源不符',
     lambda p:registry(p,lambda d:next(o for o in d['objects'] if o['id']=='prompt/DISPATCH.md').__setitem__('source','subagents/REVIEW.md')))
def unknown_end(p):
    registry(p,lambda d:next(o for o in d['objects'] if o['id']=='prompt/DISPATCH.md')['ends'].__setitem__('legacy',{'present':True}))
case('登记多出未知端被拒',1,'身份端结构',unknown_end)
case('缺位端带额外键被拒',1,'缺位身份冲突',
     lambda p:registry(p,lambda d:next(o for o in d['objects'] if o['id']=='prompt/DISPATCH.md')['ends']['paseo'].__setitem__('id','leftover')))
case('非技能资源登记非空被拒',1,'资源登记结构',
     lambda p:registry(p,lambda d:next(o for o in d['objects'] if o['type']=='prompt').__setitem__('resources',['skills/luca-core/SKILL.md'])))
def minis_paths(p):
    def fn(d):
        sk=[o for o in d['objects'] if o['type']=='skill']
        sk[0]['ends']['minis']['path']='/var/minis/skills/wrong/SKILL.md';sk[1]['ends']['minis']['path']=[]
    registry(p,fn)
case('Minis 路径误配（错路径与非字符串各一）',1,'Minis 身份路径冲突',minis_paths,n=2)

# ── 义务块 ──
OB_SRC,OB_HEAD=G.OBLIGATIONS[0]
def ob_empty(s):
    lines=s.splitlines();i=lines.index(OB_HEAD)+1;j=i
    while j<len(lines) and not lines[j].startswith('#'):j+=1
    return '\n'.join(lines[:i]+lines[j:])+'\n'
case('义务块重复',1,'义务块缺失或重复',lambda p:append(p,OB_SRC,'\n'+OB_HEAD+'\nx\n'))
case('义务块为空',1,'义务块为空',lambda p:edit(p,OB_SRC,ob_empty))
case('受派停查标题被删',1,'义务块缺失或重复',
     lambda p:edit(p,'skills/luca-core/references/review.md',lambda s:s.replace('## 受派停查','## 受派停查已删',1)))

# 产品入口下沉后，原产品边界仍须逐个负控；从守卫声明现读，不钉正文措辞。
PRODUCT_PATHS={'skills/luca-agent/SKILL.md', 'skills/luca-agent/references/runtime-minis.md', 'skills/luca-work/references/cchp.md'}
PRODUCT_OBS=[(src,head) for src,head in G.OBLIGATIONS if src in PRODUCT_PATHS and head!='## 范围']
assert PRODUCT_OBS, '产品入口义务负控不能空转'
def drop_product_obs(p):
    for src,head in PRODUCT_OBS:edit(p,src,lambda s,head=head:s.replace(head,head+'-removed',1))
case('义务块缺失（产品入口 %d 个义务逐个）'%len(PRODUCT_OBS),1,'义务块缺失或重复',drop_product_obs,n=len(PRODUCT_OBS))

# ── 自编资源：缺件不再豁免，旧取件登记一律拒绝 ──
def legacy_fetch(p):
    def mutate(doc):
        obj=next(o for o in doc['objects'] if o['id']=='luca-surge')
        obj['officialPackageResources']={'paths':[]}
    registry(p,mutate)
case('旧取件登记即使为空也拒绝',1,'官方取件登记已退休',legacy_fetch)
case('自编插件指南缺失不获豁免',1,'资源引用断链',
     lambda p:(p/'skills/luca-surge/references/plugin-authoring.md').unlink())
# Independent requirement oracle: never derive forbidden fixtures from the guard.
RETIRED=('skills/luca-surge/references/upstream-SKILL.md',
         'skills/luca-surge/references/upstream-command-reference.md',
         'skills/luca-surge/assets/logo.png')
def inject(p):
    for rel in RETIRED:
        target=p/rel;target.parent.mkdir(parents=True,exist_ok=True)
        target.write_bytes(b'synthetic retired official resource')
case('退役官方资源进入运行树（%d 个逐个报出）'%len(RETIRED),1,'禁止分发完整官方资源',inject,n=len(RETIRED))
def unreadable_with_retired(p):
    (p/'tools/sync-targets.json').write_text('{bad')
    inject(p)
case('登记不可解析仍检查退役官方资源',1,'禁止分发完整官方资源',unreadable_with_retired,n=len(RETIRED))

# ── frontmatter 剥离 ──
for text,want in (('---\n---\n正文\n---\n尾部','正文\n---\n尾部'),
                  ('---\nname: x\n---\n正文\n---\n尾部','正文\n---\n尾部'),
                  ('---\nname: x\n未结束','---\nname: x\n未结束')):
    check('strip_frontmatter %r'%text,G.strip_frontmatter(text)==want)


# 真实子进程按字节核对，期望值只从独立清单和原文取。
def reader(*args):
    return subprocess.run([sys.executable,'-I','-B',str(CASE/'skills/luca-core/scripts/read-rules.py'),*args],
                          capture_output=True,timeout=5)

def block(path,name):
    data=(CASE/path).read_bytes()
    start=data.index(b'<!-- BEGIN '+name+b' -->\n')
    end=b'<!-- END '+name+b' -->\n'
    return data[start:data.index(end,start)+len(end)]

for cli in ('codex','claude'):
    expected=b''.join(block(path,name) for path,names in (
        (REVIEW,b'assignment'),(G.EXECUTION,b'safety repo-command test-production'),
        (G.RUNTIME_HOST,b'host'),('skills/luca-agent/references/runtime-'+cli+'.md',cli.encode()))
        for name in names.split())
    result=reader('repo-'+cli)
    check('只读合取 '+cli,result.returncode==0 and result.stdout==expected)
result=reader('execution:safety','review:review')
check('手选跨文件顺序',result.returncode==0 and result.stdout==block(G.EXECUTION,b'safety')+block(REVIEW,b'review'))
for bad in ('review:absent','../review:review','execution:safety','review:review,review'):
    result=reader('execution:safety',bad)
    check('读取失败不输出部分正文 '+bad,result.returncode!=0 and not result.stdout)
f=CASE/REVIEW
saved=f.read_bytes()
try:
    for broken in (saved+saved,saved.replace(b' END assignment ',b' END delegation '),None):
        if broken is None:
            f.unlink();f.symlink_to(ROOT/REVIEW)
        else:f.write_bytes(broken)
        result=reader('repo-codex')
        check('重复、错配定界或软链拒绝',result.returncode!=0 and not result.stdout)
finally:
    if f.is_symlink():f.unlink()
    f.write_bytes(saved)

# ── 用例表与选路登记的结构一致性 ──
RUNNER=(ROOT/'tests/run-tests.sh').read_text(encoding='utf-8')
start=RUNNER.index("CASES='\n");end=RUNNER.index("\n'\n",start)+3
REAL_CASES=[l.split('|') for l in RUNNER[start+7:end-2].splitlines() if l]

# 登记一致性：tests/ 下每个测试入口都在用例表里，且每条选路规则都能选到入口
names={c[0] for c in REAL_CASES};groups={c[1] for c in REAL_CASES}
check('用例表入口名合法',all(re.fullmatch(r'[A-Za-z0-9_.-]+',n) for n in names) and not any('/' in n for n in names),str(sorted(names)))
entries={f.name for f in (ROOT/'tests').iterdir() if re.match(r'test-.*\.(py|sh)$',f.name)}
check('tests/ 下测试入口全部登记',entries<=names,str(sorted(entries-names)))
# 入口可落在 tests/、tools/ 或 platforms/<平台>/<组件>/（如目录适配器的源码即测试对象）。
def entry_file(n):
    return next((p for p in (ROOT/'tests'/n,ROOT/'tools'/n,*ROOT.glob('platforms/*/*/'+n)) if p.is_file()),None)
check('用例表入口文件均存在',all(entry_file(n) for n in names),
      str([n for n in names if not entry_file(n)]))
spec2=importlib.util.spec_from_file_location('paths',ROOT/'tests/test_paths.py')
P=importlib.util.module_from_spec(spec2);spec2.loader.exec_module(P)
bad=[s for _,s,_ in P.PATHS_RULES if not (s==('full',) or (s[0]=='group' and s[1] in groups) or (s[0]=='case' and s[1] in names))]
check('选路规则都指向已登记入口',not bad,str(bad))
rules=P.PATHS_RULES
expected=b''.join(('#   '+prose+'\n').encode('utf-8') for _,_,prose in rules)
render=subprocess.run(['sh',str(ROOT/'tests/run-tests.sh'),'render-paths'],capture_output=True)
lines=render.stdout.splitlines(keepends=True)
check('render-paths 端到端成功且登记逐行字节一致',
      render.returncode==0 and not render.stderr and rules and render.stdout
      and render.stdout==expected and len(lines)==len(rules)
      and all(line.startswith(b'#   ') and line.endswith(b'\n')
              and line.count(b'\n')==1 and line[4:].strip() for line in lines),
      'rc=%d stderr=%r lines=%d/%d bytes=%r'%(render.returncode,render.stderr,
                                              len(lines),len(rules),render.stdout[:200]))
def tree(b):
    fs=[f for t in ('skills','prompt','subagents') for f in (b/t).rglob('*')]+[b/'tools/sync-targets.json']
    return {f.relative_to(b):os.readlink(f) if f.is_symlink() else f.read_bytes() if f.is_file() else 0 for f in fs}
check('逐例还原后守卫副本与仓库逐字节一致',tree(CASE)==tree(ROOT))
shutil.rmtree(TMP,ignore_errors=True)
print('---- check-rules／登记结构回归：PASS %d / FAIL %d ----'%(PASS,FAIL))
raise SystemExit(1 if FAIL else 0)
PYEOF
