import "./client-env.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createCumulativeHub } from "../../client/metrics/cumulative-hub.ts";
import { cumulativeQueryOptions, CUMULATIVE_ERROR_RETRY_MS } from "../../client/metrics/use-cumulative.ts";
import {
  mountedUsagePass,
  recentUsageReadEnabled,
  readWorkspaceUsagePass,
  rememberUsagePass,
  workspaceUsageIdentityQueryKey,
  workspaceUsageQueryKey,
} from "../../client/metrics/use-usage.ts";
import { startPillRuntime } from "../../client/metrics/pill-runtime.ts";
import { createSharedStore } from "../../client/metrics/shared-store.ts";
import { scopeQueryKey } from "../../shared/metrics/scope.ts";

const HOST = "host_mount";
const WS = "wks_mount";
const scope = {
  enabled: true, workspaceIds: [WS], allWorkspaces: false,
  codexHomeConfigured: true, error: null,
};
const reply = (rate) => ({
  workspaceId: WS, inputTokens: 100, cachedInputTokens: 98, covered: 1, eligible: 1,
  missing: 0, unavailable: 0, rate, error: null, latestSamples: [], recentTurn: null,
  turns: { sessions: 1, completed: 1, speedSamples: 0, firstTokenSamples: 0,
    outputTokens: 0, elapsedMs: 0, firstTokenTotalMs: 0 },
});

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
};

/** The real query the composer pill mounts, driven by a real QueryObserver. */
function mount(input) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const observer = new QueryObserver(client, cumulativeQueryOptions(input));
  const seen = [];
  const unsubscribe = observer.subscribe((result) => seen.push(result));
  const stop = () => {
    unsubscribe();
    observer.destroy();
    client.clear();
  };
  return { client, observer, seen, stop };
}

test("a mounting pill whose first cumulative read fails retries itself and fills 97.6% with no panel", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const hub = createCumulativeHub();
  let calls = 0;
  const run = () => {
    calls += 1;
    // The connection is not settled yet: the very first read is rejected.
    if (calls === 1) return Promise.reject(new Error("connection not ready"));
    return Promise.resolve(reply(0.976));
  };
  const { seen, stop } = mount({
    hostId: HOST,
    workspaceId: WS,
    agentIds: ["a"],
    enabled: true,
    scopeKey: scopeQueryKey(scope),
    settingsRevision: 0,
    workspaceRevision: 0,
    hub,
    run,
  });
  t.after(stop);

  await flush();
  assert.equal(calls, 1, "the mount issues exactly one read");
  assert.equal(seen.at(-1).status, "error", "and the failed read is visible as an error");
  assert.match(seen.at(-1).error.message, /connection not ready/);
  assert.equal(hub.read(WS)?.error, "累计用量读取失败", "the label leaves … for a real reason");

  // Nothing else happens: no member change, no panel, no manual refresh. Only
  // this workspace's query retries itself, once the failure interval passes.
  t.mock.timers.tick(CUMULATIVE_ERROR_RETRY_MS - 1);
  await flush();
  assert.equal(calls, 1, "it does not spin faster than the error interval");
  t.mock.timers.tick(1);
  await flush();
  assert.equal(calls, 2, "the failed read is re-issued on its own");
  assert.equal(seen.at(-1).status, "success");
  assert.equal(seen.at(-1).data.rate, 0.976);
  assert.deepEqual(hub.read(WS), { rate: 0.976, error: null }, "the label now shows 97.6%");

  // A successful read stops the retry loop: the interval reports false.
  t.mock.timers.tick(CUMULATIVE_ERROR_RETRY_MS * 4);
  await flush();
  assert.equal(calls, 2, "no periodic polling once a reading exists");
});

test("a cold query recovers from an empty startup reply without reopening the pill", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const hub = createCumulativeHub();
  const requests = [];
  const { stop } = mount({
    hostId: HOST,
    workspaceId: WS,
    agentIds: ["a"],
    enabled: true,
    scopeKey: scopeQueryKey(scope),
    settingsRevision: 0,
    workspaceRevision: 0,
    hub,
    async run({ refresh }) {
      requests.push(refresh);
      return refresh ? reply(0.976) : { ...reply(null), covered: 0, missing: 1 };
    },
  });
  t.after(stop);

  await flush();
  assert.equal(hub.read(WS)?.rate, null);
  assert.deepEqual(requests, [false]);
  t.mock.timers.tick(CUMULATIVE_ERROR_RETRY_MS);
  await flush();
  assert.deepEqual(requests, [false, true]);
  assert.deepEqual(hub.read(WS), { rate: 0.976, error: null });

  t.mock.timers.tick(CUMULATIVE_ERROR_RETRY_MS * 4);
  await flush();
  assert.equal(requests.length, 2);
});

