"""Paseo 环境预检：离线真实入口回归；opt-in case，不进 full。

覆盖实际 Git 根与非 Git cwd、最小 PATH、显式工具路径、字面通配不展开，
以及三种 shebang（env 单命令、GNU/Linux 下实际 127 的 env 多参数、env -S），
并确认 --tool-path 不改变 shebang 的 PATH 查找且不执行被检查脚本。
"""
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest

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


if __name__ == "__main__":
    unittest.main()
