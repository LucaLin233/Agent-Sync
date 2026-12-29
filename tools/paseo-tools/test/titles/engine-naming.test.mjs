import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settingsSchema } from "../../shared/titles/settings.ts";
import { makeTimeline } from "../support/titles.mjs";

// The engine stores its state under $HOME/.paseo/plugin-data; point HOME and
// PASEO_HOME at a private temp root so the test never touches real data.
const liveEngines = [];

async function withSandbox(run) {
  const root = await fs.mkdtemp(join(tmpdir(), "chinese-titles-engine-"));
  const previous = { HOME: process.env.HOME, PASEO_HOME: process.env.PASEO_HOME };
  process.env.HOME = root;
  process.env.PASEO_HOME = join(root, "paseo-home");
  try {
    return await run(root);
  } finally {
    while (liveEngines.length > 0) await liveEngines.pop().dispose();
    if (previous.HOME === undefined) delete process.env.HOME; else process.env.HOME = previous.HOME;
    if (previous.PASEO_HOME === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previous.PASEO_HOME;
    await fs.rm(root, { recursive: true, force: true });
  }
}

const FIRST_PROMPT = "先看 Codex 为什么走 WebSocket";

function makePaseo(state) {
  const paseo = {
    config: { get: async () => ({ config: { providers: { cchp: { extends: "codex", label: "CCHP" } } } }) },
    providers: {
      snapshot: async () => ({ entries: [{
        provider: "cchp",
        status: "ready",
        enabled: true,
        models: [{ id: "m1", label: "M", isDefault: true }],
      }] }),
      listModels: async () => ({ models: [] }),
    },
    projects: { list: async () => ({ projects: [] }) },
    workspaces: {
      list: async () => ({ entries: [{ ...state.workspace }] }),
      ref: () => ({
        refresh: async () => ({ ...state.workspace }),
        setTitle: async (title) => {
          state.workspaceWrites.push(title);
          state.workspace.title = title;
          return { title };
        },
      }),
      create: async () => ({
        agents: {
          create: async () => ({
            run: async () => {
              const answer = state.modelAnswers.length > 0
                ? state.modelAnswers.shift()
                : "排查 Codex 连接方式";
              state.modelPrompts.push(answer);
              return { status: "idle", lastMessage: answer };
            },
            archive: async () => ({}),
          }),
        },
        archive: async () => ({}),
      }),
    },
    agents: {
      list: async () => ({
        entries: [{ agent: { ...state.agent } }],
        pageInfo: { hasMore: false },
      }),
      ref: () => ({
        refresh: async () => ({ agent: { ...state.agent } }),
        timeline: makeTimeline(state.turns),
      }),
    },
  };
  return paseo;
}

async function harness(root, overrides = {}) {
  const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
  const state = {
    workspace: {
      id: "w1",
      projectId: "p1",
      projectDisplayName: "Paseo",
      workspaceDirectory: "/synthetic/workspace",
      name: "w1",
      title: "已命名的工作区",
      background: false,
      metadata: {},
      archivingAt: null,
    },
    agent: {
      id: "a1",
      workspaceId: "w1",
      title: null,
      background: false,
      cwd: "/synthetic/workspace",
      labels: {},
      metadata: {},
      lastUserMessageAt: "2026-11-24T00:00:00.000Z",
      createdAt: "2026-11-24T00:00:00.000Z",
      updatedAt: "2026-11-24T00:00:00.000Z",
    },
    turns: [],
    modelAnswers: [],
    modelPrompts: [],
    renames: [],
    workspaceWrites: [],
    ...overrides,
  };
  if (state.agentTitle !== undefined) state.agent.title = state.agentTitle;
  // Seed the plugin's own state before the engine reads it in its constructor.
  if (state.legacyState) await writeState(root, state.legacyState);
  if (state.seedState) await writeFullState(root, state.seedState);
  const settings = {
    read: async () => ({ status: "ready", values: settingsSchema.parse({ autoNameSessions: true }) }),
  };
  const makeEngine = () => {
    const next = new ChineseTitlesEngine(settings, {
      renameAgent: async (_settings, agentId, title) => {
        state.renames.push({ agentId, title });
        state.agent.title = title;
        state.onRename?.(agentId, title);
        return { ok: true };
      },
    });
    liveEngines.push(next);
    return next;
  };
  const engine = makeEngine();
  const paseo = makePaseo(state);
  return { engine, state, paseo, settings, makeEngine };
}

function stateFile(root) {
  const namespace = createHash("sha256").update(join(root, "paseo-home")).digest("hex").slice(0, 32);
  return join(root, ".paseo", "plugin-data", "paseo-chinese-titles", "daemons", namespace, "state.json");
}

async function writeFullState(root, seed) {
  const file = stateFile(root);
  await fs.mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
  await fs.writeFile(file, JSON.stringify({
    version: 1,
    initialized: true,
    installedAt: "2026-11-20T00:00:00.000Z",
    projects: {},
    workspaces: seed.workspaces ?? {},
    agents: seed.agents ?? {},
  }), { encoding: "utf8", mode: 0o600 });
}

/** Seeds the plugin's own persisted state for the synthetic daemon namespace. */
async function writeState(root, agentEntry) {
  await writeFullState(root, {
    workspaces: { w1: { status: "done", at: "2026-11-20T00:00:00.000Z", title: "已命名的工作区" } },
    agents: { a1: agentEntry },
  });
}

/** Reads the plugin's own persisted state for the synthetic daemon namespace. */
async function agentState(root) {
  const raw = await fs.readFile(stateFile(root), "utf8").catch(() => null);
  if (!raw) return {};
  return JSON.parse(raw).agents?.a1 ?? {};
}

test("scenario B: the first failed title keeps the provisional one, the next turn retries, then it stops", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);
    state.agent.title = FIRST_PROMPT;
    state.turns = [
      { id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持了 WebSocket 长连接。" },
    ];
    // The first model run returns a non-Chinese answer: no usable title.
    state.modelAnswers = ["Fix login bug"];

    await engine.onTurnAfter("a1", "t1", paseo, true);
    assert.deepEqual(state.renames, [], "a failed title must not be written");
    assert.equal(state.agent.title, FIRST_PROMPT, "the provisional title stays live");
    let saved = await agentState(root);
    assert.equal(saved.status, "pending");
    assert.equal(saved.attempts, 1);
    assert.equal(saved.lastTurnId, "t1");
    assert.equal(saved.title, undefined, "a failed attempt never records a title");

    // The same completed turn redelivered must not spend the second attempt.
    await engine.onTurnAfter("a1", "t1", paseo, true);
    assert.equal(state.modelPrompts.length, 1, "no extra model call for a duplicate event");
    assert.equal((await agentState(root)).attempts, 1);

    // A later completed turn retries once and succeeds.
    state.turns.push({ id: "t2", question: "那 CCHP 上游呢", answer: "CCHP 上游也有独立的 WebSocket，失败时回退 HTTP。" });
    state.modelAnswers = ["排查 Codex 与 CCHP 连接方式"];
    await engine.onTurnAfter("a1", "t2", paseo, true);
    assert.deepEqual(state.renames, [{ agentId: "a1", title: "排查 Codex 与 CCHP 连接方式" }]);
    saved = await agentState(root);
    assert.equal(saved.status, "done");
    assert.equal(saved.attempts, 2);

    // After success, another completed turn never renames again.
    state.turns.push({ id: "t3", question: "最后停用 CCHP", answer: "已停用 CCHP 和 GDR。" });
    state.modelAnswers = ["错误覆盖标题"];
    await engine.onTurnAfter("a1", "t3", paseo, true);
    assert.equal(state.renames.length, 1);
    assert.equal(state.agent.title, "排查 Codex 与 CCHP 连接方式");
  });
});

