#!/usr/bin/env python3
"""CI 插件依赖安装：按 selector 只装命中的插件，从各自 lockfile 安装。

stdin 是 tests/test_paths.py 的 selector JSON。只处理 test-paseo-agent-setup.sh 与
test-paseo-tools.sh 两个入口；未命中的插件不安装、不运行。依赖只从 lockfile 与固定
registry 获取，忽略生命周期脚本，使用本轮独占的临时 HOME/cache，不继承调用方凭据、
缓存登录态或 npm 配置。node/npm 只按 PATH 中的固定命令名解析；CI 外层为安装器提供
已核实的工具 PATH。退出码：0 成功或无需安装，1 安装失败，2 输入/环境不合格。
"""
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
    names = []
    for sel in doc:
        if isinstance(sel, list) and len(sel) == 2 and sel[0] == 'case' and sel[1] in PLUGINS:
            names.append(sel[1])
    return sorted(set(names))


def require_tools():
    """只用 PATH 中的固定命令名，不把环境变量拼成可执行路径。"""
    for exe in ('node', 'npm'):
        if shutil.which(exe) is None:
            fail('PATH 中缺少可执行 %s' % exe)
    env = {
        'PATH': os.environ.get('PATH', '/usr/bin:/bin'),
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


def empty_config(root, name):
    """在本轮独占根内建空的 npm 配置；user 与 global 必须是两个不同路径。"""
    path = os.path.join(root, name)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    os.close(fd)
    return path


def install(plugin, root, userconfig, globalconfig):
    cwd = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), plugin)
    if not os.path.isfile(os.path.join(cwd, 'package-lock.json')):
        fail('%s 缺少 package-lock.json' % cwd)
    home = os.path.join(root, 'home')
    cache = os.path.join(root, 'cache')
    tmp = os.path.join(root, 'tmp')
    for path in (home, cache, tmp):
        os.makedirs(path, mode=0o700, exist_ok=True)
    env = {
        'PATH': os.environ.get('PATH', '/usr/bin:/bin'),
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
    require_tools()
    root = tempfile.mkdtemp(prefix='plugin-deps-')
    try:
        userconfig = empty_config(root, 'user.npmrc')
        globalconfig = empty_config(root, 'global.npmrc')
        for name in names:
            install(PLUGINS[name], root, userconfig, globalconfig)
    finally:
        shutil.rmtree(root, ignore_errors=True)
        if os.path.exists(root):
            print('插件依赖失败：临时目录未清理：%s' % root, file=sys.stderr)
            raise SystemExit(1)


def _selftest():
    """离线自检：只验证 selector 解析，不安装、不接触网络或凭据。"""
    import io
    cases = (
        ([['smoke']], []),
        ([['case', 'test-paseo-tools.sh']], ['test-paseo-tools.sh']),
        ([['full']], []),
        ([['case', 'test-paseo-agent-setup.sh'], ['case', 'test-paseo-agent-setup.sh']],
         ['test-paseo-agent-setup.sh']),
        ([['case', 'test-paseo-tools.sh'], ['smoke']], ['test-paseo-tools.sh']),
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
    print('plugin-deps 自检通过')
    return 0


if __name__ == '__main__':
    raise SystemExit(_selftest() if sys.argv[1:] == ['--self-test'] else main())
