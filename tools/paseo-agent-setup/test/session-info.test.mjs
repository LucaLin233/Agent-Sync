// 当前会话信息采集：只使用合成数据与临时目录，不连真实 daemon。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import "./support/ts-resolve.mjs";

const {
  collectSessionInfo,
  readAgentSnapshot,
  createContributionTracker,
  snapshotRequestForCapture,
  snapshotResultForCapture,
} = await import("../server/session-info.ts");
let registerDispatch;
try { ({ registerDispatch } = await import("../server/dispatch.ts")); } catch { registerDispatch = null; }
const { buildAppliedMcp } = await import("../server/mcp.ts");
const { parseConfig, serverName, checkoutFromConfig, deployedRoleHistoryFromConfig, loadConfig, loadConfigWithCheckout, ConfigError } = await import("../server/config.ts");
const { applySetupDetailed } = await import("../server/context.ts");
const { sessionInfoSchema, sessionInfoRpc } = await import("../shared/session-info.ts");

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const ROLE_FILES = {
  dispatch: "prompt/DISPATCH.md",
  implement: "subagents/IMPLEMENT.md",
  review: "subagents/REVIEW.md",
};
const ROLE_NAMES = {
  dispatch: "总控调度",
  implement: "任务执行",
  review: "独立审查",
};

function tempDir(t, prefix) {
  return mkdtemp(join(tmpdir(), prefix)).then(async (dir) => {
    t.after(() => rm(dir, { recursive: true, force: true }));
    return dir;
  });
}

async function writeRoleSource(root, key, body) {
  const path = join(root, ROLE_FILES[key]);
  await mkdir(join(root, ROLE_FILES[key], ".."), { recursive: true });
  await writeFile(path, body);
  return { file: path, name: ROLE_NAMES[key], body, wrapper: `受管会话角色：${ROLE_NAMES[key]}。\n\n${body}` };
}

async function writeRoleSources(root, bodies) {
  for (const [key, body] of Object.entries(bodies)) await writeRoleSource(root, key, body);
}

const BODY = `你是任务执行，负责代码。\n正文末尾\n`;

function requestFor(overrides = {}) {
  return {
    agentId: "agent_1", workspaceId: "wks_1", provider: "codex-cchp", cwd: "/tmp/work",
    reason: "create", purpose: "interactive", title: null, background: false, labels: {}, metadata: {},
    capabilities: { tools: true, disabledTools: ["tool_x"], appendSystemPrompt: true, mcpServers: true },
    appendSystemPrompt: ["prior"], tools: [], env: { SECRET: "x" }, mcpServers: {},
    ...overrides,
  };
}

function fakePaseo(overrides = {}, id = "agent_1") {
  const agent = {
    id,
    title: "测试会话",
    provider: "codex-cchp",
    model: "deepseek-flash",
    currentModeId: "full-access",
    effectiveThinkingOptionId: "high",
    status: "running",
    cwd: "/tmp/work",
    createdAt: "2026-12-27T10:30:00.000Z",
    lastUsage: { inputTokens: 900, outputTokens: 300, contextWindowUsedTokens: 12000, contextWindowMaxTokens: 128000 },
    workspaceId: "wks_1",
    background: false,
    labels: { "paseo.parent-agent-id": "parent_1" },
    archivedAt: null,
    capabilities: { supportsMcpServers: true, supportsStreaming: true, supportsToolInvocations: false },
    persistence: { provider: "codex-cchp", sessionId: "s1", metadata: { systemPrompt: `受管会话角色：任务执行。\n\n${BODY}` } },
    runtimeInfo: { model: "deepseek-flash", modeId: "full-access", thinkingOptionId: "high" },
  };
  const config = {
    daemon: {
      defaultSystemPrompt: true,
      appendSystemPrompt: "私人追加正文 LINE-ONLY\n第二行",
      agentProfiles: [
        { id: "cchp-implement", name: "任务执行", provider: "codex-cchp", model: "deepseek-flash", modeId: "full-access", systemPrompt: `受管会话角色：任务执行。\n\n${BODY}` },
      ],
      mcp: { enabled: true, injectIntoAgents: true },
      tools: { enabled: true, groups: { orchestration: true } },
      browserTools: { enabled: true },
      providers: {
        "codex-cchp": { paseoTools: { enabled: true, disabledTools: ["shell"] } },
      },
    },
    agents: {
      providers: {
        "codex-cchp": { paseoTools: { enabled: false, disabledTools: ["from_agents"] } },
      },
      skills: { selection: { mode: "custom", skills: ["luca-core"] } },
    },
    pluginsEnabled: true,
    plugins: { "paseo-agent-setup": { source: "directory", path: "/x", enabled: true }, "a-paseo-tools": { source: "directory", path: "/y" } },
    envOverrides: { SECRET_TOKEN: "do-not-return", OTHER: "x" },
    appendSystemPrompt: "TOP-LEVEL-PRIVATE",
  };
  const providers = {
    entries: [{
      provider: "codex-cchp", status: "ready", enabled: true, source: "custom", label: "CCHP",
      models: [{ id: "deepseek-flash" }], modes: [{ id: "full-access" }], defaultModeId: "full-access", launchWrap: true,
    }],
  };
  return {
    agents: { ref: () => ({
      refresh: async () => ({ agent }),
      commands: async () => ({
        agentId: "agent_1", error: null,
        commands: [
          { name: "skill-a", description: "技能 A", argumentHint: "", kind: "skill" },
          { name: "help", description: "帮助", argumentHint: "", kind: "command" },
        ],
      }),
    }) },
    config: { get: async () => ({ requestId: "r", config }) },
    providers: { snapshot: async () => providers },
    ...overrides,
  };
}

function context(root = "", extra = {}) {
  return {
    checkout: root,
    skills: null,
    mcpServers: [],
    tracker: createContributionTracker(),
    settings: { configured: true, available: true, error: null },
    ...extra,
  };
}

