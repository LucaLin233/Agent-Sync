import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { createHash } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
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
      list: async () => ({ entries: state.workspaces ? Object.values(state.workspaces).map((item) => ({ ...item })) : [{ ...state.workspace }] }),
      ref: (id) => {
        const get = () => state.workspaces?.[id] ?? (id === state.workspace.id ? state.workspace : null);
        return {
          refresh: async () => {
            const item = get();
            return item ? { ...item } : null;
          },
          setTitle: async (title) => {
            const item = get();
            if (item) item.title = title;
            return { title };
          },
        };
      },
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
      list: async () => ({
        entries: (state.agents ?? [state.agent]).map((agent) => ({ agent: { ...agent } })),
        pageInfo: { hasMore: false },
      }),
      ref: (id) => ({
        refresh: async () => {
          const agent = (state.agents ?? [state.agent]).find((entry) => entry.id === id);
          return agent ? { agent: { ...agent } } : null;
        },
        update: async (patch) => {
          const agent = (state.agents ?? [state.agent]).find((entry) => entry.id === id);
          if (!agent) throw new Error("agent_missing");
          if (typeof patch?.title === "string") agent.title = patch.title;
        },
        timeline: makeTimeline(state.turnsByAgent?.[id] ?? state.turns),
      }),
    },
    ...(state.withAccess === false ? {} : {
      access: {
        status: async () => {
          if (state.accessError) throw state.accessError;
          return {
            policy: { mode: "open" },
            currentAccount: {
              id: state.accountId ?? "acct-1",
              permissions: state.permissions ?? ["daemon.read", "workspace.read", "workspace.write", "workspace.manage"],
            },
          };
        },
      },
    }),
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


function guardedPaseo(state) {
  let closed = false;
  const wrap = (value) => {
    if (typeof value === "function") {
      return (...args) => {
        if (closed) throw new Error("Caller-scoped context.paseo was disposed");
        const out = value(...args);
        return out && typeof out.then === "function" ? out.then(wrap) : wrap(out);
      };
    }
    if (value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Promise)) {
      return new Proxy(value, { get: (target, key) => wrap(target[key]) });
    }
    return value;
  };
  return {
    paseo: wrap(makePaseo(state)),
    close() { closed = true; },
  };
}

async function withEntry(serverExtras, run) {
  return await withSandbox(async (root) => {
    const { createChineseTitles } = await import("../../server/titles/plugin.ts");
    const hooks = new Map();
    const rpcs = [];
    const subscriptions = [];
    const settings = {
      read: async () => ({ status: "ready", revision: "1", values: settingsSchema.parse({ enabled: true, autoNameSessions: true }) }),
      subscribe: () => () => undefined,
    };
    const server = {
      registerSettings: () => settings,
      addHook: (name, handler) => { hooks.set(name, handler); return () => undefined; },
      handle: (contract, handler) => {
        if ("event" in contract) subscriptions.push({ name: contract.name, handler, contract });
        else rpcs.push({ name: contract.name, handler, contract });
      },
      registerProvider: () => undefined,
      registerUsageSource: () => undefined,
      registerWorktreeManager: () => () => undefined,
      ...serverExtras,
    };
    const titleModule = createChineseTitles(server);
    titleModule.start();
    try {
      return await run({ root, rpcs, hooks, subscriptions, server });
    } finally {
      titleModule.stop();
    }
  });
}


async function createTitleRuntime(paseo) {
  const { createChineseTitles } = await import("../../server/titles/plugin.ts");
  const rpcs = [];
  const subscriptions = [];
  const settings = {
    read: async () => ({ status: "ready", revision: "1", values: settingsSchema.parse({ enabled: true, autoNameSessions: true }) }),
    subscribe: () => () => undefined,
  };
  const server = {
    ...(paseo ? { paseo } : {}),
    registerSettings: () => settings,
    addHook: () => () => undefined,
    handle: (contract, handler) => {
      if ("event" in contract) subscriptions.push({ name: contract.name, handler, contract });
      else rpcs.push({ name: contract.name, handler, contract });
    },
    registerProvider: () => undefined,
    registerUsageSource: () => undefined,
    registerWorktreeManager: () => () => undefined,
  };
  const titleModule = createChineseTitles(server);
  return { rpcs, subscriptions, titleModule };
}

async function openCaller(subscriptions, subscriptionPaseo, account = { id: "acct-1", permissions: ["daemon.read", "workspace.read", "workspace.write", "workspace.manage"] }, origin = { sessionId: "sess-1" }, rpcPaseo = subscriptionPaseo) {
  const subscription = subscriptions.find((entry) => entry.name === "chinese-titles.caller");
  assert.ok(subscription, "caller subscription is registered");
  const controller = new AbortController();
  const events = [];
  const cleanup = await subscription.handler({ attempt: 0 }, {
    paseo: subscriptionPaseo,
    account,
    origin,
    signal: controller.signal,
    push: async (event) => { events.push(event); },
  });
  return {
    // The subscription client stays alive; each RPC handler's own scoped
    // client is separate and disposed after the handler returns.
    context: { paseo: rpcPaseo, account, origin },
    subscriptionContext: { paseo: subscriptionPaseo, account, origin },
    events,
    release: async () => {
      controller.abort();
      if (typeof cleanup === "function") await cleanup();
    },
  };
}

async function waitJob(handler, workspaceId, context) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const state = await handler({ workspaceId }, context);
    if (state.status !== "running") return state;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return { status: "timeout" };
}

test("a preview background job uses the caller subscription client after the RPC scope is disposed (normal single-session workspace)", async () => {
  const state = initialState();
  state.modelAnswer = "修复中文标题后台读取失败";
  const longPaseo = makePaseo(state);
  const scoped = guardedPaseo(state);
  const subscription = guardedPaseo(state);
  await withEntry({ paseo: longPaseo }, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, subscription.paseo, undefined, undefined, scoped.paseo);
    assert.deepEqual(caller.events, [{ ready: true, attempt: 0 }]);
    const started = await start.handler({ workspaceId: "w1", scope: "both", previewOnly: true }, caller.context);
    assert.equal(started.status, "started");
    scoped.close();
    const done = await waitJob(status.handler, "w1", caller.subscriptionContext);
    assert.equal(done.status, "done");
    assert.equal(done.result.status, "preview", JSON.stringify(done.result));
    assert.equal(done.result.preview?.agentId, "a1");
    assert.equal(done.result.workspaceUpdated, false);
    assert.equal(done.result.sessionUpdated, false);
    assert.equal(state.workspace.title, "已命名的工作区");
    assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
    await caller.release();
  });
});

test("the archived first session does not stop previewing the second session", async () => {
  const state = initialState();
  state.modelAnswer = "排查会话标题后台读取";
  state.agents = [
    { ...state.agent, id: "a0", title: "已归档首会话", archivedAt: "2026-11-23T00:00:00.000Z" },
    { ...state.agent, id: "a1", title: "第二个会话" },
  ];
  state.turnsByAgent = {
    a0: [{ id: "t0", question: "旧问题", answer: "旧回答" }],
    a1: [{ id: "t1", question: "第二个问题", answer: "第二个回答" }],
  };
  const longPaseo = makePaseo(state);
  const scoped = guardedPaseo(state);
  const subscription = guardedPaseo(state);
  await withEntry({ paseo: longPaseo }, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, subscription.paseo, undefined, undefined, scoped.paseo);
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, caller.context);
    assert.equal(started.status, "started", JSON.stringify(started));
    scoped.close();
    const done = await waitJob(status.handler, "w1", caller.subscriptionContext);
    assert.equal(done.status, "done");
    assert.equal(done.result.status, "preview", JSON.stringify(done.result));
    assert.equal(done.result.preview?.agentId, "a1");
    assert.equal(done.result.workspaceUpdated, false);
    assert.equal(done.result.sessionUpdated, false);
    assert.equal(state.workspace.title, "已命名的工作区");
    await caller.release();
  });
});

test("all three preview scopes do not write any title", async () => {
  for (const scope of ["both", "workspace", "session"]) {
    const state = initialState();
    state.modelAnswer = "三范围预览不写标题";
    const longPaseo = makePaseo(state);
    const scoped = guardedPaseo(state);
    const subscription = guardedPaseo(state);
    await withEntry({ paseo: longPaseo }, async ({ rpcs, subscriptions }) => {
      const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
      const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
      const caller = await openCaller(subscriptions, subscription.paseo, undefined, undefined, scoped.paseo);
      const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope, previewOnly: true }, caller.context);
      assert.equal(started.status, "started", scope);
      scoped.close();
      const done = await waitJob(status.handler, "w1", caller.subscriptionContext);
      assert.equal(done.status, "done", scope);
      assert.equal(done.result.status, "preview", `${scope}: ${JSON.stringify(done.result)}`);
      assert.equal(done.result.preview?.scope, scope);
      assert.equal(done.result.workspaceUpdated, false);
      assert.equal(done.result.sessionUpdated, false);
      assert.equal(state.workspace.title, "已命名的工作区");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
      await caller.release();
    });
  }
});

test("explicit apply writes both targets through the caller subscription lease", async () => {
  const state = initialState();
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const apply = rpcs.find((entry) => entry.name === "chinese-titles.apply-preview");
    const scoped = guardedPaseo(state);
    const caller = await openCaller(subscriptions, scoped.paseo);
    const result = await apply.handler({
      workspaceId: "w1",
      agentId: "a1",
      scope: "both",
      workspaceOriginal: state.workspace.title,
      sessionOriginal: state.agent.title,
      title: "排查后台读取",
    }, caller.context);
    assert.equal(result.status, "done", JSON.stringify(result));
    assert.equal(state.workspace.title, "排查后台读取");
    assert.equal(state.agent.title, "排查后台读取");
    await caller.release();
  });
});

