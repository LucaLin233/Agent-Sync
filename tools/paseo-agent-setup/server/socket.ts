import { spawn } from "node:child_process";
import { mkdtempSync, rmdirSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerSpec } from "./config";

export type OpenBridge = (spec: ServerSpec) => Promise<string | undefined>;

/** Each listener forwards to one fixed upstream. Only its Python worker receives the named token. */
export function createBridgeSockets(entry: string) {
  const listeners = new Map<string, Promise<string>>();
  const servers = new Set<Server>();
  const sockets = new Set<Socket>();
  let root: string | undefined;
  let closed = false;
  let nextSocket = 0;

  const open: OpenBridge = async (spec) => {
    if (closed) throw new Error("mcp_bridge_closed");
    const tokenEnv = spec.tokenEnv!;
    if (!process.env[tokenEnv]) {
      console.error("paseo-agent-setup: MCP skipped, missing env: " + tokenEnv);
      return undefined;
    }
    // 键含固定上游：同一服务 ID 若换了地址（受信配置重载后），不会复用指向旧目标的监听器。
    const key = spec.id + "\n" + (spec.url ?? spec.command ?? "");
    const existing = listeners.get(key);
    if (existing) return existing;

    root ??= mkdtempSync(join(tmpdir(), "paseo-mcp-"));
    const path = join(root, String(++nextSocket));
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      const token = process.env[tokenEnv];
      if (!token) {
        socket.destroy();
        return;
      }
      sockets.add(socket);
      const worker = spawn("python3", [
        "-B", entry, "--url", spec.url!, "--header", spec.tokenHeader,
        "--prefix=" + spec.tokenPrefix, "--token-env", tokenEnv,
      ], {
        env: { PATH: process.env.PATH, [tokenEnv]: token },
        stdio: ["pipe", "pipe", "ignore"],
      });
      socket.once("error", () => socket.destroy());
      socket.once("close", () => {
        sockets.delete(socket);
        worker.kill();
      });
      worker.stdin.on("error", () => socket.destroy());
      worker.stdout.on("error", () => socket.destroy());
      worker.once("error", () => socket.destroy());
      socket.pipe(worker.stdin);
      worker.stdout.pipe(socket);
    });
    servers.add(server);
    const pending = new Promise<string>((resolve, reject) => {
      server.on("error", () => reject(new Error("mcp_bridge_listen_failed")));
      server.listen(path, () => resolve(path));
    });
    listeners.set(key, pending);
    try {
      return await pending;
    } catch (error) {
      listeners.delete(key);
      servers.delete(server);
      throw error;
    }
  };

  const close = () => {
    closed = true;
    for (const socket of sockets) socket.destroy();
    for (const server of servers) server.close();
    // Node unlinks the listening Unix sockets when close() is called.
    if (root) {
      try {
        rmdirSync(root);
      } catch {
        console.error("paseo-agent-setup: MCP socket directory cleanup failed");
      }
    }
  };
  return { open, close };
}
