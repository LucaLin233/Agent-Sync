import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Platform, Pressable, useWindowDimensions, View, type ViewStyle } from "react-native";
import { Text } from "./fonts/text";
import {
  type PluginAgentPanelProps,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  useRpc,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ComposerPill, Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { sessionInfoRpc, type PromptMatch, type SessionInfo } from "../shared/session-info";

type Theme = PluginComposerPillPopoverProps["theme"];
type Tone = "success" | "warning" | "danger" | "muted" | "accent";

type Palette = {
  dark: boolean;
  bg: string;
  panel: string;
  raised: string;
  line: string;
  ink: string;
  muted: string;
  accent: string;
  success: string;
  warning: string;
  danger: string;
  blue: string;
  purple: string;
  orange: string;
  cyan: string;
  progressBlue: string;
  progressCyan: string;
  subtleText: string;
  subtleBg: string;
  subtleBorder: string;
};

type Sizes = {
  title: number;
  cardTitle: number;
  body: number;
  status: number;
  label: number;
  meta: number;
  note: number;
  count: number;
  percent: number;
};

function parseRgb(color: string): [number, number, number] | null {
  const value = color.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    let raw = hex[1];
    if (raw.length === 3) raw = raw.split("").map((part) => part + part).join("");
    return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(value);
  if (rgb) {
    const parts = rgb[1].split(",").map((part) => Number.parseFloat(part.trim()));
    if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) return [parts[0], parts[1], parts[2]];
  }
  return null;
}

function paletteBorder(theme: Theme, dark: boolean): string {
  const rgb = parseRgb(theme.colors.border);
  if (!rgb) return theme.colors.border;
  const luminance = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  if ((dark && luminance < 0.28) || (!dark && luminance > 0.75)) {
    return withAlpha(theme.colors.foreground, dark ? 0.34 : 0.24);
  }
  return theme.colors.border;
}

function withAlpha(color: string, alpha: number): string {
  const rgb = parseRgb(color);
  if (!rgb) return color;
  return "rgba(" + String(rgb[0]) + ", " + String(rgb[1]) + ", " + String(rgb[2]) + ", " + String(alpha) + ")";
}

function isDarkTheme(theme: Theme): boolean {
  const rgb = parseRgb(theme.colors.surface0);
  if (!rgb) return true;
  const linear = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2] < 0.35;
}

function makePalette(theme: Theme): Palette {
  const dark = isDarkTheme(theme);
  return {
    dark,
    bg: theme.colors.surface0,
    panel: theme.colors.surface1,
    raised: theme.colors.surface2,
    line: theme.colors.border,
    ink: theme.colors.foreground,
    muted: theme.colors.foregroundMuted,
    accent: theme.colors.accent,
    success: theme.colors.statusSuccess,
    warning: theme.colors.statusWarning,
    danger: theme.colors.statusDanger,
    blue: dark ? "#78baff" : "#2563eb",
    purple: dark ? "#c0a3ff" : "#7c3aed",
    orange: dark ? "#ffb876" : "#c2410c",
    cyan: dark ? "#50dcd9" : "#0e7490",
    progressBlue: dark ? "#3587ff" : "#2563eb",
    progressCyan: dark ? "#50dcd9" : "#0891b2",
    subtleText: theme.colors.foregroundMuted,
    subtleBg: withAlpha(theme.colors.foreground, dark ? 0.04 : 0.045),
    subtleBorder: paletteBorder(theme, dark),
  };
}

function makeSizes(): Sizes {
  return {
    title: 20,
    cardTitle: 18,
    body: 16,
    status: 14,
    label: 14,
    meta: 14,
    note: 14,
    count: 16,
    percent: 30,
  };
}

function toneColor(palette: Palette, tone: Tone): string {
  if (tone === "success") return palette.success;
  if (tone === "warning") return palette.warning;
  if (tone === "danger") return palette.danger;
  if (tone === "accent") return palette.accent;
  return palette.subtleText;
}

const MATCH_LABEL: Record<PromptMatch, string> = {
  exact: "已匹配",
  trimmed: "已匹配",
  older: "会话版本较旧",
  mismatch: "不一致",
  pending: "待核验",
  missing: "未找到",
  unverified: "无法确认",
};

function matchTone(match: PromptMatch): Tone {
  if (match === "exact" || match === "trimmed") return "success";
  if (match === "older" || match === "pending" || match === "unverified") return "warning";
  if (match === "mismatch") return "danger";
  return "muted";
}

function isMatched(match: PromptMatch): boolean {
  return match === "exact" || match === "trimmed";
}

function formatNumber(value: number): string {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function compactTime(value: string | null): string {
  if (!value) return "未提供";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return "格式无法识别";
  const date = new Date(parsed);
  return String(date.getFullYear()) + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate())
    + " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes());
}

function agentStatusText(status: string | null): string {
  if (!status) return "未提供";
  const labels: Record<string, string> = {
    running: "运行中",
    idle: "空闲",
    initializing: "初始化中",
    error: "异常",
    closed: "已关闭",
    completed: "已完成",
    failed: "失败",
    stopped: "已停止",
    pending: "等待中",
    waiting: "等待中",
  };
  return labels[status] ?? status;
}

function StatusBox({
  label,
  tone,
  active,
  palette,
  size,
  minWidth = 80,
  shrink = false,
  testID,
}: {
  label: string;
  tone: Tone;
  active: boolean;
  palette: Palette;
  size: number;
  minWidth?: number;
  shrink?: boolean;
  testID?: string;
}) {
  const color = toneColor(palette, tone);
  const background = tone === "muted" ? palette.subtleBg : withAlpha(color, palette.dark ? 0.11 : 0.09);
  const border = tone === "muted" ? palette.subtleBorder : withAlpha(color, 0.45);
  return (
    <View
      testID={testID}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        minWidth,
        maxWidth: "100%",
        paddingHorizontal: 7,
        paddingVertical: 3,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: border,
        backgroundColor: background,
        flexShrink: shrink ? 1 : 0,
      }}
    >
      <Icon name={active ? "Check" : "Minus"} size={13} color={color} />
      <Text style={{ color, fontSize: size, fontWeight: "600", flexShrink: 1 }}>{label}</Text>
    </View>
  );
}

function Note({
  text,
  tone = "muted",
  palette,
  sizes,
}: {
  text: string;
  tone?: Tone;
  palette: Palette;
  sizes: Sizes;
}) {
  return (
    <Text style={{
      color: tone === "muted" ? palette.muted : toneColor(palette, tone),
      fontSize: sizes.note,
      lineHeight: sizes.note + 5,
      flexShrink: 1,
      minWidth: 0,
    }}>
      {text}
    </Text>
  );
}

