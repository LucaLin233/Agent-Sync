#!/usr/bin/env python3
"""观测台只读查询：daemon 状态、插件状态、完整 agentId 的时间线摘要。

复用官方 CLI 的 status/plugin ls --json 与 paseo-observatory.py timeline summary。
limit 1..50 是锚点请求量，服务端沿 span 扩展 projected 行；仅当观测台退出 5 且报
timeline_entries_exceed_limit 时用固定上限 50 重试一次，否则保留失败。输出仅白名单
字段；缺可选入 missingOptional，结构异常入 shapeIssues。子进程只获 PATH 白名单与
UTF-8 locale，stdout 严格 UTF-8（含孤立代理项时以 JSON \\uXXXX 转义保真）。默认复用
同目录桥、当前 Python，以及已校验 PATH 白名单或显式参数的 Node；Paseo CLI 包根用
--paseo-cli 指定或按已校验 PATH 白名单解析。退出码：0 成功、1 输入不合法、2 环境/
工具/超时、3 认证、4 daemon serverId 身份不符（含时间线回包 serverId；时间线的
agentId 不符为 5）、5 结构异常、时间线页长/方向/投影不符或查询失败。
"""
import argparse, json, os, re, shutil, stat, subprocess, sys

MAX = 50
UUID = re.compile(r"^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$")
KEY = re.compile(r"^[a-z][a-z0-9_.:-]{0,63}$")
HERE = os.path.dirname(os.path.abspath(__file__))
DEF = {"observatory": os.path.join(HERE, "paseo-observatory.py"),
       "python": sys.executable, "path": "/usr/local/bin:/usr/bin:/bin"}
TOOLS = ("paseo_cli", "observatory", "node", "python")
RULES = {
    "daemon": (("serverId", "nstr", 1), ("daemonVersion", "nstr", 0), ("connectedDaemon", "nstr", 0)),
    "plugin": (("id", "nstr", 1), ("enabled", "bool", 1), ("status", "pstatus", 0)),
    "ident": (("serverId", "nstr", 1), ("agentId", "nstr", 1), ("direction", "str", 1),
              ("projection", "str", 1)),
    "page": (("hasOlder", "bool", 0), ("hasNewer", "bool", 0)),
    "window": (("minSeq", "uint", 0), ("maxSeq", "uint", 0), ("nextSeq", "uint", 0)),
    "entries": (("requestedLimit", "uint", 1), ("entriesReturned", "uint", 1),
                ("entriesCovered", "uint", 0), ("shapeIssues", "uint", 0),
                ("typeCounts", "dict", 0), ("toolStatusCounts", "dict", 0)),
}
KINDS = {"str": lambda v: isinstance(v, str), "nstr": lambda v: isinstance(v, str) and bool(v),
         "pstatus": lambda v: v in ("running", "disabled", "failed"),
         "bool": lambda v: isinstance(v, bool),
         "uint": lambda v: isinstance(v, int) and not isinstance(v, bool) and v >= 0,
         "dict": lambda v: isinstance(v, dict)}
OBS_CODES = set((
    "owner_socket_required owner_socket_invalid server_id_invalid agent_id_invalid limit_invalid "
    "paseo_cli_required sdk_package_missing sdk_package_invalid sdk_entry_missing paseo_cli_not_package "
    "node_unresolved bridge_timeout bridge_unparsable bridge_failed timeline_unsupported "
    "timeline_fetch_failed timeline_result_missing timeline_entries_missing daemon_auth_required "
    "daemon_identity_mismatch agent_id_mismatch timeline_direction_unexpected "
    "timeline_projection_unexpected timeline_entries_exceed_limit").split())


class Fail(Exception):
    def __init__(self, rc, code):
        super().__init__(code); self.rc, self.code = rc, code


class Parser(argparse.ArgumentParser):
    def error(self, _message):
        sys.stdout.write(json.dumps({"ok": False, "code": "invalid_arguments"}) + "\n")
        raise SystemExit(1)


def emit(payload):
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True)
    try:
        data = (text + "\n").encode("utf-8", "strict")
    except UnicodeEncodeError:
        data = (json.dumps(payload, ensure_ascii=True, sort_keys=True) + "\n").encode("utf-8", "strict")
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def section(value, issues, missing, code=None):
    code = code or ("structure_invalid" if issues else None)
    return {"ok": code is None, "code": code, "shapeIssues": issues,
            "missingOptional": missing, "value": value}


