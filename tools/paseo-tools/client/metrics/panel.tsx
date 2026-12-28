import {
  type AgentRef,
  type PluginButtonContentProps,
  type PluginWorkspacePanelProps,
  useSubscription,
  useAgent,
  useAgents,
  useWorkspace,
} from "@getpaseo/plugin/client";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, View, useWindowDimensions } from "react-native";
import { Text } from "../fonts/text";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import {
  averageFirstTokenMs,
  cacheReadingFor,
  missingCacheReason,
  type CacheReading,
  type CacheSample,
  formatCacheRate,
  formatCoverage,
  formatSpeedSampleCount,
  formatSpeedSampleDuration,
  formatDurationMs,
  formatTokenCount,
  formatTokenPair,
  formatTokenSpeed,
  summarizeFreshSamples,
  tokenCount,
  tokensPerSecond,
  weightedTurnSpeed,
} from "../../shared/metrics/metrics";
import { cumulativeAgentLimitError, CUMULATIVE_AGENT_LIMIT } from "../../shared/metrics/cumulative";
import { scopeQueryKey, workspaceSettingsSubscription, type WorkspaceScope } from "../../shared/metrics/scope";
import { cumulativeReadEnabled, useCumulativeUsage } from "./use-cumulative";
import { useCumulativeHub } from "./cumulative-hub-context.tsx";
import {
  publishPanelScope,
  useManualRevision,
  useRecentRevision,
  useSharedRevision,
  useSharedScope,
  useWorkspaceRevision,
} from "./shared-store";
import { useSharedStore } from "./shared-store-context.tsx";
import { useLiveTurn } from "./use-turn";
import { useTurnOutput } from "./use-turn-output";
import { useWorkspaceUsage, type UsageSnapshot } from "./use-usage";
import { createSubscriptionRetry } from "./subscription-retry";
import { PanelHeader, QuietButton, SectionBar as PanelSectionBar, Segment } from "../ui/parts";
import { toolboxColors, TYPE, type ToolboxPalette } from "../ui/toolbox";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];
const dates = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
const monthDayTime = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

