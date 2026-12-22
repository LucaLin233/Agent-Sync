// UI 保存入口 → daemon 真实设置存储 → 入口 hook 的整链回归；临时 home，不碰真实设置。
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadSettings } from "./support/settings-harness.mjs";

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
const STORE = process.env.PASEO_SERVER_SETTINGS_STORE;
const contribute = (await import("../index.server.ts")).default;
const { agentSetupSettings } = await import("../shared/settings.ts");

const pressEvent = { nativeEvent: { pageX: 4, pageY: 8, timestamp: 1 }, persist() {} };

function fakeServer(settings) {
  const hooks = [];
  const handlers = new Map();
  return {
    server: {
      registerSettings() { return settings; },
      handle(contract, handler) { handlers.set(contract.name, handler); },
      addHook(name, handler) { hooks.push([name, handler]); return () => {}; },
    },
    hooks,
    handlers,
  };
}

function clickable(root, label) {
  return root.findAll((node) => typeof node.type === "string"
    && node.props.accessibilityLabel === label && typeof node.props.onPress === "function");
}

async function pressSave(act, renderer, registered) {
  let result;
  await act(async () => {
    result = clickable(renderer.root, "保存")[0].props.onPress(pressEvent);
    // The store serializes this read behind the write, so React can commit
    // the changed revision before the click handler finishes its readback.
    await registered.read.handle({});
  });
  await act(async () => { assert.equal(await result, true); });
}

test("UI 点击保存 MCP on→off/off→on，真实存储重读后 hook 生效", { skip: STORE ? false : "需要 PASEO_SERVER_SETTINGS_STORE" }, async () => {
  const { PluginSettingsStore } = await import(pathToFileURL(STORE).href);
  const root = await mkdtemp(join(tmpdir(), "paseo-persist-ui-"));
  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  const startup = join(root, "startup.md");
  await writeFile(startup, "创建会话时可能经启动信道注入角色来源：占位。\n\n仅当前会话角色为 LUNO 时适用本段。你测试。");
  const configPath = join(home, "agent-setup.json");
  await writeFile(configPath, JSON.stringify({
    version: 1,
    providers: ["codex-cchp"],
    shared: { enabled: false, checkout: "/managed", skillsRoot: SKILLS, startupArtifact: startup },
    mcp: { enabled: true, servers: {
      plain: { transport: "http", enabled: true, providers: ["codex-cchp"], url: "https://plain.example.invalid/mcp" },
    } },
  }));
  process.env.PASEO_AGENT_SETUP_CONFIG = configPath;
  process.env.PASEO_HOME = home;

  const store = new PluginSettingsStore(join(home, "plugin-settings", "paseo-agent-setup"), () => {});
  const registered = store.register(agentSetupSettings);
  const { server, hooks, handlers } = fakeServer(registered.settings);
  const cleanup = contribute(server);
  await new Promise((resolve) => setImmediate(resolve));

  const initial = await registered.read.handle({});
  assert.equal(initial.status, "ready");
  let revision = initial.revision;
  let rerender;
  const settings = {
    status: "ready",
    values: initial.values,
    get revision() { return revision; },
    set revision(value) { revision = value; rerender?.(); },
    saving: false,
    saveError: null,
    async save(values, revision) {
      const result = await registered.write.handle({ revision, values });
      if (result.status === "saved") {
        settings.revision = result.revision;
        settings.values = result.values;
        return true;
      }
      settings.saveError = result.error;
      return false;
    },
    async reload() {
      const result = await registered.read.handle({});
      assert.equal(result.status, "ready");
      settings.revision = result.revision;
      settings.values = result.values;
    },
    async reset() { return false; },
  };
  globalThis.__PASEO_SETTINGS_HARNESS__ = {
    settings,
    rpcs: {
      "setup-metadata": async () => handlers.get("setup-metadata")({}),
      "skills.import": async () => { throw new Error("unused"); },
      "skills.remove": async () => { throw new Error("unused"); },
    },
    toast: { show() {}, error() {} },
  };

  const { AgentSetupSettings, close } = await loadSettings();
  const { create, act } = await import("react-test-renderer");
  const React = await import("react");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  const element = () => React.createElement(AgentSetupSettings, { theme: { colors: {} }, layout: { compact: true } });
  await act(async () => {
    renderer = create(element());
    await new Promise((resolve) => setImmediate(resolve));
  });
  rerender = () => renderer.update(element());
  const hook = hooks.find(([name]) => name === "agent.open.before")[1];
  const request = () => ({ provider: "codex-cchp", mcpServers: {}, appendSystemPrompt: [], background: false, purpose: "interactive" });

  try {
    assert.deepEqual(Object.keys((await hook({ request: request() })).mcpServers), ["mcp_env_plain"]);

    // 点真实 UI：开启技能索引、MCP on→off，并停用受管技能 luno-ops。
    const switches = () => renderer.root.findAll((node) => node.type === "SettingsSwitch");
    await act(async () => { switches().find((node) => node.props.label === "技能索引").props.onValueChange(true); });
    await act(async () => { switches().find((node) => node.props.label === "plain").props.onValueChange(false); });
    await act(async () => { switches().find((node) => node.props.label === "luno-ops").props.onValueChange(false); });
    await pressSave(act, renderer, registered);
    const saved = await registered.read.handle({});
    assert.deepEqual(saved.values.servers, [{ id: "plain", enabled: false }]);
    assert.deepEqual(saved.values.disabledSkills, ["luno-ops"]);

    // 新会话 hook：MCP 关，索引里没有停用的受管技能，luno-core 保留。
    const off = await hook({ request: request() });
    assert.deepEqual(off.mcpServers, {});
    assert.doesNotMatch(off.appendSystemPrompt[0], /luno-ops/);
    assert.match(off.appendSystemPrompt[0], /luno-core/);

    // 重新打开设置页（真实页面重挂载）：表单与 revision 从当前存储重读。
    await act(async () => {
      renderer.unmount();
      const reread = await registered.read.handle({});
      settings.revision = reread.revision;
      settings.values = reread.values;
      renderer = create(React.createElement(AgentSetupSettings, { theme: { colors: {} }, layout: { compact: true } }));
      await new Promise((resolve) => setImmediate(resolve));
    });
    const reopenedSwitches = () => renderer.root.findAll((node) => node.type === "SettingsSwitch");
    assert.equal(reopenedSwitches().find((node) => node.props.label === "plain").props.value, false);
    assert.equal(reopenedSwitches().find((node) => node.props.label === "luno-ops").props.value, false);

    // 再点 off→on，保存后新会话恢复 MCP 与技能。
    await act(async () => { reopenedSwitches().find((node) => node.props.label === "plain").props.onValueChange(true); });
    await act(async () => { reopenedSwitches().find((node) => node.props.label === "luno-ops").props.onValueChange(true); });
    await pressSave(act, renderer, registered);
    const savedAgain = await registered.read.handle({});
    assert.deepEqual(savedAgain.values.servers, [{ id: "plain", enabled: true }]);
    assert.deepEqual(savedAgain.values.disabledSkills, []);
    const on = await hook({ request: request() });
    assert.deepEqual(Object.keys(on.mcpServers), ["mcp_env_plain"]);
    assert.match(on.appendSystemPrompt[0], /luno-ops/);
  } finally {
    cleanup();
    await close();
    delete process.env.PASEO_AGENT_SETUP_CONFIG;
    delete process.env.PASEO_HOME;
    await rm(root, { recursive: true, force: true });
  }
});

