import test from "node:test";
import assert from "node:assert/strict";
import { applyTitlePreview, regenerateWorkspaceTitle } from "../../server/titles/regenerate.ts";
import {
  WORKSPACE_SEED_METADATA_KEY,
  planWorkspaceTitleSeed,
  seededWorkspaceTitle,
} from "../../server/titles/seed.ts";
import { settingsSchema } from "../../shared/titles/settings.ts";

function makeWorkspace(overrides = {}) {
  return {
    id: "w1",
    projectId: "p1",
    projectDisplayName: "项目",
    workspaceDirectory: "/synthetic/workspace",
    name: "synthetic-workspace",
    title: "Extend workspace usage plugin",
    background: false,
    metadata: {},
    archivingAt: null,
    ...overrides,
  };
}

function makeAgent(overrides = {}) {
  return {
    id: "a1",
    workspaceId: "w1",
    title: "Extend workspace usage plugin",
    background: false,
    cwd: "/synthetic/workspace",
    labels: {},
    metadata: {},
    lastUserMessageAt: "2026-11-23T00:00:00.000Z",
    createdAt: "2026-11-23T00:00:00.000Z",
    updatedAt: "2026-11-23T00:00:00.000Z",
    ...overrides,
  };
}

function makeState(workspace = {}) {
  return { workspace: makeWorkspace(workspace), writes: [], sessionWrites: [] };
}

function makePaseo(state) {
  const handle = {
    refresh: async () => ({ ...state.workspace }),
    setTitle: async (title) => {
      state.writes.push(title);
      state.workspace.title = title;
      if (state.onWorkspaceWrite) state.onWorkspaceWrite(title);
      return { title };
    },
  };
  return {
    workspaces: {
      ref: (id) => {
        assert.equal(id, state.workspace.id, "only the requested workspace is touched");
        return handle;
      },
    },
    agents: {
      ref: (id) => ({
        refresh: async () => {
          const agent = state.agents?.find((entry) => entry.id === id);
          return agent ? { agent: { ...agent } } : null;
        },
      }),
    },
  };
}

function optionsFor(paseo, state, overrides = {}) {
  state.agents ??= [makeAgent()];
  return {
    paseo,
    settings: settingsSchema.parse({}),
    workspaceId: state.workspace.id,
    claims: new Set(),
    agentClaims: new Set(),
    listAgents: async () => state.agents,
    readConversation: async () => ({ text: "用户：修复登录问题\n\n助手：已修复。", turns: 1 }),
    generateConversation: async () => ({ title: "修复登录问题" }),
    renameSession: async (agentId, title) => {
      const agent = state.agents.find((entry) => entry.id === agentId);
      if (!agent) return { ok: false, failure: "failed" };
      state.sessionWrites.push(title);
      agent.title = title;
      return { ok: true };
    },
    ...overrides,
  };
}

test("a single eligible session is used without an explicit choice and repeated clicks work", async () => {
  const state = makeState();
  const titles = ["修复登录问题", "登录流程排查"];
  let call = 0;
  const read = [];
  const options = optionsFor(makePaseo(state), state, {
    readConversation: async (agentId) => {
      read.push(agentId);
      return { text: "用户：修复登录问题", turns: 1 };
    },
    generateConversation: async () => ({ title: titles[call++] }),
  });
  assert.deepEqual(await regenerateWorkspaceTitle(options), {
    status: "done", title: "修复登录问题", workspaceUpdated: true, sessionUpdated: false, agentId: "a1",
  });
  assert.deepEqual(await regenerateWorkspaceTitle(options), {
    status: "done", title: "登录流程排查", workspaceUpdated: true, sessionUpdated: false, agentId: "a1",
  });
  assert.deepEqual(state.writes, titles);
  assert.deepEqual(read, ["a1", "a1"]);
});

test("two sessions need an explicit pick; only the chosen session is read", async () => {
  const state = makeState();
  const read = [];
  const agents = [
    makeAgent({ id: "first", lastUserMessageAt: "2026-11-23T00:00:00.000Z" }),
    makeAgent({ id: "second", lastUserMessageAt: "2026-11-23T05:00:00.000Z" }),
  ];
  const options = optionsFor(makePaseo(state), state, {
    listAgents: async () => agents,
    readConversation: async (agentId) => {
      read.push(agentId);
      return { text: `用户：${agentId} 的会话`, turns: 1 };
    },
  });
  assert.deepEqual(await regenerateWorkspaceTitle(options), {
    status: "needs_selection", reason: "choose_session", workspaceUpdated: false, sessionUpdated: false,
  });
  assert.deepEqual(read, []);
  assert.deepEqual(await regenerateWorkspaceTitle({ ...options, agentId: "second" }), {
    status: "done", title: "修复登录问题", workspaceUpdated: true, sessionUpdated: false, agentId: "second",
  });
  assert.deepEqual(read, ["second"]);
  assert.deepEqual(state.writes, ["修复登录问题"]);
});

test("an agent from another workspace or a helper session is rejected, not silently substituted", async () => {
  const state = makeState();
  const read = [];
  const options = optionsFor(makePaseo(state), state, {
    listAgents: async () => [
      makeAgent({ id: "mine" }),
      makeAgent({ id: "other", workspaceId: "w2" }),
      makeAgent({ id: "helper", labels: { "paseo-chinese-titles.helper": "1" } }),
      makeAgent({ id: "sub", labels: { "paseo.parent-agent-id": "mine" } }),
      makeAgent({ id: "hidden", background: true }),
    ],
    readConversation: async (agentId) => {
      read.push(agentId);
      return { text: "用户：内容", turns: 1 };
    },
  });
  for (const agentId of ["other", "helper", "sub", "hidden"]) {
    assert.deepEqual(
      await regenerateWorkspaceTitle({ ...options, agentId }),
      { status: "skipped", reason: "session_not_selectable", workspaceUpdated: false, sessionUpdated: false },
    );
  }
  assert.deepEqual(read, []);
  assert.deepEqual(state.writes, []);
});

test("a failed, invalid or timed-out model answer keeps the existing title", async () => {
  for (const run of [
    async () => ({ title: null, errorCode: "model_failed" }),
    async () => ({ title: null, errorCode: "invalid_title" }),
    async () => ({ title: null, errorCode: "provider_unavailable" }),
    async () => null,
  ]) {
    const state = makeState();
    const options = optionsFor(makePaseo(state), state, { generateConversation: run });
    const result = await regenerateWorkspaceTitle(options);
    assert.equal(result.status, "error");
    assert.deepEqual(state.writes, []);
    assert.equal(state.workspace.title, "Extend workspace usage plugin");
  }
});

test("a conversation read failure is reported, not replaced by a fallback title", async () => {
  const state = makeState();
  let generated = 0;
  const options = optionsFor(makePaseo(state), state, {
    readConversation: async () => null,
    generateConversation: async () => {
      generated += 1;
      return { title: "修复登录问题" };
    },
  });
  assert.deepEqual(await regenerateWorkspaceTitle(options), {
    status: "error", reason: "read_failed", workspaceUpdated: false, sessionUpdated: false, agentId: "a1",
  });
  assert.equal(generated, 0);
  assert.deepEqual(state.writes, []);
});

test("an empty conversation or no eligible session is never written", async () => {
  const state = makeState();
  let generated = 0;
  const empty = optionsFor(makePaseo(state), state, {
    readConversation: async () => ({ text: "   ", turns: 0 }),
    generateConversation: async () => {
      generated += 1;
      return { title: "修复登录问题" };
    },
  });
  assert.deepEqual(await regenerateWorkspaceTitle(empty), {
    status: "skipped", reason: "empty_conversation", workspaceUpdated: false, sessionUpdated: false, agentId: "a1",
  });
  const none = optionsFor(makePaseo(state), state, {
    listAgents: async () => [makeAgent({ background: true })],
    generateConversation: async () => {
      generated += 1;
      return { title: "修复登录问题" };
    },
  });
  assert.deepEqual(await regenerateWorkspaceTitle(none), {
    status: "needs_selection", reason: "no_session", workspaceUpdated: false, sessionUpdated: false,
  });
  assert.equal(generated, 0);
  assert.deepEqual(state.writes, []);
});

test("a manual rename during generation wins and is never overwritten", async () => {
  const state = makeState();
  const options = optionsFor(makePaseo(state), state, {
    generateConversation: async () => {
      state.workspace.title = "手工标题";
      return { title: "修复登录问题" };
    },
  });
  assert.deepEqual(await regenerateWorkspaceTitle(options), {
    status: "skipped", reason: "manual_change", workspaceUpdated: false, sessionUpdated: false, agentId: "a1",
  });
  assert.deepEqual(state.writes, []);
  assert.equal(state.workspace.title, "手工标题");
});

