// P23-quick 快捷入口：只测服务端网关判定与 Profile 核对，全部合成数据，不连真实 daemon。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import "./support/ts-resolve.mjs";

const { collectDispatchShortcut } = await import("../server/dispatch-shortcut.ts");
const { readFileSync } = await import("node:fs");

const DISPATCH = readFileSync(new URL("../../../prompt/DISPATCH.md", import.meta.url), "utf8");
const EXPECTED = `受管会话角色：总控调度。\n\n${DISPATCH}`.trim();

async function checkoutWithDispatch(t, body = DISPATCH) {
  const root = await mkdtemp(join(tmpdir(), "paseo-dispatch-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "prompt"), { recursive: true });
  await writeFile(join(root, "prompt", "DISPATCH.md"), body);
  return root;
}

function profile(overrides = {}) {
  return {
    id: "cchp-dispatch",
    name: "总控调度 · CCHP",
    provider: "codex-cchp",
    model: "gpt-6.3-astra",
    modeId: "full-access",
    thinkingOptionId: "medium",
    options: { service_tier: "default" },
    systemPrompt: EXPECTED,
    notes: "私人备注",
    ...overrides,
  };
}

function agent(overrides = {}) {
  return {
    id: "agent_1",
    provider: "codex-cchp",
    workspaceId: "wks_1",
    status: "idle",
    background: false,
    internal: false,
    archivedAt: null,
    labels: {},
    ...overrides,
  };
}

function fakePaseo({ profiles = [profile()], agents = [agent()], configError = false, listError = false } = {}) {
  const calls = [];
  return {
    calls,
    config: {
      get: async () => {
        if (configError) throw new Error("config down");
        return { requestId: "r", config: { daemon: { agentProfiles: profiles } } };
      },
    },
    agents: {
      list: async (options) => {
        calls.push(options);
        if (listError) throw new Error("agents down");
        return { entries: agents.map((a) => ({ agent: a })), pageInfo: {} };
      },
    },
  };
}

test("唯一活跃网关直接确定总控 Profile，完整传递有效参数且不含展示字段", async (t) => {
  const checkout = await checkoutWithDispatch(t);
  const paseo = fakePaseo();
  const info = await collectDispatchShortcut(paseo, "wks_1", checkout);
  assert.deepEqual(info.activeGateways, ["cchp"]);
  assert.equal(info.reason, null);
  assert.equal(info.autoCandidate?.gateway, "cchp");
  assert.equal(info.autoCandidate?.profileId, "cchp-dispatch");
  assert.deepEqual(info.autoCandidate?.config, {
    provider: "codex-cchp/gpt-6.3-astra",
    modeId: "full-access",
    thinkingOptionId: "medium",
    options: { service_tier: "default" },
    systemPrompt: EXPECTED,
  });
  assert.equal(Object.hasOwn(info.autoCandidate.config, "notes"), false, "私人备注不进入创建参数");
  assert.equal((info.reason ?? "").includes("service_tier"), false, "说明不含私人字段值");
  assert.equal((info.reason ?? "").includes(EXPECTED), false, "说明不含角色正文");
  assert.equal(info.candidates[0].profileName.includes(EXPECTED), false, "展示名不含角色正文");
});

test("排除后台、内部、归档、子代理与其他工作区的 provider，不拿它们当用户选择", async (t) => {
  const checkout = await checkoutWithDispatch(t);
  const paseo = fakePaseo({
    profiles: [
      profile(),
      profile({ id: "cch-dispatch", provider: "codex-cch", name: "总控调度 · CCH" }),
    ],
    agents: [
      agent({ id: "a1", provider: "codex-cchp" }),
      agent({ id: "bg", provider: "codex-cch", background: true }),
      agent({ id: "internal", provider: "codex-cch", internal: true }),
      agent({ id: "archived", provider: "codex-cch", archivedAt: "2026-12-29T00:00:00Z" }),
      agent({ id: "sub", provider: "codex-cch", labels: { "paseo.parent-agent-id": "a1" } }),
      agent({ id: "other", provider: "codex-cch", workspaceId: "wks_2" }),
    ],
  });
  const info = await collectDispatchShortcut(paseo, "wks_1", checkout);
  assert.deepEqual(info.activeGateways, ["cchp"], "只采信用户可见的顶层会话");
  assert.equal(info.autoCandidate?.provider, "codex-cchp");
  assert.deepEqual(paseo.calls[0].filter, {
    workspaceId: "wks_1", includeArchived: false, includeBackground: false,
    excludeSubagents: true, includeInternal: false,
  });
  assert.equal(paseo.calls[0].includeBackground, false);
});

test("多网关要求明确选择，不猜网关，也不自动选后台的网关", async (t) => {
  const checkout = await checkoutWithDispatch(t);
  const paseo = fakePaseo({
    profiles: [
      profile(),
      profile({ id: "cch-dispatch", provider: "codex-cch", name: "总控调度 · CCH" }),
    ],
    agents: [agent({ id: "a1" }), agent({ id: "a2", provider: "codex-cch" })],
  });
  const info = await collectDispatchShortcut(paseo, "wks_1", checkout);
  assert.deepEqual(info.activeGateways, ["cch", "cchp"]);
  assert.equal(info.autoCandidate, null);
  assert.match(info.reason, /多个活跃网关/);
  assert.deepEqual(info.candidates.map((c) => c.gateway), ["cch", "cchp"]);
});

test("无活跃会话时列出可选网关并明确说明，不自动创建", async (t) => {
  const checkout = await checkoutWithDispatch(t);
  const paseo = fakePaseo({ agents: [] });
  const info = await collectDispatchShortcut(paseo, "wks_1", checkout);
  assert.deepEqual(info.activeGateways, []);
  assert.equal(info.autoCandidate, null);
  assert.match(info.reason, /没有活跃顶层会话/);
  assert.deepEqual(info.candidates.map((c) => c.gateway), ["cchp"]);
});

test("Profile 非空但不与受管检出总控正文一致时不作为候选", async (t) => {
  const checkout = await checkoutWithDispatch(t);
  const paseo = fakePaseo({ profiles: [profile({ systemPrompt: "任何非空正文" })] });
  const info = await collectDispatchShortcut(paseo, "wks_1", checkout);
  assert.deepEqual(info.candidates, []);
  assert.equal(info.autoCandidate, null);
  assert.match(info.reason, /未找到.*总控正文一致/);
});

test("同一网关出现多个不同 Profile 或未知网关时停止自动选择并说明", async (t) => {
  const checkout = await checkoutWithDispatch(t);
  const dup = fakePaseo({
    profiles: [
      profile(),
      profile({ provider: "codex-cchp", id: "cchp-dispatch" }),
    ],
    agents: [agent()],
  });
  const dupInfo = await collectDispatchShortcut(dup, "wks_1", checkout);
  assert.equal(dupInfo.autoCandidate, null);
  assert.match(dupInfo.reason, /无法唯一/);

  const unknown = fakePaseo({
    profiles: [profile()],
    agents: [agent({ provider: "codex-other-gw" })],
  });
  const unknownInfo = await collectDispatchShortcut(unknown, "wks_1", checkout);
  assert.deepEqual(unknownInfo.missingGateways, ["other-gw"]);
  assert.equal(unknownInfo.autoCandidate, null);
  assert.match(unknownInfo.reason, /未找到/);
});

test("受管检出正文缺失、配置读取失败或会话读取失败时给出固定说明", async (t) => {
  const empty = await mkdtemp(join(tmpdir(), "paseo-dispatch-empty-"));
  t.after(() => rm(empty, { recursive: true, force: true }));
  assert.equal((await collectDispatchShortcut(fakePaseo(), "wks_1", empty)).reason, "dispatch_source_unavailable");
  assert.equal((await collectDispatchShortcut(fakePaseo({ configError: true }), "wks_1", empty)).reason, "dispatch_source_unavailable");
  const checkout = await checkoutWithDispatch(t);
  assert.equal((await collectDispatchShortcut(fakePaseo({ configError: true }), "wks_1", checkout)).reason, "config_read_failed");
  assert.match((await collectDispatchShortcut(fakePaseo({ listError: true }), "wks_1", checkout)).reason, /无法读取当前工作区会话/);
});
