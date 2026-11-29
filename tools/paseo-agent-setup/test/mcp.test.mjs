// MCP 块：配置校验、身份判定与注入；只用合成值，不起 daemon、不连真实服务。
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

const { parseConfig } = await import("../server/config.ts");
const { applySetup } = await import("../server/context.ts");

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
  provider, mcpServers: {}, background: false, purpose: "interactive", ...overrides,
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

test("历史、后台和未绑定 provider 不启动桥接", async () => {
  const model = parseConfig(CONFIG);
  for (const input of [
    request("missing"), request("other"), request("codex", { background: true }),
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
