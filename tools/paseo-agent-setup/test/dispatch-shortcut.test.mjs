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

function fakePaseo({ profiles = [profile()], agents = [agent()], pages, configError = false, listError = false } = {}) {
  const calls = [];
  const pageList = pages ?? [{ agents, pageInfo: { hasMore: false, nextCursor: null } }];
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
        const index = options.page?.cursor ? Number(options.page.cursor) : 0;
        const page = pageList[index] ?? { agents: [], pageInfo: { hasMore: false, nextCursor: null } };
        return { entries: page.agents.map((a) => ({ agent: a })), pageInfo: page.pageInfo };
      },
    },
  };
}

test("唯一活跃网关确定总控 Profile，只传白名单启动字段且合并 featureValues/options", async (t) => {
  const checkout = await checkoutWithDispatch(t);
  const paseo = fakePaseo({
    profiles: [profile({
      featureValues: { service_tier: "fast", fast_mode: true },
      toolPolicy: { tools: { bash: false } },
      mcpServers: { demo: { command: "x" } },
      unknownField: "ignored",
    })],
  });
  const info = await collectDispatchShortcut(paseo, "wks_1", checkout);
  assert.deepEqual(info.activeGateways, ["cchp"]);
  assert.equal(info.reason, null);
  assert.equal(info.autoCandidate?.gateway, "cchp");
  assert.equal(info.autoCandidate?.profileId, "cchp-dispatch");
  assert.deepEqual(info.autoCandidate?.config, {
    provider: "codex-cchp/gpt-6.3-astra",
    modeId: "full-access",
    thinkingOptionId: "medium",
    options: { service_tier: "default", fast_mode: true },
    systemPrompt: EXPECTED,
  });
  assert.equal(Object.hasOwn(info.autoCandidate.config, "notes"), false, "私人备注不进入创建参数");
  assert.equal(Object.hasOwn(info.autoCandidate.config, "toolPolicy"), false, "toolPolicy 不改变权限");
  assert.equal(Object.hasOwn(info.autoCandidate.config, "mcpServers"), false, "mcpServers 不透传");
  assert.equal(Object.hasOwn(info.autoCandidate.config, "unknownField"), false, "未知字段不透传");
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

test("重复 Profile id 整组不可选；其他唯一 id 仍正常，多网关或未知网关停止自动选择", async (t) => {
  const checkout = await checkoutWithDispatch(t);
  const duplicate = fakePaseo({
    profiles: [
      profile({ name: "第一个" }),
      profile({ name: "第二个" }),
    ],
    agents: [agent()],
  });
  const duplicateInfo = await collectDispatchShortcut(duplicate, "wks_1", checkout);
  assert.deepEqual(duplicateInfo.candidates, [], "重复 id 整组排除，不保留首个");
  assert.equal(duplicateInfo.autoCandidate, null);

  const duplicateBeforeFilter = fakePaseo({
    profiles: [
      profile(),
      profile({ name: "不同正文", systemPrompt: "非总控正文", model: "other-model" }),
      profile({ id: "cch-dispatch", provider: "codex-cch", name: "唯一 CCH" }),
    ],
    agents: [agent({ provider: "codex-cch" })],
  });
  const filteredInfo = await collectDispatchShortcut(duplicateBeforeFilter, "wks_1", checkout);
  assert.deepEqual(filteredInfo.candidates.map((c) => c.profileId), ["cch-dispatch"],
    "id 查重在正文/provider 过滤之前，重复组整组不可选，其他唯一 id 可正常选");
  assert.equal(filteredInfo.autoCandidate?.profileId, "cch-dispatch");

  const unique = fakePaseo({
    profiles: [
      profile(),
      profile({ id: "cch-dispatch", provider: "codex-cch", name: "总控调度 · CCH" }),
    ],
    agents: [agent({ provider: "codex-cch" })],
  });
  const uniqueInfo = await collectDispatchShortcut(unique, "wks_1", checkout);
  assert.equal(uniqueInfo.autoCandidate?.profileId, "cch-dispatch");
  assert.equal(uniqueInfo.candidates.length, 2);

  const multiGateway = fakePaseo({
    profiles: [
      profile(),
      profile({ id: "cch-dispatch", provider: "codex-cch", name: "总控调度 · CCH" }),
    ],
    agents: [agent({ id: "a1", provider: "codex-cchp" }), agent({ id: "a2", provider: "codex-cch" })],
  });
  const multiGatewayInfo = await collectDispatchShortcut(multiGateway, "wks_1", checkout);
  assert.equal(multiGatewayInfo.autoCandidate, null);
  assert.match(multiGatewayInfo.reason, /多个活跃网关/);

  const sameGatewayProviders = fakePaseo({
    profiles: [profile()],
    agents: [
      agent({ id: "a1", provider: "codex-cchp" }),
      agent({ id: "a2", provider: "claude-cchp" }),
    ],
  });
  const sameGatewayInfo = await collectDispatchShortcut(sameGatewayProviders, "wks_1", checkout);
  assert.deepEqual(sameGatewayInfo.activeGateways, ["cchp"]);
  assert.deepEqual(sameGatewayInfo.ambiguousGateways, ["cchp"]);
  assert.equal(sameGatewayInfo.autoCandidate, null);
  assert.match(sameGatewayInfo.reason, /无法唯一/);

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

test("会话列表分页读取完整；未读完时不自动选择", async (t) => {
  const checkout = await checkoutWithDispatch(t);
  const paged = fakePaseo({
    profiles: [profile(), profile({ id: "cch-dispatch", provider: "codex-cch", name: "CCH" })],
    pages: [
      { agents: [agent({ id: "p1", provider: "codex-cchp" })], pageInfo: { hasMore: true, nextCursor: "1" } },
      { agents: [agent({ id: "p2", provider: "codex-cch" })], pageInfo: { hasMore: false, nextCursor: null } },
    ],
  });
  const info = await collectDispatchShortcut(paged, "wks_1", checkout);
  assert.equal(paged.calls.length, 2);
  assert.equal(paged.calls[1].page.cursor, "1");
  assert.deepEqual(info.activeGateways, ["cch", "cchp"]);
  assert.equal(info.autoCandidate, null);
  assert.match(info.reason, /多个活跃网关/);

  const incomplete = fakePaseo({
    pages: [
      { agents: [agent()], pageInfo: { hasMore: true, nextCursor: null } },
    ],
  });
  const incompleteInfo = await collectDispatchShortcut(incomplete, "wks_1", checkout);
  assert.equal(incompleteInfo.autoCandidate, null);
  assert.match(incompleteInfo.reason, /未完整读取/);

  const looped = fakePaseo({
    pages: [
      { agents: [agent()], pageInfo: { hasMore: true, nextCursor: "1" } },
      { agents: [agent()], pageInfo: { hasMore: true, nextCursor: "1" } },
    ],
  });
  const loopedInfo = await collectDispatchShortcut(looped, "wks_1", checkout);
  assert.equal(looped.calls.length, 2);
  assert.equal(loopedInfo.autoCandidate, null);
  assert.match(loopedInfo.reason, /未完整读取/);
});