test("a first page that is already a reset tail is never taken as the session opening", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持了 WebSocket 长连接。" }];
    state.modelAnswers = ["排查 Codex 连接方式"];

    // Control: an ordinary head page does yield the real first question.
    const first = await engine.readFirstPrompt(paseo, "a1");
    assert.equal(first?.text, FIRST_PROMPT);

    // Paseo 0.17.4 serves a stale-cursor reset as a tail page on the very first
    // request too. Its first user message is mid-session, not the opening, so it
    // must not be reported as the session's first task at all.
    const originalRef = paseo.agents.ref;
    paseo.agents.ref = (id) => {
      const handle = originalRef(id);
      return {
        ...handle,
        timeline: {
          refetch: async (options = {}) => ({
            ...(await handle.timeline.refetch(options)),
            reset: true,
            staleCursor: true,
            gap: false,
            hasNewer: false,
          }),
        },
      };
    };
    assert.equal(await engine.readFirstPrompt(paseo, "a1"), null, "a first-page reset proves nothing about the opening");

    // And the whole turn then spends no naming attempt on that mid-session text.
    await engine.onTurnAfter("a1", "t1", paseo, true);
    assert.equal(state.modelPrompts.length, 0);
    assert.deepEqual(state.renames, []);
  });
});

test("a failed or tool-only turn spends nothing, and two failures exhaust the retry", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: null }];
    state.modelAnswers = ["不该用到"];
    await engine.onTurnAfter("a1", "t1", paseo, false);
    assert.equal((await agentState(root)).attempts, undefined);
    assert.deepEqual(state.renames, []);

    state.turns[0].answer = "ok";
    await engine.onTurnAfter("a1", "t1", paseo, true);
    assert.deepEqual(state.renames, [], "a tool-only answer is not naming material");

    state.turns[0].answer = "Codex 走 WebSocket 是因为长连接要推送事件。";
    state.modelAnswers = ["Fix login bug", "still english"];
    await engine.onTurnAfter("a1", "t1", paseo, true);
    assert.equal((await agentState(root)).attempts, 1);
    state.turns.push({ id: "t2", question: "继续", answer: "CCHP 上游也走 WebSocket。" });
    await engine.onTurnAfter("a1", "t2", paseo, true);
    const spent = await agentState(root);
    assert.equal(spent.attempts, 2);
    assert.equal(spent.status, "skipped");
    state.turns.push({ id: "t3", question: "再试", answer: "回退到了 HTTP。" });
    await engine.onTurnAfter("a1", "t3", paseo, true);
    assert.equal((await agentState(root)).attempts, 2, "exhausted sessions stop");
  });
});

test("a manual rename during generation wins and is never overwritten", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 走 WebSocket 是为了推送事件。" }];
    const ref = paseo.agents.ref;
    let refreshed = 0;
    paseo.agents.ref = () => {
      const handle = ref();
      return {
        ...handle,
        refresh: async () => {
          refreshed += 1;
          // The user renames the session while the model is running.
          if (refreshed >= 2) state.agent.title = "我自己起的中文标题";
          return { agent: { ...state.agent } };
        },
      };
    };
    state.modelAnswers = ["模型想写的标题"];
    await engine.onTurnAfter("a1", "t1", paseo, true);
    assert.deepEqual(state.renames, [], "the manual title wins");
    assert.equal(state.agent.title, "我自己起的中文标题");
  });
});

test("a legacy done+model_failed title is repaired once when it is still the live title", async () => {
  await withSandbox(async (root) => {
    // The old code truncated the first sentence and stored it as `done`.
    const { engine, state, paseo } = await harness(root, {
      legacyState: { status: "done", title: "先看 Codex 为什么走 WebSoc", error: "model_failed", at: "2026-11-20T00:00:00.000Z" },
      agentTitle: "先看 Codex 为什么走 WebSoc",
    });
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["排查 Codex 长连接原因"];
    await engine.onTurnAfter("a1", "t1", paseo, true);
    assert.deepEqual(state.renames, [{ agentId: "a1", title: "排查 Codex 长连接原因" }]);
    const saved = await agentState(root);
    assert.equal(saved.status, "done");
    assert.equal(saved.repairUsed, true);
    // The repair is spent once; a later completed turn changes nothing.
    state.turns.push({ id: "t2", question: "继续", answer: "CCHP 上游也走 WebSocket。" });
    state.modelAnswers = ["不该覆盖"];
    await engine.onTurnAfter("a1", "t2", paseo, true);
    assert.equal(state.renames.length, 1);
  });
});

test("a canceled turn with partial text never spends the legacy repair", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root, {
      legacyState: { status: "done", title: "先看 Codex 为什么走 WebSoc", error: "model_failed", at: "2026-11-20T00:00:00.000Z" },
      agentTitle: "先看 Codex 为什么走 WebSoc",
    });
    // The provider streamed an assistant fragment before the turn was canceled.
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "我先看一下 Codex 的连接方式，接着" }];
    state.modelAnswers = ["不该调用模型"];
    await engine.onTurnAfter("a1", "t1", paseo, false);
    assert.deepEqual(state.renames, [], "a canceled turn must not rename");
    assert.equal(state.modelPrompts.length, 0, "and must not call the model");
    const untouched = await agentState(root);
    assert.equal(untouched.repairUsed, undefined, "the single repair is still available");
    assert.equal(untouched.status, "done");

    // The next finished turn spends it.
    state.turns.push({ id: "t2", question: "继续", answer: "Codex 与 daemon 之间保持 WebSocket 长连接。" });
    state.modelAnswers = ["排查 Codex 长连接原因"];
    await engine.onTurnAfter("a1", "t2", paseo, true);
    assert.deepEqual(state.renames, [{ agentId: "a1", title: "排查 Codex 长连接原因" }]);
    assert.equal((await agentState(root)).repairUsed, true);
  });
});

test("the write is re-checked after generation: a gone or changed agent is never renamed", async () => {
  await withSandbox(async (root) => {
    const cases = [
      { name: "the agent disappeared", mutate: () => undefined },
      { name: "the agent was archived", mutate: (agent) => ({ ...agent, archivedAt: "2026-11-24T00:00:00.000Z" }) },
      { name: "the agent moved workspace", mutate: (agent) => ({ ...agent, workspaceId: "w2" }) },
      { name: "the user renamed it", mutate: (agent) => ({ ...agent, title: "用户手动标题" }) },
    ];
    for (const entry of cases) {
      const { engine, state, paseo } = await harness(root);
      state.agent.title = FIRST_PROMPT;
      state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 与 daemon 之间保持 WebSocket 长连接。" }];
      state.modelAnswers = ["排查 Codex 连接方式"];
      // The first refresh runs before the model; the one after it is the
      // write-preceding re-read that must notice the change.
      let refreshes = 0;
      const originalRef = paseo.agents.ref;
      paseo.agents.ref = (id) => {
        const handle = originalRef(id);
        return {
          ...handle,
          refresh: async () => {
            refreshes += 1;
            if (refreshes <= 1) return handle.refresh();
            const next = entry.mutate(state.agent);
            return next === undefined ? {} : { agent: next };
          },
        };
      };
      await engine.onTurnAfter("a1", "t1", paseo, true);
      assert.deepEqual(state.renames, [], `${entry.name}: no CLI rename`);
      const saved = await agentState(root);
      assert.equal(saved.status, "skipped", `${entry.name}: recorded as skipped`);
    }
  });
});

