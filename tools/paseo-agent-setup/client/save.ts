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
  // 服务绑定只在旧设置显式收窄时保留；等于允许范围时继续跟随受信配置。
  // 旧版顶层 providers 已退役，不写回保存载荷。
  const allowed = new Map(meta.mcp.servers.map((server) => [server.id, server.allowedProviders]));
  return {
    ...(draft.roleGuard ? { roleGuard: draft.roleGuard } : {}),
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

/** 与服务端 overlay 同口径的逐服务有效绑定：先与许可范围、再与已登记 provider 取交集。 */
export function effectiveBinding(
  binding: string[] | undefined,
  allowed: string[],
  registered: string[],
): string[] {
  const selected = binding === undefined ? allowed : binding;
  return [...new Set(selected)].filter((id) => allowed.includes(id) && registered.includes(id));
}

export function serviceCanEnable(
  binding: string[] | undefined,
  allowed: string[],
  registered: string[],
): boolean {
  return effectiveBinding(binding, allowed, registered).length > 0;
}

export interface UnadoptedService {
  id: string;
  kind: "trusted" | "public" | "guard";
  reason: string;
}

function sameSet(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((id) => right.includes(id));
}

function samePublicUrl(actual: string, expected: string): boolean {
  if (actual === expected) return true;
  try {
    return new URL(actual).toString() === new URL(expected).toString();
  } catch {
    return false;
  }
}

export function ignoredReason(code: string): string {
  if (code === "id_conflicts_with_trusted_server") return "与受信服务 ID 冲突，未采用";
  if (code.startsWith("server_name_conflicts:")) return "归一后的 MCP 名冲突，未采用";
  if (code === "no_provider_selected") return "没有可接收的 provider，未采用";
  return code + "，未采用";
}

/** 保存后按服务 ID 核对服务端实际采用的 provider 集合与启停；列出未被采用的项。 */
export function unadoptedAfterSave(input: {
  payload: AgentSetupSettings;
  meta: SetupMetadata;
}): UnadoptedService[] {
  const { payload, meta } = input;
  const registered = meta.providers;
  const allowed = new Map(meta.mcp.servers.map((server) => [server.id, server.allowedProviders]));
  const ignored = new Map(meta.ignored.map((entry) => [entry.id, entry.reason]));
  const unadopted: UnadoptedService[] = [];

  const expectedGuard = payload.roleGuard;
  const actualGuard = meta.settings.roleGuard;
  if (expectedGuard && (!actualGuard || expectedGuard.enabled !== actualGuard.enabled ||
      expectedGuard.diagnostics !== actualGuard.diagnostics ||
      !sameSet(expectedGuard.providers, actualGuard.providers))) {
    unadopted.push({ kind: "guard", id: "角色保护", reason: "生效设置与提交值不一致" });
  }
  for (const entry of payload.servers ?? []) {
    const expected = effectiveBinding(
      entry.providers,
      allowed.get(entry.id) ?? registered,
      registered,
    );
    const actual = meta.settings.servers.find((server) => server.id === entry.id);
    if (!actual) {
      unadopted.push({ id: entry.id, kind: "trusted", reason: "服务未出现在有效设置中，未采用" });
    } else if (expected.length === 0 && entry.enabled) {
      unadopted.push({ id: entry.id, kind: "trusted", reason: "绑定为空或与许可无交集，未开启" });
    } else if (actual.enabled !== entry.enabled) {
      unadopted.push({ id: entry.id, kind: "trusted", reason: "启停状态与保存值不一致" });
    } else if (!sameSet(actual.providers, expected)) {
      unadopted.push({ id: entry.id, kind: "trusted", reason: "有效 provider 集合与保存值不一致" });
    }
  }

  const savedPublic = new Set<string>();
  for (const entry of payload.publicServers ?? []) {
    savedPublic.add(entry.id);
    const expected = effectiveBinding(entry.providers, registered, registered);
    const reason = ignored.get(entry.id);
    if (reason !== undefined) {
      unadopted.push({ id: entry.id, kind: "public", reason: ignoredReason(reason) });
      continue;
    }
    const actual = meta.settings.publicServers.find((server) => server.id === entry.id);
    if (!actual) {
      unadopted.push({ id: entry.id, kind: "public", reason: "服务未被采用" });
    } else if (expected.length === 0) {
      unadopted.push({ id: entry.id, kind: "public", reason: "没有可接收的 provider，未采用" });
    } else if (actual.enabled !== entry.enabled) {
      unadopted.push({ id: entry.id, kind: "public", reason: "启停状态与保存值不一致" });
    } else if (!sameSet(actual.providers, expected)) {
      unadopted.push({ id: entry.id, kind: "public", reason: "有效 provider 集合与保存值不一致" });
    } else if (!samePublicUrl(actual.url, entry.url)) {
      unadopted.push({ id: entry.id, kind: "public", reason: "地址与保存值不一致" });
    }
  }
  // 双向差分：保存时删掉或被别处并发回写恢复的公开服务，也必须按 ID 指出，不能误报成功。
  for (const actual of meta.settings.publicServers) {
    if (savedPublic.has(actual.id)) continue;
    unadopted.push({ id: actual.id, kind: "public", reason: "服务端回读含未保存的服务" });
  }
  return unadopted;
}

export type PreparedSave =
  | { payload: AgentSetupSettings; error: null }
  | { payload: null; error: string };

export function prepareSave(input: {
  draft: AgentSetupSettings;
  meta: SetupMetadata;
}): PreparedSave {
  const guard = input.draft.roleGuard;
  if (guard && (guard.enabled || guard.diagnostics) && !guard.providers.length) {
    return { payload: null, error: "请至少选择一个受管 Provider" };
  }
  const urlError = publicServerError(input.draft);
  if (urlError !== null) return { payload: null, error: urlError };
  return { payload: buildPayload(input), error: null };
}