function PanelCard({
  title,
  meta,
  badge,
  count,
  action,
  icon,
  iconColor,
  testID,
  style,
  palette,
  sizes,
  children,
}: {
  title?: string;
  meta?: string;
  badge?: string;
  count?: number;
  action?: ReactNode;
  icon?: string;
  iconColor?: string;
  testID?: string;
  style?: ViewStyle;
  palette: Palette;
  sizes: Sizes;
  children: ReactNode;
}) {
  return (
    <View
      testID={testID}
      style={{
        backgroundColor: palette.panel,
        borderColor: palette.line,
        borderWidth: 1,
        borderRadius: 12,
        padding: 16,
        gap: 8,
        minWidth: 0,
        maxWidth: "100%",
        flexShrink: 1,
        alignSelf: "stretch",
        ...style,
      }}
    >
      {title || action !== undefined || count !== undefined || meta || badge ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 9, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
            {icon ? <Icon name={icon} size={18} color={iconColor ?? palette.blue} /> : null}
            {title ? (
              <Text style={{ color: palette.ink, fontSize: sizes.cardTitle, fontWeight: "600", flexShrink: 1, minWidth: 0 }}>
                {title}
              </Text>
            ) : null}
          </View>
          {action !== undefined || count !== undefined || meta || badge ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginLeft: "auto", flexShrink: 0 }}>
              {action}
              {meta ? <Text style={{ color: palette.muted, fontSize: sizes.meta }}>{meta}</Text> : null}
              {count !== undefined ? (
                <View
                  testID={testID ? `${testID}-count` : undefined}
                  style={{
                    minWidth: 26,
                    paddingHorizontal: 8,
                    paddingVertical: 1,
                    borderRadius: 999,
                    backgroundColor: withAlpha(palette.blue, palette.dark ? 0.18 : 0.12),
                    borderWidth: 1,
                    borderColor: withAlpha(palette.blue, palette.dark ? 0.36 : 0.24),
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Text style={{ color: palette.blue, fontSize: sizes.count, lineHeight: sizes.count + 4, fontWeight: "600" }}>
                    {String(count)}
                  </Text>
                </View>
              ) : null}
              {badge ? (
                <View
                  testID={testID ? `${testID}-badge` : undefined}
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 3,
                    borderRadius: 999,
                    backgroundColor: withAlpha(palette.blue, palette.dark ? 0.14 : 0.09),
                    borderWidth: 1,
                    borderColor: withAlpha(palette.blue, palette.dark ? 0.30 : 0.20),
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Text style={{ color: palette.blue, fontSize: sizes.meta, fontWeight: "600" }}>{badge}</Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

function RefreshButton({
  loading,
  onPress,
  palette,
  sizes,
  background,
}: {
  loading: boolean;
  onPress: () => void;
  palette: Palette;
  sizes: Sizes;
  background?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="刷新会话信息"
      disabled={loading}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 8,
        backgroundColor: background ?? palette.raised,
        borderWidth: 1,
        borderColor: palette.line,
        flexShrink: 0,
      }}
    >
      <Icon name="RefreshCw" size={15} color={palette.accent} />
      <Text style={{ color: palette.ink, fontSize: sizes.label }}>{loading ? "读取中…" : "刷新"}</Text>
    </Pressable>
  );
}

type RefreshPhase = "idle" | "loading" | "refreshing" | "success";

const REFRESH_SPIN_DURATION_MS = 700;
const REFRESH_MIN_SPIN_MS = 400;
const REFRESH_SUCCESS_HOLD_MS = 1000;

function SessionRefreshIcon({ phase, palette }: { phase: RefreshPhase; palette: Palette }) {
  const spin = useRef(new Animated.Value(0)).current;
  const spinning = phase === "refreshing";
  useEffect(() => {
    if (!spinning) {
      spin.setValue(0);
      return undefined;
    }
    spin.setValue(0);
    const animation = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: REFRESH_SPIN_DURATION_MS,
        easing: (value: number) => value,
        useNativeDriver: Platform.OS !== "web",
      }),
    );
    animation.start();
    return () => {
      animation.stop();
      spin.setValue(0);
    };
  }, [spin, spinning]);

  if (phase === "success") {
    return <Icon name="Check" size={18} color={palette.success} />;
  }
  return (
    <Animated.View
      style={{
        transform: [{
          rotate: spin.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }),
        }],
      }}
    >
      <Icon name="RefreshCw" size={18} color={palette.accent} />
    </Animated.View>
  );
}

type Alert = { severity: "error" | "warning"; title: string };

function buildAlerts(info: SessionInfo): Alert[] {
  const alerts: Alert[] = [];
  const add = (severity: Alert["severity"], title: string) => {
    if (!alerts.some((item) => item.title === title)) alerts.push({ severity, title });
  };
  if (!info.agent.ok) add("error", "会话基础：无法读取当前会话");
  // 角色状态由概览徽标承担，告警区不重复；其余告警只留短标题。
  if (!info.daemon.ok) add("error", "基础配置：读取失败");
  if (!info.mcp.declared.ok) add("warning", "MCP 服务：配置暂未确认");
  if (info.mcp.declared.ok && info.mcp.declared.error) add("warning", "MCP 服务：设置更新未生效，沿用上一有效设置");
  if (!info.skills.live.ok) add("error", "技能：当前会话命令读取失败");
  if (!info.provider.ok) add("error", "提供方：信息读取失败");
  if (info.agent.ok && info.agent.provider && info.provider.ok && info.provider.catalog && !info.provider.catalog.found) {
    add("warning", "服务目录：未找到当前会话配置");
  }
  if (info.provider.ok && info.provider.catalog?.error) {
    add("warning", "服务目录：状态异常");
  }
  if (info.contributions.status === "stale_context") {
    add("warning", "会话信息：打开记录与当前会话不一致");
  }
  return alerts;
}

