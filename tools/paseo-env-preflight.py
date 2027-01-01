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
import hashlib
import json
import os
import re
import select
import shutil
import subprocess
import sys
import time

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

# ── convergence：维护窗口只读一致性验收（独立显式子命令；原 --repo 入口行为不变）──
C_PREFIXES = ("cchp", "cch", "dim-cchp", "dim-cch")
C_PROVIDER = {"cchp": "codex-cchp", "cch": "codex-cch",
              "dim-cchp": "dim-cchp", "dim-cch": "dim-cch"}
C_ROOT_NAMES = ("codex", "claude", "dim-cch", "dim-cchp")
C_REQUIRED_ROOTS = ("codex", "claude")
C_ROLE_KEYS = ("dispatch", "implement", "review")
C_ROLE_NAMES = {"dispatch": "总控调度", "implement": "任务执行", "review": "独立审查"}
C_ROLE_SRC = {"dispatch": "prompt/DISPATCH.md",
              "implement": "subagents/IMPLEMENT.md", "review": "subagents/REVIEW.md"}
C_TRANSIENT_ENUM = ("daemon_busy", "list_profiles_unavailable", "read_failed")
C_RC_OK, C_RC_BLOCK, C_RC_INPUT, C_RC_TIMEOUT = 0, 1, 2, 3
C_TIMEOUT_DEFAULT = 10.0
C_ATTEMPTS_DEFAULT = 3
C_BACKOFF_DEFAULT = 0.25
C_TARGET_RE = re.compile(r"[0-9a-f]{40}\Z")
C_MAX_LINE = 2 * 1024 * 1024


class ConvergenceBlock(Exception):
    """固定阻断原因；detail 只含已核受管 ID、字段名或根名，不含正文与原始输入。"""

    def __init__(self, code, detail=None):
        super().__init__(code)
        self.code = code
        self.detail = detail


def _c_emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, sort_keys=True) + "\n")
    sys.stdout.flush()


def _c_git_env():
    env = _git_env()
    env.update({
        "GIT_NO_REPLACE_OBJECTS": "1",
        "GIT_CONFIG_COUNT": "1",
        "GIT_CONFIG_KEY_0": "core.fsmonitor",
        "GIT_CONFIG_VALUE_0": "false",
    })
    return env


def _c_git(checkout, budget, *args):
    git = resolve_system_git()
    if not git["ok"]:
        raise ConvergenceBlock("git_unavailable")
    limit = min(GIT_TIMEOUT, budget())
    if limit <= 0:
        raise ConvergenceBlock("hard_timeout")
    try:
        proc = subprocess.run(
            [git["path"], "--no-replace-objects", "-C", checkout, *args],
            env=_c_git_env(),
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=limit, check=False)
    except subprocess.TimeoutExpired:
        raise ConvergenceBlock("hard_timeout")
    except OSError:
        raise ConvergenceBlock("git_probe_failed")
    if proc.returncode != 0:
        raise ConvergenceBlock("git_failed")
    return proc.stdout