test("SI-04 角色六态：wrapped/bare 的 exact、trimmed、mismatch、missing、unverified（含歧义与读取错误）", async (t) => {
  const root = await tempDir(t, "session-info-roles-");
  const bodies = Object.fromEntries(Object.keys(ROLE_FILES).map((key) => [key, `你是${ROLE_NAMES[key]}，负责角色。\n正文\n`]));
  bodies.implement = BODY;
  await writeRoleSources(root, bodies);
  const base = fakePaseo();
  const originalAgent = (await base.agents.ref().refresh()).agent;
  originalAgent.persistence.metadata.systemPrompt = `受管会话角色：任务执行。\n\n${bodies.implement}`;

  // wrapped exact / trimmed / mismatch
  let info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.roleMatch, "exact");
  assert.equal(info.prompt.sourceForm, "wrapped");
  assert.equal(info.prompt.roleMatchSource, "wrapped");
  assert.equal(info.prompt.declaredRole, "任务执行");
  assert.equal(info.prompt.profile?.match, "exact");
  assert.equal(info.prompt.note, "保存的角色提示词与当前部署逐字节一致。");
  assert.equal(sessionInfoSchema.safeParse(info).success, true);

  originalAgent.persistence.metadata.systemPrompt = `受管会话角色：任务执行。\n\n${bodies.implement}\n`;
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.roleMatch, "trimmed");
  assert.equal(info.prompt.roleMatchSource, "wrapped");
  assert.equal(info.prompt.ok, true);
  assert.equal(info.prompt.profile?.match, "exact");
  assert.match(info.prompt.note, /匹配（仅首尾空白不同，内部字节未改变）/);
  assert.equal(info.prompt.note.includes("基本"), false);

  originalAgent.persistence.metadata.systemPrompt = `受管会话角色：任务执行。\n\n${bodies.implement.replace("正文", "被改过")}`;
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.roleMatch, "mismatch");
  assert.equal(info.prompt.roleMatchSource, "none");
  assert.equal(info.prompt.note, "保存的角色提示词与当前部署不一致。");

  // 声明错配、提示词缺失或正文被截断都不能落入 trimmed 匹配。
  originalAgent.persistence.metadata.systemPrompt = `受管会话角色：未登记角色。\n\n${bodies.implement}`;
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.roleMatch, "mismatch");
  assert.equal(info.prompt.roleName, null);
  assert.equal(info.prompt.declaredRole, null);
  assert.equal(info.prompt.note, "已保存的角色声明不在已登记的三角色中。");

  originalAgent.persistence.metadata.systemPrompt = `受管会话角色：任务执行。\n\n${bodies.implement.slice(0, 8)}`;
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.roleMatch, "mismatch");
  assert.equal(info.prompt.roleName, "任务执行");

  originalAgent.persistence.metadata.systemPrompt = "";
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.ok, true);
  assert.equal(info.prompt.roleMatch, "missing");
  assert.equal(info.prompt.note, "当前会话未保存角色提示词。");

  originalAgent.persistence.metadata.systemPrompt = null;
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.ok, true);
  assert.equal(info.prompt.roleMatch, "missing");
  assert.equal(info.prompt.note, "当前会话未保存角色提示词。");

  // 尚无 persistence（如无项目 Codex 切换后、首条消息前）：待验证而非缺失。
  const savedPersistence = originalAgent.persistence;
  originalAgent.persistence = null;
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.ok, true);
  assert.equal(info.prompt.roleMatch, "pending");
  assert.equal(info.prompt.note, "当前会话尚未写入持久化记录，待首条消息后核验角色提示词。");
  assert.equal(info.agent.persistedSystemPrompt.present, false);
  assert.equal(sessionInfoSchema.safeParse(info).success, true);
  originalAgent.persistence = savedPersistence;

  // 声明检测副本先去前导空白；全文仍保持原内容，仅判为 trimmed。
  originalAgent.persistence.metadata.systemPrompt = `\n  \n受管会话角色：任务执行。\n\n${bodies.implement}`;
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.roleName, "任务执行");
  assert.equal(info.prompt.declaredRole, "任务执行");
  assert.equal(info.prompt.roleMatch, "trimmed");
  assert.equal(info.prompt.sourceForm, "wrapped");
  assert.equal(info.prompt.roleMatchSource, "wrapped");
  assert.equal(info.prompt.profile?.match, "exact", "Profile 始终按声明包装比较，不受会话前导空白影响");

  // bare exact / trimmed（纯角色正文，无声明；不依赖 SDK 来源，declaredRole 必须为空）
  originalAgent.persistence.metadata.systemPrompt = bodies.implement;
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.roleName, "任务执行");
  assert.equal(info.prompt.declaredRole, null);
  assert.equal(info.prompt.roleMatch, "exact");
  assert.equal(info.prompt.sourceForm, "bare");
  assert.equal(info.prompt.roleMatchSource, "bare");

  originalAgent.persistence.metadata.systemPrompt = bodies.implement + "\n";
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.roleMatch, "trimmed");
  assert.equal(info.prompt.sourceForm, "bare");
  assert.equal(info.prompt.declaredRole, null);
  assert.match(info.prompt.note, /匹配（仅首尾空白不同，纯角色正文，未写入声明，内部字节未改变）/);
  assert.equal(info.prompt.note.includes("基本"), false);

  // 纯角色正文被截断或改动时不得按 trim 匹配放过（无声明且不匹配时按既有口径归为未找到）。
  originalAgent.persistence.metadata.systemPrompt = bodies.implement.slice(0, -3);
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.roleMatch, "missing");
  assert.equal(info.prompt.sourceForm, "unknown");
  assert.equal(info.prompt.note, "未找到受管角色匹配（可能是普通会话）。");

  // 纯正文带前导空白：仍按纯正文匹配，不产生声明角色。
  originalAgent.persistence.metadata.systemPrompt = "\n  " + bodies.implement;
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.roleName, "任务执行");
  assert.equal(info.prompt.declaredRole, null);
  assert.equal(info.prompt.sourceForm, "bare");
  assert.equal(info.prompt.roleMatch, "trimmed");

  // no managed declaration, no bare match: ordinary session, still successful
  originalAgent.persistence.metadata.systemPrompt = "普通会话提示词";
  info = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(info.prompt.roleMatch, "missing");
  assert.equal(info.prompt.roleName, null);
  assert.equal(info.prompt.ok, true);

  // ambiguous: two identical role bodies
  const dupRoot = await tempDir(t, "session-info-ambiguous-");
  const dupBodies = Object.fromEntries(Object.keys(ROLE_FILES).map((key) => [key, `你是${ROLE_NAMES[key]}，同样正文。\n`]));
  dupBodies.implement = "完全相同的纯正文";
  dupBodies.review = "完全相同的纯正文";
  await writeRoleSources(dupRoot, dupBodies);
  originalAgent.persistence.metadata.systemPrompt = "完全相同的纯正文";
  info = await collectSessionInfo(base, "agent_1", context(dupRoot));
  assert.equal(info.prompt.ok, true);
  assert.equal(info.prompt.roleMatch, "unverified");
  assert.equal(info.prompt.roleMatchSource, "ambiguous");

  // one role missing on disk + bare prompt: cannot prove it's not the missing role.
  const partialRoot = await tempDir(t, "session-info-partial-");
  await writeRoleSources(partialRoot, { dispatch: bodies.dispatch, review: bodies.review });
  originalAgent.persistence.metadata.systemPrompt = bodies.dispatch;
  info = await collectSessionInfo(base, "agent_1", context(partialRoot));
  assert.equal(info.prompt.roleMatch, "unverified");
  assert.equal(info.prompt.roleMatchSource, "ambiguous");

  // 部分源缺失且纯正文无匹配：不能当作确定普通会话。
  originalAgent.persistence.metadata.systemPrompt = "普通会话提示词";
  info = await collectSessionInfo(base, "agent_1", context(partialRoot));
  assert.equal(info.prompt.ok, false);
  assert.equal(info.prompt.error, "role_sources_unavailable");
  assert.equal(info.prompt.roleMatch, "unverified");
  assert.equal(info.prompt.declaredRole, null);

  // source read fails entirely
  originalAgent.persistence.metadata.systemPrompt = "普通会话提示词";
  info = await collectSessionInfo(base, "agent_1", context(join(root, "missing-root")));
  assert.equal(info.prompt.ok, false);
  assert.equal(info.prompt.error, "role_sources_unavailable");
  assert.equal(info.prompt.roleMatch, "unverified");

  // no checkout configured: unverified, not ordinary
  info = await collectSessionInfo(base, "agent_1", context(""));
  assert.equal(info.prompt.ok, false);
  assert.equal(info.prompt.error, "role_sources_unavailable");
  assert.equal(info.prompt.roleMatch, "unverified");

  // agent snapshot fails
  const failedAgent = fakePaseo({ agents: { ref: () => ({
    refresh: async () => { throw new Error("private-agent-detail"); },
    commands: async () => { throw new Error("private-command-detail"); },
  }) } });
  info = await collectSessionInfo(failedAgent, "agent_1", context(root));
  assert.equal(info.agent.ok, false);
  assert.equal(info.agent.error, "agent_read_failed");
  assert.equal(info.prompt.ok, false);
  assert.equal(info.prompt.error, "agent_read_failed");
  assert.equal(JSON.stringify(info).includes("private-agent-detail"), false);

  // config read fails
  const failedConfig = fakePaseo({ config: { get: async () => { throw new Error("private-config-detail"); } } });
  info = await collectSessionInfo(failedConfig, "agent_1", context(root));
  assert.equal(info.daemon.ok, false);
  assert.equal(info.daemon.error, "config_read_failed");
  assert.equal(info.prompt.ok, false);
  assert.equal(info.prompt.error, "config_read_failed");
  assert.equal(info.prompt.profilesError, "config_read_failed");
  assert.equal(JSON.stringify(info).includes("private-config-detail"), false);
});

