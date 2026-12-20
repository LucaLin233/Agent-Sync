"""归档备份预检工具：离线合成夹具；opt-in case，不进 full。

覆盖按内容魔数识别、正常 GNU tar 的 . 根目录/父目录/./ 相对文件、
常规文件尾 / 或末段 . 与清单祖先树拒绝且不回显成员名，
以及截断 gzip、缺终止块、拼接和原有成员/清单校验回归。
"""
import gzip
import hashlib
import io
import json
import pathlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
TOOL = HERE.parent / "tools" / "check-backup-archive.py"
COUNT_KEYS = (
    "archive_members", "manifest_entries", "missing", "extra",
    "mismatched", "duplicates", "bad_types", "invalid",
)
MIN_ENV = {
    "PATH": "/usr/bin:/bin",
    "LANG": "C.UTF-8",
    "LC_ALL": "C.UTF-8",
    "TZ": "UTC",
    "PYTHONIOENCODING": "utf-8",
    "PYTHONDONTWRITEBYTECODE": "1",
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def make_tar(members, fmt=tarfile.GNU_FORMAT):
    """按 (name, kind, data) 生成 tar；返回去掉 Python 尾部填充的精确成员区。"""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=fmt) as tf:
        for name, kind, data in members:
            info = tarfile.TarInfo(name)
            if kind == "file":
                info.type = tarfile.REGTYPE
                info.size = len(data)
                info.mode = 0o644
                tf.addfile(info, io.BytesIO(data))
            elif kind == "dir":
                info.type = tarfile.DIRTYPE
                info.mode = 0o755
                tf.addfile(info)
            elif kind == "sym":
                info.type = tarfile.SYMTYPE
                info.linkname = data
                info.mode = 0o777
                tf.addfile(info)
            else:
                raise ValueError(kind)
    raw = buf.getvalue()
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as tf:
        for _ in tf:
            pass
        end = tf.offset
    return raw[:end]


def valid_tar(members, fmt=tarfile.GNU_FORMAT):
    return make_tar(members, fmt) + b"\0" * 1024


def gz(data):
    return gzip.compress(data, mtime=0)


