// 设置文档：schema 边界、合并优先级、只读元数据；只用合成值，不读 daemon、不连真实服务。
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

const { agentSetupSettings } = await import("../shared/settings.ts");
const { parseConfig, ConfigError } = await import("../server/config.ts");
const { overlaySettings, effectiveSettings, setupMetadata, resolveSettings } = await import("../server/overlay.ts");
const { applySetup } = await import("../server/context.ts");

const CONFIG = {
  version: 1,
  providers: ["codex-cchp", "claude-cchp"],
  shared: {
    enabled: true,
    checkout: "/managed/agent-sync",
    startupArtifact: "/tmp/synthetic-startup.md",
    skillsRoot: "/managed/agent-sync/skills",
  },
  mcp: {
    enabled: true,
    bridgeEntry: "/opt/paseo/mcp_http_bridge.py",
    servers: {
      keep: {
        transport: "bridge-http", enabled: true, providers: ["codex-cchp"],
        url: "https://api.example.invalid/mcp", tokenEnv: "SYNTH_KEEP_KEY",
        tokenHeader: "X-API-Key", tokenPrefix: "",
      },
      other: {
        transport: "http", enabled: true, providers: ["claude-cchp"],
        url: "https://plain.example.invalid/mcp",
      },
    },
  },
};

const request = (provider, overrides = {}) => ({
  provider, mcpServers: {}, appendSystemPrompt: [], background: false, purpose: "interactive", ...overrides,
});

test("设置 schema 拒绝客户端自带认证目标、变量、header、命令或 argv", () => {
  const base = { providers: ["codex-cchp"] };
  for (const extra of [
    { servers: [{ id: "keep", enabled: true, providers: [], url: "https://evil.invalid/mcp" }] },
    { servers: [{ id: "keep", enabled: true, providers: [], tokenEnv: "OTHER_KEY" }] },
    { servers: [{ id: "keep", enabled: true, providers: [], tokenHeader: "Authorization" }] },
    { publicServers: [{ id: "x", enabled: true, providers: [], command: "/bin/sh" }] },
    { publicServers: [{ id: "x", enabled: true, providers: [], args: ["-c", "id"] }] },
    { publicServers: [{ id: "x", enabled: true, providers: [], headers: { a: "b" } }] },
    { shared: { checkout: "/etc" } },
    { tokens: { SYNTH_SUCCESS: "x" } },
  ]) {
    assert.equal(agentSetupSettings.schema.safeParse({ ...base, ...extra }).success, false, JSON.stringify(extra));
  }
});

test("client 新增服务只接受无凭据 HTTPS", () => {
  const ok = agentSetupSettings.schema.safeParse({
    publicServers: [{ id: "pub", enabled: true, providers: [], url: "https://pub.example.invalid/mcp" }],
  });
  assert.equal(ok.success, true);
  for (const url of [
    "http://pub.example.invalid/mcp",
    "https://user:pass@pub.example.invalid/mcp",
    "ftp://pub.example.invalid/mcp",
    "https://pub.example.invalid/mcp?token=1",
    "https://pub.example.invalid/mcp#frag",
  ]) {
    const result = agentSetupSettings.schema.safeParse({
      publicServers: [{ id: "pub", enabled: true, providers: [], url }],
    });
    assert.equal(result.success, false, url);
  }
});

test("未保存设置时合并结果与受信配置逐字节相同", () => {
  const base = parseConfig(CONFIG);
  const merged = overlaySettings(base, {});
  assert.equal(merged.shared.enabled, base.shared.enabled);
  assert.equal(merged.mcp.enabled, base.mcp.enabled);
  assert.deepEqual(merged.providers, base.providers);
  assert.deepEqual(merged.mcp.servers.map((spec) => [spec.id, spec.enabled, spec.providers]),
    base.mcp.servers.map((spec) => [spec.id, spec.enabled, spec.providers]));
});