test("SI-04 Profile 只按实际 provider 网关与精确 Profile ID 匹配；受管 Profile 恒按声明包装全文比较（纯正文判 mismatch）", async (t) => {
  const root = await tempDir(t, "session-info-profile-");
  await writeRoleSource(root, "implement", BODY);
  const base = fakePaseo();
  const agent = (await base.agents.ref().refresh()).agent;
  const make = async (profiles) => collectSessionInfo({
    ...base,
    config: { get: async () => ({ requestId: "r", config: { daemon: { agentProfiles: profiles } } }) },
  }, "agent_1", context(root));

  // Profile matches wrapped prompt and exact gateway-specific id.
  let info = await make([{ id: "cchp-implement", name: "任务执行", provider: "codex-cchp", model: "m", modeId: "full-access", systemPrompt: `受管会话角色：任务执行。\n\n${BODY}` }]);
  assert.equal(agent.provider, "codex-cchp");
  assert.equal(info.prompt.profile?.id, "cchp-implement");
  assert.equal(info.prompt.profile?.match, "exact");

  for (const provider of ["dim-cchp", "dim-cch"]) {
    agent.provider = provider;
    const profile = { provider, id: provider + "-implement", name: "任务执行", systemPrompt: agent.persistence.metadata.systemPrompt };
    assert.equal((await make([profile])).prompt.profile?.match, "exact");
    assert.equal((await make([{ ...profile, id: provider.slice(4) + "-implement" }])).prompt.profile, null);
    assert.equal((await make([profile, profile])).prompt.profile, null);
  }
  agent.provider = "codex-cchp";
  // Saved managed Profile is always compared with the wrapped role source: pure body mismatches.
  info = await make([{ id: "cchp-implement", name: "任务执行", provider: "codex-cchp", model: "m", modeId: "full-access", systemPrompt: BODY }]);
  assert.equal(info.prompt.profile?.match, "mismatch");

  // Wrong gateway prefix, same provider must not match.
  info = await make([{ id: "cch-implement", name: "任务执行", provider: "codex-cchp", model: "m", modeId: "full-access", systemPrompt: BODY }]);
  assert.equal(info.prompt.profile, null);

  // Correct gateway, wrong provider must not match.
  info = await make([{ id: "cchp-implement", name: "任务执行", provider: "codex-cch", model: "m", modeId: "full-access", systemPrompt: BODY }]);
  assert.equal(info.prompt.profile, null);

  // Same gateway, another role must not match.
  info = await make([{ id: "cchp-review", name: "独立审查", provider: "codex-cchp", model: "m", modeId: "full-access", systemPrompt: BODY }]);
  assert.equal(info.prompt.profile, null);

  // 仅首尾空白差异的 Profile 保留 trimmed 技术状态，不改变内部字节；会话在 Profile 之外仍按自身来源判定。
  agent.persistence.metadata.systemPrompt = `受管会话角色：任务执行。\n\n${BODY}`;
  info = await make([{ id: "cchp-implement", name: "任务执行", provider: "codex-cchp", model: "m", modeId: "full-access", systemPrompt: ` 受管会话角色：任务执行。\n\n${BODY}\n` }]);
  assert.equal(info.prompt.roleMatch, "exact");
  assert.equal(info.prompt.profile?.match, "trimmed");
  assert.equal(info.prompt.profile?.systemPromptLength, ` 受管会话角色：任务执行。\n\n${BODY}\n`.length);

  // 反向混合态：会话 trimmed，但 Profile 正文不一致，仍保留 Profile mismatch。
  agent.persistence.metadata.systemPrompt = `受管会话角色：任务执行。\n\n${BODY}\n`;
  info = await make([{ id: "cchp-implement", name: "任务执行", provider: "codex-cchp", model: "m", modeId: "full-access", systemPrompt: "different" }]);
  assert.equal(info.prompt.roleMatch, "trimmed");
  assert.equal(info.prompt.profile?.match, "mismatch");
});

test("SI-01 白名单投影：私人追加与角色首行不返回原文，URL 只保留安全字段，异常只用固定码", async () => {
  const info = await collectSessionInfo(fakePaseo(), "agent_1", context("", {
    mcpServers: [{
      id: "exa", name: "mcp_env_exa", enabled: true, transport: "http", hasAuth: true,
      providers: ["codex-cchp"], url: "https://user:hunter2@example.invalid:8443/private/path?tools=secret-query#frag",
    }],
  }));
  const raw = JSON.stringify(info);
  assert.equal(raw.includes("私人追加正文"), false);
  assert.equal(raw.includes("LINE-ONLY"), false);
  assert.equal(raw.includes("TOP-LEVEL-PRIVATE"), false);
  assert.equal(raw.includes("受管会话角色："), false, "不返回 saved prompt 的首行");
  assert.equal(raw.includes("普通会话提示词"), false);
  assert.equal(raw.includes("hunter2"), false);
  assert.equal(raw.includes("secret-query"), false);
  assert.equal(raw.includes("private/path"), false);
  assert.equal(raw.includes("frag"), false);
  assert.equal(raw.includes("do-not-return"), false);
  assert.equal(raw.includes("SECRET_TOKEN"), true, "只列环境变量键名");
  assert.equal(info.mcp.declared.servers[0].url, null, "含 userinfo 的 URL 不投影");
  const safeUrl = await collectSessionInfo(fakePaseo(), "agent_1", context("", {
    mcpServers: [{
      id: "exa", name: "mcp_env_exa", enabled: true, transport: "http", hasAuth: true,
      providers: ["codex-cchp"], url: "https://example.invalid:8443/private/path?tools=secret-query#frag",
    }],
  }));
  assert.deepEqual(safeUrl.mcp.declared.servers[0].url, { scheme: "https", host: "example.invalid", hasQuery: true });
  assert.equal(JSON.stringify(safeUrl).includes("secret-query"), false);
  assert.equal(JSON.stringify(safeUrl).includes("private/path"), false);
  assert.equal(sessionInfoSchema.safeParse(info).success, true);
});

test("SI-02 技能扫描复用受管/导入边界：缺目录、软链与占位目录按固定码返回", async (t) => {
  const root = await tempDir(t, "session-info-skills-");
  const managedRoot = join(root, "managed");
  const importedRoot = join(root, "imported");
  await mkdir(join(managedRoot, "luca-core"), { recursive: true });
  await writeFile(join(managedRoot, "luca-core", "SKILL.md"), "---\nname: luca-core\ndescription: 核心\n---\n正文");
  await mkdir(join(importedRoot, "ready"), { recursive: true });
  await writeFile(join(importedRoot, "ready", "SKILL.md"), "---\nname: ready\ndescription: 就绪\n---\n正文");
  await mkdir(join(importedRoot, "publishing"), { recursive: true });
  const base = fakePaseo();
  const ctx = {
    checkout: "", skills: { enabled: true, managedRoot, importedRoot, disabled: ["luca-work"] }, mcpServers: [], tracker: createContributionTracker(),
    settings: { configured: true, available: true, error: null },
  };
  let info = await collectSessionInfo(base, "agent_1", ctx);
  assert.equal(info.skills.declared.ok, true);
  assert.deepEqual(info.skills.declared.managed.map((s) => s.name), ["luca-core"]);
  assert.deepEqual(info.skills.declared.imported.map((s) => s.name), ["ready"], "发布占位目录跳过");

  // Missing managed root: strict listSkills reports fixed code.
  info = await collectSessionInfo(base, "agent_1", { ...ctx, skills: { ...ctx.skills, managedRoot: join(root, "missing") } });
  assert.equal(info.skills.declared.ok, false);
  assert.equal(info.skills.declared.managedError, "skills_root_unreadable");

  // Symlinked imported root dir is rejected.
  const linkedRoot = join(root, "imported-link");
  await symlink(importedRoot, linkedRoot);
  info = await collectSessionInfo(base, "agent_1", { ...ctx, skills: { ...ctx.skills, importedRoot: linkedRoot } });
  assert.equal(info.skills.declared.importedError, "import_root_invalid");

  // Symlinked skill directory is rejected.
  const dirLinkRoot = join(root, "imported-dir-link");
  await mkdir(dirLinkRoot, { recursive: true });
  await symlink(join(importedRoot, "ready"), join(dirLinkRoot, "ready"));
  info = await collectSessionInfo(base, "agent_1", { ...ctx, skills: { ...ctx.skills, importedRoot: dirLinkRoot } });
  assert.equal(info.skills.declared.importedError, "import_root_invalid");

  // Symlinked SKILL.md file is rejected.
  const fileLinkRoot = join(root, "imported-file-link");
  await mkdir(join(fileLinkRoot, "ready"), { recursive: true });
  await symlink(join(importedRoot, "ready", "SKILL.md"), join(fileLinkRoot, "ready", "SKILL.md"));
  info = await collectSessionInfo(base, "agent_1", { ...ctx, skills: { ...ctx.skills, importedRoot: fileLinkRoot } });
  assert.equal(info.skills.declared.importedError, "import_root_invalid");
});

test("PR-CFG-01 MCP 声明状态：无受信配置为空声明，首读失败未验证，已有有效快照后保留并带诊断", async () => {
  const servers = [{
    id: "plain", name: "mcp_env_plain", enabled: true, transport: "http",
    hasAuth: false, providers: ["codex-cchp"], url: "https://plain.example.invalid/mcp",
  }];
  // 无受信配置：正常空声明，即使传入默认项也不冒用。
  let info = await collectSessionInfo(fakePaseo(), "agent_1", context("", {
    settings: { configured: false, available: false, error: null },
    mcpServers: servers,
  }));
  assert.equal(info.mcp.declared.ok, true);
  assert.equal(info.mcp.declared.error, null);
  assert.deepEqual(info.mcp.declared.servers, []);

  // 有受信配置但尚无有效设置快照：失败态，不把默认项当已生效声明。
  info = await collectSessionInfo(fakePaseo(), "agent_1", context("", {
    settings: { configured: true, available: false, error: "settings_read_failed" },
    mcpServers: servers,
  }));
  assert.equal(info.mcp.declared.ok, false);
  assert.equal(info.mcp.declared.error, "settings_read_failed");
  assert.deepEqual(info.mcp.declared.servers, []);
  assert.match(info.mcp.declared.note, /暂无法确认/);
  assert.equal(sessionInfoSchema.safeParse(info).success, true);

  // 有受信配置且尚无快照、诊断缺失时给固定兜底码而非 null。
  info = await collectSessionInfo(fakePaseo(), "agent_1", context("", {
    settings: { configured: true, available: false, error: null },
    mcpServers: servers,
  }));
  assert.equal(info.mcp.declared.ok, false);
  assert.equal(info.mcp.declared.error, "settings_unavailable");

  // 已有有效快照后更新失败：保留上一有效结果，并带固定诊断与沿用说明。
  info = await collectSessionInfo(fakePaseo(), "agent_1", context("", {
    settings: { configured: true, available: true, error: "settings_rejected" },
    mcpServers: servers,
  }));
  assert.equal(info.mcp.declared.ok, true);
  assert.equal(info.mcp.declared.error, "settings_rejected");
  assert.deepEqual(info.mcp.declared.servers.map((item) => item.id), ["plain"]);
  assert.equal(info.mcp.declared.servers[0].enabled, true);
  assert.match(info.mcp.declared.note, /上一有效快照/);
  assert.equal(sessionInfoSchema.safeParse(info).success, true);
});

