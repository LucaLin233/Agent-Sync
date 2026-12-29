import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as React from "react";
import { useSubscription } from "@getpaseo/plugin/client";

// The panel imports the real 0.23.0 useSubscription hook. A tiny hook runtime
// drives React's current dispatcher so the installed hook's asynchronous
// effect/ready timing is what the panel actually runs against.
const SOURCE = ts.transpileModule(
  readFileSync(new URL("../../client/titles/regenerate.tsx", import.meta.url), "utf8"),
  {
    fileName: "client/titles/regenerate.tsx",
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  },
).outputText;

const internals = React.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

function createPanelRuntime({ invoke }) {
  let stateSlots = [];
  let refSlots = [];
  let effectSlots = [];
  let memoSlots = [];
  let cursor = 0;
  let rendering = false;
  let dirty = false;
  let mounted = true;
  let tree = null;
  let rpcContext = null;

  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in stateSlots)) stateSlots[index] = typeof initial === "function" ? initial() : initial;
      const setState = (next) => {
        if (!mounted) return;
        const value = typeof next === "function" ? next(stateSlots[index]) : next;
        if (Object.is(value, stateSlots[index])) return;
        stateSlots[index] = value;
        schedule();
      };
      return [stateSlots[index], setState];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in refSlots)) refSlots[index] = { current: initial };
      return refSlots[index];
    },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = effectSlots[index];
      const changed = !previous || !deps || !previous.deps || deps.length !== previous.deps.length ||
        deps.some((value, position) => !Object.is(value, previous.deps[position]));
      if (changed) {
        effectSlots[index] = { effect, deps, pending: true, cleanup: previous?.cleanup };
      }
    },
    useCallback(callback, deps) {
      const index = cursor++;
      const previous = memoSlots[index];
      if (previous && previous.deps && deps && deps.length === previous.deps.length &&
        deps.every((value, position) => Object.is(value, previous.deps[position]))) {
        return previous.value;
      }
      memoSlots[index] = { value: callback, deps };
      return callback;
    },
    useMemo(factory, deps) {
      const index = cursor++;
      const previous = memoSlots[index];
      if (previous && previous.deps && deps && deps.length === previous.deps.length &&
        deps.every((value, position) => Object.is(value, previous.deps[position]))) {
        return previous.value;
      }
      const value = factory();
      memoSlots[index] = { value, deps };
      return value;
    },
    useContext() {
      return rpcContext;
    },
  };
  internals.H = hooks;

  const jsx = (type, props) => ({ type, props: props ?? {} });
  const jsxRuntime = { jsx, jsxs: jsx, Fragment: "Fragment" };
  const parts = {
    Feedback: "Feedback",
    OptionCard: "OptionCard",
    PanelHeader: "PanelHeader",
    SurfaceCard: "SurfaceCard",
  };
  const colors = {
    foreground: "#fff", foregroundMuted: "#aaa", border: "#333", surface1: "#111", surface2: "#222",
    statusWarning: "#fa0", statusSuccess: "#0f0", statusDanger: "#f00",
  };
  const toolbox = {
    actionPalette: () => ({ action: "#08f", actionText: "#fff", mark: "#08f" }),
    toolboxColors: () => colors,
    TYPE: { md: 16, sm: 13, xs: 12, reading: 18 },
  };
  const useRpc = (contract) => hooks.useCallback(async (input) => {
    const output = await invoke(contract.name, input);
    return contract.output.parseAsync(output);
  }, [contract]);
  const pluginClient = {
    useSubscription,
    useRpc,
    useWorkspace: (_id, selector) => selector({ title: "当前标题", lastPromptAt: null }),
  };

  let moduleExports = {};
  let dynamic = null;
  const requireFn = (id) => {
    switch (id) {
      case "react": return React;
      case "react/jsx-runtime": return jsxRuntime;
      case "react-native": return { Pressable: "Pressable", ScrollView: "ScrollView", View: "View" };
      case "../fonts/text": return { Text: "Text", TextInput: "TextInput" };
      case "../ui/parts": return parts;
      case "../ui/toolbox": return toolbox;
      case "@getpaseo/plugin/client": return pluginClient;
      case "../../shared/titles/rpc": return dynamic.rpc;
      case "./caller-subscription.ts": return dynamic.callerSubscription;
      case "./partial-result.ts": return dynamic.partialResult;
      default: throw new Error(`unexpected import ${id}`);
    }
  };

  const runEffects = () => {
    for (let index = 0; index < effectSlots.length; index += 1) {
      const slot = effectSlots[index];
      if (!slot?.pending) continue;
      slot.pending = false;
      if (typeof slot.cleanup === "function") slot.cleanup();
      slot.cleanup = undefined;
      const cleanup = slot.effect();
      if (typeof cleanup === "function") slot.cleanup = cleanup;
    }
  };
  const renderNow = () => {
    if (!mounted) return tree;
    if (rendering) {
      dirty = true;
      return tree;
    }
    rendering = true;
    do {
      dirty = false;
      cursor = 0;
      tree = moduleExports.ChineseTitlePanel({
        theme: { colors },
        layout: { compact: false },
        workspaceId: "w1",
      });
      runEffects();
    } while (dirty);
    rendering = false;
    return tree;
  };
  const schedule = () => {
    if (!mounted) return;
    if (rendering) {
      dirty = true;
      return;
    }
    renderNow();
  };
  const unmount = () => {
    mounted = false;
    for (const slot of effectSlots) {
      if (typeof slot?.cleanup === "function") slot.cleanup();
      if (slot) slot.cleanup = undefined;
    }
  };

  return {
    async mount({ rpc, callerSubscription, partialResult, context }) {
      dynamic = { rpc, callerSubscription, partialResult };
      rpcContext = context;
      const module = { exports: {} };
      new Function("require", "module", "exports", SOURCE)(requireFn, module, module.exports);
      moduleExports = module.exports;
      renderNow();
      await flush();
    },
    rerender: renderNow,
    unmount,
    tree: () => tree,
  };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  visit(node);
  const children = node.props?.children;
  if (Array.isArray(children)) for (const child of children) walk(child, visit);
  else walk(children, visit);
}

