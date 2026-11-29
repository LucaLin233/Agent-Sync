// 入口装配：用假的 server 上下文跑真实 index.server.ts，核设置注册、元数据与 hook。
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOOK = `
export async function resolve(specifier, context, next) {
  try { return await next(specifier, context); }
  catch (error) {
    if (specifier.startsWith(".") && !/\\.[cm]?[jt]sx?$/.test(specifier)) return next(specifier + ".ts", context);
    throw error;
  }
}`;
register(`data:text/javascript,${encodeURIComponent(HOOK)}`);

const contribute = (await import("../index.server.ts")).default;

const CONFIG = {
  version: 1,
  providers: ["codex-cchp", "claude-cchp"],
  shared: { enabled: false },
  mcp: {
    enabled: true,
    servers: {
      plain: { transport: "http", enabled: true, providers: ["codex-cchp"], url: "https://plain.example.invalid/mcp" },
    },
  },
};

function fakeServer(saved) {
  const hooks = [];
  const handlers = new Map();
  const listeners = new Set();
  const settings = {
    read: async () => ({ status: "ready", revision: "rev", values: saved ?? {} }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const server = {
    registerSettings(definition) {
      assert.equal(definition.scope, "host");
      return settings;
    },
    handle(contract, handler) {
      handlers.set(contract.name, handler);
    },
    addHook(name, handler) {
      hooks.push([name, handler]);
      return () => {};
    },
  };
  return { server, hooks, handlers, listeners };
}

test("没有受信配置时仍注册设置页，但不装配会话", async () => {
  const { server, hooks, handlers } = fakeServer();
  // 旧行为是「显式指定的文件不存在就报错，默认位置不存在就静默」。
  const emptyHome = await mkdtemp(join(tmpdir(), "paseo-settings-empty-"));
  process.env.PASEO_HOME = emptyHome;
  delete process.env.PASEO_AGENT_SETUP_CONFIG;
  const cleanup = contribute(server);
  const meta = await handlers.get("setup-metadata")({});
  assert.equal(meta.shared.configured, false);
  assert.deepEqual(meta.mcp.servers, []);
  // 空配置下 hook 仍可存在；它不追加任何东西。
  const request = { provider: "codex-cchp", mcpServers: {}, appendSystemPrompt: [] };
  const output = hooks.length ? await hooks[0][1]({ request }) : undefined;
  assert.equal(output, undefined);
  cleanup();
  delete process.env.PASEO_HOME;
  const { rm: rmEmpty } = await import("node:fs/promises");
  await rmEmpty(emptyHome, { recursive: true, force: true });
});

test("受信配置存在时元数据来自文件，设置保存后影响下一次 open", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-settings-entry-"));
  const path = join(dir, "agent-setup.json");
  await writeFile(path, JSON.stringify(CONFIG));
  process.env.PASEO_AGENT_SETUP_CONFIG = path;
  const { server, hooks, handlers, listeners } = fakeServer();
  const cleanup = contribute(server);

  const meta = await handlers.get("setup-metadata")({});
  assert.deepEqual(meta.providers, ["codex-cchp", "claude-cchp"]);
  assert.equal(meta.mcp.servers[0].id, "plain");
  assert.equal(meta.mcp.servers[0].auth, null);

  const hook = hooks[0][1];
  const before = await hook({ request: { provider: "codex-cchp", mcpServers: {}, appendSystemPrompt: [] } });
  assert.deepEqual(before.mcpServers, {
    mcp_env_plain: { type: "http", url: "https://plain.example.invalid/mcp" },
  });

  for (const listener of listeners) {
    await listener({ status: "ready", revision: "r2", values: { mcpEnabled: false } });
  }
  assert.equal(await hook({ request: { provider: "codex-cchp", mcpServers: {}, appendSystemPrompt: [] } }), undefined);

  cleanup();
  delete process.env.PASEO_AGENT_SETUP_CONFIG;
  delete process.env.PASEO_HOME;
  const { rm } = await import("node:fs/promises");
  await rm(dir, { recursive: true, force: true });
});

test("入口级自定义共享正文：随共享开关注入，恢复默认重新回读启动件", async () => {
  const { mkdir, readFile } = await import("node:fs/promises");
  const home = await mkdtemp(join(tmpdir(), "paseo-settings-prompt-home-"));
  const dir = await mkdtemp(join(tmpdir(), "paseo-settings-prompt-"));
  const startup = join(dir, "startup.md");
  await writeFile(startup, "创建会话时可能经启动信道注入角色来源：占位。\n\n仅当前会话角色为 LUNO 时适用本段。你受信正文。");
  await mkdir(join(home, "managed", "luno-core"), { recursive: true });
  await writeFile(join(home, "managed", "luno-core", "SKILL.md"), "---\nname: luno-core\n---\n正文");
  const path = join(dir, "agent-setup.json");
  await writeFile(path, JSON.stringify({
    version: 1,
    providers: ["codex-cchp"],
    shared: { enabled: true, checkout: join(home, "managed"), skillsRoot: join(home, "managed"), startupArtifact: startup },
    mcp: { enabled: false },
  }));
  process.env.PASEO_AGENT_SETUP_CONFIG = path;
  process.env.PASEO_HOME = home;
  const { server, hooks, handlers, listeners } = fakeServer({ sharedEnabled: true, skillsEnabled: false, sharedPrompt: "入口自定义" });
  const cleanup = contribute(server);
  // 初始 settings.read() 是异步的；等它应用已保存值后再读入口元数据。
  await new Promise((resolve) => setImmediate(resolve));
  const hook = hooks[0][1];
  const request = () => ({ provider: "codex-cchp", mcpServers: {}, appendSystemPrompt: [] });

  const meta = await handlers.get("setup-metadata")({});
  assert.equal(meta.shared.startup.source, "custom");
  assert.equal(meta.shared.startup.text, "入口自定义");
  const custom = await hook({ request: request() });
  assert.deepEqual(custom.appendSystemPrompt, ["入口自定义"], "自定义只随共享开关注入");

  // 共享关、索引关：自定义不注入，也不影响本应存在的 MCP 空结果。
  for (const listener of listeners) {
    await listener({ status: "ready", revision: "r2", values: { sharedEnabled: false, skillsEnabled: false, sharedPrompt: "入口自定义" } });
  }
  assert.equal(await hook({ request: request() }), undefined);

  // 恢复默认（显式空串）：再次读取受信启动件，而不是沿用自定义缓存。
  for (const listener of listeners) {
    await listener({ status: "ready", revision: "r3", values: { sharedEnabled: true, skillsEnabled: false, sharedPrompt: "" } });
  }
  const restored = await hook({ request: request() });
  assert.deepEqual(restored.appendSystemPrompt, [await readFile(startup, "utf8")]);
  const after = await handlers.get("setup-metadata")({});
  assert.equal(after.shared.startup.source, "artifact");

  cleanup();
  delete process.env.PASEO_AGENT_SETUP_CONFIG;
  delete process.env.PASEO_HOME;
  const { rm } = await import("node:fs/promises");
  await rm(dir, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

test("入口把导入根固定在 Paseo home，导入与删除共用同一技能列表", async (t) => {
  const { mkdir, readFile } = await import("node:fs/promises");
  const home = await mkdtemp(join(tmpdir(), "paseo-settings-home-"));
  const dir = await mkdtemp(join(tmpdir(), "paseo-settings-entry-"));
  const startup = join(dir, "startup.md");
  await writeFile(startup, "创建会话时可能经启动信道注入角色来源：占位。\n\n仅当前会话角色为 LUNO 时适用本段。你测试。");
  await mkdir(join(home, "managed", "luno-core"), { recursive: true });
  await writeFile(join(home, "managed", "luno-core", "SKILL.md"), "---\nname: luno-core\n---\n正文");
  const path = join(dir, "agent-setup.json");
  await writeFile(path, JSON.stringify({
    version: 1,
    providers: ["codex-cchp"],
    shared: { enabled: false, checkout: join(home, "managed"), skillsRoot: join(home, "managed"), startupArtifact: startup },
    mcp: { enabled: false },
  }));
  process.env.PASEO_AGENT_SETUP_CONFIG = path;
  process.env.PASEO_HOME = home;
  const { server, handlers } = fakeServer({ sharedEnabled: false, skillsEnabled: true });
  const cleanup = contribute(server);
  const meta = await handlers.get("setup-metadata")({});
  const expected = join(home, "paseo-agent-setup", "skills");
  assert.equal(meta.shared.importedRoot, expected);
  assert.deepEqual(meta.shared.imported, []);

  const url = "https://raw.githubusercontent.com/example/skills/main/SKILL.md";
  t.mock.method(globalThis, "fetch", async (input, options) => {
    assert.equal(String(input), url);
    assert.equal(options.redirect, "error");
    return new Response("---\nname: entry-skill\ndescription: d\n---\n正文");
  });
  const imported = await handlers.get("skills.import")({ url });
  assert.equal(imported.name, "entry-skill");
  assert.match(await readFile(join(expected, "entry-skill", "SKILL.md"), "utf8"), /^---\nname: entry-skill/);
  const after = await handlers.get("setup-metadata")({});
  assert.deepEqual(after.shared.imported.map((entry) => [entry.name, entry.enabled]), [["entry-skill", true]]);

  await assert.rejects(() => handlers.get("skills.remove")({ name: "luno-core" }),
    { code: "skill_conflicts_with_managed" });
  assert.deepEqual(await handlers.get("skills.remove")({ name: "entry-skill" }), { name: "entry-skill" });
  assert.deepEqual((await handlers.get("setup-metadata")({})).shared.imported, []);

  cleanup();
  delete process.env.PASEO_AGENT_SETUP_CONFIG;
  delete process.env.PASEO_HOME;
  const { rm } = await import("node:fs/promises");
  await rm(dir, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});