test("manual chain runs with the subscription caller permissions, not server.paseo", async () => {
  const state = initialState();
  state.modelAnswer = "按调用者权限预览";
  let serverPaseoCalls = 0;
  const longPaseo = makePaseo(state);
  const counting = new Proxy(longPaseo, {
    get(target, key) {
      const value = target[key];
      if (value && typeof value === "object") {
        return new Proxy(value, {
          get(inner, innerKey) {
            const innerValue = inner[innerKey];
            if (typeof innerValue === "function") {
              return (...args) => { serverPaseoCalls += 1; return innerValue.apply(inner, args); };
            }
            return innerValue;
          },
        });
      }
      return value;
    },
  });
  await withEntry({ paseo: counting }, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const scoped = guardedPaseo(state);
    const caller = await openCaller(subscriptions, scoped.paseo);
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, caller.context);
    assert.equal(started.status, "started", JSON.stringify(started));
    const done = await waitJob(status.handler, "w1", caller.context);
    assert.equal(done.result.status, "preview", JSON.stringify(done.result));
    assert.equal(serverPaseoCalls, 0, "server.paseo is not used by the manual chain");
    await caller.release();
  });
});

test("a caller missing a required permission is refused instead of widened", async () => {
  for (const missing of ["daemon.read", "workspace.read", "workspace.write", "workspace.manage"]) {
    const state = initialState();
    state.modelAnswer = "不应通过高权限账号执行";
    const full = ["daemon.read", "workspace.read", "workspace.write", "workspace.manage"];
    state.permissions = full.filter((permission) => permission !== missing);
    const longPaseo = makePaseo(state);
    const scoped = guardedPaseo(state);
    await withEntry({ paseo: longPaseo }, async ({ rpcs, subscriptions }) => {
      const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
      const caller = await openCaller(subscriptions, scoped.paseo, { id: "acct-1", permissions: full });
      const result = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, caller.context);
      assert.equal(result.status, "error", missing);
      assert.equal(result.reason, "permission_denied", missing);
      assert.equal(state.modelCalls, 0, missing);
      await caller.release();
    });
  }
});

test("permission revoked while a regeneration preview is running stops before writes", async () => {
  const state = initialState();
  state.modelAnswer = "运行中被撤权不写标题";
  const scoped = guardedPaseo(state);
  scoped.paseo.providers.snapshot = async () => {
    // Revoke permission in the live account status while the background job
    // is already past the start checks and inside the model helper.
    state.permissions = ["daemon.read", "workspace.read"];
    return { entries: [{ provider: "cchp", status: "ready", enabled: true, models: [{ id: "m1", label: "M", isDefault: true }] }] };
  };
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, scoped.paseo);
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "workspace", previewOnly: false }, caller.context);
    assert.equal(started.status, "started");
    const done = await waitJob(status.handler, "w1", caller.context);
    assert.equal(done.status, "done");
    assert.equal(done.result.status, "error", JSON.stringify(done.result));
    assert.equal(done.result.reason, "permission_denied");
    assert.equal(state.workspace.title, "已命名的工作区");
    await caller.release();
  });
});

test("regeneration status binds both jobId and workspaceId results to caller and target", async () => {
  const state = initialState();
  state.modelAnswer = "绑定调用者与目标";
  const scoped = guardedPaseo(state);
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, scoped.paseo);
    const other = await openCaller(subscriptions, scoped.paseo, { id: "acct-2", permissions: ["daemon.read", "workspace.read", "workspace.write", "workspace.manage"] }, { sessionId: "sess-2" });
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "workspace", previewOnly: true }, caller.context);
    assert.equal(started.status, "started");
    for (let i = 0; i < 100; i += 1) {
      const byId = await status.handler({ jobId: started.jobId }, caller.context);
      if (byId.status === "done") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const ownById = await status.handler({ jobId: started.jobId }, caller.context);
    const ownByWorkspace = await status.handler({ workspaceId: "w1" }, caller.context);
    assert.equal(ownById.status, "done", JSON.stringify(ownById));
    assert.equal(ownByWorkspace.status, "done", JSON.stringify(ownByWorkspace));
    assert.equal((await status.handler({ jobId: started.jobId }, other.context)).status, "unknown");
    assert.equal((await status.handler({ workspaceId: "w1" }, other.context)).status, "unknown");
    assert.equal((await status.handler({ jobId: started.jobId, workspaceId: "w2" }, caller.context)).status, "unknown");
    await caller.release();
    await other.release();
  });
});

test("caller without permission or closed subscription cannot start or read status", async () => {
  const state = initialState();
  state.modelAnswer = "撤权后不再交付";
  const scoped = guardedPaseo(state);
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, scoped.paseo);
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "session", previewOnly: true }, caller.context);
    assert.equal(started.status, "started");
    for (let i = 0; i < 100; i += 1) {
      const byId = await status.handler({ jobId: started.jobId }, caller.context);
      if (byId.status === "done") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal((await status.handler({ jobId: started.jobId }, caller.context)).status, "done");
    state.permissions = ["daemon.read"];
    assert.equal((await status.handler({ jobId: started.jobId }, caller.context)).status, "unknown");
    assert.equal((await status.handler({ workspaceId: "w1" }, caller.context)).status, "unknown");
    await caller.release();
  });
});

test("a workspace outside the caller's scope is refused before the background job starts", async () => {
  const state = initialState();
  state.modelAnswer = "不应读取范围外工作区";
  const longPaseo = makePaseo(state);
  const scoped = guardedPaseo(state);
  scoped.paseo.workspaces.ref = () => ({ refresh: async () => null });
  await withEntry({ paseo: longPaseo }, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const caller = await openCaller(subscriptions, scoped.paseo);
    const result = await start.handler({ workspaceId: "w1", scope: "both", previewOnly: true }, caller.context);
    assert.equal(result.status, "error");
    assert.equal(result.reason, "workspace_not_found");
    assert.equal(state.modelCalls, 0);
    await caller.release();
  });
});

test("an out-of-scope or moved session is refused before the background job starts", async () => {
  const state = initialState();
  state.modelAnswer = "不应读取范围外会话";
  const longPaseo = makePaseo(state);
  const scoped = guardedPaseo(state);
  scoped.paseo.agents.ref = () => ({ refresh: async () => null });
  await withEntry({ paseo: longPaseo }, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const caller = await openCaller(subscriptions, scoped.paseo);
    const result = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "session", previewOnly: true }, caller.context);
    assert.equal(result.status, "error");
    assert.equal(result.reason, "session_not_found");
    assert.equal(state.modelCalls, 0);
    await caller.release();
  });
});

test("an older host without access.status keeps the handler account permission behaviour", async () => {
  const state = initialState();
  state.withAccess = false;
  state.modelAnswer = "兼容旧宿主账户信息";
  const longPaseo = makePaseo(state);
  const scoped = guardedPaseo(state);
  await withEntry({ paseo: longPaseo }, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, scoped.paseo);
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, caller.context);
    assert.equal(started.status, "started", JSON.stringify(started));
    const done = await waitJob(status.handler, "w1", caller.context);
    assert.equal(done.result.status, "preview", JSON.stringify(done.result));
    await caller.release();
  });
});

test("session list RPC distinguishes empty, read failure and permission denied without leaking raw errors", async () => {
  const state = initialState();
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const list = rpcs.find((entry) => entry.name === "chinese-titles.workspace-sessions");
    const context = { paseo: makePaseo(state) };
    // empty: only an archived session remains
    state.agents = [{ ...state.agent, archivedAt: "2026-11-23T00:00:00.000Z" }];
    assert.deepEqual(await list.handler({ workspaceId: "w1" }, context), { outcome: "empty", sessions: [] });
    // read failure
    state.agents = [state.agent];
    const failing = makePaseo(state);
    failing.agents.list = async () => { throw new Error("internal sqlite detail for workspace secret-id"); };
    const failed = await list.handler({ workspaceId: "w1" }, { paseo: failing });
    assert.equal(failed.outcome, "read_failed");
    assert.deepEqual(failed.sessions, []);
    assert.equal(JSON.stringify(failed).includes("secret-id"), false, "raw error text is not exposed");
    // permission denied
    const denied = makePaseo(state);
    denied.agents.list = async () => { throw Object.assign(new Error("outside session scope secret-title"), { code: "access_denied" }); };
    const refused = await list.handler({ workspaceId: "w1" }, { paseo: denied });
    assert.equal(refused.outcome, "permission_denied");
    assert.deepEqual(refused.sessions, []);
    assert.equal(JSON.stringify(refused).includes("secret-title"), false, "scope detail is not exposed");
  });
});