function findPressable(tree, label) {
  let found = null;
  walk(tree, (node) => {
    if (!found && node.type === "Pressable" && node.props?.accessibilityLabel === label) found = node;
  });
  return found;
}

function findPressableStarting(tree, prefix) {
  let found = null;
  walk(tree, (node) => {
    if (!found && node.type === "Pressable" && typeof node.props?.accessibilityLabel === "string" &&
      node.props.accessibilityLabel.startsWith(prefix)) found = node;
  });
  return found;
}

function textOf(tree) {
  const values = [];
  walk(tree, (node) => {
    if (node.type === "Text" && typeof node.props?.children === "string") values.push(node.props.children);
  });
  return values.join(" | ");
}

async function mountPanel({ startResult = { status: "started", jobId: "j1" }, sessions } = {}) {
  const subscriptions = [];
  const calls = { start: [], status: [], sessions: 0 };
  let sessionSequence = 0;
  const invoke = async (method, input) => {
    if (method === "chinese-titles.workspace-sessions") {
      calls.sessions += 1;
      sessionSequence += 1;
      if (sessions) return await sessions(sessionSequence, input);
      return { outcome: "ok", sessions: [{ id: "a1", title: "会话一", lastActivityAt: null }] };
    }
    if (method === "chinese-titles.regeneration-status") return { status: "unknown" };
    if (method === "chinese-titles.regenerate-start") {
      calls.start.push(input);
      return startResult;
    }
    throw new Error(`unexpected RPC ${method}`);
  };
  const subscribe = (_method, input, observer) => {
    let active = true;
    const entry = {
      attempt: input.attempt,
      input,
      observer,
      resolveReady: null,
      resolve: null,
      emit(event) { if (active) observer.event(event); },
      close() { if (!active) return; active = false; observer.closed(); },
      release() { active = false; },
      resolveReady: null,
    };
    const ready = new Promise((resolve) => { entry.resolveReady = resolve; });
    const handle = () => { active = false; };
    handle.ready = ready;
    subscriptions.push(entry);
    return handle;
  };
  const rpc = await import("../../shared/titles/rpc.ts");
  const callerSubscription = await import("../../client/titles/caller-subscription.ts");
  const partialResult = await import("../../client/titles/partial-result.ts");
  const runtime = createPanelRuntime({ invoke });
  await runtime.mount({
    rpc,
    callerSubscription,
    partialResult,
    context: { invoke, subscribe },
  });
  return { runtime, subscriptions, calls, invoke };
}

