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
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  averageFirstTokenMs,
  type CacheSample,
  formatCacheRate,
  formatDurationMs,
  formatTokenCount,
  formatTokenPair,
  formatTokenSpeed,
  summarizeLatestSamples,
  tokenCount,
  tokensPerSecond,
  weightedTurnSpeed,
} from "../../shared/metrics/metrics";
import { scopeQueryKey, workspaceSettingsSubscription, type WorkspaceScope } from "../../shared/metrics/scope";
import { cumulativeReadEnabled, useCumulativeUsage } from "./use-cumulative";
import { useCumulativeHub } from "./cumulative-hub-context.tsx";
import {
  publishPanelScope,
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
import { toolboxColors, TYPE, withAlpha } from "../ui/toolbox";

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
function Headline({ value, unit, tone, colors }: {
  value: string;
  unit: string;
  tone: string;
  colors: Colors;
}) {
  const hasValue = value !== "—";
  // Both cache cards use the artboard's single 30 px main reading.
  const metricSize = TYPE.big;
  const lineHeight = Math.round(metricSize * 1.05);
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 4, minHeight: CACHE_HEADLINE_MIN_HEIGHT }}>
      <Text
        style={{
          color: hasValue ? tone : colors.foregroundMuted,
          fontSize: metricSize,
          fontWeight: "700",
          lineHeight,
          letterSpacing: -0.5,
          fontVariant: ["tabular-nums"],
        }}
      >
        {value}
      </Text>
      {hasValue ? <Text style={{ color: colors.foregroundMuted, fontSize: TYPE.md, fontWeight: "600" }}>{unit}</Text> : null}
    </View>
  );
}