test("a refresh that eats the naming budget records timeout and writes nothing", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["排查 Codex 连接方式"];

    const realNow = Date.now;
    let refreshed = 0;
    const originalRef = paseo.agents.ref;
    paseo.agents.ref = (id) => {
      const handle = originalRef(id);
      return {
        ...handle,
        refresh: async () => {
          refreshed += 1;
          // The model already answered; this is the slow pre-write re-read. Burn
          // most of the 20 s naming budget so only a rename-sized gap is left.
          if (refreshed > 1) Date.now = () => realNow() + 17_500;
          return handle.refresh();
        },
      };
    };
    try {
      await engine.onTurnAfter("a1", "t1", paseo, true);
    } finally {
      Date.now = realNow;
    }
    assert.deepEqual(state.renames, [], "an expired budget must not start the CLI rename");
    assert.equal(state.agent.title, FIRST_PROMPT, "the provisional title stays");
    const saved = await agentState(root);
    assert.equal(saved.error, "timeout");
    assert.equal(saved.attempts, 1);
    assert.equal(saved.status, "pending", "one attempt is spent, the later turn may still retry");
  });
});

test("a legacy entry whose title was changed by hand is left alone", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root, {
      legacyState: { status: "done", title: "先看 Codex 为什么走 WebSoc", error: "model_failed", at: "2026-11-20T00:00:00.000Z" },
      agentTitle: "用户手动改过的标题",
    });
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 走 WebSocket 以推送事件。" }];
    state.modelAnswers = ["模型想写的标题"];
    await engine.onTurnAfter("a1", "t1", paseo, true);
    assert.deepEqual(state.renames, []);
    assert.equal(state.agent.title, "用户手动改过的标题");
  });
});

test("an explicit title and a legacy baseline entry are never named", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);
    state.agent.title = "用户明确起的名字";
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 走 WebSocket。" }];
    state.modelAnswers = ["模型标题"];
    await engine.onTurnAfter("a1", "t1", paseo, true);
    assert.deepEqual(state.renames, []);
    assert.equal((await agentState(root)).status, "skipped");
  });
});

test("a switch-off during generation writes no late title, and a fresh engine still names", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo, settings } = await harness(root);
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持了 WebSocket 长连接。" }];
    state.modelAnswers = ["排查 Codex 连接方式"];

    // Hold the model call open, then switch the module off while it runs: the
    // settled title must not be renamed by the disposed engine.
    let release = () => {};
    const gate = new Promise((resolve) => { release = resolve; });
    const create = paseo.workspaces.create;
    paseo.workspaces.create = async (...args) => {
      const handle = await create(...args);
      return {
        ...handle,
        agents: {
          create: async (...inner) => {
            const agent = await handle.agents.create(...inner);
            return { ...agent, run: async (...runArgs) => { await gate; return agent.run(...runArgs); } };
          },
        },
      };
    };

    const pending = engine.onTurnAfter("a1", "t1", paseo, true);
    await engine.dispose();
    release();
    await pending;

    assert.deepEqual(state.renames, [], "a disposed engine never renames");
    assert.equal(state.agent.title, FIRST_PROMPT, "the live title is untouched");
    assert.notEqual((await agentState(root)).status, "done", "no late success is recorded");

    // Switching back on builds a fresh engine over the same data; it names the
    // session normally and never reuses the disposed instance.
    const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
    const revived = new ChineseTitlesEngine(settings, {
      renameAgent: async (_settings, agentId, title) => {
        state.renames.push({ agentId, title });
        state.agent.title = title;
        return { ok: true };
      },
    });
    liveEngines.push(revived);
    state.turns.push({ id: "t2", question: "继续", answer: "Codex 用长连接推送事件。" });
    state.modelAnswers = ["排查 Codex 长连接"];
    await revived.onTurnAfter("a1", "t2", paseo, true);
    assert.deepEqual(state.renames, [{ agentId: "a1", title: "排查 Codex 长连接" }]);
  });
});


test("reconcile never names a session from running, failed or canceled text without a real turn id", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);
    state.agent.title = FIRST_PROMPT;
    // A long streaming partial answer is visible while the turn is still running.
    state.turns = [{
      id: "t1",
      question: FIRST_PROMPT,
      answer: "我正在排查 Codex 与 daemon 之间的连接实现，当前已经确认客户端会保持长连接并持续推送事件。",
    }];
    state.modelAnswers = ["不该提前调用"];

    await engine.onTurnBefore("a1", "t1", paseo);
    await engine.reconcile(paseo);
    assert.equal(state.modelPrompts.length, 0, "a running turn must not trigger the naming model");
    assert.deepEqual(state.renames, []);
    assert.equal((await agentState(root)).attempts, undefined, "no attempt is spent on a running turn");

    // A failed or canceled turn leaves the same state, even after reconcile.
    await engine.onTurnAfter("a1", "t1", paseo, false);
    await engine.reconcile(paseo);
    assert.equal(state.modelPrompts.length, 0);
    assert.deepEqual(state.renames, []);
    const saved = await agentState(root);
    assert.equal(saved.attempts, undefined);
    assert.equal(saved.status, "pending");
  });
});

test("reconcile keeps workspace first-task naming while skipping session naming without a turn id", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "pending", at: "2026-11-24T00:00:00.000Z" } },
        agents: { a1: { status: "pending", at: "2026-11-24T00:00:00.000Z" } },
      },
    });
    state.workspace.title = FIRST_PROMPT;
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["排查工作区连接方式", "会话不该被提前命名"];

    await engine.reconcile(paseo);
    assert.equal(state.workspace.title, "排查工作区连接方式", "workspace first-task naming is preserved");
    assert.equal(state.modelPrompts.length, 1, "only the workspace model was called");
    assert.deepEqual(state.renames, [], "a reconcile scan has no real turn id and must not name the session");
    assert.equal((await agentState(root)).attempts, undefined);
    const saved = JSON.parse(await fs.readFile(stateFile(root), "utf8"));
    assert.equal(saved.workspaces.w1.status, "done");
  });
});

test("a completed event arriving during reconcile is not dropped and names the session once", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "pending", at: "2026-11-24T00:00:00.000Z" } },
        agents: { a1: { status: "pending", at: "2026-11-24T00:00:00.000Z" } },
      },
    });
    state.workspace.title = FIRST_PROMPT;
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["排查工作区连接方式", "排查 Codex 长连接"];

    // Hold the workspace naming model call so reconcile still holds its agent
    // claim when the real completed-turn event arrives.
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const originalCreate = paseo.workspaces.create;
    let modelCalls = 0;
    paseo.workspaces.create = async (...args) => {
      modelCalls += 1;
      if (modelCalls === 1) {
        entered.resolve();
        await release.promise;
      }
      return originalCreate(...args);
    };

    const scan = engine.reconcile(paseo);
    await entered.promise;
    const completed = engine.onTurnAfter("a1", "t1", paseo, true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    release.resolve();
    await Promise.all([scan, completed]);

    assert.equal(state.workspace.title, "排查工作区连接方式");
    assert.deepEqual(state.renames, [{ agentId: "a1", title: "排查 Codex 长连接" }]);
    const saved = await agentState(root);
    assert.equal(saved.status, "done");
    assert.equal(saved.attempts, 1);
    assert.equal(saved.lastTurnId, "t1", "the real completion is processed with its turn id");
    assert.equal(state.modelPrompts.length, 2, "one workspace call and one session call, no duplicate");

    // A duplicate completed event for the same turn adds no call and no attempt.
    await engine.onTurnAfter("a1", "t1", paseo, true);
    assert.equal(state.modelPrompts.length, 2);
    assert.equal(state.renames.length, 1);
    assert.equal((await agentState(root)).attempts, 1);
  });
});

