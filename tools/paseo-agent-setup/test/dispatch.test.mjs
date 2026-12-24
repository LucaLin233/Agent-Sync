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

test("同一网关使用完整配置，换总控模型不改派发，错配在创建前停止", async () => {
  const hooks = new Map();
  const dispose = registerDispatch({
    addHook(name, handler) {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
  }, checkout, ["codex-cch", "codex-cchp"]);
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
  let draftOptions = { legacy: true, option: 2 };
  let launchOverrides = {};
  let sendFailure = false;
  let failNextPostSendRefresh = false;
  let postSendRefreshPending = false;
  const paseo = {
    config: { get: async () => ({ config: { agentProfiles: profiles } }) },
    agents: { ref: () => ({ refresh: async () => ({ agent: parent }) }) },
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
  const { tools: [tool] } = await open({ request: openRequest });
  assert.equal(await open({ request: { ...openRequest, labels: { "paseo.parent-agent-id": "upstream" } } }), undefined);
  const spoof = await create({ request: { ...request, metadata: parent.metadata,
    config: { ...request.config, systemPrompt: "受管会话角色：总控调度。" } } }, { paseo });
  assert.deepEqual(spoof.metadata, {});
  assert.equal(await open({ request: { ...openRequest, agentId: "other", reason: "resume" } }), undefined);
  assert.equal(await open({ request: { ...openRequest, agentId: "other" } }), undefined);
  parent.metadata = {};
  assert.equal((await open({ request: { ...openRequest, metadata: {}, reason: "resume" } })).tools[0], tool);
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
  const retried = await tool.execute(task, context);
  assert.equal(retried.structuredContent.agentId, first.structuredContent.agentId);
  assert.equal(retried.structuredContent.subscriptionCreated, false);
  await tool.execute({ ...task, attempt: 2 }, context);
  assert.equal(issued[0].idempotencyKey, issued[1].idempotencyKey);
  assert.notEqual(issued[0].idempotencyKey, issued[2].idempotencyKey);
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
  dispose();
  assert.equal(await open({ request: { ...openRequest, reason: "resume" } }), undefined);
});
