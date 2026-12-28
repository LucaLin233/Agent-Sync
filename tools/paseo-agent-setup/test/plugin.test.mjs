// 入口装配：用假的 server 上下文跑真实 index.server.ts，核设置注册、元数据与 hook。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import "./support/ts-resolve.mjs";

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
  let definition;
  const settings = {
    read: async () => {
      const parsed = await definition.schema.parseAsync(saved ?? {});
      assert.equal(Object.hasOwn(parsed, "sharedPrompt"), false);
      assert.equal(Object.hasOwn(parsed, "skillsEnabled"), false);
      assert.equal(Object.hasOwn(parsed, "disabledSkills"), false);
      assert.equal(Object.hasOwn(parsed, "providers"), false);
      const json = z.json().safeParse(parsed);
      assert.equal(json.success, true);
      return { status: "ready", revision: "rev", values: json.data };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const server = {
    registerSettings(settingsDefinition) {
      definition = settingsDefinition;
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

function fakePaseo(cwd = "/tmp/work") {
  return {
    agents: { ref: () => ({
      refresh: async () => ({ agent: {
        id: "agent_1", title: "入口测试", provider: "codex-cchp", cwd,
        workspaceId: "wks_1", status: "idle", capabilities: {},
        persistence: { metadata: { systemPrompt: null } },
      } }),
      commands: async () => ({ agentId: "agent_1", error: null, commands: [] }),
    }) },
    config: { get: async () => ({ requestId: "r", config: { daemon: { agentProfiles: [] } } }) },
    providers: { snapshot: async () => ({ entries: [] }) },
  };
}

test("没有受信配置时仍注册设置页，但不装配会话", async (t) => {
  const { server, hooks, handlers } = fakeServer();
  const emptyHome = await mkdtemp(join(tmpdir(), "paseo-settings-empty-"));
  t.after(() => rm(emptyHome, { recursive: true, force: true }));
  process.env.PASEO_HOME = emptyHome;
  delete process.env.PASEO_AGENT_SETUP_CONFIG;
  const cleanup = contribute(server);
  try {
    const meta = await handlers.get("setup-metadata")({});
    assert.equal(meta.configured, false, "无受信配置时明确标记未配置");
    assert.equal(meta.settingsAvailable, false, "无受信配置时没有可保存快照");
    assert.equal(meta.settingsRevision, null);
    assert.deepEqual(meta.mcp.servers, []);
    assert.equal(Object.hasOwn(meta, "shared"), false);
    assert.equal(handlers.has("skills.import"), false);
    assert.equal(handlers.has("skills.remove"), false);
    const noConfigInfo = await handlers.get("session-info")({ agentId: "agent_1" }, { paseo: fakePaseo() });
    assert.equal(noConfigInfo.mcp.declared.ok, true, "无受信配置是正常空声明");
    assert.equal(noConfigInfo.mcp.declared.error, null);
    assert.deepEqual(noConfigInfo.mcp.declared.servers, []);
    const request = { provider: "codex-cchp", mcpServers: {}, appendSystemPrompt: [] };
    const output = hooks.length ? await hooks[0][1]({ request }) : undefined;
    assert.deepEqual(output, request, "没有受信配置时 hook 不装配，原样保留请求");
  } finally {
    cleanup();
    delete process.env.PASEO_HOME;
  }
});

test("受信配置存在时元数据来自文件，设置保存后影响下一次 open", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-settings-entry-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "agent-setup.json");
  await writeFile(path, JSON.stringify(CONFIG));
  process.env.PASEO_AGENT_SETUP_CONFIG = path;
  const { server, hooks, handlers, listeners } = fakeServer();
  const cleanup = contribute(server);
  try {
    const meta = await handlers.get("setup-metadata")({});
    assert.equal(meta.configured, true, "已配置时明确标记为已配置");
    assert.deepEqual(meta.providers, ["codex-cchp", "claude-cchp"]);
    assert.equal(meta.mcp.servers[0].id, "plain");
    assert.equal(meta.mcp.servers[0].auth, null);

    const hook = hooks[0][1];
    const before = await hook({ request: { provider: "codex-cchp", mcpServers: {}, appendSystemPrompt: [] } });
    assert.deepEqual(before.mcpServers, {
      mcp_env_plain: { type: "http", url: "https://plain.example.invalid/mcp" },
    });
    assert.deepEqual(before.appendSystemPrompt, []);

    for (const listener of listeners) {
      await listener({ status: "ready", revision: "r2", values: { mcpEnabled: false } });
    }
    assert.equal(await hook({ request: { provider: "codex-cchp", mcpServers: {}, appendSystemPrompt: [] } }), undefined);
  } finally {
    cleanup();
    delete process.env.PASEO_AGENT_SETUP_CONFIG;
    delete process.env.PASEO_HOME;
  }
});

test("成功空配置：session-info 的 mcp.declared 为成功空声明", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "paseo-empty-mcp-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "agent-setup.json");
  await writeFile(path, JSON.stringify({
    version: 1,
    providers: ["codex-cchp"],
    mcp: { enabled: false, servers: {} },
  }));
  const previousConfig = process.env.PASEO_AGENT_SETUP_CONFIG;
  process.env.PASEO_AGENT_SETUP_CONFIG = path;
  t.after(() => {
    if (previousConfig === undefined) delete process.env.PASEO_AGENT_SETUP_CONFIG;
    else process.env.PASEO_AGENT_SETUP_CONFIG = previousConfig;
  });
  const { server, handlers } = fakeServer();
  const cleanup = contribute(server);
  t.after(cleanup);
  const info = await handlers.get("session-info")({ agentId: "agent_1" }, { paseo: fakePaseo() });
  assert.equal(info.mcp.declared.ok, true);
  assert.equal(info.mcp.declared.error, null);
  assert.deepEqual(info.mcp.declared.servers, []);
  assert.equal(info.mcp.declared.note.includes("不证明"), true);
});

test("旧设置通过 JSON 存储边界，技能与退役正文被忽略且不追加任何提示词", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-settings-legacy-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, "agent-setup.json");
  await writeFile(path, JSON.stringify({
    ...CONFIG,
    shared: { enabled: true, checkout: home, skillsRoot: join(home, "managed"),
      includeSkillIndex: true, includeBackground: true,
      startupArtifact: join(home, "missing.md"), startupSha256: "ignored" },
  }));
  process.env.PASEO_AGENT_SETUP_CONFIG = path;
  process.env.PASEO_HOME = home;
  const legacy = {
    providers: ["codex-cchp"], sharedEnabled: true, includeSkillIndex: true,
    skillsEnabled: true, disabledSkills: ["luno-ops"],
    sharedPrompt: "retired custom content",
  };
  const { server, hooks, handlers } = fakeServer(legacy);
  const cleanup = contribute(server);
  t.after(() => {
    cleanup();
    delete process.env.PASEO_AGENT_SETUP_CONFIG;
    delete process.env.PASEO_HOME;
  });
  assert.equal(handlers.has("skills.import"), false);
  assert.equal(handlers.has("skills.remove"), false);
  assert.deepEqual(hooks.map(([name]) => name), ["agent.open.before"]);
  const meta = await handlers.get("setup-metadata")({});
  assert.equal(meta.settingsAvailable, true);
  assert.equal(Object.hasOwn(meta.settings, "skillsEnabled"), false);
  assert.equal(Object.hasOwn(meta.settings, "disabledSkills"), false);
  assert.equal(Object.hasOwn(meta.settings, "providers"), false);
  assert.equal(Object.hasOwn(meta, "effectiveProviders"), false);
  assert.equal(Object.hasOwn(meta, "shared"), false);
  assert.doesNotMatch(JSON.stringify(meta), /retired custom content/);
  const hook = hooks[0][1];
  const output = await hook({ request: { provider: "codex-cchp", appendSystemPrompt: ["prior"], mcpServers: {} } });
  assert.deepEqual(output.appendSystemPrompt, ["prior"]);
  assert.ok(output.mcpServers.mcp_env_plain);
  assert.equal(await hook({ request: { provider: "claude-cchp", mcpServers: {}, appendSystemPrompt: [] } }), undefined);
});

