"""Paseo 环境预检：离线真实入口回归；opt-in case，不进 full。

覆盖实际 Git 根与非 Git cwd、最小 PATH、显式工具路径、字面通配不展开，
三种 shebang（env 单命令、GNU/Linux 下实际 127 的 env 多参数、env -S），
--tool-path 不改变 shebang 的 PATH 查找且不执行被检查脚本；以及同名工具的
convergence 子命令离线夹具（只读协议、收敛、旧版退避、错配阻断、超时）。
"""
import importlib.util
import json
import os
import pathlib
import select
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

HERE = pathlib.Path(__file__).resolve().parent
TOOL = HERE.parent / "tools" / "paseo-env-preflight.py"
GIT = shutil.which("git")


def _write(path, data, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(data, encoding="utf-8")
    path.chmod(mode)


class EnvPreflightTest(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(tempfile.mkdtemp(prefix="preflight-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        self.python = self.bin / "python3"
        shutil.copyfile(sys.executable, self.python)
        self.python.chmod(0o755)
        self.fake_node = self.bin / "node"
        _write(self.fake_node, "#!/bin/sh\nexit 0\n", 0o755)
        self.empty_bin = self.tmp / "empty-bin"
        self.empty_bin.mkdir()
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        if GIT:
            subprocess.run([GIT, "init", "-q"], cwd=self.repo, check=True)

    def run_tool(self, *argv, cwd=None, path=None):
        env = {"PATH": str(self.bin) if path is None else path}
        proc = subprocess.run(
            [sys.executable, "-B", str(TOOL), *argv],
            cwd=str(cwd or self.tmp),
            env=env,
            capture_output=True,
            text=True,
            timeout=10,
        )
        payload = json.loads(proc.stdout) if proc.stdout.strip() else None
        return proc.returncode, payload, proc.stderr

    def script(self, name, shebang, body='open("marker", "w").write("ran")\n'):
        path = self.tmp / name
        _write(path, shebang + "\n" + body, 0o755)
        return path

    def test_repo_uses_actual_git_root_and_non_git_cwd_fails(self):
        if not GIT:
            self.skipTest("git unavailable")
        sub = self.repo / "nested" / "dir"
        sub.mkdir(parents=True)
        rc, payload, err = self.run_tool("--repo", str(sub))
        self.assertEqual((rc, err), (0, ""))
        self.assertTrue(payload["repo"]["ok"])
        self.assertEqual(payload["repo"]["gitRoot"], str(self.repo))
        self.assertEqual(payload["repo"]["git"]["source"], "system")

        rc, payload, _ = self.run_tool("--repo", ".", cwd=self.tmp)
        self.assertEqual(rc, 1)
        self.assertEqual(payload["repo"]["code"], "not_a_git_repo")

        # 最小 PATH（含空 PATH）仍用固定系统 Git 入口核对真实根。
        rc, payload, _ = self.run_tool("--repo", str(self.repo), path="")
        self.assertEqual(rc, 0)
        self.assertTrue(payload["repo"]["ok"])
        self.assertEqual(payload["repo"]["gitRoot"], str(self.repo))

    def test_tool_path_git_is_read_only_and_cannot_select_executed_git(self):
        if not GIT:
            self.skipTest("git unavailable")
        fake_git = self.tmp / "fake-git"
        marker = self.tmp / "fake-git-ran"
        _write(fake_git, "#!/bin/sh\nprintf ran > '%s'\n" % marker, 0o755)
        # 负控：该假程序若被当作 Git 执行，必须真的能产出 marker。
        subprocess.run([str(fake_git)], check=True, timeout=5)
        self.assertTrue(marker.exists())
        marker.unlink()
        rc, payload, _ = self.run_tool(
            "--repo", str(self.repo), "--tool-path", "git=" + str(fake_git),
        )
        self.assertEqual(rc, 0)
        self.assertFalse(marker.exists())
        self.assertEqual(payload["repo"]["git"]["source"], "system")
        self.assertEqual(payload["repo"]["gitRoot"], str(self.repo))
        self.assertEqual(payload["repo"]["gitOverride"]["path"], str(fake_git))
        self.assertTrue(payload["repo"]["gitOverride"]["ok"])

        rc, payload, _ = self.run_tool(
            "--repo", str(self.repo), "--tool-path", "git=" + str(self.tmp / "missing-git"),
        )
        self.assertEqual(rc, 1)
        self.assertFalse(payload["ok"])
        self.assertTrue(payload["repo"]["ok"])
        self.assertEqual(payload["repo"]["git"]["source"], "system")
        self.assertEqual(payload["repo"]["gitOverride"]["code"], "explicit_path_missing")

    def test_minimal_path_and_explicit_tool_path(self):
        rc, payload, _ = self.run_tool(
            "--repo", str(self.repo),
            "--tool", "node", "--tool", "rg", "--tool", "paseo",
            path=str(self.empty_bin),
        )
        self.assertEqual(rc, 1)
        self.assertEqual({t["code"] for t in payload["tools"]}, {"not_found_in_path"})
        self.assertTrue(all(t["path"] is None for t in payload["tools"]))

        rc, payload, _ = self.run_tool(
            "--repo", str(self.repo),
            "--tool", "node", "--tool-path", "node=" + str(self.fake_node),
        )
        self.assertEqual(rc, 0)
        node = payload["tools"][0]
        self.assertEqual((node["source"], node["path"], node["ok"]),
                         ("explicit", str(self.fake_node), True))

        rc, payload, _ = self.run_tool(
            "--repo", str(self.repo),
            "--tool", "node", "--tool-path", "node=" + str(self.tmp / "*" / "node"),
        )
        self.assertEqual(rc, 1)
        self.assertEqual(payload["tools"][0]["code"], "explicit_path_missing")

    def test_three_shebang_forms_and_no_script_execution(self):
        if not GIT:
            self.skipTest("git unavailable")
        cases = [
            ("env_single.py", "#!/usr/bin/env python3", 0, None, True),
            ("env_multi.py", "#!/usr/bin/env python3 -I", 1, "env_shebang_unsupported", False),
            ("env_dash_s.py", "#!/usr/bin/env -S python3 -I", 0, None, True),
        ]
        for name, shebang, want_rc, want_code, want_ok in cases:
            path = self.script(name, shebang)
            rc, payload, _ = self.run_tool(
                "--repo", str(self.repo), "--script", str(path),
            )
            self.assertEqual(rc, want_rc, name)
            item = payload["scripts"][0]
            self.assertEqual((item["ok"], item["code"]), (want_ok, want_code), name)
            self.assertTrue(item["env"]["ok"], name)
            if want_ok:
                self.assertEqual(item["interpreter"]["code"], None, name)
            self.assertFalse((self.tmp / "marker").exists(), name)

    def test_env_path_itself_is_checked(self):
        if not GIT:
            self.skipTest("git unavailable")
        missing = self.script("missing_env.py", "#!/nonexistent/env python3")
        rc, payload, _ = self.run_tool(
            "--repo", str(self.repo), "--script", str(missing),
        )
        self.assertEqual(rc, 1)
        self.assertEqual(payload["scripts"][0]["code"], "env_missing")

        env_file = self.tmp / "env"
        _write(env_file, "#!/bin/sh\n", 0o644)
        not_exec = self.script("not_exec_env.py", "#!" + str(env_file) + " python3")
        rc, payload, _ = self.run_tool(
            "--repo", str(self.repo), "--script", str(not_exec),
        )
        self.assertEqual(rc, 1)
        self.assertEqual(payload["scripts"][0]["code"], "env_not_executable")

    def test_tool_path_does_not_change_shebang_path_lookup(self):
        if not GIT:
            self.skipTest("git unavailable")
        path = self.script("single.py", "#!/usr/bin/env python3")
        rc, payload, _ = self.run_tool(
            "--repo", str(self.repo),
            "--tool-path", "python3=" + str(self.python),
            "--script", str(path),
            path="",
        )
        self.assertEqual(rc, 1)
        item = payload["scripts"][0]
        self.assertEqual(item["interpreter"]["code"], "not_found_in_path")
        self.assertEqual(payload["semantics"], {
            "toolPathAffectsShebang": False, "shebangPathLookup": "process_PATH",
        })

        rc, payload, _ = self.run_tool(
            "--repo", str(self.repo),
            "--tool", "python3", "--tool-path", "python3=" + str(self.python),
        )
        self.assertEqual(rc, 0)
        self.assertTrue(payload["tools"][0]["ok"])

    def test_crlf_shebang_is_explicitly_unsupported(self):
        if not GIT:
            self.skipTest("git unavailable")
        for name, shebang in (
            ("crlf_env.py", "#!/usr/bin/env python3\r"),
            ("crlf_sh.py", "#!/bin/sh\r"),
        ):
            path = self.tmp / name
            path.write_bytes((shebang + "\necho hi\n").encode("utf-8"))
            path.chmod(0o755)
            rc, payload, _ = self.run_tool(
                "--repo", str(self.repo), "--script", str(path),
            )
            self.assertEqual(rc, 1, name)
            self.assertEqual(payload["scripts"][0]["code"], "shebang_unsupported", name)

    def test_complex_env_syntax_is_explicitly_unsupported(self):
        if not GIT:
            self.skipTest("git unavailable")
        for name, shebang in (
            ("env_assign.py", "#!/usr/bin/env FOO=1 python3"),
            ("env_flag.py", "#!/usr/bin/env -i python3"),
            ("env_s_bad.py", "#!/usr/bin/env -S FOO=1 python3"),
        ):
            path = self.script(name, shebang)
            rc, payload, _ = self.run_tool(
                "--repo", str(self.repo), "--script", str(path),
            )
            self.assertEqual(rc, 1, name)
            self.assertEqual(payload["scripts"][0]["code"], "env_shebang_unsupported", name)


DISPATCH_BODY = "你是总控调度，负责目标与验收。"
IMPLEMENT_BODY = "你是任务执行，负责实施与自验。"
REVIEW_BODY = "你是独立审查，负责复核确定版本。"
ROLE_PREFIX = "受管会话角色："
DISPATCH_NOTES_NEW = {"cchp": "CCHP 总控", "cch": "CCH 总控"}
DISPATCH_NOTES_OLD = {"cchp": "CCHP 总控-旧", "cch": "CCH 总控-旧"}


class ConvergenceTest(unittest.TestCase):
    """convergence 子命令：真实入口子进程 + 离线 Git 夹具。"""

    def setUp(self):
        if not GIT:
            self.skipTest("git unavailable")
        self.tmp = pathlib.Path(tempfile.mkdtemp(prefix="conv-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.repo = self.tmp / "checkout"
        self.repo.mkdir()
        self.git("init", "-q")
        self.git("config", "user.email", "t@example.invalid")
        self.git("config", "user.name", "T")
        self.write_managed("", dispatch_notes=DISPATCH_NOTES_OLD)
        self.old = self.commit("old")
        self.write_managed("补充", dispatch_notes=DISPATCH_NOTES_NEW)
        self.new = self.commit("new")
        self.roots = {}
        for name in ("codex", "claude"):
            root = self.tmp / ("root-" + name)
            root.mkdir()
            (root / "luca-core").symlink_to(self.repo / "skills" / "luca-core")
            self.roots[name] = root

    def git(self, *args):
        subprocess.run([GIT, "-C", str(self.repo), *args], check=True,
                       capture_output=True, env={"PATH": "/usr/bin:/bin",
                                                 "GIT_CONFIG_NOSYSTEM": "1",
                                                 "GIT_CONFIG_GLOBAL": "/dev/null",
                                                 "HOME": str(self.tmp)})

    def write_managed(self, extra, notes_impl="实施描述", notes_rev="审查描述",
                      skill_body="skill-v1", dispatch_notes=None,
                      example_profiles=None):
        w = _write
        if dispatch_notes is None:
            dispatch_notes = DISPATCH_NOTES_NEW
        w(self.repo / "prompt" / "DISPATCH.md", DISPATCH_BODY + extra + "\n")
        w(self.repo / "subagents" / "IMPLEMENT.md", IMPLEMENT_BODY + extra)
        w(self.repo / "subagents" / "REVIEW.md", REVIEW_BODY + extra)
        w(self.repo / "skills" / "luca-core" / "SKILL.md", skill_body)
        reg = {"objects": [
            {"id": "luca-core", "type": "skill", "source": "skills/luca-core/SKILL.md",
             "resources": []},
            {"id": "subagents/IMPLEMENT.md", "type": "subagent",
             "source": "subagents/IMPLEMENT.md", "description": notes_impl},
            {"id": "subagents/REVIEW.md", "type": "subagent",
             "source": "subagents/REVIEW.md", "description": notes_rev},
        ]}
        w(self.repo / "tools" / "sync-targets.json", json.dumps(reg, ensure_ascii=False))
        entries = example_profiles
        if entries is None:
            entries = [
                {"id": "cchp-dispatch", "notes": dispatch_notes["cchp"]},
                {"id": "cchp-implement", "notes": notes_impl},
                {"id": "cchp-review", "notes": notes_rev},
                {"id": "cch-dispatch", "notes": dispatch_notes["cch"]},
                {"id": "cch-implement", "notes": notes_impl},
                {"id": "cch-review", "notes": notes_rev},
            ]
        example = {"daemon": {"agentProfiles": entries}}
        w(self.repo / "platforms" / "paseo" / "config.example.json",
          json.dumps(example, ensure_ascii=False))

    def commit(self, msg):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", msg)
        return subprocess.run([GIT, "-C", str(self.repo), "rev-parse", "HEAD"],
                              check=True, capture_output=True, text=True).stdout.strip()

    def show(self, commit, path):
        return subprocess.run([GIT, "-C", str(self.repo), "show", f"{commit}:{path}"],
                              check=True, capture_output=True).stdout.decode("utf-8")

    def commit_notes(self, commit):
        example = json.loads(self.show(commit, "platforms/paseo/config.example.json"))
        rows = {p["id"]: p.get("notes")
                for p in example["daemon"]["agentProfiles"]}
        reg = json.loads(self.show(commit, "tools/sync-targets.json"))
        reg_notes = {}
        for obj in reg["objects"]:
            if obj.get("type") == "subagent":
                if obj.get("source") == "subagents/IMPLEMENT.md":
                    reg_notes["implement"] = obj.get("description")
                if obj.get("source") == "subagents/REVIEW.md":
                    reg_notes["review"] = obj.get("description")
        return rows, reg_notes

    def profiles(self, which="new", prefixes=("cchp",)):
        """按指定提交的受管源与同版配置生成协议 shape 的 Profile。"""
        src = self.new if which == "new" else self.old
        example_rows, reg_notes = self.commit_notes(src)
        bodies = {
            "dispatch": self.show(src, "prompt/DISPATCH.md")[:-1],
            "implement": self.show(src, "subagents/IMPLEMENT.md"),
            "review": self.show(src, "subagents/REVIEW.md"),
        }
        names = {"dispatch": "总控调度", "implement": "任务执行", "review": "独立审查"}
        prov = {"cchp": "codex-cchp", "cch": "codex-cch",
                "dim-cchp": "dim-cchp", "dim-cch": "dim-cch"}
        rows = []
        for pre in prefixes:
            base = pre[4:] if pre.startswith("dim-") else pre
            for key in ("dispatch", "implement", "review"):
                row = {"id": pre + "-" + key, "provider": prov[pre],
                       "systemPrompt": ROLE_PREFIX + names[key] + "。\n\n" + bodies[key]}
                if key in ("implement", "review"):
                    row["notes"] = reg_notes[key]
                elif pre.startswith("dim-"):
                    row["notes"] = example_rows[base + "-dispatch"]
                rows.append(row)
        return rows

    def argv(self, **kw):
        a = ["convergence", "--checkout", str(self.repo), "--target", kw.get("target", self.new),
             "--server-id", "srv-test"]
        for name, path in {**self.roots, **kw.get("extra_roots", {})}.items():
            a += ["--skills-root", f"{name}={path}"]
        prefixes = kw.get("prefixes", ("cchp",))
        for pre in prefixes or ():
            a += ["--prefix", pre]
        if kw.get("previous"):
            a += ["--previous", kw["previous"]]
        a += ["--timeout", str(kw.get("timeout", 3.0)),
              "--attempts", str(kw.get("attempts", 3)),
              "--backoff", str(kw.get("backoff", 0.01))]
        return a

    def _pump_line(self, proc, buf, deadline, stream):
        """单调截止等待流上一行；返回 bytes 或 None（到时/EOF）。"""
        while True:
            pos = buf.find(b"\n")
            if pos >= 0:
                line = bytes(buf[:pos + 1])
                del buf[:pos + 1]
                return line
            remain = deadline - time.monotonic()
            if remain <= 0:
                return None
            ready, _, _ = select.select([stream], [], [], min(remain, 0.05))
            if not ready:
                continue
            chunk = os.read(stream.fileno(), 65536)
            if not chunk:
                return None
            buf.extend(chunk)

    def run_conv(self, argv, responses, delay=0.0, raw_chunks=None,
                 keep_open=False, outer_timeout=8.0):
        """启动真实子进程，按单调截止收输出；返回 (rc, lines, stderr, elapsed)。

        keep_open=True 时不关闭 stdin，供超时反例验证检查器确实在等待。
        """
        t0 = time.monotonic()
        deadline = t0 + outer_timeout
        proc = subprocess.Popen(
            [sys.executable, "-B", str(TOOL), *argv], cwd=str(self.tmp),
            env={"PATH": "/usr/bin:/bin"}, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        seen, out, err = bytearray(), bytearray(), bytearray()
        self.last_forced = False
        writer = None
        try:
            if raw_chunks is not None:
                # 先等真实 request 行再送入原始分片，便于覆盖无输入/半行/超长行。
                first = self._pump_line(proc, out, deadline, proc.stdout)
                if first is not None:
                    seen.extend(first)
                def feed():
                    try:
                        for chunk in raw_chunks:
                            proc.stdin.write(chunk)
                            proc.stdin.flush()
                        if not keep_open:
                            proc.stdin.close()
                    except (BrokenPipeError, OSError, ValueError):
                        pass
                writer = threading.Thread(target=feed, daemon=True)
                writer.start()
            elif responses is not None:
                it = iter(responses)
                for _ in range(len(responses)):
                    line = self._pump_line(proc, out, deadline, proc.stdout)
                    if line is None:
                        break
                    seen.extend(line)
                    if delay:
                        time.sleep(delay)
                    try:
                        item = next(it)
                    except StopIteration:
                        break
                    try:
                        if isinstance(item, bytes):
                            proc.stdin.write(item)
                        else:
                            proc.stdin.write(
                                (json.dumps(item, ensure_ascii=False) + "\n").encode())
                        proc.stdin.flush()
                    except BrokenPipeError:
                        break
            if not keep_open and raw_chunks is None:
                try:
                    proc.stdin.close()
                except (BrokenPipeError, OSError, ValueError):
                    pass
            streams = [proc.stdout, proc.stderr]
            while time.monotonic() < deadline:
                ready, _, _ = select.select(streams, [], [], 0.05)
                for stream in ready:
                    chunk = os.read(stream.fileno(), 65536)
                    if not chunk:
                        streams.remove(stream)
                        continue
                    (out if stream is proc.stdout else err).extend(chunk)
                if proc.poll() is not None and not streams:
                    break
                if proc.poll() is not None and not select.select(streams, [], [], 0)[0]:
                    break
            if proc.poll() is None:
                self.last_forced = True
                proc.terminate()
                try:
                    proc.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            if writer is not None:
                writer.join(timeout=1)
            for pipe in (proc.stdin, proc.stdout, proc.stderr):
                try:
                    pipe.close()
                except Exception:
                    pass
        payloads = [json.loads(l) for l in (bytes(seen) + bytes(out)).splitlines()
                    if l.strip()]
        return proc.returncode, payloads, err.decode("utf-8", "replace"), time.monotonic() - t0

    def test_converged_all_four_groups_and_request_shape(self):
        dup = self.tmp / "dup-root"
        dup.mkdir()
        (dup / "luca-core").symlink_to(self.repo / "skills" / "luca-core")
        same = self.argv(prefixes=["cchp", "cch", "dim-cchp", "dim-cch"],
                         extra_roots={"dim-cch": dup, "dim-cchp": dup})
        # 两个不同根名指向同一实际路径：属于现场根配置错误，阻断且不回显路径。
        rc, payloads, _, _ = self.run_conv(same, [])
        self.assertEqual(rc, 1, payloads)
        self.assertEqual(payloads[-1]["code"], "skills_roots_duplicate_path")
        self.assertEqual(payloads[-1]["detail"]["subject"], "dim-cchp")
        self.assertNotIn(str(dup), json.dumps(payloads, ensure_ascii=False))

        roots = {"dim-cch": self.tmp / "r-dim-cch", "dim-cchp": self.tmp / "r-dim-cchp"}
        for root in roots.values():
            root.mkdir()
            (root / "luca-core").symlink_to(self.repo / "skills" / "luca-core")
        full = self.argv(prefixes=["cchp", "cch", "dim-cchp", "dim-cch"], extra_roots=roots)
        rc, payloads, err, _ = self.run_conv(
            full, [{"serverId": "srv-test",
                    "profiles": self.profiles(prefixes=["cchp", "cch", "dim-cchp", "dim-cch"])}])
        self.assertEqual((rc, err), (0, ""), payloads)
        self.assertEqual(payloads[0], {"kind": "request", "action": "list_profiles",
                                       "serverId": "srv-test", "attempt": 1})
        result = payloads[-1]
        self.assertEqual((result["kind"], result["ok"], result["code"]),
                         ("result", True, "converged"))
        self.assertEqual(len(result["summary"]["profiles"]), 12)
        self.assertEqual(result["summary"]["attempts"], 1)
        self.assertEqual(result["summary"]["skillsRoots"],
                         ["claude", "codex", "dim-cch", "dim-cchp"])
        self.assertNotIn("你是", json.dumps(payloads, ensure_ascii=False))

    def test_stale_profiles_retry_backoff_then_converge(self):
        old_rows = self.profiles(which="old")
        new_rows = self.profiles(which="new")
        rc, payloads, err, elapsed = self.run_conv(
            self.argv(previous=self.old, backoff=0.25),
            [{"serverId": "srv-test", "profiles": old_rows},
             {"serverId": "srv-test", "profiles": new_rows}])
        self.assertEqual((rc, err), (0, ""), payloads)
        attempts = [p["attempt"] for p in payloads if p.get("kind") == "request"]
        self.assertEqual(attempts, [1, 2])
        self.assertEqual(payloads[-1]["code"], "converged")
        self.assertGreaterEqual(elapsed, 0.2)

    def test_partial_stale_converges_after_real_backoff(self):
        old_rows = self.profiles(which="old")
        new_rows = self.profiles(which="new")
        mixed = [dict(r) for r in new_rows]
        mixed[0] = dict(old_rows[0])  # 仅总控为明确旧版
        rc, payloads, err, elapsed = self.run_conv(
            self.argv(previous=self.old, backoff=0.2),
            [{"serverId": "srv-test", "profiles": mixed},
             {"serverId": "srv-test", "profiles": new_rows}])
        self.assertEqual((rc, err), (0, ""), payloads)
        result = payloads[-1]
        self.assertEqual(result["code"], "converged")
        self.assertEqual(result["summary"]["attempts"], 2)
        self.assertGreaterEqual(elapsed, 0.15)

    def test_all_stale_without_recheck_gives_up_not_converge(self):
        old_rows = self.profiles(which="old")
        # 同结果连续两次即停，不重复读取；显式旧版也不得误判配错。
        rc, payloads, err, _ = self.run_conv(
            self.argv(previous=self.old),
            [{"serverId": "srv-test", "profiles": old_rows}] * 3)
        self.assertEqual(rc, 1, payloads)
        result = payloads[-1]
        self.assertEqual(result["code"], "not_converging")
        self.assertEqual(result["detail"]["summary"]["attempts"], 2)
        self.assertEqual(result["detail"]["summary"]["state"], "all_stale")
        self.assertEqual(len(result["detail"]["summary"]["diffs"]), 3)

    def test_all_stale_at_attempt_limit_reports_all_stale(self):
        old_rows = self.profiles(which="old")
        rc, payloads, err, _ = self.run_conv(
            self.argv(previous=self.old, attempts=1),
            [{"serverId": "srv-test", "profiles": old_rows}])
        self.assertEqual(rc, 1, payloads)
        result = payloads[-1]
        self.assertEqual(result["code"], "all_stale")
        self.assertEqual(result["summary"]["attempts"], 1)
        self.assertEqual(result["summary"]["state"], "all_stale")
        self.assertEqual(len(result["summary"]["diffs"]), 3)
        diff = result["summary"]["diffs"][0]
        self.assertEqual(diff["state"], "previous")
        self.assertIn("systemPrompt", diff["fields"])
        self.assertRegex(diff["expectedSha256"]["systemPrompt"], r"^[0-9a-f]{64}$")
        self.assertRegex(diff["currentSha256"]["systemPrompt"], r"^[0-9a-f]{64}$")
        self.assertNotEqual(diff["expectedSha256"]["systemPrompt"],
                            diff["currentSha256"]["systemPrompt"])
        self.assertNotIn("你是", json.dumps(payloads, ensure_ascii=False))

    def test_unknown_content_blocks_immediately_without_echo(self):
        rows = self.profiles(prefixes=("cchp",))
        rows[0]["systemPrompt"] = "受管会话角色：总控调度。\n\nSECRET-CANARY-123"
        rc, payloads, err, _ = self.run_conv(
            self.argv(attempts=3),
            [{"serverId": "srv-test", "profiles": rows}])
        self.assertEqual(rc, 1)
        result = payloads[-1]
        self.assertEqual(result["code"], "profile_content_mismatch")
        detail = result["detail"]
        self.assertEqual((detail["state"], detail["id"]), ("mismatch", "cchp-dispatch"))
        fields = detail["fields"]
        self.assertEqual([f["field"] for f in fields], ["systemPrompt"])
        self.assertRegex(fields[0]["expectedSha256"], r"^[0-9a-f]{64}$")
        self.assertRegex(fields[0]["currentSha256"], r"^[0-9a-f]{64}$")
        self.assertNotEqual(fields[0]["expectedSha256"], fields[0]["currentSha256"])
        # 失败报告使用真实进度：已读 1 次、态为错配，不含正文。
        self.assertEqual(detail["summary"]["attempts"], 1)
        self.assertEqual(detail["summary"]["state"], "mismatch")
        self.assertNotIn("SECRET-CANARY-123", json.dumps(payloads, ensure_ascii=False) + err)
        self.assertEqual(sum(1 for p in payloads if p.get("kind") == "request"), 1)

    def test_partial_profile_and_notes_mismatch_are_blocked(self):
        rows = self.profiles(prefixes=("cchp",))[:2]
        rc, payloads, _, _ = self.run_conv(self.argv(), [{"serverId": "srv-test", "profiles": rows}])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "profile_missing")
        self.assertEqual(payloads[-1]["detail"], {"state": "missing"})
        # 漏项直接阻断，只读一次。
        self.assertEqual(sum(1 for p in payloads if p.get("kind") == "request"), 1)

        rows = self.profiles(prefixes=("cchp",))
        rows[1]["notes"] = "wrong"
        rc, payloads, _, _ = self.run_conv(self.argv(), [{"serverId": "srv-test", "profiles": rows}])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "profile_content_mismatch")

        rows = self.profiles(prefixes=("cchp",))
        rows[0]["provider"] = "SENTINEL-PROVIDER-7f3a"
        rc, payloads, err, _ = self.run_conv(self.argv(), [{"serverId": "srv-test", "profiles": rows}])
        self.assertEqual(rc, 1)
        detail = payloads[-1]["detail"]
        self.assertEqual(payloads[-1]["code"], "profile_provider_mismatch")
        self.assertEqual(detail["expected"], "codex-cchp")
        self.assertRegex(detail["expectedSha256"], r"^[0-9a-f]{64}$")
        self.assertRegex(detail["currentSha256"], r"^[0-9a-f]{64}$")
        self.assertNotIn("SENTINEL-PROVIDER-7f3a", json.dumps(payloads, ensure_ascii=False) + err)
        self.assertNotIn("current", detail)

        rows = self.profiles(prefixes=("cchp",))
        rows.append(dict(rows[0]))
        rc, payloads, _, _ = self.run_conv(self.argv(), [{"serverId": "srv-test", "profiles": rows}])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "profile_duplicate")

    def test_unknown_transient_and_unknown_fields_not_echoed(self):
        rc, payloads, err, _ = self.run_conv(
            self.argv(),
            [{"transientError": "CANARY-TRANSIENT"}])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "transient_error_unknown")
        out = json.dumps(payloads, ensure_ascii=False) + err
        self.assertNotIn("CANARY-TRANSIENT", out)

        rc, payloads, err, _ = self.run_conv(
            self.argv(),
            [{"serverId": "srv-test", "profiles": [], "extra": "CANARY"}])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "protocol_invalid")
        self.assertNotIn("CANARY", json.dumps(payloads, ensure_ascii=False) + err)

        rc, payloads, _, _ = self.run_conv(self.argv(), [{"serverId": "other", "profiles": []}])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "server_id_mismatch")

    def test_pre_sent_second_reply_is_rejected(self):
        rows = self.profiles(prefixes=("cchp",))
        both = (json.dumps({"transientError": "read_failed"}).encode() + b"\n"
                + json.dumps({"serverId": "srv-test", "profiles": rows}).encode() + b"\n")
        rc, payloads, _, _ = self.run_conv(
            self.argv(attempts=2, backoff=0.01), None, raw_chunks=[both])
        self.assertEqual(rc, 1, payloads)
        self.assertEqual(payloads[-1]["code"], "surplus_input")
        self.assertEqual([p.get("attempt") for p in payloads if p.get("kind") == "request"], [1])
        self.assertNotIn("converged", [p.get("code") for p in payloads if p.get("kind") == "result"])

    def test_missing_skill_link_and_extra_index_file_block(self):
        bare = self.tmp / "bare-root"
        bare.mkdir()
        rc, payloads, _, _ = self.run_conv(self.argv(extra_roots={"claude": bare}), [])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "skill_link_missing")
        self.assertEqual(payloads[-1]["detail"]["subject"], "claude:luca-core")
        self.assertIn("summary", payloads[-1]["detail"])

        extra = self.repo / "skills" / "luca-core" / "unlisted.txt"
        extra.write_text("x", encoding="utf-8")
        # 目标提交干净但索引未登记该技能内文件：必须阻断且不回显文件名。
        target = self.commit("extra-file")
        rc, payloads, _, _ = self.run_conv(self.argv(target=target), [])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "skill_index_mismatch")
        self.assertEqual(payloads[-1]["detail"]["subject"], "luca-core")
        self.assertNotIn("unlisted.txt", json.dumps(payloads, ensure_ascii=False))

    def test_known_transient_error_bounded_then_blocks(self):
        rows = self.profiles(prefixes=("cchp",))
        rc, payloads, _, _ = self.run_conv(
            self.argv(attempts=3),
            [{"transientError": "daemon_busy"}, {"transientError": "daemon_busy"}] * 2,
            delay=0.01)
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "not_converging")
        # 瞬时→瞬时→目标也应在不同结果时才允许继续；同结果连续两次不重复。
        rc, payloads, _, _ = self.run_conv(
            self.argv(attempts=3),
            [{"transientError": "daemon_busy"},
             {"serverId": "srv-test", "profiles": rows}])
        self.assertEqual(rc, 0, payloads)

    def test_alternating_transient_errors_exhaust_with_backoff(self):
        rc, payloads, _, elapsed = self.run_conv(
            self.argv(attempts=3, backoff=0.15),
            [{"transientError": "daemon_busy"},
             {"transientError": "read_failed"},
             {"transientError": "list_profiles_unavailable"}])
        self.assertEqual(rc, 1, payloads)
        result = payloads[-1]
        self.assertEqual(result["code"], "transient_exhausted")
        self.assertEqual(result["summary"]["attempts"], 3)
        self.assertEqual(result["summary"]["state"], "transient")
        self.assertEqual(len([p for p in payloads if p.get("kind") == "request"]), 3)
        self.assertGreaterEqual(elapsed, 0.35)

    def test_replace_refs_and_fsmonitor_disabled_during_probes(self):
        # 正控：默认 Git 会跟随 replace，并会执行 fsmonitor 钩子。
        # 外层 runner 会设 GIT_NO_REPLACE_OBJECTS=1，正控显式用不带该变量的最小环境。
        raw_env = {"PATH": "/usr/bin:/bin", "HOME": str(self.tmp),
                   "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null"}
        self.git("replace", self.new, self.old)
        plain = subprocess.run([GIT, "-C", str(self.repo), "show", f"{self.new}:prompt/DISPATCH.md"],
                               capture_output=True, check=True, env=raw_env).stdout.decode("utf-8")
        self.assertNotIn("补充", plain)
        hook = self.tmp / "fsmonitor-hook"
        marker = self.tmp / "fsmonitor-ran"
        _write(hook, "#!/bin/sh\nprintf ran >> '%s'\nexit 1\n" % marker, 0o755)
        self.git("config", "core.fsmonitor", str(hook))
        subprocess.run([GIT, "-C", str(self.repo), "status"], capture_output=True, env=raw_env)
        subprocess.run([GIT, "-C", str(self.repo), "status"], capture_output=True, env=raw_env)
        self.assertTrue(marker.exists())
        marker.unlink()

        # 检查器必须按真实目标提交读取（不跟随 replace），且不触发 fsmonitor。
        proc = subprocess.run([GIT, "-C", str(self.repo), "--no-replace-objects", "show",
                               f"{self.new}:prompt/DISPATCH.md"], check=True, capture_output=True)
        body = proc.stdout.decode("utf-8")
        self.assertIn("补充", body)
        rows = [{"id": "cchp-dispatch", "provider": "codex-cchp",
                 "systemPrompt": ROLE_PREFIX + "总控调度。\n\n" + body[:-1]},
                {"id": "cchp-implement", "provider": "codex-cchp",
                 "systemPrompt": ROLE_PREFIX + "任务执行。\n\n" + IMPLEMENT_BODY + "补充",
                 "notes": "实施描述"},
                {"id": "cchp-review", "provider": "codex-cchp",
                 "systemPrompt": ROLE_PREFIX + "独立审查。\n\n" + REVIEW_BODY + "补充",
                 "notes": "审查描述"}]
        rc, payloads, _, _ = self.run_conv(
            self.argv(), [{"serverId": "srv-test", "profiles": rows}])
        self.assertEqual(rc, 0, payloads)
        self.assertFalse(marker.exists())
        self.assertEqual(payloads[-1]["code"], "converged")

    def test_dirty_managed_content_and_wrong_target_block(self):
        (self.repo / "prompt" / "DISPATCH.md").write_text("dirty\n", encoding="utf-8")
        rc, payloads, _, _ = self.run_conv(self.argv(), [])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "managed_content_dirty")
        self.git("checkout", "--", "prompt/DISPATCH.md")
        rc, payloads, _, _ = self.run_conv(self.argv(target=self.old), [])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "checkout_not_at_target")

    def test_skill_bytes_links_and_wrong_end_block(self):
        (self.repo / "skills" / "luca-core" / "SKILL.md").write_text("tampered", encoding="utf-8")
        rc, payloads, _, _ = self.run_conv(self.argv(), [])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "managed_content_dirty")
        self.git("checkout", "--", "skills/luca-core/SKILL.md")

        # 链接指向错误目标。
        bad = self.tmp / "bad-root"
        bad.mkdir()
        (bad / "luca-core").symlink_to(self.tmp)
        rc, payloads, _, _ = self.run_conv(
            self.argv(extra_roots={"claude": bad}), [])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "skill_link_wrong_target")
        self.assertEqual(payloads[-1]["detail"]["subject"], "claude:luca-core")

        # 缺少必需根（只传 codex）、同名重复、未知根名均为参数错误。
        a = ["convergence", "--checkout", str(self.repo), "--target", self.new,
             "--server-id", "srv-test", "--skills-root", "codex=" + str(self.roots["codex"])]
        rc, payloads, _, _ = self.run_conv(a, [])
        self.assertEqual(rc, 2)
        self.assertEqual(payloads[-1]["code"], "bad_args")
        for item in ("codex=" + str(self.roots["codex"]),
                     "codex=" + str(self.roots["codex"]),
                     "claude=" + str(self.roots["claude"])):
            a += ["--skills-root", item]
        rc, payloads, _, _ = self.run_conv(a, [])
        self.assertEqual(rc, 2)
        self.assertEqual(payloads[-1]["code"], "bad_args")
        bad = ["convergence", "--checkout", str(self.repo), "--target", self.new,
               "--server-id", "srv-test",
               "--skills-root", "codex=" + str(self.roots["codex"]),
               "--skills-root", "claude=" + str(self.roots["claude"]),
               "--skills-root", "other=" + str(self.roots["claude"])]
        rc, payloads, _, _ = self.run_conv(bad, [])
        self.assertEqual(rc, 2)
        self.assertEqual(payloads[-1]["code"], "bad_args")

        # 实际根目录不存在时阻断，不进入读取。
        rc, payloads, _, _ = self.run_conv(
            self.argv(extra_roots={"claude": self.tmp / "no-such-root"}), [])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "skills_root_missing")
        self.assertEqual(payloads[-1]["detail"]["subject"], "claude")

        # 非软链目录/错误端被阻断。
        plain = self.tmp / "plain-root"
        plain.mkdir()
        (plain / "luca-core").mkdir()
        rc, payloads, _, _ = self.run_conv(self.argv(extra_roots={"claude": plain}), [])
        self.assertEqual(rc, 1)
        self.assertEqual(payloads[-1]["code"], "skill_link_not_symlink")

    def test_hard_timeout_no_input_half_line_and_overlong_line(self):
        rc, payloads, _, elapsed = self.run_conv(
            self.argv(timeout=1.0), None, raw_chunks=[], keep_open=True)
        self.assertEqual(rc, 3, payloads)
        self.assertEqual(payloads[-1]["code"], "hard_timeout")
        self.assertIn("summary", payloads[-1]["detail"])
        self.assertEqual(sum(1 for p in payloads if p.get("kind") == "request"), 1)
        self.assertFalse(self.last_forced)
        self.assertGreaterEqual(elapsed, 0.7)
        self.assertLess(elapsed, 4.0)

        # 半行不闭合且持续开管：必须按硬超时结束，不被 buffered.readline 挂住。
        rc, payloads, _, elapsed = self.run_conv(
            self.argv(timeout=1.0), None, raw_chunks=[b'{"serverId": "srv-test"'],
            keep_open=True)
        self.assertEqual(rc, 3, payloads)
        self.assertEqual(payloads[-1]["code"], "hard_timeout")
        self.assertEqual(sum(1 for p in payloads if p.get("kind") == "request"), 1)
        self.assertFalse(self.last_forced)
        self.assertGreaterEqual(elapsed, 0.7)
        self.assertLess(elapsed, 4.0)

        # 超长行（>2 MiB）且无换行：标识超长并阻断，不无限缓冲。
        rc, payloads, _, elapsed = self.run_conv(
            self.argv(timeout=2.0), None, raw_chunks=[b"x" * (2 * 1024 * 1024 + 70000)])
        self.assertEqual(rc, 1, payloads)
        self.assertEqual(payloads[-1]["code"], "response_too_large")
        self.assertLess(elapsed, 5.0)

    def test_dim_dispatch_notes_from_example_and_rejections(self):
        extra = {"dim-cchp": self.tmp / "r-dim-cchp-2"}
        extra["dim-cchp"].mkdir()
        (extra["dim-cchp"] / "luca-core").symlink_to(
            self.repo / "skills" / "luca-core")
        dim_new = self.profiles(prefixes=("dim-cchp",))
        rc, payloads, err, _ = self.run_conv(
            self.argv(prefixes=("dim-cchp",), extra_roots=extra),
            [{"serverId": "srv-test", "profiles": dim_new}])
        self.assertEqual((rc, err), (0, ""), payloads)
        self.assertEqual(payloads[-1]["code"], "converged")

        # 混合值（正文新、notes 旧）即使带 --previous 也必须拒绝。
        mixed = [dict(r) for r in dim_new]
        mixed[0]["notes"] = DISPATCH_NOTES_OLD["cchp"]
        rc, payloads, _, _ = self.run_conv(
            self.argv(prefixes=("dim-cchp",), extra_roots=extra, previous=self.old),
            [{"serverId": "srv-test", "profiles": mixed}])
        self.assertEqual(rc, 1, payloads)
        self.assertEqual(payloads[-1]["code"], "profile_content_mismatch")

        # 整条旧值（旧正文加旧 notes）：无 --previous 不得通过；有则可证旧版。
        old_full = self.profiles(which="old", prefixes=("dim-cchp",))
        old_full[0]["notes"] = DISPATCH_NOTES_OLD["cchp"]
        rc, payloads, _, _ = self.run_conv(
            self.argv(prefixes=("dim-cchp",), extra_roots=extra),
            [{"serverId": "srv-test", "profiles": old_full}])
        self.assertEqual(rc, 1, payloads)
        self.assertEqual(payloads[-1]["code"], "profile_content_mismatch")
        # 正控：完整旧 dispatch 行 + 其余两条新值，退避后新结果收敛。
        retry_rows = [dict(r) for r in dim_new]
        retry_rows[0] = dict(old_full[0])
        rc, payloads, err, _ = self.run_conv(
            self.argv(prefixes=("dim-cchp",), extra_roots=extra, previous=self.old),
            [{"serverId": "srv-test", "profiles": retry_rows},
             {"serverId": "srv-test", "profiles": dim_new}])
        self.assertEqual((rc, err), (0, ""), payloads)
        self.assertEqual(payloads[-1]["summary"]["attempts"], 2)

        # 示例缺总控 notes 或重复 ID：Dim 目标配置阻断。
        no_dispatch = [
            {"id": "cchp-implement", "notes": "实施描述"},
            {"id": "cchp-review", "notes": "审查描述"},
        ]
        self.write_managed("补充", example_profiles=no_dispatch)
        missing = self.commit("missing-dispatch")
        rc, payloads, _, _ = self.run_conv(
            self.argv(target=missing, prefixes=("dim-cchp",), extra_roots=extra), [])
        self.assertEqual(rc, 1, payloads)
        self.assertEqual(payloads[-1]["code"], "target_config_invalid")

        dup = [{"id": "cchp-dispatch", "notes": "CCHP 总控"},
               {"id": "cchp-dispatch", "notes": "CCHP 总控"},
               {"id": "cchp-implement", "notes": "实施描述"},
               {"id": "cchp-review", "notes": "审查描述"}]
        self.write_managed("补充", example_profiles=dup)
        dup_commit = self.commit("dup-dispatch")
        rc, payloads, _, _ = self.run_conv(
            self.argv(target=dup_commit, prefixes=("dim-cchp",), extra_roots=extra), [])
        self.assertEqual(rc, 1, payloads)
        self.assertEqual(payloads[-1]["code"], "target_config_invalid")

        # 非 Dim 组不扩大契约：示例缺总控条目时 cchp 仍可收敛。
        self.git("checkout", "-q", missing)
        rc, payloads, err, _ = self.run_conv(
            self.argv(target=missing, prefixes=("cchp",)),
            [{"serverId": "srv-test", "profiles": self.profiles(prefixes=("cchp",))}])
        self.assertEqual((rc, err), (0, ""), payloads)

    def test_final_recheck_exhausting_budget_blocks(self):
        # 进程内加载已核工具，仅模拟单调时钟：真实最后复核返回后预算已耗尽。
        spec = importlib.util.spec_from_file_location("c_mod", TOOL)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        rows = self.profiles(prefixes=("cchp",))
        read_fd, write_fd = os.pipe()
        sent = {"done": False}
        clock = {"now": 0.0}

        class Stdin:
            def fileno(self):
                return read_fd

        written = []

        class Stdout:
            def write(self, text):
                written.append(text)
                if '"kind": "request"' in text and not sent["done"]:
                    sent["done"] = True
                    os.write(write_fd, (json.dumps(
                        {"serverId": "srv-test", "profiles": rows}) + "\n").encode())
                return len(text)

            def flush(self):
                pass

        orig_checks = mod._c_check_roots
        calls = {"n": 0}

        def slow_final_check(checkout, skills, roots):
            orig_checks(checkout, skills, roots)
            calls["n"] += 1
            if calls["n"] == 2:
                clock["now"] = 1000.0

        opts = {"checkout": str(self.repo), "target": self.new, "server_id": "srv-test",
                "roots": dict(self.roots), "prefixes": ["cchp"], "previous": None,
                "timeout": 10.0, "attempts": 3, "backoff": 0.01}
        real_time = time
        fake_time = types.SimpleNamespace(monotonic=lambda: clock["now"],
                                          sleep=real_time.sleep)
        with mock.patch.object(mod, "_c_check_roots", slow_final_check), \
                mock.patch.object(mod, "time", fake_time), \
                mock.patch.object(mod, "sys",
                                  types.SimpleNamespace(stdin=Stdin(), stdout=Stdout())):
            rc = mod._c_run(opts)
        os.close(read_fd)
        os.close(write_fd)
        self.assertEqual(calls["n"], 2)
        self.assertEqual(rc, 3)
        self.assertIn('"code": "hard_timeout"', "".join(written))
        self.assertNotIn('"code": "converged"', "".join(written))

    def test_drift_during_wait_rejected_after_success_payload(self):
        rows = self.profiles(prefixes=("cchp",))

        def mutate_parent():
            # 在父侧构造回包期间修改受管文件，模拟等待期漂移。
            (self.repo / "prompt" / "DISPATCH.md").write_text("drift\n", encoding="utf-8")

        proc = subprocess.Popen(
            [sys.executable, "-B", str(TOOL), *self.argv()], cwd=str(self.tmp),
            env={"PATH": "/usr/bin:/bin"}, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        deadline = time.monotonic() + 8.0
        buf, rest = bytearray(), bytearray()
        try:
            line = self._pump_line(proc, buf, deadline, proc.stdout)
            self.assertIsNotNone(line)
            self.assertEqual(json.loads(line)["kind"], "request")
            mutate_parent()
            proc.stdin.write((json.dumps(
                {"serverId": "srv-test", "profiles": rows}) + "\n").encode())
            proc.stdin.close()
            streams = [proc.stdout, proc.stderr]
            while time.monotonic() < deadline:
                ready, _, _ = select.select(streams, [], [], 0.05)
                for stream in ready:
                    chunk = os.read(stream.fileno(), 65536)
                    if not chunk:
                        streams.remove(stream)
                    elif stream is proc.stdout:
                        rest.extend(chunk)
                if proc.poll() is not None and not streams:
                    break
                if proc.poll() is not None and not select.select(streams, [], [], 0)[0]:
                    break
            if proc.poll() is None:
                proc.kill()
                proc.wait()
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            for pipe in (proc.stdin, proc.stdout, proc.stderr):
                try:
                    pipe.close()
                except Exception:
                    pass
        rc = proc.returncode
        payloads = [json.loads(l) for l in (bytes(buf) + bytes(rest)).splitlines()
                    if l.strip()]
        self.assertEqual(rc, 1, payloads)
        self.assertEqual(payloads[-1]["code"], "managed_content_dirty")


if __name__ == "__main__":
    unittest.main()
