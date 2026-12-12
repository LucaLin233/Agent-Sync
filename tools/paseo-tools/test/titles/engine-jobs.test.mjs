import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The engine's job wiring, exercised without a daemon: a fake settings store,
 * a fake Paseo API and a synthetic clock. No conversation text, model or
 * credential is involved.
 */
function makeEngineHarness() {
  const state = {
    workspace: {
      id: "w1",
      projectId: "p1",
      projectDisplayName: "Paseo",
      workspaceDirectory: "/synthetic/workspace",
      name: "synthetic",
      title: "Extend workspace usage plugin",
      background: false,
      metadata: {},
      archivingAt: null,
    },
    agents: [{
      id: "a1",
      workspaceId: "w1",
      title: "Extend workspace usage plugin",
      background: false,
      cwd: "/synthetic/workspace",
      labels: {},
      metadata: {},
      archivedAt: null,
      lastUserMessageAt: "2026-11-24T00:00:00.000Z",
      createdAt: "2026-11-24T00:00:00.000Z",
      updatedAt: "2026-11-24T00:00:00.000Z",
    }],
    workspaceWrites: [],
    sessionWrites: [],
  };
  const settings = {
    read: async () => ({
      status: "ready",
      revision: "r1",
      values: {
        autoNameProjects: false,
        autoNameWorkspaces: false,
        autoNameSessions: false,
        provider: "",
        model: "",
        thinkingOptionId: "",
        projectMaxChars: 20,
        titleMaxChars: 28,
        paseoBin: "paseo",
      },
    }),
    subscribe: () => () => {},
  };
  const paseo = {
    workspaces: {
      ref: (id) => ({
        refresh: async () => (id === state.workspace.id ? { ...state.workspace } : null),
        setTitle: async (title) => {
          state.workspaceWrites.push(title);
          state.workspace.title = title;
          return { title };
        },
        archive: async () => ({}),
      }),
      list: async () => ({ entries: [{ ...state.workspace }] }),
    },
    agents: {
      ref: (id) => ({
        refresh: async () => {
          const agent = state.agents.find((entry) => entry.id === id);
          return agent ? { agent: { ...agent } } : null;
        },
        timeline: {
          // One forward page: a user question and its answer, then the end.
          refetch: async () => ({
            direction: "after",
            projection: "projected",
            hasOlder: false,
            hasNewer: false,
            startCursor: { epoch: "e1", seq: 1 },
            endCursor: { epoch: "e1", seq: 2 },
            entries: [
              { item: { type: "user_message", text: "修一下标题超时" }, turnId: "t1", timestamp: "2026-11-24T00:00:00.000Z", seqStart: 1 },
              { item: { type: "assistant_message", text: "已改为后台任务并加上状态回读" }, turnId: "t1", timestamp: "2026-11-24T00:00:01.000Z", seqStart: 2 },
            ],
            error: null,
          }),
        },
      }),
      list: async () => ({ entries: state.agents.map((agent) => ({ agent: { ...agent } })) }),
    },
    projects: { list: async () => ({ projects: [] }) },
    config: { get: async () => ({ config: { providers: { cchp: { extends: "codex", label: "CCHP" } } } }) },
    providers: {
      snapshot: async () => ({
        entries: [{ provider: "cchp", status: "ready", enabled: true, models: [{ id: "m1", label: "M", isDefault: true }] }],
      }),
      listModels: async () => ({ models: [] }),
    },
  };
  const helperPaseo = {
    ...paseo,
    workspaces: {
      ...paseo.workspaces,
      create: async () => ({
        agents: {
          create: async () => ({
            run: async () => ({ status: "idle", lastMessage: "排查标题超时并改为后台生成" }),
            archive: async () => ({}),
          }),
        },
        archive: async () => ({}),
      }),
    },
  };
  return { state, settings, paseo, helperPaseo };
}

async function settle(engine, jobId) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const status = engine.regenerationStatus({ jobId });
    if (status.status !== "running") return status;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return engine.regenerationStatus({ jobId });
}