test("a second click while generation runs is busy and can retry afterwards", async () => {
  const state = makeState();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const options = optionsFor(makePaseo(state), state, {
    generateConversation: async () => {
      await gate;
      return { title: "修复登录问题" };
    },
  });
  const first = regenerateWorkspaceTitle(options);
  assert.equal((await regenerateWorkspaceTitle(options)).status, "busy");
  release();
  assert.equal((await first).status, "done");
  assert.deepEqual(state.writes, ["修复登录问题"]);
  assert.equal((await regenerateWorkspaceTitle(options)).status, "done");
});

test("a timed-out RPC never writes afterwards", async () => {
  const state = makeState();
  let release;
  const generation = new Promise((resolve) => { release = resolve; });
  const options = optionsFor(makePaseo(state), state, {
    generateConversation: () => generation,
    deadlineAt: Date.now() + 60,
    generationTimeoutMs: 20,
  });
  assert.equal((await regenerateWorkspaceTitle(options)).reason, "timeout");
  release({ title: "修复登录问题" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(state.writes, []);
});

test("manual generation ignores the automatic baseline and autoNameWorkspaces", async () => {
  const state = makeState();
  const options = optionsFor(makePaseo(state), state, {
    settings: settingsSchema.parse({ autoNameWorkspaces: false, autoNameSessions: false }),
  });
  assert.equal((await regenerateWorkspaceTitle(options)).status, "done");
  assert.deepEqual(state.writes, ["修复登录问题"]);
});

test("background and helper workspaces are skipped", async () => {
  const state = makeState({ background: true });
  assert.deepEqual(
    await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state)),
    { status: "skipped", reason: "excluded", workspaceUpdated: false, sessionUpdated: false },
  );
  assert.deepEqual(state.writes, []);
});

test("workspace creation seed is Chinese, distinct from the prompt title and marked", () => {
  const chinese = planWorkspaceTitleSeed({ prompt: "修复登录问题", maxChars: 28 });
  assert.equal(chinese.title, "工作区 · 修复登录问题");
  assert.notEqual(chinese.title, "修复登录问题");
  assert.equal(chinese.metadata[WORKSPACE_SEED_METADATA_KEY], chinese.title);
  assert.equal(seededWorkspaceTitle(chinese.metadata), chinese.title);

  const english = planWorkspaceTitleSeed({ prompt: "Fix login bug", maxChars: 28 });
  assert.equal(english.title, "修复登录问题");
  assert.ok(english.title.length <= 28);

  assert.equal(planWorkspaceTitleSeed({ title: "手工标题", prompt: "Fix login bug", maxChars: 28 }), null);
  assert.equal(planWorkspaceTitleSeed({ title: "Fix login bug", prompt: "Fix login bug", maxChars: 28 }), null);
  assert.equal(planWorkspaceTitleSeed({ title: "", prompt: "Fix login bug", maxChars: 28 }).title, "修复登录问题");
  assert.equal(planWorkspaceTitleSeed({ prompt: "", maxChars: 28 }), null);
  assert.equal(planWorkspaceTitleSeed({
    prompt: "Fix login bug",
    metadata: { [WORKSPACE_SEED_METADATA_KEY]: "修复登录问题" },
    maxChars: 28,
  }), null);
});

test("an archived workspace after generation is not written", async () => {
  const state = makeState();
  const options = optionsFor(makePaseo(state), state, {
    generateConversation: async () => {
      state.workspace.archivingAt = "2026-11-23T00:00:01.000Z";
      return { title: "修复登录问题" };
    },
  });
  assert.deepEqual(await regenerateWorkspaceTitle(options), {
    status: "skipped", reason: "not_found", workspaceUpdated: false, sessionUpdated: false, agentId: "a1",
  });
  assert.deepEqual(state.writes, []);
});

test("deadline is checked again after the final refresh", async () => {
  const state = makeState();
  let clock = 1_000_000;
  let refreshes = 0;
  const handle = {
    refresh: async () => {
      refreshes += 1;
      if (refreshes === 2) clock += 10_000;
      return { ...state.workspace };
    },
    setTitle: async (title) => {
      state.writes.push(title);
      state.workspace.title = title;
      return { title };
    },
  };
  const options = optionsFor({ workspaces: { ref: () => handle } }, state, {
    now: () => clock,
    deadlineAt: 1_010_000,
  });
  assert.equal((await regenerateWorkspaceTitle(options)).reason, "timeout");
  assert.deepEqual(state.writes, []);
});


const SCOPES = ["both", "workspace", "session"];

test("both writes the workspace and the chosen session from one model call", async () => {
  const state = makeState();
  let calls = 0;
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "both",
    generateConversation: async () => {
      calls += 1;
      return { title: "修复登录问题" };
    },
  }));
  assert.equal(calls, 1, "one model call for two targets");
  assert.deepEqual(result, {
    status: "done",
    title: "修复登录问题",
    workspaceUpdated: true,
    sessionUpdated: true,
    agentId: "a1",
  });
  assert.deepEqual(state.writes, ["修复登录问题"]);
  assert.deepEqual(state.sessionWrites, ["修复登录问题"]);
  assert.equal(state.workspace.title, "修复登录问题");
  assert.equal(state.agents[0].title, "修复登录问题");
});

test("workspace-only mode leaves the session title untouched", async () => {
  const state = makeState();
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, { scope: "workspace" }));
  assert.equal(result.status, "done");
  assert.equal(result.workspaceUpdated, true);
  assert.equal(result.sessionUpdated, false);
  assert.deepEqual(state.writes, ["修复登录问题"]);
  assert.deepEqual(state.sessionWrites, []);
  assert.equal(state.agents[0].title, "Extend workspace usage plugin");
});

test("session-only mode leaves the workspace title and its state untouched", async () => {
  const state = makeState();
  const claims = new Set();
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "session",
    claims,
  }));
  assert.equal(result.status, "done");
  assert.equal(result.workspaceUpdated, false);
  assert.equal(result.sessionUpdated, true);
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.sessionWrites, ["修复登录问题"]);
  assert.equal(state.workspace.title, "Extend workspace usage plugin");
  assert.equal(claims.has("w1"), false, "session-only does not claim or block the workspace");
});

test("omitting scope keeps the previous workspace-only behaviour", async () => {
  const state = makeState();
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state));
  assert.equal(result.status, "done");
  assert.equal(result.workspaceUpdated, true);
  assert.equal(result.sessionUpdated, false);
  assert.deepEqual(state.sessionWrites, []);
});

test("multiple sessions still require an explicit pick in every scope", async () => {
  for (const scope of SCOPES) {
    const state = makeState();
    state.agents = [makeAgent({ id: "first" }), makeAgent({ id: "second" })];
    let calls = 0;
    const options = optionsFor(makePaseo(state), state, {
      scope,
      generateConversation: async () => {
        calls += 1;
        return { title: "修复登录问题" };
      },
    });
    assert.deepEqual(await regenerateWorkspaceTitle(options), { status: "needs_selection", reason: "choose_session", workspaceUpdated: false, sessionUpdated: false });
    const chosen = await regenerateWorkspaceTitle({ ...options, agentId: "second" });
    assert.equal(chosen.status, "done");
    assert.equal(chosen.agentId, "second");
    assert.equal(calls, 1);
    assert.deepEqual(state.writes, scope === "session" ? [] : ["修复登录问题"]);
    assert.deepEqual(state.sessionWrites, scope === "workspace" ? [] : ["修复登录问题"]);
    const first = state.agents.find((agent) => agent.id === "first");
    assert.equal(first.title, "Extend workspace usage plugin", "unselected sessions are never written");
  }
});

test("the single session is preselected without touching other sessions", async () => {
  const state = makeState();
  state.agents = [makeAgent(), makeAgent({ id: "bg", background: true })];
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, { scope: "session" }));
  assert.equal(result.agentId, "a1");
  assert.deepEqual(state.sessionWrites, ["修复登录问题"]);
  assert.equal(state.agents.find((agent) => agent.id === "bg").title, "Extend workspace usage plugin");
});

