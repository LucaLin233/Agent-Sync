import {
  type PluginPopoverProps,
  type PluginSidebarItemProps,
  useHosts,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState, Pressable, View, useWindowDimensions } from "react-native";
import { Text } from "../fonts/text";
import { hostResourcesRpc, type HostResources } from "../../shared/monitor/contract.ts";
import {
  buildSeries,
  drawnPoints,
  percentOfLimit,
  seriesLatest,
  seriesPeak,
  type SeriesRun,
} from "../../shared/monitor/history.ts";
import {
  chooseFooterPlan,
  FOOTER_HEIGHT,
  FOOTER_LABEL_FALLBACK,
  FOOTER_TOUCH_TRACK_HEIGHT,
  FOOTER_TRACK_HEIGHT,
  POPOVER_PADDING,
} from "../../shared/monitor/layout.ts";
import { DEFAULT_SETTINGS, monitorSettings } from "../../shared/monitor/settings.ts";
import { bytesText, diskChartTitle, diskCurveBasis, loadText, percentText, rateText, shortRate, timeText, uptimeText } from "./format.ts";
import { PanelHeader, QuietButton, SectionBar, Feedback } from "../ui/parts";
import { TYPE, toolboxColors, type ToolboxPalette } from "../ui/toolbox";

type Colors = PluginPopoverProps["theme"]["colors"];
type Status = "loading" | "live" | "stale" | "failed";

const hostStatusLabels: Record<string, string> = {
  idle: "未连接",
  connecting: "连接中",
  online: "已连接",
  offline: "离线",
  error: "连接异常",
};

/**
 * Fixed full scale for both summary tracks: 1 Gbps = 1,000,000,000 bit/s / 8
 * = 125,000,000 B/s. At or above it a track is full; unknown stays empty.
 */
const NETWORK_LINK_LIMIT_BYTES_PER_SECOND = 125_000_000;

/**
 * The aggregate disk trend is written on the 30 s disk pass. 45 s tolerates one
 * late pass and still cuts the line across a missed one instead of bridging it.
 */
const DISK_SAMPLE_GAP_MS = 45_000;

/**
 * One shared reading per daemon: the footer and the popover both poll, but the
 * daemon serves the same cached sample, so they never double-sample. Polling
 * runs only while a surface is mounted and the app is in the foreground.
 */
function useSample(hostId: string, intervalMs: number) {
  const sample = useRpc(hostResourcesRpc);
  const [state, setState] = useState<{ hostId: string; value: HostResources } | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [failing, setFailing] = useState(false);
  const [tick, setTick] = useState(0);
  const [awake, setAwake] = useState(AppState.currentState === "active");
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const subscription = AppState.addEventListener("change", (next) => setAwake(next === "active"));
    setAwake(AppState.currentState === "active");
    return () => {
      mounted.current = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (!awake) return;
    let cancelled = false;
    let reportedFailure = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const run = async () => {
      try {
        const value = await sample({});
        if (cancelled || !mounted.current) return;
        reportedFailure = false;
        const age = Date.now() - Date.parse(value.sampledAt);
        // Same three-interval tolerance the daemon uses to drop a stale payload.
        const old = Number.isFinite(age) && age > intervalMs * 3;
        setState({ hostId, value });
        setStatus(old ? "stale" : "live");
        setFailing(old);
      } catch (error) {
        if (cancelled || !mounted.current) return;
        // One line per failure streak, never per poll: enough to tell a schema
        // rejection from a transport drop without leaking payloads or hosts.
        if (!reportedFailure) {
          reportedFailure = true;
          console.warn("[daemon-monitor] host-resources.sample failed:", error instanceof Error ? error.name : "unknown");
        }
        setFailing(true);
        setStatus("failed");
      } finally {
        if (!cancelled) timer = setTimeout(run, intervalMs);
      }
    };

    void run();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [awake, hostId, sample, tick, intervalMs]);

  const value = state?.hostId === hostId ? state.value : null;
  return {
    value,
    status: value ? status : status === "live" ? "loading" : status,
    failing,
    refresh: () => {
      setStatus("loading");
      setTick((count) => count + 1);
    },
  };
}

/** A disconnected host keeps its last reading only as an explicitly old sample. */
function effectiveStatus(status: Status, value: HostResources | null, connection: string): Status {
  if (status === "failed" && value) return "stale";
  if (status === "live" && (connection === "offline" || connection === "error" || connection === "idle")) {
    return value ? "stale" : "failed";
  }
  return status;
}

/**
 * Track spans the free width of its column; the fill stays a true percentage.
 * In a labeled row the track owns a second line, so it must keep its 4 DP
 * height and take the full column width instead of growing vertically.
 */
function Meter({ percent, tone, colors, width, block }: { percent: number | null; tone: string; colors: Colors; width: number; block?: boolean }) {
  const fill = percent === null ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        ...(block
          ? { width: "100%", flexGrow: 0, flexShrink: 0, alignSelf: "stretch" }
          : { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: Math.min(width, 14) }),
        height: 5,
        borderRadius: 3,
        backgroundColor: colors.border,
        overflow: "hidden",
      }}
    >
      <View style={{ width: `${fill}%`, height: "100%", borderRadius: 3, backgroundColor: tone }} />
    </View>
  );
}

interface ReadingProps {
  icon: string;
  /** Visible name (CPU / 内存 / 硬盘); dropped first when the row is narrow. */
  label: string;
  percent: number | null | undefined;
  tone: string;
  showLabels: boolean;
  /** The short track sits on its own line under name + number. */
  trackBelow: boolean;
  showIcon: boolean;
  /** Drawn meter length in DP; 0 hides the meter. */
  meterWidth: number;
  /** Equal column width in DP; null before the first measurement (flex share). */
  columnWidth: number | null;
  stacked: boolean;
  iconSize: number;
  iconGap: number;
  padX: number;
  colors: Colors;
  onTextWidth: (width: number) => void;
}