test("a workspace with no usable samples stops retrying after startup", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const hub = createCumulativeHub();
  const requests = [];
  const { stop } = mount({
    hostId: HOST,
    workspaceId: WS,
    agentIds: ["a"],
    enabled: true,
    scopeKey: scopeQueryKey(scope),
    settingsRevision: 0,
    workspaceRevision: 0,
    hub,
    async run({ refresh }) {
      requests.push(refresh);
      return { ...reply(null), error: "当前工作区没有可确认的 Codex 或 Claude 会话" };
    },
  });
  t.after(stop);

  await flush();
  for (let i = 0; i < 5; i += 1) {
    t.mock.timers.tick(CUMULATIVE_ERROR_RETRY_MS);
    await flush();
  }
  assert.deepEqual(requests, [false, true, true]);
  assert.equal(hub.read(WS)?.error, "当前工作区没有可确认的 Codex 或 Claude 会话");
});

test("disabled settings or an out-of-allowlist workspace never reads or retries", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const hub = createCumulativeHub();
  let calls = 0;
  const run = () => {
    calls += 1;
    return Promise.reject(new Error("must not be called"));
  };
  const options = {
    hostId: HOST,
    workspaceId: WS,
    agentIds: ["a"],
    scopeKey: scopeQueryKey({ ...scope, enabled: false }),
    settingsRevision: 0,
    workspaceRevision: 0,
    hub,
    run,
  };
  const { seen, stop } = mount({ ...options, enabled: false });
  t.after(stop);
  await flush();
  t.mock.timers.tick(CUMULATIVE_ERROR_RETRY_MS * 3);
  await flush();
  assert.equal(calls, 0);
  assert.equal(seen.length, 0, "a gated query produces no request and no retry");
});

test("a retry of a failed read bypasses the server cache and stays on this workspace's key", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const hub = createCumulativeHub();
  const requests = [];
  let calls = 0;
  const run = (input) => {
    calls += 1;
    requests.push(input);
    if (calls === 1) return Promise.reject(new Error("transient"));
    return Promise.resolve(reply(0));
  };
  const { client, seen, stop } = mount({
    hostId: HOST,
    workspaceId: WS,
    agentIds: ["a"],
    enabled: true,
    scopeKey: scopeQueryKey(scope),
    settingsRevision: 0,
    workspaceRevision: 0,
    hub,
    run,
    bypassCache: true,
  });
  t.after(stop);
  await flush();
  t.mock.timers.tick(CUMULATIVE_ERROR_RETRY_MS);
  await flush();

  assert.equal(calls, 2);
  assert.deepEqual(requests.map(({ workspaceId, agentIds, refresh }) => ({ workspaceId, agentIds, refresh })),
    [{ workspaceId: WS, agentIds: ["a"], refresh: true },
      { workspaceId: WS, agentIds: ["a"], refresh: true }],
    "every read stays in the target workspace and honours the cache bypass");
  assert.equal(seen.at(-1).data.rate, 0);
  assert.deepEqual(hub.read(WS), { rate: 0, error: null }, "a real zero is a reading, not a failure");
  const cacheKeys = client.getQueryCache().getAll().map((query) => query.queryKey);
  assert.equal(cacheKeys.length, 1, "one cache entry, not one per attempt");
  assert.equal(cacheKeys[0][0], "workspace-metrics-cumulative");
  assert.equal(cacheKeys[0][2], WS, "and it belongs to the mounted workspace only");
});

