import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type PluginAgentPanelProps,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  useRpc,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ComposerPill, ScrollView } from "@getpaseo/plugin/client/ui";
import { sessionInfoRpc, type PromptMatch, type SessionInfo } from "../shared/session-info";

type Theme = PluginComposerPillPopoverProps["theme"];
type Tone = "success" | "warning" | "danger" | "muted" | "accent";

function fontSizes(theme: Theme) {
  const custom = theme.fontSize;
  return {
    sm: custom?.sm ?? 12,
    base: custom?.base ?? 14,
    lg: custom?.lg ?? 16,
    title: (custom?.lg ?? 16) + 2,
  };
}

function toneColor(theme: Theme, tone: Tone): string {
  if (tone === "success") return theme.colors.statusSuccess;
  if (tone === "warning") return theme.colors.statusWarning;
  if (tone === "danger") return theme.colors.statusDanger;
  if (tone === "accent") return theme.colors.accent;
  return theme.colors.foregroundMuted;
}

const MATCH_LABEL: Record<PromptMatch, string> = {
  exact: "已匹配",
  trimmed: "已匹配",
  older: "会话版本较旧",
  mismatch: "不一致",
  missing: "未找到",
  unverified: "无法确认",
};

function matchTone(match: PromptMatch): Tone {
  if (match === "exact" || match === "trimmed") return "success";
  if (match === "older") return "warning";
  if (match === "mismatch") return "danger";
  if (match === "unverified") return "warning";
  return "muted";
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
  };
  return labels[status] ?? status;
}

function Badge({ label, tone, theme }: { label: string; tone: Tone; theme: Theme }) {
  const size = fontSizes(theme);
  const color = toneColor(theme, tone);
  return (
    <View style={{
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: color,
      backgroundColor: theme.colors.surface2,
      flexShrink: 1,
      maxWidth: "100%",
    }}>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} />
      <Text style={{ color, fontSize: size.sm, fontWeight: "600", flexShrink: 1 }}>{label}</Text>
    </View>
  );
}

function Card({
  title,
  testID,
  status,
  theme,
  flex = false,
  children,
}: {
  title: string;
  testID?: string;
  status?: { label: string; tone: Tone };
  theme: Theme;
  flex?: boolean;
  children: ReactNode;
}) {
  const size = fontSizes(theme);
  return (
    <View testID={testID} style={{
      backgroundColor: theme.colors.surface1,
      borderColor: theme.colors.border,
      borderWidth: 1,
      borderRadius: 12,
      padding: 12,
      gap: 8,
      maxWidth: "100%",
      minWidth: 0,
      ...(flex ? { flexGrow: 1, flexShrink: 1, flexBasis: 300 } : {}),
    }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", columnGap: 8, rowGap: 6 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: size.lg, fontWeight: "700" }}>
            {title}
          </Text>
        </View>
        {status ? <Badge label={status.label} tone={status.tone} theme={theme} /> : null}
      </View>
      {children}
    </View>
  );
}

function InfoRow({
  label,
  value,
  theme,
  tone,
  wrap = false,
  lines = 2,
}: {
  label: string;
  value: string;
  theme: Theme;
  tone?: string;
  wrap?: boolean;
  lines?: number;
}) {
  const size = fontSizes(theme);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", columnGap: 8, rowGap: 2 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: size.sm, width: 88 }}>{label}</Text>
      <Text
        numberOfLines={wrap ? undefined : lines}
        ellipsizeMode="middle"
        style={{
          flexGrow: 1,
          flexShrink: 1,
          flexBasis: 160,
          minWidth: 0,
          color: tone ?? theme.colors.foreground,
          fontSize: size.base,
          lineHeight: size.base + 4,
        }}
      >
        {value}
      </Text>
    </View>
  );
}

function Note({
  text,
  theme,
  tone,
}: {
  text: string;
  theme: Theme;
  tone?: string;
}) {
  const size = fontSizes(theme);
  return (
    <Text style={{
      color: tone ?? theme.colors.foregroundMuted,
      fontSize: size.sm,
      lineHeight: size.sm + 5,
      flexShrink: 1,
    }}>
      {text}
    </Text>
  );
}

