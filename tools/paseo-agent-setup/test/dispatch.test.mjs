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
  registerDispatch({
    addHook(name, handler) {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
  }, checkout, ["codex-cch", "codex-cchp"]);
  const issued = [];
  let profiles = ["cch", "cchp"].flatMap(gateway => [
    { id: `${gateway}-dispatch`, provider: `codex-${gateway}`, model: "gpt",
      modeId: "full-access", systemPrompt: dispatchPrompt },
    { id: `${gateway}-write`, provider: `codex-${gateway}`, model: "writer",
      modeId: "full-access", thinkingOptionId: "high", systemPrompt: writePrompt.trim(),
      featureValues: { legacy: true, option: 1 }, options: { option: 2 } },
  ]);
  const parent = { id: "parent", workspaceId: "ws-parent", provider: "codex-cch", currentModeId: "full-access",
    options: { legacy: true, option: 2, service_tier: "default" } };
  const paseo = {
    config: { get: async () => ({ config: { agentProfiles: profiles } }) },
    agents: { ref: () => ({ refresh: async () => ({ agent: parent }) }) },
    providers: {
      listModels: async () => ({ models: [{ id: "writer", thinkingOptions: [{ id: "high" }] }] }),
      listModes: async () => ({ modes: [{ id: "full-access" }] }),
      listControls: async ({ options }) => ({ options }),
    },
    workspaces: { ref: id => ({
      id,
      refresh: async () => ({ workspaceDirectory: "/test" }),
      agents: { create: async request => {
        issued.push(request);
        const snapshot = { workspaceId: id, provider: "codex-cch", model: "writer",
          currentModeId: "full-access", labels: { "paseo.parent-agent-id": "parent" } };
        return { id: "child", current: () => snapshot, waitForFinish: async () => ({ status: "timeout" }) };
      } },
    }) },
  };
  const create = hooks.get("agent.create.before");
  const request = { workspaceId: "ws-parent", metadata: {}, config: {
    provider: parent.provider, model: "ds", modeId: "full-access", systemPrompt: dispatchPrompt.trim(),
  } };
  parent.metadata = (await create({ request }, { paseo })).metadata;
  const open = hooks.get("agent.open.before");
  const openRequest = { purpose: "interactive", provider: parent.provider, metadata: parent.metadata,
    capabilities: { tools: true }, labels: {}, tools: [] };
  const { tools: [tool] } = await open({ request: openRequest });
  assert.equal(await open({ request: { ...openRequest, labels: { "paseo.parent-agent-id": "upstream" } } }), undefined);
  const spoof = await create({ request: { ...request, metadata: parent.metadata,
    config: { ...request.config, systemPrompt: "受管会话角色：总控调度。" } } }, { paseo });
  assert.deepEqual(spoof.metadata, {});
  const context = { paseo, agent: parent, signal: AbortSignal.timeout(1000) };
  assert.equal(tool.input.safeParse({ role: "write", task: "任务", provider: "codex-cchp" }).success, false);
  const task = { role: "write", task: "任务", workspaceId: "ws-target" };
  const first = await tool.execute(task, context);
  assert.deepEqual(first.structuredContent, {
    agentId: "child", workspaceId: "ws-target", provider: "codex-cch",
    model: "writer", modeId: "full-access", state: "timeout",
  });
  await tool.execute(task, context);
  await tool.execute({ ...task, attempt: 2 }, context);
  assert.equal(issued[0].idempotencyKey, issued[1].idempotencyKey);
  assert.notEqual(issued[0].idempotencyKey, issued[2].idempotencyKey);
  assert.equal(issued[0].parent, "parent");
  assert.equal(issued[0].prompt, task.task);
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
  assert.equal(issued.length, 3);
});