/** "11 月 26 日 14:24", the form the panels use for one completed turn. */
function monthDay(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return "—";
  const parts = monthDayTime.formatToParts(timestamp);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("month")} 月 ${part("day")} 日 ${part("hour")}:${part("minute")}`;
}
const statuses = {
  initializing: "初始化", idle: "空闲", running: "运行中", error: "出错", closed: "已关闭",
};
const outcomes = { completed: "完成", failed: "失败", canceled: "取消" };

const count = formatTokenCount;
const duration = formatDurationMs;

/** Both cache headlines reserve the same block so their secondary metrics align. */
const CACHE_HEADLINE_MIN_HEIGHT = 42;

/** The percentage sign is its own type layer in the two cache headlines. */
function cacheRateParts(rate: number | null | undefined): { value: string; unit: string } {
  const text = formatCacheRate(rate);
  return text.endsWith("%") ? { value: text.slice(0, -1), unit: "%" } : { value: text, unit: "" };
}

/**
 * Labels and values share one wrapping four-up grid on desktop and two-up on
 * compact screens, matching the finalized panels. Values never clip: they wrap.
 */
function Metric({ label, value, unit, colors, valueSize = TYPE.reading, basis }: {
  label: string;
  value: string;
  unit?: string;
  colors: Colors;
  valueSize?: number;
  basis: number;
}) {
  return (
    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: basis, minWidth: 0 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>{label}</Text>
      <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 3 }}>
        <Text
          style={{
            color: colors.foreground,
            fontSize: valueSize,
            lineHeight: valueSize + 6,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          {value}
        </Text>
        {unit ? <Text style={{ color: colors.foregroundMuted, fontSize: 13, fontWeight: "500" }}>{unit}</Text> : null}
      </View>
    </View>
  );
}

/** A headline value and its unit on separate type layers, never one long string. */
function Headline({ value, unit, tone, muted }: {
  value: string;
  unit: string;
  tone: string;
  muted: string;
}) {
  const hasValue = value !== "—";
  // Both cache cards use the artboard's single 30 px main reading.
  const metricSize = TYPE.big;
  const lineHeight = Math.round(metricSize * 1.05);
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 4, minHeight: CACHE_HEADLINE_MIN_HEIGHT }}>
      <Text
        style={{
          color: hasValue ? tone : muted,
          fontSize: metricSize,
          fontWeight: "700",
          lineHeight,
          letterSpacing: -0.5,
          fontVariant: ["tabular-nums"],
        }}
      >
        {value}
      </Text>
      {hasValue ? <Text style={{ color: muted, fontSize: TYPE.md, fontWeight: "600" }}>{unit}</Text> : null}
    </View>
  );
}

/** A 6 px meter under each cache headline; width is the rate, never a fake value. */
function CacheMeter({ rate, colors, tone }: { rate: number | null; colors: Colors; tone: string }) {
  const width = rate === null ? 0 : Math.max(0, Math.min(100, rate * 100));
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: "hidden" }}>
      <View style={{ height: "100%", width: `${width}%`, borderRadius: 3, backgroundColor: tone }} />
    </View>
  );
}

/** The section bar used by "输出表现" and "会话"; shared with the other panels. */
function SectionBar({ title, right, colors }: { title: string; right?: ReactNode; colors: Colors }) {
  return <PanelSectionBar title={title} right={right} colors={colors} />;
}

function TurnDetails({ agentRef, kind, workspaceId, cumulativeEnabled, scopeKey, scopeRevision, refreshRevision, compact, colors }: {
  agentRef: AgentRef;
  kind: "codex" | "claude" | null;
  workspaceId: string;
  cumulativeEnabled: boolean;
  scopeKey: string;
  scopeRevision: number;
  refreshRevision: number;
  compact: boolean;
  colors: Colors;
}) {
  const { status, measurement, observingTurn } = useLiveTurn(agentRef, kind === "claude");
  const codexTurn = useTurnOutput(
    agentRef,
    workspaceId,
    cumulativeEnabled,
    scopeKey,
    scopeRevision,
    refreshRevision,
    measurement?.turnId ?? null,
  );
  const lastText = measurement ? "最近完整观测的轮次 · " + outcomes[measurement.outcome] : null;
  const statusText = status === "unavailable" ? "实时事件连接不可用，收起后可重新打开。"
    : status === "connecting" ? "正在连接实时事件…"
    : observingTurn ? "正在观测当前轮次。"
    : lastText ? null : "打开详情后开始观测，下一次完整轮次结束后显示。";
  const data = codexTurn.data;
  const codexOutput = data?.outputTokens ?? null;
  const codexElapsed = data?.elapsedMs ?? null;
  const codexFirstToken = data?.firstTokenMs ?? null;
  const hasCodexTurn = cumulativeEnabled && (codexElapsed !== null || codexFirstToken !== null);
  const codexRate = tokensPerSecond(codexOutput, codexElapsed);
  const reason = data?.reason;
  const source = data?.source ?? kind;
  const native = source === "claude" ? "Claude" : "Codex";
  const basis = compact ? 132 : 120;
  const helper = { color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 };

  return (
    <View style={{ gap: 10 }}>
      <Text style={{ color: colors.foreground, fontSize: 14, lineHeight: 21, fontWeight: "600" }}>Paseo 实时观测</Text>
      {statusText && <Text style={helper}>{statusText}</Text>}
      {lastText && <Text style={helper}>{lastText}</Text>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 8 }}>
        <Metric label="Paseo 首个可见文本" value={duration(measurement?.firstVisibleMs)} colors={colors} basis={basis} />
        <Metric label="Paseo 整轮耗时" value={duration(measurement?.elapsedMs)} colors={colors} basis={basis} />
        <Metric
          label="本轮输出速率"
          value={formatTokenSpeed(measurement?.outputPerSecond, "full")}
          colors={colors}
          basis={basis}
        />
        {kind === "claude" && (
          <Metric
            label="Claude 上报首 Token"
            value={duration(measurement?.providerFirstTokenMs)}
            colors={colors}
            basis={basis}
          />
        )}
      </View>
      <Text style={helper}>
        首个可见文本取轮开始到首条非空白助手文本，不算工具或推理事件，也不是服务商 TTFT。整轮耗时含工具与等待；本轮输出速率仅在 Claude Code（含以 Claude 为底的自定义 provider）提供计数时显示；Claude 上报首 Token 取自 SDK 结果的 TTFT（0.1 秒精度），只在实时观测中可得，会话记录不保存。
      </Text>
      {codexTurn.isLoading && <Text style={helper}>正在读取最近 {native} 完成轮…</Text>}
      {hasCodexTurn && (
        <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 9 }}>
          <Text style={{ color: colors.foreground, fontSize: 14, lineHeight: 21, fontWeight: "600" }}>最近 {native} 完成轮</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 8 }}>
            <Metric label="整轮输出速率" value={formatTokenSpeed(codexRate, "full")} colors={colors} basis={basis} />
            {source !== "claude" && (
              <Metric
                label="Codex 首个模型 Token"
                value={duration(codexFirstToken)}
                colors={colors}
                basis={basis}
              />
            )}
            <Metric label="轮次边界耗时" value={duration(codexElapsed)} colors={colors} basis={basis} />
            <Metric
              label={source === "claude" ? "本轮输出 Token" : "累计输出差"}
              value={codexOutput === null ? "—" : count(codexOutput)}
              colors={colors}
              basis={basis}
            />
          </View>
          <Text style={helper}>
            {source === "claude"
              ? "取自 Claude 会话记录：从用户提问到 end_turn 回复的最后一条记录，输出为本轮各请求 output_tokens 之和，含工具与等待，不与实时观测混合。Claude 不记录首 Token。"
              : "首 Token 由 Codex 上报。耗时使用同一轮的原生边界，含工具与等待，不与实时观测混合。"}
          </Text>
          {codexOutput === null && <Text style={helper}>该轮缺少有效输出计数，速率留空。</Text>}
        </View>
      )}
      {!hasCodexTurn && !codexTurn.isLoading && reason === "missing-samples" && cumulativeEnabled && (
        <Text style={helper}>最近 {native} 完成轮缺少完整边界，输出与耗时留空。</Text>
      )}
      {cumulativeEnabled && !codexTurn.isLoading && (codexTurn.isError || reason === "read-failed") && (
        <Text style={helper}>最近 {native} 完成轮读取失败，留空。</Text>
      )}
    </View>
  );
}

function AgentRow({ agentRef, workspaceId, cumulativeEnabled, scopeKey, scopeRevision, refreshRevision, open, toggle, snapshot, cacheSample, stale, source, compact, first, colors }: {
  agentRef: AgentRef;
  workspaceId: string;
  cumulativeEnabled: boolean;
  scopeKey: string;
  scopeRevision: number;
  refreshRevision: number;
  open: boolean;
  toggle: () => void;
  snapshot: UsageSnapshot | undefined;
  /** The row's latest cache sample: Codex from reported usage, Claude from its transcript. */
  cacheSample: CacheSample | null;
  /** This row's sample came from an earlier pass and must be labelled old. */
  stale: boolean;
  /** "rollout" = a closed Codex session's newest last_token_usage. */
  source: CacheReading["source"];
  compact: boolean;
  /** The first row of the shared list draws no top divider. */
  first: boolean;
  colors: ToolboxPalette;
}) {
  const { id } = agentRef;
  const agent = useAgent(agentRef, ({ title, provider, model, status, updatedAt }) => ({
    title, provider, model, status, updatedAt,
  }));
  if (!agent) return null;
  const sample = cacheSample;
  const usage = snapshot?.usage;
  const updated = Date.parse(agent.updatedAt);
  const basis = compact ? 130 : 118;

  return (
    <View style={{ borderTopWidth: first ? 0 : 1, borderTopColor: colors.border }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={toggle}
        style={{ paddingVertical: 9, paddingHorizontal: 12, gap: 3 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 15, lineHeight: 22, fontWeight: "600" }}>
            {agent.title || "会话 " + id.slice(0, 8)}
          </Text>
          {/* The chip is always present: a missing sample reads 缓存 — rather
              than disappearing, and an old reading says so in the same place. */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 }}>
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: stale
                  ? colors.statusWarning
                  : sample
                    ? colors.sessionDot
                    : colors.border,
              }}
            />
            <Text style={{ color: sample ? colors.foreground : colors.foregroundMuted, fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
              缓存 {sample ? formatCacheRate(sample.cached / sample.input) : "—"}
            </Text>
            {stale ? <Text style={{ color: colors.statusWarning, fontSize: 11, fontWeight: "600" }}>旧读数</Text> : null}
            {!stale && source === "rollout" ? <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>记录</Text> : null}
          </View>
          <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{open ? "收起" : "详情"}</Text>
          <View
            style={{
              width: 6,
              height: 6,
              marginTop: open ? 2 : -2,
              borderRightWidth: 1,
              borderBottomWidth: 1,
              borderColor: colors.foregroundMuted,
              transform: [{ rotate: open ? "225deg" : "45deg" }],
            }}
          />
        </View>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
          {[agent.provider, agent.model, statuses[agent.status]].filter(Boolean).join(" · ")}
        </Text>
      </Pressable>
      {open && (
        <View style={{ padding: 12, borderTopWidth: 1, borderTopColor: colors.border, gap: 10 }}>
          {stale || snapshot?.state === "gone" ? (
            <Text style={{ color: snapshot?.state === "gone" ? colors.foregroundMuted : colors.statusWarning, fontSize: 12, lineHeight: 18 }}>
              {snapshot?.state === "gone"
                ? "本轮已无法读到这个会话：可能已离开当前工作区或归档；未沿用旧读数。"
                : "本轮没有新的成功读数，以下为上次成功读数，未计入本轮覆盖。"}
            </Text>
          ) : null}
          {!stale && snapshot?.state !== "gone" && !sample ? (
            // A readable session with no sample says why, using its own state;
            // an active and a closed session fail for different reasons.
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              {missingCacheReason(agent.status)}
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 8, rowGap: 8 }}>
            <Metric label="上报输入 Token" value={count(tokenCount(usage?.inputTokens))} colors={colors} basis={basis} />
            <Metric label="上报缓存读取" value={count(tokenCount(usage?.cachedInputTokens))} colors={colors} basis={basis} />
            <Metric label="上报输出 Token" value={count(tokenCount(usage?.outputTokens))} colors={colors} basis={basis} />
            <Metric
              label="上下文已用 / 上限"
              value={count(tokenCount(usage?.contextWindowUsedTokens)) + " / " + count(tokenCount(usage?.contextWindowMaxTokens))}
              colors={colors}
              basis={basis}
            />
          </View>
          <Text selectable style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
            会话 ID {id} · 最近更新 {Number.isFinite(updated) ? dates.format(updated) : "—"}
          </Text>
          <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 9, gap: 8 }}>
            <TurnDetails
              agentRef={agentRef}
              kind={snapshot?.kind ?? null}
              workspaceId={workspaceId}
              cumulativeEnabled={cumulativeEnabled}
              scopeKey={scopeKey}
              scopeRevision={scopeRevision}
              refreshRevision={refreshRevision}
              compact={compact}
              colors={colors}
            />
          </View>
        </View>
      )}
    </View>
  );
}

type WorkspaceMetricsProps = Pick<PluginWorkspacePanelProps, "workspaceId" | "host" | "layout" | "theme">;

function WorkspaceMetrics({ workspaceId, host, layout, theme, sheet = false }: WorkspaceMetricsProps & { sheet?: boolean }) {
  const compact = sheet || layout.compact;
  const workspaceTitle = useWorkspace(workspaceId, (workspace) => workspace.title);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [outputMode, setOutputMode] = useState<"recent" | "cumulative">("recent");
  const refs = useAgents({
    hosts: [host.id],
    where: (agent) => agent.workspaceId === workspaceId && !agent.background,
    orderBy: ["createdAt", "desc"],
  });
  const queryClient = useQueryClient();
  // The panel's own settings stream is what its turn details and gating follow.
  const shared = useSharedStore();
  const sharedScope = useSharedScope(shared);
  const [localScope, setScope] = useState<WorkspaceScope | null>(null);
  const scope: WorkspaceScope | null = localScope ?? sharedScope;
  // The cumulative read always uses the shared scope, the same one the
  // composer pill uses. An event from this panel's own stream is handed to the
  // runtime below, so the shared scope is this panel's event rather than a
  // failed placeholder; there is no separate local fallback to keep in sync.
  const cumulativeScope: WorkspaceScope | null = sharedScope;
  const [scopeRevision, setScopeRevision] = useState(0);
  // The manual refresh belongs to the shared store, so it bumps the one key the
  // composer pill also observes instead of only this panel's query.
  const settingsRevision = useSharedRevision(shared);
  const refreshRevision = useWorkspaceRevision(shared, workspaceId);
  const recentRevision = useRecentRevision(shared, workspaceId);
  const manualRevision = useManualRevision(shared, workspaceId);
  const query = useWorkspaceUsage(host.id, workspaceId, refs, recentRevision);
  useEffect(() => shared.claimSurface(workspaceId), [shared, workspaceId]);
  // A rejected or closed subscription is never replayed by the host, so each
  // close opens a new one on the same backoff schedule as the composer pill.
  const [scopeAttempt, setScopeAttempt] = useState(0);
  const [scopeRetry] = useState(() => createSubscriptionRetry({
    schedule(callback, delayMs) {
      const timer = setTimeout(callback, delayMs);
      return { cancel: () => clearTimeout(timer) };
    },
    // A new attempt changes the subscription input, which makes the hook re-subscribe.
    retry: () => setScopeAttempt((attempt) => attempt + 1),
  }));
  const scopeSubscription = useSubscription(workspaceSettingsSubscription, { attempt: scopeAttempt }, (event) => {
    scopeRetry.opened();
    setScope(event);
    // While the shared scope is pending or its stream closed, hand this event
    // to the runtime as well. The runtime then has a scope even when its own
    // subscription never delivers, and the composer pill keys on the same one.
    publishPanelScope(shared, event);
    // Every settings event starts a fresh read. The per-agent turn keys carry
    // the local revision, so they are dropped. The cumulative key belongs to
    // the shared revision the runtime bumps on the same event, so the pill and
    // this panel move to the new key together — one query, one request.
    setScopeRevision((revision) => revision + 1);
    queryClient.removeQueries({ queryKey: ["workspace-metrics-turn"] });
  });
  useEffect(() => {
    if (scopeSubscription.status === "error" || scopeSubscription.status === "closed") scopeRetry.closed();
  }, [scopeRetry, scopeSubscription.status]);
  useEffect(() => () => scopeRetry.dispose(), [scopeRetry]);
  // Derived from the effective values, so a remount and a settings change that
  // leaves the same values map to the same query — and to the composer pill's.
  const scopeKey = scopeQueryKey(cumulativeScope);
  const cumulativeEnabled = cumulativeReadEnabled(cumulativeScope, workspaceId);
  const hub = useCumulativeHub();
  const cumulative = useCumulativeUsage(
    host.id,
    workspaceId,
    refs,
    cumulativeEnabled,
    scopeKey,
    settingsRevision,
    refreshRevision,
    hub,
    shared.refreshIntent(workspaceId, refreshRevision),
  );
  // Paseo's reported Claude usage has no cache-write count, so Claude
  // sessions take their newest request from the transcript instead. A manual
  // refresh moves the query key, so the last successful pass is remembered
  // under one exact host + workspace + scope/settings + member set: pending and
  // a transient failure keep showing it (marked old), while closing the read,
  // changing the allowed scope or the member set drops it immediately.
  const claudeKey = JSON.stringify([
    host.id,
    workspaceId,
    cumulativeEnabled ? scopeKey : null,
    settingsRevision,
    refs.map(({ id }) => id),
  ]);
  const claudeMemory = useRef<{ key: string; samples: Map<string, CacheSample> } | null>(null);
  if (!cumulativeEnabled || claudeMemory.current?.key !== claudeKey) claudeMemory.current = null;
  // A background refetch failure can leave the previous data in place, so
  // `data` alone is not proof of a fresh pass: an errored query is not fresh.
  const claudeFresh =
    cumulativeEnabled && !cumulative.isPending && !cumulative.isError && !!cumulative.data && !cumulative.data.error;
  const claudeLatest = useMemo(() => {
    const map = new Map<string, CacheSample>();
    if (!claudeFresh || !cumulative.data) return map;
    for (const entry of cumulative.data.latestSamples ?? []) {
      if (entry.input > 0 && entry.cached <= entry.input) map.set(entry.agentId, { input: entry.input, cached: entry.cached });
    }
    return map;
  }, [claudeFresh, cumulative.data]);
  // A successful pass replaces the memory even when it read no Claude sample:
  // the newest success is the authority, never an older, larger map.
  if (claudeFresh) claudeMemory.current = { key: claudeKey, samples: claudeLatest };
  // Only a successful current pass counts as fresh; a remembered sample is old.
  const claudeKept = !claudeFresh && cumulativeEnabled ? claudeMemory.current?.samples : undefined;
  const claudeStale = Boolean(claudeKept);
  // One reading per visible session. A stale snapshot keeps its last sample for
  // that row only, and never counts as this pass's coverage.
  // Per-row samples: live reported usage first, then this exact session's
  // newest rollout/transcript request. The cumulative rate is never used.
  const readingFor = (id: string): CacheReading =>
    cacheReadingFor(
      query.data?.get(id),
      claudeLatest.get(id) ?? claudeKept?.get(id) ?? null,
      claudeStale,
    );
  const readings = refs.map(({ id }) => readingFor(id));
  const claudeAgents = refs.filter(({ id }) => query.data?.get(id)?.kind === "claude").length;
  const totals = summarizeFreshSamples(readings);
  const staleCount = readings.filter((reading) => reading.stale).length;
  const missingCount = readings.filter((reading) => reading.sample === null && !reading.stale).length;
  // One wording for both the header pill and the card figure: a complete pass
  // says 覆盖, anything short (missing, stale or still loading) says 部分读到.
  const coverageText = (covered: number, total: number, complete: boolean) =>
    `${complete ? "覆盖" : "部分读到"} ${covered} / ${total}`;
  const colors = toolboxColors(theme.colors);
  const palette = colors;
  const { fontScale } = useWindowDimensions();
  // Both halves stay side by side at the standard 360 phone width; only a
  // genuinely narrow panel or a large system font stacks them.
  const [cacheWidth, setCacheWidth] = useState(0);
  const cacheStacked = cacheWidth > 0 && cacheWidth - (12 * 2 + 1) < 260 * fontScale;
  const overLimit = refs.length > CUMULATIVE_AGENT_LIMIT;
  const recentPending = refs.length > 0 && !overLimit && query.isPending;
  const recentPartial = !recentPending && refs.length > 0 && totals.covered < refs.length;
  const scopePending = scope === null && scopeSubscription.status === "connecting";
  const scopeRequestFailed = scope === null &&
    (scopeSubscription.status === "error" || scopeSubscription.status === "closed");
  const scopeBlocked = scopeRequestFailed
    ? "累计范围读取失败，未读取。"
    : scope?.error
      ? "累计设置错误：" + scope.error + "，未读取。"
      : scope && !scope.enabled
        ? "累计统计已关闭。可在插件设置中开启。"
        : "累计未启用：本机允许列表不含此工作区，未读取。";
  const overLimitError = overLimit
    ? cumulativeAgentLimitError(refs.map(({ id }) => id))
    : null;
  const cumulativePending = cumulativeEnabled && refs.length > 0 && !overLimitError && cumulative.isPending;
  const cumulativeError = overLimitError
    ?? (cumulativeEnabled && cumulative.error ? "RPC 读取失败" : cumulative.data?.error ?? null);
  const hasCumulative = cumulativeEnabled && Boolean(cumulative.data) && !cumulativeError;
  const refreshing = query.isFetching || (cumulativeEnabled && cumulative.isFetching);
  const recentTurn = cumulative.data?.recentTurn ?? null;
  const turns = cumulative.data?.turns ?? null;
  const recentSpeed = recentTurn ? tokensPerSecond(recentTurn.outputTokens, recentTurn.elapsedMs) : null;
  const cumulativeSpeed = turns ? weightedTurnSpeed(turns) : null;
  const cumulativeFirstToken = turns ? averageFirstTokenMs(turns) : null;
  const blockedNote = scopePending
    ? "正在读取本机累计范围…"
    : !cumulativeEnabled
      ? scopeBlocked
      : cumulativeError
        ? "读取失败：" + cumulativeError + "，未按 0 计入"
        : null;
  const detail = (text: string) => hasCumulative && !cumulativePending ? text : "—";
  const cumulativeRate = hasCumulative && !cumulativePending ? cumulative.data?.rate ?? null : null;
  const cumulativeReady = cumulativeRate !== null;
  const recentRate = recentPending ? null : totals.rate;
  const cumulativeParts = cacheRateParts(cumulativeRate);
  const recentParts = cacheRateParts(recentRate);
  const cumulativeStatusNote = cumulativePending
    ? "正在读取当前 provider 会话用量…"
    : blockedNote
      ?? (refs.length === 0
        ? "当前工作区暂无可见会话"
        : hasCumulative
          ? "尚无有效的当前 provider 会话快照，未按 0 计入"
          : "当前 provider 会话数据尚未返回");
  const recentStatusNote = overLimitError
    ? overLimitError + "，最近样本同步停读。"
    : recentPending
      ? "正在读取最近缓存样本…"
      : refs.length === 0
        ? "当前工作区暂无可见会话"
        : totals.covered === 0
          ? "尚无有效最近缓存样本"
          : "取当前工作区内各可用会话的最近一次用量。";
  const recentCount = (value: number) =>
    !recentPending && totals.covered > 0 ? formatTokenCount(value) : "—";
  // Secondary speed figures drop the unit entirely when there is no reading.
  const speedText = (value: number | null) => value === null ? "—" : formatTokenSpeed(value);
  const splitSpeed = (value: number | null) => {
    const [number, ...unit] = detail(speedText(value)).split(" ");
    return { value: number, unit: unit.join(" ") };
  };
  const recentSpeedParts = splitSpeed(recentSpeed);
  const cumulativeSpeedParts = splitSpeed(cumulativeSpeed);
  const outputBlockedNote = scopePending
    ? "正在读取累计范围…"
    : !cumulativeEnabled
      ? scopeRequestFailed
        ? "累计范围读取失败"
        : scope?.error
          ? "累计设置错误"
          : scope && !scope.enabled
            ? "累计已关闭"
            : "累计未覆盖本工作区"
      : cumulativeError
        ? "累计读取失败：" + cumulativeError
        : null;
  const recentCompletedNote = hasCumulative && !cumulativePending && recentTurn
    ? "完成于 " + monthDay(recentTurn.completedAt)
    : outputBlockedNote
      ?? (refs.length === 0
        ? "当前工作区暂无可见会话"
        : cumulativePending
          ? "正在读取完成轮…"
          : "尚无可信完成轮");
  const cumulativeOutputNote = outputBlockedNote
    ?? (refs.length === 0
      ? "当前工作区暂无可见会话"
      : cumulativePending
        ? "正在读取累计用量…"
        : "按整轮耗时加权，包含工具与等待。");

  const refresh = () => {
    // Only this workspace's shared revision moves, so the pill and the panel
    // for this workspace refetch once while other workspaces keep their data.
    shared.bumpWorkspace(workspaceId, true);
    shared.bumpRecent(workspaceId);
    shared.bumpManual(workspaceId);
  };

  const styles = useMemo(() => {
    const helper = { color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 };
    return {
      helper,
      small: { color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 },
    };
  }, [colors, compact]);

  /** A labelled figure inside a card: label above, 20 px value below. */
  const Figure = ({ label, value, muted }: { label: string; value: string; muted: string }) => (
    // Content height only: this figure is a direct child of the card column,
    // so a percentage flexBasis would resolve against the column main axis as
    // a height and leave the tall blank seen before the 口径 footnote on a
    // phone. The 46% width constraint belongs to PairFigure, which is in a row.
    <View style={{ flexGrow: 0, flexShrink: 1, minWidth: 0, gap: 2 }}>
      <Text style={{ color: muted, fontSize: 12, lineHeight: 18 }}>{label}</Text>
      <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 20, lineHeight: 26, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
        {value}
      </Text>
    </View>
  );

  /**
   * The two cache counts share one decimal unit chosen by the larger value.
   * `formatTokenPair` keeps the exact integers, so a compact "精确值" toggle can
   * reveal them in place: the row itself is a Pressable, keyboard-activatable,
   * and the exact counts wrap as a separate line instead of shrinking the pair.
   */
  const PairFigure = ({ label, pair, hidden, muted }: {
    label: string;
    pair: ReturnType<typeof formatTokenPair>;
    hidden: boolean;
    muted: string;
  }) => {
    const [exact, setExact] = useState(false);
    const left = hidden ? null : pair.left;
    const right = hidden ? null : pair.right;
    const canToggle = Boolean(left?.exact && right?.exact);
    const exactPair = left?.exact && right?.exact ? `${left.exact} / ${right.exact}` : null;
    return (
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: "46%", minWidth: 0, gap: 2 }}>
        <Text style={{ color: muted, fontSize: 12, lineHeight: 18 }}>{label}</Text>
        <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 4 }}>
          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 20, lineHeight: 26, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
            {left?.text ?? "—"}
          </Text>
          {left?.unit && !hidden ? <Text style={{ color: muted, fontSize: 12, lineHeight: 18 }}>{left.unit}</Text> : null}
          <Text style={{ color: muted, fontSize: 16, lineHeight: 26 }}>/</Text>
          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 20, lineHeight: 26, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
            {right?.text ?? "—"}
          </Text>
          {right?.unit && !hidden ? <Text style={{ color: muted, fontSize: 12, lineHeight: 18 }}>{right.unit}</Text> : null}
        </View>
        {canToggle ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: exact }}
            accessibilityLabel={exact ? "隐藏精确值" : "显示精确值"}
            onPress={() => setExact((value) => !value)}
            hitSlop={6}
            style={{ alignSelf: "flex-start", marginTop: 1 }}
          >
            <Text style={{ color: muted, fontSize: 12, lineHeight: 18, textDecorationLine: "underline" }}>
              {exact ? "隐藏精确值" : "精确值"}
            </Text>
          </Pressable>
        ) : null}
        {exact && exactPair ? (
          <Text selectable style={{ color: colors.foreground, fontSize: 13, lineHeight: 19, fontVariant: ["tabular-nums"] }}>
            {exactPair}
          </Text>
        ) : (left?.belowPrecision || right?.belowPrecision) && !hidden ? (
          <Text style={{ color: muted, fontSize: 12, lineHeight: 18 }}>
            有真实但很小的计数，未显示为 0，点「精确值」查看原数。
          </Text>
        ) : null}
      </View>
    );
  };

  /** Both cache summaries share a frame, with a different plate for each half. */
  const CacheHalf = ({ background, stacked, children }: {
    background: string;
    stacked: boolean;
    children: ReactNode;
  }) => (
    <View
      style={{
        flexGrow: 1, flexShrink: 1, flexBasis: stacked ? undefined : 0, minWidth: 0,
        gap: 6, padding: 12, backgroundColor: background,
      }}
    >
      {children}
    </View>
  );
  const cumulativeLabel = { color: palette.usageCumulativeLabel };
  const recentLabel = { color: palette.usageRecentLabel };
  const cumulativeCard = (
    <CacheHalf background={palette.usageCumulativePlate} stacked={cacheStacked}>
      <Text style={[{ fontSize: 12, lineHeight: 18 }, cumulativeLabel]}>
        <Text style={{ color: palette.usageTone, fontWeight: "700" }}>■ </Text>当前 provider 会话用量
      </Text>
      {cumulativeReady ? (
        <Headline value={cumulativeParts.value} unit={cumulativeParts.unit} tone={colors.foreground} muted={cumulativeLabel.color} />
      ) : (
        <Text numberOfLines={2} style={[styles.helper, cumulativeLabel, { minHeight: CACHE_HEADLINE_MIN_HEIGHT }]}>{cumulativeStatusNote}</Text>
      )}
      {cumulativeReady ? <CacheMeter rate={cumulativeRate} colors={colors} tone={palette.usageTone} /> : null}
      {hasCumulative ? (
        // 2 + 1: the two token counts share a row, coverage takes its own, so a
        // seven- or eight-digit count is never shrunk to fit beside a third.
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <PairFigure
              label="缓存读取 / 总输入"
              pair={formatTokenPair(cumulative.data?.cachedInputTokens ?? null, cumulative.data?.inputTokens ?? null)}
              hidden={!hasCumulative || cumulativePending || !cumulative.data?.covered}
              muted={cumulativeLabel.color}
            />
          </View>
          <Figure label="会话覆盖" value={formatCoverage(cumulative.data?.covered ?? null, cumulative.data?.eligible ?? null)} muted={cumulativeLabel.color} />
        </View>
      ) : null}
      {hasCumulative && ((cumulative.data?.missing ?? 0) > 0 || (cumulative.data?.unavailable ?? 0) > 0) && (
        <Text style={[styles.small, cumulativeLabel]}>
          {(cumulative.data?.missing ?? 0) > 0 ? `${cumulative.data?.missing} 个会话缺少累计快照，未按 0 计入。` : ""}
          {(cumulative.data?.unavailable ?? 0) > 0 ? `${cumulative.data?.missing ? " " : ""}${cumulative.data?.unavailable} 个请求无法确认为本工作区会话，已排除。` : ""}
        </Text>
      )}
      {cumulativeReady ? <Text style={[styles.small, cumulativeLabel]}>口径 · 当前 provider 的 Codex 累计快照 + Claude 会话记录；切换 provider 前的段不计入</Text> : null}
    </CacheHalf>
  );

  const recentCard = (
    <CacheHalf background={palette.usageRecentPlate} stacked={cacheStacked}>
      <Text style={[{ fontSize: 12, lineHeight: 18 }, recentLabel]}>
        <Text style={{ color: palette.usageToneSoft, fontWeight: "700" }}>■ </Text>最近样本缓存 · 每会话最后一次
      </Text>
      {recentRate !== null ? (
        <Headline value={recentParts.value} unit={recentParts.unit} tone={colors.foreground} muted={recentLabel.color} />
      ) : (
        <Text numberOfLines={2} style={[styles.helper, recentLabel, { minHeight: CACHE_HEADLINE_MIN_HEIGHT }]}>{recentStatusNote}</Text>
      )}
      {recentRate !== null ? <CacheMeter rate={recentRate} colors={colors} tone={palette.usageToneSoft} /> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <PairFigure
          label="缓存读取 / 总输入"
          pair={formatTokenPair(totals.cached, totals.input)}
          hidden={recentPending || totals.covered === 0}
          muted={recentLabel.color}
        />
      </View>
      <Figure
        label="会话覆盖"
        muted={recentLabel.color}
        value={
          refs.length === 0
            ? "—"
            : recentPending
              ? "读取中…"
              : coverageText(totals.covered, refs.length, !recentPartial && staleCount === 0)
        }
      />
      {!recentPending && staleCount > 0 && (
        <Text style={[styles.small, recentLabel]}>{staleCount} 个会话本轮读取失败，显示上一轮旧读数，未计入本轮覆盖。</Text>
      )}
      {!recentPending && missingCount > 0 && (
        <Text style={[styles.small, recentLabel]}>{missingCount} 个会话本轮没有可用样本，未按 0 计入；已离开或归档的会话不沿用旧读数。</Text>
      )}
      {!recentPending && claudeAgents > 0 && !cumulativeEnabled && (
        <Text style={[styles.small, recentLabel]}>Claude 会话的最近样本取自会话记录，需开启累计统计后读取。</Text>
      )}
      <Text style={[styles.small, recentLabel]}>口径 · 各会话最近一次用量</Text>
    </CacheHalf>
  );

  /** 2x2 output figures, shared by both modes so the grid never jumps. */
  const OutputGrid = ({ cells }: { cells: ReadonlyArray<{ label: string; value: string; unit?: string }> }) => (
    // One panel, four columns wide and 2x2 compact: the dividers sit inside the
    // panel instead of around four separate cards.
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 9,
        backgroundColor: colors.surface1,
        overflow: "hidden",
      }}
    >
      {cells.map((cell, index) => (
        <View
          key={cell.label}
          style={{
            flexGrow: 1,
            flexShrink: 1,
            flexBasis: compact ? "50%" : "25%",
            minWidth: 0,
            gap: 2,
            paddingVertical: 10,
            paddingHorizontal: 12,
            ...(compact
              ? {
                  borderLeftWidth: index % 2 === 1 ? 1 : 0,
                  borderTopWidth: index >= 2 ? 1 : 0,
                }
              : { borderLeftWidth: index === 0 ? 0 : 1 }),
            borderColor: colors.border,
          }}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{cell.label}</Text>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 3 }}>
            <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 20, lineHeight: 26, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
              {cell.value}
            </Text>
            {cell.unit ? <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{cell.unit}</Text> : null}
          </View>
        </View>
      ))}
    </View>
  );

  // The artboard spells the unit out; the shared formatter's "t/s" is only for
  // the tight composer pill.
  const rateUnit = (value: number | null) => (value === null ? "" : "Token/s");
  const recentCells = [
    { label: "首 Token", value: detail(formatDurationMs(recentTurn?.firstTokenMs ?? null)), unit: "" },
    { label: "整轮耗时", value: detail(formatDurationMs(recentTurn?.elapsedMs ?? null)), unit: "" },
    { label: "输出 Token", value: detail(formatTokenCount(recentTurn?.outputTokens ?? null)), unit: "" },
    { label: "输出速率", value: recentSpeedParts.value, unit: rateUnit(recentSpeed) },
  ];
  const cumulativeCells = [
    { label: "平均首 Token", value: detail(formatDurationMs(cumulativeFirstToken)), unit: "" },
    { label: "当前 provider 整轮耗时（仅速率样本）", value: detail(formatSpeedSampleDuration(turns?.elapsedMs ?? null, turns?.speedSamples ?? null)), unit: "" },
    { label: "当前 provider 输出 Token（仅速率样本）", value: detail(formatSpeedSampleCount(turns?.outputTokens ?? null, turns?.speedSamples ?? null)), unit: "" },
    { label: "加权输出速率", value: cumulativeSpeedParts.value, unit: rateUnit(cumulativeSpeed) },
  ];
  const recentNote = cumulativeEnabled && hasCumulative && recentTurn && recentSpeed === null
    ? "该轮缺少有效输出计数或正向耗时，速率留空。"
    : recentCompletedNote;
  const cumulativeNote = outputBlockedNote
    ?? (refs.length === 0
      ? "当前工作区暂无可见会话"
      : cumulativePending
        ? "正在读取累计用量…"
        : "完成轮 " + detail(formatTokenCount(turns?.completed ?? null))
          + " · 速率样本 " + detail(formatTokenCount(turns?.speedSamples ?? null))
          + " · 首 Token 样本 " + detail(formatTokenCount(turns?.firstTokenSamples ?? null))
          + " · 口径：当前 provider 段内按整轮耗时加权，含工具与等待；切换 provider 前的段不计入。");

  // Coverage is "fresh samples / visible sessions"; loading, an empty pass and
  // partial or stale coverage each get their own label.
  const recentPill = (() => {
    if (refs.length === 0) return { label: "暂无会话", tone: colors.foregroundMuted };
    if (overLimit) return { label: "会话超限", tone: colors.statusDanger };
    if (recentPending || (cumulativeEnabled && cumulativePending)) return { label: "读取中", tone: colors.statusWarning };
    if (totals.covered === 0) return { label: "0 份有效样本", tone: colors.statusDanger };
    // Only a complete pass says 覆盖; anything short says 部分读到 n/m.
    const complete = !recentPartial && staleCount === 0;
    // A full pass reads blue in the host pill; a partial one keeps the warning
    // orange. Loading, failure and no-sample states above stay semantic.
    return {
      label: coverageText(totals.covered, refs.length, complete),
      tone: complete ? palette.coverageFull : palette.coveragePartial,
    };
  })();

  const content = (
    <>
      <PanelHeader
        title={sheet ? undefined : "工作区用量"}
        entry={workspaceTitle ? workspaceTitle + " · 当前工作区" : "当前工作区"}
        colors={colors}
        compact={compact}
        wrap={compact}
        status={
          // The pill reports the recent pass over visible sessions. A full pass
          // is blue and a partial one orange, never a false "all covered": a
          // danger state (no samples) keeps its red, and a cumulative failure
          // can only downgrade a complete pass to partial, never upgrade.
          recentPill.tone === colors.statusDanger
            ? { label: recentPill.label, tone: colors.statusDanger }
            : cumulativeError || (cumulativeEnabled && cumulative.data?.error)
              ? {
                  // A failed cumulative half is never a blue full-success pill:
                  // the same recent coverage reads in the partial orange, while
                  // the cumulative card names the failure.
                  label: recentPill.label,
                  tone: palette.coveragePartial,
                  plate: palette.coveragePartialPlate,
                  text: palette.coveragePartialText,
                }
              : recentPill.tone === palette.coverageFull
                ? { label: recentPill.label, tone: palette.coverageFull, plate: palette.coverageFullPlate, text: palette.coverageFullText }
                : recentPill.tone === palette.coveragePartial
                  ? { label: recentPill.label, tone: palette.coveragePartial, plate: palette.coveragePartialPlate, text: palette.coveragePartialText }
                  : { label: recentPill.label, tone: recentPill.tone }
        }
        actions={
          refs.length > 0 ? (
            <QuietButton label="刷新" accessibilityLabel="刷新用量" disabled={refreshing} busy={refreshing} onPress={refresh} colors={colors} />
          ) : null
        }
      />
      <View
        onLayout={(event) => setCacheWidth(Math.max(0, event.nativeEvent.layout.width))}
        style={{
          flexDirection: cacheStacked ? "column" : "row",
          alignItems: "stretch",
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: 9,
          backgroundColor: colors.surface1,
          overflow: "hidden",
        }}
      >
        {cumulativeCard}
        <View style={cacheStacked ? { height: 1, backgroundColor: colors.border } : { width: 1, backgroundColor: colors.border }} />
        {recentCard}
      </View>
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <Text style={{ flexShrink: 1, color: colors.foreground, fontSize: TYPE.md, lineHeight: 22, fontWeight: "600" }}>输出表现</Text>
          <Segment
            options={[
              { id: "recent", label: "最近完成轮" },
              { id: "cumulative", label: "当前 provider 整轮" },
            ]}
            value={outputMode}
            onChange={(id) => setOutputMode(id as "recent" | "cumulative")}
            colors={colors}
            disabled={(id) => id === "cumulative" && !cumulativeEnabled}
          />
        </View>
        <OutputGrid cells={outputMode === "recent" ? recentCells : cumulativeCells} />
        <Text style={styles.small}>{outputMode === "recent" ? recentNote : cumulativeNote}</Text>
      </View>
      <View style={{ gap: 8 }}>
        <SectionBar
          title="会话"
          colors={colors}
          right={<Text style={styles.helper}>{refs.length > 0 ? refs.length + " 个可见会话" : ""}</Text>}
        />
        {refs.length === 0 && <Text style={styles.helper}>当前工作区暂无可见会话。</Text>}
        <View
          style={{
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 9,
            backgroundColor: colors.surface1,
            overflow: "hidden",
          }}
        >
          {refs.map((agentRef, index) => (
            <AgentRow
              key={agentRef.key}
              first={index === 0}
              agentRef={agentRef}
              workspaceId={workspaceId}
              cumulativeEnabled={cumulativeEnabled && !overLimit}
              scopeKey={scopeKey}
              scopeRevision={scopeRevision}
              refreshRevision={manualRevision}
              open={selectedId === agentRef.id}
              toggle={() => setSelectedId((current) => current === agentRef.id ? null : agentRef.id)}
              snapshot={query.data?.get(agentRef.id)}
              cacheSample={readingFor(agentRef.id).sample}
              stale={readingFor(agentRef.id).stale}
              source={readingFor(agentRef.id).source}
              compact={compact}
              colors={colors}
            />
          ))}
        </View>
      </View>
    </>
  );

  // Paseo hands a plugin popover a raw bounded canvas with no host scroll
  // (PluginPopoverSurface scrollable=false), so the sheet body owns the one
  // scroller: the SDK ScrollView, which takes the sheet drag gestures. It
  // shrinks inside the host height cap. The 12 DP inset stays on the top and
  // sides, and the content keeps 52 DP of tail room: at the sheet height cap
  // the last session otherwise ends inside the bottom edge even at full
  // scroll, so the extra space lets it lift clear of the screen edge.
  if (sheet) {
    return (
      <ScrollView
        style={{ width: "100%", flexGrow: 0, flexShrink: 1, minHeight: 0 }}
        contentContainerStyle={{ gap: 14, paddingTop: 12, paddingHorizontal: 12, paddingBottom: 52 }}
      >
        {content}
      </ScrollView>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingHorizontal: compact ? 14 : 32, paddingTop: compact ? 16 : 24, paddingBottom: compact ? 24 : 32, gap: compact ? 14 : 20 }}
    >
      {content}
    </ScrollView>
  );
}

export function MetricsPanel(props: PluginWorkspacePanelProps) {
  return <WorkspaceMetrics key={JSON.stringify([props.host.id, props.workspaceId])} {...props} />;
}

export function MetricsSheet(props: PluginButtonContentProps) {
  return <WorkspaceMetrics key={JSON.stringify([props.host.id, props.workspaceId])} {...props} sheet />;
}
