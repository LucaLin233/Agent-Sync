import {
  type PluginWorkspacePanelProps,
  useRpc,
  useSubscription,
  useWorkspace,
} from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "../fonts/text";
import {
  applyTitlePreviewRpc,
  listWorkspaceSessionsRpc,
  regenerationCallerSubscription,
  regenerationStatusRpc,
  startRegenerationRpc,
  type RegenerateResultPayload,
  type TitlePreviewPayload,
} from "../../shared/titles/rpc";
import { Feedback, OptionCard, PanelHeader, SurfaceCard } from "../ui/parts";
import { actionPalette, toolboxColors, TYPE } from "../ui/toolbox";
import {
  CALLER_RECONNECT_LIMIT,
  callerSubscriptionInput,
  callerSubscriptionFailure,
  callerSubscriptionReady,
  initialCallerSubscriptionState,
  retryCallerSubscription,
  type CallerSubscriptionState,
} from "./caller-subscription.ts";
import { partialResultMessage } from "./partial-result.ts";

type Scope = "both" | "workspace" | "session";

/** The panel notices a finished job within a few seconds without hammering the daemon. */
const STATUS_POLL_MS = 1_500;
/** Stop polling rather than poll forever; a lost job reports `unknown` and can be retried. */
const STATUS_POLL_LIMIT_MS = 10 * 60 * 1000;

type Phase =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "applying" }
  | { kind: "preview"; preview: TitlePreviewPayload; draft: string; error?: string; coverage?: string }
  | { kind: "done"; title: string; workspace: boolean; session: boolean; coverage?: string }
  | { kind: "partial"; title: string; workspace: boolean; session: boolean; message: string }
  | { kind: "busy" }
  | { kind: "error"; message: string };

const COVERAGE_REASONS: Record<string, string> = {
  page_cap: "会话过长，超过单次读取页数上限",
  entry_cap: "会话条目过多，超过单次读取条目上限",
  char_cap: "会话文本过长，达到单次读取字数上限",
  deadline: "读取会话已接近本次请求时限",
  cursor_missing: "分页游标缺失，没能读完整个会话",
  read_error: "读取会话中途失败，只用了已读到的部分",
  segment_cap: "会话超过本次可分段提炼的分段上限",
  reset: "会话历史游标已重置，只用了重置前读到的部分",
  gap: "会话历史出现断层，只用了断层前读到的部分",
};

function coverageNote(coverage: { reason?: string; turns: number }): string {
  const why = coverage.reason ? COVERAGE_REASONS[coverage.reason] ?? "会话未能完整读取" : "会话未能完整读取";
  return `${why}；标题只概括了已读取的 ${coverage.turns} 轮，可重试。`;
}

type SessionList =
  | { kind: "loading" }
  | { kind: "ready"; sessions: Array<{ id: string; title: string | null; lastActivityAt: string | null }> }
  | { kind: "empty" }
  | { kind: "error"; reason: "read_failed" | "permission_denied" | "workspace_not_found" | "request_failed" };

const SESSION_LIST_MESSAGES: Record<string, string> = {
  read_failed: "会话列表读取失败，未修改标题；重新打开面板可重试。",
  permission_denied: "当前账户没有读取这个工作区会话的权限。",
  workspace_not_found: "工作区不存在、已归档或不在当前访问范围内。",
  request_failed: "会话列表请求失败，未修改标题；重新打开面板可重试。",
};

const SCOPES: ReadonlyArray<{ value: Scope; label: string; hint: string }> = [
  { value: "both", label: "工作区和所选会话", hint: "两处使用同一个中文标题。" },
  { value: "workspace", label: "仅工作区", hint: "保留会话标题。" },
  { value: "session", label: "仅所选会话", hint: "保留工作区标题和工作区自动命名状态。" },
];