/** One neutral card for every figure: theme border, theme surface. */
function Card({ compact, children, colors, basis }: {
  compact: boolean;
  children: ReactNode;
  colors: Colors;
  /** Fixed width fraction for side-by-side cards; omitted to fill the row. */
  basis?: number;
}) {
  return (
    <View
      style={{
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: compact ? "100%" : basis ?? 0,
        minWidth: 0,
        alignSelf: "stretch",
        gap: 6,
        padding: 14,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      }}
    >
      {children}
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

function AgentRow({ agentRef, workspaceId, cumulativeEnabled, scopeKey, scopeRevision, refreshRevision, open, toggle, snapshot, cacheSample, compact, colors }: {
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
  compact: boolean;
  colors: Colors;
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
    <View style={{ borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, borderRadius: 9 }}>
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
          {sample ? (
            <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5, backgroundColor: colors.surface2 }}>
              <Text style={{ color: colors.accent, fontSize: 13, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
                缓存 {formatCacheRate(sample.cached / sample.input)}
              </Text>
            </View>
          ) : null}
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
  const query = useWorkspaceUsage(host.id, workspaceId, refs);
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
  // sessions take their newest request from the transcript instead.
  const claudeLatest = useMemo(() => {
    const map = new Map<string, CacheSample>();
    if (!cumulativeEnabled || cumulative.isPending || !cumulative.data || cumulative.data.error) return map;
    for (const entry of cumulative.data.latestSamples ?? []) {
      if (entry.input > 0 && entry.cached <= entry.input) map.set(entry.agentId, { input: entry.input, cached: entry.cached });
    }
    return map;
  }, [cumulativeEnabled, cumulative.isPending, cumulative.data]);
  const sampleFor = (id: string): CacheSample | null =>
    query.data?.get(id)?.cacheSample ?? claudeLatest.get(id) ?? null;
  const samples = refs.map(({ id }) => sampleFor(id));
  const claudeAgents = refs.filter(({ id }) => query.data?.get(id)?.kind === "claude").length;
  const totals = summarizeLatestSamples(samples);
  const colors = toolboxColors(theme.colors);
  const palette = colors;
  const recentPending = refs.length > 0 && query.isPending;
  const recentUnavailable = refs.length - (query.data?.size ?? 0);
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
  const cumulativePending = cumulativeEnabled && refs.length > 0 && cumulative.isPending;
  const cumulativeError = cumulativeEnabled && cumulative.error ? "RPC 读取失败" : cumulative.data?.error ?? null;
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
    ? "正在读取累计缓存率…"
    : blockedNote
      ?? (refs.length === 0
        ? "当前工作区暂无可见会话"
        : hasCumulative
          ? "尚无有效累计缓存快照，未按 0 计入"
          : "累计数据尚未返回");
  const recentStatusNote = recentPending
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
        ? "累计读取失败"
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
    void query.refetch();
  };

  const styles = useMemo(() => {
    const helper = { color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 };
    return {
      helper,
      small: { color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 },
      grid: {
        flexDirection: compact ? ("column" as const) : ("row" as const),
        alignItems: "stretch" as const,
        gap: compact ? 8 : 12,
      },
      numbers: { flexDirection: "row" as const, flexWrap: "wrap" as const, columnGap: 8, rowGap: 8 },
    };
  }, [colors, compact]);

  /** A labelled figure inside a card: label above, 20 px value below. */
  const Figure = ({ label, value }: { label: string; value: string }) => (
    // Content height, not a stretched column cell: the old basis 140 + grow
    // left ~100 DP of blank under the two cache cards. 46% keeps two columns
    // for a 9-digit grouped count and still wraps at very narrow widths.
    <View style={{ flexGrow: 0, flexShrink: 1, flexBasis: "46%", minWidth: 0, gap: 2 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{label}</Text>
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
  const PairFigure = ({ label, pair, hidden }: {
    label: string;
    pair: ReturnType<typeof formatTokenPair>;
    hidden: boolean;
  }) => {
    const [exact, setExact] = useState(false);
    const left = hidden ? null : pair.left;
    const right = hidden ? null : pair.right;
    const canToggle = Boolean(left?.exact && right?.exact);
    const exactPair = left?.exact && right?.exact ? `${left.exact} / ${right.exact}` : null;
    return (
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: "46%", minWidth: 0, gap: 2 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{label}</Text>
        <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 4 }}>
          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 20, lineHeight: 26, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
            {left?.text ?? "—"}
          </Text>
          {left?.unit && !hidden ? <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{left.unit}</Text> : null}
          <Text style={{ color: colors.foregroundMuted, fontSize: 16, lineHeight: 26 }}>/</Text>
          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 20, lineHeight: 26, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
            {right?.text ?? "—"}
          </Text>
          {right?.unit && !hidden ? <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{right.unit}</Text> : null}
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
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, textDecorationLine: "underline" }}>
              {exact ? "隐藏精确值" : "精确值"}
            </Text>
          </Pressable>
        ) : null}
        {exact && exactPair ? (
          <Text selectable style={{ color: colors.foreground, fontSize: 13, lineHeight: 19, fontVariant: ["tabular-nums"] }}>
            {exactPair}
          </Text>
        ) : (left?.belowPrecision || right?.belowPrecision) && !hidden ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
            有真实但很小的计数，未显示为 0，点「精确值」查看原数。
          </Text>
        ) : null}
      </View>
    );
  };

  const cumulativeCard = (
    <Card compact={compact} colors={colors}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>累计缓存</Text>
      {cumulativeReady ? (
        <Headline value={cumulativeParts.value} unit={cumulativeParts.unit} tone={colors.foreground} colors={colors} />
      ) : (
        <Text numberOfLines={2} style={[styles.helper, { minHeight: CACHE_HEADLINE_MIN_HEIGHT }]}>{cumulativeStatusNote}</Text>
      )}
      {cumulativeReady ? <CacheMeter rate={cumulativeRate} colors={colors} tone={palette.chart1} /> : null}
      {hasCumulative ? (
        // 2 + 1: the two token counts share a row, coverage takes its own, so a
        // seven- or eight-digit count is never shrunk to fit beside a third.
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <PairFigure
              label="缓存读取 / 总输入"
              pair={formatTokenPair(cumulative.data?.cachedInputTokens ?? null, cumulative.data?.inputTokens ?? null)}
              hidden={!hasCumulative || cumulativePending}
            />
          </View>
          <Figure label="会话覆盖" value={"覆盖 " + cumulative.data?.covered + " / " + cumulative.data?.eligible} />
        </View>
      ) : null}
      {hasCumulative && ((cumulative.data?.missing ?? 0) > 0 || (cumulative.data?.unavailable ?? 0) > 0) && (
        <Text style={styles.small}>
          {(cumulative.data?.missing ?? 0) > 0 ? `${cumulative.data?.missing} 个会话缺少累计快照，未按 0 计入。` : ""}
          {(cumulative.data?.unavailable ?? 0) > 0 ? `${cumulative.data?.missing ? " " : ""}${cumulative.data?.unavailable} 个请求无法确认为本工作区会话，已排除。` : ""}
        </Text>
      )}
      {cumulativeReady ? <Text style={styles.small}>口径 · Codex 累计快照 + Claude 会话记录</Text> : null}
    </Card>
  );

  const recentCard = (
    <Card compact={compact} colors={colors}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>最近样本缓存</Text>
      {recentRate !== null ? (
        <Headline value={recentParts.value} unit={recentParts.unit} tone={colors.foreground} colors={colors} />
      ) : (
        <Text numberOfLines={2} style={[styles.helper, { minHeight: CACHE_HEADLINE_MIN_HEIGHT }]}>{recentStatusNote}</Text>
      )}
      {recentRate !== null ? <CacheMeter rate={recentRate} colors={colors} tone={palette.chart2} /> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <PairFigure
          label="缓存读取 / 总输入"
          pair={formatTokenPair(totals.cached, totals.input)}
          hidden={recentPending || totals.covered === 0}
        />
      </View>
      <Figure
        label="会话覆盖"
        value={refs.length === 0 ? "—" : recentPending ? "读取中…" : "覆盖 " + totals.covered + " / " + refs.length}
      />
      {!recentPending && recentUnavailable > 0 && (
        <Text style={styles.small}>{recentUnavailable} 个会话当前无法读取最近用量快照。</Text>
      )}
      {!recentPending && claudeAgents > 0 && !cumulativeEnabled && (
        <Text style={styles.small}>Claude 会话的最近样本取自会话记录，需开启累计统计后读取。</Text>
      )}
      <Text style={styles.small}>口径 · 各会话最近一次用量</Text>
    </Card>
  );

  /** 2x2 output figures, shared by both modes so the grid never jumps. */
  const OutputGrid = ({ cells }: { cells: ReadonlyArray<{ label: string; value: string; unit?: string }> }) => (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {cells.map((cell) => (
        <View
          key={cell.label}
          style={{
            flexGrow: 1,
            flexShrink: 1,
            flexBasis: compact ? "46%" : "46%",
            minWidth: 0,
            gap: 2,
            paddingVertical: 10,
            paddingHorizontal: 12,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 9,
            backgroundColor: colors.surface1,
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
    { label: "累计整轮耗时", value: detail(formatDurationMs(turns?.elapsedMs ?? null)), unit: "" },
    { label: "累计输出 Token", value: detail(formatTokenCount(turns?.outputTokens ?? null)), unit: "" },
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
          + " · 口径：按整轮耗时加权，含工具与等待。");

  const content = (
    <>
      <PanelHeader
        title="工作区用量"
        entry={workspaceTitle ? workspaceTitle + " · 当前工作区" : "当前工作区"}
        colors={colors}
        compact={compact}
        status={
          cumulativeError || (cumulativeEnabled && cumulative.data?.error)
            ? { label: "读取失败", tone: colors.statusDanger }
            : !cumulativeEnabled
              ? { label: "累计关闭", tone: colors.foregroundMuted }
              : refreshing || cumulativePending || recentPending
                ? { label: "读取中", tone: colors.statusWarning }
                : { label: "最新", tone: colors.statusSuccess }
        }
        actions={
          refs.length > 0 ? (
            <QuietButton label={refreshing ? "正在读取…" : "刷新"} disabled={refreshing} onPress={refresh} colors={colors} tone={palette.chart1} />
          ) : null
        }
      />
      <View style={styles.grid}>
        {cumulativeCard}
        {recentCard}
      </View>
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <Text style={{ flexShrink: 1, color: colors.foreground, fontSize: TYPE.md, lineHeight: 22, fontWeight: "600" }}>输出表现</Text>
          <Segment
            options={[
              { id: "recent", label: "最近完成轮" },
              { id: "cumulative", label: "累计整轮" },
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
        <View style={{ gap: 6 }}>
          {refs.map((agentRef) => (
            <AgentRow
              key={agentRef.key}
              agentRef={agentRef}
              workspaceId={workspaceId}
              cumulativeEnabled={cumulativeEnabled}
              scopeKey={scopeKey}
              scopeRevision={scopeRevision}
              refreshRevision={refreshRevision}
              open={selectedId === agentRef.id}
              toggle={() => setSelectedId((current) => current === agentRef.id ? null : agentRef.id)}
              snapshot={query.data?.get(agentRef.id)}
              cacheSample={sampleFor(agentRef.id)}
              compact={compact}
              colors={colors}
            />
          ))}
        </View>
      </View>
    </>
  );

  // Paseo's sheet already scrolls the content. A nested ScrollView can hide lower sections.
  if (sheet) return <View style={{ gap: 14 }}>{content}</View>;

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
