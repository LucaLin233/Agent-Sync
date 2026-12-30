#!/usr/bin/env python3
"""变更路径 → 必跑套件的唯一选路表（run-tests.sh select-paths / render-paths 的后端）。

select-paths：stdin 为 NUL 分隔路径，stdout 为 selector JSON，总含 smoke 或 full；
tests/ 下未登记的路径直接拒绝（rc=2），以免新测试永远选不到。
"""
import fnmatch
import json
import sys

PATHS_RULES = (
    # host 只覆盖安装器及其真实消费者：安装器、登记、生成入口、宿主配置样例和选路/CI 容器。
    # 运行端专题文档与平台/插件 README 不被 test-link-install.py 读取，改动回到 smoke；
    # platforms/paseo/ 不再整体命中，目录适配器另由 codex-catalog 规则覆盖。
    # 安装器复制整个 prompt/ 目录（含未来文件），所以 prompt/* 仍留在 host。
    (('tools/link-install.py', 'tests/test-link-install.py', 'tools/sync-targets.json',
      'prompt/*', 'subagents/*', 'paseo.json', 'platforms/paseo/config.example.json',
      'tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('case', 'test-link-install.py'), '宿主安装器、目标登记与入口配置 → host'),
    (('tools/auth-call.py', 'tests/test-auth-call.py'),
     ('case', 'test-auth-call.py'), '固定认证读取 → auth'),
    (('tools/cchp-session-reuse.py',),
     ('case', 'cchp-session-reuse.py'), 'CCHP 会话复用工具或自检 → cchp'),
    (('tools/paseo-observatory.py', 'tests/test-paseo-observatory.py'),
     ('case', 'test-paseo-observatory.py'), '观测台窄入口工具或测试 → observatory'),
    (('tools/paseo-env-preflight.py', 'tests/test-paseo-env-preflight.py'),
     ('case', 'test-paseo-env-preflight.py'), 'Paseo 环境预检工具或测试 → preflight'),
    (('tools/check-backup-archive.py', 'tests/test-check-backup-archive.py'),
     ('case', 'test-check-backup-archive.py'), '归档备份预检工具或测试 → backup-archive'),
    (('tools/check-rules.py', 'tools/sync-targets.json',
      'tests/test-check-rules.sh', 'skills/luca-core/scripts/read-rules.py',
      'skills/luca-core/references/review.md', 'skills/luca-core/references/execution.md',
      'skills/luca-agent/references/runtime-host.md', 'skills/luca-agent/references/runtime-codex.md',
      'skills/luca-agent/references/runtime-claude.md'),
     ('group', 'gate'), '结构守卫或边登记 → gate'),
    (('tools/eval-behavior.py', 'tests/behavior-eval/*',
      'skills/luca-agent/SKILL.md',
      'skills/luca-agent/references/runtime-codex.md',
      'skills/luca-agent/references/runtime-host.md',
      'skills/luca-agent/references/runtime-paseo.md',
      'skills/luca-agent/references/sync.md',
      'skills/luca-core/SKILL.md',
      'skills/luca-core/references/code-review.md',
      'skills/luca-core/references/execution.md',
      'skills/luca-core/references/handoff.md',
      'skills/luca-core/references/review.md',
      'skills/luca-work/SKILL.md',
      'skills/luca-work/references/coding.md',
      'skills/luca-work/references/github.md'),
     ('case', 'eval-behavior.py'), '行为评测判定器、场景及所依赖规则 → behavior'),
    # 正文契约测试直接导入 tools/body_contract.py：实现变更保留直测，另由后面的
    # Minis 验收规则同时命中；只有测试文件本身改动才只跑 body。
    (('tools/body_contract.py', 'tests/test-body-contract.py'),
     ('case', 'test-body-contract.py'), '正文契约测试与实现直测 → body'),
    (('skills/luca-surge/*', 'tools/package_release.py', 'tools/sync-targets.json', 'tests/test-surge-package.py'),
     ('case', 'test-surge-package.py'), 'Surge 包内文件、登记或包态测试 → surge 包态'),
    (('skills/luca-surge/scripts/*', 'tools/package_release.py', 'tests/test-surge-scripts.py'),
     ('case', 'test-surge-scripts.py'), 'Surge 脚本或脚本测试 → surge 脚本'),
    (('skills/luca-surge/scripts/_privacy.py', 'skills/luca-work/SKILL.md',
      'skills/luca-work/references/service-runtime.md',
      'skills/luca-agent/SKILL.md',
      'skills/luca-agent/references/minis.md',
      'skills/luca-agent/references/sync.md', 'tests/test-redact.py'),
     ('case', 'test-redact.py'), '脱敏实现、读取模板与 luca-work 入口 → privacy'),
    (('tools/check-commit-identities.py', 'tools/github-web-flow.gpg',
      'tests/test-commit-identities.py', 'skills/luca-core/references/review.md',
      '.github/workflows/commit-identities.yml'),
     ('group', 'identity'), '署名机械检查器、其测试与署名规则 → identity'),
    (('tools/minis-verify.py', 'tests/test-minis-verify.py'),
     ('case', 'test-minis-verify.py'), 'Minis 本端验收工具或工具测试 → minis-verify'),
    (('platforms/paseo/codex-catalog/*',),
     ('case', 'catalog-server.mjs'), '目录适配器源码、配置样例、说明或测试 → catalog'),
    # 两个插件各自独立：源码、清单、锁文件与测试命中各自入口；README 不参与运行或测试，保持 smoke。
    (('tests/plugin-deps.py',),
     ('case', 'plugin-deps.py'), '插件依赖安装器及其自检 → plugin-deps'),
    (('tests/plugin-deps.py',),
     ('case', 'test-paseo-agent-setup.sh'), '插件依赖安装器 → 插件（agent-setup）消费者'),
    (('tests/plugin-deps.py',),
     ('case', 'test-paseo-tools.sh'), '插件依赖安装器 → 插件（tools）消费者'),
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('case', 'plugin-deps.py'), '运行器、选路表或 CI 测试 workflow → plugin-deps 消费者'),
    (('tools/paseo-agent-setup/package.json', 'tools/paseo-agent-setup/package-lock.json',
      'tools/paseo-agent-setup/paseo-plugin.json', 'tools/paseo-agent-setup/config.example.json',
      'tools/paseo-agent-setup/tsconfig.json', 'tools/paseo-agent-setup/index.client.tsx',
      'tools/paseo-agent-setup/index.server.ts', 'tools/paseo-agent-setup/client/*',
      'tools/paseo-agent-setup/server/*', 'tools/paseo-agent-setup/shared/*',
      'tools/paseo-agent-setup/bridge/*', 'tools/paseo-agent-setup/test/*',
      'tests/test-paseo-agent-setup.sh', 'tests/paseo-plugin-entry.sh'),
     ('case', 'test-paseo-agent-setup.sh'), '统一会话装配插件源码、清单或测试 → 插件（agent-setup）'),
    (('tools/paseo-tools/package.json', 'tools/paseo-tools/package-lock.json',
      'tools/paseo-tools/paseo-plugin.json', 'tools/paseo-tools/tsconfig.json',
      'tools/paseo-tools/index.client.tsx', 'tools/paseo-tools/index.server.ts',
      'tools/paseo-tools/client/*', 'tools/paseo-tools/server/*',
      'tools/paseo-tools/shared/*', 'tools/paseo-tools/test/*',
      'tests/test-paseo-tools.sh', 'tests/paseo-plugin-entry.sh'),
     ('case', 'test-paseo-tools.sh'), 'Paseo 工具箱插件源码、清单或测试 → 插件（tools）'),
    (('tools/body_contract.py',),
     ('case', 'test-minis-verify.py'), '正文契约变更 → Minis 验收消费者'),
    (('tools/sync-targets.json',),
     ('case', 'test-minis-verify.py'), '对象登记变更 → Minis 验收消费者'),
    # 运行器、选路表与 CI 容器自身变化：既进 full，也须跑所有把 runner 当消费者的定向组。
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('group', 'auth'), '运行器、选路表或 CI 测试 workflow → auth 消费者'),
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('group', 'identity'), '运行器、选路表或 CI 测试 workflow → identity 消费者'),
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('group', 'minis-verify'), '运行器、选路表或 CI 测试 workflow → minis-verify 消费者'),
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('group', 'cchp'), '运行器、选路表或 CI 测试 workflow → cchp 消费者'),
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('case', 'test-paseo-observatory.py'), '运行器、选路表或 CI 测试 workflow → observatory 消费者'),
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('case', 'test-paseo-env-preflight.py'), '运行器、选路表或 CI 测试 workflow → preflight 消费者'),
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('case', 'test-check-backup-archive.py'), '运行器、选路表或 CI 测试 workflow → backup-archive 消费者'),
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('case', 'catalog-server.mjs'), '运行器、选路表或 CI 测试 workflow → catalog 消费者'),
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('case', 'test-paseo-agent-setup.sh'), '运行器、选路表或 CI 测试 workflow → 插件（agent-setup）消费者'),
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('case', 'test-paseo-tools.sh'), '运行器、选路表或 CI 测试 workflow → 插件（tools）消费者'),
    (('tests/test-runner.sh', 'paseo.json'),
     ('case', 'test-runner.sh'), '运行器、信号与本地选路回归 → runner'),
    (('tools/sync-all.sh', 'skills/luca-core/scripts/quick_validate.py',
      'tools/sync-targets.json', 'skills/*/SKILL.md',
      'tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('case', 'sync-all.sh'), '按需包内校验（结构守卫＋技能包校验）、技能入口与运行器变更 → 包内校验'),
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml'),
     ('case', 'test-runner.sh'), '运行器、选路表或 CI 测试 workflow → runner 消费者'),
    # 退休入口的删除 diff 仍须可选路，但不再指向已删除套件。
    (('tests/run-tests.sh', 'tests/test_paths.py', '.github/workflows/tests.yml',
      'tests/test-deploy-skill.py', 'tests/test-pack-skill-zip.py',
      'tests/test-lh-collect.py', 'tests/test-lh-deploy.py', 'tests/test-lh-verify.py'),
     ('full',), '运行器与聚合入口 → full'),
)


def select(paths):
    selected = []
    for path in paths:
        hits = [sel for globs, sel, _ in PATHS_RULES
                if any(fnmatch.fnmatchcase(path, g) for g in globs)]
        if path.startswith('tests/') and not hits:
            raise ValueError(path)
        for sel in hits:
            if list(sel) not in selected:
                selected.append(list(sel))
    if ['full'] in selected:
        return [['full']] + [s for s in selected if s != ['full']]
    return [['smoke']] + selected


if __name__ == '__main__':
    mode = sys.argv[1] if len(sys.argv) > 1 else 'render'
    if mode == 'render':
        print(''.join('#   ' + prose + '\n' for _, _, prose in PATHS_RULES), end='')
    elif mode == 'select-paths':
        try:
            raw = sys.stdin.buffer.read().decode('utf-8')
            print(json.dumps(select([x for x in raw.split('\0') if x])))
        except (ValueError, UnicodeError):
            print('选路拒绝：输入路径不可用或测试未登记', file=sys.stderr)
            raise SystemExit(2)
    else:
        raise SystemExit(2)