def check(obj, name, where, issues, missing):
    """仅留白名单字段并校验类型；缺必需或类型错入 issues，缺可选入 missing。"""
    out = {}
    for key, kind, required in RULES[name]:
        val = obj.get(key)
        if key not in obj or val is None:
            (issues if required else missing).append(f"{where}.{key}:{'missing' if key not in obj else 'null'}")
        elif not KINDS[kind](val):
            issues.append(f"{where}.{key}:type"); val = None
        out[key] = val
    return out


def clean_counts(raw):
    ok = isinstance(raw, dict) and all(
        isinstance(k, str) and KEY.fullmatch(k) and KINDS["uint"](v) for k, v in raw.items())
    return {k: raw[k] for k in sorted(raw)} if ok else None


def project_plugins(data):
    if not isinstance(data, list):
        return section(None, ["plugins:not_list"], [])
    issues, missing, items = [], [], []
    for i, raw in enumerate(data):
        if isinstance(raw, dict):
            items.append(check(raw, "plugin", f"plugins[{i}]", issues, missing))
        else:
            issues.append(f"plugins[{i}]:not_object")
    items.sort(key=lambda r: (r["id"] is None, r["id"] or ""))
    return section({"items": items}, issues, missing)


def project_timeline(payload, agent_id, server_id, limit):
    issues, missing = [], []
    if not isinstance(payload, dict):
        return section(None, ["timeline:not_object"], [], "structure_invalid"), None
    ident = check(payload, "ident", "timeline", issues, missing)
    code = None
    for name, want, err in (("serverId", server_id, "daemon_identity_mismatch"),
                            ("agentId", agent_id, "agent_id_mismatch"),
                            ("direction", "tail", "timeline_direction_unexpected"),
                            ("projection", "projected", "timeline_projection_unexpected")):
        if ident[name] is not None and ident[name] != want:
            issues.append(f"timeline.{name}:mismatch"); code = code or err
    page, page_value = payload.get("page"), None
    if isinstance(page, dict):
        page_value = check(page, "page", "timeline.page", issues, missing)
        window = page.get("window")
        if isinstance(window, dict):
            page_value["window"] = check(window, "window", "timeline.page.window", issues, missing)
        elif window is None:
            page_value["window"] = None
            missing.append("timeline.page.window:" + ("missing" if "window" not in page else "null"))
        else:
            page_value["window"] = None; issues.append("timeline.page.window:type")
    else:
        issues.append("timeline.page:missing_or_type")
    entries, entries_value, returned = payload.get("entries"), None, None
    if isinstance(entries, dict):
        entries_value = check(entries, "entries", "timeline.entries", issues, missing)
        if entries_value["requestedLimit"] is not None and entries_value["requestedLimit"] != limit:
            issues.append("timeline.entries.requestedLimit:mismatch")
        returned = entries_value["entriesReturned"]
        if returned is not None and returned > limit:
            issues.append("timeline.entries.entriesReturned:exceeds_limit")
            code = code or "timeline_entries_exceed_limit"
        for key in ("typeCounts", "toolStatusCounts"):
            if entries_value[key] is not None:
                clean = clean_counts(entries_value[key])
                if clean is None:
                    issues.append(f"timeline.entries.{key}:invalid_entry"); entries_value[key] = {}
                else:
                    entries_value[key] = clean
    else:
        issues.append("timeline.entries:missing_or_type")
    return section(dict(ident, page=page_value, entries=entries_value), issues, missing, code), returned


def run(ctx, argv):
    try:
        proc = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              env=ctx["env"], cwd="/", timeout=ctx["timeout"], check=False)
    except subprocess.TimeoutExpired:
        return None, None, (2, "command_timeout")
    except OSError:
        return None, None, (2, "command_failed")
    try:
        return proc.returncode, proc.stdout.decode("utf-8", "strict"), None
    except UnicodeDecodeError:
        return proc.returncode, None, (5, "utf8_decode_error")


def cli_json(ctx, args):
    rc, out, err = run(ctx, [ctx["node"], ctx["cli"], "--host", "unix://" + ctx["socket"]] + args)
    if err:
        return None, err
    if rc != 0:
        return None, (5, "cli_query_failed")
    try:
        return json.loads(out), None
    except ValueError:
        return None, (5, "json_invalid")