test("SI-05 工具策略与打开能力：paseoTools、五个能力字段与旧 mcp 兼容说明", async () => {
  const tracker = createContributionTracker();
  const request = requestFor();
  const before = snapshotRequestForCapture(request);
  const after = snapshotResultForCapture({
    appendSystemPrompt: ["prior", "index"],
    mcpServers: { mcp_env_a: { type: "http" } },
    tools: [{ name: "dispatch_role" }],
  });
  tracker.capture(request, before, after, true);
  const info = await collectSessionInfo(fakePaseo(), "agent_1", context("", { tracker }));
  assert.equal(info.daemon.defaultSystemPrompt, true, "官方默认提示词开关按配置声明投影");
  assert.equal(info.daemon.providerToolPolicy.provider, "codex-cchp");
  assert.equal(info.daemon.providerToolPolicy.declared, true);
  assert.equal(info.daemon.providerToolPolicy.enabled, true);
  assert.deepEqual(info.daemon.providerToolPolicy.disabledTools, ["shell"]);
  assert.equal(info.daemon.openingCapabilities.status, "captured");
  assert.equal(info.daemon.openingCapabilities.tools, true);
  assert.deepEqual(info.daemon.openingCapabilities.disabledTools, ["tool_x"]);
  assert.equal(info.daemon.openingCapabilities.appendSystemPrompt, true);
  assert.equal(info.daemon.openingCapabilities.mcpServers, true);
  assert.equal(info.daemon.openingCapabilities.provider, "codex-cchp");
  assert.equal(info.daemon.openingCapabilities.workspaceId, "wks_1");
  assert.ok(info.daemon.openingCapabilities.capturedAt);
  assert.match(info.daemon.mcp.note, /旧 mcp.enabled 仅作兼容配置/);
  assert.match(info.daemon.mcp.note, /当前公共 API/);
  assert.doesNotMatch(info.daemon.mcp.note, /0\.22\.4/);
  assert.equal(info.daemon.tools.groups.browser, true, "browserTools 兼容映射为配置声明");
  assert.match(info.mcp.declared.note, /不证明.*加载/);
  assert.match(info.mcp.declared.note, /当前公共 API/);
  assert.doesNotMatch(info.mcp.declared.note, /0\.22\.4/);
  assert.match(info.daemon.note, /当前公共 API 不证明已进入当前会话/);
  assert.match(info.daemon.note, /官方默认提示词与私人追加独立/);
  assert.match(info.daemon.note, /非内部交互式会话/);
  assert.doesNotMatch(info.daemon.note, /0\.22\.4/);
  assert.equal(JSON.stringify(info).includes("TOP-LEVEL-PRIVATE"), false);
  assert.equal(sessionInfoSchema.safeParse(info).success, true);

  // Opening capabilities are not fabricated when there is no capture.
  const fresh = await collectSessionInfo(fakePaseo(), "agent_1", context(""));
  assert.equal(fresh.daemon.openingCapabilities.status, "unverified");
  assert.equal(fresh.daemon.openingCapabilities.tools, null);
  assert.equal(fresh.daemon.openingCapabilities.disabledTools, null);
});

test("SI-07 贡献缓存：历史不覆盖、上下文不匹配为 stale_context、总数/截断/时间保留", () => {
  const tracker = createContributionTracker();
  const request = requestFor({ appendSystemPrompt: ["p0", "p1"] });
  const before = snapshotRequestForCapture(request);
  const many = Array.from({ length: 70 }, (_, i) => `tool_${i}`);
  const after = snapshotResultForCapture({
    appendSystemPrompt: ["p0", "p1", "index"],
    mcpServers: { mcp_env_a: { type: "http" } },
    tools: many.map((name) => ({ name })),
  });
  tracker.capture(request, before, after, true);
  // History open must not overwrite the interactive capture.
  tracker.capture(requestFor({ purpose: "history", appendSystemPrompt: [] }), { appendSystemPrompt: [], mcpServers: [], tools: [] }, { appendSystemPrompt: ["history"], mcpServers: {}, tools: [] }, false);
  const captured = tracker.read("agent_1", { provider: "codex-cchp", workspaceId: "wks_1" });
  assert.equal(captured.contextMatches, true);
  assert.equal(captured.totalPrompt, 1);
  assert.equal(captured.totalMcpServers, 1);
  assert.deepEqual(captured.mcpServers, [{ id: null, name: "mcp_env_a", provider: null, providers: [] }],
    "缺归属元数据的旧捕获不能按规范化名反推，保留未确认");
  assert.equal(captured.totalTools, 70);
  assert.equal(captured.tools.length, 64);
  assert.equal(captured.truncated, true);
  assert.ok(captured.capturedAt);

  // Provider or workspace mismatch marks stale context instead of reusing old capture.
  assert.equal(tracker.read("agent_1", { provider: "claude-cchp", workspaceId: "wks_1" }).contextMatches, false);
  assert.equal(tracker.read("agent_1", { provider: "codex-cchp", workspaceId: "wks_2" }).contextMatches, false);

  // recordTools merges a later dispatch tool without duplicating or losing the context.
  const mergeTracker = createContributionTracker();
  mergeTracker.capture(request, before, snapshotResultForCapture({
    appendSystemPrompt: ["p0", "p1", "index"], mcpServers: { mcp_env_a: { type: "http" } }, tools: [{ name: "first_tool" }],
  }), true);
  mergeTracker.recordTools(request, ["dispatch_role", "dispatch_role"]);
  const merged = mergeTracker.read("agent_1");
  assert.equal(merged.tools.includes("first_tool"), true);
  assert.equal(merged.tools.includes("dispatch_role"), true);
  assert.equal(merged.totalTools, 2);
  assert.equal(merged.truncated, false);

  // Fresh tracker has no capture (unverified).
  assert.equal(createContributionTracker().read("agent_1"), undefined);
});

