import {
  type PluginPopoverProps,
  type PluginSidebarItemProps,
  useHosts,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState, Pressable, Text, View, useWindowDimensions } from "react-native";
import { hostResourcesRpc, type HostResources } from "../../shared/monitor/contract.ts";
import { buildSeries, drawnPoints, relativePeakPercent, seriesLatest, seriesPeak, type SeriesRun } from "../../shared/monitor/history.ts";
import { chooseFooterPlan, FOOTER_HEIGHT, FOOTER_LABEL_FALLBACK, FOOTER_TOUCH_TRACK_HEIGHT, FOOTER_TRACK_HEIGHT } from "../../shared/monitor/layout.ts";
import { DEFAULT_SETTINGS, monitorSettings } from "../../shared/monitor/settings.ts";
import { bytesText, loadText, percentText, rateText, shortRate, timeText, uptimeText } from "./format.ts";
import { toolboxColors, type ToolboxPalette } from "../ui/toolbox";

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
  const anomaly = shown === "stale" ? "旧样本" : shown === "failed" ? "读取失败" : null;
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
    { icon: "Cpu", label: "CPU", percent: value?.cpuPercent, tone: colors.chart1 },
    { icon: "MemoryStick", label: "内存", percent: value?.memoryPercent, tone: colors.chart2 },
    { icon: "HardDrive", label: "硬盘", percent: value?.diskTotal?.percent ?? value?.disk?.percent, tone: colors.chart3 },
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
        borderColor: pressed ? colors.accent : colors.border,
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
 * keeps the shared 30 px primary reading.
 */
function rateParts(value: number | null | undefined): { reading: string; unit: string } {
  if (value === null || value === undefined) return { reading: "—", unit: "" };
  const kib = value / 1024;
  if (kib >= 1024) return { reading: (kib / 1024).toFixed(1), unit: "MiB/s" };
  if (kib >= 1) return { reading: kib.toFixed(kib >= 100 ? 0 : 1), unit: "KiB/s" };
  return { reading: `${Math.round(value)}`, unit: "B/s" };
}

