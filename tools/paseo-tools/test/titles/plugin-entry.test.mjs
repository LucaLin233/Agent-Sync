import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settingsSchema } from "../../shared/titles/settings.ts";
import { makeTimeline } from "../support/titles.mjs";

// The daemon bundles this plugin, so its sources import "../../shared/rpc"
// without an extension. Node's type stripping needs the extension, so register
// a tiny resolve hook for this test only.
const HOOK_SOURCE = `
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    if (specifier.startsWith(".") && !/\\.[cm]?[jt]sx?$/.test(specifier)) {
      return next(specifier + ".ts", context);
    }
    throw error;
  }
}
`;
register(`data:text/javascript,${encodeURIComponent(HOOK_SOURCE)}`);

// The real entry point: contribute() registers the hooks the daemon calls.
// HOME/PASEO_HOME point at a private temp root so the plugin state never
// touches the live daemon.
async function withSandbox(run) {
  const root = await fs.mkdtemp(join(tmpdir(), "chinese-titles-entry-"));
  const previous = { HOME: process.env.HOME, PASEO_HOME: process.env.PASEO_HOME, PATH: process.env.PATH };
  process.env.HOME = root;
  process.env.PASEO_HOME = join(root, "paseo-home");
  // The completed-turn path attempts the official CLI rename; with no `paseo`
  // on PATH that fails as `cli_missing` instead of spawning a real daemon call.
  process.env.PATH = "/nonexistent-for-plugin-entry-test";
  try {
    return await run(root);
  } finally {
    for (const key of ["HOME", "PASEO_HOME", "PATH"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await fs.rm(root, { recursive: true, force: true });
  }
}

function makePaseo(state) {
  return {
    config: { get: async () => ({ config: { providers: { cchp: { extends: "codex", label: "CCHP" } } } }) },
    providers: {
      snapshot: async () => {
        state.providerSnapshots = (state.providerSnapshots ?? 0) + 1;
        return { entries: [{
          provider: "cchp", status: "ready", enabled: true, models: [{ id: "m1", label: "M", isDefault: true }],
        }] };
      },
      listModels: async () => {
        state.providerListModels = (state.providerListModels ?? 0) + 1;
        return { models: [] };
      },
    },
    projects: { list: async () => ({ projects: [] }) },
    workspaces: {
      list: async () => ({ entries: [{ ...state.workspace }] }),
      ref: () => ({
        refresh: async () => ({ ...state.workspace }),
        setTitle: async (title) => { state.workspace.title = title; return { title }; },
      }),
      create: async () => ({
        agents: {
          create: async () => ({
            run: async () => {
              state.modelCalls += 1;
              return { status: "idle", lastMessage: state.modelAnswer };
            },
            archive: async () => ({}),
          }),
        },
        archive: async () => ({}),
      }),
    },
    agents: {
      list: async () => ({ entries: [{ agent: { ...state.agent } }], pageInfo: { hasMore: false } }),
      ref: () => ({
        refresh: async () => ({ agent: { ...state.agent } }),
        timeline: makeTimeline(state.turns),
      }),
    },
  };
}

async function seedState(root, agentEntry) {
  const dir = join(root, ".paseo", "plugin-data", "paseo-chinese-titles", "daemons",
    createHash("sha256").update(join(root, "paseo-home")).digest("hex").slice(0, 32));
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.writeFile(join(dir, "state.json"), JSON.stringify({
    version: 1,
    initialized: true,
    installedAt: "2026-11-24T00:00:00.000Z",
    projects: {},
    workspaces: { w1: { status: "done", at: "2026-11-24T00:00:00.000Z", title: "已命名的工作区" } },
    agents: { a1: agentEntry },
  }), { encoding: "utf8", mode: 0o600 });
}

async function contributed(root, state, options = {}) {
  // Persist before the engine is constructed: it loads state once on startup.
  if (state.persist) await seedState(root, state.persist);
  const { createChineseTitles } = await import("../../server/titles/plugin.ts");
  const hooks = new Map();
  const rpcs = [];
  const enabled = options.enabled ?? true;
  const settings = {
    read: async () => ({ status: "ready", revision: "1", values: settingsSchema.parse({ enabled, autoNameSessions: true }) }),
    subscribe: () => () => undefined,
  };
  const server = {
    registerSettings: () => settings,
    addHook: (name, handler) => { hooks.set(name, handler); return () => undefined; },
    handle: (contract, handler) => { rpcs.push({ name: contract.name, handler }); },
    registerProvider: () => undefined,
    registerUsageSource: () => undefined,
    registerWorktreeManager: () => () => undefined,
  };
  const titleModule = createChineseTitles(server);
  // The master switch starts the engine the way the daemon does after load.
  titleModule.start();
  const cleanup = () => titleModule.stop();
  const paseo = makePaseo(state);
  return { hooks, rpcs, paseo, cleanup, root };
}

function agentStatePath(root) {
  const namespace = createHash("sha256").update(join(root, "paseo-home")).digest("hex").slice(0, 32);
  return join(root, ".paseo", "plugin-data", "paseo-chinese-titles", "daemons", namespace, "state.json");
}

async function readAgentState(root) {
  const raw = await fs.readFile(agentStatePath(root), "utf8").catch(() => null);
  return raw ? JSON.parse(raw).agents?.a1 ?? {} : {};
}

function initialState() {
  return {
    workspace: {
      id: "w1", projectId: "p1", projectDisplayName: "Paseo",
      workspaceDirectory: "/synthetic/workspace", name: "w1", title: "已命名的工作区",
      background: false, metadata: {}, archivingAt: null,
    },
    agent: {
      id: "a1", workspaceId: "w1", title: "先看 Codex 为什么走 WebSocket",
      background: false, cwd: "/synthetic/workspace", labels: {}, metadata: {},
      lastUserMessageAt: "2026-11-24T00:00:00.000Z",
      createdAt: "2026-11-24T00:00:00.000Z", updatedAt: "2026-11-24T00:00:00.000Z",
    },
    turns: [{ id: "t1", question: "先看 Codex 为什么走 WebSocket", answer: "Codex 与 daemon 之间是 WebSocket 长连接。" }],
    modelAnswer: "排查 Codex 长连接原因",
    modelCalls: 0,
  };
}

test("the plugin registers the official turn hooks and RPCs", async () => {
  await withSandbox(async (root) => {
    const { hooks, rpcs, cleanup } = await contributed(root, initialState());
    try {
      for (const name of [
        "workspace.create.before",
        "workspace.create.after",
        "agent.create.after",
        "agent.turn.before",
        "agent.turn.after",
      ]) {
        assert.equal(typeof hooks.get(name), "function", `${name} must be registered`);
      }
      // The synchronous regenerate RPC was replaced by a start call plus a
      // status read, so a long model run never holds the 30 s transport.
      assert.ok(rpcs.some((entry) => entry.name === "chinese-titles.regenerate-start"));
      assert.ok(rpcs.some((entry) => entry.name === "chinese-titles.regeneration-status"));
      assert.equal(rpcs.some((entry) => entry.name === "chinese-titles.regenerate-workspace"), false);
    } finally {
      cleanup();
    }
  });
});

test("a failed or canceled turn through the real hook spends no naming attempt", async () => {
  await withSandbox(async (root) => {
    const state = initialState();
    const { hooks, paseo, cleanup } = await contributed(root, state);
    try {
      for (const outcome of [{ kind: "failed", error: { message: "boom" } }, { kind: "canceled", reason: "user" }]) {
        await hooks.get("agent.turn.after")({ agent: { id: "a1" }, turnId: "t1", outcome }, { paseo });
      }
      assert.equal(state.modelCalls, 0, "no model call for an unfinished turn");
      const saved = await readAgentState(root);
      assert.equal(saved.attempts, undefined);
      assert.equal(saved.status, "pending");
    } finally {
      cleanup();
    }
  });
});

test("a completed turn through the real hook reaches the model and records the attempt", async () => {
  await withSandbox(async (root) => {
    const state = initialState();
    const { hooks, paseo, cleanup } = await contributed(root, state);
    try {
      await hooks.get("agent.turn.after")(
        { agent: { id: "a1" }, turnId: "t1", outcome: { kind: "completed" } },
        { paseo },
      );
      assert.equal(state.modelCalls, 1, "the completed turn is naming material");
      const saved = await readAgentState(root);
      assert.equal(saved.lastTurnId, "t1");
      assert.equal(saved.attempts, 1);
      // The CLI rename cannot run in the test sandbox; the attempt is still
      // recorded and the provisional title is untouched.
      assert.notEqual(saved.status, "done");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
    } finally {
      cleanup();
    }
  });
});

test("after a session is named, later turns do no reads and no model calls", async () => {
  await withSandbox(async (root) => {
    const state = initialState();
    // A completed, named session: the state records the title it wrote.
    state.agent.title = "排查 Codex 长连接原因";
    state.persist = {
      status: "done", at: "2026-11-24T00:00:00.000Z", title: "排查 Codex 长连接原因",
      attempts: 1, lastTurnId: "t1", workspaceId: "w1",
    };
    const { hooks, paseo, cleanup } = await contributed(root, state);
    try {
      let reads = 0;
      const originalRef = paseo.agents.ref;
      paseo.agents.ref = (id) => {
        const handle = originalRef(id);
        return {
          ...handle,
          refresh: async () => { reads += 1; return handle.refresh(); },
        };
      };
      await hooks.get("agent.turn.after")(
        { agent: { id: "a1" }, turnId: "t2", outcome: { kind: "completed" } },
        { paseo },
      );
      assert.equal(reads, 0, "a finished session causes no agent refresh");
      assert.equal(state.modelCalls, 0, "and no model call");
      assert.equal(state.agent.title, "排查 Codex 长连接原因");
    } finally {
      cleanup();
    }
  });
});


test("a settings read that resolves after a stop/restart never launches the old engine's CLI baseline", async () => {
  await withSandbox(async (root) => {
    const binDir = join(root, "bin");
    await fs.mkdir(binDir, { recursive: true, mode: 0o700 });
    const log = join(root, "paseo-cli.log");
    const script = join(binDir, "paseo");
    await fs.writeFile(script, `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(log)}
case "$1 $2" in
  "project ls") printf '[]\\n' ;;
  "workspace ls") printf '[]\\n' ;;
  "agent ls") printf '[]\\n' ;;
  *) printf '{}\\n' ;;
esac
`, { mode: 0o755 });
    process.env.PATH = `${binDir}:/nonexistent-for-plugin-entry-test`;

    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let holdRead = false;
    const state = initialState();
    const { createChineseTitles } = await import("../../server/titles/plugin.ts");
    const settings = {
      read: async () => {
        if (holdRead) {
          holdRead = false;
          entered.resolve();
          await release.promise;
        }
        return { status: "ready", revision: "1", values: settingsSchema.parse({ enabled: true, autoNameSessions: true }) };
      },
      subscribe: () => () => undefined,
    };
    const hooks = new Map();
    const server = {
      registerSettings: () => settings,
      addHook: (name, handler) => { hooks.set(name, handler); return () => undefined; },
      handle: () => undefined,
      registerProvider: () => undefined,
      registerUsageSource: () => undefined,
      registerWorktreeManager: () => () => undefined,
    };
    const titleModule = createChineseTitles(server);
    const readLog = async () =>
      (await fs.readFile(log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
    const waitForLog = async (expected) => {
      for (let attempt = 0; attempt < 300; attempt += 1) {
        const lines = await readLog();
        if (lines.length >= expected) return lines;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return readLog();
    };
    try {
      // The switch's initial read starts the first engine and its baseline.
      const initial = await waitForLog(3);
      assert.equal(initial.length, 3);

      // Stop, then start a new engine whose settings read stays pending.
      titleModule.stop();
      holdRead = true;
      titleModule.start();
      await entered.promise;

      // Immediate reopen while the old read is pending: the fresh engine runs
      // its own three baseline queries.
      titleModule.stop();
      titleModule.start();
      const before = await waitForLog(6);
      assert.equal(before.length, 6, "the fresh engine runs the three baseline queries");

      // Release the old settings read: it must see engine !== current and stop
      // instead of launching a second set of three CLI queries.
      release.resolve();
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.deepEqual(await readLog(), before, "the disposed instance launches no duplicate CLI baseline");
    } finally {
      titleModule.stop();
    }
  });
});


test("the provider catalog RPC is empty and query-free when the module is off", async () => {
  await withSandbox(async (root) => {
    const state = initialState();
    const { rpcs, paseo, cleanup } = await contributed(root, state, { enabled: false });
    try {
      cleanup();
      const catalog = rpcs.find((entry) => entry.name === "chinese-titles.provider-catalog");
      assert.ok(catalog, "catalog RPC is registered");
      const result = await catalog.handler({}, { paseo });
      assert.deepEqual(result.providers, []);
      assert.equal(state.providerSnapshots ?? 0, 0, "disabled catalog performs no provider snapshot");
      assert.equal(state.providerListModels ?? 0, 0, "disabled catalog performs no model queries");
    } finally {
      cleanup();
    }
  });
});

test("the provider catalog RPC answers while enabled even before the engine starts", async () => {
  await withSandbox(async (root) => {
    const state = initialState();
    const { rpcs, paseo, cleanup } = await contributed(root, state, { enabled: true });
    try {
      // The engine is stopped, but the current settings are enabled: the
      // read-only catalog must still answer so the settings screen can load it.
      cleanup();
      const catalog = rpcs.find((entry) => entry.name === "chinese-titles.provider-catalog");
      assert.ok(catalog, "catalog RPC is registered");
      const result = await catalog.handler({}, { paseo });
      assert.equal(result.providers.length, 1);
      assert.equal(result.providers[0].id, "cchp");
      assert.equal(state.providerSnapshots, 1);
    } finally {
      cleanup();
    }
  });
});

test("the background reconcile timer uses the plugin's long-lived server.paseo, not a disposed caller scope", async () => {
  await withSandbox(async (root) => {
    const state = initialState();
    state.persist = {
      status: "done", at: "2026-11-24T00:00:00.000Z", title: "排查 Codex 长连接原因",
      attempts: 1, lastTurnId: "t1", workspaceId: "w1",
    };
    await seedState(root, state.persist);
    const { createChineseTitles } = await import("../../server/titles/plugin.ts");
    const settings = {
      read: async () => ({ status: "ready", revision: "1", values: settingsSchema.parse({ enabled: true, autoNameSessions: true }) }),
      subscribe: () => () => undefined,
    };
    const rpcs = [];
    const longPaseo = makePaseo(state);
    let longListCalls = 0;
    const longList = longPaseo.workspaces.list;
    longPaseo.workspaces.list = async () => { longListCalls += 1; return longList(); };
    const scopedPaseo = makePaseo(state);
    let scopedClosed = false;
    const scopedList = scopedPaseo.workspaces.list;
    scopedPaseo.workspaces.list = async () => {
      if (scopedClosed) throw new Error("Caller-scoped context.paseo cannot be used after its handler returned");
      return scopedList();
    };
    const server = {
      paseo: longPaseo,
      registerSettings: () => settings,
      addHook: () => () => undefined,
      handle: (contract, handler) => { rpcs.push({ name: contract.name, handler }); },
      registerProvider: () => undefined,
      registerUsageSource: () => undefined,
      registerWorktreeManager: () => () => undefined,
    };
    const titleModule = createChineseTitles(server);
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => { warnings.push(args.join(" ")); };
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      titleModule.start();
      const reconcile = rpcs.find((entry) => entry.name === "chinese-titles.reconcile");
      assert.ok(reconcile, "reconcile RPC is registered");
      const result = await reconcile.handler({}, { paseo: scopedPaseo });
      assert.equal(result.ok, true);
      // Paseo 0.23.0 disposes the caller-scoped client as soon as the RPC
      // handler returns; the 20 s timer must not reuse it.
      scopedClosed = true;
      const before = longListCalls;
      mock.timers.tick(20_000);
      for (let attempt = 0; attempt < 200 && longListCalls === before; attempt += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      assert.ok(longListCalls > before, "the timer reconciled through long-lived server.paseo");
      // Let the triggered reconcile finish reading and saving before asserting.
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(warnings.filter((line) => line.includes("reconcile failed")), []);
    } finally {
      mock.timers.reset();
      console.warn = originalWarn;
      titleModule.stop();
    }
  });
});