def timeline_attempt(ctx, agent_id, limit):
    argv = [ctx["python"], "-B", ctx["observatory"], "--paseo-cli", ctx["paseo_cli"],
            "--owner-socket", ctx["socket"], "--server-id", ctx["server_id"],
            "--timeout", str(ctx["timeout"]), "timeline", "summary",
            "--agent-id", agent_id, "--limit", str(limit)]
    rc, out, err = run(ctx, argv)
    if err:
        return {"ok": False, "exitCode": None, "code": err[1], "rc": err[0]}
    try:
        payload = json.loads(out) if out.strip() else None
    except ValueError:
        return {"ok": False, "exitCode": rc, "code": "json_invalid", "rc": 5}
    if not isinstance(payload, dict):
        return {"ok": False, "exitCode": rc, "code": "observatory_result_invalid", "rc": 5}
    if rc == 0 and payload.get("ok") is True:
        return {"ok": True, "exitCode": 0, "code": None, "rc": 0, "payload": payload}
    raw = payload.get("code")
    code = raw if isinstance(raw, str) and raw in OBS_CODES else "observatory_failed"
    return {"ok": False, "exitCode": rc, "code": code, "rc": rc if 1 <= rc <= 5 else 5}


def is_abs(value):
    return isinstance(value, str) and bool(value) and "\x00" not in value and os.path.isabs(value)


def cli_root(explicit):
    """从包根或 bin/paseo 路径解析已核 @getpaseo/cli 包根；转发 shim 不算包根。"""
    real = os.path.realpath(explicit)
    candidates = [real]
    if os.path.isfile(real):
        candidates.append(os.path.realpath(os.path.join(os.path.dirname(real), "..")))
    for root in candidates:
        if not os.path.isfile(os.path.join(root, "bin", "paseo")):
            continue
        try:
            with open(os.path.join(root, "package.json"), "rb") as handle:
                pkg = json.loads(handle.read().decode("utf-8"))
        except (OSError, ValueError):
            pkg = None
        if isinstance(pkg, dict) and pkg.get("name") == "@getpaseo/cli":
            return root
    return None


def resolve_cli(explicit, path):
    if explicit:
        root = cli_root(explicit)
        if root is None:
            raise Fail(2, "paseo_cli_not_package")
        return root
    found = shutil.which("paseo", path=path)
    if not found:
        raise Fail(2, "paseo_cli_required")
    root = cli_root(found)
    if root is None:
        raise Fail(2, "paseo_cli_not_package")
    return root


def validate(args):
    if not args.server_id.strip() or not UUID.fullmatch(args.agent_id):
        raise Fail(1, "server_id_or_agent_id_invalid")
    if not 1 <= args.timeline_limit <= MAX or not 1 <= args.timeout <= 120:
        raise Fail(1, "limit_or_timeout_invalid")
    sock = args.owner_socket
    try:
        ok_sock = ("\x00" not in sock and os.path.isabs(sock) and len(sock.encode("utf-8")) <= 107
                   and stat.S_ISSOCK(os.stat(sock).st_mode))
    except (OSError, ValueError, UnicodeError):
        ok_sock = False
    if not ok_sock:
        raise Fail(1, "owner_socket_invalid")
    path = args.path if args.path is not None else DEF["path"]
    segs = path.split(":")
    explicit = {k: getattr(args, k) for k in TOOLS if getattr(args, k) is not None}
    if not all(is_abs(s) for s in segs) or not all(is_abs(v) for v in explicit.values()):
        raise Fail(1, "tool_path_invalid")
    node = explicit.get("node") or shutil.which("node", path=path)
    if not node:
        raise Fail(2, "node_missing")
    cli_root_path = resolve_cli(explicit.get("paseo_cli"), path)
    cli = os.path.join(cli_root_path, "bin", "paseo")
    if not os.path.isfile(cli):
        raise Fail(2, "cli_entry_missing")
    python = explicit.get("python") or DEF["python"]
    observatory = explicit.get("observatory") or DEF["observatory"]
    for key, val, need_exec in (("node", node, True), ("python", python, True),
                                ("observatory", observatory, False)):
        if not is_abs(val) or not os.path.isfile(val) or (need_exec and not os.access(val, os.X_OK)):
            raise Fail(2, key + "_missing")
    return {"cli": cli, "observatory": observatory, "node": node,
            "python": python, "socket": sock, "server_id": args.server_id,
            "timeout": args.timeout, "paseo_cli": cli_root_path,
            "env": {"PATH": ":".join(dict.fromkeys([os.path.dirname(node)] + segs)),
                    "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8"}}