def _c_load_sources(checkout, budget, commit):
    """读取指定已核提交树的三角色受管原文、专业 notes 登记与目标技能索引。"""
    roles = {}
    for key in C_ROLE_KEYS:
        try:
            raw = _c_git(checkout, budget, "cat-file", "blob", commit + ":" + C_ROLE_SRC[key])
        except ConvergenceBlock as exc:
            if exc.code == "hard_timeout":
                raise
            raise ConvergenceBlock("target_source_invalid", key)
        try:
            body = raw.decode("utf-8")
        except UnicodeDecodeError:
            raise ConvergenceBlock("target_source_invalid", key)
        anchor = "你是" + C_ROLE_NAMES[key] + "，"
        if not body.strip() or len(re.findall(r"(?m)^" + re.escape(anchor), body)) != 1:
            raise ConvergenceBlock("target_source_invalid", key)
        if key == "dispatch":
            # 本版 Paseo 写入值：总控去掉 SOUL 所需恰好一个尾 LF；两专业角色无尾 LF。
            if not body.endswith("\n") or body.endswith("\n\n"):
                raise ConvergenceBlock("target_source_invalid", key)
            rendered = body[:-1]
        else:
            if body.endswith("\n"):
                raise ConvergenceBlock("target_source_invalid", key)
            rendered = body
        roles[key] = "受管会话角色：" + C_ROLE_NAMES[key] + "。\n\n" + rendered
    try:
        raw_registry = _c_git(checkout, budget, "cat-file", "blob", commit + ":tools/sync-targets.json")
    except ConvergenceBlock as exc:
        if exc.code == "hard_timeout":
            raise
        raise ConvergenceBlock("target_registry_invalid")
    try:
        registry = json.loads(raw_registry.decode("utf-8"))
        objs = registry["objects"]
        if not isinstance(objs, list):
            raise ValueError
    except (ConvergenceBlock, ValueError, KeyError, TypeError, UnicodeDecodeError):
        raise ConvergenceBlock("target_registry_invalid")
    notes, skills = {}, {}
    for obj in objs:
        if not isinstance(obj, dict):
            raise ConvergenceBlock("target_registry_invalid")
        src = obj.get("source")
        if obj.get("type") == "subagent" and src in (C_ROLE_SRC["implement"], C_ROLE_SRC["review"]):
            key = "implement" if src == C_ROLE_SRC["implement"] else "review"
            desc = obj.get("description")
            if not isinstance(desc, str) or not desc or key in notes:
                raise ConvergenceBlock("target_registry_invalid")
            notes[key] = desc
        elif obj.get("type") == "skill":
            if not isinstance(src, str) or src.count("/") != 2 \
                    or not src.startswith("skills/") or not src.endswith("/SKILL.md"):
                raise ConvergenceBlock("target_registry_invalid")
            sid = src.split("/")[1]
            files = [src] + list(obj.get("resources") or [])
            if sid in skills or any(not isinstance(f, str)
                                    or not f.startswith("skills/" + sid + "/")
                                    or ".." in f.split("/") for f in files):
                raise ConvergenceBlock("target_registry_invalid")
            skills[sid] = tuple(files)
    if set(notes) != {"implement", "review"} or not skills:
        raise ConvergenceBlock("target_registry_invalid")
    return roles, notes, skills


def _c_load_example_notes(checkout, budget, commit, prefixes, error_code):
    """按同版 config.example.json 读取 Dim 总控 notes（去 dim- 后按完整 ID）。

    非 Dim 总控不走此契约；Dim 实施/审查 notes 仍以 sync-targets.json 登记为真源。
    """
    if not any(prefix.startswith("dim-") for prefix in prefixes):
        return {}
    try:
        raw = _c_git(checkout, budget, "cat-file", "blob",
                     commit + ":platforms/paseo/config.example.json")
    except ConvergenceBlock as exc:
        if exc.code == "hard_timeout":
            raise
        raise ConvergenceBlock(error_code)
    try:
        config = json.loads(raw.decode("utf-8"))
        profiles = config["daemon"]["agentProfiles"]
        if not isinstance(profiles, list):
            raise ValueError
    except (ValueError, KeyError, TypeError, UnicodeDecodeError):
        raise ConvergenceBlock(error_code)
    by_id = {}
    for item in profiles:
        if not isinstance(item, dict):
            raise ConvergenceBlock(error_code)
        pid = item.get("id")
        if not isinstance(pid, str) or not pid or pid in by_id:
            raise ConvergenceBlock(error_code)
        by_id[pid] = item.get("notes")
    dim_notes = {}
    for prefix in prefixes:
        if not prefix.startswith("dim-"):
            continue
        dispatch_id = prefix + "-dispatch"
        note = by_id.get(dispatch_id[4:])
        if not isinstance(note, str) or not note.strip():
            raise ConvergenceBlock(error_code)
        dim_notes[dispatch_id] = note
    return dim_notes


def _c_expected(roles, registry_notes, dim_notes, prefixes):
    out = {}
    for prefix in prefixes:
        for key in C_ROLE_KEYS:
            pid = prefix + "-" + key
            entry = {"id": pid, "provider": C_PROVIDER[prefix],
                     "systemPrompt": roles[key]}
            if key == "dispatch" and prefix.startswith("dim-"):
                entry["notes"] = dim_notes[pid]
            elif key in ("implement", "review"):
                entry["notes"] = registry_notes[key]
            out[pid] = entry
    return out