/**
 * Icon, then a non-shrinking number slot, then the meter eating the rest. The
 * number never shrinks or ellipsizes; only the meter gives up width.
 */
function Reading({ icon, label, percent, tone, showLabels, showIcon, meterWidth, columnWidth, stacked, trackBelow, iconSize, iconGap, padX, colors, onTextWidth }: Omit<ReadingProps, "onLabelWidth">) {
  const name = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: iconGap, minWidth: 0 }}>
      {showIcon ? <Icon name={icon} size={iconSize} color={tone} /> : null}
      {showLabels ? (
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16, fontWeight: "600", flexShrink: 0 }}>
          {label}
        </Text>
      ) : null}
      <Text
        numberOfLines={1}
        onLayout={(event) => onTextWidth(event.nativeEvent.layout.width)}
        style={{ color: colors.foreground, fontSize: 13, lineHeight: 17, fontWeight: "700", fontVariant: ["tabular-nums"], flexShrink: 0 }}
      >
        {percentText(percent)}
      </Text>
    </View>
  );

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        ...(columnWidth === null
          ? { flexGrow: 1, flexShrink: 1, flexBasis: 0 }
          : { width: columnWidth, flexGrow: 0, flexShrink: 0 }),
        minWidth: 0,
        flexDirection: trackBelow || stacked ? "column" : "row",
        alignItems: stacked ? "center" : "stretch",
        justifyContent: stacked ? "center" : "flex-start",
        gap: trackBelow ? 5 : iconGap,
        paddingHorizontal: padX,
      }}
    >
      {name}
      {meterWidth > 0 ? <Meter percent={percent ?? null} tone={tone} colors={colors} width={meterWidth} block={trackBelow} /> : null}
    </View>
  );
}

/** A HH:MM:SS clock barely fits a 48 DP track; shorter tracks keep HH:MM. */
function clockText(iso: string, trackWidth: number): string {
  const full = timeText(iso);
  if (trackWidth >= 60 || full.length <= 5) return full;
  return full.slice(0, 5);
}

export function HostMonitorItem({ theme, host, layout, openPopover }: PluginSidebarItemProps) {
  const colors = toolboxColors(theme.colors);
  const hosts = useHosts();
  const connection = hosts.find((entry) => entry.serverId === host.id)?.status ?? "offline";
  const settings = useSettings(monitorSettings);
  const intervalMs = settings.status === "ready" ? settings.values.intervalMs : DEFAULT_SETTINGS.intervalMs;
  const networkEnabled = settings.status === "ready" ? settings.values.showNetworkInFooter : DEFAULT_SETTINGS.showNetworkInFooter;
  const { value, status } = useSample(host.id, intervalMs);
  const shown = effectiveStatus(status, value, connection);
  const cpu = percentText(value?.cpuPercent);
  const memory = percentText(value?.memoryPercent);
  const disk = percentText(value?.diskTotal?.percent ?? value?.disk?.percent);
  const diskStale = value?.diskStale === true;
  const anomaly = diskStale ? "硬盘读数陈旧" : shown === "stale" ? "旧样本" : shown === "failed" ? "读取失败" : null;
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState<number | null>(null);
  const [textWidths, setTextWidths] = useState<(number | null)[]>([null, null, null]);
  const [labelWidths, setLabelWidths] = useState<(number | null)[]>([null, null, null]);
  // A real 0 B/s is a measurement, not a missing sample: only null disables it.
  const networkAvailable = Boolean(
    value?.network && (value.network.rxBytesPerSecond !== null || value.network.txBytesPerSecond !== null),
  );

  // Before the first measurement, reserve for the widest plausible label at the
  // user's own font scale so the tier choice is not optimistic.
  const fallbackText = Math.ceil(40 * fontScale);
  const plan = chooseFooterPlan({
    width,
    textWidths: textWidths.map((value) => value ?? fallbackText),
    labelWidths: labelWidths.map((value) => value ?? FOOTER_LABEL_FALLBACK),
    // The plan decides from the measured percentages plus a font-scaled rate
    // budget: if the fourth group would squeeze a percentage out of one line it
    // is not drawn at all, and its space returns to the three columns.
    networkAvailable,
    showNetworkSetting: networkEnabled,
    compact: layout.compact,
    fontScale,
  });

  const recordTextWidth = (index: number, measured: number) => {
    setTextWidths((previous) => {
      if (Math.abs((previous[index] ?? -1) - measured) < 0.5) return previous;
      const next = previous.slice();
      next[index] = measured;
      return next;
    });
  };

  const recordLabelWidth = (index: number, measured: number) => {
    setLabelWidths((previous) => {
      if (Math.abs((previous[index] ?? -1) - measured) < 0.5) return previous;
      const next = previous.slice();
      next[index] = measured;
      return next;
    });
  };

  const readings = [
    { icon: "Cpu", label: "CPU", percent: value?.cpuPercent, tone: colors.seriesCpu },
    { icon: "MemoryStick", label: "内存", percent: value?.memoryPercent, tone: colors.seriesMemory },
    { icon: "HardDrive", label: "硬盘", percent: value?.diskTotal?.percent ?? value?.disk?.percent, tone: colors.seriesDisk },
  ] as const;

  const rateLabel = networkAvailable
    ? `，下行 ${rateText(value?.network?.rxBytesPerSecond)}，上行 ${rateText(value?.network?.txBytesPerSecond)}`
    : "";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`宿主机资源：CPU ${cpu}，内存 ${memory}，硬盘 ${disk}${rateLabel}，${hostStatusLabels[connection] ?? connection}${anomaly ? `，${anomaly}` : ""}`}
      accessibilityHint="打开宿主机资源详情"
      onPress={() => openPopover(Popover)}
      onLayout={(event) => {
        const next = Math.max(0, event.nativeEvent.layout.width);
        setWidth((previous) => (previous !== null && Math.abs(previous - next) < 0.5 ? previous : next));
      }}
      style={({ pressed }) => ({
        // A minimum, not a fixed height: a large font scale grows the row instead
        // of clipping the name/number line. Touch keeps its 44 DP target.
        minHeight: plan.trackBelow
          ? layout.compact ? FOOTER_TOUCH_TRACK_HEIGHT : FOOTER_TRACK_HEIGHT
          : FOOTER_HEIGHT,
        paddingVertical: plan.trackBelow ? (layout.compact ? 6 : 5) : 0,
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 8,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: pressed ? colors.hostTone : colors.border,
        backgroundColor: pressed ? colors.surface2 : colors.surface1,
        overflow: "hidden",
      })}
    >
      {/* Natural-width names measured off-screen: a hidden in-flow node can
          report 0 width, which used to silently drop the labels. */}
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ position: "absolute", left: -1000, top: 0, flexDirection: "row", gap: 8, opacity: 0 }}
      >
        {readings.map((reading, index) => (
          <Text
            key={reading.label}
            numberOfLines={1}
            onLayout={(event) => recordLabelWidth(index, event.nativeEvent.layout.width)}
            style={{ fontSize: 12, lineHeight: 16, fontWeight: "600" }}
          >
            {reading.label}
          </Text>
        ))}
      </View>
      {plan.mode === "content" ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", flex: 1, gap: 4, paddingHorizontal: 4 }}>
          {[cpu, memory, disk].map((label, index) => (
            <Text
              key={index}
              numberOfLines={1}
              onLayout={(event) => recordTextWidth(index, event.nativeEvent.layout.width)}
              style={{ color: colors.foreground, fontSize: 13, lineHeight: 17, fontWeight: "700", fontVariant: ["tabular-nums"], flexShrink: 0 }}
            >
              {label}
            </Text>
          ))}
        </View>
      ) : (
        <>
          {readings.map((reading, index) => (
            <Reading
              key={reading.label}
              icon={reading.icon}
              label={reading.label}
              percent={reading.percent}
              tone={reading.tone}
              showLabels={plan.showLabels && !plan.stacked}
              trackBelow={plan.trackBelow && !plan.stacked}
              showIcon={plan.showIcons}
              meterWidth={plan.meterWidth}
              columnWidth={plan.measured ? plan.columnWidth : null}
              stacked={plan.stacked}
              iconSize={plan.iconSize}
              iconGap={plan.iconGap}
              padX={plan.columnPadX}
              colors={colors}
              onTextWidth={(measured) => recordTextWidth(index, measured)}
            />
          ))}
        </>
      )}
      {plan.showTail ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            width: plan.tailWidth,
            flexShrink: 0,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "flex-end",
            paddingLeft: 8,
            borderLeftWidth: 1,
            borderLeftColor: colors.border,
            overflow: "hidden",
          }}
        >
          {plan.tail === "network" ? (
            <View
              style={{
                flexDirection: plan.tailStacked ? "column" : "row",
                alignItems: plan.tailStacked ? "flex-end" : "center",
                justifyContent: "flex-end",
                gap: plan.tailStacked ? 1 : 6,
              }}
            >
              <Text
                numberOfLines={1}
                style={{ color: colors.foregroundMuted, fontSize: 9, fontVariant: ["tabular-nums"], flexShrink: 0 }}
              >
                ↓{shortRate(value?.network?.rxBytesPerSecond)}
              </Text>
              <Text
                numberOfLines={1}
                style={{ color: colors.foregroundMuted, fontSize: 9, fontVariant: ["tabular-nums"], flexShrink: 0 }}
              >
                ↑{shortRate(value?.network?.txBytesPerSecond)}
              </Text>
            </View>
          ) : (
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 10, fontVariant: ["tabular-nums"] }}>
              {value ? clockText(value.sampledAt, plan.tailWidth) : "—"}
            </Text>
          )}
        </View>
      ) : null}
      {anomaly ? (
        <View
          style={{
            position: "absolute",
            top: 4,
            right: plan.tailWidth + 4,
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: shown === "failed" ? colors.statusDanger : colors.statusWarning,
          }}
        />
      ) : null}
    </Pressable>
  );
}