test("disposing while a settings read is blocked stops the old engine before any model call or save", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo, settings, makeEngine } = await harness(root);
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["新引擎会话标题", "旧引擎不该调用"];

    const realRead = settings.read;
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    settings.read = async () => {
      entered.resolve();
      await release.promise;
      return realRead();
    };

    const pending = engine.onTurnAfter("a1", "t1", paseo, true);
    await entered.promise;
    await engine.dispose();

    // Immediate reopen: restore normal settings and let the fresh engine name.
    settings.read = realRead;
    const revived = makeEngine();
    await revived.onTurnAfter("a1", "t1", paseo, true);
    assert.deepEqual(state.renames, [{ agentId: "a1", title: "新引擎会话标题" }]);

    // Release the old settings read: the disposed instance must stop there.
    release.resolve();
    await pending;
    assert.equal(state.modelPrompts.length, 1, "the old engine calls no model after dispose");
    assert.equal(state.renames.length, 1, "and writes no second title");
    const saved = await agentState(root);
    assert.equal(saved.status, "done");
    assert.equal(saved.title, "新引擎会话标题");
    assert.equal(saved.attempts, 1);
  });
});

test("disposing while the workspace model call is blocked leaves the recovered fresh state intact", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo, makeEngine } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "pending", at: "2026-11-24T00:00:00.000Z" } },
        agents: { a1: { status: "done", title: "已命名会话", workspaceId: "w1", at: "2026-11-24T00:00:00.000Z" } },
      },
    });
    state.agent.title = "已命名会话";
    state.workspace.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["新工作区标题", "旧工作区标题"];

    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const originalCreate = paseo.workspaces.create;
    let modelCalls = 0;
    paseo.workspaces.create = async (...args) => {
      const handle = await originalCreate(...args);
      return {
        ...handle,
        agents: {
          create: async (...inner) => {
            const agent = await handle.agents.create(...inner);
            return {
              ...agent,
              run: async (...runArgs) => {
                modelCalls += 1;
                if (modelCalls === 1) {
                  entered.resolve();
                  await release.promise;
                }
                return agent.run(...runArgs);
              },
            };
          },
        },
      };
    };

    const pending = engine.onTurnAfter("a1", "t1", paseo, true);
    await entered.promise;
    const oldSaved = JSON.parse(await fs.readFile(stateFile(root), "utf8")).workspaces.w1;
    assert.equal(oldSaved.status, "generating", "the old engine is mid-generation");
    await engine.dispose();

    const revived = makeEngine();
    await revived.onTurnAfter("a1", "t1", paseo, true);
    assert.equal(state.workspace.title, "新工作区标题", "the fresh engine recovers the generating workspace and names it");

    release.resolve();
    await pending;
    assert.equal(state.modelPrompts.length, 2, "the old model call resolved, the fresh one was the only new call");
    assert.equal(state.workspace.title, "新工作区标题", "the old engine writes no late title");
    const saved = JSON.parse(await fs.readFile(stateFile(root), "utf8")).workspaces.w1;
    assert.equal(saved.status, "done");
    assert.equal(saved.title, "新工作区标题");
  });
});

test("disposing while post-rename verification is blocked never overwrites the fresh engine state", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo, makeEngine } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "done", title: "已命名的工作区", at: "2026-11-24T00:00:00.000Z" } },
        agents: { a1: { status: "pending", at: "2026-11-24T00:00:00.000Z", workspaceId: "w1" } },
      },
    });
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["旧引擎的标题", "新引擎标题"];

    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let renamed = false;
    let verificationBlocked = false;
    state.onRename = () => { renamed = true; };
    const originalRef = paseo.agents.ref;
    paseo.agents.ref = (id) => {
      const handle = originalRef(id);
      return {
        ...handle,
        refresh: async () => {
          if (renamed && !verificationBlocked) {
            verificationBlocked = true;
            entered.resolve();
            await release.promise;
          }
          return handle.refresh();
        },
      };
    };

    const pending = engine.onTurnAfter("a1", "t1", paseo, true);
    await entered.promise;
    assert.equal(state.agent.title, "旧引擎的标题");
    await engine.dispose();

    const revived = makeEngine();
    await revived.onTurnAfter("a1", "t1", paseo, true);
    const afterRevive = await agentState(root);
    assert.equal(afterRevive.status, "skipped", "the fresh engine sees the renamed live title");
    assert.equal(state.renames.length, 1, "the fresh engine does not rename again");

    release.resolve();
    await pending;
    assert.equal(state.renames.length, 1, "the old engine does not append a rename");
    assert.equal(state.modelPrompts.length, 1, "the old engine does not append a model call");
    const saved = await agentState(root);
    assert.equal(saved.status, "skipped", "the old done snapshot never overwrites the fresh state");
    assert.equal(saved.title, undefined);
    assert.equal(state.agent.title, "旧引擎的标题");
  });
});

test("a workspace left generating by a disposed engine is recoverable immediately after reopen", async () => {
  await withSandbox(async (root) => {
    const recent = new Date().toISOString();
    const { engine, state, paseo } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "generating", at: recent, previousTitle: FIRST_PROMPT } },
        agents: { a1: { status: "pending", at: recent, workspaceId: "w1" } },
      },
    });
    state.agent.title = FIRST_PROMPT;
    state.workspace.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["恢复后的工作区标题"];

    await engine.reconcile(paseo);
    assert.equal(state.workspace.title, "恢复后的工作区标题");
    const saved = JSON.parse(await fs.readFile(stateFile(root), "utf8")).workspaces.w1;
    assert.equal(saved.status, "done");
    assert.equal(saved.title, "恢复后的工作区标题");
  });
});

test("a disposed engine exception never saves an error snapshot over the fresh state", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo, makeEngine } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "done", title: "已命名的工作区", at: "2026-11-24T00:00:00.000Z" } },
        agents: { a1: { status: "pending", at: "2026-11-24T00:00:00.000Z", workspaceId: "w1" } },
      },
    });
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["新引擎标题"];

    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let blockedRefresh = false;
    const originalRef = paseo.agents.ref;
    paseo.agents.ref = (id) => {
      const handle = originalRef(id);
      return {
        ...handle,
        refresh: async () => {
          if (!blockedRefresh) {
            blockedRefresh = true;
            entered.resolve();
            await release.promise;
            throw new Error("synthetic refresh failure");
          }
          return handle.refresh();
        },
      };
    };

    const pending = engine.onTurnAfter("a1", "t1", paseo, true);
    await entered.promise;
    await engine.dispose();

    paseo.agents.ref = originalRef;
    const revived = makeEngine();
    await revived.onTurnAfter("a1", "t1", paseo, true);
    assert.deepEqual(state.renames, [{ agentId: "a1", title: "新引擎标题" }]);

    release.resolve();
    await pending;
    const saved = await agentState(root);
    assert.equal(saved.status, "done");
    assert.equal(saved.title, "新引擎标题");
  });
});