const MESSAGES: Record<string, string> = {
  timeout: "生成超时，未写入标题；可以重试。",
  manual_change: "生成期间工作区标题已被手动修改，本次未覆盖。",
  session_manual_change: "生成期间所选会话标题已被手动修改，本次未覆盖。",
  not_found: "工作区不存在或已归档。",
  excluded: "后台或插件辅助工作区不参与重命名。",
  verification_failed: "写入后回读不一致，请重试。",
  workspace_write_failed: "工作区标题写入失败。",
  workspace_verification_failed: "工作区标题写入后回读不一致。",
  session_write_failed: "会话标题写入失败。",
  session_verification_failed: "会话标题写入后回读不一致。",
  session_not_found: "所选会话已不存在或不可读。",
  session_archived: "所选会话已归档，未修改任何标题。",
  session_moved: "所选会话已移到其他工作区，未修改任何标题。",
  settings_unavailable: "设置不可用，请检查插件设置后重试。",
  internal_failed: "生成失败，请重试。",
  state_save_failed: "本地状态保存失败。",
  provider_unavailable: "标题模型不可用，未修改原标题；检查插件设置里的 provider 后重试。",
  model_failed: "标题模型未返回可用结果，未修改原标题；可以重试。",
  helper_failed: "辅助会话本轮没有正常结束（报错或等待授权），未修改原标题；可以重试。",
  invalid_title: "模型结果不是合格的中文标题，未修改原标题；可以重试。",
  rewrite_failed: "模型标题过长或断句不完整，缩写后仍不合格，未修改原标题；可以重试。",
  empty_conversation: "所选会话没有可概括的用户或助手文本，未修改原标题。",
  conversation_unavailable: "读取所选会话失败，未修改原标题；可以重试。",
  no_session: "这个工作区还没有可选的普通会话，未修改原标题。",
  choose_session: "请先选择要概括的会话。",
  session_not_selectable: "所选会话不在这个工作区或不可选，请重新选择。",
  workspace_not_found: "工作区不存在、已归档或不在当前访问范围内。",
  read_failed: "读取工作区或所选会话失败，未修改标题；可以重试。",
  session_read_failed: "读取所选会话失败。",
  disabled: "中文标题已关闭或正在重新加载，未启动生成；请稍后重试。",
  caller_unavailable: "当前账户连接尚未就绪，重连有界；不会自动反复请求，请稍后点击重试。",
  permission_denied: "当前账户没有重命名所需的权限。",
  cancelled: "本次生成已随插件重新加载而中止，未再写入标题；可以重试。",
};

