/** 会话技能目录的可选读取边界：只读 SKILL.md 元数据，不含渲染与配置合并。 */
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ConfigError } from "./config";

export interface SkillEntry {
  name: string;
  description: string;
  skillMd: string;
}

/** 只解析 YAML frontmatter 里的 name/description；不带完整 YAML 依赖。接受 CRLF。 */
export function parseFrontmatter(raw: string): { name?: string; description?: string } {
  const text = raw.replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return {};
  const end = text.indexOf("\n---", 4);
  if (end < 0) return {};
  const out: { name?: string; description?: string } = {};
  for (const line of text.slice(4, end).split("\n")) {
    const match = /^(name|description):[ \t]*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[match[1] as "name" | "description"] = value;
  }
  return out;
}

/** 只读 `<skillsRoot>/<name>/SKILL.md` 的 frontmatter；目录不存在时默认返回空列表。 */
export function listSkills(
  skillsRoot: string,
  options: { strict?: boolean; rejectSymlinks?: boolean } = {},
): SkillEntry[] {
  let names: string[];
  try {
    names = readdirSync(skillsRoot).sort();
  } catch {
    if (options.strict) throw new ConfigError("skills_root_unreadable");
    return [];
  }
  const entries: SkillEntry[] = [];
  for (const name of names) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) continue;
    const skillMd = join(skillsRoot, name, "SKILL.md");
    try {
      if (options.rejectSymlinks) {
        const dir = lstatSync(join(skillsRoot, name));
        if (!dir.isDirectory() || dir.isSymbolicLink()) throw new ConfigError("import_root_invalid");
        let file;
        try {
          file = lstatSync(skillMd);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw new ConfigError("import_root_invalid");
        }
        if (!file.isFile() || file.isSymbolicLink()) throw new ConfigError("import_root_invalid");
      } else if (!statSync(skillMd).isFile()) {
        continue;
      }
      const meta = parseFrontmatter(readFileSync(skillMd, "utf8"));
      entries.push({ name: meta.name ?? name, description: meta.description ?? "", skillMd });
    } catch (error) {
      if (options.rejectSymlinks) {
        throw error instanceof ConfigError ? error : new ConfigError("import_root_invalid");
      }
      continue;
    }
  }
  return entries;
}

/** 导入根的唯一读取入口：缺失视为空；非目录、软链或读取失败按原错误码抛出。 */
export function readImportedSkills(importedRoot: string): SkillEntry[] {
  let info;
  try {
    info = lstatSync(importedRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ConfigError("import_root_unreadable");
  }
  if (!info.isDirectory() || info.isSymbolicLink()) throw new ConfigError("import_root_invalid");
  return listSkills(importedRoot, { strict: true, rejectSymlinks: true });
}