test("a model failure writes neither target", async () => {
  for (const scope of SCOPES) {
    const state = makeState();
    const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
      scope,
      generateConversation: async () => ({ title: null, errorCode: "invalid_title" }),
    }));
    assert.equal(result.status, "error");
    assert.equal(result.reason, "invalid_title");
    assert.equal(result.workspaceUpdated, false);
    assert.equal(result.sessionUpdated, false);
    assert.deepEqual(state.writes, []);
    assert.deepEqual(state.sessionWrites, []);
  }
});

test("an unfixable summary title reports rewrite_failed and writes nothing", async () => {
  for (const reason of ["rewrite_failed", "timeout"]) {
    for (const scope of SCOPES) {
      const state = makeState();
      const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
        scope,
        generateConversation: async () => ({ title: null, errorCode: reason }),
      }));
      assert.equal(result.status, "error");
      assert.equal(result.reason, reason);
      assert.equal(result.workspaceUpdated, false);
      assert.equal(result.sessionUpdated, false);
      assert.deepEqual(state.writes, []);
      assert.deepEqual(state.sessionWrites, []);
    }
  }
});

test("a manual workspace rename during generation protects both targets", async () => {
  const state = makeState();
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "both",
    generateConversation: async () => {
      state.workspace.title = "手工标题";
      return { title: "修复登录问题" };
    },
  }));
  assert.deepEqual(result, { status: "skipped", reason: "manual_change", workspaceUpdated: false, sessionUpdated: false, agentId: "a1" });
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.sessionWrites, []);
  assert.equal(state.workspace.title, "手工标题");
  assert.equal(state.agents[0].title, "Extend workspace usage plugin");
});

test("a manual session rename during generation protects both targets", async () => {
  const state = makeState();
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "both",
    generateConversation: async () => {
      state.agents[0].title = "手工会话标题";
      return { title: "修复登录问题" };
    },
  }));
  assert.deepEqual(result, { status: "skipped", reason: "session_manual_change", workspaceUpdated: false, sessionUpdated: false, agentId: "a1" });
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.sessionWrites, []);
  assert.equal(state.agents[0].title, "手工会话标题");
});

test("a session renamed between the workspace write and the CLI is not overwritten", async () => {
  // The first setTitle is the moment between the joint precheck and the CLI
  // re-read; mutating the session there must leave the session untouched.
  const cases = [
    { change: { title: "手工会话标题" }, reason: "session_manual_change", expectedTitle: "手工会话标题" },
    { change: { archivedAt: "2026-11-23T00:00:02.000Z" }, reason: "session_archived", expectedTitle: "Extend workspace usage plugin" },
    { change: { workspaceId: "w2" }, reason: "session_moved", expectedTitle: "Extend workspace usage plugin" },
  ];
  for (const { change, reason, expectedTitle } of cases) {
    const state = makeState();
    state.onWorkspaceWrite = () => Object.assign(state.agents[0], change);
    const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, { scope: "both" }));
    assert.equal(result.status, "partial", reason);
    assert.equal(result.reason, reason);
    assert.equal(result.workspaceUpdated, true);
    assert.equal(result.sessionUpdated, false);
    assert.deepEqual(state.writes, ["修复登录问题"]);
    assert.deepEqual(state.sessionWrites, []);
    assert.equal(state.workspace.title, "修复登录问题");
    assert.equal(state.agents[0].title, expectedTitle);
  }
});

test("a failed session rename after the workspace write is a retryable partial result", async () => {
  const state = makeState();
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "both",
    renameSession: async () => ({ ok: false, failure: "timeout" }),
  }));
  assert.equal(result.status, "partial");
  assert.equal(result.reason, "session_write_failed");
  assert.equal(result.workspaceUpdated, true);
  assert.equal(result.sessionUpdated, false);
  assert.deepEqual(state.writes, ["修复登录问题"]);
  assert.equal(state.workspace.title, "修复登录问题");
  assert.equal(state.agents[0].title, "Extend workspace usage plugin");

  // A retry with a working CLI updates the session; the workspace write is
  // simply repeated with the same value.
  const retry = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, { scope: "both" }));
  assert.equal(retry.status, "done");
  assert.equal(state.agents[0].title, "修复登录问题");
});

test("a failed workspace write still renames the chosen session and reports partial", async () => {
  const state = makeState();
  const paseo = makePaseo(state);
  const original = paseo.workspaces.ref;
  paseo.workspaces.ref = (id) => {
    const handle = original(id);
    return { ...handle, setTitle: async () => { throw new Error("synthetic daemon failure"); } };
  };
  const result = await regenerateWorkspaceTitle(optionsFor(paseo, state, { scope: "both" }));
  assert.equal(result.status, "partial");
  assert.equal(result.reason, "workspace_write_failed");
  assert.equal(result.workspaceUpdated, false);
  assert.equal(result.sessionUpdated, true);
  assert.equal(state.workspace.title, "Extend workspace usage plugin");
  assert.equal(state.agents[0].title, "修复登录问题");
});

test("a second click is busy for the same workspace and the same session", async () => {
  const state = makeState();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const options = optionsFor(makePaseo(state), state, {
    scope: "both",
    generateConversation: async () => {
      await gate;
      return { title: "修复登录问题" };
    },
  });
  const first = regenerateWorkspaceTitle(options);
  assert.equal((await regenerateWorkspaceTitle(options)).status, "busy");
  release();
  assert.equal((await first).status, "done");

  // A concurrent automatic session naming holds the same agent claim.
  const agentClaims = new Set(["a1"]);
  const held = optionsFor(makePaseo(state), state, { scope: "session", agentClaims });
  assert.equal((await regenerateWorkspaceTitle(held)).status, "busy");
  assert.deepEqual(state.sessionWrites, ["修复登录问题"]);
});

test("a partly read session still writes, and reports why coverage is incomplete", async () => {
  const state = makeState();
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "session",
    readConversation: async () => ({
      text: "用户：开场\n\n助手：部分结论",
      turns: 9,
      segments: ["用户：开场\n\n助手：部分结论"],
      coveredTurns: 3,
      coverage: { kind: "partial", reason: "reset" },
    }),
    generateConversation: async () => ({ title: "概括已读到的会话部分" }),
  }));
  assert.equal(result.status, "done");
  assert.equal(result.sessionUpdated, true);
  assert.deepEqual(result.coverage, { kind: "partial", reason: "reset", turns: 3 });
  assert.deepEqual(state.sessionWrites, ["概括已读到的会话部分"]);
});

test("a full read carries no coverage caveat", async () => {
  const state = makeState();
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "session",
    readConversation: async () => ({
      text: "用户：完整会话",
      turns: 1,
      segments: ["用户：完整会话"],
      coveredTurns: 1,
      coverage: { kind: "full" },
    }),
    generateConversation: async () => ({ title: "完整会话标题" }),
  }));
  assert.equal(result.status, "done");
  assert.equal(result.coverage, undefined);
});

test("a timeout before the writes leaves every title untouched", async () => {
  const state = makeState();
  let release;
  const generation = new Promise((resolve) => { release = resolve; });
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "both",
    generateConversation: () => generation,
    deadlineAt: Date.now() + 60,
    generationTimeoutMs: 20,
  }));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "timeout");
  release({ title: "修复登录问题" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.sessionWrites, []);
});

test("both writes the same truncated summary to each target", async () => {
  const state = makeState();
  const long = "修复登录问题并补充会话摘要的并发保护逻辑说明";
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "both",
    settings: settingsSchema.parse({ titleMaxChars: 8 }),
    generateConversation: async () => ({ title: long }),
  }));
  assert.equal(result.status, "done");
  assert.equal(result.title, state.writes[0]);
  assert.deepEqual(state.sessionWrites, [state.writes[0]]);
  assert.ok(Array.from(state.writes[0]).length <= 8);
  assert.equal(state.workspace.title, state.writes[0]);
  assert.equal(state.agents[0].title, state.writes[0]);
});

test("session-only mode on an archived workspace writes nothing", async () => {
  const state = makeState();
  state.workspace.archivingAt = "2026-11-23T00:00:02.000Z";
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, { scope: "session" }));
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "not_found");
  assert.deepEqual(state.sessionWrites, []);
});