const activityParts = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** Matches the artboard's "11 月 26 日 14:24"; falls back to the raw value if unparsable. */
function formatActivity(timestamp: number): string {
  const parts = activityParts.formatToParts(timestamp);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("month")} 月 ${part("day")} 日 ${part("hour")}:${part("minute")}`;
}

function sessionLabel(session: { id: string; title: string | null }): string {
  const title = session.title?.trim();
  return title ? title : `未命名会话 ${session.id.slice(0, 8)}`;
}

function activityText(value: string | null): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? formatActivity(parsed) : value.slice(0, 16).replace("T", " ");
}

/**
 * One original → proposed pair, as the artboard draws it. The arrow is not a
 * write: the pair only mirrors the editable draft until 应用标题 is pressed.
 */
function MappingRow({ label, from, to, colors }: {
  label: string;
  from: string;
  to: string;
  colors: ReturnType<typeof toolboxColors>;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 6, rowGap: 1 }}>
      <Text style={{ flexShrink: 0, color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{label}</Text>
      <Text numberOfLines={2} style={{ flexShrink: 1, minWidth: 0, color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{from}</Text>
      <Text style={{ flexShrink: 0, color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>→</Text>
      <Text numberOfLines={2} style={{ flexShrink: 1, minWidth: 0, color: colors.foreground, fontSize: 13, lineHeight: 19, fontWeight: "600" }}>{to}</Text>
    </View>
  );
}

function writtenTargets(workspace: boolean, session: boolean): string {
  if (workspace && session) return "工作区和所选会话";
  if (workspace) return "工作区";
  return "所选会话";
}

export function ChineseTitlePanel({ theme, layout, workspaceId }: PluginWorkspacePanelProps) {
  const compact = layout.compact;
  const colors = toolboxColors(theme.colors);
  const accent = actionPalette(colors);
  const currentTitle = useWorkspace(workspaceId, (workspace) => workspace.title);
  // A new prompt in this workspace means a session may have joined or moved;
  // re-read the picker without touching any saved selection.
  const lastPromptAt = useWorkspace(workspaceId, (workspace) => workspace.lastPromptAt);
  const startRegeneration = useRpc(startRegenerationRpc);
  const applyPreview = useRpc(applyTitlePreviewRpc);
  const regenerationStatus = useRpc(regenerationStatusRpc);
  const loadSessions = useRpc(listWorkspaceSessionsRpc);
  const [callerState, setCallerState] = useState<CallerSubscriptionState>(initialCallerSubscriptionState);
  // The server echoes the input attempt on its ready event. Paseo 0.23.0 may
  // reconnect transparently with the same handle and attempt, so every ready
  // event that matches the current attempt gets a new sequence number; the
  // effect below consumes each one once and ignores events for older attempts.
  const [readyEvent, setReadyEvent] = useState<{ attempt: number; seq: number } | null>(null);
  const readySeq = useRef(0);
  const currentAttempt = useRef(callerState.subscriptionId);
  currentAttempt.current = callerState.subscriptionId;
  const callerSubscription = useSubscription(
    regenerationCallerSubscription,
    callerSubscriptionInput(callerState),
    (event) => {
      if (event.attempt !== currentAttempt.current) return;
      readySeq.current += 1;
      setReadyEvent({ attempt: event.attempt, seq: readySeq.current });
    },
  );
  const callerReady = callerSubscription.status === "live" && readyEvent?.attempt === callerState.subscriptionId;
  const callerExhausted = callerState.exhausted;
  const handledReadySeq = useRef(0);
  const lastReadyAttempt = useRef<number | null>(null);
  const listRequestInFlight = useRef(false);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sessions, setSessions] = useState<SessionList>({ kind: "loading" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scope, setScope] = useState<Scope>("both");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [refreshKey, setRefreshKey] = useState(0);
  const applying = phase.kind === "applying";
  const running = phase.kind === "running" || applying;
  // The poll loop belongs to this panel: closing or switching workspace stops
  // it, and a job that outlived the panel keeps its own bounded deadline.
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped whenever the watched job is replaced, so a response for the old
  // workspace or job cannot land in the current one.
  const pollToken = useRef(0);
  const alive = useRef(true);

  const stopPolling = useCallback(() => {
    pollToken.current += 1;
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollTimer.current = null;
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopPolling();
    };
  }, [stopPolling]);

  // Paseo 0.23.0 disposes a caller-scoped client when its RPC returns. The
  // panel keeps one caller subscription alive for as long as it is mounted, so
  // the background job and status/apply calls keep the caller's own identity,
  // permissions and scope; a closed or failed subscription is retried.
  useEffect(() => {
    if (callerSubscription.status !== "live" || readyEvent === null) return;
    if (readyEvent.attempt !== callerState.subscriptionId) return;
    if (handledReadySeq.current === readyEvent.seq) return;
    const observed = callerSubscriptionReady(callerState, readyEvent.attempt);
    if (!observed.confirmed) return;
    handledReadySeq.current = readyEvent.seq;
    const hadReady = lastReadyAttempt.current !== null;
    const firstReadyForAttempt = lastReadyAttempt.current !== readyEvent.attempt;
    lastReadyAttempt.current = readyEvent.attempt;
    if (reconnectTimer.current) {
      clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
    const sessionsFailed = sessions.kind === "error";
    setCallerState(observed.state);
    // A recovered connection, a failed list, or a repeated ready event arriving
    // while a list request is still in flight must reload the list once and
    // discard the superseded result. A ready list makes a repeated event a
    // no-op, and the first event does not duplicate the initial request.
    if ((observed.recovered && firstReadyForAttempt) || sessionsFailed || (hadReady && listRequestInFlight.current)) {
      setRefreshKey((value) => value + 1);
    }
  }, [callerSubscription.status, readyEvent, callerState, sessions.kind]);

  useEffect(() => {
    if (callerSubscription.status !== "error" && callerSubscription.status !== "closed") {
      if (reconnectTimer.current) {
        clearTimeout(reconnectTimer.current);
        reconnectTimer.current = null;
      }
      return;
    }
    if (callerExhausted || reconnectTimer.current) return;
    // One bounded reconnect step per observed failure; no self-feeding loop.
    const attempt = callerState.subscriptionId;
    reconnectTimer.current = setTimeout(() => {
      reconnectTimer.current = null;
      setCallerState((current) => {
        if (current.subscriptionId !== attempt) return current;
        return callerSubscriptionFailure(current).state;
      });
    }, 1_000);
    return () => {
      if (reconnectTimer.current) {
        clearTimeout(reconnectTimer.current);
        reconnectTimer.current = null;
      }
    };
  }, [callerSubscription.status, callerExhausted, callerState.subscriptionId]);

  useEffect(() => {
    let live = true;
    listRequestInFlight.current = true;
    setSessions({ kind: "loading" });
    void loadSessions({ workspaceId }).then(
      (result) => {
        if (!live) return;
        listRequestInFlight.current = false;
        if (result.outcome === "ok") {
          setSessions({ kind: "ready", sessions: result.sessions });
        } else if (result.outcome === "empty") {
          setSessions({ kind: "empty" });
        } else if (result.outcome === "read_failed" || result.outcome === "permission_denied" || result.outcome === "workspace_not_found") {
          setSessions({ kind: "error", reason: result.outcome });
        } else {
          setSessions({ kind: "error", reason: "read_failed" });
        }
        // One session is the only choice there is; several need an explicit pick.
        setSelectedId((current) => {
          if (current && result.sessions.some((session) => session.id === current)) return current;
          return result.sessions.length === 1 ? result.sessions[0]?.id ?? null : null;
        });
      },
      () => {
        if (!live) return;
        listRequestInFlight.current = false;
        setSessions({ kind: "error", reason: "request_failed" });
      },
    );
    return () => {
      live = false;
      listRequestInFlight.current = false;
    };
  }, [loadSessions, workspaceId, lastPromptAt, refreshKey]);

  const styles = useMemo(() => {
    const colors = toolboxColors(theme.colors);
    return {
      // The panel is a native screen: keep Paseo's own page background.
      screen: { flex: 1 },
      content: {
        paddingHorizontal: compact ? 14 : 32,
        paddingTop: compact ? 16 : 24,
        paddingBottom: compact ? 24 : 32,
        gap: compact ? 14 : 20,
      },
      // The artboard is one narrow reading column, not two form columns.
      // The column owns the block rhythm: the groups inside it used to sit flush.
      reading: { width: "100%" as const, maxWidth: compact ? undefined : 660, alignSelf: "center" as const, gap: compact ? 16 : 20 },
      sectionTitle: {
        color: colors.foreground,
        fontSize: TYPE.md,
        lineHeight: 22,
        fontWeight: "600" as const,
      },
      helper: {
        color: colors.foregroundMuted,
        fontSize: TYPE.sm,
        lineHeight: 20,
      },
      group: { gap: 8 },
      options: { gap: 8 },
      scope: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
      footer: { gap: 12, paddingTop: compact ? 12 : 16, borderTopWidth: 1, borderTopColor: colors.border },
      disclosure: { color: colors.foregroundMuted, fontSize: TYPE.xs, lineHeight: 19 },
      button: {
        minHeight: compact ? 48 : 40,
        paddingVertical: 10,
        paddingHorizontal: 18,
        borderRadius: 9,
        backgroundColor: accent.action,
        opacity: running || !selectedId ? 0.55 : 1,
        alignItems: "center" as const,
        justifyContent: "center" as const,
        // Sized by its own text on desktop and right-aligned; full width on phone.
        ...(compact ? { width: "100%" as const } : { alignSelf: "flex-end" as const }),
      },
      buttonText: {
        color: accent.actionText,
        fontSize: 14,
        lineHeight: 21,
        fontWeight: "700" as const,
        textAlign: "center" as const,
      },
      muted: { color: colors.foregroundMuted, fontSize: TYPE.sm, lineHeight: 20 },
      miniLabel: { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 },
      previewOriginal: { color: colors.foreground, fontSize: 14, lineHeight: 21 },
      error: { color: colors.statusDanger, fontSize: 13, lineHeight: 20 },
    };
  }, [theme, compact, running, selectedId, accent.action, accent.actionText]);

  const applyResult = useCallback((result: RegenerateResultPayload, scope?: Scope) => {
    if (result.status === "preview") {
      // A generation only proposes here. Nothing is written until the user
      // presses 应用标题, which is a separate RPC with no model call.
      if (result.preview) {
        // Keep the partial-coverage caveat with the proposal: it is about the
        // conversation this draft was built from, and survives later edits and
        // an invalid-title retry because those do not re-read the session.
        setPhase({
          kind: "preview",
          preview: result.preview,
          draft: result.preview.proposed,
          ...(result.coverage ? { coverage: coverageNote(result.coverage) } : {}),
        });
      } else {
        setPhase({ kind: "error", message: "预览结果不完整，未修改标题；可以重试。" });
      }
      return;
    }
    const title = result.title ?? "";
    const workspace = result.workspaceUpdated;
    const session = result.sessionUpdated;
    if (result.status === "done") {
      setPhase({
        kind: "done",
        title,
        workspace,
        session,
        ...(result.coverage ? { coverage: coverageNote(result.coverage) } : {}),
      });
    } else if (result.status === "partial") {
      const message = partialResultMessage(result, scope);
      setPhase({
        kind: "partial",
        title,
        workspace,
        session,
        message: message + (result.coverage ? ` ${coverageNote(result.coverage)}` : ""),
      });
    } else if (result.status === "busy") {
      setPhase({ kind: "busy" });
    } else if (result.status === "needs_selection") {
      setPhase({ kind: "error", message: MESSAGES[result.reason ?? ""] ?? "请先选择要概括的会话。" });
    } else if (result.status === "skipped") {
      setPhase({ kind: "error", message: MESSAGES[result.reason ?? ""] ?? "本次未写入标题。" });
    } else {
      setPhase({ kind: "error", message: MESSAGES[result.reason ?? ""] ?? "生成失败，请重试。" });
    }
  }, []);

  /** Polls one job until it finishes, disappears or the panel goes away. */
  const watch = useCallback((jobId: string) => {
    stopPolling();
    const token = pollToken.current;
    const current = () => alive.current && pollToken.current === token;
    const deadlineAt = Date.now() + STATUS_POLL_LIMIT_MS;
    const tick = () => {
      pollTimer.current = null;
      void regenerationStatus({ jobId }).then(
        (state) => {
          if (!current()) return;
          if (state.status === "done" && state.result) {
            applyResult(state.result);
            setRefreshKey((value) => value + 1);
            return;
          }
          if (state.status === "unknown") {
            setPhase({ kind: "error", message: "生成任务已丢失、当前账户已无权读取，或目标不在访问范围内；可以重试。" });
            setRefreshKey((value) => value + 1);
            return;
          }
          if (Date.now() >= deadlineAt) {
            setPhase({ kind: "error", message: "生成状态长时间未返回，可以重试。" });
            return;
          }
          pollTimer.current = setTimeout(tick, STATUS_POLL_MS);
        },
        () => {
          if (!current()) return;
          // A transient status read failure is not the job's result; try again
          // until the job deadline.
          if (Date.now() >= deadlineAt) {
            setPhase({ kind: "error", message: "读取生成状态失败，可以重试。" });
            return;
          }
          pollTimer.current = setTimeout(tick, STATUS_POLL_MS);
        },
      );
    };
    tick();
  }, [applyResult, regenerationStatus, stopPolling]);

  /** The explicit second step: writes the shown title, no model call. */
  const apply = () => {
    if (phase.kind !== "preview" || applying) return;
    const { preview, draft } = phase;
    setPhase({ kind: "applying" });
    void applyPreview({
      workspaceId: preview.workspaceId,
      agentId: preview.agentId,
      scope: preview.scope,
      workspaceOriginal: preview.workspaceOriginal,
      sessionOriginal: preview.sessionOriginal,
      title: draft,
    }).then(
      (result) => {
        if (!alive.current) return;
        if (result.status === "preview") {
          setPhase({ kind: "error", message: "应用请求没有返回写入结果，未修改标题。" });
          return;
        }
        if (result.status === "error" && result.reason === "invalid_title") {
          // Keep the user's own draft on screen with an inline error, so it can
          // be fixed in place; nothing was written.
          // Spread the live phase so draft, error and coverage all survive.
          setPhase({ ...phase, draft, error: MESSAGES.invalid_title });
          return;
        }
        applyResult(result, preview.scope);
        if (result.status === "done" || result.status === "partial") setRefreshKey((value) => value + 1);
      },
      () => {
        if (alive.current) setPhase({ kind: "error", message: "应用请求失败，未确认写入结果；请查看标题后重试。" });
      },
    );
  };

  const cancelPreview = () => {
    setPhase({ kind: "idle" });
    setRefreshKey((value) => value + 1);
  };

  const press = () => {
    if (running || applying || !selectedId) return;
    if (!callerReady) {
      setPhase({ kind: "idle" });
      return;
    }
    setPhase({ kind: "running" });
    void startRegeneration({ workspaceId, agentId: selectedId, scope, previewOnly: true }).then(
      (started) => {
        if (!alive.current) return;
        if (started.status === "started" && started.jobId) {
          watch(started.jobId);
          return;
        }
        if (started.status === "busy") {
          setPhase({ kind: "busy" });
          setRefreshKey((value) => value + 1);
          return;
        }
        if (started.reason === "caller_unavailable") {
          // A missing subscription lease consumes the same bounded reconnect
          // budget as a closed/errored subscription.
          setCallerState((current) =>
            current.failures >= CALLER_RECONNECT_LIMIT || current.exhausted
              ? { ...current, exhausted: true }
              : callerSubscriptionFailure(current).state
          );
        }
        setPhase({ kind: "error", message: MESSAGES[started.reason ?? ""] ?? "无法启动生成，请重试。" });
      },
      () => {
        if (alive.current) setPhase({ kind: "error", message: "请求失败，请重试。" });
      },
    );
  };

  // A panel that remounted while its workspace still has a job reattaches
  // instead of showing an idle button the server would answer with `busy`.
  useEffect(() => {
    // A selection, a result and a poll loop all belong to one workspace.
    setSelectedId(null);
    setPhase({ kind: "idle" });
    stopPolling();
    let cancelled = false;
    void regenerationStatus({ workspaceId }).then(
      (state) => {
        if (cancelled || !alive.current) return;
        if (state.status === "running" && state.jobId) {
          setPhase({ kind: "running" });
          watch(state.jobId);
        }
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [regenerationStatus, stopPolling, watch, workspaceId]);

  const readySessions = sessions.kind === "ready" ? sessions.sessions : [];
  const multiple = readySessions.length > 1;
  const selectedScope = SCOPES.find((option) => option.value === scope) ?? SCOPES[0];
  const notice =
    phase.kind === "running"
      ? { tone: accent.mark, title: "正在生成中文标题", body: "正在读取所选会话的可见文本；这一步不会改标题。" }
      : phase.kind === "applying"
        ? { tone: accent.mark, title: "正在应用标题", body: "已按预览内容写入并核对，不会再次调用模型。" }
      : phase.kind === "done"
        ? {
            tone: colors.statusSuccess,
            title: `已更新${writtenTargets(phase.workspace, phase.session)}`,
            body: `新标题为「${phase.title}」。` + (phase.coverage ? ` ${phase.coverage}` : ""),
          }
        : phase.kind === "partial"
          ? { tone: colors.statusWarning, title: `只更新了${writtenTargets(phase.workspace, phase.session)}标题`, body: phase.message }
          : phase.kind === "busy"
            ? { tone: colors.statusWarning, title: "另一个生成正在进行", body: "请稍后重试。" }
            : phase.kind === "error"
              ? { tone: colors.statusDanger, title: "未更新标题", body: phase.message }
              : null;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.reading}>
        <PanelHeader
          title="工作区中文标题"
          entry="入口 · 工作区标题栏按钮"
          colors={colors}
          compact={compact}
          status={
            phase.kind === "running" || phase.kind === "busy" || phase.kind === "applying"
              ? { label: "运行中", tone: accent.mark }
              : phase.kind === "preview"
                ? { label: "预览待应用", tone: colors.statusWarning }
                : phase.kind === "error" || phase.kind === "partial"
                  ? { label: "未完成", tone: colors.statusWarning }
                  : phase.kind === "done"
                    ? { label: "已更新", tone: colors.statusSuccess }
                    : { label: "空闲", tone: colors.foregroundMuted }
          }
        />

        <SurfaceCard
          label="当前工作区标题"
          colors={colors}
          note="只改显示标题，目录、仓库和分支不变"
          value={
            <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: TYPE.reading, lineHeight: 27, fontWeight: "600" }}>
              {currentTitle ?? "（未命名）"}
            </Text>
          }
        />

        <View style={styles.group}>
          <Text style={styles.sectionTitle}>用于概括的会话</Text>
          <Text style={styles.helper}>只读取所选会话的用户和助手可见文本。</Text>
          {sessions.kind === "loading" ? <Text style={styles.muted}>正在读取本工作区的会话…</Text> : null}
          {sessions.kind === "error" ? (
            <Text style={styles.error}>{SESSION_LIST_MESSAGES[sessions.reason] ?? SESSION_LIST_MESSAGES.read_failed}</Text>
          ) : null}
          {sessions.kind === "empty" || (sessions.kind === "ready" && readySessions.length === 0) ? (
            <Text style={styles.muted}>这个工作区还没有可选的普通会话，无法生成可选范围的摘要。</Text>
          ) : null}
          {readySessions.length === 1 && readySessions[0] ? (
            // One eligible session is not a choice: show it as a read-only
            // summary and keep the implicit selection the effect already set.
            <View
              accessibilityLabel={`用于概括的会话：${sessionLabel(readySessions[0])}`}
              style={{ gap: 2, paddingVertical: 9, paddingHorizontal: 12, borderRadius: 9, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}
            >
              <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 15, lineHeight: 22, fontWeight: "600" }}>
                {sessionLabel(readySessions[0])}
              </Text>
              {activityText(readySessions[0].lastActivityAt) ? (
                <Text style={styles.helper}>最近活动 · {activityText(readySessions[0].lastActivityAt)}</Text>
              ) : null}
            </View>
          ) : (
            <View style={styles.options}>
              {readySessions.map((session) => {
                const activity = activityText(session.lastActivityAt);
                return (
                  <OptionCard
                    key={session.id}
                    tone={accent.mark}
                    selected={session.id === selectedId}
                    disabled={running}
                    onPress={() => {
                      setSelectedId(session.id);
                      setPhase({ kind: "idle" });
                    }}
                    label={sessionLabel(session)}
                    hint={activity ? "最近活动 · " + activity : undefined}
                    accessibilityLabel={`选择会话 ${sessionLabel(session)}`}
                    colors={colors}
                    compact={compact}
                  />
                );
              })}
            </View>
          )}
        </View>

        <View style={styles.group}>
          <Text style={styles.sectionTitle}>更新范围</Text>
          <View style={styles.scope}>
            {SCOPES.map((option) => (
              <View key={option.value} style={{ flexGrow: 1, flexShrink: 1, flexBasis: compact ? "100%" : 150, alignItems: "stretch" }}>
                <OptionCard
                  grow
                  tone={accent.mark}
                  selected={option.value === scope}
                  disabled={running}
                  onPress={() => {
                    setScope(option.value);
                    setPhase({ kind: "idle" });
                  }}
                  label={option.label}
                  hint={option.hint}
                  accessibilityLabel={`更新范围：${option.label}`}
                  colors={colors}
                  compact={compact}
                />
              </View>
            ))}
          </View>
          {multiple ? <Text style={styles.helper}>其它会话不参与本次生成或改名。</Text> : null}
        </View>

        <View style={styles.footer}>
          {phase.kind === "preview" ? (
            <View style={{ gap: 10, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 9, backgroundColor: colors.surface1 }}>
              <Text style={styles.sectionTitle}>预览并编辑 · 尚未写入</Text>
              <View style={{ gap: 4 }}>
                <Text style={styles.miniLabel}>拟用新标题（可编辑）</Text>
                <TextInput
                  value={phase.draft}
                  onChangeText={(draft) => setPhase({ ...phase, draft })}
                  accessibilityLabel="拟用新标题"
                  multiline={false}
                  maxLength={phase.preview.maxChars}
                  style={{
                    color: colors.foreground, fontSize: 15, lineHeight: 22,
                    borderWidth: 1, borderColor: colors.border, borderRadius: 7,
                    paddingVertical: 8, paddingHorizontal: 10, backgroundColor: colors.surface2,
                  }}
                />
                <Text style={styles.helper}>最多 {phase.preview.maxChars} 字；须含中文。应用时会用同一规则再校验。</Text>
                {phase.error ? <Text style={styles.error}>{phase.error}</Text> : null}
              </View>
              {/* The mapping mirrors the editable draft below it: original on the
                  left, the value that would be written on the right. */}
              <View style={{ gap: 6 }}>
                {phase.preview.scope !== "session" ? (
                  <MappingRow
                    label="工作区"
                    from={phase.preview.workspaceOriginal ?? "（未命名）"}
                    to={phase.draft.trim() || "（空）"}
                    colors={colors}
                  />
                ) : null}
                {phase.preview.scope !== "workspace" ? (
                  <MappingRow
                    label="会话"
                    from={phase.preview.sessionOriginal ?? "（未命名）"}
                    to={phase.draft.trim() || "（空）"}
                    colors={colors}
                  />
                ) : null}
              </View>
              {phase.coverage ? (
                // The caveat sits next to the apply action it qualifies.
                <Text style={[styles.helper, { color: colors.statusWarning }]}>{phase.coverage}</Text>
              ) : null}
              <View style={{ flexDirection: compact ? "column" : "row", justifyContent: "flex-end", gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="取消预览，不写入标题"
                  onPress={cancelPreview}
                  style={({ pressed }) => ({
                    minHeight: compact ? 44 : 36, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8,
                    borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.surface2 : "transparent",
                    alignItems: "center", justifyContent: "center",
                  })}
                >
                  <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>取消</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`应用标题到${selectedScope.label}`}
                  accessibilityState={{ disabled: !phase.draft.trim() }}
                  disabled={!phase.draft.trim()}
                  onPress={apply}
                  style={[styles.button, { alignSelf: compact ? "stretch" : "flex-end", opacity: phase.draft.trim() ? 1 : 0.55 }]}
                >
                  <Text style={styles.buttonText}>应用标题</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
          {notice ? <Feedback tone={notice.tone} title={notice.title} body={notice.body} colors={colors} /> : null}
          {callerExhausted ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="重新连接当前账户"
              onPress={() => {
                if (reconnectTimer.current) {
                  clearTimeout(reconnectTimer.current);
                  reconnectTimer.current = null;
                }
                setCallerState((current) => retryCallerSubscription(current));
              }}
              style={({ pressed }) => ({
                minHeight: compact ? 44 : 36, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8,
                borderWidth: 1, borderColor: accent.action, backgroundColor: pressed ? colors.surface2 : "transparent",
                alignItems: "center", justifyContent: "center",
              })}
            >
              <Text style={{ color: accent.action, fontSize: 14, fontWeight: "600" }}>重新连接当前账户</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={phase.kind === "preview" ? "重新生成预览" : `生成中文标题预览（${selectedScope.label}）`}
            accessibilityState={{ disabled: running || !selectedId || !callerReady }}
            disabled={running || !selectedId || !callerReady}
            onPress={press}
            style={[styles.button, phase.kind === "preview" ? { alignSelf: compact ? "stretch" : "flex-end", backgroundColor: "transparent", borderWidth: 1, borderColor: accent.action } : null]}
          >
            <Text style={[styles.buttonText, phase.kind === "preview" ? { color: accent.action } : null]}>
              {phase.kind === "applying" ? "正在应用…" : callerExhausted ? "当前账户连接失败，请重新连接" : !callerReady ? "正在连接当前账户…" : running ? "正在生成…" : phase.kind === "preview" ? "重新生成预览" : `生成标题预览（${selectedScope.label}）`}
            </Text>
          </Pressable>
          <Text style={styles.disclosure}>所选会话的可见文本会发送到插件设置中的标题模型。</Text>
        </View>
      </View>
    </ScrollView>
  );
}
