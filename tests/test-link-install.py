#!/usr/bin/env python3
"""宿主安装器离线回归：临时 HOME、真实进程、文件与软链；不访问真实登录态。
预算：升级/回退与真实进程、软链边界并入同族按需入口，不进 full；iSH 整套超过 10 秒，主验收留给 CI，裁定与实测记当次 PR。"""
import json
import importlib.util
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / "tools/link-install.py"
SPEC = importlib.util.spec_from_file_location("link_install", TOOL)
INSTALL = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(INSTALL)


class InstallTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        """一次真实 Git 基线；各例只复制模板，仍各自独立修改与清理。"""
        cls.template_temp = tempfile.TemporaryDirectory(prefix="link-install-template-")
        cls.addClassCleanup(cls.template_temp.cleanup)
        cls.template = Path(cls.template_temp.name).resolve()
        checkout = cls.template / "checkout with space"
        checkout.mkdir()
        for name in ("skills", "prompt", "subagents"):
            shutil.copytree(ROOT / name, checkout / name)
        (checkout / "tools").mkdir()
        for name in ("sync-targets.json", "link-install.py"):
            shutil.copyfile(ROOT / "tools" / name, checkout / "tools" / name)
        gitconfig = cls.template / "gitconfig"
        gitconfig.write_bytes(b"")
        env = {"HOME": str(cls.template), "PATH": os.environ["PATH"], "LC_ALL": "C.UTF-8",
               "CODEX_HOME": str(cls.template / ".codex"),
               "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": str(gitconfig)}
        for args in (("init", "-q", "-b", "main"), ("add", "."),
                     ("-c", "user.name=test", "-c", "user.email=test@local", "commit", "-qm", "fixture")):
            subprocess.run(["git", "-C", str(checkout), *args], env=env, check=True)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="link-install-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        shutil.copytree(self.template, self.root, dirs_exist_ok=True)
        self.home = self.root / "home/example"
        self.home.mkdir(parents=True)
        self.checkout = self.root / "checkout with space"
        gitconfig = self.root / "gitconfig"
        self.env = {"HOME": str(self.home), "PATH": os.environ["PATH"], "LC_ALL": "C.UTF-8",
                    "CODEX_HOME": str(self.home / ".codex"),
                    "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": str(gitconfig)}
        self.global_file = self.home / ".luno/memory/GLOBAL.md"
        self.global_file.parent.mkdir(parents=True)
        self.global_file.write_bytes(b"private global fixture\r\n\n")
        self.global_file.chmod(0o600)

    def call(self, *args):
        proc = subprocess.run([sys.executable, "-B", str(TOOL), "--checkout", str(self.checkout), *args],
                              env=self.env, capture_output=True, check=False, timeout=30)
        self.assertEqual(proc.stderr, b"", proc.stderr)
        return proc.returncode, json.loads(proc.stdout)

    def snapshot(self):
        return {str(p.relative_to(self.home)): os.readlink(p) if p.is_symlink()
                else p.read_bytes() if p.is_file() else "directory"
                for p in self.home.rglob("*")}

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.checkout), *args], env=self.env).decode().strip()

    def commit(self):
        self.git("add", ".")
        self.git("-c", "user.name=test", "-c", "user.email=test@local", "commit", "-qm", "fixture change")
        return self.git("rev-parse", "HEAD")

    def commit_if_dirty(self):
        """登记已是目标形态时不再造空提交：夹具基线必须保持可提交的确定状态。"""
        if self.git("status", "--porcelain"):
            self.commit()

    def test_plan_is_read_only_and_install_is_idempotent(self):
        before = self.snapshot()
        rc, report = self.call()
        self.assertEqual((rc, report["status"]), (0, "planned"))
        self.assertEqual(self.snapshot(), before)
        expected_head = subprocess.check_output(["git", "-C", str(self.checkout), "rev-parse", "HEAD"], env=self.env).decode().strip()
        self.assertEqual(report["head"], expected_head)
        self.assertEqual(report["trackedState"], "clean")
        self.assertEqual(self.call("--check")[0], 1)
        self.assertEqual(self.call("--apply")[0], 0)
        installed = self.snapshot()
        self.assertEqual(self.call("--apply")[0], 0)
        self.assertEqual(self.snapshot(), installed)
        self.assertEqual(self.call("--check")[0], 0)
        self.assertNotIn("private global fixture", json.dumps(report))

    def test_native_layout_and_exact_generated_contents(self):
        self.assertEqual(self.call("--apply")[0], 0)
        registry = json.loads((self.checkout / "tools/sync-targets.json").read_text())
        for obj in registry["objects"]:
            if obj["type"] != "skill":
                continue
            name = obj["id"]
            destination = f".agents/skills/{name}"
            self.assertEqual(os.readlink(self.home / destination), str(self.checkout / obj["source"]).rsplit("/", 1)[0])
        self.assertFalse((self.home / ".luno/homes").exists())
        self.assertFalse((self.home / ".codex/agents").exists())
        codex = self.home / ".codex/AGENTS.md"
        self.assertEqual(codex.read_bytes(), (self.checkout / "prompt/DISPATCH.md").read_bytes() + b"\n" + self.global_file.read_bytes())
        for artifact in (self.home / ".luno/generated").rglob("*.md"):
            self.assertEqual(stat.S_IMODE(artifact.stat().st_mode), 0o600)

    def test_global_refresh_updates_only_managed_generated_files(self):
        self.assertEqual(self.call("--apply")[0], 0)
        self.global_file.write_bytes(b"new private global\n\n")
        self.assertEqual(self.call("--check")[0], 1)
        self.assertEqual(self.call("--apply")[0], 0)
        self.assertEqual((self.home / ".codex/AGENTS.md").read_bytes(),
                         (self.checkout / "prompt/DISPATCH.md").read_bytes() + b"\nnew private global\n\n")
        self.assertEqual(self.call("--check")[0], 0)

    def test_missing_global_blocks_apply_before_any_writes(self):
        self.global_file.unlink()
        before = self.snapshot()
        rc, report = self.call("--apply")
        self.assertEqual(rc, 2)
        self.assertIn("missing_global_copy", [e["code"] for e in report["errors"]])
        self.assertEqual(self.snapshot(), before)

    def test_existing_public_file_and_wrong_link_are_conflicts(self):
        codex = self.home / ".codex"
        codex.mkdir()
        (codex / "AGENTS.md").write_bytes(b"my existing instructions")
        target = self.root / "unmanaged"
        target.write_bytes(b"leave target unchanged")
        (self.home / ".agents/skills").mkdir(parents=True)
        (self.home / ".agents/skills/luca-core").symlink_to(target)
        before = self.snapshot()
        rc, report = self.call("--apply")
        self.assertEqual(rc, 2)
        self.assertIn("path_conflict", [e["code"] for e in report["errors"]])
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(target.read_bytes(), b"leave target unchanged")

    def test_existing_unowned_artifact_is_not_overwritten(self):
        artifact = self.home / ".luno/generated/codex/AGENTS.md"
        artifact.parent.mkdir(parents=True)
        artifact.write_bytes(b"unowned previous artifact")
        before = self.snapshot()
        self.assertEqual(self.call("--apply")[0], 2)
        self.assertEqual(self.snapshot(), before)

    def test_identical_unowned_artifact_is_not_adopted(self):
        self.assertEqual(self.call("--apply")[0], 0)
        public = self.home / ".codex/AGENTS.md"
        public.unlink()
        before = self.snapshot()
        self.assertEqual(self.call("--apply")[0], 2)
        self.assertEqual(self.snapshot(), before)

    def test_retired_paseo_home_is_not_touched_or_created(self):
        role = self.home / ".luno/homes/lens-codex"
        role.mkdir(parents=True)
        role.chmod(0o755)  # 固定夹具前态，避免调用者 umask 掩掉权限位。
        self.assertEqual(stat.S_IMODE(role.stat().st_mode), 0o755)
        (role / "AGENTS.md").write_bytes(b"legacy user file")
        before = self.snapshot()
        self.assertEqual(self.call("--apply")[0], 0)
        self.assertEqual(stat.S_IMODE(role.stat().st_mode), 0o755)
        self.assertEqual((role / "AGENTS.md").read_bytes(), b"legacy user file")
        self.assertFalse((self.home / ".luno/homes/forge-codex").exists())
        # 既有其他用户拥有的旧安装目录不在当前计划内，不因退役而删除或修改。
        self.assertEqual({k:v for k,v in self.snapshot().items()
                          if k.startswith(".luno/homes/")},
                         {k:v for k,v in before.items() if k.startswith(".luno/homes/")})

    def test_codex_override_shadowing_is_reported_without_reading_or_overwriting(self):
        self.assertEqual(self.call("--apply")[0], 0)
        registry = json.loads((self.checkout / "tools/sync-targets.json").read_text())
        entries = [self.home / path.removeprefix("~/")
                   for obj in registry["objects"] for end in ("codex", "paseo")
                   for path in obj["ends"][end].get("paths", ()) if path.endswith("/AGENTS.md")]
        self.assertTrue(entries)
        for entry in entries:
            with self.subTest(home=entry.parent):
                override = entry.with_name("AGENTS.override.md")
                override.write_bytes(b"USER OVERRIDE")
                before = self.snapshot()
                for mode in ("--check", "--apply"):
                    rc, report = self.call(mode)
                    self.assertEqual(rc, 2)
                    self.assertIn({"code": "agents_override_shadowing", "path": str(override)}, report["errors"])
                    self.assertEqual(self.snapshot(), before)
                override.unlink()

    def test_global_and_skill_parent_symlinks_are_rejected_before_reads(self):
        for relative in (".luno/memory", ".codex/skills", ".codex/skills/legacy"):
            with self.subTest(parent=relative):
                path = self.home / relative
                if path.exists():
                    shutil.rmtree(path)
                path.parent.mkdir(parents=True, exist_ok=True)
                outside = self.root / ("outside-" + relative.replace("/", "-"))
                outside.mkdir()
                (outside / "GLOBAL.md").write_bytes(b"INVALID UTF8\xff")
                (outside / "SKILL.md").write_bytes(b"INVALID UTF8\xff")
                path.symlink_to(outside, target_is_directory=True)
                rc, report = self.call("--apply")
                self.assertEqual(rc, 2)
                self.assertIn("unsafe_parent", [e["code"] for e in report["errors"]])
                self.assertFalse((self.home / ".agents").exists())
                self.assertEqual(sorted(p.name for p in outside.iterdir()), ["GLOBAL.md", "SKILL.md"])
                path.unlink()
                if relative == ".luno/memory":
                    path.mkdir()
                    self.global_file.write_bytes(b"global fixture")

    def test_parent_replacement_after_plan_cannot_redirect_writes(self):
        parent = self.home / ".codex"
        parent.mkdir()
        outside = self.root / "outside"
        outside.mkdir()
        tree = INSTALL.HomeTree(self.home)
        self.addCleanup(tree.close)
        actions, errors = INSTALL.plan(self.checkout, self.home, tree)
        self.assertEqual(errors, [])
        parent.rename(self.home / "checked-codex")
        parent.symlink_to(outside, target_is_directory=True)
        with self.assertRaises(INSTALL.InstallError) as result:
            INSTALL.apply(actions, tree)
        self.assertIn(result.exception.code, ("parent_changed", "path_conflict"))
        self.assertEqual(list(outside.iterdir()), [])

    def test_preflight_and_interrupted_upgrade_recovery_preserve_login_state(self):
        registry_file = self.checkout / "tools/sync-targets.json"
        new_registry = json.loads(registry_file.read_text())
        old_registry = json.loads(registry_file.read_text())
        old_registry["objects"] = [o for o in old_registry["objects"]
                                   if not (o["type"] == "skill" and o["id"] == "luca-surge")]
        registry_file.write_text(json.dumps(old_registry))
        old = self.commit()
        self.assertEqual(self.call("--apply")[0], 0)
        baseline = self.snapshot()
        registry_file.write_text(json.dumps(new_registry))
        prompt = self.checkout / "prompt/DISPATCH.md"
        prompt.write_bytes(prompt.read_bytes() + b"\nNEW_VERSION\n")
        new = self.commit()
        self.git("checkout", "-q", old)
        rc, report = self.call("--preflight", new)
        self.assertEqual((rc, report["status"], report["targetHead"]), (0, "ready", new))
        self.assertEqual(self.snapshot(), baseline)

        # 独立进程写到新版独有暂存文件的一部分时中断，重跑和回退都须能处理。
        self.git("checkout", "-q", new)
        script = self.root / "interrupt.py"
        script.write_text('''import importlib.util, os, sys
spec = importlib.util.spec_from_file_location("installer", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
def interrupt(action, tree):
    if action["path"].name == "AGENTS.md":
        name = "." + action["path"].name + module.STAGING_SUFFIX
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600,
                     dir_fd=tree.directory(action["path"].parent))
        os.write(fd, b"INTERRUPTED_PARTIAL_CONTENT")
        os._exit(99)
    write(action, tree)
write = module.write_generated
module.write_generated = interrupt
module.main(sys.argv[2:])
''')
        proc = subprocess.run([sys.executable, "-B", str(script), str(TOOL), "--checkout", str(self.checkout),
                               "--apply", "--previous", old], env=self.env, capture_output=True, timeout=30)
        self.assertEqual(proc.returncode, 99, proc.stderr)
        self.assertTrue((self.home / ".agents/skills/luca-surge").is_symlink())
        artifact = self.home / ".luno/generated/codex/AGENTS.md"
        staging = artifact.with_name(".AGENTS.md.link-install.tmp")
        self.assertNotIn(b"NEW_VERSION", artifact.read_bytes())
        self.assertEqual(staging.read_bytes(), b"INTERRUPTED_PARTIAL_CONTENT")
        login = self.home / ".codex/auth.json"
        login.write_bytes(b"SYNTH_LOGIN")
        login.chmod(0o600)
        self.git("checkout", "-q", old)
        rc, report = self.call("--apply", "--previous", new)
        self.assertEqual((rc, report["status"]), (0, "completed"), report["errors"])
        self.assertFalse((self.home / ".luno/homes").exists())
        self.assertFalse((self.home / ".agents/skills/luca-surge").is_symlink())
        # 归属不可证的暂存残留不清理，只报告：重跑与回退都不删它。
        self.assertIn(str(staging), report["residue"])
        self.assertEqual(staging.read_bytes(), b"INTERRUPTED_PARTIAL_CONTENT")
        self.assertEqual(login.read_bytes(), b"SYNTH_LOGIN")
        self.assertEqual(self.call("--check")[0], 0)
        self.assertEqual(self.call("--apply", "--previous", new)[0], 0)
        # 同一中断状态也允许直接重跑新版完成升级。
        self.git("checkout", "-q", new)
        proc = subprocess.run([sys.executable, "-B", str(script), str(TOOL), "--checkout", str(self.checkout),
                               "--apply", "--previous", old], env=self.env, capture_output=True, timeout=30)
        self.assertEqual(proc.returncode, 99, proc.stderr)
        self.assertEqual(self.call("--apply", "--previous", old)[0], 0)
        self.assertEqual(self.call("--check")[0], 0)
        self.assertNotIn(b"INTERRUPTED_PARTIAL_CONTENT", artifact.read_bytes())
        self.assertEqual(login.read_bytes(), b"SYNTH_LOGIN")

    def test_preflight_rejects_candidate_conflict_before_git_switch(self):
        self.assertEqual(self.call("--apply")[0], 0)
        old = self.git("rev-parse", "HEAD")
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_text())
        next(o for o in registry["objects"] if o["id"] == "prompt/DISPATCH.md")["ends"]["codex"]["paths"].append("~/.codex/user.md")
        registry_file.write_text(json.dumps(registry))
        new = self.commit()
        self.git("checkout", "-q", old)
        (self.home / ".codex/user.md").write_bytes(b"UNMANAGED")
        before = self.snapshot()
        self.assertEqual(self.call("--preflight", new)[0], 2)
        self.assertEqual(self.git("rev-parse", "HEAD"), old)
        self.assertEqual(self.snapshot(), before)

    def test_parent_symlink_cannot_redirect_installer_writes(self):
        outside = self.root / "outside"
        outside.mkdir()
        (outside / "keep").write_bytes(b"untouched")
        (self.home / ".codex").symlink_to(outside)
        self.assertEqual(self.call("--apply")[0], 2)
        self.assertEqual(sorted(p.name for p in outside.iterdir()), ["keep"])

    def test_duplicate_legacy_skill_is_reported_without_modification(self):
        legacy = self.home / ".codex/skills/managed-copy"
        legacy.mkdir(parents=True)
        (legacy / "SKILL.md").write_text('---\nname: "luca-core"\ndescription: duplicate\n---\ncopy\n')
        before = self.snapshot()
        rc, report = self.call("--apply")
        self.assertEqual(rc, 2)
        self.assertIn({"code": "duplicate_skill_name", "path": str(legacy / "SKILL.md"), "name": "luca-core"}, report["errors"])
        self.assertEqual(self.snapshot(), before)

    def test_owned_artifact_symlink_is_rejected_and_secret_files_untouched(self):
        self.assertEqual(self.call("--apply")[0], 0)
        credential = self.home / ".codex/auth.json"
        credential.write_bytes(b"SYNTH_CREDENTIAL_FILE")
        artifact = self.home / ".luno/generated/codex/AGENTS.md"
        artifact.unlink()
        artifact.symlink_to(credential)
        rc, report = self.call("--apply")
        self.assertEqual(rc, 2)
        self.assertEqual(credential.read_bytes(), b"SYNTH_CREDENTIAL_FILE")
        self.assertNotIn("SYNTH_CREDENTIAL_FILE", json.dumps(report))

    def test_atomic_update_and_unowned_staging_residue_is_reported_not_deleted(self):
        self.assertEqual(self.call("--apply")[0], 0)
        artifact = self.home / ".luno/generated/codex/AGENTS.md"
        original = artifact.read_bytes()
        self.global_file.write_bytes(b"new global fixture")
        tree = INSTALL.HomeTree(self.home)
        self.addCleanup(tree.close)
        actions, errors = INSTALL.plan(self.checkout, self.home, tree)
        self.assertEqual(errors, [])
        with patch.object(INSTALL.os, "replace", side_effect=INSTALL.InstallError("interrupted", artifact)):
            with self.assertRaises(INSTALL.InstallError):
                INSTALL.apply(actions, tree)
        self.assertEqual(artifact.read_bytes(), original)
        # 中断失败时目标文件没有被替换，本次自己的暂存也不留；正常生成仍是原子的。
        self.assertEqual([p.name for p in artifact.parent.iterdir()
                          if p.name.startswith(".AGENTS.md.link-install.tmp")], [])
        # 未知归属的残留（中断或旧版固定名留下）不属于本次创建，后续运行只报告不清理。
        residue = artifact.with_name(".AGENTS.md.link-install.tmp.0123456789abcdef")
        residue.write_bytes(b"INTERRUPTED_PARTIAL_CONTENT")
        residue.chmod(0o600)
        rc, report = self.call("--apply")
        self.assertEqual(rc, 0, report["errors"])
        self.assertIn(str(residue), report["residue"])
        self.assertEqual(residue.read_bytes(), b"INTERRUPTED_PARTIAL_CONTENT")
        self.assertNotEqual(artifact.read_bytes(), original)
        # 旧版固定名上的残留同样不清退，指向秘密时也不跟随、不删除。
        legacy = artifact.with_name(".AGENTS.md.link-install.tmp")
        credential = self.home / ".codex/auth.json"
        credential.write_bytes(b"SYNTH_SECRET")
        legacy.symlink_to(credential)
        before = self.snapshot()
        rc, report = self.call("--apply")
        self.assertEqual(rc, 0, report["errors"])
        self.assertIn(str(legacy), report["residue"])
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(credential.read_bytes(), b"SYNTH_SECRET")

    def test_installer_change_stops_before_writes(self):
        # 安装器自身改变就可能改渲染路径，两个版本的 action 都由当前安装器算出，看不出差异：
        # 首版以两份 tools/link-install.py 的 blob 一致作为必要判据，不一致就在写前停止。
        self.assertEqual(self.call("--apply")[0], 0)
        baseline = self.snapshot()
        old = self.git("rev-parse", "HEAD")
        tool = self.checkout / "tools/link-install.py"
        tool.write_bytes(tool.read_bytes() + b"\n# upgraded renderer\n")
        new = self.commit()
        self.git("checkout", "-q", old)
        rc, report = self.call("--preflight", new)
        self.assertEqual((rc, report["status"]), (2, "blocked"))
        self.assertIn("installer_changed", [e["code"] for e in report["errors"]])
        self.assertEqual(self.snapshot(), baseline)
        self.git("checkout", "-q", new)
        rc, report = self.call("--apply", "--previous", old)
        self.assertEqual((rc, report["status"]), (2, "blocked"))
        self.assertIn("installer_changed", [e["code"] for e in report["errors"]])
        self.assertEqual(self.snapshot(), baseline)

    def upgrade_site(self):
        """旧版本安装器已装好的现场；目标提交换回当前工具字节。"""
        tool = self.checkout / "tools/link-install.py"
        new_bytes = tool.read_bytes()
        tool.write_bytes(new_bytes + b"\n# previous installer\n")
        old = self.commit()
        subprocess.run([sys.executable, "-B", str(tool), "--checkout", str(self.checkout),
                        "--home", str(self.home), "--apply"], env=self.env, check=True,
                       capture_output=True)
        tool.write_bytes(new_bytes)
        new = self.commit()
        self.git("checkout", "-q", old)
        return old, new

    def test_installer_upgrade_check_allows_only_identical_projection(self):
        old, new = self.upgrade_site()
        baseline = self.snapshot()
        preflight = subprocess.run(
            [sys.executable, "-B", str(self.checkout / "tools/link-install.py"),
             "--checkout", str(self.checkout), "--home", str(self.home), "--preflight", new],
            env=self.env, capture_output=True)
        report = json.loads(preflight.stdout)
        self.assertEqual((preflight.returncode, report["status"]), (2, "blocked"))
        self.assertIn("installer_changed", [e["code"] for e in report["errors"]])
        rc, report = self.call("--check-installer-upgrade", new)
        self.assertEqual((rc, report["status"], report["errors"]), (0, "match", []))
        self.assertEqual((report["previousHead"], report["targetHead"]), (old, new))
        self.assertEqual(self.snapshot(), baseline)
        rc, report = self.call("--check-installer-upgrade", new, "--ends", "paseo")
        self.assertEqual((rc, report["status"]), (2, "blocked"), report)
        self.assertEqual(report["errors"][0]["code"], "retired_paseo_end_empty_selection")
        self.assertEqual(self.snapshot(), baseline)
        self.git("checkout", "-q", new)
        self.assertEqual(self.call("--check")[0], 0)

    def test_installer_upgrade_blocks_target_only_layout_and_source_change(self):
        old, new = self.upgrade_site()
        self.git("checkout", "-q", new)
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_bytes())
        skill = next(obj for obj in registry["objects"]
                     if obj["type"] == "skill" and obj["ends"]["codex"]["present"])
        skill["ends"]["codex"] = {"present": False}
        registry_file.write_text(json.dumps(registry, ensure_ascii=False, indent=2) + "\n")
        target = self.commit()
        self.git("checkout", "-q", old)
        before = self.snapshot()
        rc, report = self.call("--check-installer-upgrade", target)
        codes = [e["code"] for e in report["errors"]]
        self.assertEqual((rc, report["status"]), (2, "blocked"))
        self.assertIn("upgrade_projection_mismatch", codes)
        self.assertIn("upgrade_sources_changed", codes)
        self.assertEqual(self.snapshot(), before)

    def test_installer_upgrade_rejects_existing_override(self):
        old, new = self.upgrade_site()
        # 旧夹具是当前工具加注释，两版都带严格 override 检查；此处只核目标模式仍拒绝。
        override = self.home / ".codex/AGENTS.override.md"
        override.write_bytes(b"USER OVERRIDE")
        before = self.snapshot()
        rc, report = self.call("--check-installer-upgrade", new)
        self.assertEqual((rc, report["status"]), (2, "blocked"))
        self.assertIn("agents_override_shadowing", [e["code"] for e in report["errors"]])
        self.assertEqual(self.snapshot(), before)

    def test_registry_source_change_stops_before_writes(self):
        # 安装器相同，但登记把对象来源改成别的技能；写前守卫直接拒绝，不给退役预览。
        self.assertEqual(self.call("--apply")[0], 0)
        baseline = self.snapshot()
        old = self.git("rev-parse", "HEAD")
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_text())
        for obj in registry["objects"]:
            if obj["id"] == "subagents/IMPLEMENT.md":
                obj["source"] = "subagents/REVIEW.md"
        registry_file.write_text(json.dumps(registry))
        new = self.commit()
        self.git("checkout", "-q", old)
        rc, report = self.call("--preflight", new)
        self.assertEqual((rc, report["status"]), (2, "blocked"))
        self.assertIn("registry_source_mismatch", [e["code"] for e in report["errors"]])
        self.assertEqual((report["retirements"], self.snapshot()), ([], baseline))
        self.git("checkout", "-q", new)
        rc, report = self.call("--apply", "--previous", old)
        self.assertEqual((rc, report["status"]), (2, "blocked"), report)
        self.assertIn("registry_source_mismatch", [e["code"] for e in report["errors"]])
        self.assertEqual((report["retirements"], self.snapshot()), ([], baseline))

    def test_compatibility_errors_still_rejects_changed_shared_link_target(self):
        other_actions = [{"kind": "link", "path": self.home / "entry", "target": self.root / "old"}]
        current_actions = [{"kind": "link", "path": self.home / "entry", "target": self.root / "new"}]
        errors = INSTALL.compatibility_errors(
            self.checkout, "HEAD", Path.read_bytes, other_actions, current_actions)
        self.assertEqual(errors, [{"code": "layout_changed", "path": str(self.home / "entry")}])

    def test_preexisting_staging_items_are_reported_and_kept(self):
        # 历史遗留的链接与生成文件暂存项只报不删，也不跟随其内容。
        self.assertEqual(self.call("--apply")[0], 0)
        generated = self.home / ".luno/generated/codex/AGENTS.md"
        link_dir = self.home / ".agents/skills"
        old_staging = generated.with_name(".AGENTS.md.link-install.tmp")
        link_staging = link_dir / ".luca-core.link-install.tmp.0123456789abcdef"
        old_staging.write_bytes(b"OLD_GENERATED_RESIDUE")
        link_staging.symlink_to(self.home / ".codex/auth.json")
        before = self.snapshot()
        rc, report = self.call("--apply")
        self.assertEqual(rc, 0, report["errors"])
        self.assertIn(str(old_staging), report["residue"])
        self.assertIn(str(link_staging), report["residue"])
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(old_staging.read_bytes(), b"OLD_GENERATED_RESIDUE")

    def test_valid_registry_all_false_retires_managed_items(self):
        # 正控：同安装器 blob 的两版，新版本把各端显式 present:false 仍属有效完整登记，
        # 预检就绪、升级按受管项精确退役，登录态不动。
        self.assertEqual(self.call("--apply")[0], 0)
        login = self.home / ".codex/auth.json"
        login.write_bytes(b"SYNTH_LOGIN")
        login.chmod(0o600)
        public = self.home / ".codex/AGENTS.md"
        generated = self.home / ".luno/generated/codex/AGENTS.md"
        old = self.git("rev-parse", "HEAD")
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_text())
        for obj in registry["objects"]:
            for end in ("codex", "paseo"):
                if end in obj["ends"]:
                    obj["ends"][end] = {"present": False}
        registry_file.write_text(json.dumps(registry))
        new = self.commit()
        self.git("checkout", "-q", old)
        rc, report = self.call("--preflight", new)
        self.assertEqual((rc, report["status"]), (0, "ready"), report)
        self.git("checkout", "-q", new)
        rc, report = self.call("--apply", "--previous", old)
        self.assertEqual((rc, report["status"]), (0, "completed"), report["errors"])
        retired = [a["path"] for a in report["retirements"]]
        self.assertIn(str(public), retired)
        self.assertIn(str(generated), retired)
        self.assertFalse(public.is_symlink())
        self.assertFalse(generated.exists())
        self.assertEqual(login.read_bytes(), b"SYNTH_LOGIN")
        self.assertEqual(self.call("--check")[0], 0)

    def test_preflight_with_partial_current_ends_has_no_retirement_preview(self):
        # 当前检出部分缺键、目标版有效且会退役一个已知入口：必须 blocked 且不给退役预览。
        self.assertEqual(self.call("--apply")[0], 0)
        baseline = self.snapshot()
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_text())
        for obj in registry["objects"]:
            if obj["id"] == "luca-core":
                obj["ends"]["codex"] = {"present": False}
        registry_file.write_text(json.dumps(registry))
        target = self.commit()
        registry = json.loads(registry_file.read_text())
        for obj in registry["objects"]:
            if obj["id"] == "prompt/DISPATCH.md":
                obj["ends"].pop("paseo", None)
        registry_file.write_text(json.dumps(registry))
        self.commit()
        rc, report = self.call("--preflight", target)
        self.assertEqual((rc, report["status"]), (2, "blocked"), report)
        self.assertIn("registry_end_missing", [e["code"] for e in report["errors"]])
        self.assertEqual((report["retirements"], self.snapshot()), ([], baseline))

    def test_registry_without_host_ends_stops_for_current_and_target(self):
        # 当前检出整版没有宿主端键时不能当作可写的宿主版本。
        self.assertEqual(self.call("--apply")[0], 0)
        baseline = self.snapshot()
        old = self.git("rev-parse", "HEAD")
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_text())
        for obj in registry["objects"]:
            for end in ("codex", "paseo"):
                obj["ends"].pop(end, None)
        registry_file.write_text(json.dumps(registry))
        new = self.commit()
        rc, report = self.call("--apply")
        self.assertEqual((rc, report["status"]), (2, "blocked"), report)
        self.assertIn("registry_without_host_ends", [e["code"] for e in report["errors"]])
        self.assertEqual((report["retirements"], self.snapshot()), ([], baseline))
        self.git("checkout", "-q", old)
        rc, report = self.call("--preflight", new)
        self.assertEqual((rc, report["status"]), (2, "blocked"), report)
        self.assertIn("registry_without_host_ends", [e["code"] for e in report["errors"]])
        # 无键的预检目标不假报只属于 --previous 历史基线的停止码
        self.assertNotIn("previous_without_host_installation", [e["code"] for e in report["errors"]])
        self.assertEqual(report["retirements"], [])
        self.assertEqual(self.snapshot(), baseline)

    def test_partial_host_end_keys_stop_without_writes(self):
        # 已登记宿主端时，任一对象缺三端键之一即停止，两方向都无写。
        self.assertEqual(self.call("--apply")[0], 0)
        baseline = self.snapshot()
        old = self.git("rev-parse", "HEAD")
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_text())
        for obj in registry["objects"]:
            if obj["id"] == "prompt/DISPATCH.md":
                obj["ends"].pop("paseo")
        registry_file.write_text(json.dumps(registry))
        new = self.commit()
        self.git("checkout", "-q", old)
        rc, report = self.call("--preflight", new)
        self.assertEqual((rc, report["status"]), (2, "blocked"), report)
        self.assertIn("registry_end_missing", [e["code"] for e in report["errors"]])
        self.assertEqual((report["retirements"], self.snapshot()), ([], baseline))
        self.git("checkout", "-q", new)
        rc, report = self.call("--apply", "--previous", old)
        self.assertEqual((rc, report["status"]), (2, "blocked"), report)
        self.assertIn("registry_end_missing", [e["code"] for e in report["errors"]])
        self.assertEqual((report["retirements"], self.snapshot()), ([], baseline))

    def test_non_boolean_present_stops_without_writes(self):
        self.assertEqual(self.call("--apply")[0], 0)
        baseline = self.snapshot()
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_text())
        for obj in registry["objects"]:
            if obj["id"] == "prompt/DISPATCH.md":
                obj["ends"]["paseo"] = {"present": "false", "kind": "link", "paths": []}
        registry_file.write_text(json.dumps(registry))
        rc, report = self.call("--apply")
        self.assertEqual((rc, report["status"]), (2, "blocked"), report)
        self.assertIn("registry_end_invalid_present", [e["code"] for e in report["errors"]])
        self.assertEqual(self.snapshot(), baseline)

    def test_created_report_covers_first_install_and_existing_state_is_preserved(self):
        login = self.home / ".codex/auth.json"
        login.parent.mkdir(parents=True, exist_ok=True)
        login.write_bytes(b"SYNTH_LOGIN")
        login.chmod(0o600)
        rc, report = self.call("--apply")
        self.assertEqual(rc, 0, report["errors"])
        created = {(a["path"], a["state"]) for a in report["created"]}
        generated = str(self.home / ".luno/generated/codex/AGENTS.md")
        self.assertIn((generated, "create"), created)
        self.assertIn((str(self.home / ".codex/AGENTS.md"), "create"), created)
        # 前态已有的文件不在 created 里，也不被改写。
        self.assertNotIn(str(login), {p for p, _ in created})
        self.assertEqual(login.read_bytes(), b"SYNTH_LOGIN")
        # 重跑没有新增项：后续不能拿空报告当「本次新增」去撤回。
        rc, report = self.call("--apply")
        self.assertEqual((rc, report["created"]), (0, []))
        # 更新只报 update，不冒充新建。
        self.global_file.write_bytes(b"new global fixture")
        rc, report = self.call("--apply")
        self.assertEqual(rc, 0, report["errors"])
        self.assertEqual([(a["path"], a["state"]) for a in report["created"]], [(generated, "update")])

    def test_single_retired_paseo_end_is_rejected_before_home_tree(self):
        missing = self.root / "missing-home"
        for mode in ((), ("--check",), ("--apply",)):
            with self.subTest(mode=mode, home="missing"):
                proc = subprocess.run(
                    [sys.executable, "-B", str(TOOL), "--checkout", str(self.checkout),
                     "--home", str(missing), "--ends", "paseo", *mode],
                    env=self.env, capture_output=True, check=False, timeout=30)
                self.assertEqual(proc.stderr, b"")
                report = json.loads(proc.stdout)
                self.assertEqual((proc.returncode, report["status"]), (2, "blocked"), report)
                self.assertEqual(report["errors"][0]["code"], "retired_paseo_end_empty_selection")
                self.assertFalse(missing.exists())
        self.assertEqual(self.call("--apply")[0], 0)
        before = self.snapshot()
        for mode in ((), ("--check",), ("--apply",)):
            with self.subTest(mode=mode, home="existing"):
                rc, report = self.call("--ends", "paseo", *mode)
                self.assertEqual((rc, report["status"]), (2, "blocked"), report)
                self.assertEqual(report["errors"][0]["code"], "retired_paseo_end_empty_selection")
                self.assertEqual((report.get("retirements", []), self.snapshot()), ([], before))

    def test_registry_source_mismatch_blocks_before_reading_source_without_retirement_preview(self):
        self.assertEqual(self.call("--apply")[0], 0)
        baseline = self.snapshot()
        good = self.git("rev-parse", "HEAD")
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_text())
        next(o for o in registry["objects"] if o["id"] == "luca-core")["source"] = "skills/luca-agent/SKILL.md"
        registry_file.write_text(json.dumps(registry))
        bad = self.commit()
        # 预检：错源必须由写前守卫拒绝，不给退役预览，切换前现场零写。
        self.git("checkout", "-q", good)
        rc, report = self.call("--preflight", bad)
        self.assertEqual((rc, report["status"]), (2, "blocked"), report)
        self.assertIn("registry_source_mismatch", [e["code"] for e in report["errors"]])
        self.assertEqual((report["retirements"], self.snapshot()), ([], baseline))
        # 当前检出直接计划/检查/应用同样零写且无退役预览。
        self.git("checkout", "-q", bad)
        for mode in ((), ("--check",), ("--apply",)):
            with self.subTest(mode=mode):
                rc, report = self.call(*mode)
                self.assertEqual((rc, report["status"]), (2, "blocked"), report)
                self.assertIn("registry_source_mismatch", [e["code"] for e in report["errors"]])
                self.assertEqual((report["retirements"], self.snapshot()), ([], baseline))
        # 守卫先于读源：源不存在也报错源而不是 profile_source_missing。
        registry = json.loads(registry_file.read_text())
        next(o for o in registry["objects"] if o["id"] == "luca-core")["source"] = "skills/missing/SKILL.md"
        registry_file.write_text(json.dumps(registry))
        self.git("add", "tools/sync-targets.json")
        self.git("-c", "user.name=test", "-c", "user.email=test@local", "commit", "-qm", "missing source")
        rc, report = self.call("--apply")
        codes = [e["code"] for e in report["errors"]]
        self.assertEqual(rc, 2)
        self.assertIn("registry_source_mismatch", codes)
        self.assertNotIn("profile_source_missing", codes)
        self.assertEqual((report["retirements"], self.snapshot()), ([], baseline))

    def test_registry_identity_end_and_reactivation_guards_block_without_retirement_preview(self):
        self.assertEqual(self.call("--apply")[0], 0)
        baseline = self.snapshot()
        good = self.git("rev-parse", "HEAD")
        registry_file = self.checkout / "tools/sync-targets.json"
        mutations = (
            ("duplicate-id", lambda objects: objects.append(dict(objects[0])), "registry_duplicate_id"),
            ("unknown-end", lambda objects: objects[0]["ends"].__setitem__("legacy", {"present": False}),
             "registry_ends_invalid"),
            ("unknown-object-key", lambda objects: objects[0].__setitem__("legacy", True),
             "registry_object_invalid"),
            ("ends-list-codex", lambda objects: objects[0].__setitem__("ends", ["codex"]),
             "registry_ends_invalid"),
            ("end-value-list-codex", lambda objects: objects[0]["ends"].__setitem__("codex", ["codex"]),
             "registry_end_invalid_present"),
            ("non-dict-object", lambda objects: objects.append(["legacy"]),
             "registry_object_invalid"),
            ("reactivated-paseo", lambda objects: objects[0]["ends"].__setitem__(
                "paseo", {"present": True, "kind": "link", "paths": ["~/.luno/homes/legacy/AGENTS.md"]}),
             "registry_paseo_slot_retired"),
        )
        for label, mutate, expected in mutations:
            with self.subTest(case=label):
                self.git("checkout", "-q", good)
                registry = json.loads(registry_file.read_text())
                mutate(registry["objects"])
                registry_file.write_text(json.dumps(registry))
                bad = self.commit()
                self.git("checkout", "-q", good)
                rc, report = self.call("--preflight", bad)
                self.assertEqual((rc, report["status"]), (2, "blocked"), report)
                self.assertIn(expected, [e["code"] for e in report["errors"]])
                self.assertEqual((report["retirements"], self.snapshot()), ([], baseline))
                self.git("checkout", "-q", bad)
                for mode in ((), ("--check",), ("--apply",)):
                    rc, report = self.call(*mode)
                    self.assertEqual((rc, report["status"]), (2, "blocked"), report)
                    self.assertIn(expected, [e["code"] for e in report["errors"]])
                    self.assertEqual((report["retirements"], self.snapshot()), ([], baseline))
        self.git("checkout", "-q", good)

    def test_previous_malformed_host_registration_blocks_without_retirement_preview(self):
        # 同安装器 blob：有效当前登记 + 旧基线畸形登记；先验结构再适用无宿主例外。
        self.assertEqual(self.call("--apply")[0], 0)
        baseline = self.snapshot()
        registry_file = self.checkout / "tools/sync-targets.json"
        good = self.git("rev-parse", "HEAD")

        def set_all_ends_list(objects):
            for obj in objects:
                obj["ends"] = ["codex"]

        def append_ends_list(objects):
            for obj in objects:
                obj["ends"].pop("codex", None)
                obj["ends"].pop("paseo", None)
            objects.append({"id": "legacy", "type": "skill", "source": "skills/legacy/SKILL.md",
                            "resources": [], "ends": ["codex"]})

        def remove_host_ends_and_append_nondict(objects):
            for obj in objects:
                obj["ends"].pop("codex", None)
                obj["ends"].pop("paseo", None)
            objects.append(["legacy"])

        def set_codex_end_list(objects):
            objects[0]["ends"]["codex"] = ["codex"]

        def set_codex_end_kind_list(objects):
            objects[0]["ends"]["codex"] = {"present": True, "kind": [],
                                           "paths": ["~/.agents/skills/luca-core"]}

        def top_level_ends_list(objects):
            for obj in objects:
                obj["ends"] = {"codex": ["codex"]}

        mutations = (
            ("old-ends-list-codex", set_all_ends_list, "registry_ends_invalid"),
            ("old-end-value-list-codex", set_codex_end_list, "registry_end_invalid_present"),
            ("old-end-kind-list-codex", set_codex_end_kind_list, "invalid_end_kind"),
            ("old-top-level-ends-list-codex", top_level_ends_list, "registry_ends_invalid"),
            ("old-object-ends-list-codex", append_ends_list, "registry_ends_invalid"),
            ("old-nondict-object", remove_host_ends_and_append_nondict,
             "registry_object_invalid"),
        )
        for label, mutate, expected in mutations:
            with self.subTest(case=label):
                self.git("checkout", "-q", good)
                registry = json.loads(registry_file.read_text())
                mutate(registry["objects"])
                registry_file.write_text(json.dumps(registry))
                bad = self.commit()
                # 当前检出保持有效登记；坏基线只经 --previous 读取，不能污染当前计划。
                self.git("checkout", "-q", good)
                before = self.snapshot()
                rc, report = self.call("--apply", "--previous", bad)
                self.assertEqual((rc, report["status"]), (2, "blocked"), report)
                self.assertIn(expected, [e["code"] for e in report["errors"]])
                self.assertNotIn("previous_without_host_installation",
                                 [e["code"] for e in report["errors"]])
                self.assertEqual((report["retirements"], self.snapshot()), ([], before))
                self.assertTrue(report["actions"])
        self.git("checkout", "-q", good)
        self.assertEqual(self.snapshot(), baseline)

    def test_previous_revision_without_host_registration_retires_nothing(self):
        installed = self.call("--apply")[0]
        self.assertEqual(installed, 0)
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_text())
        for obj in registry["objects"]:
            for end in ("codex", "paseo"):
                obj["ends"].pop(end, None)
        registry_file.write_text(json.dumps(registry))
        (self.checkout / "tools/link-install.py").unlink()  # 旧基线真实没有安装器
        old_without_host = self.commit()
        registry_file.write_text(json.dumps(json.loads((ROOT / "tools/sync-targets.json").read_text())))
        self.commit()
        before = self.snapshot()
        rc, report = self.call("--apply", "--previous", old_without_host)
        self.assertEqual((rc, report["status"], report["retirements"]), (2, "blocked", []))
        self.assertIn("previous_without_host_installation", [e["code"] for e in report["errors"]])
        self.assertEqual((report["retirements"], self.snapshot()), ([], before))
        self.assertEqual(self.call("--check")[0], 0)

    def test_successful_install_preserves_existing_login_and_settings_files(self):
        paths = (".codex/auth.json", ".codex/config.toml")
        for name in paths:
            path = self.home / name
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(b"SYNTH_EXISTING_USER_STATE")
        rc, report = self.call("--apply")
        self.assertEqual(rc, 0)
        for name in paths:
            self.assertEqual((self.home / name).read_bytes(), b"SYNTH_EXISTING_USER_STATE")
        self.assertNotIn("SYNTH_EXISTING_USER_STATE", json.dumps(report))

    def test_native_codex_only_relocates_without_changing_process_home(self):
        # 显式采用 0.170.0 CODEX_HOME/skills 兼容根；不冒充 CLI 行为实测。
        install_root = self.root / "native-install"
        memory = install_root / ".luno/memory/GLOBAL.md"
        memory.parent.mkdir(parents=True)
        memory.write_bytes(b"synthetic native global\r\n\n")
        memory.chmod(0o600)
        codex_home = install_root / "codex-home"
        options = ("--home", str(install_root), "--ends", "codex",
                   "--codex-home", str(codex_home))
        before = self.snapshot()
        rc, report = self.call(*options)
        self.assertEqual((rc, report["status"]), (0, "planned"))
        self.assertFalse((codex_home / "AGENTS.md").exists())
        self.assertFalse((codex_home / "skills").exists())
        self.assertEqual(self.call(*options, "--apply")[0], 0)
        self.assertEqual(self.call(*options, "--check")[0], 0)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(report["ends"], ["codex"])
        self.assertEqual((codex_home / "AGENTS.md").read_bytes(),
                         (self.checkout / "prompt/DISPATCH.md").read_bytes() + b"\n" + memory.read_bytes())
        registry = json.loads((self.checkout / "tools/sync-targets.json").read_text())
        for obj in registry["objects"]:
            if obj["type"] == "skill" and obj["ends"]["codex"]["present"]:
                self.assertEqual(os.readlink(codex_home / "skills" / obj["id"]),
                                 str((self.checkout / obj["source"]).parent))
        for relative in (".agents", ".codex", ".luno/homes"):
            self.assertFalse((install_root / relative).exists())
        rc, report = self.call(*options, "--apply")
        self.assertEqual((rc, report["created"]), (0, []))
        memory.write_bytes(b"updated synthetic global\n")
        self.assertEqual(self.call(*options, "--check")[0], 1)
        self.assertEqual(self.call(*options, "--apply")[0], 0)
        self.assertEqual(self.call(*options, "--check")[0], 0)
        override = codex_home / "AGENTS.override.md"
        override.write_bytes(b"synthetic override")
        rc, report = self.call(*options, "--apply")
        self.assertEqual(rc, 2)
        self.assertIn({"code": "agents_override_shadowing", "path": str(override)}, report["errors"])
        self.assertEqual(override.read_bytes(), b"synthetic override")

    def test_native_codex_layout_requires_selected_end_and_contained_root(self):
        cases = ((["--ends", "codex", "--codex-home", str(self.root / "outside")],
                  "codex_home_outside_install_root"),
                 (["--codex-home", str(self.home / "custom")], "invalid_native_codex_layout"))
        before = self.snapshot()
        for options, expected in cases:
            with self.subTest(options=options):
                rc, report = self.call(*options, "--apply")
                self.assertEqual(rc, 2)
                self.assertEqual(report["errors"][0]["code"], expected)
                self.assertEqual(self.snapshot(), before)

    def test_codex_only_does_not_touch_unselected_override_or_role_homes(self):
        role = self.home / ".luno/homes/lens-codex"
        role.mkdir(parents=True)
        (role / "AGENTS.override.md").write_bytes(b"unselected override")
        rc, report = self.call("--ends", "codex", "--apply")
        self.assertEqual(rc, 0, report["errors"])
        self.assertEqual(sorted(p.name for p in role.iterdir()), ["AGENTS.override.md"])
        self.assertFalse((self.home / ".luno/homes/forge-codex").exists())

    def test_paseo_official_example_and_install(self):
        config = json.loads((ROOT / "platforms/paseo/config.example.json").read_text())
        self.assertNotIn("listen", config["daemon"])
        self.assertEqual(config["daemon"]["tools"], {"enabled": True})
        providers = config["agents"]["providers"]
        enabled = {name: entry for name, entry in providers.items() if entry.get("enabled", True)}
        gateways = {}
        for provider_id, fragment in enabled.items():
            self.assertRegex(provider_id, r"^(codex|claude)-[a-z0-9]+(?:-[a-z0-9]+)*$")
            runtime, gateway = provider_id.split("-", 1)
            self.assertEqual(fragment["extends"], runtime)
            gateways.setdefault(gateway, set()).add(runtime)
            if runtime == "codex":
                self.assertEqual(fragment["command"], [
                    "/home/example/agent/runtime/bin/codex", "-c", 'model_provider="%s"' % gateway])
                self.assertEqual(fragment["env"], {
                    "CODEX_HOME": "/home/example/agent/codex-home",
                    "PATH": "/home/example/agent/runtime/bin:/usr/local/bin:/usr/bin:/bin",
                })
            else:
                self.assertEqual(fragment["env"], {
                    "CLAUDE_CONFIG_DIR": "/home/example/agent/claude-home",
                    "ANTHROPIC_BASE_URL": "https://" + gateway + ".example.invalid",
                    "CLAUDE_CODE_DISABLE_WORKFLOWS": "1",
                })
                self.assertEqual(fragment["disallowedTools"], ["Agent", "Task", "Workflow"])
        self.assertTrue(gateways)
        for runtimes in gateways.values():
            self.assertEqual(runtimes, {"codex", "claude"})
        codex_entries = [providers["codex-" + gateway] for gateway in gateways]
        self.assertEqual(len({entry["command"][0] for entry in codex_entries}), 1)
        self.assertEqual(len({entry["env"]["PATH"] for entry in codex_entries}), 1)
        # Claude 基座提供 CCHP 的包装脚本，claude-cch 显式指定自己的脚本。
        self.assertEqual(providers["claude"],
                         {"enabled": False, "command": ["/home/example/agent/bin/claude-cchp"]})
        self.assertNotIn("command", providers["claude-cchp"])
        self.assertEqual(providers["claude-cch"]["command"], ["/home/example/agent/bin/claude-cch"])
        for builtin in ("codex", "copilot", "opencode", "pi", "omp"):
            self.assertEqual(providers[builtin], {"enabled": False})

        profiles = config["daemon"]["agentProfiles"]
        # Match the provider and Profile ID contract documented under 派发通道.
        self.assertCountEqual([entry["id"] for entry in profiles],
                              [gateway + "-" + key for gateway in gateways
                               for key in self.PROFILE_KEYS])
        for entry in profiles:
            gateway, key = entry["id"].split("-", 1)
            self.assertIn(entry["provider"], enabled)
            self.assertEqual(entry["provider"], "codex-" + gateway)
            self.assertEqual(entry["modeId"], "full-access")
            self.assertTrue(entry["model"].strip())
            if "thinkingOptionId" in entry:
                self.assertTrue(entry["thinkingOptionId"].strip())
            if "options" in entry:
                self.assertIsInstance(entry["options"], dict)

        # 角色启动段改由受管生成入口渲染：示例不再承载私人或其他正文，也不留占位路径。
        self.assertNotIn("appendSystemPrompt", config["daemon"])
        self.assertEqual(set(config["daemon"]), {"tools", "agentProfiles"})
        self.assertNotIn("<AGENT_SYNC_CHECKOUT>", json.dumps(config))
        self.assertNotIn("paseo_role", json.dumps(config))
        self.assertNotIn("paseo_upstream", json.dumps(config))
        self.assertFalse((ROOT / "platforms/paseo/plugin").exists())
        self.assertFalse((ROOT / "platforms/paseo/codex-role-verification-v0.17.1.patch").exists())
        self.assertFalse((ROOT / "platforms/paseo/LICENSE.upstream.txt").exists())
        self.assertNotIn("/root/agent", str(config))

        self.assertEqual(self.call("--apply")[0], 0)
        registration = json.loads((self.checkout / "tools/sync-targets.json").read_text())
        for obj in registration["objects"]:
            self.assertEqual(obj["ends"]["paseo"], {"present": False})
        self.assertFalse((self.home / ".luno/homes").exists())

    def test_paseo_select_runs_real_command_on_worktree_diff(self):
        tests = self.checkout / "tests"
        tests.mkdir()
        runner = (ROOT / "tests/run-tests.sh").read_text()
        start = runner.index("CASES='\n")
        end = runner.index("\n'\n", start) + 3
        # 合成用例表登记宿主安装器和装配插件的独立消费者。
        rows = ("check-rules.py|smoke|echo smoke:ran|1\ntest-link-install.py|host|echo host:ran|0\n"
                "test-paseo-agent-setup.sh|plugin-agent-setup|echo setup:ran|0\n")
        (tests / "run-tests.sh").write_text(runner[:start] + "CASES='\n" + rows + "'\n" + runner[end:])
        shutil.copyfile(ROOT / "tests/test_paths.py", tests / "test_paths.py")
        shutil.copyfile(ROOT / "tests/plugin-deps.py", tests / "plugin-deps.py")
        # 合成插件入口只需通过工具检查，不能依赖宿主 PATH 上的 Node/npm。
        plugin_bin = self.root / "plugin-bin"
        plugin_bin.mkdir()
        for name in ("node", "npm"):
            stub = plugin_bin / name
            stub.write_text("#!/bin/sh\necho 22.20.0\n")
            stub.chmod(0o700)
        self.env["PATH"] = str(plugin_bin) + os.pathsep + self.env["PATH"]
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")
        command = json.loads((ROOT / "paseo.json").read_text())["scripts"]["select"]["command"]

        def ran():
            proc = subprocess.run(["bash", "-c", command], cwd=self.checkout, env=self.env,
                                  capture_output=True, text=True, check=False, timeout=60)
            self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
            return {name for name, marker in (("smoke", "smoke:ran"), ("host", "host:ran"),
                                              ("setup", "setup:ran"))
                    if marker in proc.stdout}

        self.assertEqual(ran(), {"smoke"})
        link = self.checkout / "tools/link-install.py"
        link.write_text(link.read_text() + "\n# worktree edit\n")
        # Profile 渲染入口由安装器测试覆盖；装配插件按其源码与测试选路。
        self.assertEqual(ran(), {"smoke", "host"})
        self.git("add", "tools/link-install.py")
        self.assertEqual(ran(), {"smoke", "host"})
        # 本地政策是 tracked-only：普通未跟踪不进入选路，新增已暂存进入；仅移动未跟踪仍不进入。
        self.git("reset", "-q", "HEAD", "tools/link-install.py")
        self.git("checkout", "--", "tools/link-install.py")
        self.assertEqual(ran(), {"smoke"})
        extra = self.checkout / "prompt/OTHER.md"
        extra.write_text("untracked\n", encoding="utf-8")
        self.assertEqual(ran(), {"smoke"})
        self.git("add", "prompt/OTHER.md")
        self.assertEqual(ran(), {"smoke", "host"})
        self.git("reset", "-q", "HEAD", "prompt/OTHER.md")
        extra.unlink()
        moved = self.checkout / "prompt/MOVE1.md"
        moved.write_text("move untracked\n", encoding="utf-8")
        moved.rename(self.checkout / "prompt/MOVE2.md")
        self.assertEqual(ran(), {"smoke"})


    PASEO_SOURCE = ("--ends", "codex", "--codex-global-source", "paseo-append-system-prompt")

    def test_explicit_paseo_source_and_default_include_expected_global_boundary(self):
        # 默认 Codex = 总控原文 + 单 LF + 本机私人输入；显式外置不读私人输入。
        self.assertEqual(self.call("--apply")[0], 0)
        dispatch = (self.checkout / "prompt/DISPATCH.md").read_bytes()
        self.assertEqual((self.home / ".codex/AGENTS.md").read_bytes(),
                         dispatch + b"\n" + self.global_file.read_bytes())
        self.assertEqual(self.call(*self.PASEO_SOURCE, "--check")[0], 1)
        self.assertEqual(self.call(*self.PASEO_SOURCE, "--apply")[0], 0)
        generated = (self.home / ".codex/AGENTS.md").read_bytes()
        self.assertEqual(generated, dispatch)
        self.assertNotIn(b"private global fixture", generated)
        self.assertEqual(self.call(*self.PASEO_SOURCE, "--check")[0], 0)

    def test_dispatch_anchor_blocks_on_missing_or_duplicated_anchor(self):
        prompt = self.checkout / "prompt/DISPATCH.md"
        original = prompt.read_bytes()
        cases = (("replaced", lambda raw: raw.replace("你是总控调度，".encode("utf-8"), "你是助手，".encode("utf-8"))),
                 ("duplicated", lambda raw: raw + "\n你是总控调度，第二处\n".encode("utf-8")))
        for label, mutate in cases:
            with self.subTest(case=label):
                prompt.write_bytes(mutate(original))
                before = self.snapshot()
                for mode in ((), ("--apply",)):
                    rc, report = self.call(*self.PASEO_SOURCE, *mode)
                    self.assertEqual(rc, 2)
                    self.assertIn("role_startup_anchor", [e["code"] for e in report["errors"]])
                    self.assertEqual(self.snapshot(), before)
        prompt.write_bytes(original)

    def test_installer_upgrade_with_explicit_source_stays_match(self):
        # 旧→A：安装器自变、登记未变；显式来源现场用旧工具自己的 check 与 A 投影一致，全程不写。
        self.commit_if_dirty()
        tool = self.checkout / "tools/link-install.py"
        new_bytes = tool.read_bytes()
        tool.write_bytes(new_bytes + b"\n# previous installer\n")
        old = self.commit()
        self.assertEqual(self.call(*self.PASEO_SOURCE, "--apply")[0], 0)
        baseline = self.snapshot()
        tool.write_bytes(new_bytes)
        new = self.commit()
        self.git("checkout", "-q", old)
        rc, report = self.call(*self.PASEO_SOURCE, "--check-installer-upgrade", new)
        self.assertEqual((rc, report["status"], report["errors"]), (0, "match", []))
        self.assertNotEqual(report["previousInstallerBlob"], report["targetInstallerBlob"])
        self.assertEqual(self.snapshot(), baseline)
        self.git("checkout", "-q", new)
        self.assertEqual(self.call(*self.PASEO_SOURCE, "--check")[0], 0)

    PROFILE_KEYS = ("dispatch", "implement", "review")

    def expected_dispatch_body(self):
        """当前三角色入口直接以总控调度未裁边原文作为启动正文。"""
        return (self.checkout / "prompt/DISPATCH.md").read_bytes()

    def test_retired_plugin_startup_renderer_is_unavailable(self):
        proc = subprocess.run(
            [sys.executable, "-B", str(TOOL), "--checkout", str(self.checkout),
             "--render-paseo-startup-artifact"],
            env=self.env, capture_output=True, check=False, timeout=30)
        self.assertEqual(proc.returncode, 2)
        self.assertEqual(proc.stdout, b"")
        self.assertIn(b"unrecognized arguments: --render-paseo-startup-artifact", proc.stderr)

    LF_RULE = r"（本版仅总控 Profile (?:去掉|移除)(?:一个|单个)(?:末尾|尾) LF）"

    def test_profile_tail_lf_rule(self):
        for verb in ("去掉一个尾", "移除单个末尾"):
            self.assertRegex(f"（本版仅总控 Profile {verb} LF）", self.LF_RULE)
        for verb in ("保留一个末尾", "去掉两个末尾", "不去掉一个尾"):
            self.assertNotRegex(f"（本版仅总控 Profile {verb} LF）", self.LF_RULE)

    def test_profile_role_bodies_use_shared_three_role_contract(self):
        """三角色正文的 Profile / 正式 SDK 原文 / 停止条件契约，且无旧六角色启动痕迹。"""
        for role, name, rel in INSTALL.PASEO_ROLE_SPECS:
            with self.subTest(role=role):
                body = (self.checkout / rel).read_text(encoding="utf-8")
                # SOUL 强制补一个 LF，Paseo 字段无尾 LF。严查源文，不裁边后比较。
                self.assertEqual(body, body.strip() + ("\n" if role == "dispatch" else ""))
                self.assertFalse(body.startswith("受管会话角色："))
                self.assertIn("受管会话角色：<四字角色名>。", body)
                self.assertIn("两个 LF", body)
                self.assertIn("完整受管正文", body)
                self.assertRegex(body, self.LF_RULE)
                self.assertIn("正式 SDK", body)
                self.assertIn("逐字匹配", body)
                self.assertIn("缺失、不明、冲突或错配就停依赖任务", body)
                self.assertIn("职责只适用一次", body)
                self.assertIn("先完整加载 `luca-core`", body)
                self.assertNotIn("你是 LUNO，", body)
                self.assertNotIn("旧 LUNO", body)
                self.assertNotIn("LENS/FORGE", body)

    def test_profile_role_body_renders_in_both_renderers(self):
        # 两种渲染器都只输出总控调度原文，不再拼接角色启动段或裁边。
        self.enable_claude()
        expected = self.expected_dispatch_body()
        self.assertEqual(self.call(*self.PASEO_SOURCE, "--apply")[0], 0)
        self.assertEqual((self.home / ".codex/AGENTS.md").read_bytes(), expected)
        self.assertEqual(self.call(*self.claude_options(), "--apply")[0], 0)
        self.assertEqual((self.home / "claude-home/CLAUDE.md").read_bytes(), expected)
        self.assertNotIn(b"private global fixture", expected)
        self.assertEqual(self.call(*self.PASEO_SOURCE, "--check")[0], 0)
        self.assertEqual(self.call(*self.claude_options(), "--check")[0], 0)

    def render_values(self, gateways=("cchp", "cch")):
        return INSTALL.profile_prompt_values(self.checkout, list(gateways))

    def test_profile_prompt_values_cover_six_ids_with_declaration_and_body(self):
        before = self.snapshot()
        rc, values = self.call("--render-paseo-profile-prompts", "cchp", "cch")
        self.assertEqual(rc, 0)
        self.assertEqual(self.snapshot(), before)
        specs = (
            ("dispatch", "总控调度", "prompt/DISPATCH.md"),
            ("implement", "任务执行", "subagents/IMPLEMENT.md"),
            ("review", "独立审查", "subagents/REVIEW.md"),
        )
        self.assertEqual(set(values), {f"{gateway}-{key}" for gateway in ("cchp", "cch") for key, _, _ in specs})
        for gateway in ("cchp", "cch"):
            for key, name, rel in specs:
                declaration = f"受管会话角色：{name}。\n\n".encode("utf-8")
                self.assertEqual(values[f"{gateway}-{key}"].encode("utf-8"),
                                 declaration + (self.checkout / rel).read_bytes())

    def test_minis_and_paseo_render_the_same_role_bodies(self):
        before = self.snapshot()
        rc, minis = self.call("--render-minis-role-prompts")
        self.assertEqual(rc, 0)
        rc, paseo = self.call("--render-paseo-profile-prompts", "cch")
        self.assertEqual(rc, 0)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(set(minis), {"dispatch", "implement", "review"})
        for role, name, source in INSTALL.PASEO_ROLE_SPECS:
            body = (self.checkout / source).read_bytes()
            self.assertEqual(minis[role], {"name": name, "body": body.decode("utf-8")})
            self.assertEqual(paseo[f"cch-{role}"].split("\n\n", 1)[1].encode("utf-8"), body)
            self.assertIn("Minis".encode("utf-8"), body)

    def test_profile_prompt_values_preserve_source_whitespace_and_line_endings(self):
        role = self.checkout / "subagents/REVIEW.md"
        original = role.read_bytes()
        raw = b"\n\t\r\n" + original + b"\r\n\n "
        role.write_bytes(raw)
        values = self.render_values(("cchp",))
        self.assertEqual(values["cchp-review"].encode("utf-8"),
                         "受管会话角色：独立审查。\n\n".encode("utf-8") + raw)
        self.assertEqual(role.read_bytes(), raw)
        role.write_bytes(b"   \n\n")
        with self.assertRaises(INSTALL.InstallError) as caught:
            self.render_values(("cchp",))
        self.assertEqual(caught.exception.code, "profile_prompt_empty")
        role.write_bytes(original)

    def test_profile_prompt_values_reject_unknown_gateway_missing_source_and_bad_anchor(self):
        for gateway in ("CCHP", "cch--p", "", "cchp x"):
            with self.subTest(gateway=gateway):
                with self.assertRaises(INSTALL.InstallError) as caught:
                    self.render_values((gateway,))
                self.assertEqual(caught.exception.code, "profile_gateway_invalid")
        review = self.checkout / "subagents/REVIEW.md"
        original = review.read_bytes()
        review.write_bytes(original + "\n你是独立审查，第二处\n".encode("utf-8"))
        with self.assertRaises(INSTALL.InstallError) as caught:
            self.render_values(("cchp",))
        self.assertEqual(caught.exception.code, "role_startup_anchor")
        # 专业角色正文换错角色锚点：渲染入口按预期角色阻断，不把错配正文交付 Profile。
        review.write_bytes(original.replace("你是独立审查，".encode("utf-8"), "你是任务执行，".encode("utf-8"), 1))
        with self.assertRaises(INSTALL.InstallError) as caught:
            self.render_values(("cchp",))
        self.assertEqual(caught.exception.code, "role_startup_anchor")
        review.write_bytes(original)
        dispatch = self.checkout / "prompt/DISPATCH.md"
        old = dispatch.read_bytes()
        dispatch.unlink()
        with self.assertRaises(INSTALL.InstallError) as caught:
            self.render_values(("cchp",))
        self.assertEqual(caught.exception.code, "profile_source_missing")
        dispatch.write_bytes(old)

    def test_example_profiles_match_role_bodies_and_descriptions(self):
        # 原文渲染无损，Paseo 总控字段仅剥离 SOUL 所需的单个 LF。
        example = json.loads((ROOT / "platforms/paseo/config.example.json").read_text())
        profiles = {p["id"]: p for p in example["daemon"]["agentProfiles"]}
        self.assertEqual(sorted(profiles), sorted(g + "-" + k for g in ("cchp", "cch") for k in self.PROFILE_KEYS))
        for gateway in ("cchp", "cch"):
            rendered = INSTALL.profile_prompt_values(self.checkout, [gateway])
            for key in self.PROFILE_KEYS:
                profile = profiles[gateway + "-" + key]
                expected = rendered[gateway + "-" + key]
                self.assertEqual(profile["systemPrompt"] + ("\n" if key == "dispatch" else ""), expected)
                self.assertEqual(profile["systemPrompt"], profile["systemPrompt"].strip())
        for p in profiles.values():
            gateway = p["id"].split("-", 1)[0]
            self.assertEqual(p["provider"], "codex-" + gateway)
            self.assertEqual(p["modeId"], "full-access")
        registry = json.loads((ROOT / "tools/sync-targets.json").read_text())
        descriptions = {obj["id"]: obj["description"] for obj in registry["objects"]
                        if "description" in obj}
        self.assertEqual(set(descriptions), {f"subagents/{k.upper()}.md"
                                            for k in self.PROFILE_KEYS if k != "dispatch"})
        for source, description in descriptions.items():
            self.assertTrue(description.strip())
            for gateway in ("cchp", "cch"):
                self.assertEqual(profiles[gateway + "-" + Path(source).stem.lower()]["notes"],
                                 description)
        display_names = dict(zip(self.PROFILE_KEYS,
                                 ("总控调度", "任务执行", "独立审查"),
                                 strict=True))
        for gateway in ("cchp", "cch"):
            for key, name in display_names.items():
                self.assertEqual(profiles[f"{gateway}-{key}"]["name"], f"{name} · {gateway.upper()}")

    def enable_claude(self, present=True):
        """夹具登记补 claude 端：prompt 用 claude-main 生成，skill 直接软链。"""
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_text())
        for obj in registry["objects"]:
            if obj["id"] == "prompt/DISPATCH.md":
                obj["ends"]["claude"] = {"present": present, "kind": "generated",
                                         "paths": ["~/.claude/CLAUDE.md"], "renderer": "claude-main"}
            elif obj["type"] == "skill" and obj["ends"]["codex"]["present"]:
                obj["ends"]["claude"] = {"present": present, "kind": "link",
                                         "paths": ["~/.claude/skills/" + obj["id"]]}
            else:
                obj["ends"]["claude"] = {"present": False}
        registry_file.write_text(json.dumps(registry, ensure_ascii=False, indent=2) + "\n")

    def claude_options(self):
        return ("--home", str(self.home), "--ends", "claude", "--claude-home", str(self.home / "claude-home"))

    def test_claude_end_installs_claude_md_and_skills_only_in_explicit_layout(self):
        self.enable_claude()
        options = self.claude_options()
        claude_home = self.home / "claude-home"
        # 默认全端不处理 claude：既不创建目录，也不要求 --claude-home。
        self.assertEqual(self.call("--apply")[0], 0)
        self.assertFalse(claude_home.exists())
        self.assertFalse((self.home / ".claude").exists())
        before = self.snapshot()
        rc, report = self.call(*options)
        self.assertEqual((rc, report["status"], report["claudeHome"]), (0, "planned", str(claude_home)))
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.call(*options, "--check")[0], 1)
        rc, report = self.call(*options, "--apply")
        self.assertEqual((rc, report["status"]), (0, "completed"))
        self.assertEqual(self.call(*options, "--check")[0], 0)
        self.assertEqual((claude_home / "CLAUDE.md").read_bytes(), self.expected_dispatch_body())
        self.assertEqual(os.readlink(claude_home / "CLAUDE.md"),
                         str(self.home / ".luno/generated/claude/CLAUDE.md"))
        self.assertNotIn(b"private global fixture", (claude_home / "CLAUDE.md").read_bytes())
        registry = json.loads((self.checkout / "tools/sync-targets.json").read_text())
        for obj in registry["objects"]:
            if obj["type"] == "skill" and obj["ends"]["claude"]["present"]:
                self.assertEqual(os.readlink(claude_home / "skills" / obj["id"]),
                                 str((self.checkout / obj["source"]).parent))
        rc, report = self.call(*options, "--apply")
        self.assertEqual((rc, report["created"]), (0, []))

    def test_claude_end_with_real_registry_links_every_present_skill(self):
        # 不经夹具改写：当前仓库登记里 prompt 与全部 codex 在位技能都有 claude 入口，子代理没有。
        options = self.claude_options()
        self.assertEqual(self.call(*options, "--apply")[0], 0)
        self.assertEqual(self.call(*options, "--check")[0], 0)
        registry = json.loads((self.checkout / "tools/sync-targets.json").read_text())
        claude_home = self.home / "claude-home"
        linked = sorted(p.name for p in (claude_home / "skills").iterdir())
        expected = sorted(o["id"] for o in registry["objects"]
                          if o["type"] == "skill" and o["ends"]["claude"]["present"])
        self.assertEqual(linked, expected)
        self.assertTrue(expected)
        # claude 端固定生成完整形态启动段，与 codex 显式来源模式同字节。
        self.assertEqual((claude_home / "CLAUDE.md").read_bytes(), self.expected_dispatch_body())
        self.assertEqual(sorted(p.name for p in claude_home.iterdir()), ["CLAUDE.md", "skills"])

    def test_claude_end_without_registry_key_is_absent_not_an_error(self):
        # 旧登记没有 claude 键：显式选择该端只得到空计划，也不影响默认全端的严格校验。
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_text())
        for obj in registry["objects"]:
            obj["ends"].pop("claude", None)
        registry_file.write_text(json.dumps(registry, ensure_ascii=False, indent=2) + "\n")
        before = self.snapshot()
        rc, report = self.call(*self.claude_options(), "--apply")
        self.assertEqual((rc, report["status"], report["actions"]), (0, "completed", []))
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.call("--check")[0], 1)

    def test_claude_layout_requires_selected_end_and_contained_root(self):
        self.enable_claude()
        inside = str(self.home / "claude-home")
        cases = ((["--ends", "claude"], "invalid_claude_layout"),
                 (["--claude-home", inside], "invalid_claude_layout"),
                 (["--ends", "claude", "codex", "--claude-home", inside], "invalid_claude_layout"),
                 (["--ends", "claude", "--claude-home", "relative"], "invalid_claude_layout"),
                 (["--ends", "claude", "--claude-home", str(self.home)], "invalid_claude_layout"),
                 (["--ends", "claude", "--claude-home", str(self.root / "outside")],
                  "claude_home_outside_install_root"),
                 (["--ends", "claude", "--claude-home", str(self.home / ".luno")],
                  "claude_home_overlaps_managed_area"),
                 (["--ends", "claude", "--claude-home", str(self.home / ".luno/generated/claude")],
                  "claude_home_overlaps_managed_area"),
                 (["--ends", "claude", "--claude-home", inside, "--codex-global-source",
                   "paseo-append-system-prompt"], "codex_global_source_requires_codex_only"))
        before = self.snapshot()
        for options, expected in cases:
            with self.subTest(options=options):
                rc, report = self.call("--home", str(self.home), *options, "--apply")
                self.assertEqual(rc, 2)
                self.assertEqual(report["errors"][0]["code"], expected)
                self.assertEqual(self.snapshot(), before)

    def test_claude_conflicts_stop_without_overwriting(self):
        self.enable_claude()
        options = self.claude_options()
        claude_home = self.home / "claude-home"
        claude_home.mkdir()
        (claude_home / "CLAUDE.md").write_bytes(b"user instructions")
        before = self.snapshot()
        rc, report = self.call(*options, "--apply")
        self.assertEqual(rc, 2)
        self.assertIn({"code": "path_conflict", "path": str(claude_home / "CLAUDE.md")}, report["errors"])
        self.assertEqual(self.snapshot(), before)
        self.assertEqual((claude_home / "CLAUDE.md").read_bytes(), b"user instructions")

    def test_claude_renderer_and_end_must_match(self):
        self.enable_claude()
        registry_file = self.checkout / "tools/sync-targets.json"
        registry = json.loads(registry_file.read_text())
        prompt = next(obj for obj in registry["objects"] if obj["type"] == "prompt")
        prompt["ends"]["claude"]["renderer"] = "codex-main"
        registry_file.write_text(json.dumps(registry, ensure_ascii=False, indent=2) + "\n")
        before = self.snapshot()
        rc, report = self.call(*self.claude_options(), "--apply")
        self.assertEqual(rc, 2)
        self.assertIn("registry_renderer_end_mismatch", [e["code"] for e in report["errors"]])
        self.assertEqual(self.snapshot(), before)


    def test_fixture_copies_only_installer_inputs(self):
        # 共用夹具不复制整个 tools/，避免两个插件的 node_modules 进入临时候选。
        self.assertEqual(sorted(p.name for p in (self.checkout / "tools").iterdir()),
                         ["link-install.py", "sync-targets.json"])
        self.assertFalse((self.checkout / "tools/paseo-agent-setup/node_modules").exists())
        self.assertFalse((self.checkout / "tools/paseo-tools/node_modules").exists())


if __name__ == "__main__":
    unittest.main()
