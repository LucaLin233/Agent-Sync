// 真实设置存储与入口 hook：使用 daemon 实际 PluginSettingsStore 实现，写临时目录，
// 不读真实 daemon 设置、不安装插件、不连 MCP。缺该实现时显式跳过。
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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

function fakeServer(settings, handlers) {
  const hooks = [];
  return {
    server: {
      registerSettings() { return settings; },
      handle(contract, handler) { handlers.set(contract.name, handler); },
      addHook(name, handler) { hooks.push([name, handler]); return () => {}; },
    },
    hooks,
  };
}

test("daemon 设置存储保存、重读、冲突与 hook 生效", { skip: STORE ? false : "需要 PASEO_SERVER_SETTINGS_STORE" }, async () => {
  const { PluginSettingsStore } = await import(pathToFileURL(STORE).href);
  const root = await mkdtemp(join(tmpdir(), "paseo-persist-"));
  const home = join(root, "home");
  const startup = join(root, "startup.md");
  await writeFile(startup, "创建会话时可能经启动信道注入角色来源：占位。\n\n仅当前会话角色为 LUNO 时适用本段。你测试。");
  const configPath = join(home, "agent-setup.json");
  await import("node:fs/promises").then(({ mkdir }) => mkdir(home, { recursive: true }));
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
  const handlers = new Map();
  const { server, hooks } = fakeServer(registered.settings, handlers);
  const cleanup = contribute(server);
  const hook = hooks.find(([name]) => name === "agent.open.before")[1];
  const request = () => ({ provider: "codex-cchp", mcpServers: {}, appendSystemPrompt: [], background: false, purpose: "interactive" });

  try {
    const initial = await registered.read.handle({});
    assert.equal(initial.status, "ready");
    assert.equal(initial.revision, "missing");
    assert.deepEqual(Object.keys((await hook({ request: request() })).mcpServers), ["mcp_env_plain"]);

    // 保存 MCP off + 停用受管技能；用真实 revision。
    const saved = await registered.write.handle({
      revision: initial.revision,
      values: {
        sharedEnabled: false,
        skillsEnabled: true,
        disabledSkills: ["luno-ops"],
        servers: [{ id: "plain", enabled: false }],
      },
    });
    assert.equal(saved.status, "saved");
    const persisted = JSON.parse(await readFile(join(home, "plugin-settings", "paseo-agent-setup", "paseo-agent-setup.json"), "utf8"));
    assert.equal(persisted.version, 1);
    assert.deepEqual(persisted.values.disabledSkills, ["luno-ops"]);

    // 模拟插件重载：新 store 实例读同一文件。
    const reloadedStore = new PluginSettingsStore(join(home, "plugin-settings", "paseo-agent-setup"), () => {});
    const reloaded = reloadedStore.register(agentSetupSettings);
    const reread = await reloaded.read.handle({});
    assert.equal(reread.status, "ready");
    assert.equal(reread.revision, saved.revision);
    assert.deepEqual(reread.values.disabledSkills, ["luno-ops"]);

    // 订阅把保存值推到 hook：新会话无 MCP，索引不含停用的受管技能。
    const latest = await hook({ request: request() });
    assert.deepEqual(latest.mcpServers, {});
    assert.doesNotMatch(latest.appendSystemPrompt[0], /luno-ops/);
    assert.match(latest.appendSystemPrompt[0], /luno-core/);

    // 旧 revision 再写必须冲突，不能覆盖。
    const conflict = await registered.write.handle({
      revision: initial.revision,
      values: { sharedEnabled: false, skillsEnabled: true, disabledSkills: [], servers: [{ id: "plain", enabled: true }] },
    });
    assert.equal(conflict.status, "conflict");

    // 用当前 revision 重新打开 MCP，hook 下一次会话恢复注入。
    // 仍用原 store 实例写，才能经它自己的订阅推到 hook（真实插件进程同理）。
    const current = await registered.read.handle({});
    const reopened = await registered.write.handle({
      revision: current.revision,
      values: { sharedEnabled: false, skillsEnabled: true, disabledSkills: [], servers: [{ id: "plain", enabled: true }] },
    });
    assert.equal(reopened.status, "saved");
    const on = await hook({ request: request() });
    assert.deepEqual(Object.keys(on.mcpServers), ["mcp_env_plain"]);
    assert.match(on.appendSystemPrompt[0], /luno-ops/);
  } finally {
    cleanup();
    delete process.env.PASEO_AGENT_SETUP_CONFIG;
    delete process.env.PASEO_HOME;
    await rm(root, { recursive: true, force: true });
  }
});