test("R6 panel: a stale ready event for an older subscription attempt does not clear failures; the current attempt does and reloads a failed session list", async () => {
  let failSessions = true;
  const panel = await mountPanel({
    sessions: async () => (failSessions
      ? { outcome: "read_failed", sessions: [] }
      : { outcome: "ok", sessions: [{ id: "a1", title: "恢复后的会话", lastActivityAt: null }] }),
  });
  // Initial subscription attempt 0 becomes ready.
  assert.equal(panel.subscriptions.length, 1);
  assert.equal(panel.subscriptions[0].attempt, 0);
  panel.subscriptions[0].emit({ ready: true, attempt: 0 });
  panel.subscriptions[0].resolveReady();
  await flush();
  assert.equal(textOf(panel.runtime.tree()).includes("会话列表读取失败"), true);

  // Disconnect; the panel's 1s bounded reconnect advances to attempt 1.
  panel.subscriptions[0].close();
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  await flush();
  assert.equal(panel.subscriptions.length, 2);
  assert.equal(panel.subscriptions[1].attempt, 1);
  const beforeStale = panel.calls.sessions;
  // A late ready event that still carries attempt 0 cannot confirm attempt 1
  // or clear the failure count.
  panel.subscriptions[1].emit({ ready: true, attempt: 0 });
  panel.subscriptions[1].resolveReady();
  await flush();
  assert.equal(findPressableStarting(panel.runtime.tree(), "生成中文标题预览")?.props?.accessibilityState?.disabled, true,
    "an older ready event leaves the panel not ready");
  const retryStillAbsent = !findPressable(panel.runtime.tree(), "重新连接当前账户");

  // The event for the current attempt confirms the connection, clears failures,
  // and forces a reload of the failed session list.
  failSessions = false;
  panel.subscriptions[1].emit({ ready: true, attempt: 1 });
  await flush();
  assert.equal(retryStillAbsent, true);
  assert.ok(panel.calls.sessions > beforeStale, "the recovered connection reloaded sessions");
  const tree = panel.runtime.tree();
  assert.equal(textOf(tree).includes("会话列表读取失败"), false);
  assert.equal(findPressableStarting(tree, "生成中文标题预览")?.props?.accessibilityState?.disabled, false);
  const afterRecovery = panel.calls.sessions;
  // A repeated ready event for the already-recovered attempt and a ready list
  // is a no-op, so a transparent reconnect burst cannot cause a refresh loop.
  panel.subscriptions[1].emit({ ready: true, attempt: 1 });
  await flush();
  assert.equal(panel.calls.sessions, afterRecovery);
  panel.runtime.unmount();
});