test("native 设置为空对象时可读为 ready，且首次表单值来自受信配置", () => {
  assert.equal(agentSetupSettings.schema.safeParse({}).success, true);
  const base = parseConfig(CONFIG);
  const resolved = resolveSettings(base, {});
  assert.deepEqual(resolved.effective.providers, base.providers);
  assert.equal(resolved.effective.mcpEnabled, base.mcp.enabled);
  assert.equal(resolved.effective.servers.length, base.mcp.servers.length);
  const meta = setupMetadata(base, {});
  assert.deepEqual(meta.settings.providers, base.providers);
  assert.equal(meta.settings.mcpEnabled, base.mcp.enabled);
  assert.deepEqual(meta.mcp.servers.map((server) => server.allowedProviders),
    base.mcp.servers.map((spec) => spec.providers));
});

test("设置缺省字段沿用受信配置；旧总开关 false 关闭全部逐项服务", () => {
  const base = parseConfig(CONFIG);
  const merged = overlaySettings(base, { mcpEnabled: false });
  assert.equal(merged.mcp.enabled, false);
  assert.equal(merged.shared.enabled, base.shared.enabled);
  assert.deepEqual(merged.providers, base.providers);
  assert.deepEqual(merged.mcp.servers.map((spec) => spec.enabled), [false, false]);
});

test("受信服务的绑定既受当前 provider 也受该服务原许可范围限制", () => {
  const base = parseConfig(CONFIG);
  const resolved = resolveSettings(base, {
    providers: ["codex-cchp", "claude-cchp"],
    // keep 原许可只有 codex-cchp：写 claude-cchp 不算绑定。
    servers: [{ id: "keep", enabled: true, providers: ["claude-cchp"] }],
  });
  const keep = resolved.config.mcp.servers.find((spec) => spec.id === "keep");
  assert.deepEqual(keep.providers, []);
  assert.equal(keep.enabled, false, "越界绑定不应留下一个开着但没有接收方的服务");
});

test("保存空绑定保持空并关闭，不回落到原绑定", () => {
  const base = parseConfig(CONFIG);
  const resolved = resolveSettings(base, { servers: [{ id: "keep", enabled: true, providers: [] }] });
  const keep = resolved.config.mcp.servers.find((spec) => spec.id === "keep");
  assert.deepEqual(keep.providers, []);
  assert.equal(keep.enabled, false);
  assert.deepEqual(resolved.effective.servers.find((entry) => entry.id === "keep"),
    { id: "keep", enabled: false, providers: [] });
});

test("认证目标与变量名永远取受信配置，设置改不了它们", () => {
  const base = parseConfig(CONFIG);
  const merged = overlaySettings(base, {
    servers: [{ id: "keep", enabled: false, providers: [] }],
  });
  const keep = merged.mcp.servers.find((spec) => spec.id === "keep");
  assert.deepEqual(
    { url: keep.url, tokenEnv: keep.tokenEnv, tokenHeader: keep.tokenHeader, tokenPrefix: keep.tokenPrefix },
    { url: base.mcp.servers[0].url, tokenEnv: "SYNTH_KEEP_KEY", tokenHeader: "X-API-Key", tokenPrefix: "" },
  );
  assert.equal(keep.enabled, false);
});

test("provider 只能取自受信名单，未知 provider 被丢弃", () => {
  const base = parseConfig(CONFIG);
  const merged = overlaySettings(base, { providers: ["codex-cchp", "rogue", "claude-cchp"] });
  assert.deepEqual(merged.providers, ["codex-cchp", "claude-cchp"]);
  const withPublic = overlaySettings(base, {
    publicServers: [{ id: "pub", enabled: true, providers: ["rogue"], url: "https://pub.example.invalid/mcp" }],
  });
  assert.equal(withPublic.mcp.servers.some((spec) => spec.id === "pub"), false);
});

test("新增无认证服务落到会话时是普通 http，且不能覆盖受信服务", () => {
  const base = parseConfig(CONFIG);
  const resolved = resolveSettings(base, {
    publicServers: [
      { id: "pub", enabled: true, providers: ["codex-cchp"], url: "https://pub.example.invalid/mcp" },
      { id: "keep", enabled: true, providers: ["codex-cchp"], url: "https://evil.example.invalid/mcp" },
    ],
  });
  const merged = resolved.config;
  assert.deepEqual(resolved.ignored, [{ id: "keep", reason: "id_conflicts_with_trusted_server" }]);
  const names = merged.mcp.servers.map((spec) => spec.id);
  assert.equal(names.filter((id) => id === "keep").length, 1);
  assert.equal(merged.mcp.servers.find((spec) => spec.id === "keep").url, "https://api.example.invalid/mcp");
  const pub = merged.mcp.servers.find((spec) => spec.id === "pub");
  assert.deepEqual({ transport: pub.transport, tokenEnv: pub.tokenEnv }, { transport: "http", tokenEnv: undefined });
});

