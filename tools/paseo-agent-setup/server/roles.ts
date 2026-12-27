/** 六角色来源与 provider 网关解析：当前会话信息比对共用同一口径。 */
export const roleSources = {
  dispatch: ["总控调度", "prompt/DISPATCH.md"],
  implement: ["编码实施", "subagents/IMPLEMENT.md"],
  deploy: ["生产运维", "subagents/DEPLOY.md"],
  review: ["独立审查", "subagents/REVIEW.md"],
  investigate: ["故障排查", "subagents/INVESTIGATE.md"],
  write: ["文稿撰写", "subagents/WRITE.md"],
} as const;

export type RoleKey = keyof typeof roleSources;

export const PROFILE_PREFIX = "受管会话角色：";
export const providerPattern = /^(?:codex|claude)-([a-z0-9]+(?:-[a-z0-9]+)*)$/;

/** 实际 provider 网关；允许名单用于限制受信配置之外的 provider。 */
export function providerGatewayFor(provider: string, allowedProviders?: readonly string[]): string | undefined {
  if (allowedProviders && !allowedProviders.includes(provider)) return undefined;
  return providerPattern.exec(provider)?.[1];
}

/** 完整 Profile 的声明包装形式；正式 SDK 也可能只保存纯角色原文。 */
export function wrapperPrompt(name: string, body: string): string {
  return `${PROFILE_PREFIX}${name}。\n\n${body}`;
}