test("a state snapshot queued by an old engine is dropped instead of overwriting fresh state", async () => {
  await withSandbox(async (root) => {
    const { saveState } = await import("../../server/titles/state.ts");
    const file = stateFile(root);
    const oldSnapshot = {
      version: 1,
      initialized: true,
      installedAt: "2026-11-20T00:00:00.000Z",
      projects: {},
      workspaces: { w1: { status: "generating", at: "2026-11-24T00:00:00.000Z" } },
      agents: {},
    };
    const freshSnapshot = {
      ...oldSnapshot,
      workspaces: { w1: { status: "done", at: "2026-11-24T00:00:01.000Z", title: "新引擎结果" } },
    };

    // A snapshot queued while the engine was alive, then disposed before the
    // write starts, must not create or replace the state file.
    let active = false;
    await saveState(oldSnapshot, () => active);
    await assert.rejects(fs.readFile(file), { code: "ENOENT" });

    // Now block the old snapshot after its temp file is written and dispose
    // the engine; the temp file must be removed and the fresh state kept.
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const realWriteFile = fs.writeFile.bind(fs);
    let blocked = false;
    fs.writeFile = async (path, data, ...rest) => {
      if (!blocked) {
        blocked = true;
        entered.resolve();
        await release.promise;
      }
      return realWriteFile(path, data, ...rest);
    };
    active = true;
    let oldSave;
    try {
      oldSave = saveState(oldSnapshot, () => active);
      await entered.promise;
      active = false;
    } finally {
      fs.writeFile = realWriteFile;
    }
    release.resolve();
    await oldSave;
    // The dropped old snapshot must not have created or replaced state.json,
    // and no temp file may be left behind. Only the fresh snapshot writes next.
    await assert.rejects(fs.readFile(file), { code: "ENOENT" });
    await saveState(freshSnapshot);

    const saved = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(saved.workspaces.w1.status, "done", "the queued old snapshot never replaced fresh state");
    assert.equal(saved.workspaces.w1.title, "新引擎结果");
    const leftovers = (await fs.readdir(join(file, ".."))).filter((name) => name.endsWith(".tmp"));
    assert.deepEqual(leftovers, [], "the dropped temp snapshot is removed");
  });
});


test("disposing while the old engine's first state save is queued never reaches the model or overwrites the reopened result", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo, makeEngine } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "done", title: "已命名的工作区", at: "2026-11-24T00:00:00.000Z" } },
        agents: { a1: { status: "pending", at: "2026-11-24T00:00:00.000Z", workspaceId: "w1" } },
      },
    });
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["新引擎标题", "不该提前调用"];

    // Block the old engine's attempt-bookkeeping save (the first writeFile).
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const realWriteFile = fs.writeFile.bind(fs);
    let blocked = false;
    fs.writeFile = async (path, data, ...rest) => {
      if (!blocked) {
        blocked = true;
        entered.resolve();
        await release.promise;
      }
      return realWriteFile(path, data, ...rest);
    };
    let pending;
    try {
      pending = engine.onTurnAfter("a1", "t1", paseo, true);
      await entered.promise;
      await engine.dispose();
    } finally {
      fs.writeFile = realWriteFile;
    }

    release.resolve();
    await pending;
    assert.equal(state.modelPrompts.length, 0, "the disposed engine's queued save never reaches the model");
    // The dropped save never wrote its attempts snapshot: the seeded state is
    // still intact when the fresh engine reopens.
    const beforeRevive = JSON.parse(await fs.readFile(stateFile(root), "utf8"));
    assert.equal(beforeRevive.agents.a1.attempts, undefined, "the dropped save wrote nothing");
    assert.equal(beforeRevive.agents.a1.status, "pending");

    // Immediate reopen: the fresh engine names from its own state snapshot.
    const revived = makeEngine();
    await revived.onTurnAfter("a1", "t1", paseo, true);
    assert.deepEqual(state.renames, [{ agentId: "a1", title: "新引擎标题" }]);
    assert.equal(state.modelPrompts.length, 1, "only the fresh engine ran the model");
    const saved = await agentState(root);
    assert.equal(saved.status, "done");
    assert.equal(saved.title, "新引擎标题");
    const leftovers = (await fs.readdir(join(stateFile(root), ".."))).filter((name) => name.endsWith(".tmp"));
    assert.deepEqual(leftovers, [], "no dropped temp snapshot remains");
  });
});

test("disposing while helper workspace creation is blocked prevents the released request from calling the model", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo, makeEngine } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "done", title: "已命名的工作区", at: "2026-11-24T00:00:00.000Z" } },
        agents: { a1: { status: "pending", at: "2026-11-24T00:00:00.000Z", workspaceId: "w1" } },
      },
    });
    state.agent.title = FIRST_PROMPT;
    state.turns = [
      { id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" },
      { id: "t2", question: "继续", answer: "继续核对连接细节。" },
    ];
    state.modelAnswers = ["新引擎会话标题", "旧请求不该调用"];

    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const originalCreate = paseo.workspaces.create;
    let createCalls = 0;
    let archived = 0;
    paseo.workspaces.create = async (...args) => {
      createCalls += 1;
      entered.resolve();
      await release.promise;
      const handle = await originalCreate(...args);
      return {
        ...handle,
        archive: async () => {
          archived += 1;
          return handle.archive();
        },
      };
    };

    const pending = engine.onTurnAfter("a1", "t1", paseo, true);
    await entered.promise;
    await engine.dispose();

    // Immediate reopen while the old helper creation is still blocked.
    paseo.workspaces.create = originalCreate;
    const revived = makeEngine();
    await revived.onTurnAfter("a1", "t2", paseo, true);
    assert.deepEqual(state.renames, [{ agentId: "a1", title: "新引擎会话标题" }]);
    assert.equal(state.modelPrompts.length, 1, "only the fresh engine ran the model");

    release.resolve();
    await pending;
    assert.equal(createCalls, 1, "the old request created at most the workspace it had already started");
    assert.equal(state.modelPrompts.length, 1, "the disposed helper never turned model calls 0 into 1");
    assert.equal(archived, 1, "a helper workspace created before the stop is still archived");
    assert.equal(state.renames.length, 1, "the old engine never writes a late title");
  });
});


