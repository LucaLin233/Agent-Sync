/**
 * 从公开链接取得技能包并写入 Paseo 管理目录。导入只保存文件，不执行包内脚本。
 */
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ConfigError } from "./config";
import { listSkills, parseFrontmatter } from "./shared";
import { downloadSkill, type PackageFile } from "./skill-links";
import { SKILL_NAME } from "../shared/settings";

export interface ImportedSkill {
  name: string;
  path: string;
  files: number;
}

export const MAX_FILES = 100;
export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_TOTAL_BYTES = 1024 * 1024;
const MAX_PATH = 512;

/** 相对路径只允许普通目录段；绝对路径、`..`、空段、反斜杠与 NUL 一律拒绝。 */
function checkedRelativePath(raw: string): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_PATH || raw.includes("\0")
      || raw.includes("\\") || raw.startsWith("/")) {
    throw new ConfigError("path_invalid");
  }
  const segments = raw.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new ConfigError("path_invalid");
  }
  return segments.join("/");
}

function checkedFiles(files: PackageFile[]): PackageFile[] {
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES) {
    throw new ConfigError("files_count_invalid");
  }
  const seen = new Set<string>();
  // 大小写不敏感的文件系统上 `A.md` 与 `a.md` 是同一个文件；一并拒绝。
  const folded = new Set<string>();
  let total = 0;
  const out: PackageFile[] = [];
  for (const file of files) {
    const path = checkedRelativePath(file.path);
    if (seen.has(path) || folded.has(path.toLowerCase())) throw new ConfigError("path_duplicate");
    seen.add(path);
    folded.add(path.toLowerCase());
    if (typeof file.content !== "string") throw new ConfigError("content_invalid");
    const bytes = Buffer.byteLength(file.content, "utf8");
    if (bytes > MAX_FILE_BYTES) throw new ConfigError("file_too_large");
    total += bytes;
    if (total > MAX_TOTAL_BYTES) throw new ConfigError("package_too_large");
    out.push({ path, content: file.content });
  }
  if (!seen.has("SKILL.md")) throw new ConfigError("skill_md_missing");
  // 一个路径不能既是文件又是另一个路径的目录。
  for (const path of seen) {
    const segments = path.split("/");
    for (let index = 1; index < segments.length; index += 1) {
      if (seen.has(segments.slice(0, index).join("/"))) throw new ConfigError("path_conflict");
    }
  }
  return out;
}

/**
 * 建导入根并锁定它本身：父目录允许是用户自己的软链 home（经 stat 跟随），
 * 但导入根必须排他创建后用 lstat 确认是非软链真实目录，防止被替换后写到根外。
 */
