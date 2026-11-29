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