test("首次会话装配前等待已保存设置初始化，初读失败或非法时不回落默认配置", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-init-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const configPath = join(home, "agent-setup.json");
  await writeFile(configPath, JSON.stringify({
    version: 1,
    providers: ["codex-cchp"],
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
    const pending = hook({ request: request() });
    const race = await Promise.race([
      pending.then(() => "resolved"),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 20)),
    ]);
    assert.equal(race, "pending");
    const excluded = [
      { ...request(), purpose: "history" },
      { ...request(), provider: "other-provider" },
    ];
    const exclusions = await Promise.race([
      Promise.all(excluded.map((item) => hook({ request: item }))),
      new Promise((resolve) => setImmediate(() => resolve("pending"))),
    ]);
    assert.deepEqual(exclusions, excluded);
    readState = { status: "ready", revision: "r1", values: { servers: [{ id: "plain", enabled: false }] } };
    releaseRead();
    const out = await pending;
    assert.equal(out, undefined, "保存为关闭后不再注入默认 MCP");
    const hidden = await hook({ request: { ...request(), background: true } });
    assert.equal(hidden, undefined, "后台隐藏会话也等待设置生效，不绕过保存值");

    const meta = await handlers.get("setup-metadata")({});
    assert.equal(meta.settings.servers[0].enabled, false);
    assert.equal(meta.settingsError, null);
    assert.equal(meta.settingsAvailable, true);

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
    const infoFailed = await handlers2.get("session-info")({ agentId: "agent_1" }, { paseo: fakePaseo() });
    assert.equal(infoFailed.mcp.declared.ok, false, "与 setup-metadata 一致：尚无有效设置快照不能给确定声明");
    assert.equal(infoFailed.mcp.declared.error, "settings_read_failed");
    assert.deepEqual(infoFailed.mcp.declared.servers, [], "不把受信默认合并且未保存的配置显示为已启用");
    assert.equal(JSON.stringify(infoFailed).includes("private detail"), false, "不泄漏原始异常文本");
    const other = { ...request(), provider: "other-provider" };
    assert.deepEqual(await hooks2[0][1]({ request: other }), other);
    const history = { ...request(), purpose: "history" };
    assert.deepEqual(await hooks2[0][1]({ request: history }), history);
    cleanup2();
    cleanup();
  } finally {
    delete process.env.PASEO_AGENT_SETUP_CONFIG;
    delete process.env.PASEO_HOME;
  }
});

