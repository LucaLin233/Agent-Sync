// 桥接进程的合成值测试：本地回环假上游，不连真实服务、不读真实凭据。
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const BRIDGE = join(dirname(fileURLToPath(import.meta.url)), "..", "bridge", "mcp_http_bridge.py");

function runBridge({ env, args = [], input = "" }) {
  const child = spawn("python3", ["-B", BRIDGE, ...args], {
    env: { PATH: process.env.PATH, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.end(input);
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  return new Promise((resolve) => {
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function withUpstream(handler, run) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  try {
    return await run(`http://127.0.0.1:${port}/mcp`);
  } finally {
    server.close();
    await once(server, "close");
  }
}

const BASE = ["--token-env", "SYNTH_TOKEN"];

function rpc(id, method = "tools/list") {
  return JSON.stringify({ jsonrpc: "2.0", id, method }) + "\n";
}

test("缺少变量时只报变量名并以非零退出", async () => {
  const result = await runBridge({ args: [...BASE, "--url", "https://example.invalid/mcp"], env: {} });
  assert.equal(result.code, 3);
  assert.match(result.stdout, /token_env_missing:SYNTH_TOKEN/);
  assert.doesNotMatch(result.stdout + result.stderr, /secret|Bearer [^"]/);
});

test("带合成认证时按配置头发送，且不跟随重定向", async () => {
  const seen = [];
  await withUpstream(
    (req, res) => {
      seen.push({ auth: req.headers.authorization, host: req.headers.host, ua: req.headers["user-agent"] });
      res.writeHead(302, { Location: "http://example.invalid/elsewhere" });
      res.end("moved");
    },
    async (url) => {
      const result = await runBridge({
        args: [...BASE, "--url", url],
        env: { SYNTH_TOKEN: "synthetic-value-123" },
        input: rpc(7),
      });
      assert.equal(seen.length, 1);
      assert.equal(seen[0].auth, "Bearer synthetic-value-123");
      // 自有 UA 必须实际送达上游：Exa 对默认 Python-urllib UA 返回 403。
      assert.equal(seen[0].ua, "Paseo-MCP-Bridge/0.3");
      assert.equal(result.code, 0);
      // 上游 302 被拒绝；只报状态，绑定原请求 id，不回传上游正文或合成值。
      const error = JSON.parse(result.stdout.trim().split("\n")[0]);
      assert.equal(error.id, 7);
      assert.match(error.error.message, /upstream_http_302/);
      assert.doesNotMatch(result.stdout + result.stderr, /synthetic-value-123|moved|example\.invalid/);
    },
  );
});

test("成功时逐条转发 JSON 响应", async () => {
  await withUpstream(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }));
    },
    async (url) => {
      const result = await runBridge({
        args: [...BASE, "--url", url],
        env: { SYNTH_TOKEN: "synthetic-value-123" },
        input: rpc(1),
      });
      assert.equal(result.code, 0);
      const lines = result.stdout.trim().split("\n").map((l) => JSON.parse(l));
      assert.deepEqual(lines.at(-1), { jsonrpc: "2.0", id: 1, result: { ok: true } });
    },
  );
});

test("明文 HTTP 只接受回环端点", async () => {
  const result = await runBridge({
    args: [...BASE, "--url", "http://10.1.2.3/mcp"],
    env: { SYNTH_TOKEN: "synthetic-value-123" },
  });
  assert.equal(result.code, 2);
  assert.match(result.stdout, /url_not_allowed/);
});

test("通知（无 id）失败时不回任何错误包", async () => {
  await withUpstream(
    (req, res) => { res.writeHead(500); res.end("boom"); },
    async (url) => {
      const result = await runBridge({
        args: [...BASE, "--url", url],
        env: { SYNTH_TOKEN: "synthetic-value-123" },
        input: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
      });
      assert.equal(result.code, 0);
      assert.equal(result.stdout.trim(), "");
    },
  );
});

test("初始化后带 MCP-Protocol-Version，且不泄漏上游错误正文", async () => {
  const versions = [];
  await withUpstream(
    (req, res) => {
      versions.push(req.headers["mcp-protocol-version"] ?? null);
      if (versions.length === 1) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } }));
        return;
      }
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("secret upstream detail");
    },
    async (url) => {
      const result = await runBridge({
        args: [...BASE, "--url", url],
        env: { SYNTH_TOKEN: "synthetic-value-123" },
        input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) + "\n" + rpc(2),
      });
      assert.deepEqual(versions, [null, "2025-06-18"]);
      const lines = result.stdout.trim().split("\n").map((l) => JSON.parse(l));
      const error = lines.find((l) => l.id === 2);
      assert.match(error.error.message, /upstream_http_400/);
      assert.doesNotMatch(result.stdout + result.stderr, /secret upstream detail|synthetic-value-123/);
    },
  );
});

test("超大上游响应被截断为错误，而不是挂死", async () => {
  await withUpstream(
    (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 3, result: { pad: "x".repeat(9 * 1024 * 1024) } }));
    },
    async (url) => {
      const result = await runBridge({
        args: [...BASE, "--url", url],
        env: { SYNTH_TOKEN: "synthetic-value-123" },
        input: rpc(3),
      });
      assert.equal(result.code, 0);
      const error = JSON.parse(result.stdout.trim());
      assert.equal(error.id, 3);
      assert.match(error.error.message, /upstream_response_too_large/);
    },
  );
});