test("listWorkspaceSessionsView separates empty conversations, read errors and denials without raw text", async () => {
  await withSandbox(async () => {
    const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
    const { settingsSchema: schema } = await import("../../shared/titles/settings.ts");
    const settings = { read: async () => ({ status: "ready", revision: "1", values: schema.parse({ enabled: true }) }) };
    const engine = new ChineseTitlesEngine(settings);
    try {
      const state = initialState();
      const paseo = makePaseo(state);
      assert.deepEqual(await engine.listWorkspaceSessionsView("w1", paseo), {
        outcome: "ok", sessions: [{ id: "a1", title: state.agent.title, lastActivityAt: state.agent.lastUserMessageAt }],
      });
      state.agents = [{ ...state.agent, archivedAt: "2026-11-23T00:00:00.000Z" }];
      assert.deepEqual(await engine.listWorkspaceSessionsView("w1", paseo), { outcome: "empty", sessions: [] });
      const denied = makePaseo(state);
      denied.agents.list = async () => { throw Object.assign(new Error("permission_denied external-secret"), { code: "permission_denied" }); };
      const deniedResult = await engine.listWorkspaceSessionsView("w1", denied);
      assert.equal(deniedResult.outcome, "permission_denied");
      assert.equal(JSON.stringify(deniedResult).includes("external-secret"), false);
      const broken = makePaseo(state);
      broken.agents.list = async () => { throw new Error("read exploded external-secret"); };
      const brokenResult = await engine.listWorkspaceSessionsView("w1", broken);
      assert.equal(brokenResult.outcome, "read_failed");
      assert.equal(JSON.stringify(brokenResult).includes("external-secret"), false);
    } finally {
      await engine.dispose();
    }
  });
});


test("R3: regenerate-start pins its engine across a suspended workspace refresh during close/restart", async () => {
  await withSandbox(async () => {
    const state = initialState();
    state.modelAnswer = "入口工作区读取不应启动模型";
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let suspend = true;
    const base = makePaseo(state);
    const paseo = new Proxy(base, {
      get(target, key) {
        if (key !== "workspaces") return target[key];
        const workspaces = target.workspaces;
        return {
          ...workspaces,
          ref: (id) => {
            const handle = workspaces.ref(id);
            return {
              ...handle,
              refresh: async () => {
                if (suspend) {
                  suspend = false;
                  entered.resolve();
                  await release.promise;
                }
                return handle.refresh();
              },
            };
          },
        };
      },
    });
    const { rpcs, subscriptions, titleModule } = await createTitleRuntime(paseo);
    try {
      titleModule.start();
      const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
      const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
      const caller = await openCaller(subscriptions, paseo);
      const pending = start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, caller.context);
      await entered.promise;
      titleModule.stop();
      titleModule.start();
      release.resolve();
      const result = await pending;
      assert.equal(result.status, "error", JSON.stringify(result));
      assert.equal(result.reason, "disabled");
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(state.modelCalls, 0, "the old handler starts no model after the restart");
      assert.equal(state.workspace.title, "已命名的工作区");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
      assert.equal((await status.handler({ workspaceId: "w1" }, caller.context)).status, "unknown");
    } finally {
      titleModule.stop();
    }
  });
});

test("R3: regenerate-start pins its engine across a suspended agent refresh during close/restart", async () => {
  await withSandbox(async () => {
    const state = initialState();
    state.modelAnswer = "入口会话读取不应启动模型";
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let suspend = true;
    const base = makePaseo(state);
    const paseo = new Proxy(base, {
      get(target, key) {
        if (key !== "agents") return target[key];
        const agents = target.agents;
        return {
          ...agents,
          ref: (id) => {
            const handle = agents.ref(id);
            return {
              ...handle,
              refresh: async () => {
                if (suspend) {
                  suspend = false;
                  entered.resolve();
                  await release.promise;
                }
                return handle.refresh();
              },
            };
          },
        };
      },
    });
    const { rpcs, subscriptions, titleModule } = await createTitleRuntime(paseo);
    try {
      titleModule.start();
      const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
      const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
      const caller = await openCaller(subscriptions, paseo);
      const pending = start.handler({ workspaceId: "w1", agentId: "a1", scope: "session", previewOnly: true }, caller.context);
      await entered.promise;
      titleModule.stop();
      titleModule.start();
      release.resolve();
      const result = await pending;
      assert.equal(result.status, "error", JSON.stringify(result));
      assert.equal(result.reason, "disabled");
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(state.modelCalls, 0, "the old handler starts no model after the restart");
      assert.equal(state.workspace.title, "已命名的工作区");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
      const fresh = await status.handler({ jobId: "rg_any" }, caller.context);
      assert.equal(fresh.status, "unknown");
    } finally {
      titleModule.stop();
    }
  });
});

test("R3: regenerate-start returns disabled when the module is off", async () => {
  await withSandbox(async () => {
    const state = initialState();
    const paseo = makePaseo(state);
    const { rpcs, titleModule } = await createTitleRuntime(paseo);
    try {
      titleModule.start();
      titleModule.stop();
      const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
      const result = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, { paseo });
      assert.deepEqual(result, { status: "error", reason: "disabled" });
      assert.equal(state.modelCalls, 0);
    } finally {
      titleModule.stop();
    }
  });
});

test("R3: a workspace read suspended during close/restart does not register on the new engine or start a model", async () => {
  await withSandbox(async () => {
    const state = initialState();
    state.modelAnswer = "旧会话读取不应启动模型";
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let suspend = true;
    const scoped = guardedPaseo(state);
    const originalRef = scoped.paseo.agents.ref;
    const timelinePaseo = new Proxy(scoped.paseo, {
      get(target, key) {
        if (key !== "agents") return target[key];
        return {
          ...target.agents,
          ref: (id) => {
            const handle = originalRef(id);
            return {
              ...handle,
              timeline: {
                refetch: async (options) => {
                  if (suspend) {
                    suspend = false;
                    entered.resolve();
                    await release.promise;
                  }
                  return handle.timeline.refetch(options);
                },
              },
            };
          },
        };
      },
    });
    const { createChineseTitles } = await import("../../server/titles/plugin.ts");
    const rpcs = [];
    const subscriptions = [];
    const settings = {
      read: async () => ({ status: "ready", revision: "1", values: settingsSchema.parse({ enabled: true }) }),
      subscribe: () => () => undefined,
    };
    const server = {
      registerSettings: () => settings,
      addHook: () => () => undefined,
      handle: (contract, handler) => {
        if ("event" in contract) subscriptions.push({ name: contract.name, handler, contract });
        else rpcs.push({ name: contract.name, handler, contract });
      },
      registerProvider: () => undefined,
      registerUsageSource: () => undefined,
      registerWorktreeManager: () => () => undefined,
    };
    const titleModule = createChineseTitles(server);
    try {
      titleModule.start();
      const caller = await openCaller(subscriptions, timelinePaseo, { id: "acct-1", permissions: ["daemon.read", "workspace.read", "workspace.write", "workspace.manage"] }, { sessionId: "s" }, scoped.paseo);
      const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
      const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
      const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "workspace", previewOnly: false }, caller.context);
      assert.equal(started.status, "started", JSON.stringify(started));
      await entered.promise;
      titleModule.stop();
      titleModule.start();
      release.resolve();
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(state.modelCalls, 0, "the disposed engine starts no model after its suspended read");
      assert.equal(state.workspace.title, "已命名的工作区");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
      const fresh = await status.handler({ jobId: started.jobId }, caller.subscriptionContext);
      assert.equal(fresh.status, "unknown");
      await caller.release();
    } finally {
      titleModule.stop();
    }
  });
});

test("R3: a conversation read held by a stale engine is guarded and cannot start a model or register a job after restart", async () => {
  await withSandbox(async () => {
    const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
    const { settingsSchema: schema } = await import("../../shared/titles/settings.ts");
    const state = initialState();
    state.modelAnswer = "旧会话读取不应启动模型";
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const paseo = makePaseo(state);
    const originalTimeline = paseo.agents.ref;
    let firstRead = true;
    paseo.agents.ref = (id) => {
      const handle = originalTimeline(id);
      return {
        ...handle,
        timeline: {
          refetch: async (options) => {
            if (firstRead) {
              firstRead = false;
              entered.resolve();
              await release.promise;
            }
            return handle.timeline.refetch(options);
          },
        },
      };
    };
    const settings = { read: async () => ({ status: "ready", revision: "1", values: schema.parse({ enabled: true, titleMaxChars: 28 }) }) };
    const engine = new ChineseTitlesEngine(settings);
    const started = engine.startRegeneration("w1", paseo, "a1", "workspace", false, { key: "acct-1::sess-1" });
    assert.equal(started.status, "started");
    await entered.promise;
    // Dispose the engine (close/restart) while the conversation read is suspended.
    await engine.dispose();
    release.resolve();
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(state.modelCalls, 0, "the disposed instance starts no model after its suspended read");
    assert.equal(state.workspace.title, "已命名的工作区");
    assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
    assert.deepEqual(engine.regenerationStatus({ jobId: started.jobId }), { status: "unknown" });
  });
});