test("a CLI project query that outlives dispose never creates a bootstrap workspace", async () => {
  await withSandbox(async (root) => {
    const binDir = join(root, "bin");
    await fs.mkdir(binDir, { recursive: true, mode: 0o700 });
    const log = join(root, "paseo-cli.log");
    const releaseFile = join(root, "release-cli");
    const script = join(binDir, "paseo");
    await fs.writeFile(script, `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(log)}
case "$*" in
  *"project ls"*)
    while [ ! -f ${JSON.stringify(releaseFile)} ]; do sleep 0.01; done
    printf '[{"projectId":"p1","name":"P","path":"/synthetic/project"}]\\n'
    exit 0
    ;;
esac
printf '{}\\n'
`, { mode: 0o755 });
    const previousPath = process.env.PATH;
    process.env.PATH = `${binDir}:${previousPath ?? ""}`;
    await writeFullState(root, { workspaces: {}, agents: {} });
    try {
      const { ChineseTitlesEngine } = await import("../../server/titles/engine.ts");
      const settings = {
        read: async () => ({ status: "ready", values: settingsSchema.parse({ autoNameProjects: true, autoNameSessions: false }) }),
      };
      const engine = new ChineseTitlesEngine(settings, { renameAgent: async () => ({ ok: false, failure: "unused" }) });
      liveEngines.push(engine);
      await engine.ready;
      const settingsValues = (await settings.read()).values;
      const pending = engine.bootstrapFromCliOnce(settingsValues);
      // Wait until the blocking project query is running.
      for (let attempt = 0; attempt < 200; attempt += 1) {
        if (await fs.readFile(log, "utf8").catch(() => "")) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await engine.dispose();
      await fs.writeFile(releaseFile, "go", { mode: 0o600 });
      await pending;
      const calls = (await fs.readFile(log, "utf8")).trim().split("\n").filter(Boolean);
      assert.equal(calls.length, 1, "the disposed engine sends no workspace-create CLI call");
      assert.ok(calls[0].includes("project ls"), calls[0]);
      assert.equal(calls.some((line) => line.includes("workspace create")), false);
      const bootstrapDir = join(root, ".paseo", "plugin-data", "paseo-chinese-titles", "daemons",
        createHash("sha256").update(join(root, "paseo-home")).digest("hex").slice(0, 32), "helper", "bootstrap");
      await assert.rejects(fs.stat(bootstrapDir), { code: "ENOENT" });
    } finally {
      process.env.PATH = previousPath;
    }
  });
});


test("disposing while the provider snapshot is blocked issues no config or model-list read", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo, makeEngine } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "done", title: "已命名的工作区", at: "2026-11-24T00:00:00.000Z" } },
        agents: { a1: { status: "pending", at: "2026-11-24T00:00:00.000Z", workspaceId: "w1" } },
      },
    });
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["不该调用的标题"];

    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let configReads = 0;
    let modelLists = 0;
    const originalSnapshot = paseo.providers.snapshot;
    const originalConfigGet = paseo.config.get;
    const originalListModels = paseo.providers.listModels;
    paseo.providers.snapshot = async (...args) => {
      entered.resolve();
      await release.promise;
      return originalSnapshot(...args);
    };
    paseo.config.get = async (...args) => {
      configReads += 1;
      return originalConfigGet(...args);
    };
    paseo.providers.listModels = async (...args) => {
      modelLists += 1;
      return originalListModels(...args);
    };

    const pending = engine.onTurnAfter("a1", "t1", paseo, true);
    await entered.promise;
    await engine.dispose();
    const revived = makeEngine();
    await revived.ready;
    release.resolve();
    await pending;

    assert.equal(configReads, 0, "the released snapshot never issues the config read");
    assert.equal(modelLists, 0, "the released snapshot never issues a model-list read");
    assert.equal(state.modelPrompts.length, 0, "the disposed engine calls no model");
    assert.deepEqual(state.renames, [], "the disposed engine writes no title");
  });
});

test("disposing while reconcile projects are blocked issues no workspace or agent list", async () => {
  await withSandbox(async (root) => {
    const { engine, paseo, makeEngine } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "done", title: "已命名的工作区", at: "2026-11-24T00:00:00.000Z" } },
        agents: { a1: { status: "done", title: "已命名", at: "2026-11-24T00:00:00.000Z", workspaceId: "w1" } },
      },
    });

    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let workspaceLists = 0;
    let agentLists = 0;
    const originalProjects = paseo.projects.list;
    const originalWorkspaces = paseo.workspaces.list;
    const originalAgents = paseo.agents.list;
    paseo.projects.list = async (...args) => {
      entered.resolve();
      await release.promise;
      return originalProjects(...args);
    };
    paseo.workspaces.list = async (...args) => {
      workspaceLists += 1;
      return originalWorkspaces(...args);
    };
    paseo.agents.list = async (...args) => {
      agentLists += 1;
      return originalAgents(...args);
    };

    const pending = engine.reconcile(paseo);
    await entered.promise;
    await engine.dispose();
    const revived = makeEngine();
    await revived.ready;
    release.resolve();
    const summary = await pending;

    assert.equal(summary.ok, false);
    assert.equal(workspaceLists, 0, "the released project list never issues the workspace list");
    assert.equal(agentLists, 0, "the released project list never issues the agent list");
  });
});

test("disposing while the first naming-material read is blocked issues no tail read", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo, makeEngine } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "done", title: "已命名的工作区", at: "2026-11-24T00:00:00.000Z" } },
        agents: { a1: { status: "pending", at: "2026-11-24T00:00:00.000Z", workspaceId: "w1" } },
      },
    });
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: null }];
    state.modelAnswers = ["不该调用的标题"];

    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let refetches = 0;
    let tailRefetches = 0;
    const originalRef = paseo.agents.ref;
    paseo.agents.ref = (id) => {
      const handle = originalRef(id);
      return {
        ...handle,
        timeline: {
          refetch: async (options = {}) => {
            refetches += 1;
            if (options.direction === "tail") tailRefetches += 1;
            // The first read is readFirstPrompt; the second is the naming
            // material's forward first page, which must not be followed by a
            // tail read after the engine is disposed.
            if (refetches === 2) {
              entered.resolve();
              await release.promise;
            }
            return handle.timeline.refetch(options);
          },
        },
      };
    };

    const pending = engine.onTurnAfter("a1", "t1", paseo, true);
    await entered.promise;
    await engine.dispose();
    const revived = makeEngine();
    await revived.ready;
    release.resolve();
    await pending;

    assert.equal(refetches, 2, "the blocked naming read is never followed by another read");
    assert.equal(tailRefetches, 0, "no tail read is issued after dispose");
    assert.equal(state.modelPrompts.length, 0, "the disposed engine calls no model");
    assert.deepEqual(state.renames, [], "the disposed engine writes no title");
  });
});


/** Adds later sessions in the same workspace; the first keeps the original fixture shape. */
function addLaterResetSession(paseo, state, laterAgent, laterTimeline, extraSessions = []) {
  const sessions = [{ agent: laterAgent, timeline: laterTimeline }, ...extraSessions];
  const originalRef = paseo.agents.ref;
  paseo.agents.list = async () => ({
    entries: [{ agent: { ...state.agent } }, ...sessions.map(({ agent }) => ({ agent }))],
    pageInfo: { hasMore: false },
  });
  paseo.agents.ref = (id) => {
    const session = sessions.find((entry) => entry.agent.id === id);
    if (!session) return originalRef(id);
    return {
      refresh: async () => ({ agent: { ...session.agent } }),
      timeline: session.timeline,
    };
  };
}

function laterSessionAgent(id = "a2", lastUserMessageAt = "2026-11-24T00:01:00.000Z") {
  return {
    id,
    workspaceId: "w1",
    title: "后续会话",
    background: false,
    cwd: "/synthetic/workspace",
    labels: {},
    metadata: {},
    archivedAt: null,
    lastUserMessageAt,
    createdAt: lastUserMessageAt,
    updatedAt: lastUserMessageAt,
  };
}

function resetTimeline({ question = "新会话首条", at = "2026-11-24T00:01:00.000Z", reset = true, fail = false } = {}) {
  return {
    refetch: async () => {
      if (fail) throw new Error("synthetic timeline failure");
      return {
        direction: "after",
        projection: "projected",
        hasOlder: false,
        hasNewer: false,
        startCursor: { epoch: "e1", seq: 1 },
        endCursor: { epoch: "e1", seq: 1 },
        entries: [{
          provider: "codex",
          item: { type: "user_message", text: question, turnId: "t2" },
          turnId: "t2",
          timestamp: at,
          seqStart: 1,
          seqEnd: 1,
          sourceSeqRanges: [],
          collapsed: [],
        }],
        reset,
        staleCursor: reset,
        gap: false,
        error: null,
      };
    },
  };
}

test("a later session with a reset timeline never blocks onTurnBefore workspace naming", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "pending", at: "2026-11-24T00:00:00.000Z" } },
        agents: {
          a1: { status: "pending", at: "2026-11-24T00:00:00.000Z" },
          a2: { status: "skipped", at: "2026-11-24T00:01:00.000Z" },
        },
      },
    });
    state.workspace.title = FIRST_PROMPT;
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["排查工作区连接方式"];
    addLaterResetSession(paseo, state, laterSessionAgent(), resetTimeline());

    await engine.onTurnBefore("a1", "t1", paseo);

    assert.equal(state.modelPrompts.length, 1, "the normal first task still runs the workspace model once");
    assert.equal(state.workspace.title, "排查工作区连接方式");
    assert.deepEqual(state.workspaceWrites, ["排查工作区连接方式"]);
    const saved = JSON.parse(await fs.readFile(stateFile(root), "utf8"));
    assert.equal(saved.workspaces.w1.status, "done");
  });
});