test("a finished manual job is readable by workspace and by job id, and leaves no in-flight work", async () => {
  const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
  const { state, settings, paseo, helperPaseo } = makeEngineHarness();
  const engine = new ChineseTitlesEngine(settings);
  try {
    await engine.usePaseo(paseo);
    const started = engine.startRegeneration("w1", helperPaseo, "a1", "workspace");
    assert.equal(started.status, "started");
    // The start call answers synchronously; a second click is refused while the
    // workspace job is registered.
    assert.deepEqual(engine.startRegeneration("w1", helperPaseo, "a1", "workspace"), { status: "busy" });
    const done = await settle(engine, started.jobId);
    assert.equal(done.status, "done");
    assert.equal(done.result.status, "done", JSON.stringify(done.result));
    assert.deepEqual(state.workspaceWrites, ["排查标题超时并改为后台生成"]);
    // The session-only target needs the official CLI, which has no daemon here;
    // a failed CLI write must still be a bounded, explicit partial result.
    const sessionJob = engine.startRegeneration("w1", helperPaseo, "a1", "session");
    assert.equal(sessionJob.status, "started");
    const sessionDone = await settle(engine, sessionJob.jobId);
    assert.equal(sessionDone.status, "done");
    assert.equal(sessionDone.result.status, "error", JSON.stringify(sessionDone.result));
    assert.equal(sessionDone.result.reason, "session_write_failed");
    assert.equal(sessionDone.result.sessionUpdated, false);
    assert.deepEqual(state.sessionWrites, []);
    // The finished job stays readable by id after the next job ran.
    assert.equal(engine.regenerationStatus({ jobId: started.jobId }).status, "done");
  } finally {
    await engine.dispose();
  }
});

test("disposing the engine cancels a running job before its write", async () => {
  const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
  const { state, settings, paseo } = makeEngineHarness();
  const engine = new ChineseTitlesEngine(settings, {
    renameAgent: async () => ({ ok: false, failure: "should not run" }),
  });
  try {
    await engine.usePaseo(paseo);
    // A slow conversation read keeps the job in flight while the engine stops.
    const slowPaseo = {
      ...paseo,
      workspaces: {
        ...paseo.workspaces,
        ref: () => ({
          refresh: async () => ({ ...state.workspace }),
          setTitle: async (title) => {
            state.workspaceWrites.push(title);
            state.workspace.title = title;
            return { title };
          },
        }),
      },
    };
    const started = engine.startRegeneration("w1", slowPaseo, "a1", "workspace");
    assert.equal(started.status, "started");
    await engine.dispose();
    assert.deepEqual(engine.regenerationStatus({ jobId: started.jobId }), { status: "unknown" });
    assert.deepEqual(state.workspaceWrites, []);
  } finally {
    await engine.dispose();
  }
});