test("SI-03 真实 registerDispatch hook（当前 MCP-only 插件无 dispatch 模块时跳过）：命中/拒绝/重开/切换 provider 的 dispatch_role 工具增量", async (t) => {
  if (!registerDispatch) return t.skip("当前 MCP-only 插件不含 server/dispatch.ts");
  const root = await tempDir(t, "session-info-dispatch-");
  const dispatchBody = (await import("node:fs/promises")).readFile(join(REPO, "prompt", "DISPATCH.md"), "utf8");
  const body = await dispatchBody;
  await writeRoleSource(root, "dispatch", body);
  const dispatchPrompt = `受管会话角色：总控调度。\n\n${body}`;
  const profile = (provider, gateway) => ({ id: `${gateway}-dispatch`, provider, model: "gpt", modeId: "full-access", systemPrompt: dispatchPrompt });
  const profiles = [profile("codex-cchp", "cchp"), profile("codex-cch", "cch")];
  let existing = {
    id: "parent", provider: "codex-cchp", workspaceId: "ws-parent", model: "deepseek-flash",
    currentModeId: "full-access", labels: {}, persistence: { metadata: { systemPrompt: dispatchPrompt } },
  };
  const trackers = createContributionTracker();
  const hooks = new Map();
  const server = { addHook(name, handler) { hooks.set(name, handler); return () => hooks.delete(name); } };
  let reads = 0;
  const paseo = {
    agents: { ref: () => ({ refresh: async () => ({ agent: existing }) }) },
    config: { get: async () => ({ config: { agentProfiles: profiles } }) },
  };
  const dispose = registerDispatch(server, root, ["codex-cchp", "codex-cch"], (request, tools) => {
    trackers.recordTools(request, tools);
  });
  const request = {
    agentId: "parent", provider: "codex-cchp", workspaceId: "ws-parent", reason: "resume", purpose: "interactive",
    capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
    labels: {}, metadata: {}, tools: [], appendSystemPrompt: [], mcpServers: {},
  };
  try {
    // First open: admission succeeds and records dispatch_role increment.
    const out = await hooks.get("agent.open.before")({ request }, { paseo });
    assert.equal(out.tools[0].name, "dispatch_role");
    assert.equal(trackers.read("parent", { provider: "codex-cchp", workspaceId: "ws-parent" }).tools.includes("dispatch_role"), true);

    // Reopen after reload (new plugins instance, same tracker semantics): admission restored via SDK prompt.
    const dispose2 = registerDispatch(server, root, ["codex-cchp", "codex-cch"], (req, tools) => {
      trackers.recordTools(req, tools);
    });
    const open2 = hooks.get("agent.open.before");
    const reopened = await open2({ request: { ...request, reason: "refresh" } }, { paseo });
    assert.equal(reopened.tools[0].name, "dispatch_role");

    dispose2();

    // Switch provider after a fresh plugin start: prompt matches dispatch and cch uses the cch gateway profile.
    existing = { ...existing, provider: "codex-cch" };
    const disposeSwitch = registerDispatch(server, root, ["codex-cchp", "codex-cch"], (req, tools) => {
      trackers.recordTools(req, tools);
    });
    const openSwitch = hooks.get("agent.open.before");
    const switched = await openSwitch({ request: { ...request, provider: "codex-cch", reason: "resume" } }, { paseo });
    assert.equal(switched.tools[0].name, "dispatch_role");
    assert.equal(trackers.read("parent", { provider: "codex-cchp", workspaceId: "ws-parent" }).contextMatches, false);
    assert.equal(trackers.read("parent", { provider: "codex-cch", workspaceId: "ws-parent" }).contextMatches, true);

    // Rejected path: provider not allowed => no tool added.
    const rejected = await openSwitch({ request: { ...request, provider: "codex-other", reason: "resume" } }, { paseo });
    assert.equal(rejected, undefined);

    // Rejected path: wrong prompt body => no admission, no tool.
    existing = { ...existing, persistence: { metadata: { systemPrompt: "wrong prompt" } } };
    const disposeMismatch = registerDispatch(server, root, ["codex-cchp", "codex-cch"]);
    const openMismatch = hooks.get("agent.open.before");
    const mismatch = await openMismatch({ request: { ...request, provider: "codex-cch", reason: "resume" } }, { paseo });
    assert.equal(mismatch, undefined);
    disposeMismatch();

    // Full new-create path also adds dispatch_role.
    disposeSwitch();
    existing = {
      ...existing, id: "parent2", provider: "codex-cchp", model: "deepseek-flash", currentModeId: "full-access",
      labels: {}, persistence: { metadata: { systemPrompt: dispatchPrompt } },
    };
    const dispose3 = registerDispatch(server, root, ["codex-cchp", "codex-cch"], (req, tools) => {
      trackers.recordTools(req, tools);
    });
    const create = hooks.get("agent.create.before");
    const open = hooks.get("agent.open.before");
    const createRequest = { workspaceId: "ws-parent", metadata: {}, config: { provider: "codex-cchp", model: "ds", modeId: "full-access", systemPrompt: dispatchPrompt.trim() } };
    const metadata = (await create({ request: createRequest }, { paseo })).metadata;
    const created = await open({ request: { ...request, agentId: "parent2", reason: "create", metadata } }, { paseo });
    assert.equal(created.tools[0].name, "dispatch_role");
    assert.equal(trackers.read("parent2", { provider: "codex-cchp", workspaceId: "ws-parent" }).tools.includes("dispatch_role"), true);
    dispose3();
  } finally {
    dispose();
  }
});

test("SI-07 33 项 MCP 追加经采集、schema：保留实际总数、归属与截断标记", async () => {
  const tracker = createContributionTracker();
  const request = requestFor();
  const before = snapshotRequestForCapture(request);
  const specs = Array.from({ length: 33 }, (_, i) => ({
    id: `s${i}`, enabled: true, providers: ["codex-cchp"], transport: "http", args: [],
    tokenHeader: "Authorization", tokenPrefix: "", url: "https://example.invalid/mcp",
  }));
  const config = {
    version: 1, providers: ["codex-cchp"], shared: { enabled: false },
    mcp: { enabled: true, bridgeEntry: "", servers: specs },
  };
  const result = await buildAppliedMcp(config, "codex-cchp", async () => undefined);
  tracker.capture(request, before, snapshotResultForCapture({ appendSystemPrompt: [], mcpServers: result.servers, tools: [] }, result.applied), true);
  const info = await collectSessionInfo(fakePaseo(), "agent_1", context("", { tracker }));
  assert.equal(info.contributions.totalMcpServers, 33);
  assert.equal(info.contributions.mcpServers.length, 32);
  assert.equal(info.contributions.mcpServers[0].id, "s0");
  assert.equal(info.contributions.mcpServers[0].name, "mcp_env_s0");
  assert.equal(info.contributions.mcpServers[0].provider, "codex-cchp");
  assert.equal(info.contributions.mcpServers[31].id, "s31");
  assert.equal(info.contributions.truncated, true);
  assert.equal(info.mcp.captured.status, "captured");
  assert.equal(info.mcp.captured.total, 33);
  assert.equal(info.mcp.captured.servers.length, 32);
  assert.equal(info.mcp.captured.servers[0].id, "s0");
  assert.equal(info.mcp.captured.truncated, true);
  assert.equal(sessionInfoSchema.safeParse(info).success, true);
});

test("SI-12 同规范化名不串归属：foo-bar/foo_bar 按提供方分别记录实际贡献 ID，切换 provider 后不误标已追加", async (t) => {
  const tracker = createContributionTracker();
  const specs = [
    { id: "foo-bar", enabled: true, providers: ["codex-cchp"], transport: "http", args: [],
      tokenHeader: "Authorization", tokenPrefix: "", url: "https://example.invalid/codex" },
    { id: "foo_bar", enabled: true, providers: ["claude-cchp"], transport: "http", args: [],
      tokenHeader: "Authorization", tokenPrefix: "", url: "https://example.invalid/claude" },
  ];
  const config = {
    version: 1, providers: ["codex-cchp", "claude-cchp"], shared: { enabled: false },
    mcp: { enabled: true, bridgeEntry: "", servers: specs },
  };
  assert.equal(serverName(specs[0].id), "mcp_env_foo_bar");
  assert.equal(serverName(specs[1].id), "mcp_env_foo_bar");

  // codex-cchp 只写 foo-bar 一个目标名；foo_bar 声明范围不含该提供方。
  const codexRequest = requestFor({ agentId: "agent_1", provider: "codex-cchp" });
  const codexResult = await applySetupDetailed(config, codexRequest, async () => undefined);
  assert.deepEqual(Object.keys(codexResult.request.mcpServers), ["mcp_env_foo_bar"]);
  assert.deepEqual(codexResult.mcp, [{
    id: "foo-bar", name: "mcp_env_foo_bar", provider: "codex-cchp", providers: ["codex-cchp"],
  }]);
  const beforeCodex = snapshotRequestForCapture(codexRequest);
  tracker.capture(codexRequest, beforeCodex, snapshotResultForCapture(codexResult.request, codexResult.mcp), true);
  let info = await collectSessionInfo(fakePaseo(), "agent_1", context("", {
    tracker,
    mcpServers: specs.map((spec) => ({
      id: spec.id, name: serverName(spec.id), enabled: true, transport: spec.transport,
      hasAuth: false, providers: [...spec.providers], url: spec.url,
    })),
  }));
  assert.equal(info.mcp.captured.status, "captured");
  assert.equal(info.mcp.captured.total, 1, "实际只追加 1 个服务");
  assert.deepEqual(info.mcp.captured.servers, [{
    id: "foo-bar", name: "mcp_env_foo_bar", provider: "codex-cchp", providers: ["codex-cchp"],
  }], "捕获记录实际贡献的服务 ID，而非只按规范化名反推");
  assert.equal(sessionInfoSchema.safeParse(info).success, true);

  // claude-cchp 打开同样只写一个目标名，但归属是 foo_bar。
  const claudeRequest = requestFor({ agentId: "agent_1", provider: "claude-cchp" });
  const claudeResult = await applySetupDetailed(config, claudeRequest, async () => undefined);
  assert.deepEqual(Object.keys(claudeResult.request.mcpServers), ["mcp_env_foo_bar"]);
  assert.equal(claudeResult.mcp[0].id, "foo_bar");
  assert.equal(claudeResult.mcp[0].provider, "claude-cchp");
  tracker.capture(claudeRequest, snapshotRequestForCapture(claudeRequest),
    snapshotResultForCapture(claudeResult.request, claudeResult.mcp), true);
  const claudeBase = fakePaseo();
  const claudePaseo = {
    ...claudeBase,
    agents: { ref: () => {
      const ref = claudeBase.agents.ref();
      return {
        refresh: async () => {
          const snapshot = await ref.refresh();
          return { agent: { ...snapshot.agent, provider: "claude-cchp" } };
        },
        commands: ref.commands,
      };
    } },
  };
  const claudeInfo = await collectSessionInfo(claudePaseo, "agent_1", context("", {
    tracker,
    mcpServers: specs.map((spec) => ({
      id: spec.id, name: serverName(spec.id), enabled: true, transport: spec.transport,
      hasAuth: false, providers: [...spec.providers], url: spec.url,
    })),
  }));
  assert.deepEqual(claudeInfo.mcp.captured.servers, [{
    id: "foo_bar", name: "mcp_env_foo_bar", provider: "claude-cchp", providers: ["claude-cchp"],
  }]);
  assert.equal(sessionInfoSchema.safeParse(claudeInfo).success, true);

  // 配置变动：关闭 foo-bar 后 codex 不再追加；旧捕获记录与新声明不一致时不得按旧捕获标已追加。
  const changed = { ...config, mcp: { ...config.mcp, servers: [{ ...specs[0], enabled: false }, specs[1]] } };
  const changedResult = await applySetupDetailed(changed, codexRequest, async () => undefined);
  assert.equal(changedResult.request, undefined);
  assert.deepEqual(changedResult.mcp, []);
});

