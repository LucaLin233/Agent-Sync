// 两个独立开关、共享正文自定义、技能导入与索引过滤的行为覆盖。
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile, rm } from "node:fs/promises";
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

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SKILLS = join(REPO, "skills");
const { parseConfig } = await import("../server/config.ts");
const { resolveSettings, setupMetadata, effectiveSettings } = await import("../server/overlay.ts");
const { applySetup } = await import("../server/context.ts");
const { importSkill, removeSkill, listImported } = await import("../server/skills.ts");
const { importSkillRpc, removeSkillRpc } = await import("../shared/import.ts");

const STARTUP = "创建会话时可能经启动信道注入角色来源：占位。\n\n仅当前会话角色为 LUNO 时适用本段。你测试正文。";
const request = (provider = "codex-cchp", overrides = {}) => ({
  provider, mcpServers: {}, appendSystemPrompt: [], background: false, purpose: "interactive", ...overrides,
});
const noBridge = async () => assert.fail("bridge invoked");

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "setup-features-"));
  const startup = join(root, "startup.md");
  await writeFile(startup, STARTUP);
  const importedRoot = join(root, "imported");
  const base = parseConfig({
    version: 1,
    providers: ["codex-cchp"],
    shared: { enabled: true, checkout: "/managed/agent-sync", skillsRoot: SKILLS, startupArtifact: startup },
    mcp: { enabled: false },
  });
  const baseWithImport = { ...base, shared: { ...base.shared, importedSkillsRoot: importedRoot } };
  return { root, base: baseWithImport, importedRoot, startup };
}

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const TREE = "89abcdef0123456789abcdef0123456789abcdef";
const COMMIT_URL = "https://api.github.com/repos/o/r/commits/main";
const TREE_URL = `https://api.github.com/repos/o/r/git/trees/${TREE}?recursive=1`;
const RAW_PREFIX = `https://raw.githubusercontent.com/o/r/${COMMIT}/`;

function snapshotFetch(tree, files, commit = COMMIT) {
  return async (input, options) => {
    assert.equal(options.redirect, "error");
    const url = String(input);
    if (url === COMMIT_URL) return Response.json({ sha: commit, commit: { tree: { sha: TREE } } });
    if (url === TREE_URL) return Response.json({ tree });
    const prefix = `https://raw.githubusercontent.com/o/r/${commit}/`;
    if (url.startsWith(prefix)) {
      const path = decodeURIComponent(url.slice(prefix.length));
      if (Object.hasOwn(files, path)) return new Response(files[path]);
    }
    return new Response("not found", { status: 404 });
  };
}

