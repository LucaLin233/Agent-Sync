/**
 * 共享启动上下文：只读受管检出里的既有产物，不新增规则副本。
 *
 * 开启时它是硬门槛：原文不可读、超限、UTF-8 不合法、哈希不符，或它不像一份
 * 已渲染的启动件（缺角色启动段/职责段锚点），都抛错阻止该新会话启动。
 * 静默跳过会让撤掉旧家目录入口后规则凭空消失，这比启动失败更危险。
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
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

function frontmatter(path: string): { name?: string; description?: string } {
  const text = readFileSync(path, "utf8");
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

/** 只读 <skillsRoot>/<name>/SKILL.md 的 frontmatter；目录不存在时返回空列表。 */
export function listSkills(skillsRoot: string): SkillEntry[] {
  let names: string[];
  try {
    names = readdirSync(skillsRoot).sort();
  } catch {
    return [];
  }
  const entries: SkillEntry[] = [];
  for (const name of names) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) continue;
    const skillMd = join(skillsRoot, name, "SKILL.md");
    try {
      if (!statSync(skillMd).isFile()) continue;
      const meta = frontmatter(skillMd);
      entries.push({ name: meta.name ?? name, description: meta.description ?? "", skillMd });
    } catch {
      continue;
    }
  }
  return entries;
}

function oneLine(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? flat.slice(0, limit - 1) + "…" : flat;
}

/** 索引只给名字、一行描述和绝对路径。 */
export function renderIndex(config: SharedConfig, skills: SkillEntry[]): string {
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
