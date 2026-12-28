import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import { providerGatewayFor, roleSources, wrapperPrompt } from "./roles";
import type { DispatchCandidate, DispatchShortcutInfo } from "../shared/dispatch-shortcut";

function pickConfig(cfg: Record<string, unknown>, key: string): unknown {
  if (Object.hasOwn(cfg, key)) return cfg[key];
  for (const section of ["daemon", "agents"]) {
    const value = cfg[section];
    if (value && typeof value === "object" && !Array.isArray(value)
      && Object.hasOwn(value as Record<string, unknown>, key)) {
      return (value as Record<string, unknown>)[key];
    }
  }
  return undefined;
}

function readDispatchBody(checkout: string): string | null {
  if (!checkout) return null;
  const file = join(checkout, roleSources.dispatch[1]);
  try {
    if (!statSync(file).isFile()) return null;
    const body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
    return body.trim() ? body : null;
  } catch {
    return null;
  }
}

type ProfileConfig = {
  provider: string;
  modeId?: string;
  thinkingOptionId?: string;
  options?: Record<string, unknown>;
  systemPrompt?: string;
};

function recordValue(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/** 只取 0.23 `PaseoAgentConfig` 的启动字段，显式 options 覆盖 featureValues；不带出未知字段或权限。 */
function profileConfig(profile: Record<string, unknown>, provider: string, model: string): ProfileConfig {
  const config: ProfileConfig = { provider: `${provider}/${model}` };
  for (const key of ["modeId", "thinkingOptionId", "systemPrompt"] as const) {
    const value = profile[key];
    if (typeof value === "string") config[key] = value;
  }
  const features = recordValue(profile.featureValues);
  const options = recordValue(profile.options);
  const merged = features || options ? { ...features, ...options } : undefined;
  if (merged && Object.keys(merged).length) config.options = merged;
  return config;
}

interface ActiveAgent {
  provider: string;
  workspaceId?: string;
  archivedAt?: string | null;
  background?: boolean;
  internal?: boolean;
  labels?: Record<string, string>;
}

function isUserTopLevel(agent: ActiveAgent, workspaceId: string): boolean {
  if (agent.workspaceId !== workspaceId) return false;
  if (agent.archivedAt) return false;
  if (agent.background) return false;
  if (agent.internal) return false;
  if (agent.labels?.["paseo.parent-agent-id"]) return false;
  return true;
}

/** 当前工作区网关与受管总控 Profile 的唯一判定；纯读，不创建会话。 */
export async function collectDispatchShortcut(
  paseo: PaseoApi,
  workspaceId: string,
  checkout: string,
): Promise<DispatchShortcutInfo> {
  const empty = (reason: string | null, note: string): DispatchShortcutInfo => ({
    activeGateways: [], candidates: [], autoCandidate: null,
    ambiguousGateways: [], missingGateways: [], reason, note,
  });
  const body = readDispatchBody(checkout);
  if (!body) {
    return empty("dispatch_source_unavailable", "无法读取受管检出中的总控角色正文，无法确认总控 Profile。");
  }
  const expected = wrapperPrompt(roleSources.dispatch[0], body).trim();

  let config: Record<string, unknown> = {};
  try {
    const value = await paseo.config.get();
    config = value.config as unknown as Record<string, unknown>;
  } catch {
    return empty("config_read_failed", "无法读取 daemon 配置，无法确认总控 Profile。");
  }
  const profilesRaw = pickConfig(config, "agentProfiles");
  const rawProfiles = Array.isArray(profilesRaw) ? profilesRaw as unknown[] : [];
  const candidates: DispatchCandidate[] = [];
  const idCounts = new Map<string, number>();
  for (const entry of rawProfiles) {
    if (!entry || typeof entry !== "object") continue;
    const id = (entry as Record<string, unknown>).id;
    if (typeof id !== "string") continue;
    idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }
  for (const entry of rawProfiles) {
    if (!entry || typeof entry !== "object") continue;
    const profile = entry as Record<string, unknown>;
    if (typeof profile.id !== "string" || typeof profile.provider !== "string") continue;
    if ((idCounts.get(profile.id) ?? 0) > 1) continue;
    const gateway = providerGatewayFor(profile.provider);
    if (!gateway || profile.id !== `${gateway}-dispatch`) continue;
    const model = typeof profile.model === "string" ? profile.model.trim() : "";
    const prompt = typeof profile.systemPrompt === "string" ? profile.systemPrompt : "";
    if (!model || !prompt.trim() || prompt.trim() !== expected) continue;
    candidates.push({
      gateway,
      provider: profile.provider,
      profileId: profile.id,
      profileName: typeof profile.name === "string" && profile.name.trim() ? profile.name : profile.id,
      config: profileConfig(profile, profile.provider, model),
    });
  }
  candidates.sort((a, b) => a.gateway.localeCompare(b.gateway) || a.provider.localeCompare(b.provider));

  let activeGateways: string[] = [];
  let agentsComplete = true;
  try {
    const providersByGateway = new Map<string, Set<string>>();
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    let pages = 0;
    for (;;) {
      pages += 1;
      if (pages > 500) {
        agentsComplete = false;
        break;
      }
      const listed = await paseo.agents.list({
        includeBackground: false,
        filter: {
          workspaceId,
          includeArchived: false,
          includeBackground: false,
          excludeSubagents: true,
          includeInternal: false,
        },
        page: { limit: 200, ...(cursor ? { cursor } : {}) },
      });
      for (const entry of listed.entries) {
        const agent = entry.agent as unknown as ActiveAgent;
        if (!agent || !isUserTopLevel(agent, workspaceId)) continue;
        const gateway = providerGatewayFor(agent.provider);
        if (!gateway) continue;
        const set = providersByGateway.get(gateway) ?? new Set<string>();
        set.add(agent.provider);
        providersByGateway.set(gateway, set);
      }
      if (!listed.pageInfo?.hasMore) break;
      const next = listed.pageInfo.nextCursor;
      if (!next || seenCursors.has(next)) {
        agentsComplete = false;
        break;
      }
      seenCursors.add(next);
      cursor = next;
    }
    activeGateways = [...providersByGateway.keys()].sort();
    const ambiguousGateways: string[] = [];
    const missingGateways: string[] = [];
    let autoCandidate: DispatchCandidate | null = null;
    for (const gateway of activeGateways) {
      const providers = [...(providersByGateway.get(gateway) ?? [])].sort();
      const matching = candidates.filter((candidate) => candidate.gateway === gateway
        && providers.includes(candidate.provider));
      if (providers.length > 1 || matching.length > 1) {
        ambiguousGateways.push(gateway);
        continue;
      }
      if (matching.length === 0) {
        missingGateways.push(gateway);
        continue;
      }
      autoCandidate = matching[0];
    }
    const auto = activeGateways.length === 1 && !ambiguousGateways.length && !missingGateways.length
      && agentsComplete ? autoCandidate : null;
    let reason: string | null = null;
    if (!agentsComplete) {
      reason = "当前工作区会话列表未完整读取，无法唯一确定网关，请明确选择。";
    } else if (activeGateways.length === 0) {
      reason = candidates.length
        ? "当前工作区没有活跃顶层会话，请明确选择要使用的网关。"
        : "未找到与受管检出总控正文一致的 Profile。";
    } else if (activeGateways.length > 1) {
      reason = "当前工作区存在多个活跃网关，请明确选择要使用的网关。";
    } else if (ambiguousGateways.length) {
      reason = `活跃网关 ${ambiguousGateways.join("、")} 无法唯一对应总控 Profile，请明确选择。`;
    } else if (missingGateways.length) {
      reason = `活跃网关 ${missingGateways.join("、")} 未找到与受管检出总控正文一致的 dispatch Profile。`;
    } else if (!auto) {
      reason = "无法唯一确定总控 Profile，请明确选择。";
    }
    return {
      activeGateways,
      candidates,
      autoCandidate: auto,
      ambiguousGateways,
      missingGateways,
      reason,
      note: agentsComplete
        ? "网关仅取当前工作区活跃、非归档、非后台、非内部、非子代理顶层会话；Profile 正文仅用于创建参数，不在界面展示。"
        : "当前工作区会话列表未完整读取；仅按已读部分展示，需明确选择网关。",
    };
  } catch {
    return {
      activeGateways: [],
      candidates,
      autoCandidate: null,
      ambiguousGateways: [],
      missingGateways: [],
      reason: "无法读取当前工作区会话，请稍后重试或明确选择网关。",
      note: "无法读取工作区会话列表；未创建任何会话。",
    };
  }
}
