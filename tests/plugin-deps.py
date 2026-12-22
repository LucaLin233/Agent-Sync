#!/usr/bin/env python3
"""CI 插件依赖安装：按 selector 只装命中的插件，从各自 lockfile 安装。

stdin 是 tests/test_paths.py 的 selector JSON。只处理 test-paseo-agent-setup.sh 与
test-paseo-tools.sh 两个入口；未命中的插件不安装、不运行。依赖只从 lockfile 与固定
registry 获取，忽略生命周期脚本，使用本轮独占的临时 HOME/cache，不继承调用方凭据、
缓存登录态或 npm 配置。安装与运行共同核验 PLUGIN_NODE_BIN 指定的 Node/npm 目录，
未指定时从 PATH 解析 Node 并核同目录 npm。退出码：0 成功或无需安装，1 安装失败，2 输入/环境不合格。
"""
import contextlib
import json
import os
import shutil
import subprocess
import sys
import tempfile

PLUGINS = {
    'test-paseo-agent-setup.sh': 'tools/paseo-agent-setup',
    'test-paseo-tools.sh': 'tools/paseo-tools',
}
REGISTRY = 'https://registry.npmjs.org'


def fail(msg, code=2):
    print('插件依赖失败：' + msg, file=sys.stderr)
    raise SystemExit(code)


def selected_plugins():
    try:
        doc = json.load(sys.stdin)
    except ValueError:
        fail('selector 不是 JSON')
    if not isinstance(doc, list):
        fail('selector 形态不合法')
    runner = os.path.join(os.path.dirname(__file__), 'run-tests.sh')
    with open(runner, encoding='utf-8') as source:
        lines = source.read().splitlines()
    first = lines.index("CASES='") + 1
    last = lines.index("'", first)
    cases = [row.split('|') for row in lines[first:last]]
    names = set()
    for sel in doc:
        if not isinstance(sel, list) or not sel:
            fail('selector 形态不合法')
        if sel == ['full']:
            names.update(row[0] for row in cases if row[3] == '1')
        elif sel == ['smoke']:
            names.update(row[0] for row in cases if row[1] == 'smoke')
        elif len(sel) == 2 and sel[0] == 'case':
            names.add(sel[1])
        elif len(sel) == 2 and sel[0] == 'group':
            groups = sel[1].split(',')
            if any(not group or group not in {row[1] for row in cases} for group in groups):
                fail('selector 含未知组或空项')
            names.update(row[0] for row in cases if row[1] in groups)
        else:
            fail('selector 形态不合法')
    return sorted(names.intersection(PLUGINS))