test("the start RPC accepts old requests, the three scopes and the status contract", async () => {
  const { regenerationStatusRpc, startRegenerationRpc } = await import("../../shared/titles/rpc.ts");
  assert.deepEqual(startRegenerationRpc.input.parse({ workspaceId: "w1" }), { workspaceId: "w1" });
  for (const scope of ["both", "workspace", "session"]) {
    assert.equal(startRegenerationRpc.input.parse({ workspaceId: "w1", agentId: "a1", scope }).scope, scope);
  }
  assert.throws(() => startRegenerationRpc.input.parse({ workspaceId: "w1", scope: "all" }));
  assert.deepEqual(startRegenerationRpc.output.parse({ status: "busy" }), { status: "busy" });
  assert.deepEqual(startRegenerationRpc.output.parse({ status: "started", jobId: "rg_1" }), {
    status: "started",
    jobId: "rg_1",
  });

  // A finished job carries the same per-target result the old synchronous RPC
  // returned; the status call itself stays small.
  const partial = {
    status: "partial",
    title: "修复登录问题",
    reason: "session_write_failed",
    workspaceUpdated: true,
    sessionUpdated: false,
  };
  assert.deepEqual(
    regenerationStatusRpc.output.parse({ status: "done", jobId: "rg_1", result: partial }),
    { status: "done", jobId: "rg_1", result: partial },
  );
  assert.deepEqual(regenerationStatusRpc.output.parse({ status: "unknown" }), { status: "unknown" });
  assert.deepEqual(regenerationStatusRpc.output.parse({ status: "running", jobId: "rg_1" }), {
    status: "running",
    jobId: "rg_1",
  });
  assert.throws(() => regenerationStatusRpc.output.parse({ status: "done", jobId: "rg_1" }));
  assert.throws(() => regenerationStatusRpc.input.parse({}));
});

test("a job registry reports running, done and busy, and drops a disposed job's result", async () => {
  const { RegenerationJobs } = await import("../../server/titles/regeneration-jobs.ts");
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let probe = null;
  const jobs = new RegenerationJobs({ id: () => "rg_test" });
  const started = jobs.start({ workspaceId: "w1", claimKey: "workspace:w1" }, async (isCancelled) => {
    probe = isCancelled;
    await gate;
    return { status: "done", title: "修复登录问题", workspaceUpdated: true, sessionUpdated: false };
  });
  assert.deepEqual(started, { status: "started", jobId: "rg_test" });
  assert.deepEqual(jobs.start({ workspaceId: "w1", claimKey: "workspace:w1" }, async () => ({ status: "error", workspaceUpdated: false, sessionUpdated: false })), { status: "busy" });
  assert.deepEqual(jobs.status({ jobId: "rg_test" }), { status: "running", jobId: "rg_test" });
  assert.deepEqual(jobs.status({ workspaceId: "w1" }), { status: "running", jobId: "rg_test" });
  assert.equal(probe(), false);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(jobs.status({ jobId: "rg_test" }), {
    status: "done",
    jobId: "rg_test",
    result: { status: "done", title: "修复登录问题", workspaceUpdated: true, sessionUpdated: false },
  });
  assert.deepEqual(jobs.status({ jobId: "missing" }), { status: "unknown" });

  // A second workspace is independent, so two workspaces may run at once.
  const other = jobs.start({ workspaceId: "w2", claimKey: "workspace:w2" }, async () => ({ status: "error", workspaceUpdated: false, sessionUpdated: false }));
  assert.equal(other.status, "started");

  jobs.dispose();
  assert.deepEqual(jobs.status({ jobId: "rg_test" }), { status: "unknown" });
  assert.deepEqual(jobs.start({ workspaceId: "w3", claimKey: "workspace:w3" }, async () => ({ status: "error", workspaceUpdated: false, sessionUpdated: false })), { status: "busy" });
});

test("a disposed job never lets its late result through", async () => {
  const { RegenerationJobs } = await import("../../server/titles/regeneration-jobs.ts");
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const jobs = new RegenerationJobs({ id: () => "rg_late" });
  jobs.start({ workspaceId: "w1", claimKey: "workspace:w1" }, async () => {
    await gate;
    return { status: "done", title: "修复登录问题", workspaceUpdated: true, sessionUpdated: false };
  });
  jobs.dispose();
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(jobs.status({ jobId: "rg_late" }), { status: "unknown" });
});

test("a workspace write failure is not downgraded when the session then changes", async () => {
  const state = makeState();
  // The workspace write fails, and the session is renamed by a user right after.
  state.onWorkspaceWrite = () => undefined;
  const paseo = makePaseo(state);
  const original = paseo.workspaces.ref;
  paseo.workspaces.ref = (id) => {
    const handle = original(id);
    return {
      ...handle,
      setTitle: async () => {
        state.agents[0].title = "手工会话标题";
        throw new Error("synthetic daemon failure");
      },
    };
  };
  const result = await regenerateWorkspaceTitle(optionsFor(paseo, state, { scope: "both" }));
  assert.equal(result.status, "error");
  assert.equal(result.reason, "workspace_write_failed");
  assert.equal(result.workspaceUpdated, false);
  assert.equal(result.sessionUpdated, false);
  assert.deepEqual(state.sessionWrites, []);
  assert.equal(state.agents[0].title, "手工会话标题");
});