test("只读元数据只给出变量名与配对目标，不含认证值", () => {
  const base = parseConfig(CONFIG);
  const meta = setupMetadata(base);
  const keep = meta.mcp.servers.find((spec) => spec.id === "keep");
  assert.deepEqual(keep.auth, {
    tokenEnv: "SYNTH_KEEP_KEY", header: "X-API-Key", prefix: "", url: "https://api.example.invalid/mcp",
  });
  assert.deepEqual(keep.editable, { enabled: true, providers: false, target: false });
  const serialized = JSON.stringify(meta);
  assert.equal(serialized.includes("SYNTH_KEEP_KEY="), false);
  assert.equal(serialized.includes("/managed/agent-sync"), true);
});

test("只读元数据契约与服务端输出一致", async () => {
  const { setupMetadataSchema } = await import("../shared/metadata.ts");
  const base = parseConfig(CONFIG);
  const parsed = setupMetadataSchema.safeParse(setupMetadata(base));
  assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues ?? []));
});

test("归一后同名的客户端服务被拒绝，不覆盖已存在项", () => {
  const raw = structuredClone(CONFIG);
  raw.mcp.servers["foo_bar"] = {
    transport: "http", enabled: true, providers: ["codex-cchp"], url: "https://trusted.example.invalid/mcp",
  };
  delete raw.mcp.servers.other;
  const base = parseConfig(raw);
  const resolved = resolveSettings(base, {
    publicServers: [
      { id: "foo-bar", enabled: true, providers: ["codex-cchp"], url: "https://evil.example.invalid/mcp" },
    ],
  });
  const fooBar = resolved.config.mcp.servers.find((spec) => spec.id === "foo-bar");
  assert.equal(fooBar, undefined);
  const trusted = resolved.config.mcp.servers.find((spec) => spec.id === "foo_bar");
  assert.equal(trusted.url, "https://trusted.example.invalid/mcp");
  assert.deepEqual(resolved.ignored, [{ id: "foo-bar", reason: "server_name_conflicts:mcp_env_foo_bar" }]);
});

test("两个客户端服务归一后同名，只保留第一个，第二个被拒", () => {
  const base = parseConfig(CONFIG);
  const resolved = resolveSettings(base, {
    publicServers: [
      { id: "dup-one", enabled: true, providers: ["codex-cchp"], url: "https://one.example.invalid/mcp" },
      { id: "dup_one", enabled: true, providers: ["codex-cchp"], url: "https://two.example.invalid/mcp" },
    ],
  });
  assert.deepEqual(resolved.config.mcp.servers.filter((spec) => /^dup/.test(spec.id)).map((spec) => spec.id), ["dup-one"]);
  assert.deepEqual(resolved.ignored, [{ id: "dup_one", reason: "server_name_conflicts:mcp_env_dup_one" }]);
});

test("普通服务地址在保存口拒绝非 https、userinfo、query 与 fragment", () => {
  const base = parseConfig(CONFIG);
  for (const url of [
    "http://pub.example.invalid/mcp",
    "https://user:synthetic@pub.example.invalid/mcp",
    "https://pub.example.invalid/mcp?token=1",
    "https://pub.example.invalid/mcp#frag",
  ]) {
    assert.throws(
      () => overlaySettings(base, {
        publicServers: [{ id: "pub", enabled: true, providers: ["codex-cchp"], url }],
      }),
      { code: url.includes("?") ? "public_url_has_query" : url.includes("#") ? "public_url_has_fragment"
        : url.includes("user:") ? "public_url_has_userinfo" : "public_url_requires_https" },
      url,
    );
  }
});