function Alerts({ alerts, palette, sizes }: { alerts: Alert[]; palette: Palette; sizes: Sizes }) {
  if (alerts.length === 0) return null;
  return (
    <View
      testID="card-alerts"
      style={{
        backgroundColor: palette.panel,
        borderColor: palette.line,
        borderWidth: 1,
        borderRadius: 12,
        padding: 16,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="AlertTriangle" size={17} color={palette.warning} />
        <Text style={{ color: palette.ink, fontSize: sizes.cardTitle, fontWeight: "600" }}>需要留意</Text>
      </View>
      {alerts.map((alert, index) => {
        const color = toneColor(palette, alert.severity === "error" ? "danger" : "warning");
        return (
          <View key={alert.title + String(index)} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, minWidth: 0 }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, marginTop: 6, backgroundColor: color, flexShrink: 0 }} />
            <Text
              accessibilityRole="alert"
              style={{ color: palette.ink, fontSize: sizes.body, fontWeight: "600", flex: 1, minWidth: 0 }}
            >
              {alert.title}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function promptAttentionNote(prompt: SessionInfo["prompt"], palette: Palette, sizes: Sizes): ReactNode {
  if (!prompt.ok) return <Note text="角色提示词暂未验证。" tone="warning" palette={palette} sizes={sizes} />;
  if (prompt.roleMatch === "mismatch") {
    return <Note text="角色提示词与当前部署不一致。" tone="danger" palette={palette} sizes={sizes} />;
  }
  if (prompt.roleMatch === "unverified") {
    return <Note text="暂未确认角色提示词与当前部署一致。" tone="warning" palette={palette} sizes={sizes} />;
  }
  return null;
}

function profileAttentionNote(prompt: SessionInfo["prompt"], palette: Palette, sizes: Sizes): ReactNode {
  if (!prompt.ok || !prompt.roleName) return null;
  if (prompt.profilesError) return <Note text="角色配置暂未验证。" tone="warning" palette={palette} sizes={sizes} />;
  if (!prompt.profile) return <Note text="未找到对应的角色配置。" tone="warning" palette={palette} sizes={sizes} />;
  if (prompt.profile.match === "missing") {
    return <Note text="角色配置缺少完整提示词。" tone="warning" palette={palette} sizes={sizes} />;
  }
  if (prompt.profile.match === "mismatch") {
    return <Note text="角色配置与当前部署不一致。" tone="danger" palette={palette} sizes={sizes} />;
  }
  if (prompt.profile.match === "unverified") {
    return <Note text="角色配置暂未验证。" tone="warning" palette={palette} sizes={sizes} />;
  }
  return null;
}

function mixColor(from: string, to: string, ratio: number): string {
  const a = parseRgb(from);
  const b = parseRgb(to);
  if (!a || !b) return ratio < 0.5 ? from : to;
  const clamp = Math.max(0, Math.min(1, ratio));
  const channels = [0, 1, 2].map((index) => Math.round(a[index] + (b[index] - a[index]) * clamp));
  return "rgb(" + String(channels[0]) + ", " + String(channels[1]) + ", " + String(channels[2]) + ")";
}

type ProgressFillStyle = ViewStyle & { backgroundImage?: string };
const NATIVE_PROGRESS_SLICES = 4;

function ProgressBar({
  percent,
  palette,
  platform,
}: {
  percent: number;
  palette: Palette;
  platform?: "ios" | "android" | "web";
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const useWebGradient = platform === "web";
  const fillStyle: ProgressFillStyle = {
    width: (String(clamped) + "%") as `${number}%`,
    height: "100%",
    borderRadius: 999,
    overflow: "hidden",
    backgroundColor: palette.progressBlue,
  };
  if (useWebGradient) {
    // 标准 CSS 线性渐变，单节点连续铺满，避免分段拉伸产生边界和暗缝。
    fillStyle.backgroundImage = "linear-gradient(90deg, " + palette.progressBlue + ", " + palette.progressCyan + ")";
  }
  return (
    <View
      testID="context-progress"
      style={{
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 80,
        height: 10,
        borderRadius: 999,
        backgroundColor: withAlpha(palette.muted, palette.dark ? 0.28 : 0.24),
        overflow: "hidden",
      }}
    >
      <View testID="context-progress-fill" style={fillStyle}>
        {useWebGradient ? null : Array.from({ length: NATIVE_PROGRESS_SLICES }, (_, index) => {
          const ratio = (index + 1) / NATIVE_PROGRESS_SLICES;
          return (
            <View
              key={String(index + 1)}
              testID={"context-progress-step-" + String(index + 1)}
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: (String(index / NATIVE_PROGRESS_SLICES * 100) + "%") as `${number}%`,
                width: (String(100 / NATIVE_PROGRESS_SLICES) + "%") as `${number}%`,
                backgroundColor: mixColor(palette.progressBlue, palette.progressCyan, ratio),
              }}
            />
          );
        })}
      </View>
    </View>
  );
}

type InfoField = {
  key: string;
  label: string;
  icon: string;
  weight: number;
  value: ReactNode;
};

function InfoFieldView({
  field,
  inline,
  palette,
  sizes,
}: {
  field: InfoField;
  inline: boolean;
  palette: Palette;
  sizes: Sizes;
}) {
  if (inline) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 0 }}>
          <Icon name={field.icon} size={15} color={palette.blue} />
          <Text style={{ color: palette.muted, fontSize: sizes.label }}>{field.label}</Text>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8, flexShrink: 1, minWidth: 0 }}>
          {field.value}
        </View>
      </View>
    );
  }
  return (
    <View style={{ flex: field.weight, gap: 6, minWidth: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Icon name={field.icon} size={15} color={palette.blue} />
        <Text style={{ color: palette.muted, fontSize: sizes.label }}>{field.label}</Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, minWidth: 0 }}>
        {field.value}
      </View>
    </View>
  );
}