test("a later session with a reset timeline never blocks reconcile workspace naming", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "pending", at: "2026-11-24T00:00:00.000Z" } },
        agents: {
          a1: { status: "pending", at: "2026-11-24T00:00:00.000Z" },
          a2: { status: "skipped", at: "2026-11-24T00:01:00.000Z" },
        },
      },
    });
    state.workspace.title = FIRST_PROMPT;
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["排查工作区连接方式"];
    addLaterResetSession(paseo, state, laterSessionAgent(), resetTimeline());

    const summary = await engine.reconcile(paseo);

    assert.equal(summary.ok, true);
    assert.equal(state.modelPrompts.length, 1, "reconcile still runs the workspace model once");
    assert.equal(state.workspace.title, "排查工作区连接方式");
    assert.deepEqual(state.workspaceWrites, ["排查工作区连接方式"]);
    const saved = JSON.parse(await fs.readFile(stateFile(root), "utf8"));
    assert.equal(saved.workspaces.w1.status, "done");
  });
});

test("disposing while a later session's first prompt is blocked stops further reads", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo, makeEngine } = await harness(root, {
      seedState: {
        workspaces: { w1: { status: "pending", at: "2026-11-24T00:00:00.000Z" } },
        agents: {
          a1: { status: "pending", at: "2026-11-24T00:00:00.000Z" },
          a2: { status: "skipped", at: "2026-11-24T00:01:00.000Z" },
        },
      },
    });
    state.workspace.title = FIRST_PROMPT;
    state.agent.title = FIRST_PROMPT;
    state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
    state.modelAnswers = ["不该调用的标题"];

    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let laterReads = 0;
    const blocking = resetTimeline();
    const blockingTimeline = {
      refetch: async () => {
        laterReads += 1;
        entered.resolve();
        await release.promise;
        return blocking.refetch();
      },
    };
    addLaterResetSession(paseo, state, laterSessionAgent(), blockingTimeline);

    const pending = engine.onTurnBefore("a1", "t1", paseo);
    await entered.promise;
    await engine.dispose();
    const revived = makeEngine();
    await revived.ready;
    release.resolve();
    await pending;

    assert.equal(laterReads, 1, "the disposed engine reads no further timeline page");
    assert.equal(state.modelPrompts.length, 0, "the disposed engine calls no model");
    assert.deepEqual(state.workspaceWrites, [], "the disposed engine writes no title");
    const saved = JSON.parse(await fs.readFile(stateFile(root), "utf8"));
    assert.equal(saved.workspaces.w1.status, "pending");
  });
});

test("directory lists read every page without widening the workspace filter", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);
    const workspaceCalls = [];
    const agentCalls = [];
    const workspacePages = [
      { entries: Array.from({ length: 200 }, (_, i) => ({ ...state.workspace, id: `w${i}` })), pageInfo: { hasMore: true, nextCursor: "wc1" } },
      { entries: [{ ...state.workspace, id: "w200" }], pageInfo: { hasMore: false, nextCursor: null } },
    ];
    const agentPages = [
      { entries: Array.from({ length: 200 }, (_, i) => ({ agent: { ...state.agent, id: `a${i}` } })), pageInfo: { hasMore: true, nextCursor: "ac1" } },
      { entries: [{ agent: { ...state.agent, id: "a200" } }], pageInfo: { hasMore: false, nextCursor: null } },
    ];
    paseo.workspaces.list = async (options) => {
      workspaceCalls.push(options);
      return workspacePages[workspaceCalls.length - 1];
    };
    paseo.agents.list = async (options) => {
      agentCalls.push(options);
      return agentPages[agentCalls.length - 1];
    };

    const workspaces = await engine.listWorkspaces(paseo);
    const agents = await engine.listAgents(paseo);

    assert.equal(workspaces.length, 201);
    assert.equal(workspaces.at(-1).id, "w200");
    assert.equal(agents.length, 201);
    assert.equal(agents.at(-1).id, "a200");
    assert.deepEqual(workspaceCalls, [
      { page: { limit: 200 } },
      { page: { limit: 200, cursor: "wc1" } },
    ]);
    assert.equal("includeBackground" in workspaceCalls[0], false, "workspace query keeps its original filter");
    assert.deepEqual(agentCalls, [
      { includeBackground: true, page: { limit: 200 } },
      { includeBackground: true, page: { limit: 200, cursor: "ac1" } },
    ]);
  });
});

test("legacy single-page directory lists without pageInfo stay compatible", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);
    paseo.workspaces.list = async () => ({ entries: [{ ...state.workspace }] });
    paseo.agents.list = async () => ({ entries: [{ agent: { ...state.agent } }] });

    assert.equal((await engine.listWorkspaces(paseo)).length, 1);
    assert.equal((await engine.listAgents(paseo)).length, 1);
  });
});

test("incomplete or repeated directory pagination fails instead of returning a partial baseline", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);

    paseo.workspaces.list = async () => ({
      entries: [{ ...state.workspace }],
      pageInfo: { hasMore: true, nextCursor: null },
    });
    await assert.rejects(engine.listWorkspaces(paseo), /without a next cursor/);

    let workspaceCall = 0;
    paseo.workspaces.list = async () => {
      workspaceCall += 1;
      return {
        entries: [{ ...state.workspace, id: `w${workspaceCall}` }],
        pageInfo: { hasMore: true, nextCursor: "same" },
      };
    };
    await assert.rejects(engine.listWorkspaces(paseo), /repeated a cursor/);

    paseo.agents.list = async () => ({
      entries: [{ agent: { ...state.agent } }],
      pageInfo: { hasMore: true, nextCursor: "" },
    });
    await assert.rejects(engine.listAgents(paseo), /without a next cursor/);

    let agentCall = 0;
    paseo.agents.list = async () => {
      agentCall += 1;
      return {
        entries: [{ agent: { ...state.agent, id: `a${agentCall}` } }],
        pageInfo: { hasMore: true, nextCursor: "same" },
      };
    };
    await assert.rejects(engine.listAgents(paseo), /repeated a cursor/);
  });
});

test("directory pagination still has more after 50 pages is an error", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);
    let workspaceCalls = 0;
    let agentCalls = 0;
    paseo.workspaces.list = async () => {
      workspaceCalls += 1;
      return {
        entries: [{ ...state.workspace, id: `w${workspaceCalls}` }],
        pageInfo: { hasMore: true, nextCursor: `wc${workspaceCalls}` },
      };
    };
    paseo.agents.list = async () => {
      agentCalls += 1;
      return {
        entries: [{ agent: { ...state.agent, id: `a${agentCalls}` } }],
        pageInfo: { hasMore: true, nextCursor: `ac${agentCalls}` },
      };
    };

    await assert.rejects(engine.listWorkspaces(paseo), /within 50 pages/);
    await assert.rejects(engine.listAgents(paseo), /within 50 pages/);
    assert.equal(workspaceCalls, 50);
    assert.equal(agentCalls, 50);
  });
});

