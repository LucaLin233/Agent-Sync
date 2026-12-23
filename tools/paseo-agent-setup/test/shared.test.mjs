// 共享块：只读候选仓库自身产物做夹具，不访问 daemon。
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import "./support/ts-resolve.mjs";

const { parseConfig, ConfigError } = await import("../server/config.ts");
const { listSkills, renderIndex, readStartup, STARTUP_ANCHOR, LEGACY_STARTUP_ANCHOR, ROLE_BLOCK_ANCHOR } = await import("../server/shared.ts");
const { applySetup } = await import("../server/context.ts");

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SKILLS = join(REPO, "skills");
// 真实渲染入口：插件读取的就是 `link-install.py --render-paseo-startup-artifact` 的输出。
// 只在正控调用一次，小负例用就地最小夹具，不复制渲染逻辑。
let realArtifact;
function renderedArtifact() {
  if (realArtifact === undefined) {
    const run = spawnSync("python3", [
      "-B", join(REPO, "tools", "link-install.py"), "--checkout", REPO, "--render-paseo-startup-artifact",
    ], { encoding: "utf8" });
    if (run.error || run.status !== 0) throw new Error("render-paseo-startup-artifact failed: " + (run.error ?? run.stderr));
    realArtifact = run.stdout;
  }
  return realArtifact;
}

// 小负例夹具：只保留两个读取锚点，不手拼职责段正文。
async function renderedStartup(root) {
  const path = join(root, "AGENTS.md");
  await writeFile(path, ROLE_BLOCK_ANCHOR + "：占位。\n\n" + STARTUP_ANCHOR + "职责段。\n");
  return path;
}

function cfg(root, overrides = {}) {
  return parseConfig({
    version: 1,
    providers: ["codex-cchp", "claude-cchp", "codex-cch", "claude-cch"],
    shared: {
      enabled: true,
      checkout: "/managed/agent-sync",
      skillsRoot: SKILLS,
      startupArtifact: join(root, "AGENTS.md"),
      ...overrides,
    },
    mcp: { enabled: false },
  });
}

test("shared 关闭且没给路径时保持空配置；给了合法路径则保留供设置页开启", () => {
  const bare = parseConfig({
    version: 1, providers: ["codex-cchp"], shared: { enabled: false }, mcp: { enabled: false },
  });
  assert.equal(bare.shared.enabled, false);
  assert.equal(bare.shared.checkout, "");
  assert.equal(bare.shared.startupArtifact, "");
  assert.equal(bare.shared.includeSkillIndex, false);

  // 关闭但同时给出受信路径：路径参数保留，设置页之后才能直接切到开启。
  const kept = parseConfig({
    version: 1,
    providers: ["codex-cchp"],
    shared: {
      enabled: false,
      checkout: "/managed/agent-sync",
      startupArtifact: "/tmp/kept-AGENTS.md",
    },
    mcp: { enabled: false },
  });
  assert.equal(kept.shared.enabled, false);
  assert.equal(kept.shared.checkout, "/managed/agent-sync");
  assert.equal(kept.shared.startupArtifact, "/tmp/kept-AGENTS.md");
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
  const text = renderIndex(cfg(tmpdirLocal()).shared, skills);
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
  const withImport = renderIndex(cfg(tmpdirLocal()).shared, skills, imported);
  assert.ok(withImport.includes("已导入技能（Paseo 管理，正文按需读取）："));
  assert.ok(withImport.includes("custom-skill: " + importedRoot + "/custom-skill/SKILL.md — imported desc"));
  // 无导入时没有导入栏，固定首尾 UTF-8 差值仅来自导入栏与条目。
  const withoutImport = renderIndex(cfg(tmpdirLocal()).shared, skills);
  assert.ok(!withoutImport.includes("已导入技能"));
  const diff = Buffer.byteLength(withImport, "utf8") - Buffer.byteLength(withoutImport, "utf8");
  assert.ok(diff > 0);
});

let scratch;
function tmpdirLocal() {
  scratch ??= "/tmp";
  return scratch;
}