for (const reason of ["timeout", "helper_failed"]) {
  test(`a failed manual job (${reason}) logs one single-argument JSON diagnostic keyed by its jobId, without text`, async (t) => {
    const { RegenerationJobs } = await import("../../server/titles/regeneration-jobs.ts");
    const warn = t.mock.method(console, "warn", () => {});
    let clock = 1_000;
    const jobs = new RegenerationJobs({ id: () => "rg_diag", now: () => clock });
    jobs.start({ workspaceId: "w1", claimKey: "workspace:w1" }, async () => {
      clock += 42_000;
      return {
        status: "error",
        reason,
        agentId: "a1",
        title: "合成标题正文",
        workspaceUpdated: false,
        sessionUpdated: false,
      };
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(warn.mock.callCount(), 1);
    const args = warn.mock.calls[0].arguments;
    assert.equal(args.length, 1);
    const line = args[0];
    const prefix = "[paseo-chinese-titles] regeneration job failed ";
    assert.equal(line.startsWith(prefix), true);
    assert.deepEqual(JSON.parse(line.slice(prefix.length)), {
      jobId: "rg_diag",
      workspaceId: "w1",
      agentId: "a1",
      status: "error",
      reason,
      elapsedMs: 42_000,
    });
    assert.equal(line.includes("合成标题正文"), false);
  });
}

test("a job whose run throws logs internal_failed once, without the raw error", async (t) => {
  const { RegenerationJobs } = await import("../../server/titles/regeneration-jobs.ts");
  const warn = t.mock.method(console, "warn", () => {});
  const jobs = new RegenerationJobs({ id: () => "rg_throw" });
  jobs.start({ workspaceId: "w2", claimKey: "workspace:w2" }, async () => {
    throw new Error("synthetic raw failure text");
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(warn.mock.callCount(), 1);
  const args = warn.mock.calls[0].arguments;
  assert.equal(args.length, 1);
  const fields = JSON.parse(args[0].slice("[paseo-chinese-titles] regeneration job failed ".length));
  assert.equal(fields.jobId, "rg_throw");
  assert.equal(fields.workspaceId, "w2");
  assert.equal(fields.reason, "internal_failed");
  assert.equal(fields.status, "error");
  assert.equal(args[0].includes("synthetic raw failure text"), false);
});

const LOG_PREFIX = "[paseo-chinese-titles] regeneration job failed ";

/** Captures console.warn for one job and returns the single parsed line. */
async function captureFailure(run) {
  const lines = [];
  const original = console.warn;
  console.warn = (...args) => { lines.push(args); };
  try {
    await run();
    // The job runs detached from start(); wait for its one line instead of
    // guessing a number of ticks.
    const until = Date.now() + 2_000;
    while (lines.length === 0 && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    console.warn = original;
  }
  assert.equal(lines.length, 1, `exactly one diagnostic line, saw ${lines.length}`);
  assert.equal(lines[0].length, 1, "one string argument");
  assert.equal(typeof lines[0][0], "string");
  assert.equal(lines[0][0].startsWith(LOG_PREFIX), true);
  return JSON.parse(lines[0][0].slice(LOG_PREFIX.length));
}

async function runManualJob(jobId, overrides) {
  const { RegenerationJobs } = await import("../../server/titles/regeneration-jobs.ts");
  const { regenerateWorkspaceTitle } = await import("../../server/titles/regenerate.ts");
  const { paseoOverride, ...rest } = overrides;
  const jobs = new RegenerationJobs({ id: () => jobId });
  const diagnostics = {};
  jobs.start({ workspaceId: "w1", claimKey: "workspace:w1", diagnostics }, async (isCancelled) => {
    const state = makeState();
    const paseo = paseoOverride ? paseoOverride(state) : makePaseo(state);
    return regenerateWorkspaceTitle({
      ...optionsFor(paseo, state, { agentId: "a1" }),
      isCancelled,
      diagnostics,
      ...rest,
    });
  });
}

test("two different timeout stages are distinguishable and keep the selected session", async () => {
  // Stage A: no budget left before the conversation is read.
  const base = 1_000;
  const early = await captureFailure(() => runManualJob("rg_early", {
    scope: "session",
    deadlineAt: base + 5_000,
    now: () => base + 5_000,
    readConversation: async () => {
      throw new Error("must not read: the budget is already spent");
    },
  }));
  assert.equal(early.reason, "timeout");
  assert.equal(early.stage, "conversation_read");
  assert.equal(early.agentId, "a1", "the selection survives an early return without agentId");
  assert.equal(early.jobId, "rg_early");
  assert.equal(early.workspaceId, "w1");
  assert.equal(typeof early.budgetMs, "number");

  // Stage B: the model step is what ran out of time. The outer timer really
  // fires, so the logged budget is the value it measured when armed — the
  // rest of the task deadline, not the larger model slice handed inward.
  let armed = 10_000;
  const model = await captureFailure(() => runManualJob("rg_model", {
    scope: "session",
    deadlineAt: 40_000,
    now: () => armed,
    generateConversation: () => {
      armed = 39_900; // time passes while the model works; the timer is armed next
      return new Promise(() => {}); // never settles
    },
  }));
  assert.equal(model.reason, "timeout");
  assert.equal(model.stage, "model_generation");
  assert.equal(model.agentId, "a1");
  assert.equal(model.timeoutSource, "task_deadline");
  assert.equal(model.budgetMs, 100, "the deadline this timer measured, not the model slice");
  assert.notEqual(model.stage, early.stage, "two timeout stages are not one bucket");
  assert.equal(model.reason, early.reason, "the controlled reason itself is unchanged");
  assert.equal(early.timeoutSource, "task_deadline");
});

test("the task timer and the helper's own turn cap are told apart by source", async () => {
  // The same stage, reason and title-less result, but the clock that stopped it
  // differs: only the outer timer measured a value, so only it carries a budget.
  const helper = await captureFailure(() => runManualJob("rg_helper_cap", {
    scope: "session",
    generateConversation: async () => ({ title: null, errorCode: "timeout" }),
  }));
  assert.equal(helper.reason, "timeout");
  assert.equal(helper.stage, "model_generation");
  assert.equal(helper.timeoutSource, "helper", "no metadata from the generator keeps the generic bucket");
  assert.equal("budgetMs" in helper, false, "the helper's per-turn cap is not measured here");

  // A non-timeout model failure keeps the same stage without any clock report.
  const failed = await captureFailure(() => runManualJob("rg_helper_failed", {
    scope: "session",
    generateConversation: async () => ({ title: null, errorCode: "helper_failed" }),
  }));
  assert.equal(failed.reason, "helper_failed");
  assert.equal(failed.stage, "model_generation");
  assert.equal("timeoutSource" in failed, false, "no timeout source on a non-timeout failure");
  assert.equal("budgetMs" in failed, false, "no budget on a non-timeout failure");
});

test("the helper's own timeout source and cap reach the line unchanged", async () => {
  // The helper names which of its clocks stopped the run; the job must not
  // re-derive it. A measured cap comes along, an unmeasured one does not.
  const capped = await captureFailure(() => runManualJob("rg_helper_cap_line", {
    scope: "session",
    generateConversation: async () => ({
      title: null,
      errorCode: "timeout",
      timeout: { source: "helper_turn_cap", capMs: 8_000 },
    }),
  }));
  assert.equal(capped.reason, "timeout");
  assert.equal(capped.stage, "model_generation");
  assert.equal(capped.timeoutSource, "helper_turn_cap");
  assert.equal(capped.budgetMs, 8_000, "the cap the helper actually measured");

  const sdk = await captureFailure(() => runManualJob("rg_helper_sdk_line", {
    scope: "session",
    generateConversation: async () => ({ title: null, errorCode: "timeout", timeout: { source: "helper_sdk_timeout" } }),
  }));
  assert.equal(sdk.timeoutSource, "helper_sdk_timeout");
  assert.equal("budgetMs" in sdk, false, "no cap was measured for this turn");

  // A non-timeout helper failure never borrows a timeout source or a budget.
  const failed = await captureFailure(() => runManualJob("rg_helper_failed_line", {
    scope: "session",
    generateConversation: async () => ({
      title: null,
      errorCode: "helper_failed",
      timeout: { source: "helper_turn_cap", capMs: 8_000 },
    }),
  }));
  assert.equal(failed.reason, "helper_failed");
  assert.equal("timeoutSource" in failed, false);
  assert.equal("budgetMs" in failed, false);
});

test("a helper timeout keeps its own source when cleanup crosses the task deadline", async () => {
  // The helper names its clock, then finishing the run pushes past the task
  // deadline. That later measurement must not relabel a failure already known.
  let armed = 1_000;
  const line = await captureFailure(() => runManualJob("rg_helper_then_deadline", {
    scope: "session",
    deadlineAt: 40_000,
    now: () => armed,
    generateConversation: async () => {
      armed = 45_000; // the deadline passes before the post-model check
      return { title: null, errorCode: "timeout", timeout: { source: "helper_turn_cap", capMs: 8_000 } };
    },
  }));
  assert.equal(line.reason, "timeout", "the reason itself is unchanged");
  assert.equal(line.stage, "model_generation");
  assert.equal(line.timeoutSource, "helper_turn_cap", "the helper's known clock, not the task deadline");
  assert.equal(line.budgetMs, 8_000, "its measured cap, not the negative task remainder");

  // Without helper metadata this branch keeps the previous task-deadline report.
  let secondArmed = 1_000;
  const plain = await captureFailure(() => runManualJob("rg_plain_then_deadline", {
    scope: "session",
    deadlineAt: 40_000,
    now: () => secondArmed,
    generateConversation: async () => {
      secondArmed = 43_000;
      return { title: null, errorCode: "timeout" };
    },
  }));
  assert.equal(plain.reason, "timeout");
  assert.equal(plain.timeoutSource, "task_deadline");
  assert.equal(plain.budgetMs, 40_000 - 6_000 - 43_000, "the measured task remainder");
});

test("an unexpected throw after a workspace write failure keeps the stage actually reached", async () => {
  // The first write decides `reason`, but an exception later is a different
  // event: the run reports its real stopping point, not the write snapshot.
  const line = await captureFailure(() => runManualJob("rg_both_throw", {
    scope: "both",
    generationTimeoutMs: 10_000,
    generateConversation: async () => ({ title: "修复登录问题" }),
    paseoOverride: (state) => {
      const paseo = makePaseo(state);
      const original = paseo.workspaces.ref;
      paseo.workspaces.ref = (id) => ({
        ...original(id),
        setTitle: async () => { throw new Error("synthetic workspace failure"); },
      });
      // Only the session block's own handle lookup throws: the preflight read
      // and the workspace write already ran normally.
      const originalAgents = paseo.agents.ref;
      let agentReads = 0;
      paseo.agents.ref = (id) => {
        agentReads += 1;
        if (agentReads > 1) throw new Error("synthetic unexpected throw");
        return originalAgents(id);
      };
      return paseo;
    },
  }));
  assert.equal(line.reason, "workspace_write_failed", "the first write failure stays the reported reason");
  assert.equal(line.stage, "workspace_write", "the deciding write stage stays with its reason");
  assert.equal(line.agentId, "a1");
  assert.equal("timeoutSource" in line, false);
});

test("a single session write hitting the CLI's own timeout keeps its reason and its budget", async () => {
  // The rename budget is measured inside the rename branch, after the deadline
  // check already sampled once: the clock advances between the two reads, so a
  // single merged sample would report the wrong value here.
  let reads = 0;
  const line = await captureFailure(() => runManualJob("rg_cli_timeout", {
    scope: "session",
    deadlineAt: 30_000,
    // Reads 1-6 are the earlier deadline checks; read 7 is the one inside the
    // rename branch, which is the sample the budget must come from.
    now: () => (reads += 1) <= 6 ? 1_000 : 1_500,
    generationTimeoutMs: 10_000,
    generateConversation: async () => ({ title: "修复登录问题" }),
    // The official CLI gave up inside its own budget; the write never landed.
    renameSession: async () => ({ ok: false, failure: "timeout" }),
  }));
  assert.equal(line.reason, "session_write_failed", "the controlled reason is unchanged");
  assert.equal(line.stage, "session_write");
  assert.equal(line.timeoutSource, "cli");
  // The budget actually handed to the CLI: deadline minus the 1 s verify
  // reserve, from the rename branch's own (later) sample.
  assert.equal(line.budgetMs, 30_000 - 1_500 - 1_000);
  assert.equal(JSON.stringify(line).includes("修复登录问题"), false, "no title text");
});

test("a CLI timeout never overwrites the workspace failure that decided the reason", async () => {
  const line = await captureFailure(() => runManualJob("rg_both_cli", {
    scope: "both",
    generationTimeoutMs: 10_000,
    generateConversation: async () => ({ title: "修复登录问题" }),
    paseoOverride: (state) => {
      const paseo = makePaseo(state);
      const original = paseo.workspaces.ref;
      paseo.workspaces.ref = (id) => ({
        ...original(id),
        setTitle: async () => { throw new Error("synthetic workspace failure"); },
      });
      return paseo;
    },
    renameSession: async () => ({ ok: false, failure: "timeout" }),
  }));
  assert.equal(line.reason, "workspace_write_failed");
  assert.equal(line.stage, "workspace_write", "the first failure stays the reported one");
  assert.equal("timeoutSource" in line, false, "the later CLI timeout is not this failure");
  assert.equal("budgetMs" in line, false);
});

test("a write failure after a successful generation carries no model budget", async () => {
  // The model slice is real and finite; the later write is a different stage.
  // The line must not reuse the model's budget for the write failure.
  const line = await captureFailure(() => runManualJob("rg_write", {
    scope: "workspace",
    generationTimeoutMs: 24_000,
    generateConversation: async () => ({ title: "修复登录问题" }),
    paseoOverride: (state) => {
      const paseo = makePaseo(state);
      const original = paseo.workspaces.ref;
      paseo.workspaces.ref = (id) => ({
        ...original(id),
        setTitle: async () => { throw new Error("synthetic daemon failure"); },
      });
      return paseo;
    },
  }));
  assert.equal(line.jobId, "rg_write");
  assert.equal(line.reason, "workspace_write_failed");
  assert.equal(line.stage, "workspace_write");
  assert.equal(line.agentId, "a1");
  assert.equal("budgetMs" in line, false, `no stale model budget: ${JSON.stringify(line)}`);
  assert.equal(JSON.stringify(line).includes("修复登录问题"), false, "no title text");
});

test("both writes failing reports the workspace failure, not the later session stage", async () => {
  const line = await captureFailure(() => runManualJob("rg_both", {
    scope: "both",
    generationTimeoutMs: 24_000,
    generateConversation: async () => ({ title: "修复登录问题" }),
    paseoOverride: (state) => {
      const paseo = makePaseo(state);
      const original = paseo.workspaces.ref;
      paseo.workspaces.ref = (id) => ({
        ...original(id),
        setTitle: async () => { throw new Error("synthetic workspace failure"); },
      });
      return paseo;
    },
    renameSession: async () => ({ ok: false, failure: "failed" }),
  }));
  // `reason` reports the first write that failed; the stage must agree with it.
  assert.equal(line.reason, "workspace_write_failed");
  assert.equal(line.stage, "workspace_write", `stage must match the deciding write: ${JSON.stringify(line)}`);
  assert.equal("budgetMs" in line, false, "no model budget on a write failure");
  assert.equal(line.status, "error");
});

test("both writes failing on time reports the workspace timeout with its own budget", async () => {
  // The joint preflight reserves more than one write does, so the clock is
  // scripted: the run reaches and passes the preflight in time, then the
  // deadline is past the workspace write's own reserve. `reason` keeps that
  // first write, so the line must name the workspace stage and its measured
  // shortfall, not a model slice and not the later session stage.
  let reads = 0;
  const line = await captureFailure(() => runManualJob("rg_both_timeout", {
    scope: "both",
    deadlineAt: 30_000,
    now: () => (reads += 1) <= 5 ? 1_000 : 25_000,
    generateConversation: async () => ({ title: "修复登录问题" }),
    renameSession: async () => ({ ok: false, failure: "failed" }),
  }));
  assert.equal(line.reason, "timeout");
  assert.equal(line.stage, "workspace_write", `stage must match the deciding write: ${JSON.stringify(line)}`);
  assert.equal(line.budgetMs, 30_000 - 6_000 - 25_000, "the write's own shortfall, not a model slice");
});

test("a failure after selection keeps the selected agentId in the line", async () => {
  const line = await captureFailure(() => runManualJob("rg_selected", {
    // No time left once the conversation is in hand: this exit's result carries
    // no agentId, so the line must take it from the run itself.
    deadlineAt: 20_000,
    now: () => 20_000,
    readConversation: async () => null,
  }));
  assert.equal(line.jobId, "rg_selected");
  assert.equal(line.agentId, "a1");
  assert.equal(line.stage, "conversation_read");
  assert.equal(line.reason, "timeout");
  assert.equal(JSON.stringify(line).includes("修复登录问题"), false, "no title text");
});

test("successful, skipped and disposed jobs log nothing", async (t) => {
  const { RegenerationJobs } = await import("../../server/titles/regeneration-jobs.ts");
  const warn = t.mock.method(console, "warn", () => {});
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const jobs = new RegenerationJobs({ id: () => "rg_quiet" });
  jobs.start({ workspaceId: "w1", claimKey: "workspace:w1" }, async () => ({ status: "done", title: "修复登录问题", workspaceUpdated: true, sessionUpdated: false }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  jobs.start({ workspaceId: "w2", claimKey: "workspace:w2" }, async () => ({ status: "skipped", reason: "not_found", workspaceUpdated: false, sessionUpdated: false }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  jobs.start({ workspaceId: "w3", claimKey: "workspace:w3" }, async () => {
    await gate;
    return { status: "error", reason: "timeout", workspaceUpdated: false, sessionUpdated: false };
  });
  jobs.dispose();
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(warn.mock.callCount(), 0);
});

test("a preview carries the same partial-coverage caveat as a write", async () => {
  const state = makeState();
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "session",
    previewOnly: true,
    readConversation: async () => ({
      text: "用户：开场\n\n助手：部分结论",
      turns: 9,
      segments: ["用户：开场\n\n助手：部分结论"],
      coveredTurns: 3,
      coverage: { kind: "partial", reason: "page_cap" },
    }),
    generateConversation: async () => ({ title: "概括已读到的会话部分" }),
  }));
  assert.equal(result.status, "preview");
  assert.deepEqual(result.coverage, { kind: "partial", reason: "page_cap", turns: 3 });
  // The caveat travels with a proposal; nothing was written.
  assert.equal(state.writes.length, 0);
  assert.equal(state.sessionWrites.length, 0);
});

test("a full preview read still carries no coverage caveat", async () => {
  const state = makeState();
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "session",
    previewOnly: true,
    readConversation: async () => ({
      text: "用户：完整会话",
      turns: 1,
      segments: ["用户：完整会话"],
      coveredTurns: 1,
      coverage: { kind: "full" },
    }),
    generateConversation: async () => ({ title: "完整会话标题" }),
  }));
  assert.equal(result.status, "preview");
  assert.equal(result.coverage, undefined);
});

test("a preview proposes both titles and writes nothing", async () => {
  const state = makeState();
  const options = optionsFor(makePaseo(state), state, { scope: "both", previewOnly: true });
  const result = await regenerateWorkspaceTitle(options);
  assert.equal(result.status, "preview");
  assert.equal(state.writes.length, 0);
  assert.equal(state.sessionWrites.length, 0);
  assert.equal(state.workspace.title, "Extend workspace usage plugin");
  assert.equal(result.preview.proposed, "修复登录问题");
  assert.equal(result.preview.workspaceOriginal, "Extend workspace usage plugin");
  assert.equal(result.preview.sessionOriginal, "Extend workspace usage plugin");
  assert.equal(result.preview.scope, "both");
});

test("applying an edited preview uses the same title rules and re-checks originals", async () => {
  const state = makeState();
  state.agents = [makeAgent()];
  const paseo = makePaseo(state);
  const preview = {
    workspaceId: "w1",
    agentId: "a1",
    scope: "both",
    workspaceOriginal: "Extend workspace usage plugin",
    sessionOriginal: "Extend workspace usage plugin",
    proposed: "修复登录问题",
    maxChars: 40,
  };
  const result = await applyTitlePreview({
    paseo,
    settings: settingsSchema.parse({}),
    preview,
    title: "登录问题排查",
    claims: new Set(),
    agentClaims: new Set(),
    renameSession: async (agentId, title) => {
      state.sessionWrites.push(title);
      state.agents.find((entry) => entry.id === agentId).title = title;
      return { ok: true };
    },
  });
  assert.equal(result.status, "done");
  assert.equal(state.workspace.title, "登录问题排查");
  assert.equal(state.sessionWrites[0], "登录问题排查");
});

test("an invalid edited title writes nothing", async () => {
  const state = makeState();
  state.agents = [makeAgent()];
  const result = await applyTitlePreview({
    paseo: makePaseo(state),
    settings: settingsSchema.parse({}),
    preview: {
      workspaceId: "w1", agentId: "a1", scope: "both",
      workspaceOriginal: "Extend workspace usage plugin", sessionOriginal: "Extend workspace usage plugin",
      proposed: "修复登录问题", maxChars: 40,
    },
    title: "login bug",
    claims: new Set(),
    agentClaims: new Set(),
    renameSession: async () => ({ ok: true }),
  });
  assert.equal(result.status, "error");
  assert.equal(result.reason, "invalid_title");
  assert.equal(state.writes.length, 0);
  assert.equal(state.sessionWrites.length, 0);
});

test("a target renamed after the preview is a conflict, not an overwrite", async () => {
  const state = makeState();
  state.agents = [makeAgent()];
  state.workspace.title = "手动改过的标题";
  const result = await applyTitlePreview({
    paseo: makePaseo(state),
    settings: settingsSchema.parse({}),
    preview: {
      workspaceId: "w1", agentId: "a1", scope: "workspace",
      workspaceOriginal: "Extend workspace usage plugin", sessionOriginal: null,
      proposed: "修复登录问题", maxChars: 40,
    },
    title: "修复登录问题",
    claims: new Set(),
    agentClaims: new Set(),
    renameSession: async () => ({ ok: true }),
  });
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "manual_change");
  assert.equal(state.writes.length, 0);
  assert.equal(state.workspace.title, "手动改过的标题");
});

test("a concurrent claim makes the apply busy without writing", async () => {
  const state = makeState();
  state.agents = [makeAgent()];
  const result = await applyTitlePreview({
    paseo: makePaseo(state),
    settings: settingsSchema.parse({}),
    preview: {
      workspaceId: "w1", agentId: "a1", scope: "both",
      workspaceOriginal: "Extend workspace usage plugin", sessionOriginal: "Extend workspace usage plugin",
      proposed: "修复登录问题", maxChars: 40,
    },
    title: "修复登录问题",
    claims: new Set(["w1"]),
    agentClaims: new Set(),
    renameSession: async () => ({ ok: true }),
  });
  assert.equal(result.status, "busy");
  assert.equal(state.writes.length, 0);
});

for (const scope of ["both", "workspace", "session"]) {
  test(`an archived workspace blocks a ${scope} preview apply before any write`, async () => {
    const state = makeState();
    state.agents = [makeAgent()];
    const preview = {
      workspaceId: "w1",
      agentId: "a1",
      scope,
      workspaceOriginal: scope === "session" ? null : "Extend workspace usage plugin",
      sessionOriginal: scope === "workspace" ? null : "Extend workspace usage plugin",
      proposed: "修复登录问题",
      maxChars: 40,
    };
    // The preview was built while the workspace was live; it is archived
    // before the user confirms, so no scope may write anything.
    state.workspace.archivingAt = "2026-12-28T00:00:00.000Z";
    let renames = 0;
    const result = await applyTitlePreview({
      paseo: makePaseo(state),
      settings: settingsSchema.parse({}),
      preview,
      title: "修复登录问题",
      claims: new Set(),
      agentClaims: new Set(),
      renameSession: async () => {
        renames += 1;
        return { ok: true };
      },
    });
    assert.equal(result.status, "skipped");
    assert.equal(result.reason, "not_found");
    assert.equal(result.workspaceUpdated, false);
    assert.equal(result.sessionUpdated, false);
    assert.deepEqual(state.writes, []);
    assert.deepEqual(state.sessionWrites, []);
    assert.equal(renames, 0);
  });
}

test("a session-only preview still writes the session when only the workspace title changed", async () => {
  const state = makeState();
  state.agents = [makeAgent()];
  state.workspace.title = "工作区被手动改名";
  const result = await applyTitlePreview({
    paseo: makePaseo(state),
    settings: settingsSchema.parse({}),
    preview: {
      workspaceId: "w1",
      agentId: "a1",
      scope: "session",
      workspaceOriginal: "Extend workspace usage plugin",
      sessionOriginal: "Extend workspace usage plugin",
      proposed: "修复登录问题",
      maxChars: 40,
    },
    title: "修复登录问题",
    claims: new Set(),
    agentClaims: new Set(),
    renameSession: async (agentId, title) => {
      state.sessionWrites.push(title);
      state.agents.find((entry) => entry.id === agentId).title = title;
      return { ok: true };
    },
  });
  assert.equal(result.status, "done");
  assert.equal(result.workspaceUpdated, false);
  assert.equal(result.sessionUpdated, true);
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.sessionWrites, ["修复登录问题"]);
});


test("R3: cancellation or restart during write authorization prevents both late writes", async () => {
  for (const scope of ["both", "workspace", "session"]) {
    const state = makeState();
    state.agents = [makeAgent()];
    let cancelled = false;
    let checks = 0;
    const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
      scope,
      isAuthorized: async () => {
        checks += 1;
        if (checks === 2) {
          // Suspend at the write authorization, then the engine is disposed.
          await Promise.resolve();
          cancelled = true;
        }
        return true;
      },
      isCancelled: () => cancelled,
    }));
    assert.equal(result.status, "error", scope);
    assert.equal(result.reason, "cancelled", scope);
    assert.deepEqual(state.writes, [], `${scope}: no workspace write`);
    assert.deepEqual(state.sessionWrites, [], `${scope}: no session write`);
  }
});