def _c_check_checkout(checkout, budget, target, check_example=False):
    head = _c_git(checkout, budget, "rev-parse", "HEAD").decode("utf-8", "replace").strip()
    if head != target:
        raise ConvergenceBlock("checkout_not_at_target")
    paths = ["skills", "prompt", "subagents", "tools/sync-targets.json"]
    if check_example:
        paths.append("platforms/paseo/config.example.json")
    st = _c_git(checkout, budget, "--no-optional-locks", "status", "--porcelain=v2",
                "--untracked-files=normal", "--", *paths)
    if st.strip():
        raise ConvergenceBlock("managed_content_dirty")


def _c_check_skills(checkout, budget, target, skills):
    """按目标索引核工作树逐文件字节与集合；只报已登记技能 ID，不回显未登记文件名。"""
    if not os.path.isdir(os.path.join(checkout, "skills")):
        raise ConvergenceBlock("skill_files_invalid")
    for sid, files in sorted(skills.items()):
        seen = set()
        for rel in files:
            try:
                blob = _c_git(checkout, budget, "cat-file", "blob", target + ":" + rel)
            except ConvergenceBlock as exc:
                if exc.code == "hard_timeout":
                    raise
                raise ConvergenceBlock("skill_index_mismatch", sid)
            path = os.path.join(checkout, rel)
            try:
                if os.path.islink(path) or not os.path.isfile(path):
                    raise ConvergenceBlock("skill_files_invalid", sid)
                with open(path, "rb") as handle:
                    current = handle.read()
            except OSError:
                raise ConvergenceBlock("skill_files_unreadable", sid)
            if current != blob:
                raise ConvergenceBlock("skill_bytes_mismatch", sid)
            seen.add(rel)
        blob_dir = os.path.join(checkout, "skills", sid)
        for root, dirs, names in os.walk(blob_dir, followlinks=False):
            targets = names + [d for d in dirs if os.path.islink(os.path.join(root, d))]
            for name in targets:
                rel = os.path.relpath(os.path.join(root, name), checkout).replace(os.sep, "/")
                if rel not in seen:
                    raise ConvergenceBlock("skill_index_mismatch", sid)


def _c_check_roots(checkout, skills, roots):
    """按实际调用方清单逐根核链接端与目标；同根、缺根、缺项、错端均阻断。"""
    real_checkout = os.path.realpath(checkout)
    real_roots = set()
    for name in sorted(roots):
        real = os.path.realpath(roots[name])
        if real in real_roots:
            raise ConvergenceBlock("skills_roots_duplicate_path", name)
        real_roots.add(real)
        if not os.path.isdir(roots[name]):
            raise ConvergenceBlock("skills_root_missing", name)
        for sid in sorted(skills):
            entry = os.path.join(roots[name], sid)
            if not os.path.lexists(entry):
                raise ConvergenceBlock("skill_link_missing", name + ":" + sid)
            if not os.path.islink(entry):
                raise ConvergenceBlock("skill_link_not_symlink", name + ":" + sid)
            want = os.path.realpath(os.path.join(real_checkout, "skills", sid))
            if os.path.realpath(entry) != want or not os.path.isdir(want):
                raise ConvergenceBlock("skill_link_wrong_target", name + ":" + sid)


def _c_project(payload):
    """只接受协议两形：白名单瞬时码或 {serverId,profiles}；未知输入阻断且不回显。"""
    if not isinstance(payload, dict):
        raise ConvergenceBlock("response_invalid")
    keys = set(payload)
    if keys == {"transientError"}:
        value = payload["transientError"]
        if not isinstance(value, str) or value not in C_TRANSIENT_ENUM:
            raise ConvergenceBlock("transient_error_unknown")
        return "transient", value
    if keys != {"serverId", "profiles"}:
        raise ConvergenceBlock("protocol_invalid")
    if not isinstance(payload["serverId"], str) or not isinstance(payload["profiles"], list):
        raise ConvergenceBlock("protocol_invalid")
    return "profiles", payload