test("SI-12a 同名既有目标被覆盖计入贡献：无关原有目标不计入，provider 错配与缺失返回目标排除", async (t) => {
  const tracker = createContributionTracker();
  const specs = [
    { id: "foo", enabled: true, providers: ["codex-cchp"], transport: "http", args: [],
      tokenHeader: "Authorization", tokenPrefix: "", url: "https://example.invalid/foo" },
  ];
  const config = {
    version: 1, providers: ["codex-cchp"], shared: { enabled: false },
    mcp: { enabled: true, bridgeEntry: "", servers: specs },
  };
  const declared = specs.map((spec) => ({
    id: spec.id, name: serverName(spec.id), enabled: true, transport: spec.transport,
    hasAuth: false, providers: [...spec.providers], url: spec.url,
  }));
  // 打开请求已存在同名目标（将被覆盖）与一个无关目标（不得算作本插件贡献）。
  const request = requestFor({
    mcpServers: {
      mcp_env_foo: { type: "http", url: "https://prior.invalid/foo" },
      mcp_env_unrelated: { type: "http", url: "https://prior.invalid/unrelated" },
    },
  });
  const before = snapshotRequestForCapture(request);
  const applied = await applySetupDetailed(config, request, async () => undefined);
  assert.deepEqual(Object.keys(applied.request.mcpServers).sort(), ["mcp_env_foo", "mcp_env_unrelated"]);
  assert.deepEqual(applied.mcp, [{
    id: "foo", name: "mcp_env_foo", provider: "codex-cchp", providers: ["codex-cchp"],
  }]);
  tracker.capture(request, before, snapshotResultForCapture(applied.request, applied.mcp), true);
  const info = await collectSessionInfo(fakePaseo(), "agent_1", context("", { tracker, mcpServers: declared }));
  assert.equal(info.mcp.captured.status, "captured");
  assert.equal(info.mcp.captured.total, 1, "覆盖同名目标应计 1 项，无关原有目标不计入");
  assert.equal(info.contributions.totalMcpServers, 1);
  assert.deepEqual(info.mcp.captured.servers, [{
    id: "foo", name: "mcp_env_foo", provider: "codex-cchp", providers: ["codex-cchp"],
  }]);
  assert.deepEqual(info.contributions.mcpServers, [{
    id: "foo", name: "mcp_env_foo", provider: "codex-cchp", providers: ["codex-cchp"],
  }]);
  assert.equal(info.mcp.captured.truncated, false);
  assert.equal(sessionInfoSchema.safeParse(info).success, true);

  // 归属记录中的 provider 与当前打开请求不一致，或目标未出现在返回请求时，不得计入。
  const mismatchRequest = requestFor({ agentId: "agent_2", provider: "codex-cchp" });
  const mismatchBefore = snapshotRequestForCapture(mismatchRequest);
  tracker.capture(mismatchRequest, mismatchBefore, {
    appendSystemPrompt: [],
    // mcp_env_missing 不在返回请求中；mcp_env_other 的 provider 与本次打开请求不符。
    mcpServers: ["mcp_env_foo"],
    mcpApplied: [
      { id: "foo", name: "mcp_env_foo", provider: "codex-cchp", providers: ["codex-cchp"] },
      { id: "other", name: "mcp_env_other", provider: "claude-cchp", providers: ["claude-cchp"] },
      { id: "missing", name: "mcp_env_missing", provider: "codex-cchp", providers: ["codex-cchp"] },
    ],
    tools: [],
  }, true);
  const mismatchInfo = await collectSessionInfo(fakePaseo({}, "agent_2"), "agent_2", context("", {
    tracker,
    mcpServers: declared,
  }));
  assert.equal(mismatchInfo.mcp.captured.total, 1);
  assert.deepEqual(mismatchInfo.mcp.captured.servers, [{
    id: "foo", name: "mcp_env_foo", provider: "codex-cchp", providers: ["codex-cchp"],
  }]);
  assert.equal(sessionInfoSchema.safeParse(mismatchInfo).success, true);
});

test("SI-05 工具状态组合：空策略、全局开但提供方关、无打开记录、打开能力关闭", async () => {
  const base = fakePaseo();
  // Empty paseoTools object: declared but no switch/disabled list.
  let info = await collectSessionInfo({
    ...base,
    config: { get: async () => ({ config: { daemon: { providers: { "codex-cchp": { paseoTools: {} } }, tools: { enabled: true } } } }) },
  }, "agent_1", context(""));
  assert.equal(info.daemon.tools.enabled, true);
  assert.equal(info.daemon.providerToolPolicy.declared, true);
  assert.equal(info.daemon.providerToolPolicy.enabled, null);
  assert.equal(info.daemon.providerToolPolicy.disabledTools, null);
  assert.equal(info.daemon.openingCapabilities.status, "unverified");
  assert.equal(info.daemon.openingCapabilities.tools, null);

  // Global tools enabled, provider policy disabled.
  info = await collectSessionInfo({
    ...base,
    config: { get: async () => ({ config: { daemon: { tools: { enabled: true }, providers: { "codex-cchp": { paseoTools: { enabled: false } } } } } }) },
  }, "agent_1", context(""));
  assert.equal(info.daemon.tools.enabled, true);
  assert.equal(info.daemon.providerToolPolicy.enabled, false);

  // Opening capabilities explicitly disabled.
  const tracker = createContributionTracker();
  const req = requestFor({ capabilities: { tools: false, disabledTools: [], appendSystemPrompt: false, mcpServers: false } });
  tracker.capture(req, snapshotRequestForCapture(req), snapshotRequestForCapture(req), true);
  info = await collectSessionInfo(base, "agent_1", context("", { tracker }));
  assert.equal(info.daemon.openingCapabilities.status, "captured");
  assert.equal(info.daemon.openingCapabilities.tools, false);
  assert.equal(info.daemon.openingCapabilities.appendSystemPrompt, false);
  assert.equal(info.daemon.openingCapabilities.mcpServers, false);
  assert.deepEqual(info.daemon.openingCapabilities.disabledTools, []);
});

const MINIMAL_CONFIG = {
  version: 1,
  providers: ["codex-cchp"],
  mcp: { enabled: false, servers: {} },
};

test("受信 checkout 解析只取 shared.checkout，非法或缺省返回空", () => {
  assert.equal(checkoutFromConfig({ shared: { checkout: "/managed/agent-sync" } }), "/managed/agent-sync");
  assert.equal(checkoutFromConfig({ shared: { enabled: false, checkout: "/root/agent/.luno/agent-sync" } }), "/root/agent/.luno/agent-sync");
  assert.equal(checkoutFromConfig({ shared: { checkout: "../escape" } }), "");
  assert.equal(checkoutFromConfig({ shared: { checkout: "relative/path" } }), "");
  assert.equal(checkoutFromConfig({ shared: { checkout: "/managed/../escape" } }), "");
  assert.equal(checkoutFromConfig({ shared: {} }), "");
  assert.equal(checkoutFromConfig({}), "");
  assert.equal(checkoutFromConfig(null), "");
  assert.equal(checkoutFromConfig([]), "");
});

test("loadConfigWithCheckout 单次读取同时返回 MCP 配置与 checkout；缺失/非 JSON 保持既有错误", async (t) => {
  const root = await tempDir(t, "session-info-checkout-");
  const good = join(root, "good.json");
  const goodRaw = { ...MINIMAL_CONFIG, shared: { enabled: false, checkout: "/managed/agent-sync" } };
  await writeFile(good, JSON.stringify(goodRaw));
  assert.deepEqual(loadConfigWithCheckout(good), {
    config: parseConfig(goodRaw), checkout: "/managed/agent-sync", deployedRoleHistory: {},
  });
  assert.deepEqual(loadConfig(good), parseConfig(goodRaw));

  const badCheckout = join(root, "bad-checkout.json");
  await writeFile(badCheckout, JSON.stringify({ ...MINIMAL_CONFIG, shared: { checkout: "/managed/../escape" } }));
  assert.equal(loadConfigWithCheckout(badCheckout).checkout, "");
  assert.equal(loadConfigWithCheckout(badCheckout).config.version, 1);

  const missing = join(root, "missing.json");
  assert.throws(() => loadConfigWithCheckout(missing), (error) => error instanceof ConfigError && error.code === "config_unreadable");
  const notJson = join(root, "not-json.json");
  await writeFile(notJson, "{not json");
  assert.throws(() => loadConfigWithCheckout(notJson), (error) => error instanceof ConfigError && error.code === "config_not_json");
});