function Toggle({
  label,
  accessibilityLabel,
  onPress,
  theme,
}: {
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  theme: Theme;
}) {
  const size = fontSizes(theme);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={onPress}
      style={{
        alignSelf: "flex-start",
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <Text style={{ color: theme.colors.accent, fontSize: size.sm, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

function Chip({
  label,
  tone,
  theme,
}: {
  label: string;
  tone?: string;
  theme: Theme;
}) {
  const size = fontSizes(theme);
  const color = tone ?? theme.colors.foreground;
  return (
    <View style={{
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 7,
      backgroundColor: theme.colors.surface2,
      maxWidth: "100%",
      minWidth: 0,
    }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color, flexShrink: 0 }} />
      <Text style={{ color: tone ?? theme.colors.foreground, fontSize: size.sm, flexShrink: 1, minWidth: 0 }}>{label}</Text>
    </View>
  );
}

function ChipList({ children, theme }: { children: ReactNode[]; theme: Theme }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, minWidth: 0 }}>
      {children}
    </View>
  );
}

type Alert = { severity: "error" | "warning"; title: string };

function buildAlerts(info: SessionInfo): Alert[] {
  const alerts: Alert[] = [];
  const add = (severity: Alert["severity"], title: string) => {
    if (!alerts.some((item) => item.title === title)) alerts.push({ severity, title });
  };
  if (!info.agent.ok) add("error", "会话基础：无法读取当前会话");
  // 角色状态由「会话概览」徽标承担，告警区不重复；其余告警只留短标题。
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

function Alerts({ alerts, theme }: { alerts: Alert[]; theme: Theme }) {
  if (alerts.length === 0) return null;
  const size = fontSizes(theme);
  return (
    <Card title="需要留意" testID="card-alerts" theme={theme}>
      {alerts.map((alert, index) => {
        const color = toneColor(theme, alert.severity === "error" ? "danger" : "warning");
        return (
          <View key={alert.title + index} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, marginTop: 5, backgroundColor: color }} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text accessibilityRole="alert" style={{ color: theme.colors.foreground, fontSize: size.base, fontWeight: "600" }}>
                {alert.title}
              </Text>
            </View>
          </View>
        );
      })}
    </Card>
  );
}

function promptAttentionNote(prompt: SessionInfo["prompt"], theme: Theme): ReactNode {
  if (!prompt.ok) {
    return <Note text="角色提示词暂未验证。" theme={theme} tone={toneColor(theme, "warning")} />;
  }
  if (prompt.roleMatch === "mismatch") {
    return <Note text="角色提示词与当前部署不一致。" theme={theme} tone={toneColor(theme, "danger")} />;
  }
  if (prompt.roleMatch === "unverified") {
    return <Note text="暂未确认角色提示词与当前部署一致。" theme={theme} tone={toneColor(theme, "warning")} />;
  }
  return null;
}

function profileAttentionNote(prompt: SessionInfo["prompt"], theme: Theme): ReactNode {
  if (!prompt.ok || !prompt.roleName) return null;
  if (prompt.profilesError) {
    return <Note text="角色配置暂未验证。" theme={theme} tone={toneColor(theme, "warning")} />;
  }
  if (!prompt.profile) {
    return <Note text="未找到对应的角色配置。" theme={theme} tone={toneColor(theme, "warning")} />;
  }
  if (prompt.profile.match === "mismatch") {
    return <Note text="角色配置与当前部署不一致。" theme={theme} tone={toneColor(theme, "danger")} />;
  }
  if (prompt.profile.match === "unverified") {
    return <Note text="角色配置暂未验证。" theme={theme} tone={toneColor(theme, "warning")} />;
  }
  return null;
}

function contextUsageText(usage: SessionInfo["agent"]["contextUsage"]): string | null {
  if (!usage) return null;
  if (usage.maxTokens && usage.maxTokens > 0) {
    const pct = Math.max(0, Math.min(100, Math.round((usage.usedTokens / usage.maxTokens) * 100)));
    return "已用 " + formatNumber(usage.usedTokens) + " / " + formatNumber(usage.maxTokens) + " Token（" + String(pct) + "%）";
  }
  return "已用 " + formatNumber(usage.usedTokens) + " Token";
}

function OverviewCard({ info, theme }: { info: SessionInfo; theme: Theme }) {
  const { agent, prompt } = info;
  const status = prompt.ok
    ? { label: MATCH_LABEL[prompt.roleMatch] ?? "无法确认", tone: matchTone(prompt.roleMatch) }
    : { label: "无法确认", tone: "warning" as Tone };
  const roleValue = prompt.roleName
    ? prompt.roleName
    : prompt.ok && prompt.roleMatch === "missing"
      ? "未识别到受管角色"
      : prompt.ok ? "暂未确认角色" : "暂未验证";
  const usageText = agent.ok ? contextUsageText(agent.contextUsage) : null;
  return (
    <Card title="会话概览" testID="card-overview" status={status} theme={theme}>
      <InfoRow label="当前角色" value={roleValue} theme={theme} wrap />
      <InfoRow label="会话状态" value={agent.ok ? agentStatusText(agent.status) : "暂未验证"} theme={theme} />
      <InfoRow label="工作目录" value={agent.ok ? (agent.cwd ?? "未提供") : "暂未验证"} theme={theme} wrap />
      <InfoRow label="创建时间" value={agent.ok ? compactTime(agent.createdAt) : "暂未验证"} theme={theme} />
      {usageText ? <InfoRow label="上下文占用" value={usageText} theme={theme} /> : null}
      {promptAttentionNote(prompt, theme)}
      {profileAttentionNote(prompt, theme)}
    </Card>
  );
}

