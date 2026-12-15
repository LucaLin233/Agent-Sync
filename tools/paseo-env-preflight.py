#!/usr/bin/env python3
"""Paseo 维护环境预检：只读检查显式仓库、脚本解释器与点名工具。

用法：
  paseo-env-preflight.py --repo PATH [--script PATH ...] [--tool NAME ...] \
      [--tool-path NAME=PATH ...]

只做本地只读探测：Git 根、脚本 shebang 实际解释器、点名工具的绝对路径与结果。
PATH 未命中只报 not_found_in_path，不据此判断是否安装；可用 --tool-path 传入
调用方已核的 mise 或工具绝对/相对路径。不安装、不改环境或仓库、不执行被检查脚本、
不调用服务。--tool-path 只覆盖 --tool 与显式路径的只读检查，不改变 shebang 的 PATH
查找，也不能选择实际执行的 Git 程序；Git 探测固定使用 /usr/bin/git 或 /bin/git。
shebang 支持 env 单命令和常见 env -S 形式；未用 -S 的 env 多参数、复杂 env 语法
报 env_shebang_unsupported，CRLF shebang 报 shebang_unsupported。
退出码：0 全部通过，1 必要探测失败，2 参数不合法。
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys

RC_OK, RC_FAIL, RC_INPUT = 0, 1, 2
TOOL_NAME_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._+-]{0,63}\Z")
SHEBANG_READ_MAX = 512
GIT_TIMEOUT = 5
ENV_UNSUPPORTED = "env_shebang_unsupported"
SYSTEM_GIT_PATHS = ("/usr/bin/git", "/bin/git")


class InputError(Exception):
    """固定输入错误，不回显原始参数。"""


class Parser(argparse.ArgumentParser):
    def error(self, _message):
        raise InputError("bad_args")


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, sort_keys=True) + "\n")


def _abs(path):
    return os.path.abspath(path)


def _path_env():
    return os.environ.get("PATH", "/usr/bin:/bin")


def _probe_executable(name, path, source):
    exists = os.path.exists(path)
    regular = os.path.isfile(path)
    executable = bool(regular and os.access(path, os.X_OK))
    if not exists:
        code = {
            "explicit": "explicit_path_missing",
            "path": "not_found_in_path",
            "direct": "interpreter_missing",
            "system": "git_unavailable",
        }[source]
    elif not regular:
        code = "not_regular_file"
    elif not executable:
        code = "not_executable"
    else:
        code = None
    return {
        "name": name,
        "source": source,
        "path": path if (exists or source == "explicit") else None,
        "exists": exists,
        "regularFile": regular,
        "executable": executable,
        "ok": code is None,
        "code": code,
    }


def resolve_tool(name, explicit, path_env):
    if explicit is not None:
        return _probe_executable(name, _abs(explicit), "explicit")
    found = shutil.which(name, path=path_env)
    if not found:
        return {
            "name": name,
            "source": "path",
            "path": None,
            "exists": False,
            "regularFile": False,
            "executable": False,
            "ok": False,
            "code": "not_found_in_path",
        }
    return _probe_executable(name, _abs(found), "path")


def _git_env():
    return {
        "PATH": _path_env(),
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_OPTIONAL_LOCKS": "0",
        "GIT_NO_LAZY_FETCH": "1",
        "LC_ALL": "C",
    }


def resolve_system_git():
    """固定使用系统入口执行 Git 探测，不接受 --tool-path 或 PATH 选择程序。"""
    for candidate in SYSTEM_GIT_PATHS:
        probe = _probe_executable("git", candidate, "system")
        if probe["ok"]:
            return probe
    return {
        "name": "git",
        "source": "system",
        "path": None,
        "exists": False,
        "regularFile": False,
        "executable": False,
        "ok": False,
        "code": "git_unavailable",
    }


def probe_repo(repo):
    path = _abs(repo)
    result = {"path": path, "gitRoot": None, "git": None, "ok": False, "code": None}
    if not os.path.exists(path):
        result["code"] = "repo_missing"
        return result
    if not os.path.isdir(path):
        result["code"] = "repo_not_directory"
        return result
    git = resolve_system_git()
    result["git"] = {
        "path": git["path"],
        "source": git["source"],
        "ok": git["ok"],
        "code": git["code"],
    }
    if not git["ok"]:
        result["code"] = "git_unavailable"
        return result
    try:
        proc = subprocess.run(
            [git["path"], "-C", path, "rev-parse", "--show-toplevel"],
            env=_git_env(),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=GIT_TIMEOUT,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        result["code"] = "git_probe_failed"
        return result
    if proc.returncode != 0:
        result["code"] = "not_a_git_repo"
        return result
    root = proc.stdout.decode("utf-8", "replace").rstrip("\r\n")
    if not root:
        result["code"] = "git_root_missing"
        return result
    result["gitRoot"] = root
    result["ok"] = True
    return result


def _probe_env_path(env_path):
    probe = _probe_executable("env", env_path, "direct")
    if not probe["ok"]:
        code = {
            "interpreter_missing": "env_missing",
            "not_regular_file": "env_not_regular_file",
            "not_executable": "env_not_executable",
        }[probe["code"]]
        probe = dict(probe)
        probe["code"] = code
    return probe


def _parse_env_command(rest):
    """只接受简单 env 单命令和常见 env -S 形式，不实现完整 env 语法。"""
    if not rest:
        return None, "shebang_invalid"
    if rest[0] == "-S":
        if len(rest) < 2:
            return None, ENV_UNSUPPORTED
        tokens = rest[1:]
        if any(("'" in token or '"' in token or "\\" in token) for token in tokens):
            return None, ENV_UNSUPPORTED
        if tokens[0].startswith("-") or "=" in tokens[0]:
            return None, ENV_UNSUPPORTED
        return tokens[0], None
    if len(rest) != 1:
        return None, ENV_UNSUPPORTED
    token = rest[0]
    if token.startswith("-") or "=" in token or any(ch in token for ch in "'\"\\"):
        return None, ENV_UNSUPPORTED
    return token, None


def probe_script(script, path_env):
    path = _abs(script)
    result = {"path": path, "env": None, "interpreter": None, "ok": False, "code": None}
    if not os.path.exists(path):
        result["code"] = "script_missing"
        return result
    if not os.path.isfile(path):
        result["code"] = "script_not_regular_file"
        return result
    try:
        with open(path, "rb") as handle:
            first = handle.readline(SHEBANG_READ_MAX)
    except OSError:
        result["code"] = "script_unreadable"
        return result
    if not first.startswith(b"#!"):
        result["code"] = "shebang_missing"
        return result
    if first.rstrip(b"\n").endswith(b"\r"):
        result["code"] = "shebang_unsupported"
        return result
    line = first[2:].decode("utf-8", "replace").strip()
    parts = line.split()
    if not parts:
        result["code"] = "shebang_invalid"
        return result
    head = parts[0]
    if os.path.basename(head) == "env":
        if "/" not in head:
            result["code"] = "shebang_invalid"
            return result
        env_path = head if os.path.isabs(head) else _abs(head)
        env_probe = _probe_env_path(env_path)
        result["env"] = env_probe
        if not env_probe["ok"]:
            result["code"] = env_probe["code"]
            return result
        command, error = _parse_env_command(parts[1:])
        if error is not None:
            result["code"] = error
            return result
        if "/" in command:
            interpreter = _probe_executable(
                os.path.basename(command),
                command if os.path.isabs(command) else _abs(command),
                "direct",
            )
        else:
            # shebang 启动时由 env 按进程 PATH 查找，不能用 --tool-path 覆盖。
            interpreter = resolve_tool(command, None, path_env)
    elif "/" in head:
        interpreter = _probe_executable(
            os.path.basename(head),
            head if os.path.isabs(head) else _abs(head),
            "direct",
        )
    else:
        result["code"] = "shebang_invalid"
        return result
    result["interpreter"] = interpreter
    result["ok"] = interpreter["ok"]
    result["code"] = interpreter["code"]
    return result


def parse_args(argv):
    parser = Parser(prog="paseo-env-preflight.py", add_help=True)
    parser.add_argument("--repo", required=True, help="目标 Git 仓库或其中目录")
    parser.add_argument("--script", action="append", default=[],
                        help="点名检查的脚本路径，可重复")
    parser.add_argument("--tool", action="append", default=[],
                        help="点名检查的工具命令名，可重复")
    parser.add_argument("--tool-path", action="append", default=[], metavar="NAME=PATH",
                        help="显式指定已知工具路径，例如 node=/已知路径/node；可重复")
    args = parser.parse_args(argv)
    overrides = {}
    for item in args.tool_path:
        if "=" not in item:
            raise InputError("bad_tool_path")
        name, path = item.split("=", 1)
        if not TOOL_NAME_RE.fullmatch(name) or not path:
            raise InputError("bad_tool_path")
        if name in overrides:
            raise InputError("duplicate_tool_path")
        overrides[name] = path
    tools = []
    for name in args.tool:
        if not TOOL_NAME_RE.fullmatch(name):
            raise InputError("bad_tool_name")
        if name not in tools:
            tools.append(name)
    scripts = []
    for path in args.script:
        if not path:
            raise InputError("bad_script")
        if path not in scripts:
            scripts.append(path)
    if not args.repo:
        raise InputError("bad_repo")
    return args.repo, scripts, tools, overrides


def main(argv=None):
    try:
        repo, scripts, tools, overrides = parse_args(argv)
    except InputError:
        emit({"ok": False, "code": "bad_args"})
        return RC_INPUT
    path_env = _path_env()
    repo_result = probe_repo(repo)
    git_override = None
    if "git" in overrides:
        git_override = resolve_tool("git", overrides["git"], path_env)
        repo_result["gitOverride"] = git_override
    script_results = [probe_script(path, path_env) for path in scripts]
    tool_results = [resolve_tool(name, overrides.get(name), path_env) for name in tools]
    ok = (
        repo_result["ok"]
        and (git_override is None or git_override["ok"])
        and all(item["ok"] for item in script_results)
        and all(item["ok"] for item in tool_results)
    )
    emit({
        "ok": ok,
        "command": "paseo-env-preflight",
        "semantics": {
            "toolPathAffectsShebang": False,
            "shebangPathLookup": "process_PATH",
        },
        "repo": repo_result,
        "scripts": script_results,
        "tools": tool_results,
    })
    return RC_OK if ok else RC_FAIL


if __name__ == "__main__":
    sys.exit(main())
