// 设置页保存载荷的迁移契约。
import test from "node:test";
import assert from "node:assert/strict";
import "./support/ts-resolve.mjs";

const { prepareSave, unadoptedAfterSave, serviceCanEnable, effectiveBinding } = await import("../client/save.ts");
const meta = {
  providers: ["codex-cchp", "claude-cchp"],
  mcp: { servers: [{ id: "keep", allowedProviders: ["codex-cchp", "claude-cchp"] }] },
};

test("保存只写现代 MCP 字段，忽略旧顶层 provider 与技能字段，保留旧收窄的服务绑定", () => {
  const prepared = prepareSave({ meta, draft: {
    providers: ["codex-cchp"], sharedEnabled: false, includeSkillIndex: true,
    skillsEnabled: true, sharedPrompt: "retired content",
    disabledSkills: ["imported-skill", "managed-skill"],
    servers: [{ id: "keep", enabled: false, providers: [] }],
    publicServers: [],
  } });
  assert.deepEqual(prepared, { error: null, payload: {
    servers: [{ id: "keep", enabled: false, providers: [] }],
    publicServers: [],
  } });
});

test("非法公开服务地址在保存前被拒绝", () => {
  const prepared = prepareSave({ meta, draft: {
    publicServers: [{ id: "pub", enabled: true, url: "http://example.invalid/mcp" }],
  } });
  assert.deepEqual(prepared, { payload: null, error: "pub：只接受 https:// 地址" });
});

const fullMeta = {
  providers: ["codex-cchp", "claude-cchp"],
  settings: {
    mcpEnabled: true,
    servers: [
      { id: "keep", enabled: true, providers: ["codex-cchp"] },
      { id: "other", enabled: false, providers: ["claude-cchp"] },
    ],
    publicServers: [],
  },
  ignored: [],
  mcp: {
    enabled: true, bridgeConfigured: true,
    servers: [
      { id: "keep", allowedProviders: ["codex-cchp", "claude-cchp"] },
      { id: "other", allowedProviders: ["claude-cchp"] },
    ],
  },
};

test("正常收窄保存后按服务 ID 核对，采用结果一致时无未采用项", () => {
  const payload = {
    servers: [
      { id: "keep", enabled: true, providers: ["codex-cchp"] },
      { id: "other", enabled: true },
    ],
    publicServers: [],
  };
  const metaAfter = structuredClone(fullMeta);
  metaAfter.settings.servers = [
    { id: "keep", enabled: true, providers: ["codex-cchp"] },
    { id: "other", enabled: true, providers: ["claude-cchp"] },
  ];
  assert.deepEqual(unadoptedAfterSave({ payload, meta: metaAfter }), []);
});

test("空绑定开启与无交集绑定由 serviceCanEnable 拒绝，且保存后指出未采用项", () => {
  assert.equal(serviceCanEnable([], ["codex-cchp"], ["codex-cchp"]), false);
  assert.equal(serviceCanEnable(["claude-cchp"], ["codex-cchp"], ["codex-cchp"]), false);
  assert.equal(serviceCanEnable(undefined, ["codex-cchp"], ["codex-cchp"]), true);
  assert.deepEqual(effectiveBinding(["rogue", "codex-cchp"], ["codex-cchp"], ["codex-cchp"]), ["codex-cchp"]);
  const metaAfter = structuredClone(fullMeta);
  metaAfter.settings.servers = [
    { id: "keep", enabled: false, providers: [] },
    { id: "other", enabled: false, providers: ["claude-cchp"] },
  ];
  const unadopted = unadoptedAfterSave({
    payload: { servers: [{ id: "keep", enabled: true, providers: [] }], publicServers: [] },
    meta: metaAfter,
  });
  assert.deepEqual(unadopted, [
    { id: "keep", kind: "trusted", reason: "绑定为空或与许可无交集，未开启" },
  ]);
});

test("公开服务无接收方、被忽略、provider 集合或启停不一致都按 ID 指出", () => {
  const base = {
    providers: ["codex-cchp", "claude-cchp"],
    settings: {
      mcpEnabled: true, servers: [], publicServers: [],
    },
    ignored: [
      { id: "dup", reason: "id_conflicts_with_trusted_server" },
      { id: "nobody", reason: "no_provider_selected" },
    ],
    mcp: { enabled: true, bridgeConfigured: true, servers: [] },
  };
  const unadopted = unadoptedAfterSave({
    payload: {
      servers: [],
      publicServers: [
        { id: "dup", enabled: true, url: "https://dup.example.invalid/mcp" },
        { id: "nobody", enabled: true, providers: [], url: "https://nobody.example.invalid/mcp" },
        { id: "drift", enabled: true, providers: ["codex-cchp"], url: "https://drift.example.invalid/mcp" },
        { id: "bound", enabled: true, providers: ["codex-cchp"], url: "https://bound.example.invalid/mcp" },
      ],
    },
    meta: {
      ...base,
      settings: {
        ...base.settings,
        publicServers: [
          { id: "drift", enabled: false, providers: ["codex-cchp"], url: "https://drift.example.invalid/mcp" },
          { id: "bound", enabled: true, providers: ["claude-cchp"], url: "https://bound.example.invalid/mcp" },
        ],
      },
    },
  });
  assert.deepEqual(unadopted.map((item) => [item.id, item.reason]), [
    ["dup", "与受信服务 ID 冲突，未采用"],
    ["nobody", "没有可接收的 provider，未采用"],
    ["drift", "启停状态与保存值不一致"],
    ["bound", "有效 provider 集合与保存值不一致"],
  ]);
});


test("公开服务集合双向差分：并发恢复已删服务或地址变化被指出", () => {
  const base = {
    providers: ["codex-cchp"],
    settings: {
      mcpEnabled: true,
      servers: [],
      publicServers: [
        { id: "keep", enabled: true, providers: ["codex-cchp"], url: "https://keep.example.invalid/mcp" },
        { id: "stale", enabled: true, providers: ["codex-cchp"], url: "https://stale.example.invalid/mcp" },
      ],
    },
    ignored: [],
    mcp: { enabled: true, bridgeConfigured: true, servers: [] },
  };
  // 保存时删掉 stale、更新 keep 地址；服务端却回写旧值/恢复 stale
  const unadopted = unadoptedAfterSave({
    payload: {
      servers: [],
      publicServers: [
        { id: "keep", enabled: true, providers: ["codex-cchp"], url: "https://new.example.invalid/mcp" },
      ],
    },
    meta: base,
  });
  assert.deepEqual(unadopted.map((item) => [item.id, item.reason]), [
    ["keep", "地址与保存值不一致"],
    ["stale", "服务端回读含未保存的服务"],
  ]);
  // 正常删除与更新时无未采用项
  const healthy = structuredClone(base);
  healthy.settings.publicServers = [
    { id: "keep", enabled: true, providers: ["codex-cchp"], url: "https://new.example.invalid/mcp" },
  ];
  assert.deepEqual(unadoptedAfterSave({
    payload: {
      servers: [],
      publicServers: [
        { id: "keep", enabled: true, providers: ["codex-cchp"], url: "https://new.example.invalid/mcp" },
      ],
    },
    meta: healthy,
  }), []);
});
