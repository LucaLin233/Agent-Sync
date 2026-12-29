import type { RegenerateResultPayload } from "../../shared/titles/rpc";

export type PartialScope = "both" | "workspace" | "session";

/**
 * Partial results always name a target that was already updated, so these
 * reasons must not say that no title was changed. They are intentionally
 * separate from the single-outcome MESSAGES table.
 */
const PARTIAL_REASONS: Record<string, string> = {
  timeout: "生成超时。",
  workspace_read_failed: "读取工作区失败。",
  session_read_failed: "读取所选会话失败。",
  read_failed: "读取权限或目标信息失败。",
  permission_denied: "当前账户没有重命名所需的权限。",
  workspace_not_found: "工作区不存在、已归档或不在当前访问范围内。",
  session_not_found: "所选会话已不存在或不可读。",
  session_archived: "所选会话已归档。",
  session_moved: "所选会话已移到其他工作区。",
  workspace_manual_change: "工作区标题已被手动修改，本次未覆盖。",
  session_manual_change: "所选会话标题已被手动修改，本次未覆盖。",
  workspace_write_failed: "工作区标题写入失败。",
  workspace_verification_failed: "工作区标题写入后回读不一致。",
  session_write_failed: "会话标题写入失败。",
  session_verification_failed: "会话标题写入后回读不一致。",
  cancelled: "本次生成已随插件重新加载而中止。",
  disabled: "中文标题已关闭或正在重新加载。",
  internal_failed: "生成过程中发生内部错误。",
};

function writtenTargets(workspace: boolean, session: boolean): string {
  if (workspace && session) return "工作区和所选会话";
  if (workspace) return "工作区";
  return "所选会话";
}

/** One partial-result message for the panel, driven by the two written flags. */
export function partialResultMessage(
  result: Pick<RegenerateResultPayload, "title" | "reason" | "workspaceUpdated" | "sessionUpdated">,
  scope?: PartialScope,
): string {
  const title = result.title ?? "";
  const workspace = result.workspaceUpdated;
  const session = result.sessionUpdated;
  const reason = PARTIAL_REASONS[result.reason ?? ""] ?? "另一处未写入。";
  const retryRemaining = workspace
    ? "所选会话未更新，可只选「仅所选会话」重试。"
    : "工作区未更新，可只选「仅工作区」重试。";
  if (result.reason === "state_save_failed") {
    return `新标题为「${title}」。${writtenTargets(workspace, session)}已更新，本地状态保存失败。` +
      (scope === "both" && workspace !== session ? retryRemaining : "");
  }
  if (workspace && session) {
    return `新标题为「${title}」。工作区和所选会话都已更新，但本地状态保存失败。`;
  }
  if (workspace) {
    return `新标题为「${title}」。工作区已更新；所选会话未更新：${reason}可只选「仅所选会话」重试。`;
  }
  if (session) {
    return `新标题为「${title}」。所选会话已更新；工作区未更新：${reason}可只选「仅工作区」重试。`;
  }
  return `新标题为「${title}」。工作区和所选会话都未更新：${reason}`;
}
