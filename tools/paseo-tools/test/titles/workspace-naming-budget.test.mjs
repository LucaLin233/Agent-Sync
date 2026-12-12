import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settingsSchema } from "../../shared/titles/settings.ts";

/**
 * The first-task workspace naming runs inside the daemon's turn hook. It must
 * bound its own model call instead of relying on the transport timeout, and a
 * bounded failure must still record the deterministic fallback and leave
 * `generating`. A controlled clock and a never-settling fake model prove both
 * without a real wait.
 */
const FIRST_PROMPT = "先看 Codex 为什么走 WebSocket";

async function withSandbox(run) {
  const root = await fs.mkdtemp(join(tmpdir(), "chinese-titles-workspace-budget-"));
  const previous = { HOME: process.env.HOME, PASEO_HOME: process.env.PASEO_HOME };
  process.env.HOME = root;
  process.env.PASEO_HOME = join(root, "paseo-home");
  const engines = [];
  try {
    return await run(root, engines);
  } finally {
    while (engines.length > 0) await engines.pop().dispose();
    if (previous.HOME === undefined) delete process.env.HOME; else process.env.HOME = previous.HOME;
    if (previous.PASEO_HOME === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous.PASEO_HOME;
    await fs.rm(root, { recursive: true, force: true });
  }
}

function dataFile(root) {
  const namespace = createHash("sha256").update(join(root, "paseo-home")).digest("hex").slice(0, 32);
  return join(root, ".paseo", "plugin-data", "paseo-chinese-titles", "daemons", namespace, "state.json");
}

async function seedPendingWorkspace(root) {
  const file = dataFile(root);
  await fs.mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
  await fs.writeFile(file, JSON.stringify({
    version: 1,
    initialized: true,
    installedAt: "2026-11-20T00:00:00.000Z",
    projects: {},
    workspaces: { w1: { status: "pending", at: "2026-11-20T00:00:00.000Z" } },
    agents: { a1: { status: "pending", at: "2026-11-20T00:00:00.000Z", workspaceId: "w1" } },
  }), { encoding: "utf8", mode: 0o600 });
}

function makePaseo(state) {
  return {
    config: { get: async () => ({ config: { providers: { cchp: { extends: "codex", label: "CCHP" } } } }) },
    providers: {
      snapshot: async () => ({
        entries: [{ provider: "cchp", status: "ready", enabled: true, models: [{ id: "m1", label: "M", isDefault: true }] }],
      }),
      listModels: async () => ({ models: [] }),
    },
    projects: { list: async () => ({ projects: [] }) },
    workspaces: {
      list: async () => ({ entries: [{ ...state.workspace }] }),
      ref: () => ({
        refresh: async () => ({ ...state.workspace }),
        setTitle: async (title) => {
          state.workspace.title = title;
          return { title };
        },
      }),
      create: async () => ({
        agents: {
          create: async () => ({
            run: (_prompt, options) => {
              state.modelTimeouts.push(options?.timeoutMs);
              return new Promise(() => {});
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
        timeline: {
          refetch: async () => ({
            direction: "after",
            projection: "projected",
            hasOlder: false,
            hasNewer: false,
            startCursor: { epoch: "e1", seq: 1 },
            endCursor: { epoch: "e1", seq: 1 },
            entries: [
              { item: { type: "user_message", text: FIRST_PROMPT }, turnId: "t1", timestamp: "2026-11-24T00:00:00.000Z" },
              { item: { type: "assistant_message", text: "Codex 与 daemon 之间保持 WebSocket 长连接。" }, turnId: "t1", timestamp: "2026-11-24T00:00:01.000Z" },
            ],
            error: null,
          }),
        },
      }),
    },
  };
}

async function harness(root, engines, options = {}) {
  const state = {
    workspace: {
      id: "w1", projectId: "p1", projectDisplayName: "Paseo",
      workspaceDirectory: "/synthetic/workspace", name: "w1", title: FIRST_PROMPT,
      background: false, metadata: {}, archivingAt: null,
    },
    agent: {
      id: "a1", workspaceId: "w1", title: FIRST_PROMPT, background: false,
      cwd: "/synthetic/workspace", labels: {}, metadata: {},
      lastUserMessageAt: "2026-11-24T00:00:00.000Z",
      createdAt: "2026-11-24T00:00:00.000Z", updatedAt: "2026-11-24T00:00:00.000Z",
    },
    modelTimeouts: [],
  };
  await seedPendingWorkspace(root);
  const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
  const settings = {
    read: async () => ({
      status: "ready",
      values: settingsSchema.parse({ autoNameSessions: false }),
    }),
  };
  const engine = new ChineseTitlesEngine(settings, { renameAgent: async () => ({ ok: false, failure: "unused" }) });
  engines.push(engine);
  const paseo = makePaseo(state);
  if (options.slowProvider) {
    const snapshot = paseo.providers.snapshot;
    paseo.providers.snapshot = async () => {
      options.slowProvider.offset += 19_000;
      return snapshot();
    };
  }
  return { engine, state, paseo };
}

test("first workspace naming bounds its model call at 15 s and leaves generating on timeout", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    await withSandbox(async (root, engines) => {
      const { engine, state, paseo } = await harness(root, engines);
      const pending = engine.onTurnAfter("a1", "t1", paseo, true);
      for (let step = 0; step < 500 && state.modelTimeouts.length === 0; step += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      assert.deepEqual(state.modelTimeouts, [15_000], "the model gets the 15 s session timeout");
      mock.timers.tick(15_000);
      await pending;
      const saved = JSON.parse(await fs.readFile(dataFile(root), "utf8")).workspaces.w1;
      assert.equal(saved.status, "done", "the naming step left generating");
      assert.equal(saved.error, "timeout", "the bounded failure is recorded");
      assert.equal(typeof saved.title, "string");
      assert.equal(state.workspace.title, saved.title, "the verified fallback is live");
      assert.notEqual(saved.title, FIRST_PROMPT, "Paseo's provisional text is replaced");
    });
  } finally {
    mock.timers.reset();
  }
});

test("a naming step whose provider lookup spent the budget starts no model and still records the fallback", async () => {
  await withSandbox(async (root, engines) => {
    const slow = { offset: 0 };
    const { engine, state, paseo } = await harness(root, engines, { slowProvider: slow });
    const realNow = Date.now;
    Date.now = () => realNow() + slow.offset;
    try {
      await engine.onTurnAfter("a1", "t1", paseo, true);
    } finally {
      Date.now = realNow;
    }
    assert.deepEqual(state.modelTimeouts, [], "no model turn starts with an exhausted budget");
    const saved = JSON.parse(await fs.readFile(dataFile(root), "utf8")).workspaces.w1;
    assert.equal(saved.status, "done");
    assert.equal(saved.error, "timeout");
    assert.equal(state.workspace.title, saved.title);
  });
});
