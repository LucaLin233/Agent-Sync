#!/usr/bin/env python3
"""Select complete branches from a trusted, co-installed skill tree."""
import os
import re
import stat
import sys
from pathlib import Path

FILES = {
    "review": "luca-core/references/review.md",
    "execution": "luca-core/references/execution.md",
    "runtime-host": "luca-agent/references/runtime-host.md",
    "runtime-codex": "luca-agent/references/runtime-codex.md",
    "runtime-claude": "luca-agent/references/runtime-claude.md",
}
COMMON = ("review:delegation,assignment", "execution:execution,safety,repo-command,test-production",
          "runtime-host:host")
PRESETS = {"repo-" + cli: (*COMMON, f"runtime-{cli}:{cli}") for cli in ("codex", "claude")}
ANCHOR = re.compile(rb'<a id="branch-([a-z0-9-]+)"></a>')


def read(root, name):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(root, flags | os.O_DIRECTORY)
    try:
        parts = FILES[name].split("/")
        for part in parts[:-1]:
            child = os.open(part, flags | os.O_DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
        with os.fdopen(os.open(parts[-1], flags, dir_fd=fd), "rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise ValueError
            return stream.read()
    finally:
        os.close(fd)


def blocks(data):
    data.decode("utf-8")
    lines = data.splitlines(keepends=True)
    result = {}
    name = None
    for i, line in enumerate(lines):
        raw = line.rstrip(b"\r\n")
        anchor = ANCHOR.fullmatch(raw)
        if anchor:
            if name or anchor[1] in result:
                raise ValueError
            name, start = anchor[1], i + 1
        elif name and i == start:
            if raw != b"<!-- BEGIN " + name + b" -->":
                raise ValueError
        elif name and raw == b"<!-- END " + name + b" -->":
            if not b"".join(lines[start + 1:i]).strip():
                raise ValueError
            result[name] = b"".join(lines[start:i + 1])
            name = None
        elif any(marker in raw for marker in (b'<a id="branch-', b'<!-- BEGIN', b'<!-- END')):
            raise ValueError
    if name:
        raise ValueError
    return result


def select(args):
    if not args:
        raise ValueError
    root = Path(__file__).resolve(strict=True).parents[2]
    chunks, seen = [], set()
    for spec in (PRESETS.get(args[0], args) if len(args) == 1 else args):
        name, names = spec.split(":")
        if name in seen:
            raise ValueError
        seen.add(name)
        branches = names.split(",")
        if len(branches) != len(set(branches)):
            raise ValueError
        table = blocks(read(root, name))
        chunks.extend(table[b.encode()] for b in branches)
    return b"".join(chunks)


if __name__ == "__main__":
    try:
        output = select(sys.argv[1:])
    except (ValueError, KeyError, OSError, AttributeError, NotImplementedError, RuntimeError):
        sys.exit("read-rules: invalid selection, resource or platform")
    sys.stdout.buffer.write(output)