test("历史版本判定只认受信共享配置里已确认部署过的原文；非部署 Git 历史不算证据", async (t) => {
  const root = await tempDir(t, "session-info-history-");
  const current = "你是任务执行，负责角色。\n当前部署正文\n";
  const old = "你是任务执行，负责角色。\n上一版已部署正文\n";
  const allBodies = Object.fromEntries(Object.keys(ROLE_FILES).map((key) => [key, `你是${ROLE_NAMES[key]}，负责角色。\n当前${ROLE_NAMES[key]}正文\n`]));
  allBodies.implement = current;
  await writeRoleSources(root, allBodies);
  const base = fakePaseo();
  const agent = (await base.agents.ref().refresh()).agent;
  const wrappedOld = `受管会话角色：任务执行。\n\n${old}`;

  // 显式受信历史（wrapped exact / wrapped trimmed）才显示 older。
  agent.persistence.metadata.systemPrompt = wrappedOld;
  let info = await collectSessionInfo(base, "agent_1", context(root, { deployedRoleHistory: { implement: old } }));
  assert.equal(info.prompt.roleMatch, "older");
  assert.equal(info.prompt.roleMatchSource, "history");
  assert.equal(info.prompt.roleName, "任务执行");
  assert.equal(sessionInfoSchema.safeParse(info).success, true);
  assert.match(info.prompt.note, /已确认部署的历史版本/);

  agent.persistence.metadata.systemPrompt = wrappedOld + "\n";
  info = await collectSessionInfo(base, "agent_1", context(root, { deployedRoleHistory: { implement: old } }));
  assert.equal(info.prompt.roleMatch, "older");
  assert.equal(info.prompt.roleMatchSource, "history");

  // 当前 trimmed 仍然是正常成功匹配，不会被历史误判为较旧。
  agent.persistence.metadata.systemPrompt = `受管会话角色：任务执行。\n\n${current}\n`;
  info = await collectSessionInfo(base, "agent_1", context(root, { deployedRoleHistory: { implement: old } }));
  assert.equal(info.prompt.roleMatch, "trimmed");
  assert.equal(info.prompt.roleMatchSource, "wrapped");

  // 当前部署与历史意外相同（或当前 were exact）仍优先当前 exact。
  agent.persistence.metadata.systemPrompt = `受管会话角色：任务执行。\n\n${current}`;
  info = await collectSessionInfo(base, "agent_1", context(root, { deployedRoleHistory: { implement: current } }));
  assert.equal(info.prompt.roleMatch, "exact");
  assert.equal(info.prompt.roleMatchSource, "wrapped");

  // 旧会话 + 旧 Profile 同时存在：会话 yellow older，但 Profile 仍按当前 wrapper 判红 mismatch（不允许 older）。
  agent.persistence.metadata.systemPrompt = old;
  info = await collectSessionInfo(base, "agent_1", context(root, { deployedRoleHistory: { implement: old } }));
  assert.equal(info.prompt.roleMatch, "older");
  assert.equal(info.prompt.roleMatchSource, "history");
  assert.equal(info.prompt.sourceForm, "bare");
  assert.equal(info.prompt.declaredRole, null);
  assert.equal(info.prompt.profile?.match, "mismatch", "Profile 仍按当前声明包装比较，历史仅影响会话自身");
  assert.equal(sessionInfoSchema.safeParse(info).success, true);
  // Profile schema 禁止 older：即使传入 older 也校验失败。
  assert.equal(sessionInfoSchema.safeParse({
    ...info, prompt: { ...info.prompt, profile: { ...info.prompt.profile, match: "older" } },
  }).success, false);
  agent.persistence.metadata.systemPrompt = "\n  " + old;
  info = await collectSessionInfo(base, "agent_1", context(root, { deployedRoleHistory: { implement: old } }));
  assert.equal(info.prompt.roleMatch, "older");

  // 无受信历史证据时，即使 Git 临时历史存在同名旧正文，也不能判 older：声明包装判红 mismatch，纯正文无声明仍 missing。
  agent.persistence.metadata.systemPrompt = wrappedOld;
  const noHistory = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(noHistory.prompt.roleMatch, "mismatch");
  assert.equal(noHistory.prompt.roleMatchSource, "none");
  agent.persistence.metadata.systemPrompt = old;
  const noHistoryBare = await collectSessionInfo(base, "agent_1", context(root));
  assert.equal(noHistoryBare.prompt.roleMatch, "missing");
  assert.equal(noHistoryBare.prompt.roleMatchSource, "none");

  // 空白历史正文不成立：只填空白不提供历史证据。
  agent.persistence.metadata.systemPrompt = wrappedOld;
  const blankHistory = await collectSessionInfo(base, "agent_1", context(root, { deployedRoleHistory: { implement: "  \n" } }));
  assert.equal(blankHistory.prompt.roleMatch, "mismatch");
  assert.equal(blankHistory.prompt.roleMatchSource, "none");

  // bare 不同角色 trim 后重合时必须保守；即使其一与 persisted 逐字节 exact，也不得用 exact 盖过歧义。
  const trimRoot = await tempDir(t, "session-info-history-trim-");
  const trimBodies = Object.fromEntries(Object.keys(ROLE_FILES).map((key) => [key, `你是${ROLE_NAMES[key]}，唯一当前正文。\n`]));
  trimBodies.implement = "主体";
  trimBodies.dispatch = "  主体  ";
  await writeRoleSources(trimRoot, trimBodies);
  agent.persistence.metadata.systemPrompt = "主体";
  const trimInfo = await collectSessionInfo(base, "agent_1", context(trimRoot));
  assert.equal(trimInfo.prompt.roleMatch, "unverified", "bare 跨角色 trim 重合必须保守");
  assert.equal(trimInfo.prompt.roleMatchSource, "ambiguous");
  // 历史 bare 不同角色 trim 重合同样保守（不能在 exact 命中时覆盖歧义）。
  const oldTrimRoot = await tempDir(t, "session-info-history-old-trim-");
  const oldTrimAll = Object.fromEntries(Object.keys(ROLE_FILES).map((key) => [key, `当前${ROLE_NAMES[key]}唯一正文`]));
  await writeRoleSources(oldTrimRoot, oldTrimAll);
  agent.persistence.metadata.systemPrompt = "历史正文";
  const oldTrimInfo = await collectSessionInfo(base, "agent_1", context(oldTrimRoot, {
    deployedRoleHistory: { implement: "历史正文", dispatch: "  历史正文  " },
  }));
  assert.equal(oldTrimInfo.prompt.roleMatch, "unverified");
  assert.equal(oldTrimInfo.prompt.roleMatchSource, "ambiguous");
  // 纯正文含声明角色：按历史登记的角色归属识别。
  agent.persistence.metadata.systemPrompt = "历史正文";
  const dispatchHistory = await collectSessionInfo(base, "agent_1", context(oldTrimRoot, {
    deployedRoleHistory: { dispatch: "历史正文" },
  }));
  assert.equal(dispatchHistory.prompt.roleMatch, "older");
  assert.equal(dispatchHistory.prompt.roleName, "总控调度");
  // 错内容历史不能黄标。
  const wrongText = await collectSessionInfo(base, "agent_1", context(oldTrimRoot, {
    deployedRoleHistory: { implement: "别的正文" },
  }));
  assert.equal(wrongText.prompt.roleMatch, "missing");

  // 当前其他角色源缺失时保守标未验证，不能凭历史直接断言较旧。
  const partialRoot = await tempDir(t, "session-info-history-partial-");
  await writeRoleSource(partialRoot, "implement", current);
  agent.persistence.metadata.systemPrompt = old;
  const partial = await collectSessionInfo(base, "agent_1", context(partialRoot, { deployedRoleHistory: { implement: old } }));
  assert.equal(partial.prompt.roleMatch, "unverified");
  assert.equal(partial.prompt.ok, false);

  // 错角色的历史正文、改过的历史正文都不能黄标。
  agent.persistence.metadata.systemPrompt = wrappedOld;
  info = await collectSessionInfo(base, "agent_1", context(root, { deployedRoleHistory: { dispatch: old } }));
  assert.equal(info.prompt.roleMatch, "mismatch");
  assert.equal(info.prompt.roleMatchSource, "none");
  agent.persistence.metadata.systemPrompt = wrappedOld.replace("上一版", "被篡改");
  info = await collectSessionInfo(base, "agent_1", context(root, { deployedRoleHistory: { implement: old } }));
  assert.equal(info.prompt.roleMatch, "mismatch");

  // 当前部署正文 priority: same history == current => exact（当前优先），不会变成 older。
  assert.deepEqual(deployedRoleHistoryFromConfig({ shared: { deployedRoleHistory: { implement: old, bad: 3 } } }), { implement: old });
  assert.deepEqual(deployedRoleHistoryFromConfig({ shared: { deployedRoleHistory: [] } }), {});
});