test("UI 切换已有收窄条目的开关并重开重读，旧式 providers 保留，不扩大到全集", { skip: STORE ? false : "需要 PASEO_SERVER_SETTINGS_STORE" }, async () => {
  const { PluginSettingsStore } = await import(pathToFileURL(STORE).href);
  const root = await mkdtemp(join(tmpdir(), "paseo-persist-narrow-"));
  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  const startup = join(root, "startup.md");
  await writeFile(startup, "创建会话时可能经启动信道注入角色来源：占位。\n\n仅当前会话角色为 LUNO 时适用本段。你测试。");
  const configPath = join(home, "agent-setup.json");
  await writeFile(configPath, JSON.stringify({
    version: 1,
    providers: ["codex-cchp", "claude-cchp"],
    shared: { enabled: false, checkout: "/managed", skillsRoot: SKILLS, startupArtifact: startup },
    mcp: { enabled: true, servers: {
      plain: { transport: "http", enabled: true, providers: ["codex-cchp", "claude-cchp"], url: "https://plain.example.invalid/mcp" },
    } },
  }));
  process.env.PASEO_AGENT_SETUP_CONFIG = configPath;
  process.env.PASEO_HOME = home;
  const dir = join(home, "plugin-settings", "paseo-agent-setup");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "paseo-agent-setup.json"), JSON.stringify({
    version: 1,
    values: {
      sharedEnabled: false, skillsEnabled: false, disabledSkills: [],
      servers: [{ id: "plain", enabled: true, providers: ["codex-cchp"] }],
      publicServers: [{ id: "pub", enabled: true, providers: ["claude-cchp"], url: "https://pub.example.invalid/mcp" }],
    },
  }));

  const store = new PluginSettingsStore(dir, () => {});
  const registered = store.register(agentSetupSettings);
  const { server, hooks, handlers } = fakeServer(registered.settings);
  const cleanup = contribute(server);
  await new Promise((resolve) => setImmediate(resolve));
  const initial = await registered.read.handle({});
  assert.equal(initial.status, "ready");
  let revision = initial.revision;
  let rerender;
  const settings = {
    status: "ready", values: initial.values,
    get revision() { return revision; },
    set revision(value) { revision = value; rerender?.(); },
    saving: false, saveError: null,
    async save(values, revision) {
      const result = await registered.write.handle({ revision, values });
      if (result.status === "saved") {
        settings.revision = result.revision; settings.values = result.values; return true;
      }
      settings.saveError = result.error; return false;
    },
    async reload() {
      const result = await registered.read.handle({});
      assert.equal(result.status, "ready");
      settings.revision = result.revision; settings.values = result.values;
    },
    async reset() { return false; },
  };
  globalThis.__PASEO_SETTINGS_HARNESS__ = {
    settings,
    rpcs: {
      "setup-metadata": async () => handlers.get("setup-metadata")({}),
      "skills.import": async () => { throw new Error("unused"); },
      "skills.remove": async () => { throw new Error("unused"); },
    },
    toast: { show() {}, error() {} },
  };
  const { AgentSetupSettings, close } = await loadSettings();
  const { create, act } = await import("react-test-renderer");
  const React = await import("react");
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  const element = () => React.createElement(AgentSetupSettings, { theme: { colors: {} }, layout: { compact: true } });
  await act(async () => {
    renderer = create(element());
    await new Promise((resolve) => setImmediate(resolve));
  });
  rerender = () => renderer.update(element());
  const hook = hooks.find(([name]) => name === "agent.open.before")[1];
  const request = (provider) => ({ provider, mcpServers: {}, appendSystemPrompt: [], background: false, purpose: "interactive" });
  const switches = () => renderer.root.findAll((node) => node.type === "SettingsSwitch");
  const save = () => pressSave(act, renderer, registered);
  try {
    assert.deepEqual(Object.keys((await hook({ request: request("codex-cchp") })).mcpServers), ["mcp_env_plain"]);
    assert.deepEqual(Object.keys((await hook({ request: request("claude-cchp") })).mcpServers), ["mcp_env_pub"]);

    await act(async () => { switches().find((node) => node.props.label === "plain").props.onValueChange(false); });
    await act(async () => { switches().find((node) => node.props.label === "pub").props.onValueChange(false); });
    await save();
    const off = await registered.read.handle({});
    assert.deepEqual(off.values.servers, [{ id: "plain", enabled: false, providers: ["codex-cchp"] }],
      "旧收窄 providers 保留");
    assert.deepEqual(off.values.publicServers,
      [{ id: "pub", enabled: false, providers: ["claude-cchp"], url: "https://pub.example.invalid/mcp" }],
      "公开服务旧收窄 providers 保留");
    assert.equal(await hook({ request: request("codex-cchp") }), undefined);
    assert.equal(await hook({ request: request("claude-cchp") }), undefined);

    await act(async () => {
      renderer.unmount();
      const reread = await registered.read.handle({});
      settings.revision = reread.revision; settings.values = reread.values;
      renderer = create(React.createElement(AgentSetupSettings, { theme: { colors: {} }, layout: { compact: true } }));
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(switches().find((node) => node.props.label === "plain").props.value, false);
    assert.equal(switches().find((node) => node.props.label === "pub").props.value, false);
    await act(async () => { switches().find((node) => node.props.label === "pub").props.onValueChange(true); });
    await act(async () => { switches().find((node) => node.props.label === "plain").props.onValueChange(true); });
    await save();
    assert.deepEqual(Object.keys((await hook({ request: request("codex-cchp") })).mcpServers), ["mcp_env_plain"]);
    assert.deepEqual(Object.keys((await hook({ request: request("claude-cchp") })).mcpServers), ["mcp_env_pub"]);
  } finally {
    cleanup();
    await close();
    delete process.env.PASEO_AGENT_SETUP_CONFIG;
    delete process.env.PASEO_HOME;
    await rm(root, { recursive: true, force: true });
  }
});
