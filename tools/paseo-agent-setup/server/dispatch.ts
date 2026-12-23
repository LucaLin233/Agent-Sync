import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { PaseoApi } from "@getpaseo/client";
import type { AgentProfile } from "@getpaseo/protocol/agent-profile";
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";

const roleSources = {
  dispatch: ["总控调度", "prompt/DISPATCH.md"],
  implement: ["编码实施", "subagents/IMPLEMENT.md"],
  deploy: ["生产运维", "subagents/DEPLOY.md"],
  review: ["独立审查", "subagents/REVIEW.md"],
  investigate: ["故障排查", "subagents/INVESTIGATE.md"],
  write: ["文稿撰写", "subagents/WRITE.md"],
} as const;
const marker = "paseo-agent-setup.dispatch";
const providerPattern = /^(?:codex|claude)-([a-z0-9]+(?:-[a-z0-9]+)*)$/;
type Role = keyof typeof roleSources;
const fingerprint = (prompt: string) => createHash("sha256").update(prompt).digest("hex");

const permissionOptions = [
  "approval_policy", "sandbox_mode", "sandbox_workspace_write", "features", "web_search", "plan_mode",
  "allowedTools", "disallowedTools", "additionalDirectories", "extraArgs", "sandbox", "settings",
] as const;

function samePermissionOptions(
  parent: Record<string, unknown> | null | undefined,
  target: Record<string, unknown> | null | undefined,
) {
  return permissionOptions.every(key => isDeepStrictEqual(parent?.[key], target?.[key]));
}

async function rolePrompt(checkout: string, role: Role) {
  const [name, source] = roleSources[role];
  const body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    .decode(await readFile(join(checkout, source)));
  if (body.startsWith("\uFEFF") || body.split("\n").filter(line => line.startsWith(`你是${name}，`)).length !== 1) {
    throw new Error("role_source_invalid");
  }
  return { name, body, profile: `受管会话角色：${name}。\n\n${body}` };
}

function selectProfile(profiles: AgentProfile[], id: string) {
  const matches = profiles.filter(profile => profile.id === id);
  return matches.length === 1 ? matches[0] : undefined;
}

async function profilesFor(paseo: PaseoApi): Promise<AgentProfile[]> {
  const { config: { agentProfiles } } = await paseo.config.get();
  return agentProfiles ?? [];
}

function failed(code: string) {
  return { isError: true, text: code, structuredContent: { state: "rejected", code } };
}