test("a closed runtime stream no longer masks the popover's own settings event", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const { createSharedStore, publishPanelScope } = await import("../../client/metrics/shared-store.ts");
  const { cumulativeReadEnabled } = await import("../../client/metrics/use-cumulative.ts");

  const shared = createSharedStore();
  const placeholder = {
    enabled: false, workspaceIds: [], allWorkspaces: false,
    codexHomeConfigured: false, error: "设置订阅已关闭",
  };
  shared.setScope(placeholder, "failed");

  let calls = 0;
  const hub = createCumulativeHub();
  const read = (scope) => mount({
    hostId: HOST,
    workspaceId: WS,
    agentIds: ["a"],
    enabled: cumulativeReadEnabled(scope, WS),
    scopeKey: scopeQueryKey(scope),
    settingsRevision: shared.revision(),
    workspaceRevision: shared.workspaceRevision(WS),
    hub,
    run: async () => { calls += 1; return reply(0.976); },
  });

  // With only the runtime's failed placeholder, the popover reads nothing.
  const gated = read(shared.scope());
  t.after(gated.stop);
  await flush();
  assert.equal(calls, 0, "a failed placeholder alone gates the read off");

  // The panel's own subscription then delivers usable settings, which is what
  // the user reaches by simply opening the popover (no other action). The
  // panel hands it to the runtime, so the shared scope itself becomes usable.
  publishPanelScope(shared, { ...scope });
  const live = read(shared.scope());
  t.after(live.stop);
  await flush();
  assert.equal(calls, 1, "opening the popover still issues the real read");
  assert.equal(live.observer.getCurrentResult().data.rate, 0.976);
  assert.deepEqual(hub.read(WS), { rate: 0.976, error: null },
    "and the composer pill shows it too");
});

test("a second close is not bridged by the panel's previous event", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const { createSharedStore, publishPanelScope } = await import("../../client/metrics/shared-store.ts");
  const { cumulativeReadEnabled } = await import("../../client/metrics/use-cumulative.ts");

  const shared = createSharedStore();
  const placeholder = {
    enabled: false, workspaceIds: [], allWorkspaces: false,
    codexHomeConfigured: false, error: "设置订阅已关闭",
  };
  shared.setScope(placeholder, "failed");
  const panelEvent = { ...scope };
  publishPanelScope(shared, panelEvent);
  assert.equal(cumulativeReadEnabled(shared.scope(), WS), true,
    "the panel's own event enables the read");

  // The runtime's stream closes again. The earlier event is history, not a
  // live setting: the cumulative read must gate off until a new event lands,
  // and the popover's stale copy must not be reused in its place.
  shared.setScope(placeholder, "failed");
  // This is exactly what the removed `localScope` fallback would have done:
  // keep reading the old allowlist until the panel's stream speaks again.
  assert.equal(cumulativeReadEnabled(panelEvent, WS), true,
    "the removed fallback would have read the old allowlist");
  assert.equal(cumulativeReadEnabled(shared.scope(), WS), false,
    "a second close gates the read instead of reviving the old allowlist");
  assert.equal(shared.scopeStatus(), "failed");

  // A fresh event from the panel's own stream is what turns it back on.
  publishPanelScope(shared, { ...scope });
  assert.equal(cumulativeReadEnabled(shared.scope(), WS), true);
  assert.equal(shared.scopeStatus(), "live");
});

