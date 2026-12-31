#!/usr/bin/env python3
"""在完整本地仓库复现可信 PR 或 main 推送的署名与 selected 步骤。仅处理已审代码。"""
import argparse
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import stat
import subprocess
import sys
import tempfile

import yaml


# 收到中断时只记请求。当前前台步骤在独立会话中收尾，避免直接杀死
# 已启动独立测试进程组的 runner，或在子进程仍占用工作目录时清理。
stopping = 0


def interrupt(signum, frame):
    global stopping
    stopping = stopping or signum


class StillRunning(Exception):
    pass


def step(argv, *, nested=False, input_text=None, **kwargs):
    if stopping:
        raise InterruptedError
    stdin = subprocess.PIPE if input_text is not None else subprocess.DEVNULL
    with subprocess.Popen(argv, stdin=stdin, start_new_session=True, **kwargs) as child:
        stdout, _ = child.communicate(input_text)
        try:
            os.killpg(child.pid, 0)
        except ProcessLookupError:
            pass
        except OSError as exc:
            raise StillRunning from exc
        else:
            raise StillRunning
        # selected 的 runner 为每个入口另开会话。只有正常汇总的 0/1
        # 能证明它完成收尾。基础设施失败或意外退出都保留外层仓库。
        if nested and child.returncode not in (0, 1):
            print(f'selected 退出码 {child.returncode}', file=sys.stderr)
            raise StillRunning
        if stopping:
            raise InterruptedError
        if child.returncode:
            raise subprocess.CalledProcessError(child.returncode, argv)
        return stdout


def sha(value):
    if not re.fullmatch('[0-9a-f]{40}', value) or value == '0' * 40:
        raise argparse.ArgumentTypeError('需要非零完整提交 SHA')
    return value


