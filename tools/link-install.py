#!/usr/bin/env python3
"""宿主端安装：默认列计划，--apply 安装，--check 回读；不读取登录态或配置凭据。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

import yaml

ENDS = ("codex", "paseo")
# claude 端是可选端：只在显式 --ends claude --claude-home 时处理；旧登记没有该键按缺位处理。
CLAUDE_END = "claude"
ALL_ENDS = ENDS + (CLAUDE_END,)
CODEX_GLOBAL_SOURCES = ("agents-md", "paseo-append-system-prompt")
CODEX_MAIN_RENDERER = "codex-main"
CLAUDE_RENDERER = "claude-main"
DISPATCH_SOURCE = "prompt/DISPATCH.md"
DISPATCH_ANCHOR = "你是总控调度，"


class InstallError(Exception):
    def __init__(self, code, path):
        self.code, self.path = code, str(path)


class HomeTree:
    """HOME 的目录 fd 链；用户目录只经已核父 fd 读取或写入。"""
    def __init__(self, home):
        if not home.is_absolute():
            raise InstallError("home_must_be_absolute", home)
        self.home = home
        self.fds = {Path("/"): os.open("/", os.O_RDONLY | os.O_DIRECTORY)}
        if self.directory(home) is None:
            raise InstallError("home_missing", home)

    def close(self):
        for fd in reversed(list(self.fds.values())):
            os.close(fd)

    def directory(self, path, create=False):
        if path in self.fds:
            if path != Path("/"):
                parent = self.directory(path.parent)
                info = os.stat(path.name, dir_fd=parent, follow_symlinks=False)
                held = os.fstat(self.fds[path])
                if (info.st_dev, info.st_ino) != (held.st_dev, held.st_ino):
                    raise InstallError("parent_changed", path)
            return self.fds[path]
        parent = self.directory(path.parent, create)
        if parent is None:
            return None
        if create:
            os.mkdir(path.name, mode=0o700, dir_fd=parent)
        try:
            fd = os.open(path.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        except FileNotFoundError:
            return None
        except OSError:
            raise InstallError("unsafe_parent", path) from None
        self.fds[path] = fd
        return fd

    def stat(self, path):
        parent = self.directory(path.parent)
        if parent is None:
            return None
        try:
            return os.stat(path.name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            return None

    def read(self, path):
        parent = self.directory(path.parent)
        if parent is None:
            raise InstallError("file_missing", path)
        fd = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        with os.fdopen(fd, "rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise InstallError("not_regular_file", path)
            return stream.read()

    def link_matches(self, path, target):
        info = self.stat(path)
        return info is not None and stat.S_ISLNK(info.st_mode) and os.readlink(
            path.name, dir_fd=self.directory(path.parent)) == str(target)

    def unlink(self, path):
        os.unlink(path.name, dir_fd=self.directory(path.parent))


def home_path(value, home):
    """登记只使用 HOME 相对路径，不把调用方传来的 ~ 当成其他用户目录。"""
    if not value.startswith("~/") or any(p in ("", ".", "..") for p in value[2:].split("/")):
        raise InstallError("invalid_destination", value)
    return home / value[2:]


def codex_destination(value, home, codex_home):
    destination = home_path(value, home)
    if codex_home is None:
        return destination
    if value.startswith("~/.codex/"):
        return codex_home / value[len("~/.codex/"):]
    if value.startswith("~/.agents/skills/"):
        return codex_home / "skills" / value[len("~/.agents/skills/"):]
    raise InstallError("unsupported_native_codex_destination", value)


def claude_destination(value, home, claude_home):
    """claude 端只落在显式给出的 CLAUDE_CONFIG_DIR：~/.claude/X 映射为 claude_home/X。"""
    home_path(value, home)
    if claude_home is None:
        raise InstallError("claude_home_required", value)
    if value.startswith("~/.claude/"):
        return claude_home / value[len("~/.claude/"):]
    raise InstallError("unsupported_claude_destination", value)


def git_bytes(checkout, *args):
    proc = subprocess.run(
        ["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", str(checkout), *args],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
        timeout=30)
    if proc.returncode:
        raise InstallError("checkout_git_error", checkout)
    return proc.stdout


def git_value(checkout, *args):
    return git_bytes(checkout, *args).decode("utf-8").strip()


def revision_reader(checkout, revision):
    commit = git_value(checkout, "rev-parse", "--verify", "--end-of-options", revision + "^{commit}")
    return commit, lambda path: git_bytes(checkout, "show", commit + ":" + str(path.relative_to(checkout)))


def text_bytes(path, read=Path.read_bytes):
    raw = read(path)
    try:
        raw.decode("utf-8")
    except UnicodeDecodeError:
        raise InstallError("invalid_utf8", path) from None
    return raw


def private_file(info):
    return stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o600


STAGING_SUFFIX = ".link-install.tmp"


def staging_path(action):
    """本次运行独占的暂存名：同目录、随机后缀，只能由排他创建得到。"""
    token = os.urandom(8).hex()
    return action["path"].with_name("." + action["path"].name + STAGING_SUFFIX + "." + token)


def staging_residue(actions, tree):
    """只按前缀报告暂存残留，不判断也不清理其归属。

    同 UID 加 0600 不证明归属，旧版安装器使用的固定名也在此列；残留一律交用户核对后处置。
    """
    residue, seen = [], set()
    for action in actions:
        if action["kind"] not in ("generated", "link"):
            continue
        parent = tree.directory(action["path"].parent)
        if parent is None:
            continue
        prefix = "." + action["path"].name + STAGING_SUFFIX
        for name in sorted(os.listdir(parent)):
            path = action["path"].with_name(name)
            if name.startswith(prefix) and str(path) not in seen:
                seen.add(str(path))
                residue.append(str(path))
    return residue


# 共用六角色：机器键、角色名和受管源文件。
PASEO_ROLE_SPECS = (
    ("dispatch", "总控调度", "prompt/DISPATCH.md"),
    ("implement", "编码实施", "subagents/IMPLEMENT.md"),
    ("deploy", "生产运维", "subagents/DEPLOY.md"),
    ("review", "独立审查", "subagents/REVIEW.md"),
    ("investigate", "故障排查", "subagents/INVESTIGATE.md"),
    ("write", "文稿撰写", "subagents/WRITE.md"),
)
PROFILE_GATEWAY_RE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")


def _profile_source_text(checkout, relative, read):
    path = checkout / relative
    try:
        return text_bytes(path, read).decode("utf-8")
    except FileNotFoundError:
        raise InstallError("profile_source_missing", path) from None


def dispatch_prompt_text(checkout, read=Path.read_bytes):
    """读取并核对总控调度主入口的未裁边原文。"""
    body = _profile_source_text(checkout, DISPATCH_SOURCE, read)
    if not body.strip():
        raise InstallError("profile_prompt_empty", "dispatch")
    if len(re.findall("(?m)^" + re.escape(DISPATCH_ANCHOR), body)) != 1:
        raise InstallError("role_startup_anchor", checkout / DISPATCH_SOURCE)
    return body


def profile_prompt_values(checkout, gateways, read=Path.read_bytes):
    """只读：每个 Profile 为声明、两个 LF 和未裁边的受管原文。"""
    prompts = {key: "受管会话角色：" + spec["name"] + "。\n\n" + spec["body"]
               for key, spec in role_prompt_values(checkout, read).items()}
    values = {}
    for gateway in gateways:
        if not PROFILE_GATEWAY_RE.fullmatch(gateway):
            raise InstallError("profile_gateway_invalid", gateway)
        for key, prompt in prompts.items():
            values[gateway + "-" + key] = prompt
    return values


def role_prompt_values(checkout, read=Path.read_bytes):
    """六角色的原文。运行端再按各自的启动入口包装。"""
    roles = {}
    for key, name, relative in PASEO_ROLE_SPECS:
        body = _profile_source_text(checkout, relative, read)
        if not body.strip():
            raise InstallError("profile_prompt_empty", key)
        if len(re.findall("(?m)^" + re.escape(f"你是{name}，"), body)) != 1:
            raise InstallError("role_startup_anchor", checkout / relative)
        roles[key] = {"name": name, "body": body}
    return roles


def render(obj, target, checkout, home, tree, read, codex_global_source="agents-md"):
    renderer = target["renderer"]
    source = checkout / obj["source"]
    if renderer not in (CODEX_MAIN_RENDERER, CLAUDE_RENDERER):
        raise InstallError("unknown_renderer", source)
    if obj["source"] != DISPATCH_SOURCE:
        raise InstallError("dispatch_source_invalid", source)
    content = dispatch_prompt_text(checkout, read).encode("utf-8")
    if renderer == CLAUDE_RENDERER:
        return home / ".luno/generated/claude/CLAUDE.md", content
    if codex_global_source == "paseo-append-system-prompt":
        return home / ".luno/generated/codex/AGENTS.md", content
    memory = home / ".luno/memory/GLOBAL.md"
    info = tree.stat(memory)
    if info is None or not stat.S_ISREG(info.st_mode):
        raise InstallError("missing_global_copy", memory)
    return home / ".luno/generated/codex/AGENTS.md", content + b"\n" + text_bytes(memory, tree.read)


def state(action, tree):
    path = action["path"]
    info = tree.stat(path)
    if action["kind"] == "directory":
        if info is None:
            return "create"
        if not stat.S_ISDIR(info.st_mode):
            return "conflict"
        if path.parent == tree.home / ".luno/homes" and (
                info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700):
            return "conflict"
        return "match"
    if action["kind"] == "link":
        if tree.link_matches(path, action["target"]):
            return "match"
        # 首版不支持链接改指：目标不同的既有入口一律冲突，不借旧目标放行。
        return "conflict" if info is not None else "create"
    if info is None:
        return "create"
    # 归属先于正文：即使 bytes 相同，没有公开入口指向的旧文件也不是受管文件。
    if not private_file(info) or not any(
            tree.link_matches(p, path) for p in action["public"]):
        return "conflict"
    if tree.read(path) == action["content"]:
        return "match"
    return "update"


def duplicate_skills(home, names, tree):
    legacy = home / ".codex/skills"
    errors = []
    fd = tree.directory(legacy)
    if fd is None:
        return errors
    for name in sorted(os.listdir(fd)):
        path = legacy / name / "SKILL.md"
        info = tree.stat(legacy / name)
        if stat.S_ISLNK(info.st_mode):
            raise InstallError("unsafe_parent", legacy / name)
        if not stat.S_ISDIR(info.st_mode) or tree.stat(path) is None:
            continue
        lines = tree.read(path).decode("utf-8").splitlines()
        if not lines or lines[0] != "---":
            continue
        try:
            end = lines.index("---", 1)
        except ValueError:
            continue
        try:
            metadata = yaml.safe_load("\n".join(lines[1:end]))
        except yaml.YAMLError:
            raise InstallError("invalid_legacy_skill_metadata", path) from None
        name = metadata.get("name") if isinstance(metadata, dict) else None
        if isinstance(name, str) and name in names:
            errors.append({"code": "duplicate_skill_name", "path": str(path), "name": name})
    return errors


HOST_TARGET_KEYS = {
    "link": {"present", "kind", "paths"},
    "generated": {"present", "kind", "paths", "renderer"},
}
GENERATED_RENDERERS = {"codex": CODEX_MAIN_RENDERER, CLAUDE_END: CLAUDE_RENDERER}


def valid_relative_source(value):
    if not isinstance(value, str) or not value or "\\" in value:
        return False
    return not Path(value).is_absolute() and all(part not in ("", ".", "..") for part in value.split("/"))


def valid_registry_paths(value):
    if not isinstance(value, list) or not value:
        return False
    return all(
        isinstance(path, str) and path.startswith("~/") and "\\" not in path
        and all(part not in ("", ".", "..") for part in path[2:].split("/"))
        for path in value
    )


def expected_host_paths(end, obj):
    if end == "codex":
        if obj["type"] == "skill":
            return ["~/.agents/skills/" + obj["id"]]
        if obj["type"] == "prompt":
            return ["~/.codex/AGENTS.md"]
    elif end == CLAUDE_END:
        if obj["type"] == "skill":
            return ["~/.claude/skills/" + obj["id"]]
        if obj["type"] == "prompt":
            return ["~/.claude/CLAUDE.md"]
    return None


ALLOWED_OBJECT_KEYS = {"id", "type", "source", "resources", "ends", "note", "description"}
END_ORDER = ("repo", "minis", "codex", "paseo", "claude")
ALLOWED_ENDS = set(END_ORDER)
MINIS_END_KEYS = {
    "skill": {"present", "kind", "path"},
    "prompt": {"present", "kind", "field", "alsoFile"},
    "subagent": {"present", "kind", "field"},
}
MINIS_FIELD_RE = re.compile(r"subagents\.(?:general|[A-Fa-f0-9-]{36})\.instructions")


def objects_host_keys(objects):
    """整版任一声明任一宿主端键即算已声明；结构异常留给后续守卫判定。"""
    return any(isinstance(obj, dict) and isinstance(obj.get("ends"), dict)
               and any(end in obj["ends"] for end in ENDS) for obj in objects)


def registry_host_status(registry_path, objects):
    """统一的宿主登记判据：先验完整结构，再返回是否声明了宿主端键。"""
    registered = objects_host_keys(objects)
    return registered, desired_registry_errors(registry_path, objects, registered=registered)


def desired_registry_errors(registry_path, objects, registered=True):
    """读取对象源前的登记守卫：身份、类型、对应来源、对象/端键白名单与重复 ID。

    baseline 的历史无宿主登记只要求整版结构可核且没有任何宿主端键；有宿主要求时按
    完整宿主登记校验。全端显式 present=false 仍算已声明，不适用无宿主例外。
    """
    errors, seen, duplicate = [], set(), set()
    for obj in objects:
        if not isinstance(obj, dict) or set(obj) - ALLOWED_OBJECT_KEYS:
            errors.append({"code": "registry_object_invalid", "path": str(registry_path)})
            continue
        object_id, object_type, source_rel = obj.get("id"), obj.get("type"), obj.get("source")
        if not isinstance(object_id, str) or not object_id:
            errors.append({"code": "registry_object_invalid", "path": str(registry_path)})
            continue
        if object_id in seen:
            duplicate.add(object_id)
        seen.add(object_id)
        if object_type not in ("skill", "prompt", "subagent") \
                or not valid_relative_source(source_rel):
            errors.append({"code": "registry_object_invalid", "path": str(registry_path),
                           "object": object_id})
            continue
        expected_source = "skills/" + object_id + "/SKILL.md" if object_type == "skill" else object_id
        if source_rel != expected_source:
            errors.append({"code": "registry_source_mismatch", "path": str(registry_path),
                           "object": object_id})
            continue
        if not isinstance(obj.get("resources"), list) or (object_type != "skill" and obj["resources"]):
            errors.append({"code": "registry_resources_invalid", "path": str(registry_path),
                           "object": object_id})
            continue
        ends = obj.get("ends")
        if not isinstance(ends, dict):
            errors.append({"code": "registry_ends_invalid", "path": str(registry_path),
                           "object": object_id})
            continue
        end_keys = set(ends)
        missing_repo = {"repo", "minis"} - end_keys
        if missing_repo or end_keys - ALLOWED_ENDS:
            errors.append({"code": "registry_ends_invalid", "path": str(registry_path),
                           "object": object_id})
            continue
        # 历史无宿主登记只要求整版结构可核，不要求补出宿主端键。
        missing_host = [end for end in ENDS if end not in end_keys] if registered else []
        if missing_host:
            for end in missing_host:
                errors.append({"code": "registry_end_missing", "path": str(registry_path),
                               "object": object_id, "end": end})
            continue
        for end in END_ORDER:
            if end not in ends:
                continue  # claude 可选：缺键即缺位
            target = ends[end]
            if not isinstance(target, dict):
                errors.append({"code": "registry_end_invalid_present", "path": str(registry_path),
                               "object": object_id, "end": end})
                continue
            present = target.get("present")
            if not isinstance(present, bool):
                errors.append({"code": "registry_end_invalid_present", "path": str(registry_path),
                               "object": object_id, "end": end})
                continue
            if not present:
                if end == "repo":
                    errors.append({"code": "registry_ends_invalid", "path": str(registry_path),
                                   "object": object_id, "end": end})
                elif set(target) != {"present"}:
                    errors.append({"code": "registry_end_invalid_keys", "path": str(registry_path),
                                   "object": object_id, "end": end})
                continue
            if end == "repo":
                if set(target) != {"present"}:
                    errors.append({"code": "registry_end_invalid_keys", "path": str(registry_path),
                                   "object": object_id, "end": end})
                continue
            if end == "minis":
                allowed = MINIS_END_KEYS[object_type]
                if set(target) != allowed or target.get("kind") not in ("file", "field"):
                    errors.append({"code": "registry_end_invalid_keys", "path": str(registry_path),
                                   "object": object_id, "end": end})
                    continue
                if object_type == "skill":
                    if target.get("kind") != "file" \
                            or target.get("path") != "/var/minis/skills/" + object_id + "/SKILL.md":
                        errors.append({"code": "registry_end_invalid_keys", "path": str(registry_path),
                                       "object": object_id, "end": end})
                elif object_type == "prompt":
                    if target.get("kind") != "field" or target.get("field") != "soul.body" \
                            or target.get("alsoFile") != "/var/minis/memory/SOUL.md":
                        errors.append({"code": "registry_end_invalid_keys", "path": str(registry_path),
                                       "object": object_id, "end": end})
                else:
                    field = target.get("field")
                    if target.get("kind") != "field" or not isinstance(field, str) \
                            or not MINIS_FIELD_RE.fullmatch(field):
                        errors.append({"code": "registry_end_invalid_keys", "path": str(registry_path),
                                       "object": object_id, "end": end})
                continue
            kind = target.get("kind")
            if not isinstance(kind, str) or kind not in HOST_TARGET_KEYS:
                errors.append({"code": "invalid_end_kind", "path": str(registry_path),
                               "object": object_id, "end": end})
                continue
            if set(target) != HOST_TARGET_KEYS[kind]:
                errors.append({"code": "registry_end_invalid_keys", "path": str(registry_path),
                               "object": object_id, "end": end})
                continue
            if not valid_registry_paths(target.get("paths")):
                errors.append({"code": "invalid_destination", "path": str(registry_path),
                               "object": object_id, "end": end})
                continue
            if end in ("codex", CLAUDE_END):
                if object_type not in ("skill", "prompt") \
                        or (object_type == "prompt" and object_id != DISPATCH_SOURCE):
                    errors.append({"code": "unsupported_host_object", "path": str(registry_path),
                                   "object": object_id, "end": end})
                    continue
                if target["paths"] != expected_host_paths(end, obj):
                    errors.append({"code": "registry_path_mismatch", "path": str(registry_path),
                                   "object": object_id, "end": end})
                    continue
                if kind != ("link" if object_type == "skill" else "generated"):
                    errors.append({"code": "invalid_end_kind", "path": str(registry_path),
                                   "object": object_id, "end": end})
                    continue
                if kind == "generated" and target.get("renderer") != GENERATED_RENDERERS.get(end):
                    errors.append({"code": "registry_renderer_end_mismatch", "path": str(registry_path),
                                   "object": object_id, "end": end})
                continue
            if kind != "link":
                errors.append({"code": "invalid_end_kind", "path": str(registry_path),
                               "object": object_id, "end": end})
            else:
                errors.append({"code": "registry_paseo_slot_retired", "path": str(registry_path),
                               "object": object_id, "end": end})
    for object_id in sorted(duplicate):
        errors.append({"code": "registry_duplicate_id", "path": str(registry_path),
                       "object": object_id})
    return errors


def desired(checkout, home, tree, read, baseline=False, ends=ENDS, codex_home=None,
            codex_global_source="agents-md", claude_home=None):
    """baseline=True 只用于读取旧基线：整版没有宿主端键时才允许返回空动作。

    当前检出与预检目标都必须证明是完整登记的宿主版本；读取对象源前先验身份、类型、
    对应来源、对象/端键白名单与重复 ID；任一对象缺键、present 非严格布尔、非法路径或
    错配 renderer 即停止，不推导可清理动作，也不把缺键当成退役依据。
    """
    registry_path = checkout / "tools/sync-targets.json"
    registry = json.loads(read(registry_path))
    if not isinstance(registry, dict) or registry.get("schemaVersion") != 1:
        raise InstallError("unsupported_registry_version", registry_path)
    actions, errors = [], []
    objects = registry.get("objects")
    if not isinstance(objects, list) or not objects:
        errors.append({"code": "registry_objects_invalid", "path": str(registry_path)})
        return [], errors
    # 先验证结构，再决定是否适用整版无宿主历史基线例外；畸形不得提前成功。
    registered, registry_errors = registry_host_status(registry_path, objects)
    errors.extend(registry_errors)
    if errors:
        return [], errors
    if not registered:
        if baseline:
            return [], []  # 合法历史无宿主登记：按首装基线返回空动作
        errors.append({"code": "registry_without_host_ends", "path": str(registry_path)})
        return [], errors
    skill_names = {obj.get("id") for obj in objects if obj.get("type") == "skill"}
    if "codex" in ends and codex_home is None:
        errors.extend(duplicate_skills(home, skill_names, tree))
    for obj in objects:
        object_id, object_type, source_rel = obj["id"], obj["type"], obj["source"]
        source = checkout / source_rel
        try:
            read(source)
        except FileNotFoundError:
            errors.append({"code": "profile_source_missing", "path": str(source), "object": object_id})
            continue
        object_ends = obj["ends"]
        for end in ALL_ENDS:
            if end == CLAUDE_END and end not in object_ends:
                continue  # 可选端：缺键即缺位，不当作登记错误
            target = object_ends[end]
            if not target["present"] or end not in ends:
                continue
            kind = target["kind"]
            try:
                destinations = [codex_destination(p, home, codex_home) if end == "codex"
                                else claude_destination(p, home, claude_home) if end == CLAUDE_END
                                else home_path(p, home) for p in target["paths"]]
            except InstallError as exc:
                errors.append({"code": exc.code, "path": exc.path, "object": object_id, "end": end})
                continue
            if kind == "generated":
                try:
                    artifact, content = render(obj, target, checkout, home, tree, read, codex_global_source)
                except InstallError as exc:
                    errors.append({"code": exc.code, "path": exc.path, "object": object_id, "end": end})
                    continue
                actions.append({"object": object_id, "end": end, "kind": "generated",
                                "path": artifact, "content": content, "public": destinations})
                link_target = artifact
            else:
                link_target = source.parent if object_type == "skill" else source
            for destination in destinations:
                actions.append({"object": object_id, "end": end, "kind": "link",
                                "path": destination, "target": link_target})
    # 在写入前检查全部父目录；不跟随用户已有的目录软链写到其他位置。
    parents = set()
    for action in actions:
        path = action["path"].parent
        while path != home:
            parents.add(path)
            path = path.parent
    directories = [{"kind": "directory", "path": p} for p in sorted(parents, key=lambda p: (len(p.parts), str(p)))]
    # 先建公开软链，再写生成文件；软链也是中断后恢复时的归属依据。
    actions = (directories + [a for a in actions if a["kind"] == "link"]
               + [a for a in actions if a["kind"] == "generated"])
    return actions, errors
def plan(checkout, home, tree, read=Path.read_bytes, ends=ENDS, codex_home=None,
         codex_global_source="agents-md", claude_home=None):
    actions, errors = desired(checkout, home, tree, read, ends=ends, codex_home=codex_home,
                              codex_global_source=codex_global_source, claude_home=claude_home)
    for action in actions:
        if action["kind"] == "link" and action["path"].name == "AGENTS.md":
            override = action["path"].with_name("AGENTS.override.md")
            if tree.stat(override) is not None:
                errors.append({"code": "agents_override_shadowing", "path": str(override)})
    for action in actions:
        action["state"] = state(action, tree)
        if action["state"] == "conflict":
            errors.append({"code": "path_conflict", "path": str(action["path"])})
    return actions, errors


def retirements(previous, current, tree):
    """两版登记的差集；目录可能含登录态，永不因退役删除。

    生成文件的归属在公开软链改指之前核实，并把 inode 记进 identity：改指之后不再靠软链
    现指判断，否则同一入口改指新文件会把旧文件误判成非受管并卡住重跑。
    """
    retained = {a["path"] for a in current}
    retired, errors = [], []
    for action in previous:
        path = action["path"]
        if action["kind"] == "directory" or path in retained or tree.stat(path) is None:
            continue
        if action["kind"] == "link":
            owned = tree.link_matches(path, action["target"])
        else:
            info = tree.stat(path)
            owned = private_file(info) and any(
                tree.link_matches(p, path) for p in action["public"])
            if owned:
                action = dict(action, identity=[info.st_dev, info.st_ino])
        if not owned:
            errors.append({"code": "retired_path_conflict", "path": str(path)})
        else:
            retired.append(action)
    # 先删生成文件，后删证明其归属的公开软链；其余入口按登记顺序。
    retired.sort(key=lambda a: a["kind"] != "generated")
    return retired, errors


def delete_retired(action, tree):
    """删除已核过归属的退役项；文件必须仍是当时核实的那个 inode，否则停止。"""
    path = action["path"]
    info = tree.stat(path)
    if info is None:
        return
    if action["kind"] == "link":
        owned = tree.link_matches(path, action["target"])
    else:
        owned = private_file(info) and [info.st_dev, info.st_ino] == action.get("identity")
    if not owned:
        raise InstallError("retired_path_conflict", path)
    tree.unlink(path)


def write_generated(action, tree):
    path = action["path"]
    parent = tree.directory(path.parent)
    temporary = staging_path(action)
    fd = os.open(temporary.name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
    created = os.fstat(fd)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(action["content"])
            handle.flush()
            os.fsync(handle.fileno())
        if action["state"] == "create":
            os.link(temporary.name, path.name, src_dir_fd=parent, dst_dir_fd=parent)
        else:
            os.replace(temporary.name, path.name, src_dir_fd=parent, dst_dir_fd=parent)
    finally:
        discard_staging(temporary, parent, created)


def discard_staging(temporary, parent, created):
    """只清本次排他创建的那一个暂存文件：名字已不是它原本的 inode 就不动。"""
    try:
        info = os.stat(temporary.name, dir_fd=parent, follow_symlinks=False)
    except FileNotFoundError:
        return
    if (info.st_dev, info.st_ino) == (created.st_dev, created.st_ino):
        os.unlink(temporary.name, dir_fd=parent)


REGISTRY_ERRORS = ("registry_objects_invalid", "registry_object_invalid", "registry_source_mismatch",
                   "registry_resources_invalid", "registry_duplicate_id", "registry_without_host_ends",
                   "registry_ends_invalid", "registry_end_missing", "registry_end_invalid_present",
                   "registry_end_invalid_keys", "registry_paseo_slot_retired", "invalid_end_kind", "unsupported_host_object",
                   "registry_path_mismatch", "invalid_destination", "registry_renderer_end_mismatch",
                   "unsupported_native_codex_destination", "unsupported_claude_destination")


def host_registered(read, checkout):
    """显式解析状态：结构合法时返回是否声明宿主端键；畸形明确抛出停止码。"""
    registry_path = checkout / "tools/sync-targets.json"
    registry = json.loads(read(registry_path))
    if not isinstance(registry, dict) or registry.get("schemaVersion") != 1:
        raise InstallError("unsupported_registry_version", registry_path)
    objects = registry.get("objects")
    if not isinstance(objects, list) or not objects:
        raise InstallError("registry_objects_invalid", registry_path)
    registered, errors = registry_host_status(registry_path, objects)
    if errors:
        first = errors[0]
        raise InstallError(first["code"], first["path"])
    return registered


def registry_invalid(errors):
    return any(e.get("code") in REGISTRY_ERRORS for e in errors)


def compatibility_errors(checkout, other_head, other_read, other_actions, current_actions):
    """首版只支持安装器与登记推导布局都相同的升级/回退；证明不了就在写入前停止。

    安装器自身改变就能改变渲染路径，而两个版本的 action 都由当前安装器算出，比对它们看不出差异；
    所以先要求两份 tools/link-install.py 的 blob 一致，再核登记推导出的共用公开入口精确目标。
    """
    try:
        if not host_registered(other_read, checkout):
            return [{"code": "previous_without_host_installation", "path": str(checkout)}]
    except InstallError as exc:
        return [{"code": exc.code, "path": exc.path}]
    try:
        other_blob = git_value(checkout, "rev-parse", other_head + ":tools/link-install.py")
    except InstallError:
        return [{"code": "previous_installer_missing", "path": str(checkout)}]
    if other_blob != git_value(checkout, "rev-parse", "HEAD:tools/link-install.py"):
        return [{"code": "installer_changed", "path": str(checkout)}]
    other_links = {str(a["path"]): str(a["target"]) for a in other_actions if a["kind"] == "link"}
    for action in current_actions:
        if action["kind"] != "link":
            continue
        path = str(action["path"])
        if path in other_links and other_links[path] != str(action["target"]):
            return [{"code": "layout_changed", "path": path}]
    return []


def apply(actions, tree):
    """按计划写入，返回本次实际执行过的项（state=create/update）；未执行的项不列入。"""
    done, current_states = [], {}
    for action in actions:
        current = state(action, tree)
        if current == "conflict":
            raise InstallError("path_conflict", action["path"])
        current_states[id(action)] = current
    for action in actions:
        current = state(action, tree)
        if current == "conflict":
            raise InstallError("path_conflict", action["path"])
        if current == "match":
            continue
        action["state"] = current
        if action["kind"] == "directory":
            tree.directory(action["path"], create=True)
        elif action["kind"] == "link":
            os.symlink(str(action["target"]), action["path"].name,
                       dir_fd=tree.directory(action["path"].parent))
        else:
            write_generated(action, tree)
        done.append(action)
    return done


def public_action(action):
    return {key: str(value) if isinstance(value, Path) else value for key, value in action.items()
            if key not in ("content", "public", "identity", "prior")}


def git_is_ancestor(checkout, ancestor, descendant):
    proc = subprocess.run(
        ["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", str(checkout),
         "merge-base", "--is-ancestor", ancestor, descendant],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, timeout=30)
    return proc.returncode == 0


UPGRADE_SOURCES = ("prompt", "skills", "subagents", "tools/sync-targets.json", "platforms/paseo")


def git_blob_hash(data):
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def run_previous_check(checkout, home, codex_home, commit, blob, ends=("codex",),
                       codex_global_source="agents-md", claude_home=None):
    """用 O 自己的安装器字节在同一实际根只读执行 check，取真实旧动作投影。"""
    data = git_bytes(checkout, "show", commit + ":tools/link-install.py")
    if git_blob_hash(data) != blob:
        raise InstallError("adoption_previous_blob_mismatch", "O:tools/link-install.py")
    directory = Path(tempfile.mkdtemp(prefix="link-install-check-"))
    root = os.stat(directory, follow_symlinks=False)
    try:
        tool = directory / "link-install.py"
        fd = os.open(tool, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        command = [sys.executable, "-B", str(tool), "--checkout", str(checkout),
                   "--home", str(home), "--ends", *ends]
        if codex_home is not None:
            command.extend(["--codex-home", str(codex_home)])
        if codex_global_source != "agents-md":
            command.extend(["--codex-global-source", codex_global_source])
        if claude_home is not None:
            command.extend(["--claude-home", str(claude_home)])
        proc = subprocess.run(command + ["--check"], stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, timeout=120)
        return proc.returncode, json.loads(proc.stdout)
    finally:
        try:
            current = os.stat(directory, follow_symlinks=False)
        except OSError:
            raise InstallError("adoption_temp_root_missing", directory) from None
        if (current.st_dev, current.st_ino) != (root.st_dev, root.st_ino) or \
                not stat.S_ISDIR(current.st_mode):
            raise InstallError("adoption_temp_root_changed", directory)
        try:
            os.remove(directory / "link-install.py")
            os.rmdir(directory)
        except OSError:
            raise InstallError("adoption_temp_cleanup_failed", directory) from None
        if os.path.lexists(directory):
            raise InstallError("adoption_temp_cleanup_failed", directory)


def upgrade_delta(previous, current):
    """旧 --check=match 已覆盖旧动作；完整有序投影相等即目标动作也一致。"""
    if previous["actions"] != [public_action(action) for action in current]:
        return [{"code": "upgrade_projection_mismatch", "path": "actions"}]
    return []


def installer_upgrade(checkout, home, tree, target, ends, codex_home, codex_global_source, claude_home=None):
    """只读跨安装器准入：旧 HEAD 与目标提交各用原字节 check，同一实际根、同一选择。"""
    commit, read = revision_reader(checkout, target)
    base_commit = git_value(checkout, "rev-parse", "HEAD")
    old_blob = git_value(checkout, "rev-parse", base_commit + ":tools/link-install.py")
    new_blob = git_value(checkout, "rev-parse", commit + ":tools/link-install.py")
    errors = []
    if not git_is_ancestor(checkout, base_commit, commit):
        errors.append({"code": "upgrade_target_not_descendant", "path": str(checkout)})
    if git_blob_hash(Path(__file__).read_bytes()) != new_blob:
        errors.append({"code": "upgrade_running_tool_mismatch", "path": "tools/link-install.py"})
    if errors:
        return [], errors, [base_commit, commit, old_blob, new_blob]
    previous_code, previous = run_previous_check(
        checkout, home, codex_home, base_commit, old_blob, ends, codex_global_source, claude_home)
    if previous_code != 0 or previous.get("status") != "match" or previous.get("errors"):
        errors.append({"code": "upgrade_previous_check_failed", "path": str(checkout)})
    actions, plan_errors = plan(checkout, home, tree, read, ends=ends, codex_home=codex_home,
                                codex_global_source=codex_global_source, claude_home=claude_home)
    errors.extend(plan_errors)
    if not errors:
        errors.extend(upgrade_delta(previous, actions))
    if git_bytes(checkout, "diff-tree", "-r", "--raw", "--no-commit-id", base_commit, commit,
                 "--", *UPGRADE_SOURCES):
        errors.append({"code": "upgrade_sources_changed", "path": str(checkout)})
    return actions, errors, [base_commit, commit, old_blob, new_blob]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkout", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--home", type=Path, default=Path.home(), help="受管安装根；不改变 CLI 的 HOME")
    parser.add_argument("--ends", nargs="+", choices=ALL_ENDS, default=ENDS, help="只处理所选登记端，默认全部")
    parser.add_argument("--codex-home", type=Path,
                        help="仅 --ends codex：安装根内的 CODEX_HOME；技能采用 0.170.0 兼容根 skills")
    parser.add_argument("--claude-home", type=Path,
                        help="仅 --ends claude：安装根内的 CLAUDE_CONFIG_DIR；生成 CLAUDE.md 并链接 skills")
    parser.add_argument("--previous", help="--apply 时清理此本地 Git 版本独有的受管入口；不删除目录或登录态")
    parser.add_argument("--codex-global-source", choices=CODEX_GLOBAL_SOURCES, default="agents-md",
                        help="codex-main 的 GLOBAL 来源：agents-md 内嵌（默认）或 paseo-append-system-prompt")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--apply", action="store_true")
    modes.add_argument("--check", action="store_true")
    modes.add_argument("--preflight", metavar="TARGET_REV", help="切版本前只读预检本地 Git 目标版本")
    modes.add_argument("--check-installer-upgrade", metavar="TARGET_REV",
                       help="只读：旧版 checkout 与目标安装器同一实际根均 match 且投影一致；不写文件")
    modes.add_argument("--render-paseo-profile-prompts", nargs="+", metavar="GATEWAY",
                       help="只读：向 stdout 输出 <网关>-<六角色键> 的完整 Profile systemPrompt")
    modes.add_argument("--render-minis-role-prompts", action="store_true",
                       help="只读：向 stdout 输出六角色的名称及未经裁边的共用正文")
    args = parser.parse_args(argv)
    if args.previous and not args.apply:
        parser.error("--previous requires --apply")
    report = {"schemaVersion": 1, "mode": "apply" if args.apply else "check" if args.check else "preflight" if args.preflight
              else "check-installer-upgrade" if args.check_installer_upgrade
              else "render-paseo-profile-prompts" if args.render_paseo_profile_prompts
              else "render-minis-role-prompts" if args.render_minis_role_prompts else "plan",
              "actions": [], "errors": []}
    try:
        if args.render_minis_role_prompts:
            if not args.checkout.is_absolute():
                raise InstallError("checkout_must_be_absolute", args.checkout)
            values = role_prompt_values(args.checkout.resolve())
            print(json.dumps(values, ensure_ascii=False, indent=2, sort_keys=True))
            return 0
        if args.render_paseo_profile_prompts:
            if not args.checkout.is_absolute():
                raise InstallError("checkout_must_be_absolute", args.checkout)
            values = profile_prompt_values(args.checkout.resolve(), args.render_paseo_profile_prompts)
            print(json.dumps(values, ensure_ascii=False, indent=2, sort_keys=True))
            return 0
        if not args.checkout.is_absolute():
            raise InstallError("checkout_must_be_absolute", args.checkout)
        checkout, home = args.checkout.resolve(), args.home
        ends, codex_home, claude_home = tuple(args.ends), args.codex_home, args.claude_home
        if ends and all(end == "paseo" for end in ends):
            raise InstallError("retired_paseo_end_empty_selection", home)
        if args.codex_global_source != "agents-md" and ends != ("codex",):
            raise InstallError("codex_global_source_requires_codex_only", home)
        if not home.is_absolute() or ".." in home.parts:
            raise InstallError("home_must_be_absolute", home)
        if codex_home is not None:
            if ends != ("codex",) or not codex_home.is_absolute() or ".." in codex_home.parts:
                raise InstallError("invalid_native_codex_layout", codex_home)
            try:
                relative = codex_home.relative_to(home)
            except ValueError:
                raise InstallError("codex_home_outside_install_root", codex_home) from None
            if not relative.parts:
                raise InstallError("invalid_native_codex_layout", codex_home)
        if claude_home is not None or CLAUDE_END in ends:
            if ends != (CLAUDE_END,) or claude_home is None or not claude_home.is_absolute() \
                    or ".." in claude_home.parts:
                raise InstallError("invalid_claude_layout", claude_home or home)
            try:
                relative = claude_home.relative_to(home)
            except ValueError:
                raise InstallError("claude_home_outside_install_root", claude_home) from None
            if not relative.parts:
                raise InstallError("invalid_claude_layout", claude_home)
            if relative.parts[0] == ".luno":
                raise InstallError("claude_home_overlaps_managed_area", claude_home)
        tree = HomeTree(home)
        report.update(home=str(home), ends=list(ends), codexHome=str(codex_home) if codex_home else None)
        if claude_home is not None:
            report["claudeHome"] = str(claude_home)
        report.update(checkout=str(checkout), head=git_value(checkout, "rev-parse", "HEAD"),
                      trackedState="dirty" if git_value(checkout, "status", "--porcelain") else "clean")
        previous, previous_errors = [], []
        if args.previous:
            report["previousHead"], read = revision_reader(checkout, args.previous)
            previous, previous_errors = desired(checkout, home, tree, read, baseline=True, ends=ends,
                                                codex_home=codex_home,
                                                codex_global_source=args.codex_global_source,
                                                claude_home=claude_home)
        if args.check_installer_upgrade:
            errors = []
            if report["trackedState"] != "clean":
                errors.append({"code": "checkout_dirty", "path": str(checkout)})
            actions, upgrade_errors, binding = installer_upgrade(
                checkout, home, tree, args.check_installer_upgrade,
                ends, codex_home, args.codex_global_source, claude_home)
            errors.extend(upgrade_errors)
            report.update(previousHead=binding[0], targetHead=binding[1],
                          previousInstallerBlob=binding[2], targetInstallerBlob=binding[3])
        else:
            actions, errors = plan(checkout, home, tree, ends=ends, codex_home=codex_home,
                                   codex_global_source=args.codex_global_source, claude_home=claude_home)
        errors.extend(previous_errors)
        if args.previous and not registry_invalid(previous_errors):
            errors.extend(compatibility_errors(checkout, report["previousHead"], read, previous, actions))
        retired = []
        if args.preflight:
            if report["trackedState"] != "clean" or any(a["state"] != "match" for a in actions):
                errors.append({"code": "current_installation_not_clean", "path": str(checkout)})
            report["targetHead"], read = revision_reader(checkout, args.preflight)
            installed = actions
            candidate, candidate_errors = plan(checkout, home, tree, read, ends=ends,
                                               codex_home=codex_home,
                                               codex_global_source=args.codex_global_source,
                                               claude_home=claude_home)
            actions = candidate
            # 不可信的登记不参与兼容比较：历史基线的停止只属于 --previous，不能附到预检目标上。
            if not registry_invalid(candidate_errors):
                candidate_errors = candidate_errors + compatibility_errors(
                    checkout, report["targetHead"], read, candidate, installed)
            errors.extend(candidate_errors)
            # 双方登记都要可信才算退役：当前检出非法时不能给出退役预览。
            if not registry_invalid(errors):
                retired, cleanup_errors = retirements(installed, candidate, tree)
                errors.extend(cleanup_errors)
        elif args.previous:
            if report["trackedState"] != "clean":
                errors.append({"code": "checkout_dirty", "path": str(checkout)})
            if not registry_invalid(errors):
                retired, cleanup_errors = retirements(previous, actions, tree)
                errors.extend(cleanup_errors)
        report["residue"] = staging_residue(actions + previous, tree)
        report["retirements"] = [public_action(a) for a in retired]
        report["actions"] = [public_action(a) for a in actions]
        report["errors"] = errors
        if errors:
            report["status"], code = "blocked", 2
        elif args.apply:
            report["created"] = [public_action(a) for a in apply(actions, tree)]
            for action in retired:
                delete_retired(action, tree)
            actions, errors = plan(checkout, home, tree, ends=ends, codex_home=codex_home,
                                   codex_global_source=args.codex_global_source, claude_home=claude_home)
            report["actions"] = [public_action(a) for a in actions]
            report["errors"] = errors
            matched = not errors and all(a["state"] == "match" for a in actions)
            report["status"], code = ("completed", 0) if matched else ("different", 1)
        elif args.check_installer_upgrade:
            matched = not errors and all(a["state"] == "match" for a in actions)
            if matched:
                report["status"], code = "match", 0
            else:
                report["status"], code = ("blocked", 2) if errors else ("different", 1)
        elif args.check:
            matched = all(a["state"] == "match" for a in actions)
            report["status"], code = ("match", 0) if matched else ("different", 1)
        else:
            report["status"], code = "ready" if args.preflight else "planned", 0
    except InstallError as exc:
        report["status"] = "blocked"
        report["errors"].append({"code": exc.code, "path": exc.path})
        code = 2
    except (OSError, ValueError, KeyError) as exc:
        report["status"] = "error"
        report["errors"].append({"code": "install_error", "errorType": type(exc).__name__})
        code = 2
    finally:
        if "tree" in locals():
            tree.close()
    print(json.dumps(report, ensure_ascii=False))
    return code


if __name__ == "__main__":
    sys.exit(main())