test("四种开关组合：启动与索引互不读取，两开保持启动在前", async () => {
  const { root, base, startup } = await fixture();
  try {
    const both = resolveSettings(base, { sharedEnabled: true, skillsEnabled: true, sharedPrompt: "自定义启动" }).config;
    const two = await applySetup(both, request(), noBridge);
    assert.deepEqual(two.appendSystemPrompt, ["自定义启动", two.appendSystemPrompt[1]]);
    assert.match(two.appendSystemPrompt[1], /Paseo 共享技能索引/);

    const startupOnly = resolveSettings(base, { sharedEnabled: true, skillsEnabled: false }).config;
    const one = await applySetup(startupOnly, request(), noBridge);
    assert.equal(one.appendSystemPrompt.length, 1);
    assert.doesNotMatch(one.appendSystemPrompt[0], /Paseo 共享技能索引/);
    assert.equal(one.appendSystemPrompt[0], readFileSync(startup, "utf8"));

    // 只开启动时不枚举技能目录：技能根读不到也不影响启动件注入。
    const startupOnlyBrokenSkills = {
      ...startupOnly, shared: { ...startupOnly.shared, skillsRoot: join(root, "no-skills") },
    };
    const onlyStartup = await applySetup(startupOnlyBrokenSkills, request(), noBridge);
    assert.equal(onlyStartup.appendSystemPrompt.length, 1);

    const indexOnly = resolveSettings(base, { sharedEnabled: false, skillsEnabled: true }).config;
    // 启动件不可读也不影响索引单开。
    const broken = { ...indexOnly, shared: { ...indexOnly.shared, startupArtifact: join(root, "missing.md") } };
    const idx = await applySetup(broken, request(), noBridge);
    assert.equal(idx.appendSystemPrompt.length, 1);
    assert.match(idx.appendSystemPrompt[0], /Paseo 共享技能索引/);

    // 受管根配置后读不到：索引单开时也必须报错，不能默默当空索引。
    const brokenManaged = { ...indexOnly, shared: { ...indexOnly.shared, skillsRoot: join(root, "no-managed") } };
    await assert.rejects(() => applySetup(brokenManaged, request(), noBridge), { code: "skills_root_unreadable" });

    const off = resolveSettings(base, { sharedEnabled: false, skillsEnabled: false }).config;
    assert.equal(await applySetup(off, request(), noBridge), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("旧设置没有新字段：索引仍跟随共享启动与受信 includeSkillIndex", async () => {
  const { root, base } = await fixture();
  try {
    const on = resolveSettings(base, { sharedEnabled: true }).config.shared;
    assert.equal(on.enabled, true);
    assert.equal(on.includeSkillIndex, true);
    const pairedOff = resolveSettings(base, { sharedEnabled: false }).config.shared;
    assert.equal(pairedOff.enabled, false);
    assert.equal(pairedOff.includeSkillIndex, false);
    // 现役保存的 includeSkillIndex=true 仍能通过 schema。
    const legacy = resolveSettings(base, { sharedEnabled: true, includeSkillIndex: true }).config.shared;
    assert.equal(legacy.includeSkillIndex, true);
    // 旧版保存过 includeSkillIndex=false 时，共享开、索引仍关。
    const legacyOff = resolveSettings(base, { sharedEnabled: true, includeSkillIndex: false }).config.shared;
    assert.equal(legacyOff.enabled, true);
    assert.equal(legacyOff.includeSkillIndex, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("自定义共享正文可回显、可清空恢复默认，且不固化默认原文", async () => {
  const { root, base } = await fixture();
  try {
    const custom = resolveSettings(base, { sharedEnabled: true, skillsEnabled: false, sharedPrompt: "  自定义  " }).config;
    assert.equal(custom.shared.customStartup, "  自定义  ", "正文首尾空白保留，只有全空白才恢复默认");
    const meta = setupMetadata(base, { sharedEnabled: true, sharedPrompt: "" });
    assert.equal(meta.shared.startup.source, "artifact");
    assert.match(meta.shared.startup.text, /仅当前会话角色为 LUNO/);
    assert.equal(effectiveSettings(base, { sharedPrompt: "   " }).sharedPrompt, undefined);
    // 省略字段表示不改动，不会清掉已有的自定义正文。
    const keep = { ...base, shared: { ...base.shared, customStartup: "已保存的自定义" } };
    assert.equal(resolveSettings(keep, { sharedEnabled: true }).config.shared.customStartup, "已保存的自定义");
    assert.equal(resolveSettings(keep, { sharedEnabled: true, sharedPrompt: "" }).config.shared.customStartup, null);
    const out = await applySetup(custom, request(), noBridge);
    assert.deepEqual(out.appendSystemPrompt, ["  自定义  "]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("自定义正文超限被拒绝；恢复默认后重新读到受信启动件", async () => {
  const { root, base } = await fixture();
  try {
    const base64k = { ...base, shared: { ...base.shared, maxStartupBytes: 1024 } };
    assert.throws(() => resolveSettings(base64k, { sharedEnabled: true, sharedPrompt: "x".repeat(2048) }),
      { code: "shared_prompt_too_large" });
    // 先自定义，再清空：元数据回到受信启动件正文，而不是缓存的自定义内容。
    const custom = setupMetadata(base, { sharedEnabled: true, sharedPrompt: "临时自定义" });
    assert.equal(custom.shared.startup.source, "custom");
    assert.equal(custom.shared.startup.text, "临时自定义");
    const restored = setupMetadata(base, { sharedEnabled: true, sharedPrompt: "" });
    assert.equal(restored.shared.startup.source, "artifact");
    assert.equal(restored.shared.startup.text, readFileSync(join(root, "startup.md"), "utf8"));
    assert.equal(restored.settings.sharedPrompt, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("自定义只随共享开关生效，不影响 MCP", async () => {
  const { root, base } = await fixture();
  try {
    const raw = {
      version: 1,
      providers: ["codex-cchp"],
      shared: { enabled: true, checkout: "/managed/agent-sync", skillsRoot: SKILLS, startupArtifact: join(root, "startup.md") },
      mcp: { enabled: true, servers: {
        plain: { transport: "http", enabled: true, providers: ["codex-cchp"], url: "https://plain.example.invalid/mcp" },
      } },
    };
    const withMcp = parseConfig(raw);
    const cfg = resolveSettings(withMcp, { sharedEnabled: false, skillsEnabled: false, sharedPrompt: "不应注入" }).config;
    const out = await applySetup(cfg, request(), noBridge);
    assert.deepEqual(out.appendSystemPrompt, [], "共享两关时不注入自定义正文");
    assert.deepEqual(Object.keys(out.mcpServers), ["mcp_env_plain"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("链接导入 RPC 只接公开 URL，不接受宿主路径或文本包", () => {
  assert.equal(importSkillRpc.input.safeParse({ url: "https://github.com/o/r/tree/main/skills/x" }).success, true);
  assert.equal(importSkillRpc.input.safeParse({ url: "http://github.com/o/r/tree/main/skills/x" }).success, false);
  assert.equal(importSkillRpc.input.safeParse({ url: "https://u:p@github.com/o/r/tree/main/skills/x" }).success, false);
  assert.equal(importSkillRpc.input.safeParse({ url: "https://github.com/o/r/tree/main/skills/x#x" }).success, false);
  assert.equal(importSkillRpc.input.safeParse({ files: [] }).success, false);
  assert.equal(importSkillRpc.input.safeParse({ url: "https://github.com/o/r", root: "/etc" }).success, false);
  assert.equal(removeSkillRpc.input.safeParse({ name: "safe-skill" }).success, true);
  assert.equal(removeSkillRpc.input.safeParse({ name: "../escape" }).success, false);
  assert.equal(removeSkillRpc.input.safeParse({ name: "safe", path: "/etc" }).success, false);
});

test("通过公开 GitHub 目录导入时保留 references", async () => {
  const { root, importedRoot } = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = snapshotFetch([
      { path: "skills/demo/SKILL.md", type: "blob", mode: "100644", size: 40 },
      { path: "skills/demo/references", type: "tree", mode: "040000" },
      { path: "skills/demo/references/guide.md", type: "blob", mode: "100644", size: 8 },
    ], {
      "skills/demo/SKILL.md": "---\nname: demo-skill\n---\n正文",
      "skills/demo/references/guide.md": "资料",
    });
    const result = await importSkill({ managedRoot: SKILLS, importedRoot,
      url: "https://github.com/o/r/tree/main/skills/demo" });
    assert.equal(result.name, "demo-skill");
    assert.equal(await readFile(join(importedRoot, "demo-skill", "references", "guide.md"), "utf8"), "资料");
    assert.deepEqual((await listImported(importedRoot)).map((skill) => skill.name), ["demo-skill"]);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("导入根为软链时元数据与会话索引都拒绝", async () => {
  const { root, base, importedRoot } = await fixture();
  try {
    await mkdir(join(root, "real-imported"));
    await symlink(join(root, "real-imported"), importedRoot, "dir");
    assert.equal(setupMetadata(base).shared.importedError, "import_root_invalid");
    await assert.rejects(() => listImported(importedRoot), { code: "import_root_invalid" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("导入失败或来源非法时不发布半包", async (t) => {
  const { root, importedRoot } = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    for (const url of ["https://example.com/skill", "http://github.com/o/r/tree/main/x"]) {
      await assert.rejects(() => importSkill({ managedRoot: SKILLS, importedRoot, url }), { code: "skill_url_invalid" });
    }
    globalThis.fetch = snapshotFetch([
      { path: "skills/missing/references", type: "tree", mode: "040000" },
    ], {});
    await assert.rejects(() => importSkill({ managedRoot: SKILLS, importedRoot,
      url: "https://github.com/o/r/tree/main/skills/missing" }), { code: "skill_md_missing" });
    assert.deepEqual((await readdir(importedRoot).catch(() => [])), [], "失败不留下技能或暂存目录");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("导入同名拒绝，名称与受管技能冲突，成功后可以删除并失联", async () => {
  const { root, importedRoot } = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    const names = ["remove-skill"];
    globalThis.fetch = async (input, options) => {
      const url = String(input);
      assert.equal(options.redirect, "error");
      if (url === COMMIT_URL) return Response.json({ sha: COMMIT, commit: { tree: { sha: TREE } } });
      if (url === TREE_URL) {
        return Response.json({ tree: [
          { path: "skills/x/SKILL.md", type: "blob", mode: "100644", size: 40 },
        ] });
      }
      if (url.startsWith(RAW_PREFIX + "skills/x/SKILL.md")) {
        const name = names.shift() ?? "remove-skill";
        return new Response("---\nname: " + name + "\n---\n正文");
      }
      return new Response("not found", { status: 404 });
    };
    await importSkill({ managedRoot: SKILLS, importedRoot, url: "https://github.com/o/r/tree/main/skills/x" });
    await assert.rejects(() => importSkill({ managedRoot: SKILLS, importedRoot,
      url: "https://github.com/o/r/tree/main/skills/x" }), { code: "skill_exists" });
    names.splice(0, names.length, "luno-core");
    await assert.rejects(() => importSkill({ managedRoot: SKILLS, importedRoot,
      url: "https://github.com/o/r/tree/main/skills/x" }), { code: "skill_conflicts_with_managed" });
    await assert.rejects(() => removeSkill({ managedRoot: SKILLS, importedRoot, name: "luno-core" }),
      { code: "skill_conflicts_with_managed" });
    assert.ok((await readdir(importedRoot)).includes("remove-skill"));
    assert.deepEqual(await removeSkill({ managedRoot: SKILLS, importedRoot, name: "remove-skill" }), { name: "remove-skill" });
    assert.deepEqual(await listImported(importedRoot), []);
    await assert.rejects(() => removeSkill({ managedRoot: SKILLS, importedRoot, name: "remove-skill" }), { code: "skill_not_imported" });
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("停用已导入技能后索引不再列出该项", async () => {
  const { root, base, importedRoot } = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = snapshotFetch([
      { path: "skills/x/SKILL.md", type: "blob", mode: "100644", size: 40 },
    ], { "skills/x/SKILL.md": "---\nname: toggle-skill\n---\n正文" });
    await importSkill({ managedRoot: SKILLS, importedRoot, url: "https://github.com/o/r/tree/main/skills/x" });
    const enabled = resolveSettings(base, { sharedEnabled: false, skillsEnabled: true }).config;
    assert.match((await applySetup(enabled, request(), noBridge)).appendSystemPrompt[0], /toggle-skill/);
    const disabled = resolveSettings(base, {
      sharedEnabled: false, skillsEnabled: true, disabledSkills: ["toggle-skill"],
    }).config;
    assert.doesNotMatch((await applySetup(disabled, request(), noBridge)).appendSystemPrompt[0], /toggle-skill/);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("停用受管技能后索引不再列出该项，文件保留且可恢复", async () => {
  const { root, base } = await fixture();
  try {
    // 只用候选仓库已有的受管技能做夹具，不写受管检出。
    const managed = ["luno-core", "luno-authoring", "luno-ops"];
    const enabled = resolveSettings(base, { sharedEnabled: false, skillsEnabled: true }).config;
    const before = await applySetup(enabled, request(), noBridge);
    for (const name of managed) assert.match(before.appendSystemPrompt[0], new RegExp(name));

    const disabled = resolveSettings(base, {
      sharedEnabled: false, skillsEnabled: true, disabledSkills: ["luno-ops"],
    }).config;
    const after = await applySetup(disabled, request(), noBridge);
    assert.doesNotMatch(after.appendSystemPrompt[0], /luno-ops/);
    assert.match(after.appendSystemPrompt[0], /luno-core/);
    // 文件仍在，重新启用即恢复。
    for (const name of managed) assert.ok(readFileSync(join(SKILLS, name, "SKILL.md"), "utf8"));
    const restored = resolveSettings(base, { sharedEnabled: false, skillsEnabled: true }).config;
    assert.match((await applySetup(restored, request(), noBridge)).appendSystemPrompt[0], /luno-ops/);

    // 核心技能不能被停用：旧数据里的同名项也会被剔除。
    const coreOff = resolveSettings(base, {
      sharedEnabled: false, skillsEnabled: true, disabledSkills: ["luno-core", "luno-ops"],
    });
    assert.deepEqual(coreOff.effective.disabledSkills, ["luno-ops"]);
    const meta = setupMetadata(base, { disabledSkills: ["luno-ops"] });
    const byName = new Map(meta.shared.managed.map((entry) => [entry.name, entry.enabled]));
    for (const name of managed) assert.equal(byName.get(name), name !== "luno-ops", name);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("skills.sh 用技能声明定位异名目录，并保留目录内容", async () => {
  const { root, importedRoot } = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input, options) => {
      const url = String(input);
      assert.equal(options.redirect, "error");
      if (url === "https://api.github.com/repos/o/r") return Response.json({ default_branch: "release" });
      if (url === "https://api.github.com/repos/o/r/commits/release") {
        return Response.json({ sha: COMMIT, commit: { tree: { sha: TREE } } });
      }
      if (url === TREE_URL) {
        return Response.json({ tree: [
          { path: "skills/different-directory/SKILL.md", type: "blob", mode: "100644", size: 50 },
          { path: "skills/different-directory/reference.md", type: "blob", mode: "100644", size: 5 },
        ] });
      }
      if (url === RAW_PREFIX + "skills/different-directory/SKILL.md") {
        return new Response("---\nname: public-skill\n---\nTest");
      }
      if (url === RAW_PREFIX + "skills/different-directory/reference.md") return new Response("guide");
      throw new Error("Unexpected download URL");
    };
    const result = await importSkill({ managedRoot: SKILLS, importedRoot, url: "https://skills.sh/o/r/public-skill" });
    assert.equal(result.name, "public-skill");
    assert.equal(await readFile(join(result.path, "reference.md"), "utf8"), "guide");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("目录导入先解析提交与树，正文始终用提交 SHA 下载", async () => {
  const { root, importedRoot } = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    const seen = [];
    globalThis.fetch = async (input, options) => {
      const url = String(input);
      seen.push(url);
      assert.equal(options.redirect, "error");
      if (url === COMMIT_URL) return Response.json({ sha: COMMIT, commit: { tree: { sha: TREE } } });
      if (url === TREE_URL) {
        return Response.json({ tree: [
          { path: "skills/demo/SKILL.md", type: "blob", mode: "100644", size: 40 },
          { path: "skills/demo/guide.md", type: "blob", mode: "100644", size: 5 },
        ] });
      }
      if (url === RAW_PREFIX + "skills/demo/SKILL.md") return new Response("---\nname: pinned-skill\n---\n正文");
      if (url === RAW_PREFIX + "skills/demo/guide.md") return new Response("guide");
      throw new Error("Unexpected download URL: " + url);
    };
    const result = await importSkill({ managedRoot: SKILLS, importedRoot,
      url: "https://github.com/o/r/tree/main/skills/demo" });
    assert.equal(result.name, "pinned-skill");
    assert.deepEqual(seen.slice(0, 2), [COMMIT_URL, TREE_URL]);
    assert.equal(seen.includes(`https://api.github.com/repos/o/r/git/trees/main?recursive=1`), false);
    assert.equal(seen.some((url) => url.includes("/raw.githubusercontent.com/") && url.includes("/main/")), false);
    assert.equal(await readFile(join(result.path, "guide.md"), "utf8"), "guide");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("固定提交 SHA 链接同样经 Get a Commit 解析树，再按该 SHA 下载正文", async () => {
  const { root, importedRoot } = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    const seen = [];
    globalThis.fetch = async (input, options) => {
      const url = String(input);
      seen.push(url);
      assert.equal(options.redirect, "error");
      if (url === `https://api.github.com/repos/o/r/commits/${COMMIT}`) {
        return Response.json({ sha: COMMIT, commit: { tree: { sha: TREE } } });
      }
      if (url === TREE_URL) {
        return Response.json({ tree: [
          { path: "skills/demo/SKILL.md", type: "blob", mode: "100644", size: 40 },
        ] });
      }
      if (url === RAW_PREFIX + "skills/demo/SKILL.md") {
        return new Response("---\nname: sha-skill\n---\n正文");
      }
      throw new Error("Unexpected download URL: " + url);
    };
    const result = await importSkill({ managedRoot: SKILLS, importedRoot,
      url: `https://github.com/o/r/tree/${COMMIT}/skills/demo` });
    assert.equal(result.name, "sha-skill");
    assert.deepEqual(seen.slice(0, 2), [
      `https://api.github.com/repos/o/r/commits/${COMMIT}`,
      TREE_URL,
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test("目录包正文下载失败不留下半包", async () => {
  const { root, importedRoot } = await fixture();
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = snapshotFetch([
      { path: "skills/demo/SKILL.md", type: "blob", mode: "100644", size: 40 },
      { path: "skills/demo/guide.md", type: "blob", mode: "100644", size: 5 },
    ], { "skills/demo/SKILL.md": "---\nname: broken-skill\n---\n正文" });
    await assert.rejects(() => importSkill({ managedRoot: SKILLS, importedRoot,
      url: "https://github.com/o/r/tree/main/skills/demo" }), { code: "skill_download_failed" });
    assert.deepEqual(await readdir(importedRoot).catch(() => []), [], "失败不留下技能或暂存目录");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});
