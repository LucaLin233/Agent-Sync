import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { serverName, type SetupConfig } from "./config";
import type { OpenBridge } from "./socket";

export interface AppliedMcpServer {
  id: string;
  name: string;
  provider: string;
  providers: string[];
}

export interface AppliedMcp {
  servers: Record<string, NonNullable<PluginSessionOpenRequest["mcpServers"]>[string]>;
  applied: AppliedMcpServer[];
}

/** 实际写入打开请求的 MCP 服务；`applied` 记录本次真正贡献的 ID/目标名/提供方与声明范围。 */
export async function buildAppliedMcp(
  config: SetupConfig,
  provider: string,
  openBridge: OpenBridge,
): Promise<AppliedMcp> {
  const servers: AppliedMcp["servers"] = {};
  const applied: AppliedMcpServer[] = [];
  if (!config.mcp.enabled) return { servers, applied };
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
    if (Object.hasOwn(servers, name) && !applied.some((item) => item.id === spec.id)) {
      applied.push({ id: spec.id, name, provider, providers: [...spec.providers] });
    }
  }
  return { servers, applied };
}

export async function buildMcpServers(config: SetupConfig, provider: string, openBridge: OpenBridge) {
  return (await buildAppliedMcp(config, provider, openBridge)).servers;
}
