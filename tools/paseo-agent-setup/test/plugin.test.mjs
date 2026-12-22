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

test("首次会话装配前等待已保存设置初始化，初读失败或非法时不回落默认配置", async () => {
  const { mkdir, readFile, rm } = await import("node:fs/promises");
  const home = await mkdtemp(join(tmpdir(), "paseo-init-home-"));
  const dir = await mkdtemp(join(tmpdir(), "paseo-init-"));
  const startup = join(dir, "startup.md");
  await writeFile(startup, "创建会话时可能经启动信道注入角色来源：占位。\n\n仅当前会话角色为 LUNO 时适用本段。你测试。");
  await mkdir(join(home, "managed", "luno-core"), { recursive: true });
  await writeFile(join(home, "managed", "luno-core", "SKILL.md"), "---\nname: luno-core\n---\n正文");
  const configPath = join(dir, "agent-setup.json");
  await writeFile(configPath, JSON.stringify({
    version: 1,
    providers: ["codex-cchp"],
    shared: { enabled: false, checkout: join(home, "managed"), skillsRoot: join(home, "managed"), startupArtifact: startup },
    mcp: { enabled: true, servers: {
      plain: { transport: "http", enabled: true, providers: ["codex-cchp"], url: "https://plain.example.invalid/mcp" },
    } },
  }));
  process.env.PASEO_AGENT_SETUP_CONFIG = configPath;
  process.env.PASEO_HOME = home;

  let releaseRead;
  let readState;
  const listeners = new Set();
  const handlers = new Map();
  const hooks = [];
  const pendingRead = new Promise((resolve) => { releaseRead = () => resolve(readState); });
  const settings = {
    read: () => pendingRead,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const server = {
    registerSettings() { return settings; },
    handle(contract, handler) { handlers.set(contract.name, handler); },
    addHook(name, handler) { hooks.push([name, handler]); return () => {}; },
  };
  const cleanup = contribute(server);
  const hook = hooks[0][1];
  const request = () => ({ provider: "codex-cchp", mcpServers: {}, appendSystemPrompt: [], background: false, purpose: "interactive" });

  try {
    // 初读挂起时，首次会话等待而不是按默认配置装配 MCP。
    const pending = hook({ request: request() });
    const race = await Promise.race([
      pending.then(() => "resolved"),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 20)),
    ]);
    assert.equal(race, "pending");
    const exclusions = await Promise.race([
      Promise.all([
        hook({ request: { ...request(), purpose: "history" } }),
        hook({ request: { ...request(), background: true } }),
        hook({ request: { ...request(), provider: "other-provider" } }),
      ]),
      new Promise((resolve) => setImmediate(() => resolve("pending"))),
    ]);
    assert.deepEqual(exclusions, [undefined, undefined, undefined]);
    readState = { status: "ready", revision: "r1", values: { servers: [{ id: "plain", enabled: false }] } };
    releaseRead();
    const out = await pending;
    assert.equal(out, undefined, "保存为关闭后不再注入默认 MCP");

    // 元数据也等待初始化并给出采用的保存值。
    const meta = await handlers.get("setup-metadata")({});
    assert.equal(meta.settings.servers[0].enabled, false);
    assert.equal(meta.settingsError, null);
    assert.equal(meta.settingsAvailable, true);

    // 初读失败且无成功快照：hook 不调用 applySetup 默认配置。
    const listeners2 = new Set();
    const handlers2 = new Map();
    const hooks2 = [];
    const server2 = {
      registerSettings() {
        return {
          read: async () => { throw new Error("private detail"); },
          subscribe(listener) { listeners2.add(listener); return () => listeners2.delete(listener); },
        };
      },
      handle(contract, handler) { handlers2.set(contract.name, handler); },
      addHook(name, handler) { hooks2.push([name, handler]); return () => {}; },
    };
    const logged = [];
    const originalError = console.error;
    console.error = (...args) => logged.push(args.join(" "));
    let cleanup2;
    try {
      cleanup2 = contribute(server2);
      await assert.rejects(() => hooks2[0][1]({ request: request() }), { code: "settings_unavailable" });
    } finally {
      console.error = originalError;
    }
    assert.ok(logged.some((line) => line.includes("settings_read_failed")), "固定诊断码");
    assert.equal(logged.some((line) => line.includes("private detail")), false, "不记录原始异常文本");
    const metaFailed = await handlers2.get("setup-metadata")({});
    assert.deepEqual(metaFailed.settings.servers.map((entry) => entry.id), ["plain"]);
    assert.equal(metaFailed.settings.servers[0].enabled, true, "元数据仍按受信配置展示，未采用保存值");
    assert.equal(metaFailed.settingsError, "settings_read_failed");
    assert.equal(metaFailed.settingsAvailable, false);
    // 未命中受管范围的请求保持原合同（不抛错、不装配）。
    const unrelated = { ...request(), provider: "other-provider" };
    assert.equal(await hooks2[0][1]({ request: unrelated }), undefined);
    // 历史请求始终不处理。
    assert.equal(await hooks2[0][1]({ request: { ...request(), purpose: "history" } }), undefined);
    cleanup2();
    cleanup();
  } finally {
    delete process.env.PASEO_AGENT_SETUP_CONFIG;
    delete process.env.PASEO_HOME;
    await rm(dir, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test("订阅新快照后迟到的初读成功或失败都不覆写有效值与状态", async () => {
  const { mkdir, rm } = await import("node:fs/promises");
  const home = await mkdtemp(join(tmpdir(), "paseo-race-home-"));
  const dir = await mkdtemp(join(tmpdir(), "paseo-race-"));
  const startup = join(dir, "startup.md");
  await writeFile(startup, "创建会话时可能经启动信道注入角色来源：占位。\n\n仅当前会话角色为 LUNO 时适用本段。你测试。");
  await mkdir(join(home, "managed", "luno-core"), { recursive: true });
  await writeFile(join(home, "managed", "luno-core", "SKILL.md"), "---\nname: luno-core\n---\n正文");
  const configPath = join(dir, "agent-setup.json");
  await writeFile(configPath, JSON.stringify({
    version: 1,
    providers: ["codex-cchp"],
    shared: { enabled: false, checkout: join(home, "managed"), skillsRoot: join(home, "managed"), startupArtifact: startup },
    mcp: { enabled: true, servers: {
      plain: { transport: "http", enabled: true, providers: ["codex-cchp"], url: "https://plain.example.invalid/mcp" },
    } },
  }));
  process.env.PASEO_AGENT_SETUP_CONFIG = configPath;
  process.env.PASEO_HOME = home;

  const listeners = new Set();
  const handlers = new Map();
  const hooks = [];
  let releaseRead;
  const settings = {
    read: () => new Promise((resolve) => { releaseRead = resolve; }),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const server = {
    registerSettings() { return settings; },
    handle(contract, handler) { handlers.set(contract.name, handler); },
    addHook(name, handler) { hooks.push([name, handler]); return () => {}; },
  };
  const cleanup = contribute(server);
  const hook = hooks[0][1];
  const request = () => ({ provider: "codex-cchp", mcpServers: {}, appendSystemPrompt: [], background: false, purpose: "interactive" });

  try {
    // 订阅先推送新快照（MCP 关）。
    for (const listener of listeners) {
      await listener({ status: "ready", revision: "new", values: { servers: [{ id: "plain", enabled: false }] } });
    }
    // 迟到初读携带旧快照（MCP 开）与失败各一次，都不能覆写。
    releaseRead({ status: "ready", revision: "old", values: { servers: [{ id: "plain", enabled: true }] } });
    const out = await hook({ request: request() });
    assert.equal(out, undefined, "新快照 MCP 关后不注入");
    const meta = await handlers.get("setup-metadata")({});
    assert.equal(meta.settings.servers[0].enabled, false);
    assert.equal(meta.settingsError, null);
    assert.equal(meta.settingsAvailable, true);

    // 订阅再推送非法组合：保留上一有效快照（仍为 MCP 关），不改变值。
    for (const listener of listeners) {
      await listener({ status: "ready", revision: "bad", values: {
        publicServers: [{ id: "pub", enabled: true, providers: ["codex-cchp"], url: "http://pub.example.invalid/mcp" }],
      } });
    }
    const afterBad = await hook({ request: request() });
    assert.equal(afterBad, undefined, "非法更新保留上一有效快照（MCP 关）");
    const rejected = await handlers.get("setup-metadata")({});
    assert.equal(rejected.settings.servers[0].enabled, false);
    assert.equal(rejected.settingsRevision, "new");
    assert.equal(rejected.settingsError, "settings_rejected");
    cleanup();
  } finally {
    delete process.env.PASEO_AGENT_SETUP_CONFIG;
    delete process.env.PASEO_HOME;
    await rm(dir, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});
