// 子任务等待工具：从工具入口验证用户场景（注入、归属、单轮、完成/失败/待审批/超时/取消）。
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

const HOOK = `
export async function resolve(specifier, context, next) {
  try { return await next(specifier, context); }
  catch (error) {
    if (specifier.startsWith(".") && !/\\.[cm]?[jt]sx?$/.test(specifier)) return next(specifier + ".ts", context);
    throw error;
  }
}`;
register(`data:text/javascript,${encodeURIComponent(HOOK)}`);

const {
  childWaitTool,
  shouldOfferChildWait,
  recordAgentCreation,
  recordTurnOutcome,
  resetChildEvidence,
  CHILD_WAIT_LABEL,
  PARENT_AGENT_LABEL,
} = await import("../server/child-wait.ts");

const T0 = Date.parse("2026-12-03T00:00:00.000Z");
const iso = (offset) => new Date(T0 + offset).toISOString();
const row = (turnId, type, text, offset) => ({
  turnId,
  timestamp: iso(offset),
  item: type === "assistant_message" ? { type, text } : { type, message: text },
});

const caller = { id: "parent-1", workspaceId: "ws-1", parentAgentId: null, provider: "codex-cchp", cwd: "/tmp", title: "p", background: false, metadata: {} };
const snapshot = (overrides = {}) => ({
  id: "child-1",
  status: "running",
  createdAt: iso(1000),
  labels: { "paseo.parent-agent-id": "parent-1", "paseo.parent-server-id": "srv-1" },
  archivedAt: null,
  activeTurn: { turnId: "child-turn-1", startedAt: iso(2000) },
  pendingPermissions: [],
  lastError: null,
  ...overrides,
});
const parentRows = [row("parent-turn-1", "user_message", "dispatch", 0)];
const childRows = [
  row("child-turn-1", "user_message", "work", 1000),
  row("child-turn-1", "assistant_message", "child final", 3000),
];
const signal = () => new AbortController().signal;

/** 假 SDK：refresh 依次返回 states，timeline 依次返回 rowsSeq。 */
function fakePaseo({ parentRows = [], rowsSeq = [childRows], states = [snapshot()], hasOlder = false }) {
  const calls = { subscriptions: 0, releases: 0, refetch: 0 };
  const listeners = new Set();
  let refreshes = 0;
  let reads = 0;
  let latest = null;
  const refresh = async () => {
    latest = snapshot(states[Math.min(refreshes, states.length - 1)]);
    refreshes += 1;
    return { agent: latest };
  };
  const parent = {
    address: { serverId: "srv-1", agentId: "parent-1" },
    activeTurn: { turnId: "parent-turn-1" },
    timeline: { async refetch() { return { entries: parentRows, hasOlder: false }; } },
  };
  const child = {
    id: "child-1",
    address: { serverId: "srv-1", agentId: "child-1" },
    get activeTurn() { return latest?.activeTurn ?? null; },
    current: () => latest,
    refresh,
    timeline: {
      async refetch() {
        calls.refetch += 1;
        const entries = rowsSeq[Math.min(reads, rowsSeq.length - 1)];
        reads += 1;
        return { entries, hasOlder };
      },
      subscribe(handler) {
        calls.subscriptions += 1;
        listeners.add(handler);
        const stop = () => { if (listeners.delete(handler)) calls.releases += 1; };
        return Object.assign(stop, { ready: Promise.resolve() });
      },
    },
  };
  const emit = (event) => { for (const listener of [...listeners]) listener({ agentId: "child-1", event }); };
  return {
    calls,
    emit,
    paseo: { agents: { ref: (id) => (id === "parent-1" ? parent : child) } },
  };
}

const run = (paseo, input = { agentId: "child-1" }, ctx = {}) =>
  childWaitTool.execute(input, { agent: caller, paseo, signal: signal(), ...ctx });

test.beforeEach(() => {
  resetChildEvidence();
  recordAgentCreation("child-1", "parent-1");
});

test("只给受管 provider 的交互式前台 opted-in 会话注入", () => {
  const config = { providers: ["codex-cchp"] };
  const on = { provider: "codex-cchp", purpose: "interactive", background: false, labels: { [CHILD_WAIT_LABEL]: "true" } };
  assert.equal(shouldOfferChildWait(config, on), true);
  assert.equal(shouldOfferChildWait(config, { ...on, purpose: "history" }), false);
  assert.equal(shouldOfferChildWait(config, { ...on, background: true }), false);
  assert.equal(shouldOfferChildWait(config, { ...on, provider: "other" }), false);
  assert.equal(shouldOfferChildWait(config, { ...on, labels: {} }), false);
  assert.equal(childWaitTool.name, "paseo_wait_child");
});