test("四个 provider 拿到同一段；未列出或后台默认不注入", async () => {
  const root = await mkdtemp(join(tmpdir(), "setup-shared-"));
  try {
    const artifact = join(root, "AGENTS.md");
    await writeFile(artifact, renderedArtifact());
    const model = cfg(root, { startupArtifact: artifact });
    const seen = [];
    for (const provider of model.providers) {
      const out = await applySetup(model, request(provider), noBridge);
      assert.ok(out, provider);
      assert.equal(out.appendSystemPrompt.length, 2);
      seen.push(out.appendSystemPrompt.join("\n"));
    }
    assert.equal(new Set(seen).size, 1);
    assert.equal((await applySetup(model, request("copilot"), noBridge)), undefined);
    assert.equal((await applySetup(model, request("codex-cchp", { background: true }), noBridge)), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("真实渲染件经插件注入：职责段只由总控调度限定，回复风格段不受限定", async () => {
  const root = await mkdtemp(join(tmpdir(), "setup-shared-real-"));
  try {
    const artifact = join(root, "AGENTS.md");
    const text = renderedArtifact();
    await writeFile(artifact, text);
    const out = await applySetup(cfg(root, { startupArtifact: artifact }), request("codex-cchp"), noBridge);
    assert.equal(out.appendSystemPrompt[0], text, "插件注入的就是真实渲染件字节");
    const injected = out.appendSystemPrompt[0];
    // 期望改写从 prompt/DISPATCH.md 现读，不抄规则正文：限定句只替换唯一职责段行首。
    const source = readFileSync(join(REPO, "prompt", "DISPATCH.md"), "utf8");
    const dutyLine = source.split("\n").find((line) => line.startsWith("你是总控调度，"));
    assert.ok(dutyLine, "prompt/DISPATCH.md 缺少职责段行首");
    const dutyAt = source.indexOf(dutyLine);
    const before = source.slice(0, dutyAt);
    const after = source.slice(dutyAt + dutyLine.length);
    const styleParagraph = before.trimEnd().split("\n\n").at(-1);
    assert.ok(styleParagraph && before.startsWith(styleParagraph), "职责段前的回复风格段应完整保留");
    // 渲染件把职责段行首「你是总控调度，」换成限定句（限定句末已含「你」），
    // 期望值保留原行首之后的主体，不另拼一份正文。
    const rewritten = STARTUP_ANCHOR + dutyLine.slice("你是总控调度，".length);
    const placement = (value) => value.includes(styleParagraph + "\n\n" + rewritten)
      && value.indexOf(styleParagraph) < value.indexOf(STARTUP_ANCHOR)
      && value.endsWith(after);
    // 自检：限定句错放到回复风格段之前，或职责段行首未改写，这组判据都必须为假。
    assert.equal(placement(rewritten + "\n\n" + styleParagraph + "\n\n" + after), false,
      "限定句错放到风格段之前须被拒绝");
    assert.equal(placement(styleParagraph + "\n\n" + dutyLine + "\n\n" + after), false,
      "职责段行首未改写须被拒绝");
    assert.equal(injected.split(STARTUP_ANCHOR).length - 1, 1, "限定句只出现一次");
    assert.ok(placement(injected), "限定句紧接职责段主体，回复风格段在其前且不改写");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("原文不可读、超限、哈希或锚不符时阻止启动（抛错而非静默）", async () => {
  const root = await mkdtemp(join(tmpdir(), "setup-shared-"));
  try {
    await writeFile(join(root, "AGENTS.md"), "只是一段普通文本，没有启动锚点。\n");
    assert.throws(() => readStartup(cfg(root).shared), (e) => e instanceof ConfigError && e.code === "startup_anchor_missing");
    // 不可读
    assert.throws(() => readStartup(cfg(root, { startupArtifact: join(root, "nope.md") }).shared),
      (e) => e instanceof ConfigError && e.code === "startup_missing");
    // 哈希不符
    const good = await renderedStartup(root);
    assert.throws(() => readStartup(cfg(root, { startupArtifact: good, startupSha256: "0".repeat(64) }).shared),
      (e) => e instanceof ConfigError && e.code === "startup_sha_mismatch");
    // 哈希相符时通过
    const sha = createHash("sha256").update(readFileSync(good)).digest("hex");
    assert.ok(readStartup(cfg(root, { startupArtifact: good, startupSha256: sha }).shared).length > 0);
    // 超限：小负例夹具本身不到 1 KiB，补足到阈值之上再验大小门槛。
    const large = join(root, "large.md");
    await writeFile(large, ROLE_BLOCK_ANCHOR + "：占位。\n\n" + STARTUP_ANCHOR + "职责段。" + "x".repeat(2048));
    assert.throws(() => readStartup(cfg(root, { startupArtifact: large, maxStartupBytes: 1024 }).shared),
      (e) => e instanceof ConfigError && e.code === "startup_too_large");
    // 通过 applySetup 时异常必须冒泡，让该次 open 失败
    await assert.rejects(() => applySetup(cfg(root, { startupArtifact: join(root, "nope.md") }),
      request("codex-cchp"), noBridge), { code: "startup_missing" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("旧 LUNO 启动件在升级窗口仍可读取；新旧锚点并存或错配阻断", async () => {
  const root = await mkdtemp(join(tmpdir(), "setup-shared-legacy-"));
  try {
    const legacy = join(root, "legacy.md");
    await writeFile(legacy, ROLE_BLOCK_ANCHOR + "：占位。\n\n" + LEGACY_STARTUP_ANCHOR + "职责段。\n");
    assert.ok(readStartup(cfg(root, { startupArtifact: legacy }).shared).includes(LEGACY_STARTUP_ANCHOR));
    const conflict = join(root, "conflict.md");
    await writeFile(conflict, ROLE_BLOCK_ANCHOR + "：占位。\n\n" + STARTUP_ANCHOR + "新。\n\n"
      + LEGACY_STARTUP_ANCHOR + "旧。\n");
    assert.throws(() => readStartup(cfg(root, { startupArtifact: conflict }).shared),
      (e) => e instanceof ConfigError && e.code === "startup_anchor_missing");
    const wrong = join(root, "wrong.md");
    await writeFile(wrong, ROLE_BLOCK_ANCHOR + "：占位。\n\n仅当前会话角色为审查时适用本段。你。\n");
    assert.throws(() => readStartup(cfg(root, { startupArtifact: wrong }).shared),
      (e) => e instanceof ConfigError && e.code === "startup_anchor_missing");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("可单独关闭技能索引，只留启动件", async () => {
  const root = await mkdtemp(join(tmpdir(), "setup-shared-"));
  try {
    await renderedStartup(root);
    const model = cfg(root, { includeSkillIndex: false });
    const out = await applySetup(model, request("claude-cchp", { appendSystemPrompt: ["previous"] }), noBridge);
    assert.equal(out.appendSystemPrompt.length, 2);
    assert.equal(out.appendSystemPrompt[0], "previous");
    assert.doesNotMatch(out.appendSystemPrompt[1], /Paseo 共享技能索引/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("真实渲染器：无导入五技能与有导入两种固定首尾的 UTF-8 差值仅来自导入栏", () => {
  const skills = listSkills(SKILLS);
  assert.equal(skills.length, 5);
  const managedOnly = renderIndex(cfg(tmpdirLocal()).shared, skills);
  const imported = [{ name: "imported-demo", description: "demo", skillMd: "/paseo/imported/imported-demo/SKILL.md" }];
  const withImport = renderIndex(cfg(tmpdirLocal()).shared, skills, imported);
  const block = "\n\n已导入技能（Paseo 管理，正文按需读取）：\n"
    + "- imported-demo: /paseo/imported/imported-demo/SKILL.md — demo";
  assert.ok(withImport.includes(block));
  // 去掉导入栏后两者逐字节一致；固定首尾不随导入变化。
  const stripped = withImport.replace(block, "");
  assert.equal(Buffer.from(stripped, "utf8").equals(Buffer.from(managedOnly, "utf8")), true);
  const delta = Buffer.byteLength(withImport, "utf8") - Buffer.byteLength(managedOnly, "utf8");
  assert.equal(delta, Buffer.byteLength(block, "utf8"));
  // 两开关单独/同时由 applySetup 覆盖，核心触发固定存在于索引首部。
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