function SkillsCard({ skills, theme, flex }: { skills: SessionInfo["skills"]; theme: Theme; flex?: boolean }) {
  const live = skills.live;
  return (
    <Card
      title={live.ok ? "技能 · " + String(live.total) + " 个" : "技能"}
      testID="card-skills"
      theme={theme}
      flex={flex}
    >
      {live.ok && live.skills.length > 0 ? (
        <ChipList theme={theme}>
          {live.skills.map((skill) => (
            <Chip key={skill.name} label={skill.name} theme={theme} />
          ))}
        </ChipList>
      ) : null}
      {live.ok && live.skills.length === 0 ? <Note text="暂无技能。" theme={theme} /> : null}
    </Card>
  );
}

function applicableMcpServers(mcp: SessionInfo["mcp"], provider: string | null) {
  if (!mcp.declared.ok || provider === null) return [];
  return mcp.declared.servers.filter((server) => server.providers.includes(provider));
}

function McpCard({
  mcp,
  provider,
  theme,
  flex,
}: {
  mcp: SessionInfo["mcp"];
  provider: string | null;
  theme: Theme;
  flex?: boolean;
}) {
  const { declared, captured } = mcp;
  const applicable = applicableMcpServers(mcp, provider);
  const title = "MCP 服务 · 配置";
  const notes: string[] = [];
  if (declared.ok) {
    if (declared.servers.length === 0) notes.push("未配置 MCP 服务。");
    else if (provider === null) notes.push("提供方未确认，暂不列出服务名。");
    else if (applicable.length === 0) notes.push("当前会话没有适用的 MCP 服务。");
    if (captured.status !== "captured") notes.push("本次会话注入尚未确认。");
    else if (captured.truncated) notes.push("本次会话注入清单已截断。");
  }
  const note = notes.length > 0 ? notes.join(" ") : null;
  return (
    <Card title={title} testID="card-mcp" theme={theme} flex={flex}>
      {declared.ok && provider !== null && applicable.length > 0 ? (
        <ChipList theme={theme}>
          {applicable.map((server) => (
            <Chip
              key={server.id}
              label={server.id + " · " + (server.enabled ? "已启用" : "已停用")}
              tone={server.enabled ? theme.colors.statusSuccess : theme.colors.foregroundMuted}
              theme={theme}
            />
          ))}
        </ChipList>
      ) : null}
      {note ? (
        <Note
          text={note}
          theme={theme}
          tone={provider === null && declared.ok ? toneColor(theme, "warning") : undefined}
        />
      ) : null}
    </Card>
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

function ToolsCard({ info, theme, flex }: { info: SessionInfo; theme: Theme; flex?: boolean }) {
  const { daemon } = info;
  const policy = daemon.providerToolPolicy;
  const opening = daemon.openingCapabilities;
  const policyDisabled = policy.declared ? (policy.disabledTools ?? []) : [];
  const openingDisabled = opening.status === "captured" ? (opening.disabledTools ?? []) : [];
  const globalDisabled = daemon.tools.enabled === false;
  const policyOff = policy.declared && policy.enabled === false;
  const openingOff = opening.status === "captured" && opening.tools === false;
  const restricted = policyDisabled.length > 0 || openingDisabled.length > 0 || openingOff;
  const knownOn = daemon.tools.enabled === true
    || (policy.declared && policy.enabled === true)
    || (opening.status === "captured" && opening.tools === true);
  const confirmed = daemon.tools.enabled !== null || policy.declared || opening.status === "captured";
  let status: { label: string; tone: Tone } | undefined;
  if (!daemon.ok) status = { label: "无法确认", tone: "warning" };
  else if (globalDisabled || policyOff) status = { label: "已关闭", tone: "muted" };
  else if (openingOff) status = { label: "当前打开不支持", tone: "warning" };
  else if (restricted) status = { label: "部分受限", tone: "warning" };
  else if (!confirmed) status = { label: "未确认", tone: "warning" };

  const groups = daemon.ok ? sortedToolGroups(daemon.tools.groups) : [];
  const notes: string[] = [];
  if (daemon.ok) {
    if (groups.length === 0) {
      notes.push("未声明工具分类。");
    } else if (globalDisabled && policyOff) {
      notes.push("受总开关和提供方策略限制，以下分类未启用。");
    } else if (globalDisabled) {
      notes.push("受配置总开关限制，以下分类未启用。");
    } else if (policyOff) {
      notes.push("受提供方策略限制，以下分类未启用。");
    } else if (openingOff) {
      notes.push("当前打开不支持工具，以下分类未生效。");
    } else if (policyDisabled.length > 0 || openingDisabled.length > 0) {
      const names = [...new Set([...policyDisabled, ...openingDisabled])];
      const shown = names.slice(0, 5).join("、");
      notes.push("已停用工具：" + shown + (names.length > 5 ? " 等 " + String(names.length) + " 个" : "") + "。");
    }
    if (opening.status !== "captured") notes.push("当前会话的工具能力尚未确认。");
  }
  const note = notes.length > 0 ? notes.join(" ") : null;
  return (
    <Card title="原生工具 · 配置" testID="card-tools" status={status} theme={theme} flex={flex}>
      {daemon.ok && groups.length > 0 ? (
        <ChipList theme={theme}>
          {groups.map(([key, raw]) => {
            const off = globalDisabled || policyOff || openingOff;
            const unknown = raw && !off && !knownOn;
            const effective = raw && !off && knownOn;
            const label = (TOOL_GROUP_LABEL[key] ?? "其他分组") + " · "
              + (unknown ? "未确认" : effective ? "已启用" : "已停用");
            return (
              <Chip
                key={key}
                label={label}
                tone={effective ? theme.colors.statusSuccess : theme.colors.foregroundMuted}
                theme={theme}
              />
            );
          })}
        </ChipList>
      ) : null}
      {note ? <Note text={note} theme={theme} /> : null}
    </Card>
  );
}

function SessionInfoBody({ info, theme }: { info: SessionInfo; theme: Theme }) {
  const alerts = useMemo(() => buildAlerts(info), [info]);
  const provider = info.agent.ok ? info.agent.provider : null;
  return (
    <>
      <Alerts alerts={alerts} theme={theme} />
      <OverviewCard info={info} theme={theme} />
      <View
        testID="card-grid"
        style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: 10 }}
      >
        <SkillsCard skills={info.skills} theme={theme} flex />
        <McpCard mcp={info.mcp} provider={provider} theme={theme} flex />
        <ToolsCard info={info} theme={theme} flex />
      </View>
    </>
  );
}