function OverviewCard({
  info,
  palette,
  sizes,
  width,
  compact,
  platform,
  loading,
  onRefresh,
  showRefresh,
}: {
  info: SessionInfo;
  palette: Palette;
  sizes: Sizes;
  width: number;
  compact: boolean;
  platform?: "ios" | "android" | "web";
  loading: boolean;
  onRefresh: () => void;
  showRefresh: boolean;
}) {
  const { agent, prompt, daemon } = info;
  const roleValue = prompt.roleName
    ? prompt.roleName
    : prompt.ok && prompt.roleMatch === "pending"
      ? "待首条消息验证"
      : prompt.ok && prompt.roleMatch === "missing"
        ? "未识别到受管角色"
        : prompt.ok ? "暂未确认角色" : "暂未验证";
  const matchLabel = prompt.ok ? (MATCH_LABEL[prompt.roleMatch] ?? "无法确认") : "无法确认";
  const match = prompt.ok ? matchTone(prompt.roleMatch) : "warning";
  const matched = prompt.ok && isMatched(prompt.roleMatch);
  const statusValue = agent.ok ? agentStatusText(agent.status) : "暂未验证";
  const cwdValue = agent.ok ? (agent.cwd ?? "未提供") : "暂未验证";
  const createdValue = agent.ok ? compactTime(agent.createdAt) : "暂未验证";

  const fields: InfoField[] = [
    {
      key: "role",
      label: "角色",
      icon: "User",
      weight: 1.14,
      value: (
        <>
          <Text style={{ color: palette.ink, fontSize: sizes.body, fontWeight: "500", flexShrink: 1, minWidth: 0 }}>{roleValue}</Text>
          {!matched && <StatusBox
            testID="role-match"
            label={matchLabel}
            tone={match}
            active={matched}
            palette={palette}
            size={sizes.status}
            minWidth={0}
            shrink
          />}
        </>
      ),
    },
    {
      key: "state",
      label: "状态",
      icon: "Activity",
      weight: 0.75,
      value: <Text style={{ color: palette.ink, fontSize: sizes.body, fontWeight: "500" }}>{statusValue}</Text>,
    },
    {
      key: "directory",
      label: "工作目录",
      icon: "Folder",
      weight: 1.16,
      value: (
        <Text style={{ color: palette.ink, fontSize: sizes.body, fontWeight: "500", flexShrink: 1, minWidth: 0 }}>
          {cwdValue}
        </Text>
      ),
    },
    {
      key: "created",
      label: "创建时间",
      icon: "Clock",
      weight: 1,
      value: (
        <Text style={{ color: palette.ink, fontSize: sizes.body, fontWeight: "500", flexShrink: 1, minWidth: 0 }}>
          {createdValue}
        </Text>
      ),
    },
    {
      key: "defaultPrompt",
      label: "默认提示词",
      icon: "Sparkles",
      weight: 0.9,
      value: (
        <Text
          testID="daemon-default-system-prompt"
          style={{ color: palette.ink, fontSize: sizes.body, fontWeight: "500", flexShrink: 1, minWidth: 0 }}
        >
          {daemon.ok ? (daemon.defaultSystemPrompt ? "已开启" : "已关闭") : "暂未验证"}
        </Text>
      ),
    },
  ];

  const mode = !compact && width >= 900 ? "wide" : width >= 560 ? "medium" : "narrow";
  const usage = agent.ok ? agent.contextUsage : null;
  const validUsage = usage && Number.isFinite(usage.usedTokens) && usage.usedTokens >= 0 ? usage : null;
  const hasMax = validUsage !== null && typeof validUsage.maxTokens === "number"
    && Number.isFinite(validUsage.maxTokens) && validUsage.maxTokens > 0;
  const percent = hasMax && validUsage ? Math.max(0, Math.min(100, Math.round((validUsage.usedTokens / validUsage.maxTokens!) * 100))) : null;
  const tokensText = validUsage
    ? hasMax
      ? formatNumber(validUsage.usedTokens) + " / " + formatNumber(validUsage.maxTokens!) + " Token"
      : formatNumber(validUsage.usedTokens) + " Token"
    : null;
  const usageHorizontal = !compact && width >= 760;

  const contextBlock = validUsage ? (
    <View
      testID="context-usage"
      style={{
        borderTopWidth: 1,
        borderTopColor: palette.line,
        marginTop: 12,
        paddingTop: 12,
        gap: 8,
      }}
    >
      {usageHorizontal ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 16, minWidth: 0 }}>
          <Text style={{ color: palette.ink, fontSize: sizes.body, fontWeight: "600" }}>上下文</Text>
          <Text testID="context-tokens" style={{ color: palette.muted, fontSize: sizes.meta, flexShrink: 1, minWidth: 0 }}>
            {tokensText}
          </Text>
          {hasMax && percent !== null ? <ProgressBar percent={percent} palette={palette} platform={platform} /> : null}
          {hasMax && percent !== null ? (
            <Text testID="context-percent" style={{ color: palette.cyan, fontSize: sizes.percent, lineHeight: sizes.percent + 4, fontWeight: "600", letterSpacing: 0.6 }}>
              {String(percent) + "%"}
            </Text>
          ) : null}
        </View>
      ) : hasMax && percent !== null ? (
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <Text style={{ color: palette.ink, fontSize: sizes.body, fontWeight: "600" }}>上下文</Text>
            <Text testID="context-percent" style={{ color: palette.cyan, fontSize: sizes.percent, lineHeight: sizes.percent + 4, fontWeight: "600", letterSpacing: 0.6 }}>
              {String(percent) + "%"}
            </Text>
          </View>
          <ProgressBar percent={percent} palette={palette} platform={platform} />
          <Text testID="context-tokens" style={{ color: palette.muted, fontSize: sizes.meta }}>{tokensText}</Text>
        </View>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <Text style={{ color: palette.ink, fontSize: sizes.body, fontWeight: "600" }}>上下文</Text>
          <Text testID="context-tokens" style={{ color: palette.muted, fontSize: sizes.meta }}>{tokensText}</Text>
        </View>
      )}
    </View>
  ) : null;

  const refresh = showRefresh ? (
    <RefreshButton
      loading={loading}
      onPress={onRefresh}
      palette={palette}
      sizes={sizes}
      background={palette.subtleBg}
    />
  ) : null;

  return (
    <View
      testID="card-overview"
      style={{
        backgroundColor: palette.raised,
        borderColor: palette.line,
        borderWidth: 1,
        borderRadius: 12,
        padding: compact || width < 560 ? 16 : 18,
        gap: 12,
        minWidth: 0,
        maxWidth: "100%",
      }}
    >
      {mode === "wide" ? (
        <View testID="overview-fields" style={{ flexDirection: "row", alignItems: "flex-start", gap: 16 }}>
          {fields.map((field, index) => (
            <View key={field.key} style={{ flex: field.weight, flexDirection: "row", minWidth: 0 }}>
              {index > 0 ? <View style={{ width: 1, alignSelf: "stretch", backgroundColor: palette.line, marginRight: 16 }} /> : null}
              <View style={{ flex: 1, minWidth: 0 }}>
                <InfoFieldView field={field} inline={false} palette={palette} sizes={sizes} />
              </View>
            </View>
          ))}
          {refresh ? <View style={{ alignSelf: "center", flexShrink: 0 }}>{refresh}</View> : null}
        </View>
      ) : mode === "medium" ? (
        <View testID="overview-fields" style={{ flexDirection: "column", gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
            {fields.slice(0, 2).map((field) => (
              <View key={field.key} style={{ flex: field.weight, minWidth: 0 }}>
                <InfoFieldView field={field} inline={false} palette={palette} sizes={sizes} />
              </View>
            ))}
            {refresh ? <View style={{ alignSelf: "center", flexShrink: 0 }}>{refresh}</View> : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
            {fields.slice(2).map((field) => (
              <View key={field.key} style={{ flex: field.weight, minWidth: 0 }}>
                <InfoFieldView field={field} inline={false} palette={palette} sizes={sizes} />
              </View>
            ))}
          </View>
        </View>
      ) : (
        <View testID="overview-fields" style={{ flexDirection: "column", gap: 10 }}>
          {fields.map((field) => {
            const view = <InfoFieldView key={field.key} field={field} inline palette={palette} sizes={sizes} />;
            if (refresh && field.key === "state") {
              return (
                <View key={field.key} style={{ flexDirection: "row", alignItems: "center", gap: 10, minWidth: 0 }}>
                  <View style={{ flex: 1, minWidth: 0 }}>{view}</View>
                  {refresh}
                </View>
              );
            }
            return view;
          })}
        </View>
      )}
      {contextBlock}
      {promptAttentionNote(prompt, palette, sizes)}
      {profileAttentionNote(prompt, palette, sizes)}
    </View>
  );
}

function SkillsCard({
  skills,
  palette,
  sizes,
  width,
  compact,
  wide,
}: {
  skills: SessionInfo["skills"];
  palette: Palette;
  sizes: Sizes;
  width: number;
  compact: boolean;
  wide: boolean;
}) {
  const live = skills.live;
  const names = live.ok ? live.skills : [];
  const twoColumns = !compact && width >= 700;
  const rows = twoColumns ? Math.ceil(names.length / 2) : names.length;
  const columns = twoColumns ? [names.slice(0, rows), names.slice(rows)] : [names];
  return (
    <PanelCard
      title="技能"
      count={live.ok ? live.total : undefined}
      icon="Layers"
      iconColor={palette.blue}
      testID="card-skills"
      palette={palette}
      sizes={sizes}
      style={wide ? { flexGrow: 3, flexShrink: 1, flexBasis: 0, minWidth: 0 } : { width: "100%", minWidth: 0 }}
    >
      {live.ok && names.length > 0 ? (
        <View testID="skills-grid" style={{ flexDirection: "row", alignItems: "flex-start", gap: twoColumns ? 20 : 0, marginTop: 4, minWidth: 0 }}>
          {columns.map((column, columnIndex) => (
            <View key={columnIndex} testID={"skills-column-" + String(columnIndex)} style={{ flex: 1, minWidth: 0, gap: 2 }}>
              {column.map((skill, rowIndex) => {
                const index = columnIndex === 0 ? rowIndex : rows + rowIndex;
                return (
                  <View
                    key={skill.name + "-" + String(index)}
                    testID={"skill-row-" + String(index + 1)}
                    style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 36, minWidth: 0, paddingVertical: 2 }}
                  >
                    <View style={{
                      width: 26,
                      height: 26,
                      borderRadius: 6,
                      backgroundColor: withAlpha(palette.blue, palette.dark ? 0.12 : 0.10),
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}>
                      <Text style={{ color: palette.blue, fontSize: 13, fontWeight: "600" }}>
                        {pad2(index + 1)}
                      </Text>
                    </View>
                    <Text style={{ flex: 1, minWidth: 0, color: palette.ink, fontSize: sizes.body, fontWeight: "500", flexShrink: 1 }}>
                      {skill.name}
                    </Text>
                  </View>
                );
              })}
            </View>
          ))}
        </View>
      ) : null}
      {live.ok && names.length === 0 ? <Note text="暂无技能。" palette={palette} sizes={sizes} /> : null}
    </PanelCard>
  );
}

function applicableMcpServers(mcp: SessionInfo["mcp"], provider: string | null) {
  if (!mcp.declared.ok || provider === null) return [];
  return mcp.declared.servers.filter((server) => server.providers.includes(provider));
}

function serviceDisplay(server: { id: string; name: string }, palette: Palette) {
  const base = (server.id || server.name.replace(/^mcp_env_/i, "")).trim();
  const key = base.toLowerCase();
  if (key === "onlyboxes") return { label: "OnlyBoxes", icon: "Box", color: palette.blue };
  if (key === "keenable") return { label: "Keenable", icon: "Key", color: palette.orange };
  if (key === "exa") return { label: "Exa", icon: "Search", color: palette.purple };
  return {
    label: base.replace(/^mcp_env_/i, "") || server.name,
    icon: "Plug",
    color: palette.purple,
  };
}

function McpCard({
  mcp,
  provider,
  opening,
  palette,
  sizes,
}: {
  mcp: SessionInfo["mcp"];
  provider: string | null;
  opening: SessionInfo["daemon"]["openingCapabilities"];
  palette: Palette;
  sizes: Sizes;
}) {
  const { declared, captured } = mcp;
  const applicable = applicableMcpServers(mcp, provider);
  const applicableKnown = declared.ok && provider !== null && applicable.length > 0;
  // 明确 mcpServers=false 的本次打开不贡献 MCP；未知/未捕获不能当 false。
  const capturedOff = opening.status === "captured" && opening.mcpServers === false;
  const badge = applicableKnown && !capturedOff && captured.status === "captured" && !captured.truncated
    ? `${applicable.filter((server) => server.enabled).length}/${applicable.length} 已启用`
    : undefined;
  let note: string | null = null;
  let noteTone: Tone = "muted";
  if (declared.ok) {
    if (declared.servers.length === 0) {
      note = "未配置 MCP 服务。";
    } else if (provider === null) {
      note = "提供方未确认，暂不列出服务名。";
      noteTone = "warning";
    } else if (applicable.length === 0) {
      note = "当前会话没有适用的 MCP 服务。";
    } else if (capturedOff) {
      note = "当前打开不支持 MCP，本插件未注入服务。";
      noteTone = "warning";
    } else if (captured.status !== "captured") {
      note = "本次会话注入尚未确认。";
    } else if (captured.truncated) {
      note = "本次会话注入清单已截断。";
    }
  }
  return (
    <PanelCard
      title="MCP"
      meta={badge ? undefined : "配置"}
      badge={badge}
      icon="Plug"
      iconColor={palette.purple}
      testID="card-mcp"
      palette={palette}
      sizes={sizes}
      style={{ width: "100%", minWidth: 0 }}
    >
      {declared.ok && provider !== null && applicable.length > 0 ? (
        <View style={{ marginTop: 2 }}>
          {applicable.map((server, index) => {
            const meta = serviceDisplay(server, palette);
            return (
              <View
                key={server.id}
                testID={"mcp-row-" + String(index)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  paddingVertical: 8,
                  borderTopWidth: index === 0 ? 0 : 1,
                  borderTopColor: palette.line,
                  minWidth: 0,
                }}
              >
                <View
                  testID={"mcp-icon-" + String(index)}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 7,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: withAlpha(meta.color, palette.dark ? 0.12 : 0.10),
                    flexShrink: 0,
                  }}
                >
                  <Icon name={meta.icon} size={17} color={meta.color} />
                </View>
                <Text style={{ flex: 1, minWidth: 0, color: palette.ink, fontSize: sizes.body, fontWeight: "500", flexShrink: 1 }}>
                  {meta.label}
                </Text>
                <StatusBox
                  label={server.enabled ? "已启用" : "已停用"}
                  tone={server.enabled ? "success" : "muted"}
                  active={server.enabled}
                  palette={palette}
                  size={sizes.status}
                />
              </View>
            );
          })}
        </View>
      ) : null}
      {note ? <Note text={note} tone={noteTone} palette={palette} sizes={sizes} /> : null}
    </PanelCard>
  );
}