test("opening the panel after the pill read shares its key instead of reading twice", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const { createSharedStore, publishPanelScope } = await import("../../client/metrics/shared-store.ts");
  const { cumulativeReadEnabled } = await import("../../client/metrics/use-cumulative.ts");

  const shared = createSharedStore();
  const hub = createCumulativeHub();
  // The runtime's settings stream closed and left its placeholder.
  shared.setScope({
    enabled: false, workspaceIds: [], allWorkspaces: false,
    codexHomeConfigured: false, error: "设置订阅已关闭",
  }, "failed");

  // The pill mounted first, with no scope: nothing to read yet.
  let calls = 0;
  const options = () => {
    const scope = shared.scope();
    return {
      hostId: HOST,
      workspaceId: WS,
      agentIds: ["a"],
      enabled: cumulativeReadEnabled(scope, WS),
      scopeKey: scopeQueryKey(scope),
      settingsRevision: shared.revision(),
      workspaceRevision: shared.workspaceRevision(WS),
      hub,
      run: async () => { calls += 1; return reply(0.976); },
    };
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const pill = new QueryObserver(client, cumulativeQueryOptions(options()));
  const seen = [];
  pill.subscribe((result) => seen.push(result));
  t.after(() => { pill.destroy(); client.clear(); });
  await flush();
  assert.equal(calls, 0, "a failed placeholder gates the pill off");

  // The panel's own stream delivers the real settings while the pill is
  // mounted. One generation, and both surfaces now share that key.
  publishPanelScope(shared, { ...scope });
  pill.setOptions(cumulativeQueryOptions(options()));
  t.mock.timers.tick(0);
  await flush();
  assert.equal(calls, 1, "the pill reads once for the panel's settings");

  const popover = new QueryObserver(client, cumulativeQueryOptions(options()));
  popover.subscribe(() => {});
  t.after(() => popover.destroy());
  t.mock.timers.tick(0);
  await flush();
  assert.equal(calls, 1, "opening the popover observes the same cached query");
  const popoverData = popover.getCurrentResult().data;
  assert.equal(popoverData.rate, 0.976, "the popover already holds the pill's reading");
  assert.deepEqual(seen.at(-1).data, popoverData, "both surfaces see the same cached reply");
  const cumulativeEntries = client.getQueryCache().getAll()
    .filter((query) => query.queryKey[0] === "workspace-metrics-cumulative");
  // The gated mount left one never-fetched placeholder key; the real reading is
  // one entry both surfaces observe — not one per surface.
  assert.equal(cumulativeEntries.filter((query) => query.state.data !== undefined).length, 1,
    "one fetched cumulative cache entry for the pill and the popover");
  assert.equal(cumulativeEntries.filter((query) => query.state.status === "error").length, 0);
});

test("201 members are not requested, not split, and never retried", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const hub = createCumulativeHub();
  let calls = 0;
  const ids = Array.from({ length: 201 }, (_, index) => `agent-${index}`);
  const { stop } = mount({
    hostId: HOST,
    workspaceId: WS,
    agentIds: ids,
    enabled: true,
    scopeKey: scopeQueryKey(scope),
    settingsRevision: 0,
    workspaceRevision: 0,
    hub,
    run: async () => {
      calls += 1;
      return reply(0.976);
    },
  });
  t.after(stop);
  await flush();
  t.mock.timers.tick(CUMULATIVE_ERROR_RETRY_MS * 4);
  await flush();
  assert.equal(calls, 0, "over-limit is never sent or split");
  assert.equal(hub.read(WS), undefined, "no gated query publishes a fake payload");
});

test("200 members are one normal request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const hub = createCumulativeHub();
  const ids = Array.from({ length: 200 }, (_, index) => `agent-${index}`);
  const requests = [];
  const { stop } = mount({
    hostId: HOST,
    workspaceId: WS,
    agentIds: ids,
    enabled: true,
    scopeKey: scopeQueryKey(scope),
    settingsRevision: 0,
    workspaceRevision: 0,
    hub,
    run: async (input) => {
      requests.push(input);
      return reply(0.976);
    },
  });
  t.after(stop);
  await flush();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].agentIds.length, 200);
});

