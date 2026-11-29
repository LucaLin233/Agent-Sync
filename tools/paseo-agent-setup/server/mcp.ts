import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { serverName, type SetupConfig } from "./config";
import type { OpenBridge } from "./socket";

export async function buildMcpServers(config: SetupConfig, provider: string, openBridge: OpenBridge) {
  const servers: PluginSessionOpenRequest["mcpServers"] = {};
  if (!config.mcp.enabled) return servers;
  for (const spec of config.mcp.servers) {
    if (!spec.enabled || !spec.providers.includes(provider)) continue;
    const name = serverName(spec.id);
    if (spec.transport === "http") {
      servers[name] = { type: "http", url: spec.url! };
    } else if (spec.transport === "stdio") {
      servers[name] = { type: "stdio", command: spec.command!, args: spec.args };
    } else {
      const socket = await openBridge(spec);
      if (socket) {
        servers[name] = {
          type: "stdio", command: "python3",
          args: ["-B", config.mcp.bridgeEntry, "--connect", socket],
        };
      }
    }
  }
  return servers;
}