test("failed pagination does not mark the baseline; a later complete read does", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);
    let broken = true;
    paseo.workspaces.list = async () => broken
      ? {
        entries: [{ ...state.workspace }],
        pageInfo: { hasMore: true, nextCursor: null },
      }
      : {
        entries: [{ ...state.workspace }],
        pageInfo: { hasMore: false, nextCursor: null },
      };

    const failed = await engine.reconcile(paseo);
    assert.equal(failed.ok, false);
    await assert.rejects(fs.readFile(stateFile(root), "utf8"), /ENOENT/);

    broken = false;
    const retried = await engine.reconcile(paseo);
    assert.equal(retried.ok, true);
    const saved = JSON.parse(await fs.readFile(stateFile(root), "utf8"));
    assert.equal(saved.initialized, true);
    assert.equal(saved.workspaces.w1.status, "legacy");
  });
});

test("disposed directory pagination issues no further page read", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo, makeEngine } = await harness(root);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let workspaceCalls = 0;
    let agentCalls = 0;
    paseo.workspaces.list = async () => {
      workspaceCalls += 1;
      entered.resolve();
      await release.promise;
      return {
        entries: [{ ...state.workspace }],
        pageInfo: { hasMore: true, nextCursor: "wc1" },
      };
    };
    const workspaces = engine.listWorkspaces(paseo);
    await entered.promise;
    await engine.dispose();
    release.resolve();
    assert.deepEqual(await workspaces, []);
    assert.equal(workspaceCalls, 1, "a disposed engine never requests the second workspace page");

    const second = makeEngine();
    await second.ready;
    const agentEntered = Promise.withResolvers();
    const agentRelease = Promise.withResolvers();
    paseo.agents.list = async () => {
      agentCalls += 1;
      agentEntered.resolve();
      await agentRelease.promise;
      return {
        entries: [{ agent: { ...state.agent } }],
        pageInfo: { hasMore: true, nextCursor: "ac1" },
      };
    };
    const pendingAgents = second.listAgents(paseo);
    await agentEntered.promise;
    await second.dispose();
    agentRelease.resolve();
    assert.deepEqual(await pendingAgents, []);
    assert.equal(agentCalls, 1, "a disposed engine never requests another agent page");
  });
});

test("session selection reads all agent pages", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await harness(root);
    const calls = [];
    paseo.agents.list = async (options) => {
      calls.push(options);
      if (calls.length === 1) {
        return {
          entries: [{ agent: { ...state.agent, id: "a1", title: "第一页" } }],
          pageInfo: { hasMore: true, nextCursor: "ac1" },
        };
      }
      return {
        entries: [{ agent: { ...state.agent, id: "a2", title: "第二页" } }],
        pageInfo: { hasMore: false, nextCursor: null },
      };
    };

    const sessions = await engine.listWorkspaceSessions("w1", paseo);
    assert.deepEqual(sessions.map((session) => session.id).sort(), ["a1", "a2"]);
    assert.deepEqual(calls, [
      { includeBackground: true, page: { limit: 200 } },
      { includeBackground: true, page: { limit: 200, cursor: "ac1" } },
    ]);
  });
});


const CURRENT_PROMPT = { text: FIRST_PROMPT, turnId: "t1", at: "2026-11-24T00:00:00.000Z" };

async function pendingHarness(root) {
  const result = await harness(root, {
    seedState: { workspaces: { w1: { status: "pending", at: "2026-11-24T00:00:00.000Z" } } },
  });
  const { state } = result;
  state.workspace.title = FIRST_PROMPT;
  state.agent.title = FIRST_PROMPT;
  state.turns = [{ id: "t1", question: FIRST_PROMPT, answer: "Codex 客户端与 daemon 之间保持 WebSocket 长连接。" }];
  state.modelAnswers = ["排查工作区连接方式"];
  return result;
}

function readableTimeline(question, at) {
  return resetTimeline({ reset: false, question, at });
}

test("a rejected candidate timeline is skipped and the earliest remaining task names the workspace", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await pendingHarness(root);
    state.workspace.title = "最早的真实首任务";
    state.modelAnswers = ["最早的真实首任务"];
    addLaterResetSession(paseo, state,
      laterSessionAgent("a2", "2026-11-24T00:02:00.000Z"), resetTimeline({ fail: true }),
      [{ agent: laterSessionAgent("a3", "2026-11-23T23:59:00.000Z"), timeline: readableTimeline("最早的真实首任务", "2026-11-23T23:59:00.000Z") }]);

    await engine.onTurnBefore("a1", "t1", paseo);

    assert.equal(state.modelPrompts.length, 1, "workspace naming runs after a candidate read rejects");
    assert.deepEqual(state.workspaceWrites, ["工作区 · 最早的真实首任务"], "the earliest readable candidate won");
  });
});

test("normal candidate reads keep ordering and a list failure is not swallowed", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await pendingHarness(root);
    state.workspace.title = "最早的真实首任务";
    state.modelAnswers = ["最早的真实首任务"];
    addLaterResetSession(paseo, state,
      laterSessionAgent("a2", "2026-11-24T00:02:00.000Z"), readableTimeline("较晚的真实首任务", "2026-11-24T00:02:00.000Z"),
      [{ agent: laterSessionAgent("a3", "2026-11-23T23:59:00.000Z"), timeline: readableTimeline("最早的真实首任务", "2026-11-23T23:59:00.000Z") }]);

    await engine.onTurnBefore("a1", "t1", paseo);
    assert.deepEqual(state.workspaceWrites, ["工作区 · 最早的真实首任务"]);

    paseo.agents.list = async () => { throw new Error("synthetic list failure"); };
    await assert.rejects(engine.pickWorkspaceFirstTask(paseo, "w1", "a1", CURRENT_PROMPT), /synthetic list failure/);
  });
});

test("when every other candidate read rejects the current session still names and no-candidate stays null", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await pendingHarness(root);
    addLaterResetSession(paseo, state,
      laterSessionAgent("a2", "2026-11-24T00:02:00.000Z"), resetTimeline({ fail: true }),
      [{ agent: laterSessionAgent("a3", "2026-11-24T00:03:00.000Z"), timeline: resetTimeline({ fail: true }) }]);

    await engine.onTurnBefore("a1", "t1", paseo);
    assert.equal(state.modelPrompts.length, 1, "the current session still names the workspace");
    assert.deepEqual(state.workspaceWrites, ["排查工作区连接方式"]);

    paseo.agents.list = async () => ({
      entries: [
        { agent: laterSessionAgent("a2", "2026-11-24T00:02:00.000Z") },
        { agent: laterSessionAgent("a3", "2026-11-24T00:03:00.000Z") },
      ],
      pageInfo: { hasMore: false },
    });
    assert.equal(await engine.pickWorkspaceFirstTask(paseo, "w1", "a1", CURRENT_PROMPT), null);
  });
});

test("disposing during a rejected candidate read stops before the next real candidate", async () => {
  await withSandbox(async (root) => {
    const { engine, state, paseo } = await pendingHarness(root);
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let successorReads = 0;
    const successor = readableTimeline("后继候选", "2026-11-24T00:03:00.000Z");
    addLaterResetSession(paseo, state,
      laterSessionAgent("a2", "2026-11-24T00:02:00.000Z"),
      { refetch: async () => { entered.resolve(); await release.promise; throw new Error("failure after dispose"); } },
      [{ agent: laterSessionAgent("a3", "2026-11-24T00:03:00.000Z"), timeline: { refetch: async (...args) => { successorReads += 1; return successor.refetch(...args); } } }]);

    const pending = engine.pickWorkspaceFirstTask(paseo, "w1", "a1", CURRENT_PROMPT);
    await entered.promise;
    await engine.dispose();
    release.resolve();
    assert.equal(await pending, null);
    assert.equal(successorReads, 0, "the real successor candidate is not read after dispose");
  });
});
