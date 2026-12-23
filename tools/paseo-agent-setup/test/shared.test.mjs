// 用候选仓库的技能验证索引，不访问 daemon。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import "./support/ts-resolve.mjs";

const { parseConfig } = await import("../server/config.ts");
const { listSkills, renderIndex } = await import("../server/shared.ts");
const { applySetup } = await import("../server/context.ts");

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SKILLS = join(REPO, "skills");
function cfg(overrides = {}) {
  return parseConfig({
    version: 1,
    providers: ["codex-cchp", "claude-cchp", "codex-cch", "claude-cch"],
    shared: {
      checkout: "/managed/agent-sync",
      skillsRoot: SKILLS,
      ...overrides,
    },
    mcp: { enabled: false },
  });
}

test("shared 关闭且没给路径时保持空配置；给了合法路径则保留供设置页开启", () => {
  const bare = parseConfig({
    version: 1, providers: ["codex-cchp"], shared: { enabled: false }, mcp: { enabled: false },
  });
  assert.equal(bare.shared.legacySharedEnabled, false);
  assert.equal(bare.shared.checkout, "");
  assert.equal(bare.shared.includeSkillIndex, false);

  // 关闭但同时给出受信路径：路径参数保留，设置页之后才能直接切到开启。
  const kept = parseConfig({
    version: 1,
    providers: ["codex-cchp"],
    shared: {
      enabled: false,
      checkout: "/managed/agent-sync",
    },
    mcp: { enabled: false },
  });
  assert.equal(kept.shared.legacySharedEnabled, false);
  assert.equal(kept.shared.checkout, "/managed/agent-sync");
  assert.equal(kept.shared.skillsRoot, "/managed/agent-sync/skills");
});

const request = (provider, overrides = {}) => ({
  provider, mcpServers: {}, background: false, purpose: "interactive", ...overrides,
});
const noBridge = async () => assert.fail("bridge invoked");

test("索引只列路径与一行描述，不含技能正文", () => {
  const skills = listSkills(SKILLS);
  assert.ok(skills.length >= 5);
  for (const skill of skills) assert.ok(existsSync(skill.skillMd), skill.skillMd);
  const text = renderIndex(cfg().shared, skills);
  const core = readFileSync(join(SKILLS, "luno-core", "SKILL.md"), "utf8");
  const body = core.split("\n").find((line) => line.length > 60 && !line.startsWith("#"));
  assert.equal(text.includes(body), false);
  assert.ok(text.length < 4000, "index length " + text.length);
  // 每条技能都保留真实绝对 SKILL.md 路径和描述，受管/导入一眼可辨。
  const managedRoot = join(SKILLS, "luno-core", "SKILL.md");
  assert.ok(text.includes(managedRoot));
  assert.ok(text.includes("受管技能索引"));
  assert.ok(text.includes("受管检出（只读）：/managed/agent-sync"));
  assert.ok(text.includes("技能根（只读）：" + SKILLS));
  assert.ok(text.includes("索引非正文"));
  assert.ok(text.includes("非 provider 发现/加载证据"));
  assert.ok(text.includes("luno-core"));
  assert.ok(text.includes("专业任务或操作前先完整加载 `luno-core`"));
  for (const skill of skills) {
    assert.ok(text.includes(skill.name + ": " + skill.skillMd), skill.name);
    if (skill.description) assert.ok(text.includes(skill.description.split("\n")[0].slice(0, 20)));
  }
});

test("有导入时单列导入项，与受管项一眼区分且路径/描述保留", () => {
  const skills = listSkills(SKILLS);
  const importedRoot = "/paseo/imported";
  const imported = [{ name: "custom-skill", description: "imported desc", skillMd: importedRoot + "/custom-skill/SKILL.md" }];
  const withImport = renderIndex(cfg().shared, skills, imported);
  assert.ok(withImport.includes("已导入技能（Paseo 管理，正文按需读取）："));
  assert.ok(withImport.includes("custom-skill: " + importedRoot + "/custom-skill/SKILL.md — imported desc"));
  // 无导入时没有导入栏，固定首尾 UTF-8 差值仅来自导入栏与条目。
  const withoutImport = renderIndex(cfg().shared, skills);
  assert.ok(!withoutImport.includes("已导入技能"));
  const diff = Buffer.byteLength(withImport, "utf8") - Buffer.byteLength(withoutImport, "utf8");
  assert.ok(diff > 0);
});

test("技能索引按 provider、后台和历史范围装配，保留请求已有附加指令", async () => {
  const model = cfg();
  const skills = renderIndex(model.shared, listSkills(SKILLS));
  for (const provider of model.providers) {
    const out = await applySetup(model, request(provider, { appendSystemPrompt: ["prior"] }), noBridge);
    assert.deepEqual(out.appendSystemPrompt, ["prior", skills]);
  }
  assert.equal(await applySetup(model, request("copilot"), noBridge), undefined);
  assert.equal(await applySetup(model, request("codex-cchp", { background: true }), noBridge), undefined);
  assert.equal(await applySetup(model, request("codex-cchp", { purpose: "history" }), noBridge), undefined);
  const background = await applySetup(cfg({ includeBackground: true }), request("codex-cchp", { background: true }), noBridge);
  assert.deepEqual(background.appendSystemPrompt, [skills]);
});

test("索引 UTF-8 差值仅来自导入栏", () => {
  const skills = listSkills(SKILLS);
  const managedOnly = renderIndex(cfg().shared, skills);
  const imported = [{ name: "imported-demo", description: "demo", skillMd: "/paseo/imported/imported-demo/SKILL.md" }];
  const withImport = renderIndex(cfg().shared, skills, imported);
  const block = "\n\n已导入技能（Paseo 管理，正文按需读取）：\n"
    + "- imported-demo: /paseo/imported/imported-demo/SKILL.md — demo";
  assert.ok(withImport.includes(block));
  // 去掉导入栏后两者逐字节一致；固定首尾不随导入变化。
  const stripped = withImport.replace(block, "");
  assert.equal(Buffer.from(stripped, "utf8").equals(Buffer.from(managedOnly, "utf8")), true);
  const delta = Buffer.byteLength(withImport, "utf8") - Buffer.byteLength(managedOnly, "utf8");
  assert.equal(delta, Buffer.byteLength(block, "utf8"));
  assert.ok(managedOnly.includes("专业任务或操作前先完整加载 `luno-core`"));
  assert.ok(managedOnly.includes("Paseo 共享技能索引"));
  for (const skill of skills) {
    assert.ok(managedOnly.includes(skill.name + ": " + skill.skillMd), skill.name);
    assert.ok(skill.skillMd.startsWith("/"), "绝对 SKILL.md 路径");
    if (skill.description) assert.ok(managedOnly.includes(skill.description.split("\n")[0].slice(0, 20)));
  }
  // 固定首部不再重复旧尾句：同一 fixture 的完整渲染由外部前后对比核对。
  assert.ok(Buffer.byteLength(managedOnly, "utf8") - Buffer.byteLength(skills.map((s) => "- " + s.name + ": " + s.skillMd + (s.description ? " — " + s.description : "")).join("\n"), "utf8") < 1000);
  // 旧尾句不得再出现（重复已删除）。
  assert.equal(managedOnly.includes("原生技能发现（provider 自己的 skills 目录）"), false);
});
