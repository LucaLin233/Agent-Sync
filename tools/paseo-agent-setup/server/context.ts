import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { SetupConfig } from "./config";
import { buildMcpServers } from "./mcp";
import { listSkills, renderIndex } from "./shared";
import { listImported } from "./skills";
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
  // 历史会话一律不装配。索引和 MCP 分别使用索引名单和逐服务绑定。
  if (request.purpose === "history") return;

  let index: string | undefined;
  const shared = config.shared;
  const inScope = config.providers.includes(request.provider)
    && (!request.background || shared.includeBackground);
  if (inScope && shared.includeSkillIndex) {
    const skills = listSkills(shared.skillsRoot, { strict: true });
    if (!skills.some((skill) => skill.name === "luno-core")) throw new Error("luno_core_missing");
    const disabled = new Set(shared.disabledSkills);
    const enabled = skills.filter((skill) => !disabled.has(skill.name));
    const imported = shared.importedSkillsRoot
      ? (await listImported(shared.importedSkillsRoot)).filter((skill) => !disabled.has(skill.name))
      : [];
    index = renderIndex(shared, enabled, imported);
  }
  const servers = request.background ? {} : await buildMcpServers(config, request.provider, openBridge);
  const hasServers = Object.keys(servers).length > 0;
  if (index === undefined && !hasServers) return;
  return {
    ...request,
    ...(index !== undefined && { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), index] }),
    ...(hasServers && { mcpServers: { ...request.mcpServers, ...servers } }),
  };
}