const TOOL_GROUP_LABEL: Record<string, string> = {
  orchestration: "会话派发",
  schedules: "定时任务与心跳",
  changeRequests: "PR 跟踪",
  browser: "浏览器",
};
const TOOL_GROUP_ORDER = ["orchestration", "schedules", "changeRequests", "browser"];

function sortedToolGroups(groups: Record<string, boolean>): [string, boolean][] {
  const rank = (key: string) => {
    const index = TOOL_GROUP_ORDER.indexOf(key);
    return index === -1 ? TOOL_GROUP_ORDER.length : index;
  };
  return Object.entries(groups).sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]));
}

function ToolsCard({
  info,
  palette,
  sizes,
}: {
  info: SessionInfo;
  palette: Palette;
  sizes: Sizes;
}) {
  const { daemon } = info;
  const policy = daemon.providerToolPolicy;
  const opening = daemon.openingCapabilities;
  const policyDisabled = policy.declared ? (policy.disabledTools ?? []) : [];
  const openingDisabled = opening.status === "captured" ? (opening.disabledTools ?? []) : [];
  const globalDisabled = daemon.tools.enabled === false;
  const policyOff = policy.declared && policy.enabled === false;
  const openingOff = opening.status === "captured" && opening.tools === false;
  const openingKnown = opening.status === "captured" && (opening.tools === true || opening.tools === false);
  const off = globalDisabled || policyOff || openingOff;
  const knownOn = daemon.tools.enabled === true
    || (policy.declared && policy.enabled === true)
    || (opening.status === "captured" && opening.tools === true);
  const confirmed = openingKnown;
  const groups = daemon.ok ? sortedToolGroups(daemon.tools.groups) : [];
  const restricted = off || policyDisabled.length > 0 || openingDisabled.length > 0;
  const anyUnknown = groups.some(([, raw]) => raw && !off && !knownOn);
  const badge = daemon.ok && groups.length > 0 && !restricted && openingKnown && !anyUnknown
    ? `${groups.filter(([, raw]) => raw && !off && knownOn).length}/${groups.length} 已启用`
    : undefined;

  let note: string | null = null;
  let noteTone: Tone = "muted";
  if (daemon.ok) {
    if (groups.length === 0) {
      note = "未声明工具分类。";
    } else if (globalDisabled && policyOff) {
      note = "受总开关和提供方策略限制，以下分类未启用。";
    } else if (globalDisabled) {
      note = "受配置总开关限制，以下分类未启用。";
    } else if (policyOff) {
      note = "受提供方策略限制，以下分类未启用。";
    } else if (openingOff) {
      note = "当前打开不支持工具，以下分类未生效。";
    } else if (policyDisabled.length > 0 || openingDisabled.length > 0) {
      const names = [...new Set([...policyDisabled, ...openingDisabled])];
      const shown = names.slice(0, 5).join("、");
      note = "已停用工具：" + shown + (names.length > 5 ? " 等 " + String(names.length) + " 个" : "") + "。";
    } else if (opening.status !== "captured" || !confirmed) {
      note = opening.status === "captured"
        ? "已捕获本次打开，但工具支持状态未确认；以下按配置声明展示。"
        : "当前会话的工具能力尚未确认。";
      noteTone = "warning";
    }
  }

  return (
    <PanelCard
      title="原生工具"
      meta={badge ? undefined : "配置"}
      badge={badge}
      icon="Terminal"
      iconColor={palette.orange}
      testID="card-tools"
      palette={palette}
      sizes={sizes}
      style={{ width: "100%", minWidth: 0 }}
    >
      {daemon.ok && groups.length > 0 ? (
        <View style={{ marginTop: 2 }}>
          {groups.map(([key, raw], index) => {
            const unknown = raw && !off && !knownOn;
            const enabled = raw && !off && knownOn;
            const label = unknown ? "未确认" : enabled ? "已启用" : "已停用";
            const tone: Tone = enabled ? "success" : "muted";
            const display = TOOL_GROUP_LABEL[key] ?? "其他工具";
            return (
              <View
                key={key}
                testID={"tool-row-" + String(index)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  paddingVertical: 8,
                  borderTopWidth: index === 0 ? 0 : 1,
                  borderTopColor: palette.line,
                  minWidth: 0,
                }}
              >
                <Text style={{ flex: 1, minWidth: 0, color: palette.ink, fontSize: sizes.body, fontWeight: "500", flexShrink: 1 }}>
                  {display}
                </Text>
                <StatusBox
                  label={label}
                  tone={tone}
                  active={enabled}
                  palette={palette}
                  size={sizes.status}
                />
              </View>
            );
          })}
        </View>
      ) : null}
      {note ? <Note text={note} tone={noteTone} palette={palette} sizes={sizes} /> : null}
    </PanelCard>
  );
}