/** A compact field line inside a disclosure; label above, value below. */
const CHART_BUCKETS = 60;

function bucketize(runs: readonly SeriesRun[], buckets: number): (number | null)[] {
  const out: (number | null)[] = Array.from({ length: buckets }, () => null);
  for (const run of runs) {
    for (const point of run) {
      const index = Math.max(0, Math.min(buckets - 1, Math.floor(point.x * buckets)));
      out[index] = point.v;
    }
  }
  return out;
}

/**
 * React Native has no canvas; thin bars over the same 3-minute window are the
 * cross-platform primitive here. Missing buckets stay blank, so null values and
 * idle gaps read as holes rather than a flattened line.
 */
function Chart({ runs, max, colors, second, height = 44, tone, title, legend, stats, showAxis = true }: {
  runs: readonly SeriesRun[];
  max: number;
  colors: Colors;
  second?: { runs: readonly SeriesRun[]; color: string };
  height?: number;
  tone?: string;
  /** Metric name so each of the four stacked tracks is labelled. */
  title?: string;
  /** Text legend: colour swatch + word, e.g. 下行 / 上行. */
  legend?: readonly { label: string; color: string }[];
  /** Real numbers under the title: latest and three-minute peak, or rates. */
  stats?: readonly string[];
  /** One shared time axis is drawn once under the group, not per chart. */
  showAxis?: boolean;
}) {
  const [width, setWidth] = useState(0);
  const primary = useMemo(() => bucketize(runs, CHART_BUCKETS), [runs]);
  const secondary = useMemo(() => second ? bucketize(second.runs, CHART_BUCKETS) : null, [second]);
  const peak = Math.max(1, max);
  const points = drawnPoints(runs) + (second ? drawnPoints(second.runs) : 0);
  const barWidth = width > 0 ? Math.max(1, width / CHART_BUCKETS - 1) : 2;

  return (
    <View style={{ gap: 4 }}>
      {title || legend || stats ? (
        <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          {title ? <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 19, fontWeight: "600" }}>{title}</Text> : <View />}
          {stats ? (
            <View style={{ flexDirection: "row", alignItems: "baseline", columnGap: 10, rowGap: 2, flexWrap: "wrap", flexShrink: 1 }}>
              {stats.map((entry) => (
                <Text key={entry} style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, fontVariant: ["tabular-nums"] }}>{entry}</Text>
              ))}
            </View>
          ) : null}
          {legend ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              {legend.map((entry) => (
                <View key={entry.label} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: entry.color }} />
                  <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{entry.label}</Text>
                </View>
              ))}
            </View>
          ) : points === 0 ? (
            // Each track keeps its own empty state even though the four share
            // one time axis underneath.
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>暂无历史</Text>
          ) : null}
        </View>
      ) : null}
      <View
        onLayout={(event) => setWidth(Math.max(0, event.nativeEvent.layout.width))}
        style={{ height, flexDirection: "row", alignItems: "flex-end", borderBottomWidth: 1, borderBottomColor: colors.border }}
      >
        {width > 0
          ? primary.map((value, index) => {
              const other = secondary?.[index] ?? null;
              const primaryHeight = value === null ? 0 : Math.max(1, (Math.min(value / peak, 1) * 100));
              const otherHeight = other === null ? 0 : Math.max(1, Math.min(other / peak, 1) * 100);
              const empty = value === null && other === null;
              return (
                <View key={index} style={{ width: barWidth, height: "100%", justifyContent: "flex-end", marginRight: 1 }}>
                  {empty ? null : (
                    <View style={{ flexDirection: "row", alignItems: "flex-end", height: "100%" }}>
                      <View style={{ width: secondary ? barWidth / 2 : barWidth, height: `${primaryHeight}%`, backgroundColor: tone, borderRadius: 1 }} />
                      {secondary ? <View style={{ width: barWidth / 2, height: `${otherHeight}%`, backgroundColor: second?.color, borderRadius: 1 }} /> : null}
                    </View>
                  )}
                </View>
              );
            })
          : null}
      </View>
      {showAxis ? (
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>−3 分钟</Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{points > 1 ? "最新" : points === 1 ? "等待下一次采样" : "暂无历史"}</Text>
        </View>
      ) : null}
    </View>
  );
}