test("two terminal turns keep a mounted panel updated through one recent read each, across the full follow-up window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const shared = createSharedStore();
  const hub = createCumulativeHub();
  const roundScope = { ...scope, workspaceIds: [WS] };
  const release = shared.claimSurface(WS);
  t.after(release);
  let runtimeCalls = 0;
  let agentHandlers = null;
  let settingsHandlers = null;
  const runtime = startPillRuntime({
    addPill({ agentId }) {
      return { update() {}, remove() {} };
    },
    openPanel() {},
    requestCumulative() {
      runtimeCalls += 1;
      return new Promise(() => {});
    },
    requestScope: () => new Promise(() => {}),
    subscribeAgents(handlers) {
      agentHandlers = handlers;
      return () => { agentHandlers = null; };
    },
    subscribeSettings(handlers) {
      settingsHandlers = handlers;
      return () => { settingsHandlers = null; };
    },
  }, hub, shared);
  t.after(() => runtime.dispose());
  const agent = (status, updatedAt) => ({ id: "a", workspaceId: WS, provider: "codex", status, updatedAt });
  settingsHandlers.next(roundScope);
  agentHandlers.snapshot([agent("running", "2026-11-28T00:00:00Z")]);

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rates = [0.25, 0.6, 0.61, 0.62, 0.63, 0.74, 0.75];
  let panelCalls = 0;
  const options = () => cumulativeQueryOptions({
    hostId: HOST,
    workspaceId: WS,
    agentIds: ["a"],
    enabled: true,
    scopeKey: scopeQueryKey(roundScope),
    settingsRevision: shared.revision(),
    workspaceRevision: shared.workspaceRevision(WS),
    hub,
    run: async () => {
      const rate = rates[panelCalls];
      panelCalls += 1;
      return { ...reply(rate), workspaceId: WS };
    },
  });
  const observer = new QueryObserver(client, options());
  const unsubscribeObserver = observer.subscribe(() => {});
  const recentCalls = [];
  const recentOptions = () => ({
    queryKey: workspaceUsageQueryKey(HOST, WS, ["a"], shared.recentRevision(WS)),
    enabled: true,
    retry: false,
    queryFn: async () => {
      recentCalls.push(shared.recentRevision(WS));
      return new Map();
    },
  });
  const recentObserver = new QueryObserver(client, recentOptions());
  const unsubscribeRecent = recentObserver.subscribe(() => {});
  const unsubscribeShared = shared.subscribe(() => {
    observer.setOptions(options());
    recentObserver.setOptions(recentOptions());
  });
  t.after(() => {
    unsubscribeShared();
    unsubscribeRecent();
    unsubscribeObserver();
    recentObserver.destroy();
    observer.destroy();
    client.clear();
  });

  await flush();
  assert.equal(panelCalls, 1);
  assert.equal(recentCalls.length, 1, "the recent query reads once for the initial member set");
  assert.equal(hub.read(WS)?.rate, 0.25);

  agentHandlers.snapshot([agent("idle", "2026-11-28T00:01:00Z")]);
  t.mock.timers.tick(1_200);
  await flush();
  assert.equal(shared.recentRevision(WS), 1);
  assert.equal(shared.workspaceRevision(WS), 1);
  assert.equal(runtimeCalls, 0, "the mounted surface owns the read");
  assert.equal(panelCalls, 2, "one cumulative read per finished turn");
  assert.deepEqual(recentCalls, [0, 1], "the recent query moves once with the terminal turn");
  assert.equal(hub.read(WS)?.rate, 0.6);

  // The complete follow-up window: cumulative keeps its three delayed reads,
  // but the recent pass stays on the one terminal revision.
  t.mock.timers.tick(1_200);
  await flush();
  t.mock.timers.tick(1_200);
  await flush();
  t.mock.timers.tick(5_000);
  await flush();
  assert.equal(shared.recentRevision(WS), 1, "delayed cumulative follow-ups never re-scan recent");
  assert.equal(shared.workspaceRevision(WS), 3, "the follow-up chain completes its three reads");
  assert.equal(shared.manualRevision(WS), 0, "terminal follow-ups never move the manual detail revision");
  assert.equal(panelCalls, 4, "one cumulative read per follow-up revision");
  assert.deepEqual(recentCalls, [0, 1], "no cumulative follow-up re-issued the recent query");

  agentHandlers.snapshot([agent("running", "2026-11-28T00:02:00Z")]);
  agentHandlers.snapshot([agent("idle", "2026-11-28T00:05:00Z")]);
  t.mock.timers.tick(1_200);
  await flush();
  t.mock.timers.tick(1_200);
  await flush();
  t.mock.timers.tick(1_200);
  await flush();
  t.mock.timers.tick(5_000);
  await flush();
  assert.equal(shared.recentRevision(WS), 2);
  assert.equal(shared.workspaceRevision(WS), 6);
  assert.equal(panelCalls, 7, "no duplicate cumulative read for an unchanged member set");
  assert.deepEqual(recentCalls, [0, 1, 2], "one recent read per round, no duplicate");
  assert.equal(hub.read(WS)?.rate, 0.75, "the second turn lands without a manual refresh");
});

test("201 members disable recent reads in the hook helper, 200 stay enabled", () => {
  const ids = (count) => Array.from({ length: count }, (_, index) => `agent-${index}`);
  assert.equal(recentUsageReadEnabled(ids(0)), false);
  assert.equal(recentUsageReadEnabled(ids(200)), true);
  assert.equal(recentUsageReadEnabled(ids(201)), false);
});