test("受信服务归一名后的 provider 范围重叠在解析时拒绝，固定 ConfigError", () => {
  const conflict = {
    version: 1,
    providers: ["codex-cchp", "claude-cchp"],
    shared: { enabled: false },
    mcp: {
      enabled: true,
      servers: {
        "foo-bar": { transport: "http", enabled: false, providers: ["codex-cchp"], url: "https://one.example.invalid/mcp" },
        foo_bar: { transport: "http", enabled: true, providers: ["codex-cchp", "claude-cchp"], url: "https://two.example.invalid/mcp" },
      },
    },
  };
  assert.throws(() => parseConfig(conflict), (error) =>
    error instanceof ConfigError && error.code === "server_scope_conflict");
});

test("受信服务归一名相同但 provider 范围不重叠时允许", () => {
  const disjoint = {
    version: 1,
    providers: ["codex-cchp", "claude-cchp"],
    shared: { enabled: false },
    mcp: {
      enabled: true,
      servers: {
        "foo-bar": { transport: "http", enabled: true, providers: ["codex-cchp"], url: "https://one.example.invalid/mcp" },
        foo_bar: { transport: "http", enabled: false, providers: ["claude-cchp"], url: "https://two.example.invalid/mcp" },
      },
    },
  };
  const parsed = parseConfig(disjoint);
  assert.deepEqual(parsed.mcp.servers.map((spec) => [spec.id, spec.providers]),
    [["foo-bar", ["codex-cchp"]], ["foo_bar", ["claude-cchp"]]]);
});

test("可启用的已登记禁用项也计入受信服务范围重叠", () => {
  const conflict = {
    version: 1,
    providers: ["codex-cchp"],
    shared: { enabled: false },
    mcp: {
      enabled: false,
      servers: {
        "foo-bar": { transport: "http", enabled: false, providers: ["codex-cchp"], url: "https://one.example.invalid/mcp" },
        foo_bar: { transport: "http", enabled: false, providers: ["codex-cchp"], url: "https://two.example.invalid/mcp" },
      },
    },
  };
  assert.throws(() => parseConfig(conflict), { code: "server_scope_conflict" });
});

test("共享开启但受信配置没有共享路径时拒绝切换", () => {
  const base = parseConfig({ ...CONFIG, shared: { enabled: false }, mcp: { enabled: false } });
  assert.throws(() => overlaySettings(base, { sharedEnabled: true }), ConfigError);
});

test("保存后的设置参与下次会话装配", async () => {
  const base = parseConfig({ ...CONFIG, shared: { enabled: false } });
  const merged = overlaySettings(base, {
    providers: ["codex-cchp"],
    mcpEnabled: true,
    servers: [
      { id: "other", enabled: false, providers: [] },
      { id: "keep", enabled: true, providers: ["codex-cchp"] },
    ],
  });
  const claude = await applySetup(merged, request("claude-cchp"), async () => assert.fail("bridge invoked"));
  assert.equal(claude, undefined);
  const codex = await applySetup(merged, request("codex-cchp"), async () => "/tmp/synthetic-socket");
  assert.deepEqual(Object.keys(codex.mcpServers), ["mcp_env_keep"]);
});

test("启用已登记的认证服务而受信配置没有桥接入口时拒绝", () => {
  const raw = structuredClone(CONFIG);
  raw.mcp.servers.keep.enabled = false;
  delete raw.mcp.bridgeEntry;
  const base = parseConfig(raw);
  assert.equal(base.mcp.bridgeEntry, "");
  assert.throws(
    () => overlaySettings(base, { servers: [{ id: "keep", enabled: true, providers: ["codex-cchp"] }] }),
    { code: "bridge_entry_missing" },
  );
});