/**
 * The network card keeps the number and unit in separate text runs, as the
 * artboard does, so the unit can sit at its own (smaller) size while the number
 * keeps the shared 24 px primary reading.
 */
function rateParts(value: number | null | undefined): { reading: string; unit: string } {
  if (value === null || value === undefined) return { reading: "—", unit: "" };
  const kib = value / 1024;
  if (kib >= 1024) return { reading: (kib / 1024).toFixed(1), unit: "MiB/s" };
  if (kib >= 1) return { reading: kib.toFixed(kib >= 100 ? 0 : 1), unit: "KiB/s" };
  return { reading: `${Math.round(value)}`, unit: "B/s" };
}

/**
 * The host panel follows the usage panel's logic and the shared parts: a
 * PanelHeader (title, host, status, refresh), the headline figures as cards,
 * then an expandable detail section. Four reading cards (CPU / memory / system
 * disk / network) share a two-column grid that wraps on narrow popovers; the
 * daemon process is its own full-width card. The 3-minute trends, the per-mount
 * charts and the sampling-basis notes are folded so the first screen stays
 * short; opening a disclosure never changes the host's shrink/grow.
 *
 * Paseo 0.20.0 hands plugins a raw bounded canvas: no outer padding and no
 * host scroll (PluginPopoverSurface passes scrollable={false}). The panel owns
 * the 12 DP inset and one SDK ScrollView; the host keeps the height cap (440 DP
 * wide, 80% sheet on compact). The scroller grows with its content and shrinks
 * inside that cap, so a collapsed panel hugs its rows and an opened disclosure
 * scrolls to the trends, disk rows and sampling notes instead of clipping.
 */
