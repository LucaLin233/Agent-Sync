import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { SetupConfig } from "./config";
import { buildMcpServers } from "./mcp";
import type { OpenBridge } from "./socket";

type OpenRequest = Pick<
  PluginSessionOpenRequest,
  "provider" | "purpose" | "appendSystemPrompt" | "mcpServers"
>;

export async function applySetup<Request extends OpenRequest>(
  config: SetupConfig,
  request: Request,
  openBridge: OpenBridge,
): Promise<Request | undefined> {
  // 历史会话不装配 MCP；新建会话（含 background=true 的隐藏会话）由 Paseo 归为 interactive。
  // 角色与技能由 Paseo/Provider 原生处理。
  if (request.purpose === "history") return;

  const servers = await buildMcpServers(config, request.provider, openBridge);
  if (Object.keys(servers).length === 0) return;
  return {
    ...request,
    mcpServers: { ...request.mcpServers, ...servers },
  };
}
