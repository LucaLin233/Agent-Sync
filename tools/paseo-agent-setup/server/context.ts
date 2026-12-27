import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { SetupConfig } from "./config";
import { buildAppliedMcp, type AppliedMcpServer } from "./mcp";
import type { OpenBridge } from "./socket";

type OpenRequest = Pick<
  PluginSessionOpenRequest,
  "provider" | "purpose" | "appendSystemPrompt" | "mcpServers" | "capabilities"
>;

export interface AppliedSetup<Request> {
  request: Request | undefined;
  mcp: AppliedMcpServer[];
}

export async function applySetupDetailed<Request extends OpenRequest>(
  config: SetupConfig,
  request: Request,
  openBridge: OpenBridge,
): Promise<AppliedSetup<Request>> {
  // 历史会话不装配 MCP；新建会话（含 background=true 的隐藏会话）由 Paseo 归为 interactive。
  // 角色与技能由 Paseo/Provider 原生处理。
  if (request.purpose === "history") return { request: undefined, mcp: [] };
  // 明确不支持 MCP 的打开不创建桥、不贡献 MCP；未知/缺省能力仍按原行为尝试装配。
  if (request.capabilities?.mcpServers === false) return { request: undefined, mcp: [] };

  const mcp = await buildAppliedMcp(config, request.provider, openBridge);
  if (Object.keys(mcp.servers).length === 0) return { request: undefined, mcp: mcp.applied };
  return {
    request: {
      ...request,
      mcpServers: { ...request.mcpServers, ...mcp.servers },
    },
    mcp: mcp.applied,
  };
}

export async function applySetup<Request extends OpenRequest>(
  config: SetupConfig,
  request: Request,
  openBridge: OpenBridge,
): Promise<Request | undefined> {
  return (await applySetupDetailed(config, request, openBridge)).request;
}
