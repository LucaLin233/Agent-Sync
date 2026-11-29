// 共享块：只读候选仓库自身产物做夹具，不访问 daemon。
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = `
export async function resolve(specifier, context, next) {
  try { return await next(specifier, context); }
  catch (error) {
    if (specifier.startsWith(".") && !/\\.[cm]?[jt]sx?$/.test(specifier)) return next(specifier + ".ts", context);
    throw error;
  }
}`;
register(`data:text/javascript,${encodeURIComponent(HOOK)}`);

const { parseConfig, ConfigError } = await import("../server/config.ts");
const { listSkills, renderIndex, readStartup } = await import("../server/shared.ts");
const { applySetup } = await import("../server/context.ts");

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SKILLS = join(REPO, "skills");
const STARTUP = join(REPO, "prompt", "LUNO.md");

// 候选仓库的 prompt/LUNO.md 没有渲染锚点；测试时拼一份等价结构到临时文件。
async function renderedStartup(root) {
  // 每个用例用同一路径生成，避免夹具路径分散。
  const body = readFileSync(STARTUP, "utf8");
  const path = join(root, "AGENTS.md");
  await writeFile(path,
    "创建会话时可能经启动信道注入角色来源：占位。\n\n"
    + "仅当前会话角色为 LUNO 时适用本段。你" + body.replace(/^你是 LUNO，/, "") );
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
});

let scratch;
function tmpdirLocal() {
  scratch ??= "/tmp";
  return scratch;
}

test("四个 provider 拿到同一段；未列出或后台默认不注入", async () => {
  const root = await mkdtemp(join(tmpdir(), "setup-shared-"));
  try {
    await renderedStartup(root);
    const model = cfg(root);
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
    // 超限
    assert.throws(() => readStartup(cfg(root, { startupArtifact: good, maxStartupBytes: 1024 }).shared),
      (e) => e instanceof ConfigError && e.code === "startup_too_large");
    // 通过 applySetup 时异常必须冒泡，让该次 open 失败
    await assert.rejects(() => applySetup(cfg(root, { startupArtifact: join(root, "nope.md") }),
      request("codex-cchp"), noBridge), { code: "startup_missing" });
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
