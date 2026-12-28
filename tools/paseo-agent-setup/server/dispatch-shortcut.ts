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

const CONFIG_FIELDS = [
  "modeId", "thinkingOptionId", "featureValues", "options", "systemPrompt", "toolPolicy", "mcpServers",
] as const;

function profileConfig(profile: Record<string, unknown>, provider: string, model: string): Record<string, unknown> {
  // Profile 字段名与会话配置一致；只保留创建参数，去掉展示用 id/name/icon/color/notes 与私有 notes。
  const ignored = new Set(["id", "name", "icon", "color", "notes", "provider", "model"]);
  const config: Record<string, unknown> = { provider: `${provider}/${model}` };
  for (const [key, value] of Object.entries(profile)) {
    if (!ignored.has(key) && value !== undefined) config[key] = value;
  }
  for (const key of CONFIG_FIELDS) {
    if (config[key] === undefined && profile[key] !== undefined) config[key] = profile[key];
  }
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
  const seen = new Set<string>();
  let ambiguousProfiles = false;
  for (const entry of rawProfiles) {
    if (!entry || typeof entry !== "object") continue;
    const profile = entry as Record<string, unknown>;
    if (typeof profile.id !== "string" || typeof profile.provider !== "string") continue;
    const gateway = providerGatewayFor(profile.provider);
    if (!gateway || profile.id !== `${gateway}-dispatch`) continue;
    const model = typeof profile.model === "string" ? profile.model.trim() : "";
    const prompt = typeof profile.systemPrompt === "string" ? profile.systemPrompt : "";
    if (!model || !prompt.trim() || prompt.trim() !== expected) continue;
    const key = `${gateway}/${profile.provider}`;
    if (seen.has(key)) {
      ambiguousProfiles = true;
      continue;
    }
    seen.add(key);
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
  try {
    const listed = await paseo.agents.list({
      includeBackground: false,
      filter: {
        workspaceId,
        includeArchived: false,
        includeBackground: false,
        excludeSubagents: true,
        includeInternal: false,
      },
      page: { limit: 200 },
    });
    const providersByGateway = new Map<string, Set<string>>();
    for (const entry of listed.entries) {
      const agent = entry.agent as unknown as ActiveAgent;
      if (!agent || !isUserTopLevel(agent, workspaceId)) continue;
      const gateway = providerGatewayFor(agent.provider);
      if (!gateway) continue;
      const set = providersByGateway.get(gateway) ?? new Set<string>();
      set.add(agent.provider);
      providersByGateway.set(gateway, set);
    }
    activeGateways = [...providersByGateway.keys()].sort();
    const ambiguousGateways: string[] = [];
    const missingGateways: string[] = [];
    let autoCandidate: DispatchCandidate | null = null;
    for (const gateway of activeGateways) {
      const providers = [...(providersByGateway.get(gateway) ?? [])].sort();
      const matching = candidates.filter((candidate) => candidate.gateway === gateway
        && providers.includes(candidate.provider));
      if (providers.length > 1 || matching.length > 1 || ambiguousProfiles) {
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
      ? autoCandidate : null;
    let reason: string | null = null;
    if (activeGateways.length === 0) {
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
      note: "网关仅取当前工作区活跃、非归档、非后台、非内部、非子代理顶层会话；Profile 正文仅用于创建参数，不在界面展示。",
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