function RoleCheckNote({ check, prompt, palette, sizes }: {
  check: NonNullable<SessionInfo["roleCheck"]>;
  prompt: SessionInfo["prompt"];
  palette: Palette;
  sizes: Sizes;
}) {
  const labels = {
    matched: "匹配", missing: "缺少正文", mismatch: "不一致",
    unavailable: "未验证", pending: "待核验",
  };
  const stages = [
    ...(check.source === "new-workspace" ? [["工作区提交", check.workspace] as const] : []),
    [check.source === "switch" ? "切换前" : "会话创建", check.creation] as const,
    ["持久化", check.persisted] as const,
  ];
  const failed = stages.some(([, status]) => status === "missing" || status === "mismatch");
  const pending = stages.some(([, status]) => status !== "matched");
  if (!pending) return null;
  const source = check.source === "switch" ? "跨网关切换" : check.source === "draft" ? "已有工作区草稿" : "新工作区";
  // 仅限跨网关切换且来源与持久化都未捕获、当前已保存正文为匹配的 wrapped 正文时，分开说明来源未知与当前正文状态。
  const switchBodyMatched = check.source === "switch"
    && check.creation === "unavailable" && check.persisted === "unavailable"
    && prompt.ok && isMatched(prompt.roleMatch)
    && prompt.sourceForm === "wrapped" && prompt.roleMatchSource === "wrapped";
  const details = stages.map(([name, status]) => {
    if (switchBodyMatched && name === "切换前" && status === "unavailable") return "原角色无法核对";
    if (switchBodyMatched && name === "持久化" && status === "unavailable") return "当前正文已匹配";
    return name + (status ? labels[status] : "未捕获");
  });
  return <Note text={[source, ...details].join(" · ")} tone={failed ? "danger" : pending ? "warning" : "muted"}
    palette={palette} sizes={sizes} />;
}