test("R6 panel: consecutive failed subscriptions stop automatically at the limit, and the explicit retry button recovers with a new attempt", async () => {
  const { CALLER_RECONNECT_LIMIT } = await import("../../client/titles/caller-subscription.ts");
  const panel = await mountPanel();
  // Initial connect.
  panel.subscriptions[0].emit({ ready: true, attempt: 0 });
  panel.subscriptions[0].resolveReady();
  await flush();

  for (let round = 1; round <= CALLER_RECONNECT_LIMIT; round += 1) {
    const current = panel.subscriptions.at(-1);
    current.close();
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await flush();
    assert.equal(panel.subscriptions.length, round + 1, `subscription ${round}`);
    assert.equal(panel.subscriptions.at(-1).attempt, round);
  }
  // One more failure consumes the budget without arming another subscription.
  panel.subscriptions.at(-1).close();
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  await flush();
  assert.equal(panel.subscriptions.length, CALLER_RECONNECT_LIMIT + 1, "no automatic input after exhaustion");
  const afterExhausted = panel.subscriptions.length;
  await new Promise((resolve) => setTimeout(resolve, 200));
  await flush();
  assert.equal(panel.subscriptions.length, afterExhausted);
  let tree = panel.runtime.tree();
  assert.ok(findPressable(tree, "重新连接当前账户"), "the manual retry control appears");
  assert.equal(findPressableStarting(tree, "生成中文标题预览")?.props?.accessibilityState?.disabled, true);

  // The explicit retry advances exactly one attempt and a matching ready event
  // makes the panel usable again.
  findPressable(tree, "重新连接当前账户").props.onPress();
  await flush();
  assert.equal(panel.subscriptions.length, afterExhausted + 1);
  assert.equal(panel.subscriptions.at(-1).attempt, CALLER_RECONNECT_LIMIT + 1);
  panel.subscriptions.at(-1).emit({ ready: true, attempt: CALLER_RECONNECT_LIMIT + 1 });
  panel.subscriptions.at(-1).resolveReady();
  await flush();
  tree = panel.runtime.tree();
  assert.equal(findPressable(tree, "重新连接当前账户"), null);
  assert.equal(findPressableStarting(tree, "生成中文标题预览")?.props?.accessibilityState?.disabled, false);
  panel.runtime.unmount();
});

test("R6 panel: caller_unavailable advances to a new attempt while the old hook status is still live; only that attempt's ready event re-enables generation", async () => {
  const panel = await mountPanel({ startResult: { status: "error", reason: "caller_unavailable" } });
  panel.subscriptions[0].emit({ ready: true, attempt: 0 });
  panel.subscriptions[0].resolveReady();
  await flush();
  let tree = panel.runtime.tree();
  const generate = findPressableStarting(tree, "生成中文标题预览");
  assert.equal(generate?.props?.accessibilityState?.disabled, false);
  generate.props.onPress();
  await flush();
  tree = panel.runtime.tree();
  assert.equal(panel.subscriptions.length, 2, "the missing lease moved the input to attempt 1");
  assert.equal(panel.subscriptions[1].attempt, 1);
  // The hook's previous live status is still visible for this render, but it
  // belongs to attempt 0 and must not re-enable or clear this failure.
  assert.equal(findPressableStarting(tree, "生成中文标题预览")?.props?.accessibilityState?.disabled, true);
  assert.equal(findPressable(tree, "重新连接当前账户"), null, "one failure is not exhaustion");
  // A stale ready event for attempt 0 is ignored too.
  panel.subscriptions[1].emit({ ready: true, attempt: 0 });
  await flush();
  assert.equal(findPressableStarting(panel.runtime.tree(), "生成中文标题预览")?.props?.accessibilityState?.disabled, true);
  // The matching event confirms attempt 1 and makes the panel ready again.
  panel.subscriptions[1].emit({ ready: true, attempt: 1 });
  panel.subscriptions[1].resolveReady();
  await flush();
  assert.equal(findPressableStarting(panel.runtime.tree(), "生成中文标题预览")?.props?.accessibilityState?.disabled, false);
  panel.runtime.unmount();
});

