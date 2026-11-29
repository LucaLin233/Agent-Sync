/**
 * 共享启动上下文：只读受管检出里的既有产物，不新增规则副本。
 *
 * 开启时它是硬门槛：原文不可读、超限、UTF-8 不合法、哈希不符，或它不像一份
 * 已渲染的启动件（缺角色启动段/职责段锚点），都抛错阻止该新会话启动。
 * 静默跳过会让撤掉旧家目录入口后规则凭空消失，这比启动失败更危险。
 */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ConfigError, type SharedConfig } from "./config";

/** 已渲染启动件的两个必备锚点：任一缺失说明这不是可用的启动件。 */
export const STARTUP_ANCHOR = "仅当前会话角色为 LUNO 时适用本段。你";
export const ROLE_BLOCK_ANCHOR = "创建会话时可能经启动信道注入角色来源";

export const INDEX_HEADER = [
  "Paseo 共享技能索引（paseo-agent-setup 注入；正文只在受管检出维护，本段不含技能全文）。",
  "加载顺序：先加载 `luno-core` 入口；其他技能只在任务命中时按下面的路径读取完整 SKILL.md 及其 references。",
  "索引不是正文：不得用索引摘要代替被引用文件的原文；索引与实际文件不符时以文件为准并报告漂移。",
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
  lines.push(
    "",
    "原生技能发现（provider 自己的 skills 目录）与这里的按需读取是两件事："
      + "索引只说明受管真源在哪，不证明 provider 已自动加载，也不替代读取时的原文校验。",
  );
  return lines.join("\n");
}

export type StartupFailure = "missing" | "too_large" | "sha_mismatch" | "not_utf8" | "anchor_missing";

/**
 * 读并校验已渲染启动件；任何不确定都抛 ConfigError，由 hook 让该次 open 失败。
 */
export function readStartup(config: SharedConfig): string {
  let info;
  try {
    info = statSync(config.startupArtifact);
  } catch {
    throw new ConfigError("startup_missing");
  }
  if (!info.isFile()) throw new ConfigError("startup_missing");
  if (info.size > config.maxStartupBytes) throw new ConfigError("startup_too_large");
  let bytes: Buffer;
  try {
    bytes = readFileSync(config.startupArtifact);
  } catch {
    throw new ConfigError("startup_missing");
  }
  if (config.startupSha256 && createHash("sha256").update(bytes).digest("hex") !== config.startupSha256) {
    throw new ConfigError("startup_sha_mismatch");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ConfigError("startup_not_utf8");
  }
  // 锚点检查：确认这确实是渲染过的启动件，而不是被截断或替换成别的文件。
  if (!text.includes(ROLE_BLOCK_ANCHOR) || !text.includes(STARTUP_ANCHOR)) {
    throw new ConfigError("startup_anchor_missing");
  }
  return text;
}