test("R4: regenerate-start distinguishes empty targets, read exceptions and denials without raw text", async () => {
  const cases = [
    {
      name: "empty workspace",
      patch: (paseo) => { paseo.workspaces.ref = () => ({ refresh: async () => null }); },
      reason: "workspace_not_found",
      secret: null,
    },
    {
      name: "empty session",
      patch: (paseo) => { paseo.agents.ref = () => ({ refresh: async () => ({ agent: null }) }); },
      reason: "session_not_found",
      secret: null,
    },
    {
      name: "session in another workspace",
      patch: (paseo, state) => {
        paseo.agents.ref = () => ({ refresh: async () => ({ agent: { ...state.agent, workspaceId: "w2" } }) });
      },
      reason: "session_not_found",
      secret: null,
    },
    {
      name: "denied read",
      patch: (paseo) => {
        paseo.workspaces.ref = () => ({
          refresh: async () => { throw Object.assign(new Error("access_denied workspace secret-id"), { code: "access_denied" }); },
        });
      },
      reason: "permission_denied",
      secret: "secret-id",
    },
    {
      name: "ordinary read exception",
      patch: (paseo) => {
        paseo.workspaces.ref = () => ({ refresh: async () => { throw new Error("range-secret-42 read exploded"); } });
      },
      reason: "read_failed",
      secret: "range-secret-42",
    },
  ];
  for (const item of cases) {
    const state = initialState();
    const paseo = makePaseo(state);
    item.patch(paseo, state);
    await withEntry({}, async ({ rpcs, subscriptions }) => {
      const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
      const context = await openCaller(subscriptions, paseo);
      const result = await start.handler(
        { workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true },
        context.context,
      );
      await context.release();
      assert.equal(result.status, "error", `${item.name}: ${JSON.stringify(result)}`);
      assert.equal(result.reason, item.reason, item.name);
      assert.equal(state.modelCalls, 0, `${item.name}: no model starts`);
      if (item.secret) {
        assert.equal(JSON.stringify(result).includes(item.secret), false, `${item.name}: raw error text is not exposed`);
      }
    });
  }
});

test("R4: the regenerate panel maps disabled and read_failed to fixed messages", () => {
  const source = readFileSync(new URL("../../client/titles/regenerate.tsx", import.meta.url), "utf8");
  const messages = source.slice(source.indexOf("const MESSAGES"), source.indexOf("const activityParts"));
  assert.match(messages, /read_failed:\s*"[^"]+"/);
  assert.match(messages, /disabled:\s*"[^"]+"/);
  assert.doesNotMatch(messages, /read_failed:[^\n]*\$\{/);
  assert.doesNotMatch(messages, /disabled:[^\n]*\$\{/);
});

test("R4: partial result wording follows the written flags and never says no title changed", async () => {
  await withSandbox(async () => {
    const { partialResultMessage } = await import("../../client/titles/partial-result.ts");
    const title = "排查后台读取失败";
    const panel = readFileSync(new URL("../../client/titles/regenerate.tsx", import.meta.url), "utf8");
    assert.match(panel, /import \{ partialResultMessage \} from "\.\/partial-result\.ts"/);
    assert.match(panel, /partialResultMessage\(result, scope\)/);
    // The partial MESSAGES fallback must not be used for partial results.
    const sourceMessages = panel.slice(panel.indexOf("const MESSAGES"), panel.indexOf("const activityParts"));
    assert.match(sourceMessages, /session_read_failed:\s*"[^"]+"/);

    const cases = [
      {
        name: "workspace written, session read failed",
        result: { title, reason: "session_read_failed", workspaceUpdated: true, sessionUpdated: false },
        must: [/工作区已更新/, /所选会话未更新/, /读取所选会话失败/, /仅所选会话/],
      },
      {
        name: "workspace written, permission re-check read failed",
        result: { title, reason: "read_failed", workspaceUpdated: true, sessionUpdated: false },
        must: [/工作区已更新/, /所选会话未更新/, /读取权限或目标信息失败/, /仅所选会话/],
      },
      {
        name: "workspace written, session denied",
        result: { title, reason: "permission_denied", workspaceUpdated: true, sessionUpdated: false },
        must: [/工作区已更新/, /所选会话未更新/, /没有重命名所需的权限/],
      },
      {
        name: "session written, workspace read failed (reverse)",
        result: { title, reason: "workspace_read_failed", workspaceUpdated: false, sessionUpdated: true },
        must: [/所选会话已更新/, /工作区未更新/, /读取工作区失败/, /仅工作区/],
      },
      {
        name: "session written, workspace denied (reverse)",
        result: { title, reason: "permission_denied", workspaceUpdated: false, sessionUpdated: true },
        must: [/所选会话已更新/, /工作区未更新/, /没有重命名所需的权限/],
      },
      {
        name: "both written, state save failed",
        result: { title, reason: "state_save_failed", workspaceUpdated: true, sessionUpdated: true },
        must: [/工作区和所选会话已更新/, /本地状态保存失败/],
      },
      {
        name: "neither written fallback still names the reason",
        result: { title, reason: "read_failed", workspaceUpdated: false, sessionUpdated: false },
        must: [/工作区和所选会话都未更新/, /读取权限或目标信息失败/],
      },
    ];
    for (const item of cases) {
      const message = partialResultMessage(item.result, "both");
      for (const pattern of item.must) assert.match(message, pattern, `${item.name}: ${message}`);
      assert.doesNotMatch(message, /未修改标题|未修改任何标题/, `${item.name}: ${message}`);
    }
  });
});

test("R2: status rejects a changed target and a revoked caller even by jobId", async () => {
  const state = initialState();
  state.modelAnswer = "绑定目标与撤权";
  const scoped = guardedPaseo(state);
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, scoped.paseo);
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "workspace", previewOnly: true }, caller.context);
    assert.equal(started.status, "started");
    for (let i = 0; i < 100; i += 1) {
      const byId = await status.handler({ jobId: started.jobId }, caller.context);
      if (byId.status === "done") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal((await status.handler({ jobId: started.jobId }, caller.context)).status, "done");
    // The target workspace disappears from the caller's scope while the job
    // finished; delivery is withheld instead of returning another scope's data.
    scoped.paseo.workspaces.ref = () => ({ refresh: async () => null });
    assert.equal((await status.handler({ jobId: started.jobId }, caller.context)).status, "unknown");
    await caller.release();
  });
});

test("R1/R2: another client session of the same account cannot read the first caller's job", async () => {
  const state = initialState();
  state.modelAnswer = "同账号不同会话隔离";
  const scoped = guardedPaseo(state);
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, scoped.paseo, { id: "acct-1", permissions: ["daemon.read", "workspace.read", "workspace.write", "workspace.manage"] }, { sessionId: "sess-1" });
    const sameAccountOtherSession = await openCaller(subscriptions, scoped.paseo, { id: "acct-1", permissions: ["daemon.read", "workspace.read", "workspace.write", "workspace.manage"] }, { sessionId: "sess-2" });
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "workspace", previewOnly: true }, caller.context);
    assert.equal(started.status, "started");
    for (let i = 0; i < 100; i += 1) {
      const byId = await status.handler({ jobId: started.jobId }, caller.context);
      if (byId.status === "done") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal((await status.handler({ jobId: started.jobId }, sameAccountOtherSession.context)).status, "unknown");
    assert.equal((await status.handler({ workspaceId: "w1" }, sameAccountOtherSession.context)).status, "unknown");
    assert.equal((await status.handler({ jobId: started.jobId }, caller.context)).status, "done");
    await caller.release();
    await sameAccountOtherSession.release();
  });
});

test("R4: empty conversation, read exception and access denial are distinct and leak no raw text", async () => {
  await withSandbox(async () => {
    const { regenerateWorkspaceTitle } = await import("../../server/titles/regenerate.ts");
    const { settingsSchema: schema } = await import("../../shared/titles/settings.ts");
    const settings = schema.parse({ enabled: true, titleMaxChars: 28 });
    const baseState = initialState();
    const makeOptions = (paseo, readConversation) => ({
      paseo,
      settings,
      workspaceId: "w1",
      agentId: "a1",
      scope: "workspace",
      previewOnly: true,
      claims: new Set(),
      agentClaims: new Set(),
      generateConversation: async () => ({ title: "不应调用模型" }),
      listAgents: async () => [{ ...baseState.agent }],
      readConversation,
      renameSession: async () => ({ ok: true }),
    });
    const paseo = makePaseo(baseState);
    const empty = await regenerateWorkspaceTitle(makeOptions(paseo, async () => ({ text: "   ", turns: 0, segments: [], coveredTurns: 0, coverage: { kind: "full" } })));
    assert.equal(empty.status, "skipped");
    assert.equal(empty.reason, "empty_conversation");
    const unavailable = await regenerateWorkspaceTitle(makeOptions(paseo, async () => { throw new Error("raw range-secret error"); }));
    assert.equal(unavailable.status, "error");
    assert.equal(unavailable.reason, "read_failed");
    assert.equal(JSON.stringify(unavailable).includes("range-secret"), false);
    const denied = await regenerateWorkspaceTitle(makeOptions(paseo, async () => { throw Object.assign(new Error("access_denied outside scope secret-id"), { code: "access_denied" }); }));
    assert.equal(denied.status, "error");
    assert.equal(denied.reason, "permission_denied");
    assert.equal(JSON.stringify(denied).includes("secret-id"), false);
  });
});


test("R1: all six RPCs and caller subscription contract require daemon.manage", async () => {
  const rpc = await import("../../shared/titles/rpc.ts");
  for (const contract of [
    rpc.reconcileRpc, rpc.titleCatalogRpc, rpc.listWorkspaceSessionsRpc,
    rpc.startRegenerationRpc, rpc.regenerationStatusRpc, rpc.applyTitlePreviewRpc,
    rpc.regenerationCallerSubscription,
  ]) {
    assert.deepEqual(contract.permissions, ["daemon.manage"], contract.name);
  }
  // 0.23.0 permissions arrays are OR: daemon.manage alone is enough even
  // when workspace.* or hub.execute are absent from the account.
  let allowed = 0;
  for (const contract of [rpc.reconcileRpc, rpc.titleCatalogRpc, rpc.listWorkspaceSessionsRpc, rpc.startRegenerationRpc, rpc.regenerationStatusRpc, rpc.applyTitlePreviewRpc, rpc.regenerationCallerSubscription]) {
    if ((contract.permissions ?? []).includes("daemon.manage")) allowed += 1;
  }
  assert.equal(allowed, 7);
});