export function registerDispatch(server: PluginServerContext, checkout: string, providers: string[]) {
  const gatewayFor = (provider: string) =>
    providers.includes(provider) ? providerPattern.exec(provider)?.[1] : undefined;
  const dispatch = defineAgentTool({
    name: "dispatch_role",
    title: "派发受管角色",
    description: "按当前总控的网关创建专业子会话。重试沿用原 role、task 和 attempt；确认要重做时才递增 attempt。",
    input: z.strictObject({
      role: z.enum(["implement", "deploy", "review", "investigate", "write"]),
      task: z.string().min(1).refine(task => task.trim().length > 0),
      attempt: z.number().int().min(1).optional(),
      workspaceId: z.string().trim().min(1).optional(),
    }),
    async execute({ role, task, attempt = 1, workspaceId }, { agent, paseo, signal }) {
      const gateway = gatewayFor(agent.provider);
      if (!gateway || agent.parentAgentId || agent.background || !agent.workspaceId) {
        return failed("dispatch_caller_unverified");
      }
      const parent = (await paseo.agents.ref(agent.id).refresh())?.agent;
      const expectedCaller = await rolePrompt(checkout, "dispatch").catch(() => null);
      if (!parent || !expectedCaller || parent.metadata?.[marker] !== fingerprint(expectedCaller.profile.trim()) || parent.archivedAt
        || parent.workspaceId !== agent.workspaceId || parent.provider !== agent.provider) {
        return failed("dispatch_caller_unverified");
      }
      const target = await rolePrompt(checkout, role).catch(() => null);
      if (!target) return failed("dispatch_role_source_unavailable");
      const profile = selectProfile(await profilesFor(paseo), `${gateway}-${role}`);
      if (!profile || profile.provider !== agent.provider || !profile.model || !profile.modeId
        || profile.modeId !== parent.currentModeId || profile.systemPrompt?.trim() !== target.profile.trim()) {
        return failed("dispatch_profile_incompatible");
      }
      const workspace = paseo.workspaces.ref(workspaceId ?? agent.workspaceId);
      const placement = await workspace.refresh();
      if (!placement?.workspaceDirectory) return failed("dispatch_workspace_unavailable");
      const options = profile.featureValues == null && profile.options == null
        ? undefined : { ...profile.featureValues, ...profile.options };
      const provider = `${profile.provider}/${profile.model}`;
      const [models, modes, draft] = await Promise.all([
        paseo.providers.listModels(profile.provider, { cwd: placement.workspaceDirectory }),
        paseo.providers.listModes(profile.provider, { cwd: placement.workspaceDirectory }),
        paseo.providers.listControls({
          provider, cwd: placement.workspaceDirectory, modeId: profile.modeId,
          thinkingOptionId: profile.thinkingOptionId,
          ...(options === undefined ? {} : { options }),
        }),
      ]);
      const model = models.models?.find(item => item.id === profile.model);
      if (models.error || modes.error || !model || !modes.modes?.some(mode => mode.id === profile.modeId)
        || (profile.thinkingOptionId !== undefined
          && !model.thinkingOptions?.some(option => option.id === profile.thinkingOptionId))) {
        return failed("dispatch_catalog_incompatible");
      }
      if (draft.error || !samePermissionOptions(parent.options, draft.options ?? options)
        || !samePermissionOptions(draft.options ?? options, { ...draft.options, ...options })) {
        return failed("dispatch_options_incompatible");
      }
      const idempotencyKey = createHash("sha256")
        .update(JSON.stringify([agent.id, workspace.id, role, task, attempt])).digest("hex");
      signal.throwIfAborted();
      let child;
      try {
        child = await workspace.agents.create({
          idempotencyKey,
          parent: agent.id,
          title: target.name,
          config: {
            provider,
            modeId: profile.modeId,
            thinkingOptionId: profile.thinkingOptionId,
            systemPrompt: profile.systemPrompt,
            ...(options === undefined ? {} : { options }),
          },
          prompt: task,
        });
      } catch {
        return {
          isError: true,
          text: "创建未获确认。先核当前父会话下的原任务。核实后如需重试，沿用原 role、task 和 attempt。",
          structuredContent: { state: "creation_unconfirmed" },
        };
      }
      const outcome = await child.waitForFinish(750).catch(() => null);
      const actual = outcome?.final ?? child.current();
      const verified = actual?.workspaceId === workspace.id && actual.provider === profile.provider
        && actual.model === profile.model && actual.currentModeId === profile.modeId
        && actual.labels["paseo.parent-agent-id"] === agent.id;
      if (!verified) {
        return {
          isError: true,
          text: "已取得子会话 ID，实际启动配置待核对。核实前不要重派或采纳结果。",
          structuredContent: { agentId: child.id, state: "launch_unverified" },
        };
      }
      return {
        structuredContent: {
          agentId: child.id,
          workspaceId: workspace.id,
          provider: profile.provider,
          model: profile.model,
          modeId: profile.modeId,
          state: outcome?.status ?? "unknown",
          ...(outcome?.status === "idle" && { result: outcome.lastMessage }),
        },
      };
    },
  });

  const removeCreate = server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    const { config } = request;
    const metadata = { ...request.metadata };
    const hadMarker = Object.hasOwn(metadata, marker);
    delete metadata[marker];
    const unmarked = hadMarker ? { ...request, metadata } : undefined;
    const gateway = gatewayFor(config.provider);
    if (!gateway || !config.systemPrompt || !request.workspaceId) return unmarked;
    const { body, profile: expectedPrompt } = await rolePrompt(checkout, "dispatch").catch(() => ({
      body: "", profile: "",
    }));
    const prompt = config.systemPrompt.trim();
    if (!prompt || (prompt !== body.trim() && prompt !== expectedPrompt.trim())) return unmarked;
    const profile = selectProfile(await profilesFor(paseo).catch(() => []), `${gateway}-dispatch`);
    if (profile?.provider !== config.provider || profile.systemPrompt?.trim() !== expectedPrompt.trim()
      || !config.model || !config.modeId || config.modeId !== profile.modeId) return unmarked;
    return { ...request, metadata: { ...metadata, [marker]: fingerprint(expectedPrompt.trim()) } };
  });
  const removeOpen = server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose !== "interactive" || request.background || !request.capabilities.tools
      || !gatewayFor(request.provider) || typeof request.metadata[marker] !== "string"
      || request.labels["paseo.parent-agent-id"]) return;
    return { ...request, tools: [...request.tools, dispatch] };
  });
  return () => {
    removeOpen();
    removeCreate();
  };
}