def require_tools():
    """安装与测试使用同一目录的 Node/npm，显式目录不合格时直接失败。"""
    bindir = os.environ.get('PLUGIN_NODE_BIN')
    if bindir:
        if not os.path.isabs(bindir):
            fail('PLUGIN_NODE_BIN 必须是绝对路径')
    else:
        node = shutil.which('node')
        if node is None:
            fail('PATH 中缺少可执行 node')
        bindir = os.path.abspath(os.path.dirname(node))
    if os.pathsep in bindir:
        fail('Node 工具目录必须是单个 PATH 项')
    for exe in ('node', 'npm'):
        if shutil.which(exe, path=bindir) is None:
            fail('Node 工具目录缺少可执行 %s' % exe)
    env = {
        'PATH': bindir + ':' + os.environ.get('PATH', '/usr/bin:/bin'),
        'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8',
    }
    probe = subprocess.run(
        ['node', '-p', 'process.versions.node'],
        env=env, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        major, minor = (int(x) for x in probe.stdout.decode().strip().split('.')[:2])
    except (ValueError, UnicodeError):
        fail('无法解析 Node 版本：%r' % probe.stdout[:80])
    # TypeScript 类型剥离默认开启：22.18+ / 23.6+ / 24+。不满足就不装、不跑，直接失败。
    if probe.returncode != 0 or not (
            (major == 22 and minor >= 18) or (major == 23 and minor >= 6) or major >= 24):
        fail('Node %s 不支持默认 TS 类型剥离' % probe.stdout.decode('utf-8', 'replace').strip())
    return bindir


def empty_config(root, name):
    """在本轮独占根内建空的 npm 配置；user 与 global 必须是两个不同路径。"""
    path = os.path.join(root, name)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    os.close(fd)
    return path


def install(plugin, root, userconfig, globalconfig, bindir):
    cwd = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), plugin)
    if not os.path.isfile(os.path.join(cwd, 'package-lock.json')):
        fail('%s 缺少 package-lock.json' % cwd)
    home = os.path.join(root, 'home')
    cache = os.path.join(root, 'cache')
    tmp = os.path.join(root, 'tmp')
    for path in (home, cache, tmp):
        os.makedirs(path, mode=0o700, exist_ok=True)
    env = {
        'PATH': bindir + ':' + os.environ.get('PATH', '/usr/bin:/bin'),
        'HOME': home,
        'TMPDIR': tmp,
        'LANG': 'C.UTF-8',
        'LC_ALL': 'C.UTF-8',
        'CI': 'true',
        'npm_config_cache': cache,
        'npm_config_registry': REGISTRY,
        'npm_config_userconfig': userconfig,
        'npm_config_globalconfig': globalconfig,
        'npm_config_audit': 'false',
        'npm_config_fund': 'false',
        'npm_config_ignore_scripts': 'true',
        'npm_config_update_notifier': 'false',
    }
    proc = subprocess.run(
        ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
        cwd=cwd, env=env, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if proc.stdout:
        sys.stdout.buffer.write(proc.stdout)
        sys.stdout.flush()
    if proc.returncode != 0:
        print('%s npm ci 失败（rc=%d）' % (cwd, proc.returncode), file=sys.stderr)
        raise SystemExit(1)


def main():
    names = selected_plugins()
    if not names:
        return
    bindir = require_tools()
    root = tempfile.mkdtemp(prefix='plugin-deps-')
    try:
        userconfig = empty_config(root, 'user.npmrc')
        globalconfig = empty_config(root, 'global.npmrc')
        for name in names:
            install(PLUGINS[name], root, userconfig, globalconfig, bindir)
    finally:
        shutil.rmtree(root, ignore_errors=True)
        if os.path.exists(root):
            print('插件依赖失败：临时目录未清理：%s' % root, file=sys.stderr)
            raise SystemExit(1)


def _selftest():
    """离线自检 selector、工具绑定和安装失败传播，不访问 registry。"""
    import io
    from unittest import mock
    cases = (
        ([['smoke']], []),
        ([['case', 'test-paseo-tools.sh']], ['test-paseo-tools.sh']),
        ([['full']], []),
        ([['case', 'test-paseo-agent-setup.sh'], ['case', 'test-paseo-agent-setup.sh']],
         ['test-paseo-agent-setup.sh']),
        ([['case', 'test-paseo-tools.sh'], ['smoke']], ['test-paseo-tools.sh']),
        ([['group', 'plugin-tools']], ['test-paseo-tools.sh']),
        ([['group', 'plugin-agent-setup,plugin-tools']], sorted(PLUGINS)),
    )
    for doc, want in cases:
        old = sys.stdin
        sys.stdin = io.StringIO(json.dumps(doc))
        try:
            got = selected_plugins()
        finally:
            sys.stdin = old
        if got != want:
            print('自检失败：%r -> %r，期望 %r' % (doc, got, want), file=sys.stderr)
            return 1
    with mock.patch('sys.stdin', io.StringIO('[["smoke"]]')), mock.patch(
            __name__ + '.require_tools', side_effect=AssertionError('无需工具')):
        main()
    with tempfile.TemporaryDirectory(prefix='plugin-deps-test-') as root:
        for exe in ('node', 'npm'):
            path = os.path.join(root, exe)
            with open(path, 'w', encoding='utf-8') as target:
                target.write('#!/bin/sh\necho 22.20.0\n')
            os.chmod(path, 0o700)
        with mock.patch.dict(os.environ, {'PLUGIN_NODE_BIN': root}, clear=True):
            assert require_tools() == root
            os.rename(os.path.join(root, 'npm'), os.path.join(root, 'npm.saved'))
            with contextlib.redirect_stderr(io.StringIO()):
                try:
                    require_tools()
                except SystemExit as exc:
                    assert exc.code == 2
                else:
                    raise AssertionError('缺 npm 应失败')
            os.rename(os.path.join(root, 'npm.saved'), os.path.join(root, 'npm'))
            with mock.patch('subprocess.run', return_value=subprocess.CompletedProcess([], 0, b'20.0.0\n')):
                with contextlib.redirect_stderr(io.StringIO()):
                    try:
                        require_tools()
                    except SystemExit as exc:
                        assert exc.code == 2
                    else:
                        raise AssertionError('不支持的 Node 应失败')
            for rc in (0, 9):
                with mock.patch('subprocess.run', return_value=subprocess.CompletedProcess([], rc, b'')) as run:
                    with contextlib.redirect_stderr(io.StringIO()):
                        try:
                            install(PLUGINS['test-paseo-tools.sh'], root, 'user', 'global', root)
                        except SystemExit as exc:
                            assert rc == 9 and exc.code == 1
                        else:
                            assert rc == 0
                    assert run.call_args.args[0][0] == 'npm'
                    assert run.call_args.kwargs['env']['PATH'].split(':')[0] == root
    print('plugin-deps 自检通过')
    return 0


if __name__ == '__main__':
    raise SystemExit(_selftest() if sys.argv[1:] == ['--self-test'] else main())