async function ensureImportedRoot(importedRoot: string): Promise<void> {
  const parent = dirname(importedRoot);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  let info;
  try {
    info = await lstat(parent);
  } catch {
    throw new ConfigError("import_root_invalid");
  }
  if (!info.isDirectory()) throw new ConfigError("import_root_invalid");
  try {
    await mkdir(importedRoot, { recursive: false, mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw new ConfigError("import_root_invalid");
  }
  await assertRealDirectory(importedRoot);
}

async function assertRealDirectory(path: string): Promise<void> {
  let info;
  try {
    info = await lstat(path);
  } catch {
    throw new ConfigError("import_root_invalid");
  }
  if (!info.isDirectory() || info.isSymbolicLink()) throw new ConfigError("import_root_invalid");
}

async function effectiveNames(root: string): Promise<Set<string>> {
  const names = new Set<string>();
  for (const skill of listSkills(root, { strict: true })) names.add(skill.name);
  let entries;
  try {
    entries = await readdir(root);
  } catch {
    throw new ConfigError("skills_root_unreadable");
  }
  for (const entry of entries) {
    if (entry.startsWith(".lock-") || entry.startsWith(".staging-") || entry.startsWith(".remove-")) continue;
    names.add(entry);
  }
  return names;
}

/** 核心技能名始终保留，导入不能遮蔽。 */
const CORE_NAMES = new Set(["luno-core"]);

async function lockSkill(importedRoot: string, name: string): Promise<string> {
  const lock = join(importedRoot, ".lock-" + name);
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new ConfigError("skill_import_busy");
  }
  return lock;
}

async function assertUnmanaged(managedRoot: string, name: string): Promise<void> {
  if (CORE_NAMES.has(name) || (managedRoot && (await effectiveNames(managedRoot)).has(name))) {
    throw new ConfigError("skill_conflicts_with_managed");
  }
}

/**
 * 校验完全部文件后集中落盘：先在私有根的同盘独占暂存目录写完，再以
 * 排他发布锁占住同名，最后整目录一次 rename 到最终位置。任何失败都只留下
 * 可删的暂存目录，不会让可见目录出现半包。
 */
export async function importSkill(input: {
  managedRoot: string;
  importedRoot: string;
  url: string;
}): Promise<ImportedSkill> {
  const files = checkedFiles(await downloadSkill(input.url));
  const skillMd = files.find((file) => file.path === "SKILL.md")!;
  const meta = parseFrontmatter(skillMd.content);
  if (!meta.name || !SKILL_NAME.safeParse(meta.name).success) throw new ConfigError("skill_name_invalid");
  const name = meta.name;
  const target = join(input.importedRoot, name);

  await ensureImportedRoot(input.importedRoot);
  await assertUnmanaged(input.managedRoot, name);
  const lock = await lockSkill(input.importedRoot, name);
  let staging: string | undefined;
  let reservedTarget = false;
  try {
    if ((await effectiveNames(input.importedRoot)).has(name)) throw new ConfigError("skill_exists");
    staging = await mkdtemp(join(input.importedRoot, ".staging-"));
    for (const file of files) {
      const destination = join(staging, file.path);
      await mkdir(join(destination, ".."), { recursive: true, mode: 0o700 });
      await writeFile(destination, file.content, { flag: "wx", mode: 0o600 });
    }
    try {
      await mkdir(target, { recursive: false, mode: 0o700 });
      reservedTarget = true;
    } catch (error) {
      throw new ConfigError((error as NodeJS.ErrnoException).code === "EEXIST"
        ? "skill_exists" : "import_root_invalid");
    }
    try {
      await rename(staging, target);
    } catch (error) {
      if (["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) {
        reservedTarget = false;
        throw new ConfigError("skill_exists");
      }
      throw error;
    }
    staging = undefined;
    reservedTarget = false;
    return { name, path: target, files: files.length };
  } finally {
    if (staging !== undefined) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    if (reservedTarget) await rmdir(target).catch(() => undefined);
    await rmdir(lock);
  }
}

/** 先把完整技能移出索引，再删除该导入副本。 */
export async function removeSkill(input: {
  managedRoot: string;
  importedRoot: string;
  name: string;
}): Promise<{ name: string }> {
  const { managedRoot, importedRoot, name } = input;
  if (!SKILL_NAME.safeParse(name).success) throw new ConfigError("skill_name_invalid");
  await assertUnmanaged(managedRoot, name);
  await assertRealDirectory(dirname(importedRoot));
  await assertRealDirectory(importedRoot);
  const lock = await lockSkill(importedRoot, name);
  const target = join(importedRoot, name);
  const skillMd = join(target, "SKILL.md");
  try {
    const directory = await lstat(target).catch(() => undefined);
    const file = directory?.isDirectory() ? await lstat(skillMd).catch(() => undefined) : undefined;
    if (!directory?.isDirectory() || !file?.isFile() || file.size > MAX_FILE_BYTES
        || (await realpath(target)) !== join(await realpath(importedRoot), name)
        || parseFrontmatter(await readFile(skillMd, "utf8")).name !== name) {
      throw new ConfigError("skill_not_imported");
    }
    const quarantine = await mkdtemp(join(importedRoot, ".remove-"));
    try {
      const current = await lstat(target);
      if (current.dev !== directory.dev || current.ino !== directory.ino) {
        throw new ConfigError("skill_not_imported");
      }
      await rename(target, join(quarantine, "skill"));
    } catch (error) {
      await rmdir(quarantine);
      throw error;
    }
    try {
      await rm(quarantine, { recursive: true });
    } catch {
      throw new ConfigError("skill_cleanup_failed");
    }
    return { name };
  } finally {
    await rmdir(lock);
  }
}

export async function listImported(importedRoot: string) {
  let info;
  try {
    info = await lstat(importedRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ConfigError("import_root_unreadable");
  }
  if (!info.isDirectory() || info.isSymbolicLink()) throw new ConfigError("import_root_invalid");
  return listSkills(importedRoot, { strict: true, rejectSymlinks: true });
}