function SessionInfoBody({
  info,
  theme,
  width,
  compact,
  platform,
  loading,
  onRefresh,
  showRefresh,
}: {
  info: SessionInfo;
  theme: Theme;
  width: number;
  compact: boolean;
  platform?: "ios" | "android" | "web";
  loading: boolean;
  onRefresh: () => void;
  showRefresh: boolean;
}) {
  const palette = useMemo(() => makePalette(theme), [theme]);
  const sizes = useMemo(makeSizes, []);
  const alerts = useMemo(() => buildAlerts(info), [info]);
  const provider = info.agent.ok ? info.agent.provider : null;
  const wide = !compact && width >= 900;
  return (
    <>
      <Alerts alerts={alerts} palette={palette} sizes={sizes} />
      {info.roleCheck && <RoleCheckNote check={info.roleCheck} prompt={info.prompt} palette={palette} sizes={sizes} />}
      <OverviewCard info={info} palette={palette} sizes={sizes} width={width} compact={compact} platform={platform} loading={loading} onRefresh={onRefresh} showRefresh={showRefresh} />
      <View
        testID="card-grid"
        style={{
          flexDirection: wide ? "row" : "column",
          alignItems: "flex-start",
          gap: 20,
          minWidth: 0,
        }}
      >
        <SkillsCard skills={info.skills} palette={palette} sizes={sizes} width={width} compact={compact} wide={wide} />
        <View
          testID="config-column"
          style={{
            flexDirection: "column",
            gap: 20,
            minWidth: 0,
            width: wide ? undefined : "100%",
            flexGrow: wide ? 2 : 0,
            flexShrink: 1,
            flexBasis: wide ? 0 : undefined,
          }}
        >
          <McpCard mcp={info.mcp} provider={provider} opening={info.daemon.openingCapabilities} palette={palette} sizes={sizes} />
          <ToolsCard info={info} palette={palette} sizes={sizes} />
        </View>
      </View>
    </>
  );
}

function SessionInfoView({
  theme,
  layout,
  agentId,
  workspaceId,
  revision,
  onLoadingChange,
  onLoadEnd,
  onClose,
  embedded = false,
}: {
  theme: Theme;
  layout: { compact: boolean; platform?: "ios" | "android" | "web" };
  agentId: string;
  workspaceId: string;
  revision?: number;
  onLoadingChange?: (loading: boolean) => void;
  onLoadEnd?: (ok: boolean) => void;
  onClose?: () => void;
  embedded?: boolean;
}) {
  const rpc = useRpc(sessionInfoRpc);
  const { width: windowWidth } = useWindowDimensions();
  const [contentWidth, setContentWidth] = useState<number | null>(null);
  const [info, setInfo] = useState<SessionInfo | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const palette = useMemo(() => makePalette(theme), [theme]);
  const effectiveWidth = contentWidth ?? windowWidth;
  const compact = layout.compact;
  const sizes = useMemo(makeSizes, []);

  const requestSeq = useRef(0);
  const mountedRef = useRef(true);
  const onLoadingChangeRef = useRef(onLoadingChange);
  onLoadingChangeRef.current = onLoadingChange;
  const onLoadEndRef = useRef(onLoadEnd);
  onLoadEndRef.current = onLoadEnd;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    let ok = false;
    setLoading(true);
    setError(false);
    onLoadingChangeRef.current?.(true);
    try {
      const value = await rpc({ agentId });
      if (seq !== requestSeq.current || !mountedRef.current) return;
      setInfo(value);
      setError(false);
      ok = value.agent.ok;
    } catch {
      if (seq !== requestSeq.current || !mountedRef.current) return;
      setInfo(null);
      setError(true);
    } finally {
      if (seq === requestSeq.current && mountedRef.current) {
        setLoading(false);
        onLoadingChangeRef.current?.(false);
        onLoadEndRef.current?.(ok);
      }
    }
  }, [agentId, rpc]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  // 非 compact 使用固定水平内边距，保证窗口加宽时内容宽度单调增加，不会因跨阈值收缩而布局降级；
  // 同时不读取内容实测宽度，避免改变 padding 反向触发 onLayout 循环。内部网格、字号仍按实际内容宽度 effectiveWidth 自适应。
  const padding = compact ? 12 : 16;
  const showHeader = !embedded && (compact || onClose !== undefined);
  // 紧凑 Modal 的标题、刷新与关闭由宿主头部承担，正文不再重复；
  // 紧凑宿主弹层由宿主显示胶囊标题，桌面 anchored popover 保留页内标题。
  const showTitle = !(compact && onClose !== undefined);

  let body: ReactNode;
  if (error) {
    body = (
      <PanelCard
        testID="card-error"
        palette={palette}
        sizes={sizes}
        style={{ width: "100%" }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <Text style={{ color: palette.muted, fontSize: sizes.note }}>读取未完成</Text>
          <StatusBox label="无法确认" tone="warning" active={false} palette={palette} size={sizes.status} />
        </View>
        <Note text="暂时无法读取当前会话信息，可稍后重试。" palette={palette} sizes={sizes} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="重试读取会话信息"
          onPress={() => void load()}
          style={{
            alignSelf: "flex-start",
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: palette.line,
            backgroundColor: palette.raised,
          }}
        >
          <Text style={{ color: palette.ink, fontSize: sizes.label, fontWeight: "600" }}>{loading ? "读取中…" : "重试"}</Text>
        </Pressable>
      </PanelCard>
    );
  } else if (!info) {
    body = showHeader || embedded ? (
      <Text style={{ color: palette.muted, fontSize: sizes.body, lineHeight: sizes.body + 5 }}>
        {loading ? "正在读取当前会话信息…" : "等待读取。"}
      </Text>
    ) : (
      <View
        testID="card-loading"
        style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", minWidth: 0 }}
      >
        <Text style={{ color: palette.muted, fontSize: sizes.body, lineHeight: sizes.body + 5 }}>
          {loading ? "正在读取当前会话信息…" : "等待读取。"}
        </Text>
        <RefreshButton loading={loading} onPress={() => void load()} palette={palette} sizes={sizes} />
      </View>
    );
  } else {
    body = (
      <SessionInfoBody
        info={info}
        theme={theme}
        width={effectiveWidth}
        compact={compact}
        platform={layout.platform}
        loading={loading}
        onRefresh={() => void load()}
        showRefresh={!embedded && !showHeader}
      />
    );
  }

  return (
    <ScrollView
      style={{ flex: embedded ? 1 : undefined, backgroundColor: palette.bg }}
      contentContainerStyle={{ padding, paddingBottom: padding + 8 }}
    >
      <View
        testID="session-info-content"
        onLayout={(event) => setContentWidth(event.nativeEvent.layout.width)}
        style={{ width: "100%", maxWidth: 1254, alignSelf: "center", gap: 20, minWidth: 0 }}
      >
        {showHeader ? (
          <View
            testID="session-header"
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: showTitle ? "space-between" : "flex-end",
              gap: 12,
              minHeight: showTitle ? 40 : undefined,
              minWidth: 0,
            }}
          >
            {showTitle ? (
              <Text style={{ color: palette.ink, fontSize: sizes.title, fontWeight: "600", flexShrink: 1, minWidth: 0 }}>
                当前会话信息
              </Text>
            ) : null}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
              <RefreshButton loading={loading} onPress={() => void load()} palette={palette} sizes={sizes} />
              {onClose ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="关闭会话信息"
                  onPress={onClose}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 8,
                    backgroundColor: palette.raised,
                    borderWidth: 1,
                    borderColor: palette.line,
                  }}
                >
                  <Text style={{ color: palette.ink, fontSize: sizes.label }}>关闭</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}
        {body}
      </View>
    </ScrollView>
  );
}