test("R6 panel: a same-attempt ready event on the same subscription recovers a failed list without resubscribing or regenerating", async () => {
  let failSessions = true;
  const panel = await mountPanel({
    sessions: async () => (failSessions
      ? { outcome: "read_failed", sessions: [] }
      : { outcome: "ok", sessions: [{ id: "a1", title: "恢复后的会话", lastActivityAt: null }] }),
  });
  const first = panel.subscriptions[0];
  assert.equal(panel.subscriptions.length, 1);
  assert.equal(first.attempt, 0);
  first.emit({ ready: true, attempt: 0 });
  first.resolveReady();
  await flush();
  assert.equal(textOf(panel.runtime.tree()).includes("会话列表读取失败"), true);

  // 0.23.0 reconnects transparently: same handle, same attempt, no closed.
  failSessions = false;
  const before = panel.calls.sessions;
  first.emit({ ready: true, attempt: 0 });
  await flush();
  const tree = panel.runtime.tree();
  assert.equal(panel.subscriptions.length, 1, "no resubscription for the same attempt");
  assert.equal(panel.calls.sessions, before + 1, "exactly one refresh for the repeated ready event");
  assert.equal(textOf(tree).includes("会话列表读取失败"), false);
  assert.equal(textOf(tree).includes("恢复后的会话"), true);
  assert.equal(findPressableStarting(tree, "生成中文标题预览")?.props?.accessibilityState?.disabled, false);
  assert.equal(panel.calls.start.length, 0, "recovery does not generate on its own");
  panel.runtime.unmount();
});

test("R6 panel: a same-attempt ready during an in-flight list request refreshes once, discards the late failure, and does not duplicate the first load", async () => {
  let resolveFirst;
  let rejectFirst;
  let resolveSecond;
  let sessionCalls = 0;
  const firstList = new Promise((resolve, reject) => {
    resolveFirst = resolve;
    rejectFirst = reject;
  });
  const secondList = new Promise((resolve) => {
    resolveSecond = resolve;
  });
  const panel = await mountPanel({
    sessions: async () => {
      sessionCalls += 1;
      return sessionCalls === 1 ? firstList : secondList;
    },
  });
  assert.equal(panel.calls.sessions, 1, "initial list request is in flight");
  panel.subscriptions[0].emit({ ready: true, attempt: 0 });
  panel.subscriptions[0].resolveReady();
  await flush();
  assert.equal(panel.calls.sessions, 1, "the first ready event does not duplicate the initial load");
  assert.equal(panel.subscriptions.length, 1);

  // Transparent reconnect: same handle and attempt, second ready while the list request is still in flight.
  panel.subscriptions[0].emit({ ready: true, attempt: 0 });
  await flush();
  assert.equal(panel.calls.sessions, 2, "one refresh replaces the in-flight request");
  assert.equal(panel.subscriptions.length, 1);

  resolveSecond({ outcome: "ok", sessions: [{ id: "a1", title: "恢复后的会话", lastActivityAt: null }] });
  await flush();
  assert.equal(textOf(panel.runtime.tree()).includes("恢复后的会话"), true);

  // The old request fails late and must not overwrite the recovered list.
  rejectFirst(new Error("late failure"));
  await flush();
  let tree = panel.runtime.tree();
  assert.equal(textOf(tree).includes("会话列表读取失败"), false);
  assert.equal(textOf(tree).includes("恢复后的会话"), true);
  assert.equal(findPressableStarting(tree, "生成中文标题预览")?.props?.accessibilityState?.disabled, false);

  // A repeated ready with a ready list is a no-op, avoiding a refresh loop.
  panel.subscriptions[0].emit({ ready: true, attempt: 0 });
  await flush();
  assert.equal(panel.calls.sessions, 2);
  assert.equal(panel.subscriptions.length, 1);
  assert.equal(panel.calls.start.length, 0);

  findPressableStarting(panel.runtime.tree(), "生成中文标题预览").props.onPress();
  await flush();
  assert.equal(panel.calls.start.length, 1, "generation starts once when asked");
  panel.runtime.unmount();
});
