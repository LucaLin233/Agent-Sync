import type { SetupMetadata } from "../shared/metadata";
import { utf8ByteLength, type AgentSetupSettings } from "../shared/settings";

/**
 * Pressable 的 onPress 会传入 GestureResponderEvent；只有显式字符串才是提示词覆盖值。
 * 旧实现把事件对象当成覆盖正文并调用 .trim()，在保存请求发出前就同步抛错。
 */
export function promptValueFor(override: unknown, promptDraft: string): string {
  return typeof override === "string" ? override : promptDraft;
}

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
  promptValue: string;
}): AgentSetupSettings {
  const { draft, meta, promptValue } = input;
  // 只提交开关与（旧版遗留的）收窄绑定；顶层 provider 与 mcpEnabled 不再写回，
  // 默认所有已登记 provider，避免把有效值固化成用户覆盖。
  const allowed = new Map(meta.mcp.servers.map((server) => [server.id, server.allowedProviders]));
  return {
    sharedEnabled: draft.sharedEnabled,
    // 保存过 skillsEnabled 后两个开关独立；索引不再跟随共享启动。
    skillsEnabled: draft.skillsEnabled ?? false,
    // 空白或与受信启动件相同都明确写空串（恢复默认），这样「恢复默认」才能清掉
    // 已保存的自定义；否则把当前正文写回，但绝不把默认大段原文固化成自定义。
    sharedPrompt: promptValue.trim() === "" || promptValue === meta.shared.startup.defaultText
      ? ""
      : promptValue,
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

/** 把事件参数、地址校验和长度校验收在一个不抛同步异常的准备步骤里。 */
export function prepareSave(input: {
  draft: AgentSetupSettings;
  meta: SetupMetadata;
  promptDraft: string;
  override?: unknown;
}): PreparedSave {
  const urlError = publicServerError(input.draft);
  if (urlError !== null) return { payload: null, error: urlError };
  const promptValue = promptValueFor(input.override, input.promptDraft);
  // 按规范化 payload（空白或等于受信默认正文时写空串）的 UTF-8 字节先挡一次；
  // 含中文、emoji 与孤立代理项，服务端仍按 UTF-8 字节和受信上限复核。
  const normalized = promptValue.trim() === "" || promptValue === input.meta.shared.startup.defaultText
    ? ""
    : promptValue;
  if (utf8ByteLength(normalized) > input.meta.shared.maxStartupBytes) {
    return {
      payload: null,
      error: "共享提示词过长，超过受信配置的 " + input.meta.shared.maxStartupBytes + " 字节上限",
    };
  }
  return {
    payload: buildPayload({ draft: input.draft, meta: input.meta, promptValue }),
    error: null,
  };
}