export function SessionInfoPanel({
  theme,
  layout,
  agentId,
  workspaceId,
  close,
}: PluginComposerPillPopoverProps) {
  return (
    <SessionInfoView
      theme={theme}
      layout={layout}
      agentId={agentId}
      workspaceId={workspaceId}
      onClose={close}
    />
  );
}

/** 桌面宽屏原生独立标签页：不使用 popover 关闭按钮，重复打开由宿主复用并按 revision 刷新。 */
export function SessionInfoNativePanel({
  theme,
  layout,
  workspaceId,
  agentId,
  params,
  revision,
}: PluginAgentPanelProps) {
  const effectiveAgentId = params?.agentId ?? agentId;
  return (
    <SessionInfoView
      theme={theme}
      layout={layout}
      agentId={effectiveAgentId}
      workspaceId={workspaceId}
      revision={revision}
    />
  );
}

function CompactSessionInfoModal({
  open,
  onOpenChange,
  theme,
  layout,
  agentId,
  workspaceId,
  palette,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  theme: Theme;
  layout: { compact: boolean; platform?: "ios" | "android" | "web" };
  agentId: string;
  workspaceId: string;
  palette: Palette;
}) {
  const [revision, setRevision] = useState(0);
  const [phase, setPhase] = useState<RefreshPhase>("idle");
  const manualRef = useRef(false);
  const startedAtRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const resetFeedback = useCallback(() => {
    clearTimer();
    manualRef.current = false;
    setPhase("idle");
  }, [clearTimer]);

  useEffect(() => {
    if (!open) resetFeedback();
  }, [open, resetFeedback]);

  useEffect(() => clearTimer, [clearTimer]);

  const handleRefresh = () => {
    if (!openRef.current || phase !== "idle" || manualRef.current) return;
    clearTimer();
    manualRef.current = true;
    startedAtRef.current = Date.now();
    setPhase("refreshing");
    setRevision((value) => value + 1);
  };

  const handleLoadingChange = (next: boolean) => {
    if (next && !manualRef.current) {
      clearTimer();
      setPhase("loading");
      return;
    }
    setPhase((current) => next
      ? current
      : (current === "loading" ? "idle" : current));
  };

  const handleLoadEnd = (ok: boolean) => {
    if (!manualRef.current) return;
    manualRef.current = false;
    const delay = Math.max(0, REFRESH_MIN_SPIN_MS - (Date.now() - startedAtRef.current));
    const finish = () => {
      timerRef.current = null;
      if (!openRef.current) return;
      if (ok) {
        setPhase("success");
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          if (openRef.current) setPhase("idle");
        }, REFRESH_SUCCESS_HOLD_MS);
      } else {
        setPhase("idle");
      }
    };
    if (delay > 0) {
      timerRef.current = setTimeout(finish, delay);
    } else {
      finish();
    }
  };

  return (
    <Modal
      title="当前会话信息"
      open={open}
      onOpenChange={onOpenChange}
      icon={(
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="刷新会话信息"
          disabled={phase !== "idle"}
          onPress={handleRefresh}
          style={{
            width: 44,
            height: 44,
            borderRadius: 10,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: palette.raised,
            borderWidth: 1,
            borderColor: palette.line,
          }}
        >
          <SessionRefreshIcon phase={phase} palette={palette} />
        </Pressable>
      )}
    >
      <Modal.Content
        scrollable={false}
        style={{ flex: 1, minHeight: 0, backgroundColor: palette.bg }}
        contentContainerStyle={{ padding: 0, gap: 0 }}
      >
        {open ? (
          <SessionInfoView
            theme={theme}
            layout={layout}
            agentId={agentId}
            workspaceId={workspaceId}
            revision={revision}
            onLoadingChange={handleLoadingChange}
            onLoadEnd={handleLoadEnd}
            embedded
          />
        ) : null}
      </Modal.Content>
    </Modal>
  );
}

export function SessionInfoPill({ agentId, workspaceId, theme, layout, openPopover }: PluginComposerPillItemProps) {
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const [modalOpen, setModalOpen] = useState(false);
  const palette = useMemo(() => makePalette(theme), [theme]);
  useEffect(() => {
    if (!layout.compact) setModalOpen(false);
  }, [layout.compact]);
  if (!agentId) return null;
  if (layout.compact) {
    return (
      <>
        <ComposerPill
          icon="Info"
          label="会话信息"
          title="查看当前会话装配信息"
          onPress={() => setModalOpen(true)}
        />
        <CompactSessionInfoModal
          key={workspaceId + ":" + agentId}
          open={modalOpen}
          onOpenChange={setModalOpen}
          theme={theme}
          layout={layout}
          agentId={agentId}
          workspaceId={workspaceId}
          palette={palette}
        />
      </>
    );
  }
  return (
    <ComposerPill
      icon="Info"
      label="会话信息"
      title="查看当前会话装配信息"
      onPress={() => {
        if (layout.platform === "ios" || layout.platform === "android") {
          openPopover(SessionInfoPanel);
          return;
        }
        // 原生独立标签页：显式 reveal 复用并聚焦同一会话的已有标签，不创建 AI 会话。
        workspaceLayout.open(
          { panelId: "current-session-info", params: { agentId } },
          { intent: "reveal" },
        );
      }}
    />
  );
}
