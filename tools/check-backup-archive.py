#!/usr/bin/env python3
"""只读核对显式本地 tar 与写前可信 JSON manifest 的常规文件 SHA-256。

用法：
  check-backup-archive.py --archive PATH --manifest PATH

不校验 manifest 来源；不解包、不写入、不联网。输出固定 status 与计数，不回显成员名、内容或异常原文。
退出码：0 通过，1 校验失败，2 参数不合法。
"""
import gzip
import hashlib
import json
import re
import sys
import tarfile
from pathlib import Path

SHA256_RE = re.compile(r"[0-9a-fA-F]{64}\Z")
CHUNK = 1 << 16
COUNT_KEYS = (
    "archive_members", "manifest_entries", "missing", "extra",
    "mismatched", "duplicates", "bad_types", "invalid",
)


class InputError(Exception):
    pass


def empty_counts():
    return {key: 0 for key in COUNT_KEYS}


def emit(payload):
    sys.stdout.write(json.dumps(payload, sort_keys=True) + "\n")


def _pairs(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise ValueError("duplicate key")
        out[key] = value
    return out


def _norm_name(name, allow_root=False, allow_dir_syntax=False):
    if not isinstance(name, str) or not name or "\x00" in name or name.startswith("/"):
        return None
    if not allow_dir_syntax and (name.endswith("/") or name.rsplit("/", 1)[-1] == "."):
        return None
    parts = []
    for part in name.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            return None
        parts.append(part)
    if not parts:
        return "" if allow_root else None
    return "/".join(parts)


def load_manifest(path):
    doc = json.loads(Path(path).read_bytes().decode("utf-8"), object_pairs_hook=_pairs)
    if not isinstance(doc, dict):
        raise ValueError("not an object")
    out = {}
    for key, value in doc.items():
        name = _norm_name(key)
        if name is None or name in out:
            raise ValueError("bad path")
        if not isinstance(value, str) or not SHA256_RE.fullmatch(value):
            raise ValueError("bad digest")
        out[name] = value.lower()
    names = set(out)
    for name in names:
        parts = name.split("/")
        for index in range(1, len(parts)):
            if "/".join(parts[:index]) in names:
                raise ValueError("file ancestor")
    return out


def _expected_dirs(manifest):
    dirs = set()
    for name in manifest:
        parts = name.split("/")
        for index in range(1, len(parts)):
            dirs.add("/".join(parts[:index]))
    return dirs


def _is_zero_block(block):
    return len(block) == 512 and block == b"\0" * 512


def _check_trailing_tar_zeros(stream, start_offset, counts):
    try:
        stream.seek(start_offset)
        first = stream.read(512)
        second = stream.read(512)
        if not (_is_zero_block(first) and _is_zero_block(second)):
            counts["invalid"] += 1
        while True:
            chunk = stream.read(CHUNK)
            if not chunk:
                break
            if chunk.strip(b"\0"):
                counts["invalid"] += 1
    except Exception:
        counts["invalid"] += 1


def scan_archive(path, manifest, counts):
    seen = set()
    regular_present = set()
    expected_dirs = _expected_dirs(manifest)
    try:
        raw = open(path, "rb")
    except Exception:
        counts["invalid"] += 1
        counts["missing"] = len(manifest)
        return
    try:
        with raw:
            prefix = raw.read(2)
            raw.seek(0)
            compressed = prefix == b"\x1f\x8b"
            if compressed:
                stream = gzip.GzipFile(fileobj=raw, mode="rb")
            else:
                stream = raw
            try:
                with stream:
                    try:
                        tf = tarfile.open(fileobj=stream, mode="r:")
                    except Exception:
                        counts["invalid"] += 1
                        counts["missing"] = len(manifest)
                        return
                    try:
                        with tf:
                            for member in tf:
                                counts["archive_members"] += 1
                                is_dir = member.isdir()
                                raw_name = member.name if is_dir else member.pax_headers.get("path", member.name)
                                name = _norm_name(raw_name, allow_root=is_dir,
                                                  allow_dir_syntax=is_dir)
                                if name is None:
                                    counts["invalid"] += 1
                                    continue
                                if name in seen:
                                    counts["duplicates"] += 1
                                    continue
                                seen.add(name)
                                if is_dir:
                                    if name != "" and name not in expected_dirs:
                                        counts["bad_types"] += 1
                                    continue
                                if not member.isfile():
                                    counts["bad_types"] += 1
                                    continue
                                regular_present.add(name)
                                if name not in manifest:
                                    counts["extra"] += 1
                                    continue
                                try:
                                    item = tf.extractfile(member)
                                    if item is None:
                                        raise ValueError
                                    digest = hashlib.sha256()
                                    while True:
                                        chunk = item.read(CHUNK)
                                        if not chunk:
                                            break
                                        digest.update(chunk)
                                    if digest.hexdigest() != manifest[name]:
                                        counts["mismatched"] += 1
                                except Exception:
                                    counts["invalid"] += 1
                            end_offset = tf.offset
                    except Exception:
                        counts["invalid"] += 1
                        end_offset = None
                    if end_offset is not None:
                        _check_trailing_tar_zeros(stream, end_offset, counts)
                    else:
                        try:
                            while stream.read(CHUNK):
                                pass
                        except Exception:
                            counts["invalid"] += 1
            except Exception:
                counts["invalid"] += 1
    except Exception:
        counts["invalid"] += 1
    counts["missing"] = len(set(manifest) - regular_present)


def parse_args(argv):
    values = {}
    index = 0
    while index < len(argv):
        key = argv[index]
        if key not in ("--archive", "--manifest") or index + 1 >= len(argv) or key in values:
            raise InputError
        values[key] = argv[index + 1]
        index += 2
    if set(values) != {"--archive", "--manifest"}:
        raise InputError
    return values["--archive"], values["--manifest"]


def main(argv):
    counts = empty_counts()
    try:
        archive_path, manifest_path = parse_args(argv)
    except InputError:
        emit({"status": "fail", **counts})
        return 2
    try:
        manifest = load_manifest(manifest_path)
    except Exception:
        counts["invalid"] += 1
        emit({"status": "fail", **counts})
        return 1
    counts["manifest_entries"] = len(manifest)
    scan_archive(archive_path, manifest, counts)
    ok = (
        counts["archive_members"] > 0
        and counts["missing"] == 0
        and counts["extra"] == 0
        and counts["mismatched"] == 0
        and counts["duplicates"] == 0
        and counts["bad_types"] == 0
        and counts["invalid"] == 0
    )
    emit({"status": "ok" if ok else "fail", **counts})
    return 0 if ok else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception:
        emit({"status": "fail", **empty_counts()})
        raise SystemExit(1)
