import type { AgentToolDefinition, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { SetupConfig } from "./config";
import { buildMcpServers } from "./mcp";
import { listSkills, readStartup, renderIndex } from "./shared";
import { listImported } from "./skills";
import type { OpenBridge } from "./socket";

type OpenRequest = Pick<
  PluginSessionOpenRequest,
  "provider" | "background" | "purpose" | "appendSystemPrompt" | "mcpServers" | "tools"
>;

export async function applySetup<Request extends OpenRequest>(
  config: SetupConfig,
  request: Request,
  openBridge: OpenBridge,
  tools: AgentToolDefinition[] = [],
): Promise<Request | undefined> {
  // 历史会话一律不装配。共享与 MCP 的 provider 范围各自判定：
  // 共享只认共享名单，MCP 由 buildMcpServers 按服务自身允许项决定。
  if (request.purpose === "history") return;

  const parts: string[] = [];
  const shared = config.shared;
  const inScope = config.providers.includes(request.provider)
    && (!request.background || shared.includeBackground);
  if (inScope && (shared.enabled || shared.includeSkillIndex)) {
    // 两个开关各自决定是否读取对应内容：只开索引时不读启动件，只开启动时
    // 不枚举技能目录。两开时顺序仍是启动正文在前、索引在后。
    if (shared.enabled) {
      parts.push(shared.customStartup ?? readStartup(shared));
    }
    if (shared.includeSkillIndex) {
      // 已配置受管根却读不到时报错，不能静默当作空索引。
      const skills = listSkills(shared.skillsRoot, { strict: true });
      if (!skills.some((skill) => skill.name === "luno-core")) throw new Error("luno_core_missing");
      const disabled = new Set(shared.disabledSkills);
      const imported = shared.importedSkillsRoot
        ? (await listImported(shared.importedSkillsRoot)).filter((skill) => !disabled.has(skill.name))
        : [];
      parts.push(renderIndex(shared, skills, imported));
    }
  }
  const servers = request.background ? {} : await buildMcpServers(config, request.provider, openBridge);
  const hasServers = Object.keys(servers).length > 0;
  const hasTools = tools.length > 0;
  if (parts.length === 0 && !hasServers && !hasTools) return;
  return {
    ...request,
    ...(parts.length > 0 && { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...parts] }),
    ...(hasServers && { mcpServers: { ...request.mcpServers, ...servers } }),
    ...(hasTools && { tools: [...(request.tools ?? []), ...tools] }),
  };
}