test("订阅新快照后迟到的初读成功或失败都不覆写有效值与状态", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-race-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const configPath = join(home, "agent-setup.json");
  await writeFile(configPath, JSON.stringify({
    version: 1,
    providers: ["codex-cchp"],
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
    for (const listener of listeners) {
      await listener({ status: "ready", revision: "new", values: { servers: [{ id: "plain", enabled: false }] } });
    }
    releaseRead({ status: "ready", revision: "old", values: { servers: [{ id: "plain", enabled: true }] } });
    const out = await hook({ request: request() });
    assert.equal(out, undefined, "新快照 MCP 关后不注入");
    const meta = await handlers.get("setup-metadata")({});
    assert.equal(meta.settings.servers[0].enabled, false);
    assert.equal(meta.settingsError, null);
    assert.equal(meta.settingsAvailable, true);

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
    const infoRejected = await handlers.get("session-info")({ agentId: "agent_1" }, { paseo: fakePaseo() });
    assert.equal(infoRejected.mcp.declared.ok, true, "已有有效快照时保留上一有效结果");
    assert.equal(infoRejected.mcp.declared.error, "settings_rejected", "安全诊断准确反映更新失败");
    assert.deepEqual(infoRejected.mcp.declared.servers.map((entry) => entry.id), ["plain"]);
    assert.equal(infoRejected.mcp.declared.servers[0].enabled, false, "沿用上一有效快照（MCP 已关）");
    assert.match(infoRejected.mcp.declared.note, /沿用上一有效快照/);
    cleanup();
  } finally {
    delete process.env.PASEO_AGENT_SETUP_CONFIG;
    delete process.env.PASEO_HOME;
  }
});

test("合法 PASEO_AGENT_SETUP_CONFIG 替代路径的 shared.checkout 传入会话信息角色比对", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "paseo-session-info-entry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const checkout = join(root, "checkout");
  await mkdir(join(checkout, "subagents"), { recursive: true });
  const body = "你是编码实施，负责角色。\n正文\n";
  await writeFile(join(checkout, "subagents", "IMPLEMENT.md"), body);
  const configPath = join(root, "alt-agent-setup.json");
  await writeFile(configPath, JSON.stringify({
    version: 1,
    providers: ["codex-cchp"],
    shared: { enabled: false, checkout },
    mcp: { enabled: false, servers: {} },
  }));
  const previousConfig = process.env.PASEO_AGENT_SETUP_CONFIG;
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_AGENT_SETUP_CONFIG = configPath;
  process.env.PASEO_HOME = join(root, "empty-home");
  t.after(() => {
    if (previousConfig === undefined) delete process.env.PASEO_AGENT_SETUP_CONFIG;
    else process.env.PASEO_AGENT_SETUP_CONFIG = previousConfig;
    if (previousHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previousHome;
  });

  const { server, handlers } = fakeServer();
  const cleanup = contribute(server);
  t.after(cleanup);
  const persisted = `受管会话角色：编码实施。\n\n${body}`;
  const paseo = {
    agents: { ref: () => ({
      refresh: async () => ({ agent: {
        id: "agent_1", title: "入口测试", provider: "codex-cchp", cwd: root,
        workspaceId: "wks_1", status: "idle", capabilities: {},
        persistence: { metadata: { systemPrompt: persisted } },
      } }),
      commands: async () => ({ agentId: "agent_1", error: null, commands: [] }),
    }) },
    config: { get: async () => ({ requestId: "r", config: { daemon: { agentProfiles: [] } } }) },
    providers: { snapshot: async () => ({ entries: [] }) },
  };
  const info = await handlers.get("session-info")({ agentId: "agent_1" }, { paseo });
  assert.equal(info.prompt.roleMatch, "exact");
  assert.equal(info.prompt.declaredRole, "编码实施");
  assert.equal(info.prompt.sourceForm, "wrapped");
  assert.equal(info.prompt.error, null);
});

test("SI-A04 明确 mcpServers=false 时不等待设置、不建桥、不贡献 MCP，保留原请求与能力捕获", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-nomcp-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const configPath = join(home, "agent-setup.json");
  await writeFile(configPath, JSON.stringify({
    version: 1,
    providers: ["codex-cchp"],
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
  try {
    const request = {
      agentId: "agent_1", workspaceId: "wks_1", provider: "codex-cchp", cwd: "/tmp/work",
      reason: "resume", purpose: "interactive", title: null, background: false,
      labels: {}, metadata: {},
      capabilities: { tools: true, disabledTools: ["tool_x"], appendSystemPrompt: true, mcpServers: false },
      appendSystemPrompt: ["prior"], tools: [], env: {}, mcpServers: { mcp_env_keep: { type: "http", url: "https://keep.example.invalid/mcp" } },
    };
    const pending = hooks[0][1]({ request });
    const race = await Promise.race([
      pending.then(() => "resolved"),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 20)),
    ]);
    assert.equal(race, "resolved", "明确不支持 MCP 时不等待设置初始化");
    const output = await pending;
    assert.equal(output, request, "原请求原样保留");
    assert.deepEqual(output.appendSystemPrompt, ["prior"]);
    assert.deepEqual(Object.keys(output.mcpServers), ["mcp_env_keep"]);
    assert.deepEqual(output.capabilities, request.capabilities);
    releaseRead({ status: "ready", revision: "r1", values: {} });
    // 能力捕获仍记录这次打开，但 MCP 贡献为空，且不因设置未初始化失败。
    const info = await handlers.get("session-info")({ agentId: "agent_1" }, { paseo: fakePaseo() });
    assert.equal(info.daemon.openingCapabilities.status, "captured");
    assert.equal(info.daemon.openingCapabilities.mcpServers, false);
    assert.equal(info.daemon.openingCapabilities.tools, true);
    assert.equal(info.mcp.captured.status, "captured");
    assert.equal(info.mcp.captured.total, 0, "不贡献 MCP");
    assert.deepEqual(info.mcp.captured.servers, []);
    assert.match(info.mcp.captured.note, /不支持 MCP/);
    assert.equal(JSON.stringify(info).includes("mcp_env_keep"), false, "既有目标不计入本插件贡献");
  } finally {
    cleanup();
    delete process.env.PASEO_AGENT_SETUP_CONFIG;
    delete process.env.PASEO_HOME;
  }
});

test("SI-A07 同会话重开与切换提供方采用新设置，历史打开不注入", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-reopen-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const configPath = join(home, "agent-setup.json");
  await writeFile(configPath, JSON.stringify({
    version: 1,
    providers: ["codex-cchp", "claude-cchp"],
    mcp: { enabled: true, servers: {
      plain: { transport: "http", enabled: true, providers: ["codex-cchp"], url: "https://plain.example.invalid/mcp" },
      shared: { transport: "http", enabled: true, providers: ["claude-cchp"], url: "https://shared.example.invalid/mcp" },
    } },
  }));
  process.env.PASEO_AGENT_SETUP_CONFIG = configPath;
  process.env.PASEO_HOME = home;
  const { server, hooks, listeners } = fakeServer();
  const cleanup = contribute(server);
  try {
    const hook = hooks[0][1];
    const base = {
      agentId: "agent_1", workspaceId: "wks_1", cwd: "/tmp/work", purpose: "interactive",
      title: null, background: false, labels: {}, metadata: {}, appendSystemPrompt: [], tools: [], env: {},
      capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
    };
    const resume = await hook({ request: { ...base, provider: "codex-cchp", reason: "resume", mcpServers: {} } });
    assert.deepEqual(Object.keys(resume.mcpServers), ["mcp_env_plain"], "旧会话重开采用当前设置");
    const history = await hook({ request: { ...base, provider: "codex-cchp", reason: "resume", purpose: "history", mcpServers: {} } });
    if (history !== undefined) assert.deepEqual(Object.keys(history.mcpServers ?? {}), [], "历史打开不注入");
    const switched = await hook({ request: { ...base, provider: "claude-cchp", reason: "refresh", mcpServers: {} } });
    assert.deepEqual(Object.keys(switched.mcpServers), ["mcp_env_shared"], "切换提供方后按目标范围重装");

    for (const listener of listeners) {
      await listener({ status: "ready", revision: "r2", values: {
        servers: [{ id: "plain", enabled: false }, { id: "shared", enabled: false }],
      } });
    }
    assert.equal(await hook({ request: { ...base, agentId: "agent_1", provider: "codex-cchp", reason: "resume", mcpServers: {} } }), undefined, "保存后同会话重开采用新设置");
  } finally {
    cleanup();
    delete process.env.PASEO_AGENT_SETUP_CONFIG;
    delete process.env.PASEO_HOME;
  }
});
