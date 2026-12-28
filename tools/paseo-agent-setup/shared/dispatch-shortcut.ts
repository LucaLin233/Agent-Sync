import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";

/** 已按受管检出核对过的总控 Profile；config 可直接传给 workspace.agents.create。 */
export const dispatchCandidateSchema = z.object({
  gateway: z.string(),
  provider: z.string(),
  profileId: z.string(),
  profileName: z.string(),
  config: z.object({
    provider: z.string(),
    modeId: z.string().optional(),
    thinkingOptionId: z.string().optional(),
    options: z.record(z.string(), z.unknown()).optional(),
    systemPrompt: z.string().optional(),
  }),
});

export type DispatchCandidate = z.infer<typeof dispatchCandidateSchema>;

export const dispatchShortcutInfoSchema = z.object({
  /** 当前工作区用户可见顶层会话（非后台、非内部、非子代理）所属网关，去重排序。 */
  activeGateways: z.array(z.string()),
  /** 受信配置中与受管检出总控正文一致的全部有效 Profile；无活跃会话时供用户明确选择。 */
  candidates: z.array(dispatchCandidateSchema),
  /** 与当前活跃网关唯一匹配、可直接创建的总控 Profile；有歧义或缺失时为 null。 */
  autoCandidate: dispatchCandidateSchema.nullable(),
  /** 活跃网关中存在多个顶层提供方，无法唯一确定。 */
  ambiguousGateways: z.array(z.string()),
  /** 活跃网关中找不到与受管检出一致的 dispatch Profile。 */
  missingGateways: z.array(z.string()),
  /** 仅当无法自动确定网关或 Profile 时给出固定说明；不包含角色正文。 */
  reason: z.string().nullable(),
  note: z.string(),
});

export type DispatchShortcutInfo = z.infer<typeof dispatchShortcutInfoSchema>;

export const dispatchShortcutRpc = defineRpc({
  name: "dispatch-shortcut",
  input: z.object({ workspaceId: z.string().trim().min(1).max(256) }),
  output: dispatchShortcutInfoSchema,
});