test("R3: authorization suspended during close/restart or budget exhaustion prevents late writes", async () => {
  // #4 is the check immediately before the workspace write and #5 immediately
  // before the session rename.
  for (const crossing of [4, 5]) {
    const state = makeState();
    state.agents = [makeAgent()];
    let clock = 1_000_000;
    let checks = 0;
    const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
      scope: "both",
      now: () => clock,
      deadlineAt: 1_020_000,
      isAuthorized: async () => {
        checks += 1;
        if (checks === crossing) clock += 30_000;
        return true;
      },
    }));
    assert.equal(result.status, crossing === 4 ? "error" : "partial", String(crossing));
    assert.equal(result.reason, "timeout", String(crossing));
    if (crossing === 4) assert.deepEqual(state.writes, [], "workspace write skipped");
    else assert.deepEqual(state.writes, ["修复登录问题"], "verified workspace write kept");
    assert.deepEqual(state.sessionWrites, [], "session write skipped");
  }
  // Suspended authorization that returns true after the module was closed:
  // the post-authorization cancellation re-check stops the write.
  for (const crossing of [4, 5]) {
    const state = makeState();
    state.agents = [makeAgent()];
    let cancelled = false;
    let checks = 0;
    const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
      scope: "both",
      isAuthorized: async () => {
        checks += 1;
        if (checks === crossing) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          cancelled = true;
        }
        return true;
      },
      isCancelled: () => cancelled,
    }));
    assert.equal(result.reason, "cancelled", String(crossing));
    if (crossing === 4) assert.deepEqual(state.writes, [], "no workspace write after cancel");
    else assert.deepEqual(state.writes, ["修复登录问题"], "earlier verified workspace write kept");
    assert.deepEqual(state.sessionWrites, [], "no session write after cancel");
  }
});