class BackupArchiveTest(unittest.TestCase):
    def setUp(self):
        self.tmp = pathlib.Path(tempfile.mkdtemp(prefix="backup-archive-test-"))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def invoke(self, archive_path, manifest_path):
        proc = subprocess.run(
            [sys.executable, "-B", str(TOOL),
             "--archive", str(archive_path), "--manifest", str(manifest_path)],
            env=MIN_ENV, capture_output=True, text=True, timeout=10,
        )
        self.assertEqual(proc.stderr, "")
        self.assertEqual(len(proc.stdout.splitlines()), 1, proc.stdout)
        payload = json.loads(proc.stdout)
        self.assertEqual(set(payload), {"status", *COUNT_KEYS})
        return proc.returncode, payload, proc.stdout

    def run_tool(self, archive_bytes, manifest, archive_name="archive.tar"):
        archive = self.tmp / archive_name
        manifest_path = self.tmp / "manifest.json"
        archive.write_bytes(archive_bytes)
        if isinstance(manifest, (bytes, bytearray)):
            manifest_path.write_bytes(manifest)
        else:
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        return self.invoke(archive, manifest_path)

    def assert_fail(self, archive_bytes, manifest, *, archive_name="archive.tar",
                    invalid=None, manifest_entries=None, archive_members=None):
        rc, payload, out = self.run_tool(archive_bytes, manifest, archive_name)
        self.assertEqual((rc, payload["status"]), (1, "fail"))
        if invalid is not None:
            self.assertEqual(payload["invalid"], invalid)
        if manifest_entries is not None:
            self.assertEqual(payload["manifest_entries"], manifest_entries)
        if archive_members is not None:
            self.assertEqual(payload["archive_members"], archive_members)
        return payload, out

    def test_regular_file_trailing_slash_or_dot_rejected_without_leaking_name(self):
        data = b"secret-payload"
        for suffix in ("/", "/."):
            member = "secret-member" + suffix
            raw = valid_tar([(member, "file", data)])
            for archive_bytes, name in ((raw, "archive.tar"), (gz(raw), "archive.tar.gz")):
                payload, out = self.assert_fail(
                    archive_bytes, {"secret-member": digest(data)},
                    archive_name=name, invalid=1, manifest_entries=1, archive_members=1,
                )
                self.assertNotIn("secret-member", out)
                self.assertEqual(payload["missing"], 1)

    def test_manifest_regular_path_trailing_slash_or_dot_rejected(self):
        data = b"payload"
        raw = valid_tar([("a", "file", data)])
        for key in ("secret-manifest/", "secret-manifest/."):
            for archive_bytes, name in ((raw, "archive.tar"), (gz(raw), "archive.tar.gz")):
                payload, out = self.assert_fail(
                    archive_bytes, {key: digest(data)},
                    archive_name=name, invalid=1, manifest_entries=0, archive_members=0,
                )
                self.assertNotIn("secret-manifest", out)
                self.assertEqual(payload["status"], "fail")

    def test_manifest_file_ancestor_tree_rejected_at_load(self):
        raw = valid_tar([("a", "file", b"payload")])
        manifests = (
            {"secret-ancestor": digest(b"x"), "secret-ancestor/child": digest(b"y")},
            {"secret-mid/child": digest(b"x"), "secret-mid/child/grand": digest(b"y")},
        )
        for manifest in manifests:
            for archive_bytes, name in ((raw, "archive.tar"), (gz(raw), "archive.tar.gz")):
                payload, out = self.assert_fail(
                    archive_bytes, manifest,
                    archive_name=name, invalid=1, manifest_entries=0, archive_members=0,
                )
                self.assertNotIn("secret-ancestor", out)
                self.assertNotIn("secret-mid", out)
                self.assertEqual(payload["missing"], 0)

    def test_normal_gnu_style_root_parent_and_relative_file_pass(self):
        a, b = b"aa", b"bb"
        raw = valid_tar([
            (".", "dir", None),
            ("sub/", "dir", None),
            ("./a", "file", a),
            ("sub/b", "file", b),
        ])
        manifest = {"a": digest(a), "sub/b": digest(b)}
        for archive_bytes, name in ((raw, "archive.tar"), (gz(raw), "archive.tar.gz")):
            rc, payload, _ = self.run_tool(archive_bytes, manifest, name)
            self.assertEqual((rc, payload["status"]), (0, "ok"))
            self.assertEqual(payload["archive_members"], 4)
            self.assertEqual(payload["manifest_entries"], 2)
            self.assertTrue(all(payload[key] == 0 for key in COUNT_KEYS
                                if key not in ("archive_members", "manifest_entries")))

    def test_pax_original_path_gate_and_legal_pax_positive(self):
        data = b"secret-pax-payload"
        long_name = "pax-" + "a" * 120 + "-secret/"
        nonascii_name = "pax-é-秘密-secret/"
        for label, original in (("non-ascii", nonascii_name), ("long", long_name)):
            raw = valid_tar([(original, "file", data)], fmt=tarfile.PAX_FORMAT)
            for archive_bytes, name in ((raw, "archive.tar"), (gz(raw), "archive.tar.gz")):
                payload, out = self.assert_fail(
                    archive_bytes, {original.rstrip("/"): digest(data)},
                    archive_name=name, invalid=1, manifest_entries=1, archive_members=1,
                )
                self.assertNotIn("secret", out)
                self.assertEqual(payload["missing"], 1)

        legal = "pax-é-秘密.txt"
        long_legal = "pax-" + "a" * 120 + "-legal.txt"
        raw = valid_tar([(legal, "file", data), (long_legal, "file", data)],
                        fmt=tarfile.PAX_FORMAT)
        manifest = {legal: digest(data), long_legal: digest(data)}
        for archive_bytes, name in ((raw, "archive.tar"), (gz(raw), "archive.tar.gz")):
            rc, payload, _ = self.run_tool(archive_bytes, manifest, name)
            self.assertEqual((rc, payload["status"]), (0, "ok"))
            self.assertEqual((payload["archive_members"], payload["manifest_entries"]), (2, 2))
            self.assertTrue(all(payload[key] == 0 for key in COUNT_KEYS
                                if key not in ("archive_members", "manifest_entries")))

    def test_magic_detection_ignores_filename_suffix(self):
        data = b"magic"
        raw = valid_tar([("a", "file", data)])
        manifest = {"a": digest(data)}
        for archive_bytes, name in ((raw, "backup.tar.gz"), (gz(raw), "backup.tar")):
            rc, payload, _ = self.run_tool(archive_bytes, manifest, name)
            self.assertEqual((rc, payload["status"]), (0, "ok"))

    def test_tar_termination_gzip_eof_truncation_and_concatenation(self):
        data = b"payload"
        members = [("a", "file", data)]
        body = make_tar(members)
        good = body + b"\0" * 1024
        manifest = {"a": digest(data)}
        rc, payload, _ = self.run_tool(good, manifest)
        self.assertEqual((rc, payload["status"]), (0, "ok"))

        failures = [
            ("missing both zero blocks", body, "archive.tar"),
            ("one zero block", body + b"\0" * 512, "archive.tar"),
            ("nonzero trailing after terminator", good + b"X", "archive.tar"),
            ("concatenated tar", good + good, "archive.tar"),
        ]
        packed = gz(good)
        failures += [
            ("gzip truncated trailer", packed[:-1], "archive.tar.gz"),
            ("gzip truncated crc", packed[:-4], "archive.tar.gz"),
            ("gzip truncated payload", packed[:len(packed) // 2], "archive.tar.gz"),
            ("concatenated gzip", packed + packed, "archive.tar.gz"),
            ("gzip trailing garbage", packed + b"X", "archive.tar.gz"),
        ]
        for label, archive_bytes, name in failures:
            with self.subTest(label):
                payload, _ = self.assert_fail(archive_bytes, manifest, archive_name=name)
                self.assertGreaterEqual(payload["invalid"], 1)

    def test_original_member_and_manifest_checks(self):
        a, b = b"aa", b"bb"
        good = valid_tar([("a", "file", a)])
        # 大写 SHA-256 接受并归一小写。
        rc, payload, _ = self.run_tool(good, {"a": digest(a).upper()})
        self.assertEqual((rc, payload["status"]), (0, "ok"))
        # 内容不符、额外、缺失、重复、非普通成员、越界路径、未登记父目录。
        cases = [
            ("mismatch", good, {"a": digest(b"other")}, "mismatched", 1),
            ("extra", valid_tar([("a", "file", a), ("b", "file", b)]),
             {"a": digest(a)}, "extra", 1),
            ("missing", good, {"a": digest(a), "b": digest(b)}, "missing", 1),
            ("duplicate", valid_tar([("a", "file", a), ("a", "file", a)]),
             {"a": digest(a)}, "duplicates", 1),
            ("symlink", valid_tar([("a", "sym", "target")]),
             {"a": digest(a)}, "bad_types", 1),
            ("invalid path", valid_tar([("../secret-invalid", "file", a)]),
             {"a": digest(a)}, "invalid", 1),
            ("unexpected dir", valid_tar([("dir/", "dir", None), ("a", "file", a)]),
             {"a": digest(a)}, "bad_types", 1),
        ]
        for label, archive_bytes, manifest, key, want in cases:
            with self.subTest(label):
                rc, payload, out = self.run_tool(archive_bytes, manifest)
                self.assertEqual((rc, payload["status"]), (1, "fail"))
                self.assertEqual(payload[key], want)
                self.assertNotIn("secret-invalid", out)
        # 清单坏键、重复 JSON 键、坏摘要、缺失归档和参数错误。
        for label, raw_manifest in (
            ("duplicate json key", ('{"secret-key":"%s","secret-key":"%s"}' % (
                digest(a), digest(a))).encode("utf-8")),
            ("bad digest", json.dumps({"secret-key": "bad"}).encode("utf-8")),
        ):
            with self.subTest(label):
                rc, payload, out = self.run_tool(good, raw_manifest)
                self.assertEqual((rc, payload["status"]), (1, "fail"))
                self.assertEqual((payload["invalid"], payload["manifest_entries"]), (1, 0))
                self.assertNotIn("secret-key", out)
        manifest_path = self.tmp / "manifest.json"
        manifest_path.write_text(json.dumps({"a": digest(a)}), encoding="utf-8")
        rc, payload, _ = self.invoke(self.tmp / "missing.tar", manifest_path)
        self.assertEqual((rc, payload["status"], payload["invalid"], payload["missing"]),
                         (1, "fail", 1, 1))
        proc = subprocess.run(
            [sys.executable, "-B", str(TOOL), "--archive", str(self.tmp / "x")],
            env=MIN_ENV, capture_output=True, text=True, timeout=10,
        )
        self.assertEqual(proc.returncode, 2)
        self.assertEqual(proc.stderr, "")
        payload = json.loads(proc.stdout)
        self.assertEqual(payload, {"status": "fail", **{key: 0 for key in COUNT_KEYS}})

    def test_real_gnu_tar_and_gzip_binaries(self):
        tar_bin = shutil.which("tar", path=MIN_ENV["PATH"])
        gzip_bin = shutil.which("gzip", path=MIN_ENV["PATH"])
        if not tar_bin or not gzip_bin:
            self.skipTest("GNU tar/gzip unavailable")
        src = self.tmp / "src"
        (src / "sub").mkdir(parents=True)
        data_a, data_b = b"real-a", b"real-b"
        (src / "f").write_bytes(data_a)
        (src / "sub" / "g").write_bytes(data_b)
        archive = self.tmp / "gnu.tar"
        subprocess.run(
            [tar_bin, "--format=gnu", "-cf", str(archive), "-C", str(src), "."],
            env=MIN_ENV, check=True, timeout=10,
        )
        manifest = {"f": digest(data_a), "sub/g": digest(data_b)}
        rc, payload, _ = self.run_tool(archive.read_bytes(), manifest, "gnu.tar")
        self.assertEqual((rc, payload["status"]), (0, "ok"))
        self.assertEqual(payload["archive_members"], 4)
        def gzip_bin_bytes(data):
            return subprocess.run(
                [gzip_bin, "-c"], input=data, env=MIN_ENV,
                capture_output=True, check=True, timeout=10,
            ).stdout

        packed = gzip_bin_bytes(archive.read_bytes())
        rc, payload, _ = self.run_tool(packed, manifest, "gnu.tar.gz")
        self.assertEqual((rc, payload["status"]), (0, "ok"))
        self.assertEqual(payload["archive_members"], 4)

        one = valid_tar([("f", "file", data_a)])
        one_manifest = {"f": digest(data_a)}
        packed_one = gzip_bin_bytes(one)
        for label, archive_bytes, want in (
            ("truncated real gzip", packed_one[:-1], "invalid"),
            ("real gzip missing tar terminator", gzip_bin_bytes(one[:-1024]), "invalid"),
            ("real gzip concatenated tar", gzip_bin_bytes(one + one), "invalid"),
            ("real gzip concatenated stream", packed_one + packed_one, "invalid"),
        ):
            with self.subTest(label):
                rc, payload, _ = self.run_tool(archive_bytes, one_manifest, "gnu.tar.gz")
                self.assertEqual((rc, payload["status"]), (1, "fail"))
                self.assertGreaterEqual(payload[want], 1)

        data = b"secret-gzip-payload"
        for label, members, manifest_one in (
            ("real gzip regular trailing slash", [("secret-gzip-member/", "file", data)],
             {"secret-gzip-member": digest(data)}),
            ("real gzip regular trailing dot", [("secret-gzip-member/.", "file", data)],
             {"secret-gzip-member": digest(data)}),
            ("real gzip manifest ancestor", [("a", "file", data)],
             {"secret-gzip-ancestor": digest(data), "secret-gzip-ancestor/child": digest(data)}),
        ):
            with self.subTest(label):
                rc, payload, out = self.run_tool(
                    gzip_bin_bytes(valid_tar(members)), manifest_one, "gnu.tar.gz",
                )
                self.assertEqual((rc, payload["status"], payload["invalid"]), (1, "fail", 1))
                self.assertNotIn("secret-gzip", out)


if __name__ == "__main__":
    unittest.main()