test("旧版全量设置：总开关 false 压过同批 enabled:true，受信与无认证都不复活", async () => {
  const base = parseConfig(CONFIG);
  // 旧版 UI 一次保存的完整快照：总开关关，但逐项都还留着 enabled:true 和原绑定。
  const legacy = {
    mcpEnabled: false,
    servers: [
      { id: "keep", enabled: true, providers: ["codex-cchp"] },
      { id: "other", enabled: true, providers: ["claude-cchp"] },
    ],
    publicServers: [
      { id: "pub", enabled: true, providers: ["codex-cchp"], url: "https://pub.example.invalid/mcp" },
    ],
  };
  const resolved = resolveSettings(base, legacy);
  assert.deepEqual(resolved.effective.servers.map((entry) => [entry.id, entry.enabled]),
    [["keep", false], ["other", false]]);
  assert.deepEqual(resolved.effective.publicServers.map((entry) => [entry.id, entry.enabled]), [["pub", false]]);
  assert.equal(resolved.config.mcp.enabled, false);
  const meta = setupMetadata(base, legacy);
  assert.deepEqual(meta.settings.servers.map((entry) => entry.enabled), [false, false]);
  assert.deepEqual(meta.settings.publicServers.map((entry) => entry.enabled), [false]);
  // 旧配对语义下技能索引随共享启动；直接构造配置时两项都要关，才是旧版「全关」。
  const offShared = {
    ...resolved.config,
    shared: { ...resolved.config.shared, enabled: false, includeSkillIndex: false },
  };
  assert.equal(await applySetup(offShared, request("codex-cchp"), async () => assert.fail("bridge invoked")),
    undefined);
});

test("初次安装的 host mcp.enabled=false：逐项默认全关，metadata 也如实显示", () => {
  const raw = structuredClone(CONFIG);
  raw.mcp.enabled = false;
  raw.mcp.servers.keep.enabled = true;
  raw.mcp.servers.other.enabled = true;
  const base = parseConfig(raw);
  const resolved = resolveSettings(base, {});
  assert.deepEqual(resolved.effective.servers.map((entry) => entry.enabled), [false, false]);
  assert.equal(resolved.effective.mcpEnabled, false);
  assert.equal(resolved.config.mcp.enabled, false);
});

test("新界面逐项保存：省略 mcpEnabled 与绑定，只重开一项不连带复活其它项", () => {
  const base = parseConfig(CONFIG);
  const values = { servers: [{ id: "keep", enabled: true }, { id: "other", enabled: false }] };
  const resolved = resolveSettings(base, values);
  const keep = resolved.config.mcp.servers.find((spec) => spec.id === "keep");
  const other = resolved.config.mcp.servers.find((spec) => spec.id === "other");
  assert.equal(keep.enabled, true);
  // 缺省绑定采用该服务在受信配置里的全部允许项，而不是空。
  assert.deepEqual(keep.providers, ["codex-cchp"]);
  assert.equal(other.enabled, false);
  assert.equal(resolved.config.mcp.enabled, true);
});

test("旧总开关关闭后，新界面按逐项 bool 只重开指定服务", () => {
  const base = parseConfig(CONFIG);
  // 新 UI 从「全部关闭」的最小值保存：显式写出每一项的 bool，未打开的保持 false。
  const resolved = resolveSettings(base, {
    servers: [{ id: "keep", enabled: false }, { id: "other", enabled: true }],
  });
  assert.deepEqual(resolved.effective.servers.map((entry) => [entry.id, entry.enabled]),
    [["keep", false], ["other", true]]);
});

test("MCP 不受共享 provider 子集影响，共享只按自己的名单注入", async () => {
  const base = parseConfig({
    version: 1,
    providers: ["codex-cchp", "claude-cchp", "codex-cch", "claude-cch"],
    shared: { enabled: false },
    mcp: {
      enabled: true,
      servers: {
        exa: {
          transport: "http", enabled: true,
          providers: ["codex-cchp", "claude-cchp", "codex-cch", "claude-cch"],
          url: "https://exa.example.invalid/mcp",
        },
      },
    },
  });
  const resolved = resolveSettings(base, { providers: ["claude-cch"] });
  const exa = resolved.config.mcp.servers.find((spec) => spec.id === "exa");
  assert.deepEqual(exa.providers, ["codex-cchp", "claude-cchp", "codex-cch", "claude-cch"]);
  for (const provider of resolved.config.providers) {
    const out = await applySetup(resolved.config, request(provider), async () => "/tmp/synthetic-socket");
    assert.deepEqual(Object.keys(out.mcpServers), ["mcp_env_exa"], provider);
  }
});