def _c_sha(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest() if isinstance(text, str) else None


def _c_collect(payload, expected, previous, selected_prefixes, server_id):
    if payload["serverId"] != server_id:
        raise ConvergenceBlock("server_id_mismatch", {"state": "identity_mismatch"})
    managed_ids = {p + "-" + k: p for p in C_PREFIXES for k in C_ROLE_KEYS}
    seen = {}
    for item in payload["profiles"]:
        if not isinstance(item, dict):
            raise ConvergenceBlock("protocol_invalid", {"state": "protocol_invalid"})
        if set(item) - {"id", "provider", "systemPrompt", "notes"}:
            raise ConvergenceBlock("protocol_invalid", {"state": "protocol_invalid"})
        pid = item.get("id")
        if not isinstance(pid, str) or not isinstance(item.get("provider"), str):
            raise ConvergenceBlock("protocol_invalid", {"state": "protocol_invalid"})
        for field in ("systemPrompt", "notes"):
            if field in item and not isinstance(item[field], str):
                raise ConvergenceBlock("protocol_invalid", {"state": "protocol_invalid"})
        prefix = managed_ids.get(pid)
        if prefix is None or prefix not in selected_prefixes:
            continue
        if pid in seen:
            raise ConvergenceBlock("profile_duplicate", {"state": "duplicate", "id": pid})
        seen[pid] = item
    missing = sorted(pid for pid in expected if pid not in seen)
    if missing:
        # 缺项只报状态，不列出或回显其他信息。
        return "missing", [], {"state": "missing"}
    stale, diffs = [], []
    for pid in sorted(expected):
        want, got = expected[pid], seen[pid]
        if got["provider"] != want["provider"]:
            # 不直接回显当前 provider 原值：只给期望端与当前值摘要，支持核对不泄露未知输入。
            raise ConvergenceBlock("profile_provider_mismatch", {
                "state": "mismatch", "id": pid, "field": "provider",
                "expected": want["provider"],
                "expectedSha256": _c_sha(want["provider"]),
                "currentSha256": _c_sha(got["provider"])})
        bad = []
        for field in ("systemPrompt", "notes"):
            if field in want and got.get(field) != want[field]:
                bad.append(field)
        if not bad:
            continue
        old = previous.get(pid)
        provable_old = old is not None and all(
            got.get(field) == old.get(field) for field in ("systemPrompt", "notes") if field in want)
        if not provable_old:
            field_detail = []
            for field in bad:
                field_detail.append({"field": field,
                                     "expectedSha256": _c_sha(want[field]),
                                     "currentSha256": _c_sha(got.get(field))})
            raise ConvergenceBlock("profile_content_mismatch", {
                "state": "mismatch", "id": pid, "fields": field_detail})
        stale.append(pid)
        diffs.append({"id": pid, "fields": bad,
                      "expectedSha256": {f: _c_sha(want[f]) for f in bad},
                      "currentSha256": {f: _c_sha(got.get(f)) for f in bad},
                      "state": "previous"})
    if not diffs:
        return "converged", [], {}
    if len(stale) == len(expected):
        return "all_stale", diffs, {"state": "all_stale", "diffs": diffs}
    return "partial_stale", diffs, {"state": "partial_stale", "diffs": diffs}


def _c_read_line(fd, buf, deadline):
    """受限逐块 os.read 组装单行；半行不闭合、超长或超时都按硬超时处理。"""
    while True:
        newline = buf.find(b"\n")
        if newline >= 0:
            line = bytes(buf[:newline + 1])
            del buf[:newline + 1]
            return line
        if len(buf) > C_MAX_LINE:
            raise ConvergenceBlock("response_too_large")
        remain = deadline - time.monotonic()
        if remain <= 0:
            raise ConvergenceBlock("hard_timeout")
        ready, _, _ = select.select([fd], [], [], min(remain, 0.25))
        if not ready:
            continue
        chunk = os.read(fd, 65536)
        if not chunk:
            raise ConvergenceBlock("hard_timeout")
        buf.extend(chunk)


def _c_reject_surplus(fd, buf):
    """拒绝本轮回复之后仍未读取的多余输入；不消费也不回显其内容。"""
    if buf:
        raise ConvergenceBlock("surplus_input")
    ready, _, _ = select.select([fd], [], [], 0)
    if ready and os.read(fd, 1):
        raise ConvergenceBlock("surplus_input")


def _c_summary(expected, target, roots, prefixes, progress):
    return {
        "target": target,
        "prefixes": list(prefixes),
        "skillsRoots": sorted(roots),
        "profiles": [
            {"id": pid, "provider": expected[pid]["provider"],
             "systemPromptSha256": _c_sha(expected[pid]["systemPrompt"]),
             "notesSha256": _c_sha(expected[pid].get("notes"))}
            for pid in sorted(expected)
        ],
        "state": progress["state"],
        "diffs": progress["diffs"],
        "attempts": progress["attempts"],
    }


def _c_recheck(checkout, budget, target, skills, roots, check_example=False):
    """等待或重读后复核 HEAD、受管内容与各技能根，防止期间漂移。"""
    _c_check_checkout(checkout, budget, target, check_example)
    _c_check_skills(checkout, budget, target, skills)
    _c_check_roots(checkout, skills, roots)


def _c_run(opts):
    checkout = os.path.abspath(opts["checkout"])
    target = opts["target"]
    deadline = time.monotonic() + opts["timeout"]
    budget = lambda: deadline - time.monotonic()
    progress = {"attempts": 0, "state": "pending", "diffs": []}
    expected, previous, skills = {}, {}, {}
    has_dim = any(prefix.startswith("dim-") for prefix in opts["prefixes"])

    def guard_deadline():
        if budget() <= 0:
            raise ConvergenceBlock("hard_timeout")

    def fail(exc):
        detail = dict(exc.detail) if isinstance(exc.detail, dict) else {}
        if exc.detail is not None and not isinstance(exc.detail, dict):
            detail["subject"] = exc.detail
        if exc.code != "profile_missing":
            detail.setdefault("summary", _c_summary(expected, target, opts["roots"],
                                                    opts["prefixes"], progress))
        exc.detail = detail
        return exc

    try:
        if not os.path.isdir(checkout):
            raise ConvergenceBlock("checkout_missing")
        _c_check_checkout(checkout, budget, target, has_dim)
        roles, reg_notes, skills = _c_load_sources(checkout, budget, target)
        example = _c_load_example_notes(checkout, budget, target, opts["prefixes"],
                                        "target_config_invalid")
        expected = _c_expected(roles, reg_notes, example, opts["prefixes"])
        if opts["previous"]:
            proles, preg_notes, _ = _c_load_sources(checkout, budget, opts["previous"])
            pexample = _c_load_example_notes(checkout, budget, opts["previous"],
                                             opts["prefixes"], "previous_config_invalid")
            previous = _c_expected(proles, preg_notes, pexample, opts["prefixes"])
        _c_check_skills(checkout, budget, target, skills)
        _c_check_roots(checkout, skills, opts["roots"])
        fd = sys.stdin.fileno()
        buf = bytearray()
        last_sig = None
        while progress["attempts"] < opts["attempts"]:
            guard_deadline()
            _c_reject_surplus(fd, buf)
            progress["attempts"] += 1
            attempt = progress["attempts"]
            _c_emit({"kind": "request", "action": "list_profiles",
                     "serverId": opts["server_id"], "attempt": attempt})
            line = _c_read_line(fd, buf, deadline)
            if len(line) > C_MAX_LINE:
                raise ConvergenceBlock("response_too_large")
            _c_reject_surplus(fd, buf)
            try:
                payload = json.loads(line.decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                raise ConvergenceBlock("response_invalid")
            kind, value = _c_project(payload)
            verdict = None
            if kind == "transient":
                progress["state"], progress["diffs"] = "transient", [{"transientError": value}]
            else:
                try:
                    state, diffs, verdict = _c_collect(
                        value, expected, previous, opts["prefixes"], opts["server_id"])
                except ConvergenceBlock as exc:
                    if isinstance(exc.detail, dict) and "state" in exc.detail:
                        progress["state"] = exc.detail["state"]
                    raise
                progress["state"], progress["diffs"] = state, diffs
                if state == "missing":
                    # 漏项/目标不全直接阻断，不重读。
                    raise ConvergenceBlock("profile_missing", verdict)
                if state == "converged":
                    _c_recheck(checkout, budget, target, skills, opts["roots"], has_dim)
                    guard_deadline()
                    _c_reject_surplus(fd, buf)
                    _c_emit({"kind": "result", "ok": True, "code": "converged",
                             "serverId": opts["server_id"], "target": target,
                             "summary": _c_summary(expected, target, opts["roots"],
                                                   opts["prefixes"], progress)})
                    return C_RC_OK
            sig = json.dumps([progress["state"], progress["diffs"]],
                             ensure_ascii=False, sort_keys=True)
            # 同一结果连续两次无变化即停路；显式旧版也只允许一次退避后复查新结果。
            if sig == last_sig:
                raise ConvergenceBlock("not_converging", verdict)
            last_sig = sig
            if attempt >= opts["attempts"]:
                break
            remain = budget()
            if remain <= 0:
                raise ConvergenceBlock("hard_timeout")
            time.sleep(min(remain, min(2.0, opts["backoff"] * (2 ** (attempt - 1)))))
        guard_deadline()
        _c_recheck(checkout, budget, target, skills, opts["roots"], has_dim)
        guard_deadline()
    except ConvergenceBlock as exc:
        exc = fail(exc)
        payload = {"kind": "result", "ok": False, "code": exc.code,
                   "serverId": opts["server_id"], "target": target}
        if exc.detail is not None:
            payload["detail"] = exc.detail
        _c_emit(payload)
        return C_RC_TIMEOUT if exc.code == "hard_timeout" else C_RC_BLOCK
    code = "transient_exhausted" if progress["state"] == "transient" else (
        "all_stale" if progress["state"] == "all_stale" else "profile_not_converged")
    _c_emit({"kind": "result", "ok": False, "code": code,
             "serverId": opts["server_id"], "target": target,
             "summary": _c_summary(expected, target, opts["roots"], opts["prefixes"], progress)})
    return C_RC_BLOCK


def convergence_main(argv):
    parser = Parser(prog="paseo-env-preflight.py convergence")
    parser.add_argument("--checkout", required=True)
    parser.add_argument("--target", required=True)
    parser.add_argument("--server-id", required=True)
    parser.add_argument("--skills-root", action="append", default=[], metavar="NAME=PATH",
                        help="可重复；须含 codex、claude，可另加 dim-cch、dim-cchp")
    parser.add_argument("--prefix", action="append", default=[])
    parser.add_argument("--previous", default=None,
                        help="显式旧提交（完整 SHA），仅用于证明传播中的明确旧版")
    parser.add_argument("--timeout", type=float, default=C_TIMEOUT_DEFAULT)
    parser.add_argument("--attempts", type=int, default=C_ATTEMPTS_DEFAULT)
    parser.add_argument("--backoff", type=float, default=C_BACKOFF_DEFAULT)
    try:
        args = parser.parse_args(argv)
        if not C_TARGET_RE.fullmatch(args.target):
            raise InputError("bad_target")
        if args.previous is not None and (not C_TARGET_RE.fullmatch(args.previous)
                                          or args.previous == args.target):
            raise InputError("bad_previous")
        if not args.server_id or args.server_id != args.server_id.strip():
            raise InputError("bad_server_id")
        if not (0 < args.timeout <= 300):
            raise InputError("bad_timeout")
        if not (1 <= args.attempts <= 10):
            raise InputError("bad_attempts")
        if not (0 <= args.backoff <= 5):
            raise InputError("bad_backoff")
        prefixes = args.prefix or list(C_PREFIXES)
        if len(set(prefixes)) != len(prefixes) or any(p not in C_PREFIXES for p in prefixes):
            raise InputError("bad_prefix")
        roots = {}
        for item in args.skills_root:
            if "=" not in item:
                raise InputError("bad_skills_root")
            name, path = item.split("=", 1)
            if name not in C_ROOT_NAMES or name in roots or not path or not os.path.isabs(path) \
                    or ".." in path.split("/"):
                raise InputError("bad_skills_root")
            roots[name] = path
        if not set(C_REQUIRED_ROOTS) <= set(roots):
            raise InputError("skills_roots_required")
    except InputError:
        _c_emit({"kind": "result", "ok": False, "code": "bad_args"})
        return C_RC_INPUT
    opts = {"checkout": args.checkout, "target": args.target, "server_id": args.server_id,
            "roots": roots, "prefixes": prefixes, "previous": args.previous,
            "timeout": args.timeout, "attempts": args.attempts, "backoff": args.backoff}
    try:
        return _c_run(opts)
    except ConvergenceBlock as exc:
        payload = {"kind": "result", "ok": False, "code": exc.code,
                   "serverId": opts["server_id"], "target": opts["target"]}
        if exc.detail is not None:
            payload["detail"] = exc.detail
        _c_emit(payload)
        return C_RC_TIMEOUT if exc.code == "hard_timeout" else (
            C_RC_INPUT if exc.code == "bad_args" else C_RC_BLOCK)


if __name__ == "__main__":
    if sys.argv[1:2] == ["convergence"]:
        sys.exit(convergence_main(sys.argv[2:]))
    sys.exit(main())