test("R1: hub.execute does not replace workspace.* and handler session ceiling cannot be widened by access.status", async () => {
  const state = initialState();
  state.permissions = ["daemon.read", "hub.execute", "workspace.read", "workspace.write", "workspace.manage"];
  const scoped = guardedPaseo(state);
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    // Account status has every permission, but the handler snapshot carries
    // a narrower session ceiling missing workspace.write.
    const caller = await openCaller(subscriptions, scoped.paseo, { id: "acct-1", permissions: ["daemon.read", "workspace.read", "workspace.manage"] });
    const result = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, caller.context);
    assert.equal(result.status, "error");
    assert.equal(result.reason, "permission_denied");
    assert.equal(state.modelCalls, 0);
    await caller.release();
  });
  const state2 = initialState();
  state2.withAccess = false;
  state2.permissions = ["daemon.read", "hub.execute", "workspace.read", "workspace.manage"];
  const scoped2 = guardedPaseo(state2);
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const caller = await openCaller(subscriptions, scoped2.paseo, { id: "acct-1", permissions: ["daemon.read", "hub.execute", "workspace.read", "workspace.manage"] });
    const result = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, caller.context);
    assert.equal(result.status, "error");
    assert.equal(result.reason, "permission_denied");
    await caller.release();
  });
});

test("R2: omitted agentId binds the selected session to the job and a moved session withholds delivery", async () => {
  const state = initialState();
  state.modelAnswer = "绑定实际选中会话";
  const scoped = guardedPaseo(state);
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, scoped.paseo);
    const started = await start.handler({ workspaceId: "w1", scope: "both", previewOnly: true }, caller.context);
    assert.equal(started.status, "started");
    const done = await waitJob(status.handler, "w1", caller.context);
    assert.equal(done.status, "done");
    assert.equal(done.result.preview?.agentId, "a1");
    // After selecting the implicit session, the session leaves the workspace.
    state.agent.workspaceId = "w2";
    assert.equal((await status.handler({ jobId: started.jobId }, caller.context)).status, "unknown");
    assert.equal((await status.handler({ workspaceId: "w1" }, caller.context)).status, "unknown");
    await caller.release();
  });
});

test("R3: apply-preview pins the engine across suspended authorization and returns disabled after close/restart", async () => {
  await withSandbox(async () => {
    const state = initialState();
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const base = makePaseo(state);
    let suspend = true;
    const paseo = { ...base, access: { status: async () => {
      if (suspend) { suspend = false; entered.resolve(); await release.promise; }
      return base.access.status();
    } } };
    const { rpcs, subscriptions, titleModule } = await createTitleRuntime(paseo);
    try {
      titleModule.start();
      const apply = rpcs.find((entry) => entry.name === "chinese-titles.apply-preview");
      const caller = await openCaller(subscriptions, paseo);
      const pending = apply.handler({
        workspaceId: "w1", agentId: "a1", scope: "both",
        workspaceOriginal: state.workspace.title, sessionOriginal: state.agent.title, title: "不应写入",
      }, caller.context);
      await entered.promise;
      titleModule.stop();
      titleModule.start();
      release.resolve();
      const result = await pending;
      assert.equal(result.status, "error");
      assert.equal(result.reason, "disabled");
      assert.equal(state.workspace.title, "已命名的工作区");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(state.workspace.title, "已命名的工作区");
      await caller.release();
    } finally {
      titleModule.stop();
    }
  });
});

test("R3: apply-preview suspended in target read during close/restart makes no late write", async () => {
  await withSandbox(async () => {
    const state = initialState();
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const base = makePaseo(state);
    let suspend = true;
    const paseo = new Proxy(base, {
      get(target, key) {
        if (key !== "workspaces") return target[key];
        const workspaces = target.workspaces;
        return { ...workspaces, ref: (id) => {
          const handle = workspaces.ref(id);
          return { ...handle, refresh: async () => {
            if (suspend) { suspend = false; entered.resolve(); await release.promise; }
            return handle.refresh();
          } };
        } };
      },
    });
    const { rpcs, subscriptions, titleModule } = await createTitleRuntime(paseo);
    try {
      titleModule.start();
      const apply = rpcs.find((entry) => entry.name === "chinese-titles.apply-preview");
      const caller = await openCaller(subscriptions, paseo);
      const pending = apply.handler({
        workspaceId: "w1", agentId: "a1", scope: "both",
        workspaceOriginal: state.workspace.title, sessionOriginal: state.agent.title, title: "不应写入",
      }, caller.context);
      await entered.promise;
      titleModule.stop();
      titleModule.start();
      release.resolve();
      const result = await pending;
      assert.equal(result.status, "error");
      assert.equal(result.workspaceUpdated, false);
      assert.equal(result.sessionUpdated, false);
      assert.equal(state.workspace.title, "已命名的工作区");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
      await caller.release();
    } finally {
      titleModule.stop();
    }
  });
});

test("R4: a timeline denial through the real regenerate entry is permission_denied, not empty or partial", async () => {
  const state = initialState();
  state.modelAnswer = "拒绝不应读模型";
  const scoped = guardedPaseo(state);
  scoped.paseo.agents.ref = (id) => ({
    refresh: async () => ({ agent: { ...state.agent } }),
    update: async (patch) => { if (typeof patch?.title === "string") state.agent.title = patch.title; },
    timeline: { refetch: async () => { throw Object.assign(new Error("access_denied outside secret"), { code: "access_denied" }); } },
  });
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, scoped.paseo);
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "workspace", previewOnly: true }, caller.context);
    assert.equal(started.status, "started");
    const done = await waitJob(status.handler, "w1", caller.subscriptionContext);
    assert.equal(done.status, "done");
    assert.equal(done.result.status, "error", JSON.stringify(done.result));
    assert.equal(done.result.reason, "permission_denied");
    assert.equal(state.modelCalls, 0);
    assert.equal(JSON.stringify(done.result).includes("secret"), false);
    await caller.release();
  });
});

test("R6: no subscription lease fails before registration, and re-subscribing recovers", async () => {
  const state = initialState();
  state.modelAnswer = "重新订阅后恢复";
  const scoped = guardedPaseo(state);
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const context = { paseo: scoped.paseo, account: { id: "acct-1", permissions: ["daemon.read", "workspace.read", "workspace.write", "workspace.manage"] }, origin: { sessionId: "sess-1" } };
    const missing = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, context);
    assert.equal(missing.status, "error");
    assert.equal(missing.reason, "caller_unavailable");
    assert.equal(state.modelCalls, 0);
    assert.equal((await status.handler({ workspaceId: "w1" }, context)).status, "unknown");
    const caller = await openCaller(subscriptions, scoped.paseo);
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, context);
    assert.equal(started.status, "started", JSON.stringify(started));
    const done = await waitJob(status.handler, "w1", context);
    assert.equal(done.result.status, "preview");
    await caller.release();
  });
});

test("R6: the client panel uses the extracted caller subscription state machine", () => {
  const source = readFileSync(new URL("../../client/titles/regenerate.tsx", import.meta.url), "utf8");
  // The panel must consume the extracted state logic rather than a private
  // counter or source-only pattern match.
  assert.match(source, /from "\.\/caller-subscription\.ts"/);
  assert.match(source, /callerSubscriptionInput\(callerState\)/);
  assert.match(source, /callerSubscriptionReady\(/);
  assert.match(source, /retryCallerSubscription\(/);
  assert.doesNotMatch(source, /setCallerAttempt\(/);
});


test("R6: a real module stop/start keeps the mounted panel's live subscription lease and accepts a new job without re-subscribing", async () => {
  await withSandbox(async () => {
    const state = initialState();
    state.modelAnswer = "模块重启后保留订阅恢复";
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const base = makePaseo(state);
    let hold = true;
    const paseo = new Proxy(base, {
      get(target, key) {
        if (key !== "agents") return target[key];
        const agents = target.agents;
        return {
          ...agents,
          ref: (id) => {
            const handle = agents.ref(id);
            return {
              ...handle,
              timeline: {
                ...handle.timeline,
                refetch: async (options) => {
                  if (hold) {
                    hold = false;
                    entered.resolve();
                    await release.promise;
                  }
                  return handle.timeline.refetch(options);
                },
              },
            };
          },
        };
      },
    });
    const { rpcs, subscriptions, titleModule } = await createTitleRuntime(paseo);
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    try {
      titleModule.start();
      // The mounted panel's subscription is represented by this one live lease.
      const caller = await openCaller(subscriptions, paseo);
      const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: false }, caller.context);
      assert.equal(started.status, "started", JSON.stringify(started));
      await entered.promise;
      // Real module stop/start while the job is suspended in its conversation
      // read: the old engine must not later write; the subscription lease must
      // survive so the mounted panel is not live on the client but missing on
      // the server.
      titleModule.stop();
      titleModule.start();
      release.resolve();
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(state.modelCalls, 0, "the old module never starts its model");
      assert.equal(state.workspace.title, "已命名的工作区");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
      assert.equal((await status.handler({ workspaceId: "w1" }, caller.context)).status, "unknown");
      // Same subscription and same caller context, no second openCaller: a
      // new job starts on the restarted engine.
      const restarted = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: false }, caller.context);
      assert.equal(restarted.status, "started", JSON.stringify(restarted));
      const done = await waitJob(status.handler, "w1", caller.context);
      assert.equal(done.result.status, "done", JSON.stringify(done.result));
      assert.equal(state.workspace.title, "模块重启后保留订阅恢复");
      assert.equal(state.agent.title, "模块重启后保留订阅恢复");
      await caller.release();
    } finally {
      titleModule.stop();
    }
  });
});