def make_parser():
    p = Parser(prog="paseo-query.py", description="观测台只读查询入口")
    p.add_argument("--owner-socket", required=True, help="已核 daemon 的官方 ownerEndpoint socket")
    p.add_argument("--server-id", required=True, help="已核 daemon serverId")
    p.add_argument("--agent-id", required=True, help="完整 agent UUID")
    p.add_argument("--timeline-limit", type=int, default=10, help=f"请求上限 1..{MAX}，默认 10")
    p.add_argument("--timeout", type=int, default=30, help="单次子进程超时秒，1..120")
    for key, text in (("paseo-cli", "@getpaseo/cli 包根或 bin/paseo 路径"),
                      ("observatory", "paseo-observatory.py 路径（默认同目录）"),
                      ("node", "绝对 node 路径（默认按 --path 白名单解析）"),
                      ("python", "绝对 python3 路径（默认当前解释器）"),
                      ("path", "子进程 PATH 白名单（冒号分隔绝对非空目录）")):
        p.add_argument("--" + key, help=text)
    return p


def main(argv=None):
    try:
        args = make_parser().parse_args(argv)
        ctx = validate(args)
        status, err = cli_json(ctx, ["status", "--json"])
        if err:
            emit({"ok": False, "code": err[1]}); return err[0]
        observed = status.get("serverId") if isinstance(status, dict) else None
        if not isinstance(observed, str) or not observed:
            shape = ["daemon:not_object" if not isinstance(status, dict) else "daemon.serverId:missing_or_type"]
            emit({"ok": False, "code": "daemon_structure_invalid", "shapeIssues": shape}); return 5
        if observed != args.server_id:
            emit({"ok": False, "code": "daemon_identity_mismatch",
                  "expectedServerId": args.server_id, "observedServerId": observed}); return 4
        issues, missing = [], []
        daemon = section(check(status, "daemon", "daemon", issues, missing), issues, missing)
        plugin_data, err = cli_json(ctx, ["plugin", "ls", "--json"])
        if err:
            plugins, plugins_rc = section(None, [], [], err[1]), err[0]
        else:
            plugins = project_plugins(plugin_data); plugins_rc = 0 if plugins["ok"] else 5
        initial = effective = args.timeline_limit
        attempts = []
        final = timeline_attempt(ctx, args.agent_id, effective)
        attempts.append({"limit": effective, "exitCode": final["exitCode"], "code": final["code"]})
        if (not final["ok"] and final["exitCode"] == 5
                and final["code"] == "timeline_entries_exceed_limit" and initial < MAX):
            effective = MAX
            final = timeline_attempt(ctx, args.agent_id, effective)
            attempts.append({"limit": effective, "exitCode": final["exitCode"], "code": final["code"]})
        if final["ok"]:
            timeline, returned = project_timeline(final["payload"], args.agent_id, args.server_id, effective)
            timeline_rc = 4 if timeline["code"] == "daemon_identity_mismatch" else (0 if timeline["ok"] else 5)
        else:
            timeline, returned, timeline_rc = section(None, [], [], final["code"]), None, final["rc"]
        timeline.update({"initialRequestedLimit": initial, "requestedLimit": effective,
                         "limitMax": MAX, "actualEntriesReturned": returned, "attempts": attempts})
        top_ok = daemon["ok"] and plugins["ok"] and timeline["ok"]
        out = {"ok": top_ok, "code": None, "serverId": args.server_id, "agentId": args.agent_id,
               "daemon": daemon, "plugins": plugins, "timeline": timeline}
        if not top_ok:
            out["code"] = next((s["code"] for s in (daemon, plugins, timeline) if s["code"]), "query_failed")
        emit(out)
        if top_ok:
            return 0
        if not daemon["ok"]:
            return 5
        return plugins_rc if not plugins["ok"] else timeline_rc
    except Fail as exc:
        emit({"ok": False, "code": exc.code}); return exc.rc
    except KeyboardInterrupt:
        emit({"ok": False, "code": "interrupted"}); return 2


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="strict")
    except (AttributeError, ValueError):
        pass
    sys.exit(main())
