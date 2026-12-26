import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { SetupConfig } from "./config";
import { buildMcpServers } from "./mcp";
import type { OpenBridge } from "./socket";

type OpenRequest = Pick<
  PluginSessionOpenRequest,
  "provider" | "background" | "purpose" | "appendSystemPrompt" | "mcpServers"
>;

export async function applySetup<Request extends OpenRequest>(
  config: SetupConfig,
  request: Request,
  openBridge: OpenBridge,
): Promise<Request | undefined> {
  // 历史会话和后台任务一律不装配 MCP。角色与技能由 Paseo/Provider 原生处理。
  if (request.purpose === "history" || request.background) return;

  const servers = await buildMcpServers(config, request.provider, openBridge);
  if (Object.keys(servers).length === 0) return;
  return {
    ...request,
    mcpServers: { ...request.mcpServers, ...servers },
  };
}