test("R6: releasing the subscription lease stops a job waiting in the timeline read without starting the model or writing", async () => {
  await withSandbox(async () => {
    const state = initialState();
    state.modelAnswer = "订阅释放后不应写入";
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const base = makePaseo(state);
    let hold = true;
    const paseo = new Proxy(base, {
      get(target, key) {
        if (key !== "agents") return target[key];
        const agents = target.agents;
        return {
          ...agents,
          ref: (id) => {
            const handle = agents.ref(id);
            return {
              ...handle,
              timeline: {
                ...handle.timeline,
                refetch: async (options) => {
                  if (hold) {
                    hold = false;
                    entered.resolve();
                    await release.promise;
                  }
                  return handle.timeline.refetch(options);
                },
              },
            };
          },
        };
      },
    });
    const { rpcs, subscriptions, titleModule } = await createTitleRuntime(paseo);
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    titleModule.start();
    try {
      const caller = await openCaller(subscriptions, paseo);
      const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: false }, caller.context);
      assert.equal(started.status, "started", JSON.stringify(started));
      await entered.promise;
      // The panel closes: the daemon aborts the subscription and releases the
      // lease while the job is suspended in the timeline read.
      await caller.release();
      release.resolve();
      const done = await waitJob(status.handler, "w1", caller.context);
      assert.equal(done.status, "done", JSON.stringify(done));
      assert.equal(done.result.status, "error");
      assert.equal(done.result.reason, "cancelled");
      assert.equal(state.modelCalls, 0, "the released job never starts the model");
      assert.equal(state.workspace.title, "已命名的工作区");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
      // A new subscription after the old release can still start a new job.
      const next = await openCaller(subscriptions, paseo);
      const restarted = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: false }, next.context);
      assert.equal(restarted.status, "started", JSON.stringify(restarted));
      const nextDone = await waitJob(status.handler, "w1", next.context);
      assert.equal(nextDone.result.status, "done");
      assert.equal(state.workspace.title, "订阅释放后不应写入");
      await next.release();
    } finally {
      titleModule.stop();
    }
  });
});

test("R6: releasing the subscription lease while the model runs makes the job cancel without a late write", async () => {
  await withSandbox(async () => {
    const state = initialState();
    state.modelAnswer = "模型返回时订阅已释放";
    const entered = Promise.withResolvers();
    const releaseModel = Promise.withResolvers();
    const base = makePaseo(state);
    const modelBase = base.workspaces.create;
    base.workspaces.create = async (...args) => {
      const created = await modelBase(...args);
      const agents = created.agents;
      return {
        ...created,
        agents: {
          ...agents,
          create: async (...agentArgs) => {
            const agent = await agents.create(...agentArgs);
            return {
              ...agent,
              run: async (...runArgs) => {
                entered.resolve();
                await releaseModel.promise;
                return agent.run(...runArgs);
              },
            };
          },
        },
      };
    };
    const { rpcs, subscriptions, titleModule } = await createTitleRuntime(base);
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    titleModule.start();
    try {
      const caller = await openCaller(subscriptions, base);
      const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: false }, caller.context);
      assert.equal(started.status, "started", JSON.stringify(started));
      await entered.promise;
      await caller.release();
      releaseModel.resolve();
      const done = await waitJob(status.handler, "w1", caller.context);
      assert.equal(done.status, "done", JSON.stringify(done));
      assert.equal(done.result.status, "error");
      assert.equal(done.result.reason, "cancelled");
      assert.equal(state.workspace.title, "已命名的工作区");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(state.workspace.title, "已命名的工作区");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
    } finally {
      titleModule.stop();
    }
  });
});

test("R6: the client panel state drives re-subscribe after failure, accepts only the current attempt ready event, and retries after exhaustion", async () => {
  const {
    CALLER_RECONNECT_LIMIT,
    initialCallerSubscriptionState,
    callerSubscriptionInput,
    callerSubscriptionReady,
    observeCallerSubscriptionStatus,
    retryCallerSubscription,
  } = await import("../../client/titles/caller-subscription.ts");
  let state = initialCallerSubscriptionState();
  const inputs = [callerSubscriptionInput(state)];
  const reconnect = (status) => {
    const result = observeCallerSubscriptionStatus(state, status);
    state = result.state;
    inputs.push(callerSubscriptionInput(state));
    return result.reconnected;
  };
  assert.equal(reconnect("closed"), true, "a closed subscription requests one reconnect");
  assert.equal(reconnect("live"), false, "live never re-subscribes");
  assert.deepEqual(inputs.at(-2), inputs.at(-1), "live keeps the subscription input identity");
  assert.equal(state.failures, 0);
  // An acknowledged event for the current attempt confirms it; a stale event
  // from an earlier attempt cannot clear failures or the exhausted marker.
  let stale = callerSubscriptionReady({ ...state, subscriptionId: 2, failures: 3 }, 1);
  assert.equal(stale.confirmed, false);
  assert.equal(stale.state.failures, 3, "old attempt does not reset the failure count");
  const current = callerSubscriptionReady({ ...state, subscriptionId: 2, failures: 3 }, 2);
  assert.equal(current.confirmed, true);
  assert.equal(current.state.failures, 0);
  assert.equal(current.recovered, true);
  // Drive the bounded retry to exhaustion: each error requests one input, the
  // extra error after the budget is spent does not.
  for (let i = 0; i < CALLER_RECONNECT_LIMIT; i += 1) {
    assert.equal(reconnect("error"), true, String(i));
  }
  assert.equal(state.failures, CALLER_RECONNECT_LIMIT);
  assert.equal(reconnect("error"), false, "the failure past the budget marks exhaustion without another input");
  assert.equal(state.exhausted, true);
  assert.equal(reconnect("closed"), false, "exhaustion keeps the input fixed");
  const exhaustedInput = callerSubscriptionInput(state);
  // Explicit retry moves the input exactly once; live afterward does not move it.
  state = retryCallerSubscription(state);
  assert.deepEqual(callerSubscriptionInput(state), { attempt: exhaustedInput.attempt + 1 });
  assert.equal(state.exhausted, false);
  assert.equal(state.failures, 0);
  assert.equal(observeCallerSubscriptionStatus(state, "live").state, state);
});

test("R1: narrow current RPC permissions still constrain a wider same-caller subscription lease", async () => {
  const state = initialState();
  state.modelAnswer = "窄RPC不能越权";
  const full = ["daemon.manage", "daemon.read", "workspace.read", "workspace.write", "workspace.manage"];
  const narrow = ["daemon.manage", "daemon.read"];
  const scoped = guardedPaseo(state);
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const apply = rpcs.find((entry) => entry.name === "chinese-titles.apply-preview");
    const leaseCaller = await openCaller(subscriptions, scoped.paseo, { id: "acct-1", permissions: full }, { sessionId: "sess-1" });
    const narrowContext = {
      paseo: scoped.paseo,
      account: { id: "acct-1", permissions: narrow },
      origin: { sessionId: "sess-1" },
    };
    // The live account status is still wide; only the current RPC's caller
    // permissions narrowed. The stale wide lease must not override that.
    const deniedStart = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, narrowContext);
    assert.equal(deniedStart.status, "error", JSON.stringify(deniedStart));
    assert.equal(deniedStart.reason, "permission_denied");
    assert.equal(state.modelCalls, 0);
    // The same caller with its normal permissions still works.
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, leaseCaller.context);
    assert.equal(started.status, "started", JSON.stringify(started));
    const done = await waitJob(status.handler, "w1", leaseCaller.context);
    assert.equal(done.status, "done");
    assert.equal(done.result.status, "preview");
    // Both status forms and explicit apply must refuse the narrowed RPC caller.
    assert.equal((await status.handler({ jobId: started.jobId }, narrowContext)).status, "unknown");
    assert.equal((await status.handler({ workspaceId: "w1" }, narrowContext)).status, "unknown");
    const deniedApply = await apply.handler({
      workspaceId: "w1", agentId: "a1", scope: "both",
      workspaceOriginal: state.workspace.title, sessionOriginal: state.agent.title, title: "窄权限不应写入",
    }, narrowContext);
    assert.equal(deniedApply.status, "error", JSON.stringify(deniedApply));
    assert.equal(deniedApply.reason, "permission_denied");
    assert.equal(deniedApply.workspaceUpdated, false);
    assert.equal(deniedApply.sessionUpdated, false);
    assert.equal(state.workspace.title, "已命名的工作区");
    assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
    // The normal caller can still apply.
    const applied = await apply.handler({
      workspaceId: "w1", agentId: "a1", scope: "both",
      workspaceOriginal: state.workspace.title, sessionOriginal: state.agent.title, title: "按调用者权限写入",
    }, leaseCaller.context);
    assert.equal(applied.status, "done", JSON.stringify(applied));
    assert.equal(state.workspace.title, "按调用者权限写入");
    assert.equal(state.agent.title, "按调用者权限写入");
    await leaseCaller.release();
  });
});