test("R4: background read exceptions are read_failed, and a session refresh failure after workspace write is partial", async () => {
  const makePaseoWith = (state, patch) => {
    const base = makePaseo(state);
    const originalWorkspaceRef = base.workspaces.ref;
    const originalAgentRef = base.agents.ref;
    return Object.assign({}, base, patch({ base, originalWorkspaceRef, originalAgentRef }));
  };
  const state1 = makeState();
  state1.agents = [makeAgent()];
  const initialThrow = await regenerateWorkspaceTitle(optionsFor(makePaseoWith(state1, ({ base, originalWorkspaceRef }) => ({
    workspaces: { ref: (id) => ({ ...originalWorkspaceRef(id), refresh: async () => { throw new Error("range-secret"); } }) },
  })), state1, { previewOnly: true }));
  assert.equal(initialThrow.status, "error");
  assert.equal(initialThrow.reason, "read_failed");
  assert.equal(JSON.stringify(initialThrow).includes("range-secret"), false);

  const state2 = makeState();
  state2.agents = [makeAgent()];
  let agentRefreshes = 0;
  const sessionThrow = await regenerateWorkspaceTitle(optionsFor(makePaseoWith(state2, ({ base, originalAgentRef }) => ({
    agents: { ref: (id) => ({ ...originalAgentRef(id), refresh: async () => { agentRefreshes += 1; if (agentRefreshes >= 2) throw new Error("session secret"); return { agent: { ...state2.agents[0] } }; } }) },
  })), state2, { scope: "both" }));
  assert.equal(sessionThrow.status, "partial", JSON.stringify(sessionThrow));
  assert.equal(sessionThrow.reason, "session_read_failed");
  assert.equal(sessionThrow.workspaceUpdated, true);
  assert.equal(sessionThrow.sessionUpdated, false);
  assert.deepEqual(state2.writes, ["修复登录问题"]);
});