function Popover({ theme, host, layout, close }: PluginPopoverProps) {
  const colors = toolboxColors(theme.colors);
  const hosts = useHosts();
  const connection = hosts.find((entry) => entry.serverId === host.id)?.status ?? "offline";
  const settings = useSettings(monitorSettings);
  const settingsInterval = settings.status === "ready" ? settings.values.intervalMs : DEFAULT_SETTINGS.intervalMs;
  const { value, status, refresh } = useSample(host.id, settingsInterval);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const shown = effectiveStatus(status, value, connection);
  const isLinux = value?.platform === "linux";
  const process = value?.process ?? null;
  const statusText =
    shown === "live" ? "采样成功" : shown === "stale" ? "本次采样未更新，显示旧样本" : shown === "failed" ? "无法读取主机资源" : "正在采样…";
  const statusTone =
    shown === "live" ? colors.statusSuccess : shown === "stale" ? colors.statusWarning : shown === "failed" ? colors.statusDanger : colors.foregroundMuted;

  const history = value?.history;
  const interval = history?.intervalMs ?? settingsInterval;
  const endMs = value && Number.isFinite(Date.parse(value.sampledAt)) ? Date.parse(value.sampledAt) : Date.now();
  const maxGap = Math.max(6000, interval * 3);
  const samples = history?.samples ?? [];
  const cpuRuns = buildSeries(samples, (point) => point.cpuPercent, endMs, undefined, maxGap);
  const memoryRuns = buildSeries(samples, (point) => point.memoryPercent, endMs, undefined, maxGap);
  const diskRuns = buildSeries(samples, (point) => point.diskPercent, endMs, undefined, DISK_SAMPLE_GAP_MS);
  const rxRuns = buildSeries(samples, (point) => point.rxBytesPerSecond, endMs, undefined, maxGap);
  const txRuns = buildSeries(samples, (point) => point.txBytesPerSecond, endMs, undefined, maxGap);
  const networkPeak = Math.max(
    1024,
    ...rxRuns.flat().map((point) => point.v),
    ...txRuns.flat().map((point) => point.v),
  );
  // Fixed linear scale for this local usrd build: full means 1 Gbps
  // (125,000,000 B/s) for each direction. Unknown stays empty.
  const downPercent = percentOfLimit(
    value?.network?.rxBytesPerSecond ?? null,
    NETWORK_LINK_LIMIT_BYTES_PER_SECOND,
  );
  const upPercent = percentOfLimit(
    value?.network?.txBytesPerSecond ?? null,
    NETWORK_LINK_LIMIT_BYTES_PER_SECOND,
  );
  const downParts = rateParts(value?.network?.rxBytesPerSecond);
  const upParts = rateParts(value?.network?.txBytesPerSecond);

  const diskTotal = value?.diskTotal ?? null;
  const disks = value?.disks ?? [];
  const diskStale = value?.diskStale === true;
  // Share one unit across the pair so the note stays on a single line
  // ("已用 12.3 · 可用 25.6 GiB") instead of wrapping to a second line.
  const diskPair = (used: number, available: number) => {
    if (used >= 1024 ** 3 || available >= 1024 ** 3) {
      return `已用 ${(used / 1024 ** 3).toFixed(1)} · 可用 ${(available / 1024 ** 3).toFixed(1)} GiB`;
    }
    return `已用 ${Math.round(used / 1024 ** 2)} · 可用 ${Math.round(available / 1024 ** 2)} MiB`;
  };
  const diskScopeText = diskTotal
    ? diskTotal.scope === "local-disks"
      ? "本地磁盘汇总：逐个去重后，已用与可用分别求和再算百分比（df 口径）。"
      : "仅能读取系统硬盘，以下读数按系统盘口径。"
    : "磁盘容量暂不可用。";
  const cpu = percentText(value?.cpuPercent);
  const memory = percentText(value?.memoryPercent);
  const disk = percentText(diskTotal?.percent);
  // No height is guessed here: the host bounds the canvas (440 DP wide, 80%
  // sheet on compact). The scroller takes its content height while it fits and
  // shrinks inside the host's cap when an opened disclosure exceeds it.
  // minHeight: 0 is the SDK's documented raw-canvas contract, so flex children
  // can shrink. On compact the host sheet already bounds the width, so the panel
  // fills it instead of sitting left-aligned inside a 400 DP cap; the 12 DP
  // inset stays symmetric on every edge of the sheet body.
  const rootStyle = {
    width: "100%" as const,
    maxWidth: layout.compact ? undefined : 400,
    alignSelf: "stretch" as const,
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0,
  };
  // 6 DP between groups: the same rhythm as the usage panel's sections; the
  // 12 DP inset is ours because 0.20.0 no longer supplies one.
  const bodyStyle = { gap: 6, padding: POPOVER_PADDING };

  return (
    <ScrollView style={rootStyle} contentContainerStyle={bodyStyle}>
      {/* A compact sheet already carries the sidebar item title in its host
          header; only the anchored desktop popover needs the title here. */}
      <PanelHeader
        title={layout.compact ? undefined : "宿主机资源"}
        entry={host.label}
        colors={colors}
        compact={layout.compact}
        status={{ label: shown === "live" ? "已连接" : statusText, tone: statusTone }}
        actions={
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <QuietButton
              label="刷新"
              accessibilityLabel="重新采样"
              disabled={status === "loading"}
              busy={status === "loading"}
              onPress={refresh}
              colors={colors}
            />
            <Pressable accessibilityRole="button" accessibilityLabel="关闭宿主机资源详情" onPress={close} hitSlop={8} style={{ paddingHorizontal: 4, paddingVertical: 4, borderRadius: 6 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 20 }}>×</Text>
            </Pressable>
          </View>
        }
      />

      {/* The old footer-style strip repeated CPU / 内存 / 硬盘 / 下行 right above
          the four cards; it is gone, so the first screen states each figure once. */}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", gap: 4 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: TYPE.sm, lineHeight: 19 }}>
          运行 <Text style={{ color: colors.foreground, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{uptimeText(value?.uptimeSeconds)}</Text>
        </Text>
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: TYPE.sm, lineHeight: 19 }}>
          负载 1 / 5 / 15 分钟 <Text style={{ color: colors.foreground, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{loadText(value?.loadAverage)}</Text>
        </Text>
      </View>

      {shown === "stale" ? (
        <Feedback
          tone={colors.statusWarning}
          title="正在显示旧样本"
          body="本次采样失败，读数来自最近一次成功采样。"
          colors={colors}
        />
      ) : null}
      {shown === "failed" ? (
        <Feedback
          tone={colors.statusDanger}
          title="无法读取主机资源"
          body="此主机暂无可用样本，请确认连接后重试。"
          colors={colors}
        />
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        <HostCard
          label="CPU"
          percent={value?.cpuPercent ?? null}
          reading={cpu.replace("%", "")}
          unit="%"
          tone={colors.seriesCpu}
          note={value ? `${value.cpuCores} 逻辑核心 · 全核口径` : "—"}
          colors={colors}
        />
        <HostCard
          label="内存"
          percent={value?.memoryPercent ?? null}
          reading={memory.replace("%", "")}
          unit="%"
          tone={colors.seriesMemory}
          note={
            value
              ? `${bytesText(value.memoryUsedBytes)} / ${bytesText(value.memoryTotalBytes)}` +
                (value.memoryWaitPercent !== null && value.memoryWaitPercent !== undefined
                  ? ` · 内存等待 · 近 10 秒 ${value.memoryWaitPercent.toFixed(1)}%`
                  : value.memoryPressure
                    ? ` · ${({ normal: "压力正常", warning: "压力偏高", critical: "压力严重" } as const)[value.memoryPressure]}`
                    : "")
              : "—"
          }
          colors={colors}
        />
        <HostCard
          label={diskTotal?.scope === "root-disk" ? "系统盘" : "本地磁盘"}
          percent={diskTotal?.percent ?? null}
          reading={disk.replace("%", "")}
          unit="%"
          tone={colors.seriesDisk}
          note={
            <View style={{ gap: 1 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>
                {diskTotal ? diskPair(diskTotal.usedBytes, diskTotal.availableBytes) : "容量未读到"}
              </Text>
              {disks.length > 0 ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{disks.length} 个挂载点</Text>
              ) : null}
              {diskStale ? (
                <Text style={{ color: colors.statusWarning, fontSize: 12, lineHeight: 16 }}>磁盘读数陈旧 · 刷新失败，沿用上次读数</Text>
              ) : null}
            </View>
          }
          colors={colors}
        />
        <NetworkCard rx={downParts} tx={upParts} downPercent={downPercent} upPercent={upPercent} colors={colors} />
      </View>

      <ProcessCard process={process} platform={value?.platform ?? null} colors={colors} />

      {/* One control row: sampling feedback on the left, the disclosure
          toggle on the right. The interval moves into the opened 采样口径. */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", paddingVertical: 4, paddingHorizontal: 12, borderLeftWidth: 3, borderLeftColor: statusTone, borderWidth: 1, borderColor: colors.border, borderRadius: 9, backgroundColor: colors.surface2 }}>
        <Text numberOfLines={2} style={{ flexShrink: 1, minWidth: 0, color: colors.foreground, fontSize: 13, lineHeight: 19 }}>
          <Text style={{ color: statusTone, fontWeight: "700" }}>{statusText}</Text>
          {" · 最近成功 "}{value ? timeText(value.sampledAt) : "—"}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="展开近 3 分钟趋势、磁盘明细与采样口径"
          accessibilityState={{ expanded: detailsOpen }}
          onPress={() => setDetailsOpen((previous) => !previous)}
          hitSlop={6}
          style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0, paddingVertical: 2 }}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19, fontWeight: "600" }}>趋势与明细</Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{detailsOpen ? "收起" : "展开"}</Text>
        </Pressable>
      </View>

      <HostDetails
        open={detailsOpen}
        intervalSeconds={Math.round(interval / 1000)}
        colors={colors}
        isLinux={isLinux}
        memoryWait={value?.memoryWaitPercent ?? null}
        cpuSource={value?.cpuSource ?? null}
        memoryBasis={value?.memoryBasis ?? null}
        memoryBreakdown={value?.memoryBreakdown ? `缓存 ${bytesText(value.memoryBreakdown.cachedBytes)}${value.memoryBreakdown.buffersBytes !== null ? `，缓冲 ${bytesText(value.memoryBreakdown.buffersBytes)}` : ""}` : null}
        diskScope={diskScopeText}
        diskScopeKind={diskTotal?.scope ?? null}
        disks={value?.disks ?? []}
        cpuRuns={cpuRuns}
        memoryRuns={memoryRuns}
        diskRuns={diskRuns}
        rxRuns={rxRuns}
        txRuns={txRuns}
        networkPeak={networkPeak}
      />
    </ScrollView>
  );
}

/**
 * The daemon process is its own full-width card, the old panel's RSS and PID
 * included. A missing baseline stays "待采样" and a rejected read stays
 * "无可靠读数"; a real 0.0% is printed as is, so absence and zero never blur.
 */
function ProcessCard({ process, platform, colors }: {
  process: HostResources["process"];
  platform: string | null;
  colors: ToolboxPalette;
}) {
  const cpu = process ? (process.cpuPercent === null ? "待采样" : `${process.cpuPercent.toFixed(1)}%`) : null;
  const rss = process ? bytesText(process.rssBytes) : null;
  return (
    <View
      style={{
        gap: 2, paddingVertical: 7, paddingHorizontal: 12, borderRadius: 9, borderWidth: 1,
        borderColor: colors.border, backgroundColor: colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: TYPE.sm, lineHeight: 19 }}>Paseo daemon 主进程</Text>
        {process ? (
          <View style={{ flexDirection: "row", alignItems: "baseline", columnGap: 12, rowGap: 2, flexWrap: "wrap", flexShrink: 1 }}>
            <Text style={{ color: colors.foreground, fontSize: TYPE.sm, lineHeight: 19, fontVariant: ["tabular-nums"] }}>
              进程 CPU <Text style={{ fontWeight: "700" }}>{cpu}</Text>
            </Text>
            <Text style={{ color: colors.foreground, fontSize: TYPE.sm, lineHeight: 19, fontVariant: ["tabular-nums"] }}>
              常驻内存 RSS <Text style={{ fontWeight: "700" }}>{rss}</Text>
            </Text>
            <Text style={{ color: colors.foregroundMuted, fontSize: TYPE.sm, lineHeight: 19, fontVariant: ["tabular-nums"] }}>
              PID <Text style={{ color: colors.foreground, fontWeight: "600" }}>{process.pid}</Text>
            </Text>
          </View>
        ) : (
          <Text style={{ color: colors.foregroundMuted, fontSize: TYPE.sm, lineHeight: 19 }}>
            {platform !== null && platform !== "linux" ? "此平台未提供主进程读数" : "暂未读到可靠读数"}
          </Text>
        )}
      </View>
      {/* The old panel's process-CPU basis, kept next to the number it explains. */}
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
        进程 CPU 按宿主全部逻辑核心计（进程 ticks ÷ 全核 ticks），不是单核百分比。
      </Text>
    </View>
  );
}

/**
 * One host reading card in the artboard's four layers: label on its own first
 * line, the 24 px reading with its smaller unit on the second, the same-colour
 * short track on the third and one short field note on the fourth. Fixed basis
 * 47% keeps the 2x2 grid at any width the popover can take (min 280 DP -> two
 * columns of ~110 DP); below that it wraps naturally to one column. Only the
 * reading may shrink to its track-free width — label, unit and note keep their
 * own lines and are never clipped by a wide number or a narrow viewport.
 */
function HostCard({ label, percent, reading, unit, tone, note, colors }: {
  label: string;
  /** null means the metric has no percentage (network draws its own card). */
  percent: number | null;
  reading: string;
  unit: string;
  tone: string;
  /** A node so a card can keep a real secondary line at its own colour. */
  note: ReactNode;
  colors: ToolboxPalette;
}) {
  const missing = percent === null && reading === "—";
  return (
    <View
      style={{
        flexGrow: 1, flexShrink: 1, flexBasis: "47%", minWidth: 118,
        paddingVertical: 8, paddingHorizontal: 10,
        borderRadius: 9, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8, minWidth: 0 }}>
        <Text numberOfLines={2} style={{ flexShrink: 1, minWidth: 0, color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
          {label}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "baseline", flexShrink: 0 }}>
          <Text style={{ color: missing ? colors.foregroundMuted : colors.foreground, fontSize: 18, lineHeight: 22, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
            {reading}
          </Text>
          {!missing && unit ? <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{unit}</Text> : null}
        </View>
      </View>
      <View style={{ marginTop: 6, marginBottom: 5 }}>
        <Meter percent={percent} tone={tone} colors={colors} width={0} block />
      </View>
      {typeof note === "string" ? (
        // RN rejects bare strings inside a View; a string note becomes a
        // wrapping Text so a long CPU/memory line is never clipped.
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>{note}</Text>
      ) : (
        note
      )}
    </View>
  );
}

/**
 * The network card keeps download and upload side by side at one level: the
 * readings stay neutral foreground, only the direction marks carry the two
 * series colours, and each short track is linear against 1 Gbps (125,000,000
 * B/s). An unknown rate leaves its own track empty instead of drawing a zero.
 */
function NetworkCard({ rx, tx, downPercent, upPercent, colors }: {
  rx: { reading: string; unit: string };
  tx: { reading: string; unit: string };
  downPercent: number | null;
  upPercent: number | null;
  colors: ToolboxPalette;
}) {
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  // onLayout reports the card's outer width; the two columns share the inner
  // width after 10 DP padding on each side and the 1 DP divider. They stack
  // only when that shared inner width falls below 112 DP at the current font
  // scale, so a standard 360 phone keeps them side by side.
  const inner = Math.max(0, width - (10 * 2 + 1));
  // 112 DP is the two-column total: a standard 360 phone leaves ~142 DP and
  // stays side by side; a narrower or large-font card stacks.
  const stacked = width > 0 && inner < 112 * fontScale;
  const column = (direction: "↓" | "↑", label: string, parts: { reading: string; unit: string }, percent: number | null, tone: string) => (
    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 }}>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>
        <Text style={{ color: tone, fontWeight: "700" }}>{direction}</Text>
        {` ${label}`}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "baseline", columnGap: 2, flexWrap: "wrap", marginTop: 2 }}>
        <Text style={{ color: colors.foreground, fontSize: 18, lineHeight: 22, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
          {parts.reading}
        </Text>
        {parts.unit ? <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{parts.unit}</Text> : null}
      </View>
      {/* The remaining height belongs to the track, so both of them end on the
          same line even when only one reading wraps its unit. */}
      <View style={{ flexGrow: 1, justifyContent: "flex-end", marginTop: 6 }}>
        <Meter percent={percent} tone={tone} colors={colors} width={0} block />
      </View>
    </View>
  );
  return (
    <View
      onLayout={(event) => setWidth(Math.max(0, event.nativeEvent.layout.width))}
      style={{
        flexGrow: 1, flexShrink: 1, flexBasis: "47%", minWidth: 118,
        paddingVertical: 8, paddingHorizontal: 10,
        borderRadius: 9, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8, minWidth: 0 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>网络</Text>
        <Text style={{ flexShrink: 1, textAlign: "right", color: colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>满格 1 Gbps</Text>
      </View>
      <View style={{ flexDirection: stacked ? "column" : "row", alignItems: "stretch", marginTop: 2 }}>
        <View
          style={
            stacked
              ? { minWidth: 0 }
              : { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, paddingRight: 8 }
          }
        >
          {column("↓", "下行", rx, downPercent, colors.seriesRx)}
        </View>
        <View style={stacked
          ? { height: 1, marginVertical: 6, backgroundColor: colors.border }
          : { width: 1, backgroundColor: colors.border }} />
        <View
          style={
            stacked
              ? { minWidth: 0 }
              : { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, paddingLeft: 8 }
          }
        >
          {column("↑", "上行", tx, upPercent, colors.seriesTx)}
        </View>
      </View>
    </View>
  );
}

/** The three-minute trends, compact disk rows and every sampling-basis note, folded. */
function HostDetails({ open, intervalSeconds, colors, isLinux, memoryWait, cpuSource, memoryBasis, memoryBreakdown, diskScope, diskScopeKind, disks, cpuRuns, memoryRuns, diskRuns, rxRuns, txRuns, networkPeak }: {
  open: boolean;
  intervalSeconds: number;
  colors: ToolboxPalette;
  isLinux: boolean;
  memoryWait: number | null;
  cpuSource: "proc" | "os" | null;
  memoryBasis: "available" | "free" | null;
  memoryBreakdown: string | null;
  diskScope: string;
  diskScopeKind: "local-disks" | "root-disk" | null;
  disks: NonNullable<HostResources["disks"]>;
  cpuRuns: readonly SeriesRun[];
  memoryRuns: readonly SeriesRun[];
  diskRuns: readonly SeriesRun[];
  rxRuns: readonly SeriesRun[];
  txRuns: readonly SeriesRun[];
  networkPeak: number;
}) {
  // Real numbers from the same windowed runs the four tracks draw; a missing
  // sample stays absent instead of becoming a zero.
  const statText = (latest: number | null, peak: number) => [
    // A real zero is a measurement: "最新 0%" and "峰值 0%" both stay. Only
    // "no history at all" (latest null) suppresses the pair.
    latest === null ? "" : `最新 ${latest.toFixed(latest >= 10 ? 0 : 1)}%`,
    latest === null ? "" : `峰值 ${peak.toFixed(peak >= 10 ? 0 : 1)}%`,
  ].filter(Boolean);
  const cpuStats = statText(seriesLatest(cpuRuns), seriesPeak(cpuRuns));
  const memoryStats = statText(seriesLatest(memoryRuns), seriesPeak(memoryRuns));
  const diskStats = statText(seriesLatest(diskRuns), seriesPeak(diskRuns));
  const rxLatest = seriesLatest(rxRuns);
  const txLatest = seriesLatest(txRuns);
  const networkStats = [
    rxLatest === null ? "" : `↓ ${rateText(rxLatest)}`,
    txLatest === null ? "" : `↑ ${rateText(txLatest)}`,
  ].filter(Boolean);
  const lines = [
    `每 ${intervalSeconds} 秒采样一次；最近成功时间取本次样本的采样时刻。`,
    diskCurveBasis(intervalSeconds, diskScopeKind),
    cpuSource === "proc" || (!cpuSource && isLinux)
      ? "CPU 取自宿主 /proc/stat 相邻两次计数；100% 代表全部逻辑核心满载。"
      : "CPU 取自宿主 os.cpus() 相邻两次计数；100% 代表全部逻辑核心满载。",
    memoryBasis === "available" || (!memoryBasis && isLinux)
      ? "内存已用 = 总量 − /proc/meminfo MemAvailable。" + (memoryBreakdown ? ` ${memoryBreakdown}。` : "")
      : "内存已用 = 总量 − 系统空闲内存；此平台没有 MemAvailable。" + (memoryBreakdown ? ` ${memoryBreakdown}。` : ""),
    isLinux
      ? memoryWait === null
        ? "内存等待取自 /proc/pressure/memory 的 some avg10：当前主机未提供（内核未启用 PSI 或文件不可读）。"
        : "内存等待取自 /proc/pressure/memory 的 some avg10：最近 10 秒内，至少一个任务因内存不足而等待的时间占比；它是等待时间，不是内存占用或严重程度等级。"
      : "macOS 用系统内存压力等级（正常/偏高/严重），Linux 用 PSI 内存等待时间占比，两者口径不同。",
    "负载为内核 1 / 5 / 15 分钟平均运行队列，不是 CPU 使用率；数值可超过核心数。",
    "主进程「占用内存」是 Paseo daemon 当前驻留在物理内存中的量（RSS），不是虚拟内存，也不随磁盘缓存计算。",
    "进程 CPU 为 daemon 进程 ticks ÷ 宿主全部逻辑核心 ticks，与上方宿主 CPU 同一口径，不是单核百分比。",
    diskScope,
    isLinux
      ? "网络取自宿主 /proc/net/dev 累计字节的差值；已跳过 loopback 与 veth、docker、bridge 等虚拟接口。"
      : "此平台没有可用的 /proc/net/dev，网络速率不可用。",
  ];
  if (!open) return null;
  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 8 }}>
        <SectionBar title="近 3 分钟趋势" colors={colors} />
        <Chart
          runs={cpuRuns}
          max={100}
          colors={colors}
          height={26}
          tone={colors.seriesCpu}
          title="CPU"
          showAxis={false}
          stats={cpuStats}
        />
        <Chart
          runs={memoryRuns}
          max={100}
          colors={colors}
          height={26}
          tone={colors.seriesMemory}
          title="内存"
          showAxis={false}
          stats={memoryStats}
        />
        <Chart
          runs={diskRuns}
          max={100}
          colors={colors}
          height={26}
          tone={colors.seriesDisk}
          title={diskChartTitle(diskScopeKind)}
          showAxis={false}
          stats={diskStats}
        />
        <Chart
          runs={rxRuns}
          second={{ runs: txRuns, color: colors.seriesTx }}
          max={networkPeak}
          colors={colors}
          height={26}
          tone={colors.seriesRx}
          title="网络"
          legend={[{ label: "下行", color: colors.seriesRx }, { label: "上行", color: colors.seriesTx }]}
          showAxis={false}
          stats={networkStats}
        />
        {/* The summary track uses a fixed 1 Gbps scale; the trend chart
            keeps its own sampled-peak scale. */}
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
          网络摘要条为固定线性刻度，满格 1 Gbps（10 亿 bit/s）；趋势图仍按近 3 分钟峰值自适应缩放。
        </Text>
        {/* All five tracks share the same window, so one axis serves them. */}
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>−3 分钟</Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
            {drawnPoints(cpuRuns) > 1 || drawnPoints(rxRuns) > 1 ? "最新" : "暂无历史"}
          </Text>
        </View>
      </View>
      <View style={{ gap: 6 }}>
        <SectionBar title="磁盘明细" colors={colors} />
        {/* A disk changes slowly, so each mount is a compact row rather than a
            chart: name and filesystem, the real current share once on the
            right, then used / total / available on one wrapping line. */}
        {disks.length > 0 ? disks.map((entry) => {
          const name = entry.mountPoint === "/" ? "系统盘 /" : entry.mountPoint;
          return (
            <View
              key={`${entry.mountPoint}:${entry.source}`}
              style={{ gap: 2, paddingVertical: 5, paddingHorizontal: 10, borderRadius: 9, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}
            >
              <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
                <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: colors.foreground, fontSize: 13, lineHeight: 19, fontWeight: "600" }}>
                  {`${name} · ${entry.fstype}`}
                </Text>
                <Text style={{ flexShrink: 0, color: colors.foreground, fontSize: 13, lineHeight: 19, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
                  {entry.percent === null ? "使用率未读到" : percentText(entry.percent)}
                </Text>
              </View>
              <Meter percent={entry.percent} tone={colors.seriesDisk} colors={colors} width={0} block />
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, fontVariant: ["tabular-nums"] }}>
                {`已用 ${bytesText(entry.usedBytes)} / 总量 ${bytesText(entry.totalBytes)} · 可用 ${bytesText(entry.availableBytes)}`}
              </Text>
            </View>
          );
        }) : <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>暂无磁盘明细。</Text>}
      </View>
      <View style={{ gap: 6 }}>
        <SectionBar title="采样口径" colors={colors} />
        {lines.map((line) => (
          <Text key={line} style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{line}</Text>
        ))}
      </View>
    </View>
  );
}