test("R4: apply-preview separates denied, missing target and ordinary read failure at the check step", async () => {
  const cases = [
    {
      name: "explicit denial",
      patch: (paseo) => {
        paseo.workspaces.ref = () => ({ refresh: async () => { throw Object.assign(new Error("access_denied secret-id"), { code: "access_denied" }); }, setTitle: async () => ({}) });
      },
      status: "error", reason: "permission_denied", secret: "secret-id",
    },
    {
      name: "missing target",
      patch: (paseo) => {
        paseo.workspaces.ref = () => ({ refresh: async () => null, setTitle: async () => ({}) });
      },
      status: "skipped", reason: "not_found", secret: null,
    },
    {
      name: "missing session",
      patch: (paseo) => {
        paseo.agents.ref = () => ({ refresh: async () => ({ agent: null }), update: async () => ({}) });
      },
      status: "skipped", reason: "session_not_found", secret: null,
    },
    {
      name: "ordinary read failure",
      patch: (paseo) => {
        paseo.workspaces.ref = () => ({ refresh: async () => { throw new Error("range-secret-42 read exploded"); }, setTitle: async () => ({}) });
      },
      status: "error", reason: "read_failed", secret: "range-secret-42",
    },
  ];
  for (const item of cases) {
    const state = initialState();
    const paseo = makePaseo(state);
    item.patch(paseo);
    await withEntry({}, async ({ rpcs, subscriptions }) => {
      const apply = rpcs.find((entry) => entry.name === "chinese-titles.apply-preview");
      const caller = await openCaller(subscriptions, paseo);
      const result = await apply.handler({
        workspaceId: "w1", agentId: "a1", scope: "both",
        workspaceOriginal: state.workspace.title, sessionOriginal: state.agent.title, title: "不应写入",
      }, caller.context);
      assert.equal(result.status, item.status, `${item.name}: ${JSON.stringify(result)}`);
      assert.equal(result.reason, item.reason, item.name);
      assert.equal(result.workspaceUpdated, false, item.name);
      assert.equal(result.sessionUpdated, false, item.name);
      assert.equal(state.workspace.title, "已命名的工作区", item.name);
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket", item.name);
      if (item.secret) assert.equal(JSON.stringify(result).includes(item.secret), false, `${item.name}: no raw error`);
      await caller.release();
    });
  }
});

test("R4: an unconfirmed live permission read at apply entry is read_failed, not permission_denied", async () => {
  // access.status throwing an ordinary error cannot confirm the caller.
  {
    const state = initialState();
    const paseo = makePaseo(state);
    paseo.access = { status: async () => { throw new Error("status-secret-7 unknown"); } };
    await withEntry({}, async ({ rpcs, subscriptions }) => {
      const apply = rpcs.find((entry) => entry.name === "chinese-titles.apply-preview");
      const caller = await openCaller(subscriptions, paseo);
      const result = await apply.handler({
        workspaceId: "w1", agentId: "a1", scope: "both",
        workspaceOriginal: state.workspace.title, sessionOriginal: state.agent.title, title: "不应写入",
      }, caller.context);
      assert.equal(result.status, "error", JSON.stringify(result));
      assert.equal(result.reason, "read_failed");
      assert.equal(result.workspaceUpdated, false);
      assert.equal(result.sessionUpdated, false);
      assert.equal(JSON.stringify(result).includes("status-secret-7"), false);
      assert.equal(state.workspace.title, "已命名的工作区");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
      await caller.release();
    });
  }
});

test("R4: after a verified workspace write, a check failure keeps the partial result and reports read_failed", async () => {
  // After a verified workspace write, an unconfirmed session authorization
  // must keep the workspace flag and report partial with read_failed.
  {
    const state = initialState();
    const base = makePaseo(state);
    let accessCalls = 0;
    const paseo = { ...base, access: { status: async () => {
      accessCalls += 1;
      if (accessCalls === 4) throw new Error("late-status-secret-9");
      return base.access.status();
    } } };
    await withEntry({}, async ({ rpcs, subscriptions }) => {
      const apply = rpcs.find((entry) => entry.name === "chinese-titles.apply-preview");
      const caller = await openCaller(subscriptions, paseo);
      const result = await apply.handler({
        workspaceId: "w1", agentId: "a1", scope: "both",
        workspaceOriginal: state.workspace.title, sessionOriginal: state.agent.title, title: "保留已写工作区",
      }, caller.context);
      assert.equal(result.status, "partial", JSON.stringify(result));
      assert.equal(result.reason, "read_failed");
      assert.equal(result.workspaceUpdated, true);
      assert.equal(result.sessionUpdated, false);
      assert.equal(state.workspace.title, "保留已写工作区");
      assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
      assert.equal(JSON.stringify(result).includes("late-status-secret-9"), false);
      await caller.release();
    });
  }
});

test("R4: a permission re-check read error at start is read_failed and an explicit denial is permission_denied", async () => {
  for (const [name, error, reason] of [
    ["ordinary access.status failure", new Error("status-secret-3 read exploded"), "read_failed"],
    ["explicit access denial", Object.assign(new Error("access_denied secret-4"), { code: "access_denied" }), "permission_denied"],
  ]) {
    const state = initialState();
    const paseo = makePaseo(state);
    paseo.access = { status: async () => { throw error; } };
    await withEntry({}, async ({ rpcs, subscriptions }) => {
      const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
      const caller = await openCaller(subscriptions, paseo);
      const result = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, caller.context);
      assert.equal(result.status, "error", name);
      assert.equal(result.reason, reason, name);
      assert.equal(state.modelCalls, 0, name);
      assert.equal(JSON.stringify(result).includes("secret-"), false, `${name}: no raw error text`);
      await caller.release();
    });
  }
});

test("R4: start distinguishes missing targets from read errors and denials at the permission check", async () => {
  const cases = [
    { name: "missing workspace", patch: (paseo) => { paseo.workspaces.ref = () => ({ refresh: async () => null }); }, reason: "workspace_not_found" },
    { name: "missing session", patch: (paseo) => { paseo.agents.ref = () => ({ refresh: async () => ({ agent: null }) }); }, reason: "session_not_found" },
    { name: "denied check read", patch: (paseo) => { paseo.workspaces.ref = () => ({ refresh: async () => { throw Object.assign(new Error("access_denied secret-x"), { code: "access_denied" }); } }); }, reason: "permission_denied" },
    { name: "ordinary check read", patch: (paseo) => { paseo.workspaces.ref = () => ({ refresh: async () => { throw new Error("secret-y read exploded"); } }); }, reason: "read_failed" },
  ];
  for (const item of cases) {
    const state = initialState();
    const paseo = makePaseo(state);
    item.patch(paseo);
    await withEntry({}, async ({ rpcs, subscriptions }) => {
      const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
      const caller = await openCaller(subscriptions, paseo);
      const result = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, caller.context);
      assert.equal(result.status, "error", item.name);
      assert.equal(result.reason, item.reason, item.name);
      assert.equal(state.modelCalls, 0, item.name);
      assert.equal(JSON.stringify(result).includes("secret-"), false, item.name);
      await caller.release();
    });
  }
});

test("R4: status withholds delivery on denied, missing-target and read-error rechecks without leaking", async () => {
  for (const item of [
    { name: "permission denial", patch: (paseo, state) => { paseo.access = { status: async () => ({ currentAccount: { id: "acct-1", permissions: [] } }) }; } },
    { name: "permission read error", patch: (paseo) => { paseo.access = { status: async () => { throw new Error("status-secret"); } }; } },
    { name: "missing target", patch: (paseo) => { paseo.workspaces.ref = () => ({ refresh: async () => null, setTitle: async () => ({}) }); } },
    { name: "target read error", patch: (paseo) => { paseo.workspaces.ref = () => ({ refresh: async () => { throw new Error("target-secret"); }, setTitle: async () => ({}) }); } },
  ]) {
    const state = initialState();
    state.modelAnswer = `状态复核-${item.name}`;
    const base = makePaseo(state);
    await withEntry({}, async ({ rpcs, subscriptions }) => {
      const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
      const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
      const caller = await openCaller(subscriptions, base);
      const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: true }, caller.context);
      assert.equal(started.status, "started", item.name);
      const done = await waitJob(status.handler, "w1", caller.context);
      assert.equal(done.status, "done", item.name);
      item.patch(caller.context.paseo, state);
      const byId = await status.handler({ jobId: started.jobId }, caller.context);
      const byWorkspace = await status.handler({ workspaceId: "w1" }, caller.context);
      assert.equal(byId.status, "unknown", item.name);
      assert.equal(byWorkspace.status, "unknown", item.name);
      assert.equal(JSON.stringify([byId, byWorkspace]).includes("secret"), false, item.name);
      await caller.release();
    });
  }
});


// R7: drive the real plugin handler chain and rename a target during the
// refresh performed by the final authorization check. The snapshot returned
// by that check must be what the write compares against, without another
// read in between. `accessCalls` includes the handler's entry permission check,
// so the final authorization refresh is identified by the exact call count.
function paseoWithManualRenameOnRefresh(state, { workspaceAtAccess, agentAtAccess, title }) {
  const base = makePaseo(state);
  let accessCalls = 0;
  const workspaceHandle = base.workspaces.ref("w1");
  const agentHandle = base.agents.ref("a1");
  return {
    ...base,
    access: {
      ...base.access,
      status: async () => {
        accessCalls += 1;
        return base.access.status();
      },
    },
    workspaces: {
      ...base.workspaces,
      ref: () => ({
        ...workspaceHandle,
        refresh: async () => {
          if (workspaceAtAccess === accessCalls) {
            state.workspace.title = title;
            return { ...state.workspace };
          }
          return workspaceHandle.refresh();
        },
      }),
    },
    agents: {
      ...base.agents,
      ref: () => ({
        ...agentHandle,
        refresh: async () => {
          if (agentAtAccess === accessCalls) {
            state.agent.title = title;
            return { agent: { ...state.agent } };
          }
          return agentHandle.refresh();
        },
      }),
    },
  };
}