test("子任务先完成：返回本轮最终回复，不订阅", async () => {
  recordTurnOutcome("child-1", "child-turn-1", "completed");
  const { paseo, calls } = fakePaseo({ parentRows, states: [snapshot({ status: "idle", activeTurn: null })] });
  const out = await run(paseo);
  assert.equal(out.structuredContent.status, "completed");
  assert.equal(out.structuredContent.finalText, "child final");
  assert.equal(out.structuredContent.childTurnId, "child-turn-1");
  assert.equal(calls.subscriptions, 0);
  assert.equal(calls.refetch, 1);
});

test("等待期间完成：观察本轮终态后返回回复并释放", async () => {
  const { paseo, calls, emit } = fakePaseo({ parentRows, states: [snapshot(), snapshot({ status: "idle", activeTurn: null })] });
  const pending = run(paseo, { agentId: "child-1", timeoutMs: 5000 });
  await new Promise((resolve) => setImmediate(resolve));
  emit({ type: "turn_completed", turnId: "child-turn-1" });
  const out = await pending;
  assert.equal(out.structuredContent.status, "completed");
  assert.equal(out.structuredContent.finalText, "child final");
  assert.equal(calls.releases, 1);
});

test("短超时：子任务仍在运行，只结束观察并释放", async () => {
  const { paseo, calls } = fakePaseo({ parentRows, rowsSeq: [[row("child-turn-1", "user_message", "work", 1000)]] });
  const out = await run(paseo, { agentId: "child-1", timeoutMs: 1000 });
  assert.equal(out.structuredContent.status, "timeout");
  assert.equal(out.structuredContent.reason, "turn_still_running");
  assert.equal(calls.releases, 1);
});

test("失败与子轮取消：官方终态映射为 failed", async () => {
  for (const [event, reason] of [
    [{ type: "turn_failed", turnId: "child-turn-1", error: "boom" }, "turn_failed"],
    [{ type: "turn_canceled", turnId: "child-turn-1", reason: "interrupted" }, "turn_canceled"],
  ]) {
    resetChildEvidence();
    recordAgentCreation("child-1", "parent-1");
    const { paseo, emit } = fakePaseo({ parentRows, rowsSeq: [[row("child-turn-1", "assistant_message", "partial", 3000)]] });
    const pending = run(paseo);
    await new Promise((resolve) => setImmediate(resolve));
    emit(event);
    const out = await pending;
    assert.equal(out.structuredContent.status, "failed");
    assert.equal(out.structuredContent.reason, reason);
  }
});

test("待审批：运行前与观察中都返回 approval_required，不代答", async () => {
  const pendingNow = fakePaseo({ parentRows, states: [snapshot({ pendingPermissions: [{ id: "p1", name: "bash", kind: "tool" }] })] });
  const first = await run(pendingNow.paseo);
  assert.equal(first.structuredContent.status, "approval_required");
  assert.equal(first.structuredContent.permissionId, "p1");
  assert.equal(pendingNow.calls.subscriptions, 0);

  const during = fakePaseo({ parentRows, rowsSeq: [[row("child-turn-1", "user_message", "work", 1000)]] });
  const waiting = run(during.paseo);
  await new Promise((resolve) => setImmediate(resolve));
  during.emit({ type: "permission_requested", request: { id: "p-event", provider: "codex-cchp", name: "bash", kind: "tool" } });
  const out = await waiting;
  assert.equal(out.structuredContent.status, "approval_required");
  assert.equal(out.structuredContent.permissionId, "p-event");
  assert.equal(during.calls.releases, 1);
});

test("订阅建立后才出现待审批：ready 快照返回真实请求 ID", async () => {
  const { paseo, calls } = fakePaseo({
    parentRows,
    rowsSeq: [[row("child-turn-1", "user_message", "work", 1000)]],
    states: [snapshot(), snapshot({ pendingPermissions: [{ id: "p-snapshot", name: "bash", kind: "tool" }] })],
  });
  const out = await run(paseo);
  assert.equal(out.structuredContent.status, "approval_required");
  assert.equal(out.structuredContent.permissionId, "p-snapshot");
  assert.equal(calls.releases, 1);
});

test("ready 刷新同时含新 activeTurn 与待审批：先判换轮，不把新轮请求归给旧轮", async () => {
  const { paseo, calls } = fakePaseo({
    parentRows,
    rowsSeq: [[row("child-turn-1", "user_message", "work", 1000)]],
    states: [
      snapshot(),
      snapshot({
        activeTurn: { turnId: "child-turn-2", startedAt: iso(4000) },
        pendingPermissions: [{ id: "p-next-turn", name: "bash", kind: "tool" }],
      }),
    ],
  });
  const out = await run(paseo);
  assert.equal(out.structuredContent.status, "insufficient_evidence");
  assert.equal(out.structuredContent.reason, "interleaved_turn_started");
  assert.equal(out.structuredContent.permissionId, null);
  assert.equal(calls.releases, 1);
});