function SessionInfoView({
  theme,
  layout,
  agentId,
  revision,
  onClose,
}: {
  theme: Theme;
  layout: { compact: boolean };
  agentId: string;
  workspaceId: string;
  revision?: number;
  onClose?: () => void;
}) {
  const rpc = useRpc(sessionInfoRpc);
  const [info, setInfo] = useState<SessionInfo | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const size = fontSizes(theme);

  const requestSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(false);
    try {
      const value = await rpc({ agentId });
      if (seq !== requestSeq.current) return;
      setInfo(value);
      setError(false);
    } catch {
      if (seq !== requestSeq.current) return;
      setInfo(null);
      setError(true);
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [agentId, rpc]);

  useEffect(() => {
    void load();
  }, [load, revision]);

  const padding = layout.compact ? 12 : 16;
  const body = useMemo(() => {
    if (error) {
      return (
        <Card
          title="当前会话信息"
          testID="card-error"
          status={{ label: "无法确认", tone: "warning" }}
          theme={theme}
        >
          <Note text="暂时无法读取当前会话信息，可稍后重试。" theme={theme} />
          <Toggle
            label={loading ? "读取中…" : "重试"}
            accessibilityLabel="重试读取会话信息"
            onPress={() => void load()}
            theme={theme}
          />
        </Card>
      );
    }
    if (!info) {
      return <Note text={loading ? "正在读取当前会话信息…" : "等待读取。"} theme={theme} />;
    }
    return <SessionInfoBody info={info} theme={theme} />;
  }, [error, info, load, loading, theme]);

  return (
    <ScrollView
      style={{ backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding, gap: 10 }}
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", columnGap: 8, rowGap: 6 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: size.title, fontWeight: "700", flexShrink: 1 }}>
            当前会话信息
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新会话信息"
            disabled={loading}
            onPress={() => void load()}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: theme.colors.surface2,
              borderWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: size.sm }}>
              {loading ? "读取中…" : "刷新"}
            </Text>
          </Pressable>
          {onClose ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭会话信息"
              onPress={onClose}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 8,
                backgroundColor: theme.colors.surface2,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: size.sm }}>关闭</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      {body}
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

export function SessionInfoPill({ agentId, workspaceId, layout, openPopover }: PluginComposerPillItemProps) {
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  if (!agentId) return null;
  return (
    <ComposerPill
      icon="Info"
      label="会话信息"
      title="查看当前会话装配信息"
      onPress={() => {
        if (layout.compact || layout.platform === "ios" || layout.platform === "android") {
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