test("R5: first authorization denial or throw releases the workspace claim so a retry works", async () => {
  for (const mode of ["denied", "throw"]) {
    const state = makeState();
    state.agents = [makeAgent()];
    const claims = new Set();
    let first = true;
    const options = optionsFor(makePaseo(state), state, {
      claims,
      scope: "workspace",
      isAuthorized: async () => {
        if (!first) return true;
        first = false;
        if (mode === "denied") return false;
        throw new Error("authorization exploded");
      },
    });
    const denied = await regenerateWorkspaceTitle(options);
    assert.equal(denied.status, "error", mode);
    assert.equal(denied.reason, mode === "denied" ? "permission_denied" : "internal_failed", mode);
    assert.equal(claims.size, 0, `${mode}: claim released`);
    const retry = await regenerateWorkspaceTitle(options);
    assert.equal(retry.status, "done", mode);
    assert.equal(claims.size, 0, `${mode}: retry releases claim`);
  }
});

test("R7: generation keeps a manual workspace rename made during the final authorization wait", async () => {
  const state = makeState();
  state.agents = [makeAgent()];
  let checks = 0;
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "workspace",
    isAuthorized: async () => {
      checks += 1;
      if (checks === 4) {
        state.workspace.title = "授权期间手动改的工作区";
        return { ok: true, snapshot: { workspace: { ...state.workspace } } };
      }
      return true;
    },
  }));
  assert.equal(result.status, "skipped", JSON.stringify(result));
  assert.equal(result.reason, "manual_change");
  assert.equal(result.workspaceUpdated, false);
  assert.deepEqual(state.writes, []);
  assert.equal(state.workspace.title, "授权期间手动改的工作区");
});

test("R7: generation keeps a manual session rename made during the final authorization wait", async () => {
  const state = makeState();
  state.agents = [makeAgent()];
  let checks = 0;
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "session",
    isAuthorized: async () => {
      checks += 1;
      if (checks === 4) {
        state.agents[0].title = "授权期间手动改的会话";
        return { ok: true, snapshot: { agent: { agent: { ...state.agents[0] } } } };
      }
      return true;
    },
  }));
  assert.equal(result.status, "skipped", JSON.stringify(result));
  assert.equal(result.reason, "session_manual_change");
  assert.equal(result.sessionUpdated, false);
  assert.deepEqual(state.sessionWrites, []);
  assert.equal(state.agents[0].title, "授权期间手动改的会话");
});

test("R7: generation keeps its verified workspace write when the session changes during the session authorization wait", async () => {
  const state = makeState();
  state.agents = [makeAgent()];
  let checks = 0;
  const result = await regenerateWorkspaceTitle(optionsFor(makePaseo(state), state, {
    scope: "both",
    isAuthorized: async () => {
      checks += 1;
      if (checks === 5) {
        state.agents[0].title = "授权期间手动改的会话";
        return {
          ok: true,
          snapshot: {
            workspace: { ...state.workspace },
            agent: { agent: { ...state.agents[0] } },
          },
        };
      }
      return true;
    },
  }));
  assert.equal(result.status, "partial", JSON.stringify(result));
  assert.equal(result.reason, "session_manual_change");
  assert.equal(result.workspaceUpdated, true);
  assert.equal(result.sessionUpdated, false);
  assert.deepEqual(state.writes, ["修复登录问题"]);
  assert.deepEqual(state.sessionWrites, []);
  assert.equal(state.workspace.title, "修复登录问题");
  assert.equal(state.agents[0].title, "授权期间手动改的会话");
});

function previewForApply(scope) {
  return {
    workspaceId: "w1",
    agentId: "a1",
    scope,
    workspaceOriginal: scope === "session" ? null : "Extend workspace usage plugin",
    sessionOriginal: scope === "workspace" ? null : "Extend workspace usage plugin",
    proposed: "修复登录问题",
    maxChars: 40,
  };
}

test("R7: explicit apply keeps a manual workspace rename made during the final authorization wait", async () => {
  const state = makeState();
  state.agents = [makeAgent()];
  let checks = 0;
  const result = await applyTitlePreview({
    paseo: makePaseo(state),
    settings: settingsSchema.parse({}),
    preview: previewForApply("workspace"),
    title: "修复登录问题",
    claims: new Set(),
    agentClaims: new Set(),
    renameSession: async () => ({ ok: true }),
    isAuthorized: async () => {
      checks += 1;
      if (checks === 2) {
        state.workspace.title = "应用授权期间手动改的工作区";
        return { ok: true, snapshot: { workspace: { ...state.workspace } } };
      }
      return true;
    },
  });
  assert.equal(result.status, "skipped", JSON.stringify(result));
  assert.equal(result.reason, "manual_change");
  assert.equal(result.workspaceUpdated, false);
  assert.deepEqual(state.writes, []);
  assert.equal(state.workspace.title, "应用授权期间手动改的工作区");
});

test("R7: explicit apply keeps a manual session rename made during the final authorization wait", async () => {
  const state = makeState();
  state.agents = [makeAgent()];
  let checks = 0;
  const result = await applyTitlePreview({
    paseo: makePaseo(state),
    settings: settingsSchema.parse({}),
    preview: previewForApply("session"),
    title: "修复登录问题",
    claims: new Set(),
    agentClaims: new Set(),
    renameSession: async (agentId, title) => {
      state.sessionWrites.push(title);
      state.agents.find((entry) => entry.id === agentId).title = title;
      return { ok: true };
    },
    isAuthorized: async () => {
      checks += 1;
      if (checks === 2) {
        state.agents[0].title = "应用授权期间手动改的会话";
        return { ok: true, snapshot: { agent: { agent: { ...state.agents[0] } } } };
      }
      return true;
    },
  });
  assert.equal(result.status, "skipped", JSON.stringify(result));
  assert.equal(result.reason, "session_manual_change");
  assert.equal(result.sessionUpdated, false);
  assert.deepEqual(state.sessionWrites, []);
  assert.equal(state.agents[0].title, "应用授权期间手动改的会话");
});

test("R7: explicit apply keeps its verified workspace write when the session changes during the session authorization wait", async () => {
  const state = makeState();
  state.agents = [makeAgent()];
  let checks = 0;
  const result = await applyTitlePreview({
    paseo: makePaseo(state),
    settings: settingsSchema.parse({}),
    preview: previewForApply("both"),
    title: "修复登录问题",
    claims: new Set(),
    agentClaims: new Set(),
    renameSession: async (agentId, title) => {
      state.sessionWrites.push(title);
      state.agents.find((entry) => entry.id === agentId).title = title;
      return { ok: true };
    },
    isAuthorized: async () => {
      checks += 1;
      if (checks === 3) {
        state.agents[0].title = "应用授权期间手动改的会话";
        return {
          ok: true,
          snapshot: {
            workspace: { ...state.workspace },
            agent: { agent: { ...state.agents[0] } },
          },
        };
      }
      return true;
    },
  });
  assert.equal(result.status, "partial", JSON.stringify(result));
  assert.equal(result.reason, "session_manual_change");
  assert.equal(result.workspaceUpdated, true);
  assert.equal(result.sessionUpdated, false);
  assert.deepEqual(state.writes, ["修复登录问题"]);
  assert.deepEqual(state.sessionWrites, []);
  assert.equal(state.workspace.title, "修复登录问题");
  assert.equal(state.agents[0].title, "应用授权期间手动改的会话");
});
