import type { SetupMetadata } from "../shared/metadata";
import type { AgentSetupSettings } from "../shared/settings";

/** 保存前与运行层同口径的地址校验：https、无 userinfo、无 query、无 fragment。 */
export function publicUrlError(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "地址不是合法 URL";
  }
  if (url.protocol !== "https:") return "只接受 https:// 地址";
  if (url.username || url.password) return "地址不能带用户名或密码";
  if (url.search) return "地址不能带查询串";
  if (url.hash) return "地址不能带片段";
  return null;
}

export function publicServerError(draft: AgentSetupSettings): string | null {
  for (const entry of draft.publicServers ?? []) {
    const error = publicUrlError(entry.url);
    if (error !== null) return entry.id + "：" + error;
  }
  return null;
}

/** 只是旧版显式收窄过的绑定才回写；等于全部允许项就省略，继续跟随受信配置。 */
function narrowed(binding: string[] | undefined, allowed: string[] | undefined): string[] | undefined {
  if (binding === undefined || allowed === undefined) return undefined;
  if (binding.length === allowed.length && allowed.every((id) => binding.includes(id))) return undefined;
  return binding;
}

export function buildPayload(input: {
  draft: AgentSetupSettings;
  meta: SetupMetadata;
}): AgentSetupSettings {
  const { draft, meta } = input;
  // 保留旧设置收窄的索引和服务范围；等于受信范围时继续跟随受信配置。
  const providers = narrowed(draft.providers, meta.providers);
  const allowed = new Map(meta.mcp.servers.map((server) => [server.id, server.allowedProviders]));
  return {
    ...(providers === undefined ? {} : { providers }),
    skillsEnabled: draft.skillsEnabled ?? false,
    disabledSkills: [...(draft.disabledSkills ?? [])],
    servers: (draft.servers ?? []).map((entry) => {
      const binding = narrowed(entry.providers, allowed.get(entry.id) ?? meta.providers);
      return binding === undefined
        ? { id: entry.id, enabled: entry.enabled }
        : { id: entry.id, enabled: entry.enabled, providers: binding };
    }),
    publicServers: (draft.publicServers ?? []).map((entry) => {
      const binding = narrowed(entry.providers, meta.providers);
      return binding === undefined
        ? { id: entry.id, enabled: entry.enabled, url: entry.url }
        : { id: entry.id, enabled: entry.enabled, providers: binding, url: entry.url };
    }),
  };
}

export type PreparedSave =
  | { payload: AgentSetupSettings; error: null }
  | { payload: null; error: string };

export function prepareSave(input: {
  draft: AgentSetupSettings;
  meta: SetupMetadata;
}): PreparedSave {
  const urlError = publicServerError(input.draft);
  if (urlError !== null) return { payload: null, error: urlError };
  return { payload: buildPayload(input), error: null };
}
