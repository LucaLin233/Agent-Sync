import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveSettingsStore } from "./support/settings-store.mjs";
import "./support/ts-resolve.mjs";

const { default: contribute } = await import("../index.server.ts");
const { wrapperPrompt } = await import("../server/roles.ts");
const { sessionInfoSchema } = await import("../shared/session-info.ts");
const store = resolveSettingsStore();

test("0.23.0 Hook 校验、设置热更新和并发首会话持久化核对", {
  skip: !store && "缺少本地 Paseo 运行时",
}, async (t) => {
  const { PluginHookHandlers } = await import(join(store, "../../lifecycle/index.js"));
  const hooks = new PluginHookHandlers(() => {});
  const handlers = new Map();
  const dir = await mkdtemp(join(tmpdir(), "paseo-guard-"));
  const checkout = join(import.meta.dirname, "../../..");
  const path = join(dir, "agent-setup.json");
  const previous = process.env.PASEO_AGENT_SETUP_CONFIG;
  t.after(async () => {
    if (previous === undefined) delete process.env.PASEO_AGENT_SETUP_CONFIG;
    else process.env.PASEO_AGENT_SETUP_CONFIG = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const provider = "codex-cchp";
  const providers = [provider, "codex-cch", "claude-cchp", "claude-cch"];
  await writeFile(path, JSON.stringify({ version: 1, providers, shared: { checkout } }));
  process.env.PASEO_AGENT_SETUP_CONFIG = path;
  let update;
  const cleanup = contribute({
    addHook: hooks.addHook, on: hooks.on,
    handle(contract, handler) { handlers.set(contract.name, handler); },
    registerSettings: () => ({
      read: async () => ({ status: "ready", revision: "0", values: {} }),
      subscribe(listener) { update = listener; return () => {}; },
    }),
  });
  t.after(cleanup);
  const meta = () => handlers.get("setup-metadata")({});
  assert.equal((await meta()).settings.roleGuard.enabled, false);
  const guard = { enabled: true, providers, diagnostics: false };
  update({ status: "ready", revision: "1", values: { roleGuard: guard } });
  assert.deepEqual((await meta()).settings.roleGuard, guard);
  const invoke = (name, value, api = {}) => hooks.invoke(name, name, value, api);
  const config = { provider, cwd: dir };
  const submit = (agent) => invoke("workspace.create.before", { source: { kind: "directory", path: dir }, agent });
  await assert.rejects(submit({ config, clientMessageId: "draft:initial-message" }), /workspace_profile_missing/);
  const create = (metadata, systemPrompt) => invoke("agent.create.before", {
    workspaceId: "wks_test", config: { ...config, systemPrompt }, metadata,
  });
  await create({});
  const open = (agentId, metadata, extra = {}, api = {}) => invoke("agent.open.before", {
    agentId, provider, metadata, workspaceId: "wks_test", reason: "create", purpose: "interactive",
    background: false, labels: {}, cwd: dir, title: null, tools: [], mcpServers: {}, env: {},
    capabilities: { mcpServers: false }, ...extra,
  }, api);
  const marked = { paseoAgentSetupDraft: "draft:abcdefgh" };
  await assert.rejects(open("missing", (await create(marked)).metadata), /workspace_profile_missing/);
  await open("bg", (await create(marked)).metadata, { background: true });
  await open("child", (await create(marked)).metadata, { labels: { "paseo.parent-agent-id": "parent" } });
  for (const extra of [{ callerAgentId: "parent" }, { background: true }]) {
    const metadata = { paseoAgentSetupDraft: "new-workspace:excluded" };
    await invoke("workspace.create.before", { source: { kind: "directory", path: dir },
      agent: { config, metadata, ...extra } });
    const created = await create(metadata);
    await assert.rejects(open("unrelated", created.metadata), /workspace_profile_missing/);
    await submit({ config, metadata, ...extra });
    await open("excluded", (await create(metadata)).metadata, extra.background
      ? { background: true } : { labels: { "paseo.parent-agent-id": "parent" } });
  }
  const prompt = wrapperPrompt("总控调度", await readFile(join(checkout, "prompt/DISPATCH.md"), "utf8"));
  const review = wrapperPrompt("独立审查", await readFile(join(checkout, "subagents/REVIEW.md"), "utf8"));
  const duplicate = { paseoAgentSetupDraft: "new-workspace:duplicate" };
  for (const systemPrompt of [prompt, review]) await submit({ metadata: duplicate, config: { ...config, systemPrompt } });
  const first = await create(duplicate, prompt);
  const second = await create(duplicate, review);
  assert.notEqual(first.metadata.paseoAgentSetupDraft, second.metadata.paseoAgentSetupDraft);
  await open("dup2", second.metadata);
  await open("dup1", first.metadata);
  const mixed = { paseoAgentSetupDraft: "new-workspace:bothkinds" };
  await invoke("workspace.create.before", { source: { kind: "directory", path: dir },
    background: true, agent: { config, metadata: mixed } });
  await submit({ metadata: mixed, config: { ...config, systemPrompt: prompt } });
  const foreground = await create(mixed);
  const background = await create(mixed);
  await open("bg-mixed", background.metadata, { background: true });
  await assert.rejects(open("fg-mixed", foreground.metadata), /workspace_profile_missing/);
  const inFlight = await create(marked);
  update({ status: "ready", revision: "1a", values: { roleGuard: { ...guard, diagnostics: true } } });
  await assert.rejects(open("hot", inFlight.metadata), /workspace_profile_missing/);
  update({ status: "ready", revision: "1b", values: { roleGuard: guard } });
  await assert.rejects(open("expired", inFlight.metadata), /workspace_profile_expired/);
  const agents = [];
  for (const id of ["agent-one", "agent-two"]) {
    const metadata = { paseoAgentSetupDraft: "new-workspace:" + id };
    await submit({ config: { ...config, systemPrompt: prompt }, metadata, clientMessageId: id + ":initial-message" });
    // 0.23.0 启动首个会话时沿用原 agent 请求，不能依赖工作区 hook 的返回值。
    const accepted = await create(metadata, prompt);
    await open(id, accepted.metadata);
    agents.push({ id, provider, cwd: dir, workspaceId: "wks_test", parentAgentId: null,
      background: false, metadata: accepted.metadata });
  }
  agents.push({ id: "dup1", provider, workspaceId: "wks_test", metadata: first.metadata },
    { id: "dup2", provider, workspaceId: "wks_test", metadata: second.metadata });
  for (const agent of agents.reverse()) {
    const mismatch = agent.id === "agent-two";
    const snapshot = { ...agent, status: "idle", capabilities: {},
      persistence: { metadata: { systemPrompt: mismatch ? "different" : agent.id === "dup2" ? review : prompt } } };
    const paseo = {
      agents: { ref: (id) => {
        assert.equal(id, agent.id);
        return { refresh: async () => ({ agent: snapshot }), commands: async () => ({ commands: [] }) };
      } },
      config: { get: async () => ({ config: {} }) },
      providers: { snapshot: async () => ({ entries: [] }) },
    };
    await invoke("agent.create.after", { agent }, paseo);
    const info = await handlers.get("session-info")({ agentId: agent.id }, { paseo });
    assert.deepEqual(sessionInfoSchema.parse(info).roleCheck, {
      source: "new-workspace", workspace: agent.id.startsWith("dup") ? "unavailable" : "matched", creation: "matched",
      persisted: mismatch ? "mismatch" : "matched",
    });
  }
  // 普通创建后有限回读结束时仍无 persistence 时保持待核验；首条消息落盘后刷新应重算为匹配，
  // 且不能丢失创建阶段的 source/workspace/creation 证据，也不能一直卡在 pending。
  const delayedId = "agent-delayed";
  const delayedMetadata = { paseoAgentSetupDraft: "new-workspace:delayed-msg" };
  await submit({ config: { ...config, systemPrompt: prompt }, metadata: delayedMetadata,
    clientMessageId: delayedId + ":initial-message" });
  const delayedAccepted = await create(delayedMetadata, prompt);
  await open(delayedId, delayedAccepted.metadata);
  const delayed = { id: delayedId, provider, cwd: dir, workspaceId: "wks_test", parentAgentId: null,
    background: false, metadata: delayedAccepted.metadata, status: "idle", capabilities: {},
    persistence: null };
  const delayedPaseo = {
    agents: { ref: (id) => {
      assert.equal(id, delayedId);
      return { refresh: async () => ({ agent: delayed }), commands: async () => ({ commands: [] }) };
    } },
    config: { get: async () => ({ config: {} }) },
    providers: { snapshot: async () => ({ entries: [] }) },
  };
  await invoke("agent.create.after", { agent: delayed }, delayedPaseo);
  const delayedPending = await handlers.get("session-info")({ agentId: delayedId }, { paseo: delayedPaseo });
  assert.deepEqual(sessionInfoSchema.parse(delayedPending).roleCheck, {
    source: "new-workspace", workspace: "matched", creation: "matched", persisted: "pending",
  });
  assert.equal(delayedPending.prompt.roleMatch, "pending");
  delayed.persistence = { metadata: { systemPrompt: prompt } };
  const delayedMatched = await handlers.get("session-info")({ agentId: delayedId }, { paseo: delayedPaseo });
  assert.deepEqual(sessionInfoSchema.parse(delayedMatched).roleCheck, {
    source: "new-workspace", workspace: "matched", creation: "matched", persisted: "matched",
  });
  assert.equal(delayedMatched.prompt.roleMatch, "exact");
  delayed.persistence = { metadata: { systemPrompt: "" } };
  const delayedMissing = await handlers.get("session-info")({ agentId: delayedId }, { paseo: delayedPaseo });
  assert.deepEqual(sessionInfoSchema.parse(delayedMissing).roleCheck, {
    source: "new-workspace", workspace: "matched", creation: "matched", persisted: "missing",
  });
  assert.equal(delayedMissing.prompt.roleMatch, "missing");

  const { AgentManager } = await import(join(store, "../../../agent/agent-manager.js"));
  for (const target of providers.slice(2)) {
    const id = "switch-" + target;
    const metadata = (await create(marked, prompt)).metadata;
    const snapshot = { id, provider, metadata, workspaceId: "wks_test", status: "idle",
      capabilities: {}, persistence: { metadata: { systemPrompt: prompt } },
      config: { provider, cwd: dir, systemPrompt: prompt }, labels: {}, background: false,
      pendingPermissions: new Set() };
    // 0.23.0 现场对无项目会话的普通查询仍可能返回空；保留走时间线附带快照的回归分支。
    const projectless = target === "claude-cch";
    let pages = 0;
    const paseo = {
      agents: { ref: () => ({
        refresh: async () => projectless ? null : { agent: snapshot },
        commands: async () => ({ commands: [] }),
        timeline: { refetch: async (options) => {
          assert.deepEqual(options, { direction: "tail", limit: 1, wholeTurns: false });
          pages++;
          return { agentId: id, agent: snapshot, error: null,
            get entries() { throw Error("不能读取时间线内容"); } };
        } },
      }) },
      config: { get: async () => ({ config: {} }) }, providers: { snapshot: async () => ({ entries: [] }) },
    };
    const info = async () => sessionInfoSchema.parse(await handlers.get("session-info")({ agentId: id }, { paseo }));
    await open(id, metadata);
    await invoke("agent.create.after", { agent: snapshot }, paseo);
    assert.equal((await info()).roleCheck?.persisted, "matched");
    assert.equal(pages, projectless ? 2 : 0);
    await assert.rejects(open(id, metadata, { provider: target, workspaceId: "wks_other" }, paseo),
      /workspace_profile_expired/);
    await assert.rejects(open(id, { paseoAgentSetupDraft: "create:stale" }, { provider: target }, paseo),
      /workspace_profile_expired/);
    await assert.rejects(open("other", metadata, { provider: target }, paseo), /workspace_profile_expired/);
    // 执行宿主的实际切换函数，隔离历史、网络和模型调用。目标配置由宿主生成。
    let persistedOnLaunch = false;
    const manager = Object.assign(Object.create(AgentManager.prototype), {
      paseoToolPolicies: new Map(),
      providerSwitchReservations: new Set(),
      runs: { hasRun: () => false },
      agents: new Map([[id, snapshot]]),
      assertAcceptingAgentRegistrations() {}, reconcilePendingProviderSwitchUnlocked() {},
      ensureSourceAgentReadyForSwitch: () => ({ ...snapshot, labels: {}, background: false, cwd: dir,
        config: { provider: snapshot.provider, cwd: dir, systemPrompt: prompt } }),
      resolveInitialPersistedTitle: () => null, requireEnabledProvider() {},
      requireAvailableClient: () => ({ createSession: async (config) => ({
        getRuntimeInfo: async () => ({}),
        describePersistence: () => persistedOnLaunch ? ({ provider: config.provider, sessionId: id,
          metadata: { systemPrompt: config.systemPrompt } }) : null,
      }) }),
      prepareSessionConfig: (config) => ({ storedConfig: config, launchConfig: config }),
      buildLaunchContext: async (agentId, client, config, policy, env, opening) => {
        await open(agentId, opening.metadata, { ...opening, provider: config.provider }, paseo);
        return { launchContext: {} };
      },
      resolveProviderLaunchConfig: (config) => config, launchOptionsFor: () => ({}),
      requireExternalMcpSupport() {}, assertSourceAgentIdleForSwitch() {},
      reserveProviderSwitch: () => ({ release() {} }), buildActiveSwitchHandoff: () => ({}),
      timeline: { beginProviderSwitch: () => ({ id }), completeProviderSwitch() {}, abandonProviderSwitch: async () => {} },
      closeLiveSessionForSwitch() {}, commitProviderSwitchMarker() {}, syncAgentMcpTokenAfterLaunch() {},
      cleanupFailedProviderSwitch() {},
      registerSession(session, config, agentId, options) {
        assert.equal(agentId, id);
        assert.equal(config.systemPrompt, prompt);
        Object.assign(snapshot, { provider: config.provider, metadata: options.metadata, persistence: session.describePersistence() });
        return snapshot;
      },
    });
    const change = (toProvider) => manager.switchAgentProviderUnlocked(id, { toProvider, prompt: "test" }, () => {});
    // 切换后未发首条消息时无 persistence：待首条消息验证，不能误报缺失。
    await change(target);
    assert.equal(snapshot.provider, target);
    assert.equal((await info()).roleCheck?.source, "switch");
    assert.equal((await info()).roleCheck?.persisted, "pending");
    const pending = await info();
    assert.equal(pending.prompt.roleMatch, "pending");
    assert.match(pending.prompt.note, /尚未写入持久化记录/);
    // 首条消息落盘后刷新恢复匹配。
    persistedOnLaunch = true;
    snapshot.persistence = { provider: target, sessionId: id, metadata: { systemPrompt: prompt } };
    assert.equal((await info()).roleCheck?.persisted, "matched");
    assert.equal((await info()).prompt.roleMatch, "exact");
    snapshot.persistence.metadata.systemPrompt = await readFile(join(checkout, "prompt/DISPATCH.md"), "utf8");
    assert.equal((await info()).roleCheck?.persisted, "mismatch", "不能将丢失角色声明的正文当作完整 Profile");
    const original = manager.requireAvailableClient;
    manager.requireAvailableClient = () => ({ createSession: async () => { throw new Error("launch failed"); } });
    await assert.rejects(change("codex-cch"), /launch failed/);
    assert.equal(snapshot.provider, target);
    assert.equal((await info()).roleCheck?.persisted, "mismatch", "失败切换不覆盖原网关记录");
    manager.requireAvailableClient = original;
    snapshot.persistence.metadata.systemPrompt = review;
    assert.equal((await info()).roleCheck?.persisted, "mismatch");
    snapshot.persistence.metadata.systemPrompt = "";
    assert.equal((await info()).roleCheck?.persisted, "missing");
    snapshot.persistence.metadata.systemPrompt = prompt;
    persistedOnLaunch = false;
    await change(provider);
    assert.equal(snapshot.provider, provider);
    assert.equal((await info()).roleCheck?.persisted, "pending", "反向切换首条消息前同样待核验");
    snapshot.persistence = { provider, sessionId: id, metadata: { systemPrompt: prompt } };
    assert.equal((await info()).roleCheck?.persisted, "matched");
    for (const systemPrompt of [undefined, "custom", prompt]) {
      const config2 = { ...config, provider: target, systemPrompt };
      await submit({ config: config2, metadata: marked });
      const result = await invoke("agent.create.before", { workspaceId: "wks_test", config: config2, metadata: marked });
      await open("ordinary", result.metadata, { provider: target });
      assert.equal(result.metadata.paseoAgentSetupDraft.startsWith("create:"), systemPrompt === prompt);
    }
    await assert.rejects(submit({ config: { ...config, provider: target, systemPrompt: prompt + "!" },
      metadata: marked }), /workspace_profile_mismatch/);
  }
  update({ status: "ready", revision: "2", values: { roleGuard: { ...guard, enabled: false } } });
  await submit({ config, clientMessageId: "draft:initial-message" });
});
