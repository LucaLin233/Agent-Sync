// MCP 块：配置校验、身份判定与注入；只用合成值，不起 daemon、不连真实服务。
import test from "node:test";
import assert from "node:assert/strict";

import "./support/ts-resolve.mjs";

const { parseConfig } = await import("../server/config.ts");
const { applySetup, applySetupDetailed } = await import("../server/context.ts");

const CONFIG = {
  version: 1,
  providers: ["codex", "claude", "other"],
  mcp: {
    enabled: true,
    bridgeEntry: "/opt/paseo/mcp_http_bridge.py",
    servers: {
      "team-tools": {
        transport: "bridge-http",
        enabled: true,
        providers: ["codex", "claude"],
        url: "https://tools.example.invalid/mcp",
        tokenEnv: "SYNTH_MCP_TOKEN",
      },
    },
  },
};

const request = (provider, overrides = {}) => ({
  provider, mcpServers: {}, purpose: "interactive", ...overrides,
});

test("同一个服务挂载到两端，provider 负载只包含桥接路径", async () => {
  const model = parseConfig(CONFIG);
  const openBridge = async (spec) => {
    assert.equal(spec.tokenEnv, "SYNTH_MCP_TOKEN");
    return "/tmp/paseo-test/1";
  };
  const outputs = await Promise.all(["codex", "claude"].map((provider) => (
    applySetup(model, request(provider), openBridge)
  )));
  for (const output of outputs) {
    assert.deepEqual(output.mcpServers, {
      mcp_env_team_tools: { type: "stdio", command: "python3",
        args: ["-B", "/opt/paseo/mcp_http_bridge.py", "--connect", "/tmp/paseo-test/1"] },
    });
  }
});

test("后台隐藏会话正常装配，历史会话和未绑定 provider 不启动桥接", async () => {
  const model = parseConfig(CONFIG);
  const hidden = await applySetup(model, request("codex", { background: true }), async () => "/tmp/paseo-test/bg");
  assert.deepEqual(hidden.mcpServers, {
    mcp_env_team_tools: { type: "stdio", command: "python3",
      args: ["-B", "/opt/paseo/mcp_http_bridge.py", "--connect", "/tmp/paseo-test/bg"] },
  });
  for (const input of [
    request("missing"), request("other"),
    request("claude", { purpose: "history" }),
  ]) {
    assert.equal(await applySetup(model, input, async () => assert.fail("bridge invoked")), undefined);
  }
});

test("桥接不可用时保留现有 launch 设置", async () => {
  const existing = request("codex", { appendSystemPrompt: ["shared"] });
  assert.equal(await applySetup(parseConfig(CONFIG), existing, async () => undefined), undefined);
  assert.deepEqual(existing.appendSystemPrompt, ["shared"]);
});

test("认证必须走桥接，远端地址必须用 HTTPS", () => {
  const config = structuredClone(CONFIG);
  const spec = config.mcp.servers["team-tools"];
  spec.transport = "codex-http";
  assert.throws(() => parseConfig(config), { code: "transport_invalid" });
  spec.transport = "http";
  assert.throws(() => parseConfig(config), { code: "token_requires_bridge" });
  spec.transport = "bridge-http";
  spec.url = "http://192.0.2.1/mcp";
  assert.throws(() => parseConfig(config), { code: "http_not_loopback" });
});

test("SI-A04 明确 mcpServers=false 时不创建桥、不贡献 MCP，保留原请求与其他追加指令", async () => {
  const model = parseConfig(CONFIG);
  const input = {
    provider: "codex",
    purpose: "interactive",
    appendSystemPrompt: ["prior"],
    mcpServers: { mcp_env_existing: { type: "http", url: "https://existing.example.invalid/mcp" } },
    capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: false },
  };
  let bridge = 0;
  const result = await applySetupDetailed(model, input, async () => { bridge += 1; return "/tmp/nope"; });
  assert.equal(bridge, 0, "明确不支持时不创建桥");
  assert.equal(result.request, undefined, "不贡献或改写原请求");
  assert.deepEqual(result.mcp, []);
  assert.deepEqual(input.appendSystemPrompt, ["prior"]);
  assert.deepEqual(Object.keys(input.mcpServers), ["mcp_env_existing"]);
  assert.equal(input.capabilities.mcpServers, false);

  // true 与未知/缺省能力保留原暂存装配行为。
  for (const capabilities of [
    { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
    { tools: true, disabledTools: [], appendSystemPrompt: true },
    undefined,
  ]) {
    let opened = 0;
    const out = await applySetupDetailed(model, request("codex", capabilities === undefined ? {} : { capabilities }), async () => {
      opened += 1;
      return "/tmp/paseo-test/1";
    });
    assert.equal(opened, 1, "true/未知/缺省仍装配 MCP");
    assert.ok(out.request?.mcpServers.mcp_env_team_tools);
    assert.deepEqual(out.mcp[0], {
      id: "team-tools", name: "mcp_env_team_tools", provider: "codex", providers: ["codex", "claude"],
    });
  }
});