test("旧会话+旧 Profile 同时出现：会话 older，Profile 仍只比当前 wrapper 判红 mismatch", async (t) => {
  const root = await tempDir(t, "session-info-old-profile-");
  const current = "你是任务执行，负责角色。\n当前正文\n";
  const old = "你是任务执行，负责角色。\n旧正文\n";
  const allBodies = Object.fromEntries(Object.keys(ROLE_FILES).map((key) => [key, `你是${ROLE_NAMES[key]}，负责角色。\n当前${ROLE_NAMES[key]}正文\n`]));
  allBodies.implement = current;
  await writeRoleSources(root, allBodies);
  const base = fakePaseo();
  const paseo = {
    ...base,
    config: { get: async () => ({ requestId: "r", config: { daemon: {
      agentProfiles: [{ id: "cchp-implement", name: "任务执行", provider: "codex-cchp", model: "deepseek-flash", modeId: "full-access", systemPrompt: `受管会话角色：任务执行。\n\n${old}` }],
    } } }) },
  };
  const agent = (await paseo.agents.ref().refresh()).agent;
  agent.persistence.metadata.systemPrompt = `受管会话角色：任务执行。\n\n${old}`;
  const info = await collectSessionInfo(paseo, "agent_1", context(root, { deployedRoleHistory: { implement: old } }));
  assert.equal(info.prompt.roleMatch, "older");
  assert.equal(info.prompt.profile?.match, "mismatch", "旧 Profile 仍红");
  assert.equal(info.prompt.profile?.match === "older", false);
});

test("共享 checkout 解析与当前会话信息角色比对口径一致", async (t) => {
  const root = await tempDir(t, "session-info-checkout-consistency-");
  const checkout = join(root, "checkout");
  const body = "你是任务执行，负责角色。\n正文\n";
  await writeRoleSource(checkout, "implement", body);
  const configPath = join(root, "agent-setup.json");
  await writeFile(configPath, JSON.stringify({ ...MINIMAL_CONFIG, shared: { enabled: false, checkout } }));
  const loaded = loadConfigWithCheckout(configPath);
  const base = fakePaseo();
  const agent = (await base.agents.ref().refresh()).agent;
  agent.persistence.metadata.systemPrompt = `受管会话角色：任务执行。\n\n${body}`;
  const info = await collectSessionInfo(base, "agent_1", context(loaded.checkout));
  assert.equal(info.prompt.roleMatch, "exact");
  assert.equal(info.prompt.declaredRole, "任务执行");
  assert.equal(info.agent.persistedSystemPrompt.roleName, "任务执行");

  // 非法 checkout 经同一解析入口得到空串，会话信息如实标为未验证而非误判普通会话。
  const badPath = join(root, "bad-agent-setup.json");
  await writeFile(badPath, JSON.stringify({ ...MINIMAL_CONFIG, shared: { checkout: "relative" } }));
  const bad = loadConfigWithCheckout(badPath);
  assert.equal(bad.checkout, "");
  const unverified = await collectSessionInfo(base, "agent_1", context(bad.checkout));
  assert.equal(unverified.prompt.roleMatch, "unverified");
  assert.equal(unverified.prompt.error, "role_sources_unavailable");
});

test("RPC 输入契约只接受非空 agentId，输出契约与采集结果一致", async () => {
  assert.equal(sessionInfoRpc.input.safeParse({ agentId: "agent_1" }).success, true);
  assert.equal(sessionInfoRpc.input.safeParse({ agentId: "" }).success, false);
  const info = await collectSessionInfo(fakePaseo(), "agent_1", context(""));
  const parsed = sessionInfoSchema.safeParse(info);
  assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues ?? []));
});

test("SI-13 会话概览字段：createdAt、上下文占用仅取公开快照；缺失/非法不造零，不用末轮代累计", async () => {
  const paseo = fakePaseo();
  const info = await collectSessionInfo(paseo, "agent_1", context(""));
  assert.equal(info.agent.createdAt, "2026-12-27T10:30:00.000Z");
  assert.deepEqual(info.agent.contextUsage, { usedTokens: 12000, maxTokens: 128000 });

  const base = fakePaseo();
  const agent = (await base.agents.ref().refresh()).agent;
  delete agent.createdAt;
  delete agent.lastUsage;
  const missing = await collectSessionInfo(base, "agent_1", context(""));
  assert.equal(missing.agent.createdAt, null);
  assert.equal(missing.agent.contextUsage, null);
  assert.equal(sessionInfoSchema.safeParse(missing).success, true);

  const invalid = fakePaseo();
  const invalidAgent = (await invalid.agents.ref().refresh()).agent;
  invalidAgent.createdAt = "not-a-time";
  invalidAgent.lastUsage = { inputTokens: 900, outputTokens: 300, contextWindowUsedTokens: -1, contextWindowMaxTokens: 0 };
  const invalidInfo = await collectSessionInfo(invalid, "agent_1", context(""));
  assert.equal(invalidInfo.agent.createdAt, null);
  assert.equal(invalidInfo.agent.contextUsage, null);

  // 仅报告 used 时保留 used，绝不把上一轮 input/output Tokens 当作上下文占用或累计。
  const partial = fakePaseo();
  const partialAgent = (await partial.agents.ref().refresh()).agent;
  partialAgent.lastUsage = { inputTokens: 900, outputTokens: 300, contextWindowUsedTokens: 4096 };
  const partialInfo = await collectSessionInfo(partial, "agent_1", context(""));
  assert.deepEqual(partialInfo.agent.contextUsage, { usedTokens: 4096, maxTokens: null });
});

test("SI-A06 Profile 先按 ID 与 provider 唯一定位，再判正文缺失，区别于未找到配置", async (t) => {
  const root = await tempDir(t, "session-info-profile-missing-");
  await writeRoleSource(root, "implement", BODY);
  const base = fakePaseo();
  const make = async (profiles) => collectSessionInfo({
    ...base,
    config: { get: async () => ({ requestId: "r", config: { daemon: { agentProfiles: profiles } } }) },
  }, "agent_1", context(root));

  for (const [systemPrompt, expectedLength] of [[null, null], ["", 0], ["   \n\t ", 6]]) {
    const profiles = [systemPrompt === null
      ? { id: "cchp-implement", name: "任务执行", provider: "codex-cchp", model: "m", modeId: "full-access" }
      : { id: "cchp-implement", name: "任务执行", provider: "codex-cchp", model: "m", modeId: "full-access", systemPrompt }];
    const info = await make(profiles);
    assert.equal(info.prompt.profile?.id, "cchp-implement", "定位到 Profile");
    assert.equal(info.prompt.profile?.match, "missing", "正文缺失不等同于未找到配置");
    assert.equal(info.prompt.profile?.systemPromptLength, expectedLength);
    assert.equal(sessionInfoSchema.safeParse(info).success, true);
  }

  // 找不到对应 ID/provider 时仍为 null。
  let info = await make([{ id: "cchp-review", name: "独立审查", provider: "codex-cchp", model: "m", modeId: "full-access", systemPrompt: BODY }]);
  assert.equal(info.prompt.profile, null);
  info = await make([{ id: "cchp-implement", name: "任务执行", provider: "codex-cch", model: "m", modeId: "full-access", systemPrompt: BODY }]);
  assert.equal(info.prompt.profile, null);
});

test("快照补读仅用于空结果，核对请求及会话 ID，不读取消息", async () => {
  const agent = { id: "a" };
  let calls = 0;
  let page = { agentId: "a", agent, error: null,
    get entries() { throw new Error("消息不属于核验范围"); } };
  const read = (refresh) => readAgentSnapshot({ agents: { ref: () => ({
    refresh, timeline: { refetch: async () => { calls++; return page; } },
  }) } }, "a");
  assert.equal(await read(async () => ({ agent })), agent);
  assert.equal(await read(async () => ({ agent: { id: "b" } })), null);
  await assert.rejects(read(async () => { throw new Error("read failed"); }), /read failed/);
  assert.equal(calls, 0);
  const empty = async () => null;
  assert.equal(await read(empty), agent);
  page = { agentId: "b", agent, error: null };
  assert.equal(await read(empty), null);
  page = { agentId: "a", agent: { id: "b" }, error: null };
  assert.equal(await read(empty), null);
  page = { agentId: "a", agent, error: "failed" };
  assert.equal(await read(empty), null);
  assert.equal(calls, 4);
});
