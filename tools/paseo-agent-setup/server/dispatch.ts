import { createHash, randomUUID } from "node:crypto";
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

// Codex can persist the disabled plan control after opening a session.
function sameOptions(left: Record<string, unknown>, right: Record<string, unknown>) {
  return isDeepStrictEqual({ plan_mode: false, ...left }, { plan_mode: false, ...right });
}

// service_tier controls request scheduling. Require all other effective options to agree.
function samePermissionOptions(parent: Record<string, unknown>, target: Record<string, unknown>) {
  const { service_tier: _parentTier, ...parentOptions } = parent;
  const { service_tier: _targetTier, ...targetOptions } = target;
  return sameOptions(parentOptions, targetOptions);
}

type Admission = { provider: string; workspaceId: string; prompt: string };
type PendingAdmission = Admission & { timeout: ReturnType<typeof setTimeout> };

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
  const pending = new Map<string, PendingAdmission>();
  const admitted = new Map<string, Admission>();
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
      const admission = admitted.get(agent.id);
      if (!parent || parent.archivedAt || !expectedCaller || !admission
        || admission.prompt !== fingerprint(expectedCaller.profile.trim())
        || admission.workspaceId !== agent.workspaceId || admission.provider !== agent.provider
        || parent.workspaceId !== agent.workspaceId || parent.provider !== agent.provider
        || parent.labels["paseo.parent-agent-id"]) {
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
          ...(options === undefined ? {} : { providerOptions: options }),
        }),
      ]);
      const model = models.models?.find(item => item.id === profile.model);
      if (models.error || modes.error || !model || !modes.modes?.some(mode => mode.id === profile.modeId)
        || (profile.thinkingOptionId !== undefined
          && !model.thinkingOptions?.some(option => option.id === profile.thinkingOptionId))) {
        return failed("dispatch_catalog_incompatible");
      }
      if (draft.error || draft.provider !== profile.provider || !parent.options || !draft.options
        || !samePermissionOptions(parent.options, draft.options)
        || !isDeepStrictEqual(draft.options, { ...draft.options, ...options })) {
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
        });
      } catch {
        return {
          isError: true,
          text: "创建未获确认。先核当前父会话下的原任务。核实后如需重试，沿用原 role、task 和 attempt。",
          structuredContent: { state: "creation_unconfirmed" },
        };
      }
      const actual = (await child.refresh().catch(() => null))?.agent;
      const verified = actual?.workspaceId === workspace.id && actual.cwd === placement.workspaceDirectory
        && actual.provider === profile.provider && actual.model === profile.model
        && actual.currentModeId === profile.modeId && actual.options
        && sameOptions(draft.options, actual.options)
        && actual.labels["paseo.parent-agent-id"] === agent.id;
      if (!verified) {
        return {
          isError: true,
          text: "已取得子会话 ID，实际启动配置待核对。本次调用未投递，请按原 ID 核实先前投递状态。",
          structuredContent: { agentId: child.id, state: "launch_unverified" },
        };
      }
      const liveParent = (await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent;
      if (signal.aborted || !admitted.has(agent.id) || !liveParent || liveParent.archivedAt
        || liveParent.provider !== parent.provider || liveParent.workspaceId !== parent.workspaceId
        || liveParent.currentModeId !== actual.currentModeId || !liveParent.options
        || !samePermissionOptions(liveParent.options, draft.options)) {
        return {
          isError: true,
          text: "派发条件已变化或无法核对。本次调用未投递，请核对父会话和原 ID 的先前投递状态。",
          structuredContent: { agentId: child.id, state: "delivery_stopped" },
        };
      }
      try {
        await child.send(task, { sourceAgentId: agent.id, messageId: idempotencyKey, activeTurnBehavior: "queue" });
      } catch {
        return {
          isError: true,
          text: "任务投递未获确认。请按原子会话 ID 订阅并检查原投递，核实后方可用原参数重试。",
          structuredContent: {
            agentId: child.id, state: "delivery_unconfirmed",
            subscriptionCreated: false, waitFor: "subscribe_agent",
          },
        };
      }
      const delivered = (await child.refresh().catch(() => null))?.agent;
      return {
        structuredContent: {
          agentId: child.id,
          workspaceId: workspace.id,
          provider: profile.provider,
          model: profile.model,
          modeId: profile.modeId,
          state: delivered?.status ?? "unknown",
          ...(delivered && { pendingApproval: (delivered.pendingPermissions?.length ?? 0) > 0 }),
          subscriptionCreated: false,
          waitFor: "subscribe_agent",
          waitingGuidance:
            "dispatch_role 经 SDK 创建子会话，不自动建立持久订阅；请立即用官方 subscribe_agent 订阅该 agentId，已订阅后等完成通知或结束当前轮，不固定休眠、不反复查询状态。",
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
    // The metadata value only correlates the original create and open hooks. The
    // cached admission is bound to the actual agent ID. Existing sessions can be
    // admitted again only by checking their persisted full prompt through the SDK.
    const nonce = randomUUID();
    pending.set(nonce, {
      provider: config.provider,
      workspaceId: request.workspaceId,
      prompt: fingerprint(expectedPrompt.trim()),
      timeout: setTimeout(() => pending.delete(nonce), 30_000).unref(),
    });
    return { ...request, metadata: { ...metadata, [marker]: nonce } };
  });
  const removeOpen = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    const gateway = gatewayFor(request.provider);
    if (request.purpose !== "interactive" || request.background || !request.capabilities.tools
      || !gateway || !request.workspaceId || request.labels["paseo.parent-agent-id"]) return;
    if (request.reason === "create") {
      const nonce = request.metadata[marker];
      const creation = typeof nonce === "string" ? pending.get(nonce) : undefined;
      if (typeof nonce === "string" && creation && creation.provider === request.provider
        && creation.workspaceId === request.workspaceId) {
        pending.delete(nonce);
        clearTimeout(creation.timeout);
        admitted.set(request.agentId, {
          provider: creation.provider, workspaceId: creation.workspaceId, prompt: creation.prompt,
        });
      }
    }
    if ((request.reason === "resume" || request.reason === "refresh") && !admitted.has(request.agentId)) {
      // refresh is read-only. Awaiting an agent write here would deadlock its open.
      const existing = (await paseo.agents.ref(request.agentId).refresh().catch(() => null))?.agent;
      const prompt = existing?.persistence?.metadata?.systemPrompt;
      if (existing?.id !== request.agentId || existing.archivedAt || existing.background
        || existing.labels["paseo.parent-agent-id"] || existing.provider !== request.provider
        || existing.workspaceId !== request.workspaceId || !existing.model || !existing.currentModeId
        || typeof prompt !== "string") return;
      const expected = await rolePrompt(checkout, "dispatch").catch(() => null);
      if (!expected || (prompt.trim() !== expected.profile.trim() && prompt.trim() !== expected.body.trim())) return;
      const profile = selectProfile(await profilesFor(paseo).catch(() => []), `${gateway}-dispatch`);
      if (profile?.provider !== request.provider || profile.modeId !== existing.currentModeId
        || profile.systemPrompt?.trim() !== expected.profile.trim()) return;
      admitted.set(request.agentId, {
        provider: existing.provider, workspaceId: request.workspaceId,
        prompt: fingerprint(expected.profile.trim()),
      });
    }
    const admission = admitted.get(request.agentId);
    if (!admission || admission.provider !== request.provider || admission.workspaceId !== request.workspaceId) return;
    return { ...request, tools: [...request.tools, dispatch] };
  });
  return () => {
    removeOpen();
    removeCreate();
    for (const entry of pending.values()) clearTimeout(entry.timeout);
    pending.clear();
    admitted.clear();
  };
}