/**
 * The cards.html host panel, rebuilt in native primitives: header with
 * connection + refresh, one footer-style summary line, a compact uptime/load
 * row, a 2x2 grid (CPU / memory / system disk / network) with the real reading,
 * a same-colour short bar and one field line, then the daemon row and the
 * sampling feedback. The 3-minute trend, per-disk rows and the long /proc
 * wording move into disclosures so four cards and the daemon row fit the
 * popover's first screen; the shrink/grow of the host is never changed by
 * opening a disclosure.
 *
 * The host wrapper (PluginPopoverSurface -> MenuSurface) owns the only scroll
 * area and caps this content at minWidth 280 / maxWidth 420 / maxHeight 440 DP.
 * The body sets no height of its own: the surface measures the content and
 * closes at its natural height, only clamping (and scrolling) once an opened
 * disclosure exceeds the cap. A nested ScrollView would add a second scrollbar,
 * so the body stays plain content.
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
  const connectionText = hostStatusLabels[connection] ?? connection;

  const history = value?.history;
  const interval = history?.intervalMs ?? settingsInterval;
  const endMs = value && Number.isFinite(Date.parse(value.sampledAt)) ? Date.parse(value.sampledAt) : Date.now();
  const maxGap = Math.max(6000, interval * 3);
  const samples = history?.samples ?? [];
  const cpuRuns = buildSeries(samples, (point) => point.cpuPercent, endMs, undefined, maxGap);
  const memoryRuns = buildSeries(samples, (point) => point.memoryPercent, endMs, undefined, maxGap);
  const diskRuns = buildSeries(samples, (point) => point.diskPercent, endMs, undefined, 45_000);
  const rxRuns = buildSeries(samples, (point) => point.rxBytesPerSecond, endMs, undefined, maxGap);
  const txRuns = buildSeries(samples, (point) => point.txBytesPerSecond, endMs, undefined, maxGap);
  const networkPeak = Math.max(
    1024,
    ...rxRuns.flat().map((point) => point.v),
    ...txRuns.flat().map((point) => point.v),
  );
  // The network track is a relative position inside the real three-minute
  // receive samples, never a utilisation. Without a non-zero sampled peak the
  // track stays empty instead of inventing a percentage.
  const networkPercent = relativePeakPercent(value?.network?.rxBytesPerSecond ?? null, seriesPeak(rxRuns));
  const downParts = rateParts(value?.network?.rxBytesPerSecond);

  const diskTotal = value?.diskTotal ?? null;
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
  const down = rateText(value?.network?.rxBytesPerSecond);
  const up = rateText(value?.network?.txBytesPerSecond);

  // The host owns the frame: it measures this content, caps the desktop surface
  // at 440 DP and clamps to the viewport on its own. The plugin sets no
  // minHeight, so a collapsed popover closes right after the last row with only
  // the host's own padding; an opened disclosure may exceed the cap and then
  // scrolls in the host's single scroll area.
  const rootStyle = {
    width: "100%" as const,
    maxWidth: 400,
    alignSelf: "stretch" as const,
    // 4 DP between groups: enough to read them as separate blocks without
    // spending height on the collapsed first screen.
    gap: 4,
  };

  return (
    <View style={rootStyle}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: colors.foreground, fontSize: 18, lineHeight: 25, fontWeight: "700" }}>宿主机资源</Text>
          <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 14, lineHeight: 21 }}>
            {host.label}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0, paddingTop: 2 }}>
          <View
            style={{
              flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 9, paddingVertical: 2,
              borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface2,
            }}
          >
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: statusTone }} />
            <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 18 }}>{shown === "live" ? "已连接" : statusText}</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重新采样"
            onPress={refresh}
            disabled={status === "loading"}
            style={({ pressed }) => ({
              paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, borderWidth: 1,
              borderColor: colors.border, backgroundColor: pressed ? colors.surface2 : colors.surface1,
              opacity: status === "loading" ? 0.6 : 1,
            })}
          >
            <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 20, fontWeight: "600" }}>刷新</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭宿主机资源详情" onPress={close} hitSlop={8} style={{ paddingHorizontal: 4, paddingVertical: 2, borderRadius: 6 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 20 }}>×</Text>
          </Pressable>
        </View>
      </View>

      {/* Four independent summary items: the name stays neutral, only the
          number carries its series colour, and whole items wrap on narrow
          popovers instead of splitting a name from its reading. */}
      <View
        style={{
          flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 4,
          paddingVertical: 4, paddingHorizontal: 10,
          borderRadius: 9, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface2,
        }}
      >
        {[
          { key: "cpu", name: "CPU", value: cpu, tone: colors.chart1 },
          { key: "memory", name: "内存", value: memory, tone: colors.chart2 },
          { key: "disk", name: "硬盘", value: disk, tone: colors.chart3 },
          { key: "network", name: "下行", value: down, tone: colors.chart4 },
        ].map((item) => (
          <View key={item.key} style={{ flexDirection: "row", alignItems: "baseline", gap: 4, flexShrink: 0 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{item.name}</Text>
            <Text style={{ color: item.tone, fontSize: 13, lineHeight: 18, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{item.value}</Text>
          </View>
        ))}
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", gap: 4 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
          运行 <Text style={{ color: colors.foreground, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{uptimeText(value?.uptimeSeconds)}</Text>
        </Text>
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
          负载 <Text style={{ color: colors.foreground, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{loadText(value?.loadAverage)}</Text>
        </Text>
      </View>

      {shown === "stale" ? (
        <View style={{ paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, borderLeftWidth: 3, borderLeftColor: colors.statusWarning, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface2 }}>
          <Text style={{ color: colors.statusWarning, fontSize: 13, lineHeight: 20, fontWeight: "700" }}>正在显示旧样本</Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>本次采样失败，读数来自最近一次成功采样。</Text>
        </View>
      ) : null}
      {shown === "failed" ? (
        <View style={{ paddingVertical: 8, paddingHorizontal: 10, borderRadius: 9, borderLeftWidth: 3, borderLeftColor: colors.statusDanger, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface2 }}>
          <Text style={{ color: colors.statusDanger, fontSize: 13, lineHeight: 20, fontWeight: "700" }}>无法读取主机资源</Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>此主机暂无可用样本，请确认连接后重试。</Text>
        </View>
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        <HostCard
          label="CPU"
          percent={value?.cpuPercent ?? null}
          reading={cpu.replace("%", "")}
          unit="%"
          tone={colors.chart1}
          note={value ? `${value.cpuCores} 逻辑核心` : "—"}
          colors={colors}
        />
        <HostCard
          label="内存"
          percent={value?.memoryPercent ?? null}
          reading={memory.replace("%", "")}
          unit="%"
          tone={colors.chart2}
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
          label={diskTotal?.scope === "root-disk" ? "系统盘 /" : "本地磁盘"}
          percent={diskTotal?.percent ?? null}
          reading={disk.replace("%", "")}
          unit="%"
          tone={colors.chart3}
          note={diskTotal ? diskPair(diskTotal.usedBytes, diskTotal.availableBytes) : "—"}
          colors={colors}
        />
        <HostCard
          label="网络 ↓ 下行"
          percent={networkPercent}
          reading={downParts.reading}
          unit={downParts.unit}
          tone={colors.chart4}
          note={`↑ 上行 ${up}`}
          colors={colors}
        />
      </View>

      <View
        style={{
          flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8, flexWrap: "wrap",
          paddingVertical: 4, paddingHorizontal: 12, borderRadius: 9, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
        }}
      >
        <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>Paseo daemon 主进程</Text>
        {process ? (
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
            <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 19, fontVariant: ["tabular-nums"] }}>
              CPU{" "}
              <Text style={{ fontWeight: "700" }}>{process.cpuPercent === null ? "待采样" : `${process.cpuPercent.toFixed(1)}%`}</Text>
            </Text>
            <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 19, fontVariant: ["tabular-nums"] }}>
              占用内存 <Text style={{ fontWeight: "700" }}>{bytesText(process.rssBytes)}</Text>
            </Text>
          </View>
        ) : (
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
            {value && value.platform !== "linux" ? "此平台未提供主进程读数" : "暂未读到可靠读数"}
          </Text>
        )}
      </View>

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
        memoryBreakdown={value?.memoryBreakdown ? `缓存 ${bytesText(value.memoryBreakdown.cachedBytes)}${value.memoryBreakdown.buffersBytes !== null ? `, 缓冲 ${bytesText(value.memoryBreakdown.buffersBytes)}` : ""}` : null}
        diskScope={diskScopeText}
        disks={value?.disks ?? []}
        cpuRuns={cpuRuns}
        memoryRuns={memoryRuns}
        diskRuns={diskRuns}
        rxRuns={rxRuns}
        txRuns={txRuns}
        networkPeak={networkPeak}
      />
    </View>
  );
}

/**
 * One host reading card in the artboard's four layers: label on its own first
 * line, the 30 px reading with its smaller unit on the second, the same-colour
 * short track on the third and one short field note on the fourth. Fixed basis
 * 47% keeps the 2x2 grid at any width the popover can take (min 280 DP -> two
 * columns of ~110 DP); below that it wraps naturally to one column. Only the
 * reading may shrink to its track-free width — label, unit and note keep their
 * own lines and are never clipped by a wide number or a narrow viewport.
 */
function HostCard({ label, percent, reading, unit, tone, note, colors }: {
  label: string;
  /** null means the metric has no percentage (network uses a rate). */
  percent: number | null;
  reading: string;
  unit: string;
  tone: string;
  note: string;
  colors: ToolboxPalette;
}) {
  return (
    <View
      style={{
        flexGrow: 1, flexShrink: 1, flexBasis: "47%", minWidth: 104,
        gap: 2, paddingVertical: 5, paddingHorizontal: 12,
        borderRadius: 9, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
      }}
    >
      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>{label}</Text>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 2, minWidth: 0 }}>
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.6}
          style={{ flexShrink: 1, minWidth: 0, color: colors.foreground, fontSize: 30, lineHeight: 32, fontWeight: "700", fontVariant: ["tabular-nums"] }}
        >
          {reading}
        </Text>
        {unit ? <Text style={{ flexShrink: 0, color: colors.foregroundMuted, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>{unit}</Text> : null}
      </View>
      <Meter percent={percent} tone={tone} colors={colors} width={0} block />
      <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 18, fontVariant: ["tabular-nums"] }}>{note}</Text>
    </View>
  );
}

/** The three-minute trends, per-disk rows and every sampling-basis note, folded. */
function HostDetails({ open, intervalSeconds, colors, isLinux, memoryWait, cpuSource, memoryBasis, memoryBreakdown, diskScope, disks, cpuRuns, memoryRuns, diskRuns, rxRuns, txRuns, networkPeak }: {
  open: boolean;
  intervalSeconds: number;
  colors: ToolboxPalette;
  isLinux: boolean;
  memoryWait: number | null;
  cpuSource: "proc" | "os" | null;
  memoryBasis: "available" | "free" | null;
  memoryBreakdown: string | null;
  diskScope: string;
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
    "主进程「占用内存」是 Paseo daemon 当前驻留在物理内存中的量（RSS），不是虚拟内存，也不随磁盘缓存计算。",
    diskScope,
    isLinux
      ? "网络取自宿主 /proc/net/dev 累计字节的差值；已跳过 loopback 与 veth、docker、bridge 等虚拟接口。"
      : "此平台没有可用的 /proc/net/dev，网络速率不可用。",
  ];
  if (!open) return null;
  return (
    <View style={{ gap: 16 }}>
          <View style={{ gap: 8 }}>
            <Text style={{ color: colors.foreground, fontSize: 14, lineHeight: 20, fontWeight: "700" }}>近 3 分钟趋势</Text>
            <Chart
              runs={cpuRuns}
              max={100}
              colors={colors}
              height={26}
              tone={colors.chart1}
              title="CPU"
              showAxis={false}
              stats={cpuStats}
            />
            <Chart
              runs={memoryRuns}
              max={100}
              colors={colors}
              height={26}
              tone={colors.chart2}
              title="内存"
              showAxis={false}
              stats={memoryStats}
            />
            <Chart
              runs={diskRuns}
              max={100}
              colors={colors}
              height={26}
              tone={colors.chart3}
              title="硬盘"
              showAxis={false}
              stats={diskStats}
            />
            <Chart
              runs={rxRuns}
              second={{ runs: txRuns, color: colors.chart2 }}
              max={networkPeak}
              colors={colors}
              height={26}
              tone={colors.chart4}
              title="网络"
              legend={[{ label: "下行", color: colors.chart4 }, { label: "上行", color: colors.chart2 }]}
              showAxis={false}
              stats={networkStats}
            />
            {/* The track is a position inside the sampled receive window; the
                wording keeps that meaning on screen, never a utilisation. */}
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              网络轨按近 3 分钟峰值归一化，只表示窗口内的相对位置，不代表带宽占用比例。
            </Text>
            {/* All four tracks share the same window, so one axis serves them. */}
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>−3 分钟</Text>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                {drawnPoints(cpuRuns) > 1 || drawnPoints(rxRuns) > 1 ? "最新" : "暂无历史"}
              </Text>
            </View>
          </View>
          <View style={{ gap: 6 }}>
            <Text style={{ color: colors.foreground, fontSize: 14, lineHeight: 20, fontWeight: "700" }}>磁盘明细</Text>
            {disks.length > 0 ? disks.map((entry) => (
              <View key={`${entry.mountPoint}:${entry.source}`} style={{ gap: 1 }}>
                <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 19 }}>
                  {entry.mountPoint === "/" ? "系统盘 /" : entry.mountPoint} · {entry.fstype}
                </Text>
                {/* The size pair wraps to its own line instead of colliding with the mount name. */}
                <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19, fontVariant: ["tabular-nums"] }}>
                  已用 {bytesText(entry.usedBytes)} / {bytesText(entry.totalBytes)} · {percentText(entry.percent)}
                </Text>
              </View>
            )) : <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>暂无磁盘明细。</Text>}
          </View>
          <View style={{ gap: 6 }}>
            <Text style={{ color: colors.foreground, fontSize: 14, lineHeight: 20, fontWeight: "700" }}>采样口径</Text>
            {lines.map((line) => (
              <Text key={line} style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{line}</Text>
            ))}
          </View>
    </View>
  );
}