test("非直接子任务被拒且不读子时间线：无创建事实、创建父不符、旧 Agent、已改签离开调用者", async () => {
  const cases = [
    { setup: () => resetChildEvidence(), state: { status: "idle", activeTurn: null, createdAt: iso(-5000) } },
    { setup: () => { resetChildEvidence(); recordAgentCreation("child-1", "someone-else"); }, state: { status: "idle", activeTurn: null, createdAt: iso(-5000) } },
    { setup: () => recordAgentCreation("child-1", "parent-1"), state: { status: "idle", activeTurn: null, createdAt: iso(-5000) } },
    { setup: () => recordAgentCreation("child-1", "parent-1"), state: { status: "idle", activeTurn: null, labels: { [PARENT_AGENT_LABEL]: "someone-else" } } },
  ];
  for (const item of cases) {
    resetChildEvidence();
    item.setup();
    const { paseo, calls } = fakePaseo({ parentRows, states: [snapshot(item.state)] });
    const out = await run(paseo);
    assert.equal(out.structuredContent.status, "insufficient_evidence");
    assert.equal(calls.refetch, 0);
  }
});

test("旧回复不算本轮：派发后没有轮次时返回证据不足", async () => {
  const { paseo } = fakePaseo({
    parentRows,
    rowsSeq: [[row("old-turn", "assistant_message", "stale", -1000)]],
    states: [snapshot({ status: "idle", activeTurn: null })],
  });
  const out = await run(paseo);
  assert.equal(out.structuredContent.status, "insufficient_evidence");
  assert.equal(out.structuredContent.reason, "no_turn_since_dispatch");
});

test("多轮交错：观察前立即拒绝，不订阅", async () => {
  const { paseo, calls } = fakePaseo({
    parentRows,
    rowsSeq: [[row("child-turn-1", "assistant_message", "a", 1000), row("child-turn-2", "assistant_message", "b", 2000)]],
    states: [snapshot()],
  });
  const out = await run(paseo);
  assert.equal(out.structuredContent.status, "insufficient_evidence");
  assert.equal(out.structuredContent.reason, "multiple_turns_since_dispatch");
  assert.equal(calls.subscriptions, 0);
});

test("取消工具调用：结束观察并释放，不改变子任务", async () => {
  const controller = new AbortController();
  const { paseo, calls } = fakePaseo({ parentRows, rowsSeq: [[row("child-turn-1", "user_message", "work", 1000)]] });
  const pending = run(paseo, { agentId: "child-1" }, { signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  const out = await pending;
  assert.equal(out.structuredContent.status, "canceled_observation");
  assert.equal(calls.releases, 1);
});

test("没有官方终态：idle 加助手文本不算完成", async () => {
  const { paseo } = fakePaseo({ parentRows, states: [snapshot({ status: "idle", activeTurn: null })] });
  const out = await run(paseo);
  assert.equal(out.structuredContent.status, "insufficient_evidence");
  assert.equal(out.structuredContent.reason, "turn_outcome_unavailable");
});

test("订阅建立前已记录终态：ready 补读立即完成，不空等", async () => {
  recordTurnOutcome("child-1", "child-turn-1", "completed");
  const { paseo, calls } = fakePaseo({ parentRows, states: [snapshot(), snapshot({ status: "idle", activeTurn: null })] });
  const started = Date.now();
  const out = await run(paseo, { agentId: "child-1", timeoutMs: 120000 });
  assert.equal(out.structuredContent.status, "completed");
  assert.ok(Date.now() - started < 5000);
  assert.equal(calls.releases, 1);
});

test("断线恢复：结束观察并释放，不把丢失事件当结果", async () => {
  const { paseo, calls, emit } = fakePaseo({ parentRows, rowsSeq: [[row("child-turn-1", "user_message", "work", 1000)]] });
  const pending = run(paseo);
  await new Promise((resolve) => setImmediate(resolve));
  emit({ type: "subscription_restored" });
  const out = await pending;
  assert.equal(out.structuredContent.status, "observation_ended");
  assert.equal(calls.releases, 1);
});

test("复核只剩另一轮：轮次与观察目标不同时拒绝", async () => {
  const { paseo, emit } = fakePaseo({
    parentRows,
    rowsSeq: [[row("child-turn-1", "user_message", "work", 1000)], [row("child-turn-2", "assistant_message", "other", 4000)]],
    states: [snapshot(), snapshot({ status: "idle", activeTurn: null })],
  });
  const pending = run(paseo);
  await new Promise((resolve) => setImmediate(resolve));
  emit({ type: "turn_completed", turnId: "child-turn-1" });
  const out = await pending;
  assert.equal(out.structuredContent.status, "insufficient_evidence");
  assert.equal(out.structuredContent.reason, "observed_turn_changed");
});
