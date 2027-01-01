#!/usr/bin/python3 -IBS
# Secret-safe exec shim for claude-daemon-sync.mjs after a login-shell
# credential injection chain (for example `zsh -lc`). Values are copied into a
# minimal child environment via os.execve and never placed in argv.
#
# Modes:
#   sync [node-script args...]  -> forwards only the six non-secret/gateway env
#                                  names below to claude-daemon-sync.mjs
#   test                        -> never receives gateway credentials; runs the
#                                  offline unit tests with only HOME, PATH and TMPDIR
import os
import shutil
import sys

BASE = os.path.dirname(os.path.realpath(__file__))
NODE = shutil.which('node', path=os.environ.get('PATH', '/usr/bin:/bin'))
if not NODE or not os.path.isabs(NODE) or not os.access(NODE, os.X_OK):
    sys.stderr.write('node executable not found on PATH\n')
    sys.exit(2)

mode = sys.argv[1] if len(sys.argv) > 1 else ''
if mode == 'sync':
    keys = ('HOME', 'PATH', 'CCHP_BASE_URL', 'CCHP_LLM_KEY', 'CCH_BASE_URL', 'CCH_LLM_KEY')
    argv = [NODE, BASE + '/claude-daemon-sync.mjs', *sys.argv[2:]]
elif mode == 'test' and len(sys.argv) == 2:
    keys = ('HOME', 'PATH', 'TMPDIR')
    argv = [NODE, '--test', BASE + '/test/claude-daemon-sync.test.mjs']
else:
    sys.stderr.write('usage: exec-whitelist.py sync [args...] | test\n')
    sys.exit(2)

child_env = {name: os.environ[name] for name in keys if name in os.environ}
os.execve(NODE, argv, child_env)