def copy_cache(source, dest):
    """只复制专用缓存中的普通内容，源不得被并发修改。"""
    if not source.is_absolute() or source.resolve(strict=True) != source:
        raise ValueError('缓存路径必须是无软链的绝对路径')
    if not source.is_dir() or source.stat().st_uid != os.getuid() or source.stat().st_mode & 0o077:
        raise ValueError('须使用当前用户独占的 0700 专用缓存目录')
    cache = source / '_cacache'
    if not stat.S_ISDIR(cache.lstat().st_mode):
        raise ValueError('缺少普通 _cacache 目录')
    def fail(error):
        raise error
    for root, dirs, files, fd in os.fwalk(cache, onerror=fail):
        if stopping:
            raise InterruptedError
        target = dest / Path(root).relative_to(source)
        target.mkdir(mode=0o700)
        for name in dirs:
            if not stat.S_ISDIR(os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode):
                raise ValueError('缓存目录中有软链')
        for name in files:
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
            if not stat.S_ISREG(os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode):
                raise ValueError('缓存含特殊文件')
            with os.fdopen(os.open(name, flags, dir_fd=fd), 'rb') as src:
                info = os.fstat(src.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                    raise ValueError('拒绝缓存中的特殊文件或硬链接')
                with (target / name).open('xb') as out:
                    shutil.copyfileobj(src, out)


def node_tools(root, bindir, cache):
    """仅给 npm ci 增加离线参数。依赖选择和安装仍由受测树负责。"""
    tools = root / 'bin'
    tools.mkdir()
    local = root / 'npm'
    local.mkdir()
    if cache:
        copy_cache(cache, local)
    if not bindir:
        # 避免 require_tools 在 /usr/bin 找到未包装的 npm 后联网。
        return '', str(tools)
    if not bindir.is_absolute() or ':' in str(bindir):
        raise ValueError('Node 目录须为单个绝对路径')
    node, npm = bindir / 'node', bindir / 'npm'
    if not node.is_file() or not os.access(node, os.X_OK):
        raise ValueError('node 不可执行')
    (tools / 'node').symlink_to(node)
    if npm.is_file() and os.access(npm, os.X_OK):
        wrapper = tools / 'npm'
        wrapper.write_text(
            '#!/bin/sh\nset -eu\n'
            'if [ "$1" = ci ]; then set "$@" --offline --cache ' + shlex.quote(str(local)) + '; fi\n'
            'exec ' + shlex.quote(str(npm)) + ' "$@"\n', encoding='utf-8')
        wrapper.chmod(0o700)
    return str(node), str(tools)


# 仅核对本地入口映射的工作流、job 和步骤。触发过滤器由 GitHub 裁定。
def coverage(repo, event):
    expected = {}
    if event != 'pull_request_target':
        expected['tests.yml'] = {'tests': ['uses:actions/checkout', 'python-deps', 'runner-node', 'selected']}
    if event != 'pull_request':
        expected['commit-identities.yml'] = {'identities': ['uses:actions/checkout', '核对提交署名']}
    gaps = []
    directory = repo / '.github/workflows'
    for path in sorted(directory.glob('*')):
        if path.suffix not in ('.yml', '.yaml'):
            continue
        if path.is_symlink() or not path.is_file():
            raise ValueError(f'工作流不是普通文件 {path.name!r}')
        try:
            doc = yaml.safe_load(path.read_text(encoding='utf-8'))
            # PyYAML 默认按 YAML 1.1 将未加引号的 on 解析为 True。
            events = doc.get('on', doc.get(True))
            if isinstance(events, str):
                events = [events]
            if not isinstance(events, (dict, list)) or not events:
                raise ValueError
            if not all(isinstance(e, str) for e in events):
                raise ValueError
            if event not in events:
                continue
            jobs = expected.pop(path.name, {})
            if not doc['jobs']:
                raise ValueError
            for name, job in doc['jobs'].items():
                steps = []
                for step in job.get('steps', []):
                    if 'uses' in step:
                        steps.append('uses:' + step['uses'].split('@')[0])
                    else:
                        steps.append(step.get('name') if 'run' in step else None)
                if steps != jobs.pop(name, None) or 'strategy' in job or 'uses' in job:
                    gaps.append(f'{event} {path.name!r} 任务 {name!r} 或步骤未覆盖')
            gaps.extend(f'{event} {path.name!r} 缺少任务 {name!r}' for name in jobs)
        except (AttributeError, KeyError, TypeError, ValueError, yaml.YAMLError):
            gaps.append(f'{event} {path.name!r} 无法判定')
    gaps.extend(f'{event} {name} 缺少预期工作流' for name in expected)
    for gap in gaps:
        print('本地覆盖待核：' + gap, file=sys.stderr, flush=True)
    return gaps


def selected(repo):
    workflow = repo / '.github/workflows/tests.yml'
    steps = yaml.safe_load(workflow.read_text(encoding='utf-8'))['jobs']['tests']['steps']
    matches = [s for s in steps if s.get('name') == 'selected']
    if len(matches) != 1 or not isinstance(matches[0].get('run'), str):
        raise ValueError('需要唯一的 selected 脚本')
    script = matches[0]['run']
    if not script.startswith('env -i ') or '# >>> CI_SELECT' not in script or '${{' in script:
        raise ValueError('selected 契约变化，请重新核对本地入口')
    return script


def run(args, root):
    repo = root / 'repo'
    env = dict(PATH='/usr/bin:/bin', HOME=str(root), LANG='C.UTF-8', TZ='UTC',
               GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL='/dev/null',
               GIT_NO_REPLACE_OBJECTS='1', GIT_ALLOW_PROTOCOL='file',
               GIT_NO_LAZY_FETCH='1', GIT_TERMINAL_PROMPT='0')
    def git(*cmd, cwd=repo):
        return step(['git', *cmd], cwd=cwd, env=env, stdout=subprocess.PIPE, text=True).strip()

    source = Path.cwd()
    if git('rev-parse', '--show-toplevel', cwd=source) != str(source) or git(
            'rev-parse', '--is-shallow-repository', cwd=source) != 'false':
        raise ValueError('请从完整本地仓库根运行')
    # 端点只经 stdin 查询。后续命令仅使用 Git 识别并回读的完整提交号。
    requested = (args.base, args.head)
    records = step(['git', 'cat-file', '--batch-check=%(objectname) %(objecttype)'],
                   cwd=source, env=env, text=True, stdout=subprocess.PIPE,
                   input_text='\n'.join(requested) + '\n').splitlines()
    if len(records) != 2:
        raise ValueError('无法核对两个提交对象')
    commits = []
    for expected, record in zip(requested, records):
        match = re.fullmatch(r'([0-9a-f]{40}) commit', record)
        if not match or match[1] != expected:
            raise ValueError('端点必须是本地已有的完整提交号')
        commits.append(match[1])
    base, head = commits
    git('init', '-q', 'repo', cwd=root)
    git('fetch', '-q', '--no-tags', str(source), base, head)
    for rev in (base, head):
        if git('cat-file', '-t', rev) != 'commit':
            raise ValueError('端点必须是提交对象')
    push = args.event == 'push'
    git('checkout', '-q', '--detach', head if push else base)
    print('远端待验：CodeQL、GitHub 托管检查及分支保护', flush=True)
    gaps = coverage(repo, 'push' if push else 'pull_request_target')
    print(f'base={base} head={head} checker={"after" if push else "base"}', flush=True)
    step(['python3', '-B', 'tools/check-commit-identities.py',
          '--base', base, '--head', head, *(['--allow-squash'] if push else [])], cwd=repo, env=env)
    if push:
        tree = git('rev-parse', head + '^{tree}')
        env.update(BEFORE_SHA=base, AFTER_SHA=head)
    else:
        tree = git('merge-tree', '--write-tree', base, head)
        merge = git('-c', 'user.name=Local CI', '-c', 'user.email=ci@invalid',
                    'commit-tree', tree, '-p', base, '-p', head, '-m', 'Local premerge')
        git('checkout', '-q', '--detach', merge)
        gaps.extend(coverage(repo, 'pull_request'))
        env.update(BASE_SHA=base, HEAD_SHA=head, MERGE_SHA=merge)
    if git('status', '--porcelain') or git('rev-parse', 'HEAD^{tree}') != tree:
        raise ValueError('受测工作树与目标不符')
    node, tools = node_tools(root, args.node_bin, args.npm_cache)
    env.update(EVENT_NAME=args.event, OBSERVATORY_TEST_NODE=node, PLUGIN_NODE_BIN=tools)
    target = f'after={head}' if push else f'merge={merge}'
    print(f'local {target} tree={tree} {git("--version")} python={sys.version.split()[0]} '
          f'PyYAML={yaml.__version__}', flush=True)
    step(['bash', '-e', '-o', 'pipefail', '-c', selected(repo)], cwd=repo, env=env, nested=True)
    if gaps:
        raise ValueError('署名和 selected 已通过，仍有未确认的工作流覆盖项')


def main(*, temp_parent='/tmp'):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--event', choices=('pull_request', 'push'), default='pull_request',
                        help='push 仅复验 main 推送，base/head 对应 before/after')
    parser.add_argument('--base', required=True, type=sha)
    parser.add_argument('--head', required=True, type=sha)
    parser.add_argument('--node-bin', type=Path, help='受信 Node/npm 所在目录')
    parser.add_argument('--npm-cache', type=Path, help='只读的专用 npm 缓存')
    args = parser.parse_args()
    if args.base == args.head:
        parser.error('base 和 head 相同')
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, interrupt)
    try:
        # CLI 不允许调用环境重定向仓库、可执行包装器或清理根。
        tmp = tempfile.mkdtemp(prefix='local-ci-', dir=temp_parent)
        initial = os.lstat(tmp)
        print(f'本地临时根 {tmp}', flush=True)
        retain = False
        try:
            run(args, Path(tmp))
        except StillRunning:
            retain = True
            print(f'无法确认进程组退出，保留 {tmp}', file=sys.stderr)
            return 2
        finally:
            if not retain:
                if not os.path.samestat(initial, os.lstat(tmp)):
                    raise ValueError(f'临时根被替换，停止清理 {tmp}')
                shutil.rmtree(tmp)
                if os.path.lexists(tmp):
                    raise ValueError(f'临时目录清理失败 {tmp}')
        if stopping:
            return 128 + stopping
    except InterruptedError:
        if stopping:
            return 128 + stopping
        raise
    except subprocess.CalledProcessError as exc:
        print(f'本地 CI 失败，{exc.cmd[0]} 退出码 {exc.returncode}', file=sys.stderr)
        return exc.returncode if exc.returncode > 0 else 1
    except (OSError, ValueError, TypeError, KeyError, yaml.YAMLError) as exc:
        print(f'本地 CI 不完整：{exc}', file=sys.stderr)
        return 2
    print('本地署名与 selected 通过。CodeQL 和 GitHub 托管检查仍待远端验证。')
    return 0


if __name__ == '__main__':
    sys.exit(main())
