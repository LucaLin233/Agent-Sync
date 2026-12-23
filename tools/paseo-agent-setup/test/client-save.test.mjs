// 设置页保存载荷的迁移契约。
import test from "node:test";
import assert from "node:assert/strict";
import "./support/ts-resolve.mjs";

const { prepareSave } = await import("../client/save.ts");
const meta = {
  providers: ["codex-cchp", "claude-cchp"],
  mcp: { servers: [{ id: "keep", allowedProviders: ["codex-cchp", "claude-cchp"] }] },
};

test("新保存只写现代索引开关，保留旧收窄的技能和 MCP 绑定", () => {
  const prepared = prepareSave({ meta, draft: {
    providers: ["codex-cchp"], sharedEnabled: false, includeSkillIndex: true,
    skillsEnabled: true, sharedPrompt: "retired content",
    disabledSkills: ["imported-skill", "managed-skill"],
    servers: [{ id: "keep", enabled: false, providers: [] }],
    publicServers: [],
  } });
  assert.deepEqual(prepared, { error: null, payload: {
    providers: ["codex-cchp"], skillsEnabled: true,
    disabledSkills: ["imported-skill", "managed-skill"],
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
