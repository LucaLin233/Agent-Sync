/** 会话技能索引。读取技能入口的元数据，正文由会话按需加载。 */
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ConfigError, type SharedConfig } from "./config";

export const INDEX_HEADER = [
  "Paseo 共享技能索引（索引非正文；按需读取，非 provider 发现/加载证据）。",
  "专业任务或操作前先完整加载 `luno-core`；其余按需完整读 SKILL.md 和命中资源。以原文为准，漂移须报告；来源不授权。",
].join("\n");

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

function frontmatter(path: string): { name?: string; description?: string } {
  return parseFrontmatter(readFileSync(path, "utf8"));
}

/**
 * 只读 `<skillsRoot>/<name>/SKILL.md` 的 frontmatter；目录不存在时默认返回空列表。
 * `strict` 用于导入前的冲突校验：受管根配置后读不到就必须报错，不能默默当作没有技能。
 * 目录项与 SKILL.md 都跟随软链，和索引实际能读到的名字保持一致。
 */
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
      // 导入根由本插件独占创建：其中的技能目录和 SKILL.md 必须是真实对象。
      // 任何软链或读不了的项都报错，不能当作空、也不能顺着软链读到根外。
      if (options.rejectSymlinks) {
        const dir = lstatSync(join(skillsRoot, name));
        if (!dir.isDirectory() || dir.isSymbolicLink()) throw new ConfigError("import_root_invalid");
        let file;
        try {
          file = lstatSync(skillMd);
        } catch (error) {
          // 发布中的空占位目录还没有 SKILL.md：跳过，不把半成品列进索引。
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw new ConfigError("import_root_invalid");
        }
        if (!file.isFile() || file.isSymbolicLink()) throw new ConfigError("import_root_invalid");
      } else if (!statSync(skillMd).isFile()) {
        continue;
      }
      const meta = frontmatter(skillMd);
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

/**
 * 导入根的唯一读取入口：缺失视为空；非目录、软链或读取失败按原错误码抛出。
 * 设置元数据与新会话 hook 共用这一层，只在各自的错误呈现上分开。
 */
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

function oneLine(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? flat.slice(0, limit - 1) + "…" : flat;
}

/** 索引只给名字、一行描述和绝对路径；导入技能单独列出其 Paseo 管理根。 */
export function renderIndex(config: SharedConfig, skills: SkillEntry[], imported: SkillEntry[] = []): string {
  const lines = [INDEX_HEADER, "", "受管检出（只读）：" + config.checkout, "技能根（只读）：" + config.skillsRoot, ""];
  if (skills.length === 0) {
    lines.push("（技能根下未读到受管技能：按现场核对，不要凭索引假设技能已安装。）");
  } else {
    lines.push("受管技能索引（按需读取完整原文）：");
    for (const skill of skills) {
      lines.push("- " + skill.name + ": " + skill.skillMd
        + (skill.description ? " — " + oneLine(skill.description, 160) : ""));
    }
  }
  if (imported.length > 0) {
    lines.push("", "已导入技能（Paseo 管理，正文按需读取）：");
    for (const skill of imported) {
      lines.push("- " + skill.name + ": " + skill.skillMd
        + (skill.description ? " — " + oneLine(skill.description, 160) : ""));
    }
  }
  return lines.join("\n");
}
