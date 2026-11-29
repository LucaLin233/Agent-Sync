import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { SetupConfig } from "./config";
import { buildMcpServers } from "./mcp";
import { listSkills, readStartup, renderIndex } from "./shared";
import type { OpenBridge } from "./socket";

type OpenRequest = Pick<
  PluginSessionOpenRequest, "provider" | "background" | "purpose" | "appendSystemPrompt" | "mcpServers"
>;

export async function applySetup<Request extends OpenRequest>(
  config: SetupConfig,
  request: Request,
  openBridge: OpenBridge,
): Promise<Request | undefined> {
  // 历史会话一律不装配。共享与 MCP 的 provider 范围各自判定：
  // 共享只认共享名单，MCP 由 buildMcpServers 按服务自身允许项决定。
  if (request.purpose === "history") return;

  const parts: string[] = [];
  const shared = config.shared;
  if (shared.enabled && config.providers.includes(request.provider)
      && (!request.background || shared.includeBackground)) {
    parts.push(readStartup(shared));
    if (shared.includeSkillIndex) {
      const skills = listSkills(shared.skillsRoot);
      if (!skills.some((skill) => skill.name === "luno-core")) throw new Error("luno_core_missing");
      parts.push(renderIndex(shared, skills));
    }
  }
  const servers = request.background ? {} : await buildMcpServers(config, request.provider, openBridge);
  const hasServers = Object.keys(servers).length > 0;
  if (parts.length === 0 && !hasServers) return;
  return {
    ...request,
    ...(parts.length > 0 && { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...parts] }),
    ...(hasServers && { mcpServers: { ...request.mcpServers, ...servers } }),
  };
}