test("a failing state save names the save step and keeps the selected session", async (t) => {
  const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
  const { state, settings, paseo, helperPaseo } = makeEngineHarness();
  const root = await fs.mkdtemp(join(tmpdir(), "chinese-titles-state-"));
  const previous = { HOME: process.env.HOME, PASEO_HOME: process.env.PASEO_HOME };
  // The state file path is occupied by a non-empty directory, so the final
  // rename of the bookkeeping write fails after the title itself was written
  // and verified. Nothing else about the run is disturbed.
  const paseoHome = join(root, "paseo-home");
  const namespace = createHash("sha256").update(paseoHome).digest("hex").slice(0, 32);
  const dataDir = join(root, ".paseo", "plugin-data", "paseo-chinese-titles", "daemons", namespace);
  await fs.mkdir(join(dataDir, "state.json"), { recursive: true });
  await fs.writeFile(join(dataDir, "state.json", "occupied"), "x");
  const warn = t.mock.method(console, "warn", () => {});
  process.env.HOME = root;
  process.env.PASEO_HOME = paseoHome;
  const engine = new ChineseTitlesEngine(settings);
  try {
    await engine.usePaseo(paseo);
    const started = engine.startRegeneration("w1", helperPaseo, "a1", "workspace");
    assert.equal(started.status, "started");
    const done = await settle(engine, started.jobId);
    // The run itself succeeded and wrote the title; only the save threw.
    assert.equal(done.status, "done");
    assert.equal(done.result.status, "error", JSON.stringify(done.result));
    assert.equal(done.result.reason, "internal_failed");
    assert.deepEqual(state.workspaceWrites, ["排查标题超时并改为后台生成"]);
    assert.equal(warn.mock.callCount(), 1);
    const args = warn.mock.calls[0].arguments;
    assert.equal(args.length, 1, "one argument, so the line stays searchable");
    const prefix = "[paseo-chinese-titles] regeneration job failed ";
    assert.equal(args[0].startsWith(prefix), true);
    const line = JSON.parse(args[0].slice(prefix.length));
    assert.equal(line.stage, "state_save", "the step that actually failed");
    assert.equal(line.agentId, "a1", "the selection survives the save failure");
    assert.equal("budgetMs" in line, false, "no model budget left over on the save step");
    assert.equal("timeoutSource" in line, false, "no clock reported for the save step");
    assert.equal(JSON.stringify(line).includes("排查标题超时并改为后台生成"), false, "no title text");
  } finally {
    await engine.dispose();
    if (previous.HOME === undefined) delete process.env.HOME; else process.env.HOME = previous.HOME;
    if (previous.PASEO_HOME === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous.PASEO_HOME;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("a failed state write rejects only its caller, cleans its temp file and keeps the queue usable", async (t) => {
  const { saveState, loadState, pluginDataDir } = await import("../../server/titles/state.ts");
  const root = await fs.mkdtemp(join(tmpdir(), "chinese-titles-save-"));
  const previous = { HOME: process.env.HOME, PASEO_HOME: process.env.PASEO_HOME };
  process.env.HOME = root;
  process.env.PASEO_HOME = join(root, "paseo-home");
  try {
    const dir = pluginDataDir();
    await fs.mkdir(join(dir, "state.json"), { recursive: true });
    // A non-empty directory where the snapshot must land makes the atomic
    // rename fail after the temp file was written.
    await fs.writeFile(join(dir, "state.json", "occupied"), "x");
    const first = {
      version: 1, initialized: true, installedAt: "2026-11-20T00:00:00.000Z",
      projects: {}, workspaces: { w1: { status: "pending", at: "2026-11-20T00:00:00.000Z" } }, agents: {},
    };
    await assert.rejects(saveState(first), (error) => {
      assert.ok(error instanceof Error, "the caller sees the real failure");
      assert.ok(["EISDIR", "ENOTEMPTY", "EEXIST"].includes(error.code), `rename error code: ${error.code}`);
      return true;
    });
    // The write this call created is gone; the blocking object is not ours.
    const left = (await fs.readdir(dir)).filter((name) => name.endsWith(".tmp"));
    assert.deepEqual(left, [], "no temp file from the failed write");

    // Removing the obstacle is enough: the queue was not poisoned by the
    // rejection, so the next snapshot is attempted and lands.
    await fs.rm(join(dir, "state.json"), { recursive: true });
    const second = { ...first, workspaces: { w1: { status: "done", at: "2026-11-20T00:00:01.000Z", title: "排查登录问题" } } };
    await saveState(second);
    const loaded = await loadState();
    assert.deepEqual(loaded.workspaces, second.workspaces, "the second write is the visible snapshot");

    // Serial snapshots keep their request order: the later call wins.
    const third = { ...second, workspaces: { w1: { status: "done", at: "2026-11-20T00:00:02.000Z", title: "第三份快照" } } };
    await Promise.all([saveState(second), saveState(third)]);
    assert.deepEqual((await loadState()).workspaces, third.workspaces);
  } finally {
    if (previous.HOME === undefined) delete process.env.HOME; else process.env.HOME = previous.HOME;
    if (previous.PASEO_HOME === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous.PASEO_HOME;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("applying a preview uses a 25 s RPC budget and hands the rename at most 24 s", async () => {
  const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
  const { MANUAL_GENERATION_DEADLINE_MS } = await import("../../server/titles/regenerate.ts");
  const { state, settings, paseo } = makeEngineHarness();
  const budgets = [];
  const engine = new ChineseTitlesEngine(settings, {
    renameAgent: async (_settings, agentId, title, timeoutMs) => {
      budgets.push(timeoutMs);
      state.agents.find((entry) => entry.id === agentId).title = title;
      return { ok: true };
    },
  });
  try {
    await engine.usePaseo(paseo);
    const result = await engine.applyPreview(paseo, {
      workspaceId: "w1",
      agentId: "a1",
      scope: "both",
      workspaceOriginal: state.workspace.title,
      sessionOriginal: state.agents[0].title,
      title: "排查标题超时问题",
    });
    assert.equal(result.status, "done", JSON.stringify(result));
    assert.deepEqual(state.workspaceWrites, ["排查标题超时问题"]);
    assert.equal(budgets.length, 1);
    // 25 s budget minus the 1 s verification reserve, measured after the
    // preflight reads. The previous shared 120 s job budget gave ~119 s here.
    assert.ok(budgets[0] <= 24_000, `rename budget ${budgets[0]} must stay inside the RPC budget`);
    assert.ok(budgets[0] >= 23_000, `rename budget ${budgets[0]} should be the full 24 s slice`);
    // The independent preview generation and the manual background job keep
    // their own longer deadline.
    assert.equal(MANUAL_GENERATION_DEADLINE_MS, 120_000);
  } finally {
    await engine.dispose();
  }
});

test("applyPreview starts no CLI rename once the last re-read used the remaining budget", async () => {
  const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
  const { state, settings, paseo } = makeEngineHarness();
  const renames = [];
  const engine = new ChineseTitlesEngine(settings, {
    renameAgent: async (_settings, agentId, title) => {
      renames.push({ agentId, title });
      return { ok: true };
    },
  });
  const realNow = Date.now;
  let offset = 0;
  // The last agent refresh is the one right before the CLI. Let it consume the
  // whole 25 s apply budget; the old 1 s floor would still launch the rename.
  let agentReads = 0;
  const originalAgentsRef = paseo.agents.ref;
  paseo.agents.ref = (id) => {
    const handle = originalAgentsRef(id);
    return {
      ...handle,
      refresh: async () => {
        agentReads += 1;
        if (agentReads >= 2) offset = 26_000;
        return handle.refresh();
      },
    };
  };
  try {
    await engine.usePaseo(paseo);
    Date.now = () => realNow() + offset;
    const sessionOnly = await engine.applyPreview(paseo, {
      workspaceId: "w1",
      agentId: "a1",
      scope: "session",
      workspaceOriginal: state.workspace.title,
      sessionOriginal: state.agents[0].title,
      title: "排查标题超时问题",
    });
    assert.deepEqual(renames, [], "an exhausted budget never starts the CLI");
    assert.equal(sessionOnly.status, "error");
    assert.equal(sessionOnly.reason, "timeout");
    assert.equal(sessionOnly.sessionUpdated, false);

    // Same crossing with both targets: the workspace write already happened,
    // so the run is an honest partial rather than a late session rename.
    agentReads = 0;
    offset = 0;
    const before = state.workspaceWrites.length;
    const both = await engine.applyPreview(paseo, {
      workspaceId: "w1",
      agentId: "a1",
      scope: "both",
      workspaceOriginal: state.workspace.title,
      sessionOriginal: state.agents[0].title,
      title: "排查标题超时并改为后台生成",
    });
    assert.deepEqual(renames, [], "still no CLI rename");
    assert.equal(state.workspaceWrites.length, before + 1, "the verified workspace write is kept");
    assert.equal(both.status, "partial", JSON.stringify(both));
    assert.equal(both.workspaceUpdated, true);
    assert.equal(both.sessionUpdated, false);
    assert.equal(both.reason, "timeout");
  } finally {
    Date.now = realNow;
    await engine.dispose();
  }
});
