import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import "./support/ts-resolve.mjs";
import { registerDispatch } from "../server/dispatch.ts";

const checkoutUrl = new URL("../../../", import.meta.url);
const checkout = fileURLToPath(checkoutUrl);
const dispatchBody = await readFile(new URL("prompt/DISPATCH.md", checkoutUrl), "utf8");
const writeBody = await readFile(new URL("subagents/WRITE.md", checkoutUrl), "utf8");
const dispatchPrompt = `受管会话角色：总控调度。\n\n${dispatchBody}`;
const writePrompt = `受管会话角色：文稿撰写。\n\n${writeBody}`;

test("同一网关使用完整配置，换总控模型不改派发，错配在创建前停止", async t => {
  const hooks = new Map();
  const server = {
    addHook(name, handler) {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
  };
  const dispose = registerDispatch(server, checkout, ["codex-cch", "codex-cchp"]);
  const issued = [];
  const sent = [];
  let profiles = ["cch", "cchp"].flatMap(gateway => [
    { id: `${gateway}-dispatch`, provider: `codex-${gateway}`, model: "gpt",
      modeId: "full-access", systemPrompt: dispatchPrompt },
    { id: `${gateway}-write`, provider: `codex-${gateway}`, model: "writer",
      modeId: "full-access", thinkingOptionId: "high", systemPrompt: writePrompt.trim(),
      featureValues: { legacy: true, option: 1 }, options: { option: 2 } },
  ]);
  const parent = { labels: {}, id: "parent", workspaceId: "ws-parent", provider: "codex-cch", currentModeId: "full-access",
    options: { legacy: true, option: 2, service_tier: "default" } };
  const parentSnapshots = [];
  let draftOptions = { legacy: true, option: 2 };
  let launchOverrides = {};
  let sendFailure = false;
  let failNextPostSendRefresh = false;
  let postSendRefreshPending = false;
  const paseo = {
    config: { get: async () => ({ config: { agentProfiles: profiles } }) },
    agents: { ref: () => ({ refresh: async () => ({ agent: parentSnapshots.shift() ?? parent }) }) },
    providers: {
      listModels: async () => ({ models: [{ id: "writer", thinkingOptions: [{ id: "high" }] }] }),
      listModes: async () => ({ modes: [{ id: "full-access" }] }),
      listControls: async request => {
        assert.deepEqual(request.providerOptions, profiles.find(profile => profile.id === "cch-write")?.options?.sandbox_mode
          ? { legacy: true, option: 2, sandbox_mode: "danger-full-access" } : { legacy: true, option: 2 });
        assert.equal(Object.hasOwn(request, "options"), false);
        return { provider: "codex-cch", options: draftOptions };
      },
    },
    workspaces: { ref: id => ({
      id,
      refresh: async () => ({ workspaceDirectory: "/test" }),
      agents: { create: async request => {
        issued.push(request);
        const snapshot = { workspaceId: id, cwd: "/test", provider: "codex-cch", model: "writer",
          currentModeId: "full-access", labels: { "paseo.parent-agent-id": "parent" },
          options: { ...draftOptions }, status: "running", ...launchOverrides };
        return { id: "child", refresh: async () => {
          if (postSendRefreshPending) throw new Error("refresh_failed");
          return { agent: snapshot };
        },
        send: async (task, options) => {
          if (sendFailure) throw new Error("send_failed");
          sent.push({ task, options });
          if (failNextPostSendRefresh) postSendRefreshPending = true;
        } };
      } },
    }) },
  };
  const create = hooks.get("agent.create.before");
  const request = { workspaceId: "ws-parent", metadata: {}, config: {
    provider: parent.provider, model: "ds", modeId: "full-access", systemPrompt: dispatchPrompt.trim(),
  } };
  parent.metadata = (await create({ request }, { paseo })).metadata;
  const open = hooks.get("agent.open.before");
  const openRequest = { agentId: "parent", reason: "create", workspaceId: "ws-parent", purpose: "interactive", provider: parent.provider, metadata: parent.metadata,
    capabilities: { tools: true }, labels: {}, tools: [] };
  const { tools: [createdTool] } = await open({ request: openRequest }, { paseo });
  assert.equal(await open({ request: { ...openRequest, labels: { "paseo.parent-agent-id": "upstream" } } }, { paseo }), undefined);
  const spoof = await create({ request: { ...request, metadata: parent.metadata,
    config: { ...request.config, systemPrompt: "受管会话角色：总控调度。" } } }, { paseo });
  assert.deepEqual(spoof.metadata, {});
  assert.equal(await open({ request: { ...openRequest, agentId: "other", reason: "resume" } }, { paseo }), undefined);
  assert.equal(await open({ request: { ...openRequest, agentId: "other" } }, { paseo }), undefined);
  parent.metadata = {};
  assert.equal((await open({ request: { ...openRequest, metadata: {}, reason: "resume" } }, { paseo })).tools[0], createdTool);
  dispose();
  assert.equal(hooks.size, 0);
  assert.equal(await open({ request: { ...openRequest, metadata: {}, reason: "resume" } }, { paseo }), undefined);
  parent.model = request.config.model;
  parent.persistence = { metadata: { systemPrompt: request.config.systemPrompt } };
  const disposeReloaded = registerDispatch(server, checkout, ["codex-cch", "codex-cchp"]);
  const { tools: [tool] } = await hooks.get("agent.open.before")({ request: { ...openRequest, metadata: {}, reason: "refresh" } }, { paseo });
  const context = { paseo, agent: parent, signal: AbortSignal.timeout(1000) };
  assert.equal(tool.input.safeParse({ role: "write", task: "任务", provider: "codex-cchp" }).success, false);
  const task = { role: "write", task: "任务", workspaceId: "ws-target" };
  const first = await tool.execute(task, context);
  assert.deepEqual(first.structuredContent, {
    agentId: "child", workspaceId: "ws-target", provider: "codex-cch",
    model: "writer", modeId: "full-access", state: "running", pendingApproval: false,
    subscriptionCreated: false, waitFor: "subscribe_agent",
    waitingGuidance: "dispatch_role 经 SDK 创建子会话，不自动建立持久订阅；请立即用官方 subscribe_agent 订阅该 agentId，已订阅后等完成通知或结束当前轮，不固定休眠、不反复查询状态。",
  });
  await t.test("AS-290-01 同一 attempt 重试复用创建键和 messageId，递增 attempt 后两者一起换键", async () => {
    const retried = await tool.execute({ ...task, attempt: 1 }, context);
    assert.equal(retried.structuredContent.agentId, first.structuredContent.agentId);
    assert.equal(retried.structuredContent.subscriptionCreated, false);
    await tool.execute({ ...task, attempt: 2 }, context);
    const creationKeys = issued.map(request => request.idempotencyKey);
    const messageIds = sent.map(({ options }) => options.messageId);
    assert.equal(messageIds[1], messageIds[0]);
    assert.notEqual(messageIds[2], messageIds[0]);
    assert.deepEqual(messageIds, creationKeys);
  });
  assert.equal(issued[0].parent, "parent");
  assert.equal(Object.hasOwn(issued[0], "prompt"), false);
  assert.deepEqual(sent[0], { task: task.task, options: { sourceAgentId: "parent",
    messageId: issued[0].idempotencyKey, activeTurnBehavior: "queue" } });
  assert.deepEqual(issued[0].config, { provider: "codex-cch/writer", modeId: "full-access",
    thinkingOptionId: "high", systemPrompt: writePrompt.trim(), options: { legacy: true, option: 2 } });
  const target = profiles.find(profile => profile.id === "cch-write");
  const otherProfiles = profiles.filter(profile => profile !== target);
  profiles = [...otherProfiles, { ...target, options: { ...target.options, sandbox_mode: "danger-full-access" } }];
  assert.equal((await tool.execute(task, context)).structuredContent.code, "dispatch_options_incompatible");
  for (const badProfiles of [[], [target, target], [{ ...target, provider: "codex-cchp" }],
    [{ ...target, systemPrompt: "受管会话角色：文稿撰写。" }], [{ ...target, modeId: "other" }]]) {
    profiles = [...otherProfiles, ...badProfiles];
    assert.equal((await tool.execute(task, context)).structuredContent.code, "dispatch_profile_incompatible");
  }
  profiles = [...otherProfiles, target];
  const parentOptions = parent.options;
  parent.options = undefined;
  assert.equal((await tool.execute(task, context)).structuredContent.code, "dispatch_options_incompatible");
  parent.options = parentOptions;
  const goodDraft = draftOptions;
  draftOptions = undefined;
  assert.equal((await tool.execute(task, context)).structuredContent.code, "dispatch_options_incompatible");
  draftOptions = { ...goodDraft, approval_policy: "never" };
  assert.equal((await tool.execute(task, context)).structuredContent.code, "dispatch_options_incompatible");
  assert.equal(issued.length, 3);

  draftOptions = goodDraft;
  for (const mismatch of [{ cwd: "/unexpected" }, { options: undefined }, { options: { settings: {} } }]) {
    launchOverrides = mismatch;
    assert.deepEqual((await tool.execute(task, context)).structuredContent, {
      agentId: "child", state: "launch_unverified",
    });
  }
  assert.equal(sent.length, 3);
  launchOverrides = {};
  await t.test("AS-290-02 投递前父会话模式变化，保留子会话 ID 并停止投递", async () => {
    const createdBefore = issued.length;
    const sentBefore = sent.length;
    parentSnapshots.push(parent, { ...parent, currentModeId: "plan" });
    const stopped = await tool.execute(task, context);
    assert.equal(stopped.isError, true);
    assert.deepEqual(stopped.structuredContent, { agentId: "child", state: "delivery_stopped" });
    assert.equal(issued.length, createdBefore + 1);
    assert.equal(sent.length, sentBefore);
  });
  launchOverrides = { status: "idle", lastMessage: "未经核定的结果" };
  const settled = await tool.execute(task, context);
  assert.equal(settled.structuredContent.state, "idle");
  assert.equal(Object.hasOwn(settled.structuredContent, "result"), false);
  launchOverrides = { status: "running", pendingPermissions: [{ id: "approval" }] };
  assert.equal((await tool.execute(task, context)).structuredContent.pendingApproval, true);

  launchOverrides = {};
  sendFailure = true;
  const unconfirmed = await tool.execute(task, context);
  assert.equal(unconfirmed.isError, true);
  assert.deepEqual(unconfirmed.structuredContent, {
    agentId: "child", state: "delivery_unconfirmed",
    subscriptionCreated: false, waitFor: "subscribe_agent",
  });
  sendFailure = false;

  failNextPostSendRefresh = true;
  const unknown = await tool.execute(task, context);
  assert.equal(unknown.isError, undefined);
  assert.equal(unknown.structuredContent.agentId, "child");
  assert.equal(unknown.structuredContent.state, "unknown");
  assert.equal(Object.hasOwn(unknown.structuredContent, "pendingApproval"), false);
  assert.equal(unknown.structuredContent.subscriptionCreated, false);
  assert.equal(unknown.structuredContent.waitFor, "subscribe_agent");
  assert.match(unknown.structuredContent.waitingGuidance, /subscribe_agent/);
  failNextPostSendRefresh = false;
  postSendRefreshPending = false;
  await t.test("plan_mode false 与省略值在父会话及启动回读中等价", async () => {
    for (const [parentPlan, draftPlan, actualPlan] of [
      [{ plan_mode: false }, {}, { plan_mode: false }],
      [{}, { plan_mode: false }, {}],
    ]) {
      parent.options = { ...parentOptions, ...parentPlan };
      draftOptions = { ...goodDraft, ...draftPlan };
      launchOverrides = { options: { ...goodDraft, ...actualPlan } };
      const sentBefore = sent.length;
      const result = await tool.execute(task, context);
      assert.equal(result.structuredContent.state, "running");
      assert.equal(sent.length, sentBefore + 1);
    }
  });
  launchOverrides = {};
  await t.test("plan_mode true 与省略值不等价且在创建前拒绝", async () => {
    for (const [parentPlan, draftPlan] of [[{ plan_mode: true }, {}], [{}, { plan_mode: true }]]) {
      parent.options = { ...parentOptions, ...parentPlan };
      draftOptions = { ...goodDraft, ...draftPlan };
      const createdBefore = issued.length;
      const sentBefore = sent.length;
      assert.equal((await tool.execute(task, context)).structuredContent.code, "dispatch_options_incompatible");
      assert.equal(issued.length, createdBefore);
      assert.equal(sent.length, sentBefore);
    }
  });
  parent.options = parentOptions;
  draftOptions = goodDraft;
  disposeReloaded();
  assert.equal(hooks.size, 0);
});

test("reload 或重启后按 SDK 持久化全文恢复已有总控准入", async t => {
  for (const gateway of ["cch", "cchp"]) {
    for (const prompt of [dispatchPrompt.trim(), dispatchBody.trim()]) {
      await t.test(`${gateway} ${prompt === dispatchBody.trim() ? "SDK 原文" : "完整 Profile"}`, async () => {
        const hooks = new Map();
        const server = { addHook(name, handler) {
          hooks.set(name, handler);
          return () => hooks.delete(name);
        } };
        const provider = `codex-${gateway}`;
        const existing = { id: "parent", provider, workspaceId: "ws-parent", model: "deepseek-flash",
          currentModeId: "full-access", labels: {}, persistence: { metadata: { systemPrompt: prompt } } };
        let refreshes = 0;
        const paseo = {
          agents: { ref: id => {
            assert.equal(id, existing.id);
            return { refresh: async () => { refreshes++; return { agent: existing }; } };
          } },
          config: { get: async () => ({ config: { agentProfiles: [{ id: `${gateway}-dispatch`,
            provider, model: "another-controller-model", modeId: "full-access", systemPrompt: dispatchPrompt }] } }) },
        };
        const request = { agentId: existing.id, provider, workspaceId: existing.workspaceId,
          reason: "resume", purpose: "interactive", capabilities: { tools: true },
          labels: {}, metadata: {}, tools: [] };
        const dispose = registerDispatch(server, checkout, [provider]);
        const first = await hooks.get("agent.open.before")({ request }, { paseo });
        assert.equal(first.tools[0].name, "dispatch_role");
        dispose();
        assert.equal(hooks.size, 0);
        const disposeReloaded = registerDispatch(server, checkout, [provider]);
        try {
          const restored = await hooks.get("agent.open.before")({ request: { ...request, reason: "refresh" } }, { paseo });
          assert.equal(restored.tools[0].name, "dispatch_role");
          assert.equal(refreshes, 2);
        } finally { disposeReloaded(); }
      });
    }
  }
});

test("恢复准入拒绝伪造标记、正文及实际会话或 Profile 边界不符", async t => {
  const cases = [
    ["仅 metadata 标记", { prompt: undefined }],
    ["截断正文", { prompt: "受管会话角色：总控调度。" }],
    ["内部正文变化", { prompt: dispatchPrompt.replace("luno-core", "other-core") }],
    ["专业角色正文", { prompt: writePrompt }],
    ["SDK 读取失败", { refreshFails: true }],
    ["SDK 无会话", { missingAgent: true }],
    ["实际 ID 不同", { existing: { id: "other" } }],
    ["实际 provider 不同", { existing: { provider: "codex-cchp" } }],
    ["实际工作区不同", { existing: { workspaceId: "other" } }],
    ["实际为子会话", { existing: { labels: { "paseo.parent-agent-id": "upstream" } } }],
    ["实际为后台", { existing: { background: true } }],
    ["实际已归档", { existing: { archivedAt: "2026-12-24T00:00:00Z" } }],
    ["实际缺模型", { existing: { model: null } }],
    ["模式不同", { existing: { currentModeId: "read-only" } }],
    ["Profile 缺失", { profiles: [] }],
    ["Profile 重复", { duplicateProfile: true }],
    ["Profile provider 不同", { profile: { provider: "codex-cchp" } }],
    ["Profile 正文不完整", { profile: { systemPrompt: "受管会话角色：总控调度。" } }],
    ["请求 provider 未允许", { request: { provider: "codex-other" } }],
    ["请求工作区缺失", { request: { workspaceId: undefined } }],
    ["请求为子会话", { request: { labels: { "paseo.parent-agent-id": "upstream" } } }],
    ["请求为后台", { request: { background: true } }],
    ["请求为历史", { request: { purpose: "history" } }],
    ["工具关闭", { request: { capabilities: { tools: false } } }],
    ["新建不能复用标记恢复", { request: { reason: "create" } }],
    ["导入不恢复", { request: { reason: "import" } }],
  ];
  for (const [name, overrides] of cases) {
    await t.test(name, async () => {
      const hooks = new Map();
      const dispose = registerDispatch({ addHook(name, handler) {
        hooks.set(name, handler);
        return () => hooks.delete(name);
      } }, checkout, ["codex-cch", "codex-cchp"]);
      const existing = { id: "parent", provider: "codex-cch", workspaceId: "ws-parent",
        model: "deepseek-flash", currentModeId: "full-access", labels: {},
        persistence: { metadata: { systemPrompt: Object.hasOwn(overrides, "prompt")
          ? overrides.prompt : dispatchPrompt } }, ...overrides.existing };
      const profile = { id: "cch-dispatch", provider: "codex-cch", modeId: "full-access",
        systemPrompt: dispatchPrompt, ...overrides.profile };
      const paseo = {
        agents: { ref: () => ({ refresh: async () => {
          if (overrides.refreshFails) throw new Error("read_failed");
          return overrides.missingAgent ? null : { agent: existing };
        } }) },
        config: { get: async () => ({ config: { agentProfiles: overrides.profiles
          ?? (overrides.duplicateProfile ? [profile, profile] : [profile]) } }) },
      };
      const request = { agentId: "parent", provider: "codex-cch", workspaceId: "ws-parent",
        reason: "resume", purpose: "interactive", capabilities: { tools: true }, labels: {},
        metadata: { "paseo-agent-setup.dispatch": "forged" }, tools: [], ...overrides.request };
      try {
        assert.equal(await hooks.get("agent.open.before")({ request }, { paseo }), undefined);
      } finally { dispose(); }
    });
  }
});
