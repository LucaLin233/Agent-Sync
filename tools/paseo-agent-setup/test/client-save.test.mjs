// 设置页保存准备：真实 Pressable 会把事件对象传给 onPress，不能再被当成提示词正文。
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

const HOOK = `
export async function resolve(specifier, context, next) {
  try { return await next(specifier, context); }
  catch (error) {
    if (specifier.startsWith(".") && !/\\.[cm]?[jt]sx?$/.test(specifier)) return next(specifier + ".ts", context);
    throw error;
  }
}`;
register(`data:text/javascript,${encodeURIComponent(HOOK)}`);

const { prepareSave, promptValueFor } = await import("../client/save.ts");

const meta = {
  providers: ["codex-cchp", "claude-cchp"],
  effectiveProviders: ["codex-cchp", "claude-cchp"],
  settings: {},
  ignored: [],
  shared: {
    enabled: true, includeSkillIndex: true, includeBackground: false,
    checkout: "/managed", skillsRoot: "/managed/skills", configured: true,
    startupArtifact: "/managed/AGENTS.md", maxStartupBytes: 65536,
    startup: { source: "artifact", text: "受信正文", defaultText: "受信正文", error: null },
    importedRoot: "/paseo/imported", managed: [], managedError: null, importedError: null, imported: [],
  },
  mcp: {
    enabled: true, bridgeConfigured: true,
    servers: [
      { id: "keep", name: "mcp_env_keep", transport: "bridge-http", auth: null, url: null,
        command: null, allowedProviders: ["codex-cchp", "claude-cchp"], editable: {} },
    ],
  },
};

const draft = () => ({
  sharedEnabled: true,
  skillsEnabled: true,
  disabledSkills: ["imported-skill", "managed-skill"],
  servers: [{ id: "keep", enabled: false, providers: [] }],
  publicServers: [],
});

// React Native Pressable 的实际形状：nativeEvent + persist，且没有 trim。
const pressEvent = { nativeEvent: { pageX: 12, pageY: 34, timestamp: 1 }, persist() {} };

test("Pressable 事件参数不再被当成提示词覆盖值，保存准备不抛异常", () => {
  assert.equal(promptValueFor(pressEvent, "输入框正文"), "输入框正文");
  const prepared = prepareSave({ draft: draft(), meta, promptDraft: "输入框正文", override: pressEvent });
  assert.equal(prepared.error, null);
  assert.equal(prepared.payload.sharedPrompt, "输入框正文");
  assert.deepEqual(prepared.payload.disabledSkills, ["imported-skill", "managed-skill"]);
  // 草稿里的显式空绑定按旧版语义原样回写，服务端据此关闭该服务。
  assert.deepEqual(prepared.payload.servers, [{ id: "keep", enabled: false, providers: [] }]);
});

test("显式字符串覆盖仍用于恢复默认", () => {
  const prepared = prepareSave({ draft: draft(), meta, promptDraft: "自定义", override: "" });
  assert.equal(prepared.error, null);
  assert.equal(prepared.payload.sharedPrompt, "");
  const same = prepareSave({ draft: draft(), meta, promptDraft: "受信正文", override: undefined });
  assert.equal(same.payload.sharedPrompt, "", "与受信启动件相同也写空串，避免固化默认原文");
});

test("保存前错误走返回错误，不以同步异常冒泡", () => {
  const bad = { ...draft(), publicServers: [{ id: "pub", enabled: true, url: "http://example.invalid/mcp" }] };
  const prepared = prepareSave({ draft: bad, meta, promptDraft: "x" });
  assert.equal(prepared.payload, null);
  assert.match(prepared.error, /pub：只接受 https/);

  const long = prepareSave({ draft: draft(), meta, promptDraft: "x".repeat(65537) });
  assert.equal(long.payload, null);
  assert.match(long.error, /超过受信配置的 65536 字节上限/);
});
