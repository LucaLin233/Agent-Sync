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
    assert.equal(done.result.status, "partial", JSON.stringify(done.result));
    assert.equal(done.result.reason, "state_save_failed");
    assert.equal(done.result.workspaceUpdated, true, "the verified write stays marked");
    assert.equal(done.result.sessionUpdated, false);
    assert.equal(done.result.title, "排查标题超时并改为后台生成");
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

async function failingStateSaveSandbox(t, run) {
  const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
  const root = await fs.mkdtemp(join(tmpdir(), "chinese-titles-state-save-"));
  const previous = { HOME: process.env.HOME, PASEO_HOME: process.env.PASEO_HOME };
  const paseoHome = join(root, "paseo-home");
  const namespace = createHash("sha256").update(paseoHome).digest("hex").slice(0, 32);
  const dataDir = join(root, ".paseo", "plugin-data", "paseo-chinese-titles", "daemons", namespace);
  await fs.mkdir(join(dataDir, "state.json"), { recursive: true });
  await fs.writeFile(join(dataDir, "state.json", "occupied"), "x");
  const warn = t.mock.method(console, "warn", () => {});
  process.env.HOME = root;
  process.env.PASEO_HOME = paseoHome;
  try {
    return await run({ ChineseTitlesEngine, root, warn });
  } finally {
    if (previous.HOME === undefined) delete process.env.HOME; else process.env.HOME = previous.HOME;
    if (previous.PASEO_HOME === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous.PASEO_HOME;
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("a save failure after a verified partial write keeps both flags and reports the save step", async (t) => {
  await failingStateSaveSandbox(t, async ({ ChineseTitlesEngine, warn }) => {
    const { state, settings, paseo, helperPaseo } = makeEngineHarness();
    const renameAgent = t.mock.fn(async () => ({ ok: false, failure: "failed" }));
    const engine = new ChineseTitlesEngine(settings, { renameAgent });
    try {
      await engine.usePaseo(paseo);
      const started = engine.startRegeneration("w1", helperPaseo, "a1", "both");
      assert.equal(started.status, "started");
      const done = await settle(engine, started.jobId);
      assert.equal(done.status, "done");
      assert.equal(done.result.status, "partial", JSON.stringify(done.result));
      assert.equal(done.result.reason, "state_save_failed");
      assert.equal(done.result.workspaceUpdated, true, "the verified workspace write is kept");
      assert.equal(done.result.sessionUpdated, false, "the failed session write is not claimed");
      assert.equal(renameAgent.mock.callCount(), 1);
      assert.equal(renameAgent.mock.calls[0].arguments[1], "a1");
      assert.deepEqual(state.workspaceWrites, ["排查标题超时并改为后台生成"]);
      assert.equal(warn.mock.callCount(), 1);
      const line = JSON.parse(warn.mock.calls[0].arguments[0].slice("[paseo-chinese-titles] regeneration job failed ".length));
      assert.equal(line.stage, "state_save");
      assert.equal(line.agentId, "a1");
    } finally {
      await engine.dispose();
    }
  });
});

test("a preview never touches the failing state save and stays a read-only proposal", async (t) => {
  await failingStateSaveSandbox(t, async ({ ChineseTitlesEngine, warn }) => {
    const { state, settings, paseo, helperPaseo } = makeEngineHarness();
    const engine = new ChineseTitlesEngine(settings);
    try {
      await engine.usePaseo(paseo);
      const started = engine.startRegeneration("w1", helperPaseo, "a1", "both", true);
      assert.equal(started.status, "started");
      const done = await settle(engine, started.jobId);
      assert.equal(done.status, "done");
      assert.equal(done.result.status, "preview", JSON.stringify(done.result));
      assert.equal(done.result.preview?.proposed, "排查标题超时并改为后台生成");
      assert.equal(done.result.workspaceUpdated, false);
      assert.equal(done.result.sessionUpdated, false);
      assert.deepEqual(state.workspaceWrites, []);
      assert.equal(warn.mock.callCount(), 0, "a preview is not a failure");
    } finally {
      await engine.dispose();
    }
  });
});

test("applyPreview keeps verified write flags when only the state save fails", async (t) => {
  await failingStateSaveSandbox(t, async ({ ChineseTitlesEngine, warn }) => {
    const { state, settings, paseo } = makeEngineHarness();
    const engine = new ChineseTitlesEngine(settings, {
      renameAgent: async (_settings, agentId, title) => {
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
      assert.equal(result.status, "partial", JSON.stringify(result));
      assert.equal(result.reason, "state_save_failed");
      assert.equal(result.workspaceUpdated, true);
      assert.equal(result.sessionUpdated, true);
      assert.deepEqual(state.workspaceWrites, ["排查标题超时问题"]);
      assert.equal(state.agents[0].title, "排查标题超时问题");
      // No job wrapper exists for applyPreview, so it does not log a job line.
      assert.equal(warn.mock.callCount(), 0);
    } finally {
      await engine.dispose();
    }
  });
});

// --- project naming lifecycle (reconcile -> model -> re-read -> CLI -> verify) ---

async function projectSandbox(t, run, initialized = true) {
  const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
  const root = await fs.mkdtemp(join(tmpdir(), "chinese-titles-project-"));
  const previous = { HOME: process.env.HOME, PASEO_HOME: process.env.PASEO_HOME };
  const paseoHome = join(root, "paseo-home");
  await fs.mkdir(paseoHome, { recursive: true, mode: 0o700 });
  process.env.HOME = root;
  process.env.PASEO_HOME = paseoHome;
  const bin = join(root, "fake-paseo");
  await fs.writeFile(bin, `#!/bin/sh\n# project rename <id> <name> --json\nprintf '%s' "$6" > "$PASEO_HOME/renamed-$5"\nprintf '{}'\n`, { mode: 0o755 });
  const namespace = createHash("sha256").update(paseoHome).digest("hex").slice(0, 32);
  const dataDir = join(root, ".paseo", "plugin-data", "paseo-chinese-titles", "daemons", namespace);
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  if (initialized) await fs.writeFile(join(dataDir, "state.json"), JSON.stringify({
    version: 1, initialized: true, installedAt: "2026-12-23T00:00:00.000Z",
    projects: { p1: { status: "pending", at: "2026-12-23T00:00:00.000Z" } }, workspaces: {}, agents: {},
  }), { mode: 0o600 });
  const settings = {
    read: async () => ({
      status: "ready",
      values: {
        autoNameProjects: true, autoNameWorkspaces: false, autoNameSessions: false,
        provider: "", model: "", thinkingOptionId: "",
        projectMaxChars: 20, titleMaxChars: 28, paseoBin: bin,
      },
    }),
  };
  const state = {
    project: {
      projectId: "p1", projectDisplayName: "Paseo",
      projectRootPath: "/synthetic/project", projectCustomName: null,
    },
    lists: 0,
    modelGate: null,
    reReadGate: null,
    verifyGate: null,
    renamedArgs: [],
  };
  const paseo = {
    projects: {
      list: async () => {
        state.lists += 1;
        if (state.lists === 2 && state.reReadGate) await state.reReadGate();
        if (state.lists === 3 && state.verifyGate) await state.verifyGate();
        const name = await fs.readFile(join(paseoHome, "renamed-p1"), "utf8").catch(() => null);
        return { projects: [{ ...state.project, ...(name ? { projectCustomName: name } : {}) }] };
      },
    },
    workspaces: {
      list: async () => ({ entries: [] }),
      create: async () => {
        if (state.modelGate) await state.modelGate();
        return {
          agents: {
            create: async () => ({
              run: async () => ({ status: "idle", lastMessage: "项目中文名称" }),
              archive: async () => ({}),
            }),
          },
          archive: async () => ({}),
        };
      },
    },
    agents: { list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
    config: { get: async () => ({ config: { providers: { codex: {} } } }) },
    providers: {
      snapshot: async () => ({ entries: [{ provider: "codex", status: "ready", enabled: true, models: [{ id: "m1", label: "M", isDefault: true }] }] }),
      listModels: async () => ({ models: [] }),
    },
  };
  const engine = new ChineseTitlesEngine(settings);
  try {
    await engine.usePaseo(paseo);
    return await run({ engine, state, paseo, paseoHome, dataDir });
  } finally {
    await engine.dispose();
    if (previous.HOME === undefined) delete process.env.HOME; else process.env.HOME = previous.HOME;
    if (previous.PASEO_HOME === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous.PASEO_HOME;
    await fs.rm(root, { recursive: true, force: true });
  }
}

function holdProjectStep(state, name) {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  state[name] = () => {
    entered.resolve();
    return release.promise;
  };
  return { entered: entered.promise, release: release.resolve };
}

test("disposing during the project model call prevents any rename", async (t) => {
  await projectSandbox(t, async ({ engine, state, paseo, paseoHome }) => {
    const { entered, release } = holdProjectStep(state, "modelGate");
    const scan = engine.reconcile(paseo);
    await entered;
    await engine.dispose();
    release();
    const summary = await scan;
    assert.equal(summary.ok, false, "a disposed reconcile is not reported as ok");
    assert.equal(await fs.readFile(join(paseoHome, "renamed-p1"), "utf8").catch(() => null), null, "no CLI rename after dispose");
  });
});

test("disposing during the pre-rename re-read prevents the CLI rename", async (t) => {
  await projectSandbox(t, async ({ engine, state, paseo, paseoHome }) => {
    const { entered, release } = holdProjectStep(state, "reReadGate");
    const scan = engine.reconcile(paseo);
    await entered;
    await engine.dispose();
    release();
    await scan;
    assert.equal(await fs.readFile(join(paseoHome, "renamed-p1"), "utf8").catch(() => null), null, "no CLI rename after dispose");
  });
});

test("a rename already sent is still verified after dispose, and no late state is saved", async (t) => {
  await projectSandbox(t, async ({ engine, state, paseo, paseoHome, dataDir }) => {
    const { entered, release } = holdProjectStep(state, "verifyGate");
    const scan = engine.reconcile(paseo);
    await entered;
    assert.equal(await fs.readFile(join(paseoHome, "renamed-p1"), "utf8"), "项目中文名称", "the CLI rename was sent");
    await engine.dispose();
    release();
    await scan;
    // The verification read happened, but the disposed engine saved nothing.
    const saved = JSON.parse(await fs.readFile(join(dataDir, "state.json"), "utf8"));
    assert.equal(saved.projects.p1.status, "generating", "no late done snapshot was saved");
  });
});

test("a project with an existing custom title is skipped without a model call or rename", async (t) => {
  await projectSandbox(t, async ({ engine, state, paseo, paseoHome }) => {
    state.project.projectCustomName = "用户自定义项目名";
    let modelCalled = false;
    const originalCreate = paseo.workspaces.create;
    paseo.workspaces.create = async () => { modelCalled = true; return originalCreate(); };
    const summary = await engine.reconcile(paseo);
    assert.equal(summary.ok, true);
    assert.equal(modelCalled, false);
    assert.equal(await fs.readFile(join(paseoHome, "renamed-p1"), "utf8").catch(() => null), null);
  });
});

test("disposing during the first project state save stops before the model", async (t) => {
  await projectSandbox(t, async ({ engine, paseo, paseoHome, dataDir }) => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const statePath = join(dataDir, "state.json");
    const rename = fs.rename.bind(fs);
    t.mock.method(fs, "rename", async (source, target) => {
      if (target === statePath) {
        entered.resolve();
        await release.promise;
      }
      return rename(source, target);
    });
    const create = t.mock.method(paseo.workspaces, "create");
    const scan = engine.reconcile(paseo);
    await entered.promise;
    await engine.dispose();
    release.resolve();
    await scan;
    assert.equal(create.mock.callCount(), 0);
    const saved = JSON.parse(await fs.readFile(statePath, "utf8"));
    assert.equal(saved.projects.p1.status, "generating");
    assert.equal(await fs.readFile(join(paseoHome, "renamed-p1"), "utf8").catch(() => null), null);
  });
});

test("disposing during baseline reads leaves the stored snapshot alone", async (t) => {
  await projectSandbox(t, async ({ engine, paseo, dataDir }) => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    paseo.projects.list = async () => {
      entered.resolve();
      await release.promise;
      return { projects: [] };
    };
    const scan = engine.reconcile(paseo);
    await entered.promise;
    await engine.dispose();
    release.resolve();
    await scan;
    await assert.rejects(fs.readFile(join(dataDir, "state.json")), { code: "ENOENT" });
  }, false);
});


test("R1: an old host without agent.update never falls back to the CLI daemon-owner write", async () => {
  const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
  const { renameAgentViaCli } = await import("../../server/titles/cli.ts");
  const { state, settings, paseo, helperPaseo } = makeEngineHarness();
  // makeEngineHarness's agent ref has no update(), exactly like an older host.
  // Isolate the engine from the real host: private HOME/PASEO_HOME and a
  // controlled PATH containing only our fake `paseo`, which writes a marker.
  const root = await fs.mkdtemp(join(tmpdir(), "chinese-titles-no-cli-"));
  const home = join(root, "home");
  const paseoHome = join(root, "paseo-home");
  const binDir = join(root, "bin");
  const marker = join(root, "cli-ran");
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await fs.mkdir(paseoHome, { recursive: true, mode: 0o700 });
  await fs.mkdir(binDir, { recursive: true, mode: 0o700 });
  const bin = join(binDir, "paseo");
  await fs.writeFile(bin, `#!/bin/sh\nprintf 'ran\\n' > ${JSON.stringify(marker)}\nprintf '{}\\n'\n`, { mode: 0o755 });
  const previous = { HOME: process.env.HOME, PASEO_HOME: process.env.PASEO_HOME, PATH: process.env.PATH };
  process.env.HOME = home;
  process.env.PASEO_HOME = paseoHome;
  process.env.PATH = `${binDir}:/nonexistent-for-engine-jobs-test`;
  let engine;
  try {
    // Positive control: the controlled fake CLI is reachable and writes the
    // marker through the same helper the old code would have used.
    const settingsValues = (await settings.read()).values;
    const control = await renameAgentViaCli(settingsValues, "a1", "对照标题", 5_000);
    assert.equal(control.ok, true, JSON.stringify(control));
    assert.equal(await fs.readFile(marker, "utf8"), "ran\n", "the fake CLI writes the marker");
    await fs.rm(marker, { force: true });
    assert.equal(await fs.readFile(marker, "utf8").catch(() => null), null);

    engine = new ChineseTitlesEngine(settings);
    await engine.usePaseo(paseo);
    const started = engine.startRegeneration("w1", helperPaseo, "a1", "session");
    assert.equal(started.status, "started");
    const done = await settle(engine, started.jobId);
    assert.equal(done.status, "done");
    assert.equal(done.result.status, "error", JSON.stringify(done.result));
    assert.equal(done.result.reason, "session_write_failed");
    assert.equal(done.result.sessionUpdated, false);
    assert.equal(await fs.readFile(marker, "utf8").catch(() => null), null, "the CLI owner credential was not used");
  } finally {
    if (engine) await engine.dispose();
    for (const key of ["HOME", "PASEO_HOME", "PATH"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await fs.rm(root, { recursive: true, force: true });
  }
});