// R7 order: the target being written must be read last by the final
// authorization check. The write authorization is the second agent refresh
// after the model has run: the first is the preflight check, the second is
// immediately before the workspace write. Mutating the workspace during that
// agent refresh makes a workspace snapshot read earlier stale, which the old
// workspace-first order would return and overwrite.
function paseoWithStaleWorkspaceDuringAgentRefresh(state, { title }) {
  const base = makePaseo(state);
  let agentRefreshesAfterModel = 0;
  return {
    ...base,
    workspaces: { ...base.workspaces },
    agents: {
      ...base.agents,
      ref: (id) => ({
        ...base.agents.ref(id),
        refresh: async () => {
          if (id === "a1" && state.modelCalls > 0) {
            agentRefreshesAfterModel += 1;
            if (agentRefreshesAfterModel === 2) {
              state.workspace.title = title;
            }
          }
          return base.agents.ref(id).refresh();
        },
      }),
    },
  };
}

test("R7: generation reads the workspace last and skips its write when the workspace changes during the final agent refresh", async () => {
  const state = initialState();
  state.modelAnswer = "最终授权先核对会话再读工作区";
  const paseo = paseoWithStaleWorkspaceDuringAgentRefresh(state, {
    title: "最终会话核对期间改的工作区",
  });
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, paseo);
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "workspace", previewOnly: false }, caller.context);
    assert.equal(started.status, "started", JSON.stringify(started));
    const done = await waitJob(status.handler, "w1", caller.context);
    assert.equal(done.status, "done", JSON.stringify(done));
    assert.equal(done.result.status, "skipped", JSON.stringify(done.result));
    assert.equal(done.result.reason, "manual_change");
    assert.equal(done.result.workspaceUpdated, false);
    assert.equal(state.workspace.title, "最终会话核对期间改的工作区");
    await caller.release();
  });
});

test("R7: apply reads the workspace last and skips its write when the workspace changes during the final agent refresh", async () => {
  const state = initialState();
  const paseo = paseoWithStaleWorkspaceDuringAgentRefresh(state, {
    title: "应用最终会话核对期间改的工作区",
  });
  // Apply has no model call, so the second agent refresh is the write check
  // after the preflight check.
  state.modelCalls = 1;
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const apply = rpcs.find((entry) => entry.name === "chinese-titles.apply-preview");
    const caller = await openCaller(subscriptions, paseo);
    const result = await apply.handler({
      workspaceId: "w1", agentId: "a1", scope: "workspace",
      workspaceOriginal: state.workspace.title, sessionOriginal: null, title: "修复登录问题",
    }, caller.context);
    assert.equal(result.status, "skipped", JSON.stringify(result));
    assert.equal(result.reason, "manual_change");
    assert.equal(result.workspaceUpdated, false);
    assert.equal(state.workspace.title, "应用最终会话核对期间改的工作区");
    await caller.release();
  });
});

test("R7: real generation handler keeps a workspace manual rename during the final authorization refresh", async () => {
  const state = initialState();
  state.modelAnswer = "授权期间不覆盖工作区";
  const paseo = paseoWithManualRenameOnRefresh(state, {
    workspaceAtAccess: 5, agentAtAccess: 0, title: "授权期间手动改的工作区",
  });
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, paseo);
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "workspace", previewOnly: false }, caller.context);
    assert.equal(started.status, "started", JSON.stringify(started));
    const done = await waitJob(status.handler, "w1", caller.context);
    assert.equal(done.status, "done", JSON.stringify(done));
    assert.equal(done.result.status, "skipped", JSON.stringify(done.result));
    assert.equal(done.result.reason, "manual_change");
    assert.equal(done.result.workspaceUpdated, false);
    assert.equal(state.workspace.title, "授权期间手动改的工作区");
    assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
    await caller.release();
  });
});

test("R7: real generation handler keeps a session manual rename during the final authorization refresh", async () => {
  const state = initialState();
  state.modelAnswer = "授权期间不覆盖会话";
  const paseo = paseoWithManualRenameOnRefresh(state, {
    workspaceAtAccess: 0, agentAtAccess: 5, title: "授权期间手动改的会话",
  });
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, paseo);
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "session", previewOnly: false }, caller.context);
    assert.equal(started.status, "started", JSON.stringify(started));
    const done = await waitJob(status.handler, "w1", caller.context);
    assert.equal(done.status, "done", JSON.stringify(done));
    assert.equal(done.result.status, "skipped", JSON.stringify(done.result));
    assert.equal(done.result.reason, "session_manual_change");
    assert.equal(done.result.sessionUpdated, false);
    assert.equal(state.agent.title, "授权期间手动改的会话");
    assert.equal(state.workspace.title, "已命名的工作区");
    await caller.release();
  });
});

test("R7: real generation handler keeps the verified workspace write when the session changes during the final session authorization refresh", async () => {
  const state = initialState();
  state.modelAnswer = "写工作区后会话手动改名";
  const paseo = paseoWithManualRenameOnRefresh(state, {
    workspaceAtAccess: 0, agentAtAccess: 6, title: "授权期间手动改的会话",
  });
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const start = rpcs.find((entry) => entry.name === "chinese-titles.regenerate-start");
    const status = rpcs.find((entry) => entry.name === "chinese-titles.regeneration-status");
    const caller = await openCaller(subscriptions, paseo);
    const started = await start.handler({ workspaceId: "w1", agentId: "a1", scope: "both", previewOnly: false }, caller.context);
    assert.equal(started.status, "started", JSON.stringify(started));
    const done = await waitJob(status.handler, "w1", caller.context);
    assert.equal(done.status, "done", JSON.stringify(done));
    assert.equal(done.result.status, "partial", JSON.stringify(done.result));
    assert.equal(done.result.reason, "session_manual_change");
    assert.equal(done.result.workspaceUpdated, true);
    assert.equal(done.result.sessionUpdated, false);
    assert.equal(state.workspace.title, "写工作区后会话手动改名");
    assert.equal(state.agent.title, "授权期间手动改的会话");
    await caller.release();
  });
});

test("R7: real apply handler keeps a workspace manual rename during the final authorization refresh", async () => {
  const state = initialState();
  const paseo = paseoWithManualRenameOnRefresh(state, {
    workspaceAtAccess: 3, agentAtAccess: 0, title: "应用授权期间手动改的工作区",
  });
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const apply = rpcs.find((entry) => entry.name === "chinese-titles.apply-preview");
    const caller = await openCaller(subscriptions, paseo);
    const result = await apply.handler({
      workspaceId: "w1", agentId: "a1", scope: "workspace",
      workspaceOriginal: state.workspace.title, sessionOriginal: null, title: "修复登录问题",
    }, caller.context);
    assert.equal(result.status, "skipped", JSON.stringify(result));
    assert.equal(result.reason, "manual_change");
    assert.equal(result.workspaceUpdated, false);
    assert.equal(state.workspace.title, "应用授权期间手动改的工作区");
    assert.equal(state.agent.title, "先看 Codex 为什么走 WebSocket");
    await caller.release();
  });
});

test("R7: real apply handler keeps a session manual rename during the final authorization refresh", async () => {
  const state = initialState();
  const paseo = paseoWithManualRenameOnRefresh(state, {
    workspaceAtAccess: 0, agentAtAccess: 3, title: "应用授权期间手动改的会话",
  });
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const apply = rpcs.find((entry) => entry.name === "chinese-titles.apply-preview");
    const caller = await openCaller(subscriptions, paseo);
    const result = await apply.handler({
      workspaceId: "w1", agentId: "a1", scope: "session",
      workspaceOriginal: null, sessionOriginal: state.agent.title, title: "修复登录问题",
    }, caller.context);
    assert.equal(result.status, "skipped", JSON.stringify(result));
    assert.equal(result.reason, "session_manual_change");
    assert.equal(result.sessionUpdated, false);
    assert.equal(state.agent.title, "应用授权期间手动改的会话");
    assert.equal(state.workspace.title, "已命名的工作区");
    await caller.release();
  });
});

test("R7: real apply handler keeps its verified workspace write when the session changes during the final session authorization refresh", async () => {
  const state = initialState();
  const paseo = paseoWithManualRenameOnRefresh(state, {
    workspaceAtAccess: 0, agentAtAccess: 4, title: "应用授权期间手动改的会话",
  });
  await withEntry({}, async ({ rpcs, subscriptions }) => {
    const apply = rpcs.find((entry) => entry.name === "chinese-titles.apply-preview");
    const caller = await openCaller(subscriptions, paseo);
    const result = await apply.handler({
      workspaceId: "w1", agentId: "a1", scope: "both",
      workspaceOriginal: state.workspace.title, sessionOriginal: state.agent.title, title: "修复登录问题",
    }, caller.context);
    assert.equal(result.status, "partial", JSON.stringify(result));
    assert.equal(result.reason, "session_manual_change");
    assert.equal(result.workspaceUpdated, true);
    assert.equal(result.sessionUpdated, false);
    assert.equal(state.workspace.title, "修复登录问题");
    assert.equal(state.agent.title, "应用授权期间手动改的会话");
    await caller.release();
  });
});