test("the mounted success memory survives GC per identity, ignores aborts, and never revives gone", () => {
  const a = new Map([["a", { state: "fresh", cacheSample: { input: 1000, cached: 680 } }]]);
  const b = new Map([["a", { state: "fresh", cacheSample: { input: 1000, cached: 870 } }]]);
  const kept = rememberUsagePass(null, "k1", a, 1, false);
  assert.equal(mountedUsagePass(kept, "k1"), a, "same host + workspace + member identity keeps 68% after cache GC");
  assert.equal(mountedUsagePass(kept, "k2"), undefined, "a changed member set clears it");
  const ignored = rememberUsagePass(kept, "k1", b, 2, true);
  assert.equal(ignored, kept, "an aborted old pass cannot overwrite the newer success");
  const newer = rememberUsagePass(kept, "k1", b, 2, false);
  assert.equal(mountedUsagePass(newer, "k1").get("a").cacheSample.cached, 870);
  const late = rememberUsagePass(newer, "k1", a, 1, false);
  assert.equal(late, newer, "a delayed older revision cannot replace the newer one");
  const gone = new Map([["a", { state: "gone", cacheSample: null }]]);
  const rememberedGone = rememberUsagePass(newer, "k1", gone, 3, false);
  assert.equal(mountedUsagePass(rememberedGone, "k1").get("a").state, "gone");
});

test("an aborted old pass cannot overwrite the newer pass, and a failure keeps only its own identity", async () => {
  const fresh = { usage: { inputTokens: 870, cachedInputTokens: 760, outputTokens: 1, contextWindowUsedTokens: 1, contextWindowMaxTokens: 2 }, cacheSample: { input: 1000, cached: 870 }, kind: "codex", state: "fresh" };
  const oldPass = new AbortController();
  const result = await readWorkspaceUsagePass({
    hostId: HOST,
    workspaceId: WS,
    agentIds: ["a"],
    signal: oldPass.signal,
    readAgent: async () => {
      oldPass.abort();
      return { result: { agent: { provider: "codex" } }, workspaceId: WS, archivedAt: null, lastUsage: { inputTokens: 400, cachedInputTokens: 160, outputTokens: 1, contextWindowUsedTokens: 1, contextWindowMaxTokens: 2 } };
    },
  });
  assert.equal(result.aborted, true, "the late 40% pass reports that it was superseded");
  assert.equal(result.snapshots.get("a").cacheSample.cached, 160);

  // A transient failure carries the same identity's successful snapshot as stale.
  const failed = await readWorkspaceUsagePass({
    hostId: HOST,
    workspaceId: WS,
    agentIds: ["a"],
    signal: new AbortController().signal,
    readAgent: async () => { throw new Error("transient"); },
    previous: new Map([["a", fresh]]),
  });
  assert.equal(failed.aborted, false);
  assert.equal(failed.snapshots.get("a").state, "stale");
  assert.equal(failed.snapshots.get("a").cacheSample.cached, 870, "the 87% reading survives a failed refresh");

  // A gone session is a real absence: a later transient error must not revive it.
  const gone = await readWorkspaceUsagePass({
    hostId: HOST,
    workspaceId: WS,
    agentIds: ["a"],
    signal: new AbortController().signal,
    readAgent: async () => { throw new Error("transient"); },
    previous: new Map([["a", { usage: null, cacheSample: null, kind: null, state: "gone" }]]),
  });
  assert.equal(gone.snapshots.get("a").state, "gone");
  assert.equal(gone.snapshots.get("a").cacheSample, null);
});

test("a refresh revision changes the recent key but keeps one stable member-set identity", () => {
  const at0 = workspaceUsageQueryKey(HOST, WS, ["b", "a"], 0);
  const at1 = workspaceUsageQueryKey(HOST, WS, ["a", "b"], 1);
  assert.notDeepEqual(at0, at1);
  assert.deepEqual(
    workspaceUsageIdentityQueryKey(HOST, WS, ["b", "a"]),
    workspaceUsageIdentityQueryKey(HOST, WS, ["a", "b"]),
    "same host + workspace + sorted members carries the last success across a refresh",
  );
  assert.notDeepEqual(
    workspaceUsageIdentityQueryKey(HOST, WS, ["a", "b"]),
    workspaceUsageIdentityQueryKey(HOST, WS, ["a"]),
    "a changed member set never reuses an old row",
  );
});
