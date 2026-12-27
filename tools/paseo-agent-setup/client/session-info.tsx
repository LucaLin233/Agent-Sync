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

function boolText(value: boolean | null | undefined, yes = "已启用", no = "已关闭", unset = "未声明"): string {
  if (value === true) return yes;
  if (value === false) return no;
  return unset;
}

function listText(values: string[], empty: string): string {
  return values.length === 0 ? empty : values.join("、");
}

function compactTime(value: string | null): string {
  if (!value) return "未记录";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return "格式无法识别";
  return new Date(parsed).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function sourcePillLabel(source: "config" | "plugin" | "sdk"): string {
  if (source === "config") return "配置声明";
  if (source === "plugin") return "本插件贡献";
  return "最终可核对";
}

function SourcePill({ source, theme }: { source: "config" | "plugin" | "sdk"; theme: Theme }) {
  const size = fontSizes(theme);
  return (
    <View style={{
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface2,
    }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: Math.max(10, size.sm - 1), fontWeight: "600" }}>
        {sourcePillLabel(source)}
      </Text>
    </View>
  );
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
  sources,
  theme,
  children,
}: {
  title: string;
  testID?: string;
  status?: { label: string; tone: Tone };
  sources?: ("config" | "plugin" | "sdk")[];
  theme: Theme;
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
    }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", columnGap: 8, rowGap: 6 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: size.lg, fontWeight: "700" }}>
            {title}
          </Text>
          {sources && sources.length > 0 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
              {sources.map((source) => <SourcePill key={source} source={source} theme={theme} />)}
            </View>
          ) : null}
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
    }}>
      {text}
    </Text>
  );
}

function Diagnostic({ code, theme }: { code: string | null; theme: Theme }) {
  if (!code) return null;
  const size = fontSizes(theme);
  return <Note text={"诊断：" + code} theme={theme} />;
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
  return (
    <View style={{
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 7,
      backgroundColor: theme.colors.surface2,
      maxWidth: "100%",
    }}>
      <Text style={{ color: tone ?? theme.colors.foreground, fontSize: size.sm }}>{label}</Text>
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
  // 角色提示词/Profile 的状态由 PromptCard 徽标与详情承担，告警区不再重复；其余告警只留短标题。
  if (!info.daemon.ok) add("error", "基础配置：读取失败");
  if (!info.mcp.declared.ok) add("warning", "MCP 服务：配置暂未确认");
  if (!info.skills.declared.ok) add("error", "技能：目录读取失败");
  if (!info.skills.live.ok) add("error", "技能：当前会话命令读取失败");
  if (!info.provider.ok) add("error", "提供方：信息读取失败");
  if (info.agent.ok && info.agent.provider && info.provider.ok && info.provider.catalog && !info.provider.catalog.found) {
    add("warning", "提供方：未在目录中找到");
  }
  if (info.provider.ok && info.provider.catalog?.error) {
    add("warning", "提供方：目录状态异常");
  }
  if (info.contributions.status === "stale_context") {
    add("warning", "本插件贡献：打开记录与当前会话不一致");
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

function PromptCard({ info, theme }: { info: SessionInfo; theme: Theme }) {
  const prompt = info.prompt;
  const size = fontSizes(theme);
  const status = prompt.ok
    ? { label: MATCH_LABEL[prompt.roleMatch] ?? "无法确认", tone: matchTone(prompt.roleMatch) }
    : { label: "无法确认", tone: "warning" as Tone };
  const profile = prompt.profile;
  const profileBadge = profile
    ? { label: MATCH_LABEL[profile.match] ?? "无法确认", tone: matchTone(profile.match) }
    : null;
  return (
    <Card title="角色提示词" testID="card-prompt" status={status} sources={["sdk", "config"]} theme={theme}>
      {prompt.roleName ? (
        <InfoRow label="当前角色" value={prompt.roleName} theme={theme} />
      ) : prompt.ok && prompt.roleMatch === "missing" ? (
        <InfoRow label="当前角色" value="未识别到受管角色" theme={theme} />
      ) : prompt.ok ? (
        <InfoRow label="当前角色" value="暂未确认角色" theme={theme} />
      ) : (
        <InfoRow label="当前角色" value="暂未验证" theme={theme} />
      )}
      {prompt.ok && prompt.roleMatch !== "exact" && prompt.roleMatch !== "trimmed"
        && prompt.roleMatch !== "older"
        ? <Note text={prompt.note} theme={theme} />
        : null}
      {!prompt.ok ? (
        <Note text="角色提示词暂未验证，可稍后刷新或展开更多信息查看诊断。" theme={theme} />
      ) : null}
      {prompt.roleName ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: size.sm, width: 88 }}>角色配置</Text>
          {profileBadge ? (
            <Badge label={profileBadge.label} tone={profileBadge.tone} theme={theme} />
          ) : (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: size.sm }}>
              {prompt.profilesError ? "暂未验证" : prompt.ok ? "未找到对应配置" : "暂未验证"}
            </Text>
          )}
        </View>
      ) : null}
      {info.daemon.ok && info.daemon.appendSystemPrompt.present ? (
        <Note text="另有服务端私人追加提示词（是否实际进入本会话无法从公共接口确认）。" theme={theme} />
      ) : null}
    </Card>
  );
}

function SkillsCard({ skills, theme }: { skills: SessionInfo["skills"]; theme: Theme }) {
  const [open, setOpen] = useState(false);
  const declared = skills.declared;
  const live = skills.live;
  const problematic = !declared.ok || !live.ok;
  let status: { label: string; tone: Tone };
  if (problematic) status = { label: "无法确认", tone: "warning" };
  else if (live.total > 0) status = { label: "正常", tone: "success" };
  else if (declared.configured && !declared.enabled) status = { label: "未启用", tone: "muted" };
  else status = { label: "无技能命令", tone: "muted" };

  const declaredCount = declared.managed.length + declared.imported.length;
  const hasList = (live.ok && live.skills.length > 0) || declaredCount > 0;
  const listLabel = open ? "收起技能列表" : "展开技能列表";

  return (
    <Card title="技能" testID="card-skills" status={status} sources={["sdk", "config"]} theme={theme}>
      <InfoRow
        label="技能命令"
        value={live.ok ? String(live.total) + " 个" : "暂未验证"}
        theme={theme}
      />
      <InfoRow
        label="技能目录"
        value={!declared.configured
          ? "未配置（由提供方原生发现）"
          : !declared.ok
            ? "暂未验证"
            : !declared.enabled
              ? "已关闭"
              : "受管 " + String(declared.managed.length) + " 个 · 已导入 " + String(declared.imported.length) + " 个（声明）"}
        theme={theme}
      />
      <Note text="只显示当前会话提供方返回的技能命令；不证明技能正文已加载。" theme={theme} />
      {live.ok && live.total === 0 ? <Note text="当前会话返回 0 个技能命令。" theme={theme} /> : null}
      {!live.ok ? <Note text="当前会话技能命令读取失败，暂未验证；可稍后刷新或展开更多信息查看诊断。" theme={theme} /> : null}
      {!declared.ok ? <Note text="技能目录声明读取失败，暂未验证；可稍后刷新或展开更多信息查看诊断。" theme={theme} /> : null}
      {hasList ? (
        <Toggle
          label={listLabel}
          accessibilityLabel={open ? "收起技能列表" : "展开技能列表"}
          onPress={() => setOpen((value) => !value)}
          theme={theme}
        />
      ) : null}
      {open ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSizes(theme).sm, fontWeight: "600" }}>
            当前会话返回
          </Text>
          {live.ok ? (
            live.skills.length > 0 ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                {live.skills.map((skill) => <Chip key={skill.name} label={skill.name} theme={theme} />)}
              </View>
            ) : (
              <Note text="当前会话未返回 skill 类命令。" theme={theme} />
            )
          ) : (
            <Note text="当前会话技能命令暂未验证。" theme={theme} />
          )}
          {declared.configured ? (
            <>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSizes(theme).sm, fontWeight: "600" }}>
                受管索引（声明，非注入）
              </Text>
              {declared.ok ? (
                declared.managed.length > 0 ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                    {declared.managed.map((skill) => (
                      <Chip
                        key={"managed-" + skill.name}
                        label={skill.name + (skill.enabled ? "" : "（已停用）")}
                        tone={skill.enabled ? theme.colors.foreground : theme.colors.foregroundMuted}
                        theme={theme}
                      />
                    ))}
                  </View>
                ) : (
                  <Note text="受管索引下暂无技能。" theme={theme} />
                )
              ) : (
                <Note text="受管索引暂未验证。" theme={theme} />
              )}
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSizes(theme).sm, fontWeight: "600" }}>
                手动导入（声明，非注入）
              </Text>
              {declared.ok ? (
                declared.imported.length > 0 ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                    {declared.imported.map((skill) => (
                      <Chip
                        key={"imported-" + skill.name}
                        label={skill.name + (skill.enabled ? "" : "（已停用）")}
                        tone={skill.enabled ? theme.colors.foreground : theme.colors.foregroundMuted}
                        theme={theme}
                      />
                    ))}
                  </View>
                ) : (
                  <Note text="暂无手动导入的技能。" theme={theme} />
                )
              ) : (
                <Note text="导入索引暂未验证。" theme={theme} />
              )}
            </>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

function McpCard({
  mcp,
  provider,
  theme,
}: {
  mcp: SessionInfo["mcp"];
  provider: string | null;
  theme: Theme;
}) {
  const { declared, captured } = mcp;
  let status: { label: string; tone: Tone };
  if (!declared.ok) status = { label: "无法确认", tone: "warning" };
  else if (captured.status === "captured") {
    const hasRequested = captured.total !== null
      ? captured.total > 0
      : captured.servers.length > 0;
    status = hasRequested
      ? { label: "已请求追加", tone: "success" }
      : captured.total === 0
        ? { label: "本次未追加", tone: "muted" }
        : { label: "总数未提供", tone: "muted" };
  } else status = { label: "无法确认", tone: "warning" };

  return (
    <Card title="MCP 服务" testID="card-mcp" status={status} sources={["config", "plugin"]} theme={theme}>
      <InfoRow
        label="已配置服务"
        value={!declared.ok
          ? "暂未验证"
          : declared.servers.length === 0 ? "未声明 MCP 服务" : String(declared.servers.length) + " 个"}
        theme={theme}
      />
      <InfoRow
        label="本次注入"
        value={captured.status === "captured"
          ? captured.total === null
            ? captured.servers.length === 0
              ? "总数未提供"
              : String(captured.servers.length) + " 个已请求追加（总数未提供）"
            : captured.total === 0
              ? "本次未追加"
              : String(captured.total) + " 个已请求追加"
                + (captured.truncated ? "（列表仅显示 " + String(captured.servers.length) + " 个）" : "")
          : "尚未捕获"}
        theme={theme}
      />
      {!declared.ok ? (
        <Note text="MCP 配置暂未确认，暂未验证；可稍后刷新或展开更多信息查看诊断。" theme={theme} />
      ) : null}
      {declared.ok && declared.error ? (
        <Note text="最近一次设置读取或更新未生效，当前仍沿用上一有效设置。" theme={theme} />
      ) : null}
      {captured.status === "unverified" ? (
        <Note text="本次会话的 MCP 注入尚未捕获，暂不能确认（不代表为空或未加载）。" theme={theme} />
      ) : null}
      {captured.status === "captured" ? (
        <Note text="仅表示本插件在本次打开时按服务与提供方追加的配置，不证明提供方已接受并加载。" theme={theme} />
      ) : null}
      {declared.ok && declared.servers.length > 0 ? (
        <View style={{ gap: 6 }}>
          {declared.servers.map((server) => {
            const enabled = server.enabled;
            const captureKnown = captured.status === "captured";
            const applicable = provider !== null && server.providers.includes(provider);
            const matched = captureKnown && applicable
              ? captured.servers.find((item) => (
                  item.id === server.id
                  && item.name === server.name
                  && item.provider === provider
                  && (item.providers.length === 0 || item.providers.includes(provider))
                ))
              : undefined;
            let devotion: string;
            if (!enabled) devotion = "已停用";
            else if (provider !== null && !applicable) devotion = "不适用于当前提供方";
            else if (!captureKnown) devotion = "注入未确认";
            else if (provider === null) devotion = "未确认";
            else if (matched) devotion = "已请求追加";
            else if (captured.truncated) devotion = "未确认（列表已截断）";
            else if (captured.total === 0) devotion = "本次未追加";
            else devotion = "未确认";
            return (
              <View key={server.id} style={{
                padding: 8,
                borderRadius: 9,
                backgroundColor: theme.colors.surface2,
                gap: 4,
              }}>
                <Text style={{ color: theme.colors.foreground, fontSize: fontSizes(theme).base, fontWeight: "600" }}>
                  {server.id}
                </Text>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSizes(theme).sm }}>
                  {enabled ? "已启用 · " + devotion : "已停用"}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}
    </Card>
  );
}

function ToolsCard({ info, theme }: { info: SessionInfo; theme: Theme }) {
  const { daemon, contributions } = info;
  const policy = daemon.providerToolPolicy;
  const opening = daemon.openingCapabilities;
  const policyDisabled = policy.declared ? (policy.disabledTools ?? []) : [];
  const openingDisabled = opening.status === "captured" ? (opening.disabledTools ?? []) : [];
  let status: { label: string; tone: Tone };
  if (!daemon.ok) status = { label: "无法确认", tone: "warning" };
  else if (daemon.tools.enabled === false || (policy.declared && policy.enabled === false)) {
    status = { label: "已关闭", tone: "muted" };
  } else if (policyDisabled.length > 0 || openingDisabled.length > 0
    || (opening.status === "captured" && opening.tools === false)) {
    status = { label: "部分受限", tone: "warning" };
  } else if (daemon.tools.enabled === true || policy.enabled === true
    || (opening.status === "captured" && opening.tools === true)) {
    status = { label: "已启用", tone: "success" };
  } else status = { label: "未声明", tone: "muted" };

  // 配置开关：daemon 全局工具开关；打开时支持：本次打开请求能力；本插件贡献：本插件实际追加。
  let globalText: string;
  if (!daemon.ok) globalText = "暂未验证";
  else globalText = boolText(daemon.tools.enabled, "已启用", "已关闭", "未声明");

  let policyText: string;
  if (!daemon.ok) policyText = "暂未验证";
  else if (!policy.declared) policyText = "未声明";
  else {
    policyText = policy.enabled === true
      ? "已声明启用"
      : policy.enabled === false ? "已声明关闭" : "已声明";
    if (policy.disabledTools !== null && policy.disabledTools.length > 0) {
      policyText += " · 禁用：" + policy.disabledTools.join("、");
    } else if (policy.enabled !== null && policy.disabledTools === null) {
      policyText += " · 禁用项未列出";
    }
  }

  let openingText: string;
  if (opening.status !== "captured") openingText = "尚未捕获";
  else {
    openingText = opening.tools === true ? "支持工具" : opening.tools === false ? "不支持工具" : "工具支持未声明";
    if (opening.disabledTools === null) openingText += " · 禁用项未列出";
    else if (opening.disabledTools.length === 0) openingText += " · 无禁用项";
    else openingText += " · 禁用：" + opening.disabledTools.join("、");
  }

  let contributionText: string;
  if (contributions.status === "stale_context") contributionText = "打开记录与当前会话不一致";
  else if (contributions.status !== "captured") contributionText = "本次会话尚未捕获";
  else if (contributions.matched === false) contributionText = "未命中受管范围";
  else if (contributions.totalTools === 0) contributionText = "本次未追加";
  else {
    contributionText = "已请求追加 " + contributions.tools.join("、");
    if (contributions.totalTools > contributions.tools.length) {
      contributionText += "（共 " + String(contributions.totalTools) + " 项，仅显示前 " + String(contributions.tools.length) + " 项）";
    }
  }

  return (
    <Card title="工具" testID="card-tools" status={status} sources={["sdk", "plugin", "config"]} theme={theme}>
      <InfoRow label="配置开关" value={globalText} theme={theme} />
      <InfoRow label="提供方策略" value={policyText} theme={theme} />
      <InfoRow label="打开时支持" value={openingText} theme={theme} />
      <InfoRow label="本插件贡献" value={contributionText} theme={theme} />
      <Note text="实际可用性未验证：0.22.4 公共接口不暴露当前会话最终加载的工具清单。" theme={theme} />
      {!daemon.ok ? <Note text={daemon.ok === false && daemon.error ? "配置读取失败，可展开更多信息查看诊断。" : "配置暂未读取。"} theme={theme} /> : null}
      {contributions.status === "captured" && contributions.truncated ? (
        <Note text="部分本插件贡献已截断，实际总数见技术细节。" theme={theme} />
      ) : null}
    </Card>
  );
}

function SessionBasicsCard({
  info,
  fallbackWorkspaceId,
  theme,
}: {
  info: SessionInfo;
  fallbackWorkspaceId?: string;
  theme: Theme;
}) {
  const agent = info.agent;
  const status = agent.ok
    ? { label: "已读取", tone: "success" as Tone }
    : { label: "无法确认", tone: "warning" as Tone };
  return (
    <Card title="会话基础" testID="card-basics" status={status} sources={["sdk"]} theme={theme}>
      <InfoRow label="模型" value={agent.ok ? (agent.model ?? "未提供") : "暂未验证"} theme={theme} />
      <InfoRow label="模式" value={agent.ok ? (agent.modeId ?? "未提供") : "暂未验证"} theme={theme} />
      <InfoRow
        label="工作区"
        value={agent.ok ? (agent.workspaceId ?? fallbackWorkspaceId ?? "未提供") : "暂未验证"}
        theme={theme}
      />
      {!agent.ok ? <Note text="会话快照暂未读取，可展开更多信息查看诊断。" theme={theme} /> : null}
    </Card>
  );
}

function DetailRow({ label, value, theme }: { label: string; value: string; theme: Theme }) {
  const size = fontSizes(theme);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", columnGap: 8, rowGap: 2 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: size.sm, width: 112 }}>{label}</Text>
      <Text style={{
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 180,
        minWidth: 0,
        color: theme.colors.foreground,
        fontSize: size.sm,
        lineHeight: size.sm + 4,
      }}>
        {value}
      </Text>
    </View>
  );
}

function DetailSection({
  title,
  theme,
  children,
}: {
  title: string;
  theme: Theme;
  children: ReactNode;
}) {
  const size = fontSizes(theme);
  return (
    <View style={{ gap: 5, paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.colors.border }}>
      <Text style={{ color: theme.colors.foreground, fontSize: size.base, fontWeight: "700" }}>{title}</Text>
      {children}
    </View>
  );
}

function DetailNote({ text, theme }: { text: string; theme: Theme }) {
  const size = fontSizes(theme);
  return (
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: size.sm, lineHeight: size.sm + 5 }}>
      {text}
    </Text>
  );
}

function Details({ info, theme }: { info: SessionInfo; theme: Theme }) {
  const agent = info.agent;
  const prompt = info.prompt;
  const daemon = info.daemon;
  const declared = info.skills.declared;
  const live = info.skills.live;
  const mcp = info.mcp;
  const contributions = info.contributions;
  const captured = contributions.status === "captured" && contributions.contextMatches !== false;
  const capturedUnknown = !captured;
  const provider = info.provider;
  const policy = daemon.providerToolPolicy;
  const opening = daemon.openingCapabilities;
  return (
    <View style={{ gap: 8 }}>
      <DetailSection title="会话基础" theme={theme}>
        <DetailRow label="采集时间" value={info.generatedAt} theme={theme} />
        <DetailRow label="读取状态" value={agent.ok ? "成功" : "失败" + (agent.error ? "：" + agent.error : "")} theme={theme} />
        <DetailRow label="会话 ID" value={agent.ok ? agent.id : "暂未验证"} theme={theme} />
        <DetailRow label="标题" value={agent.ok ? (agent.title ?? "（无标题）") : "暂未验证"} theme={theme} />
        <DetailRow label="提供方 / 模型" value={agent.ok
          ? (agent.provider ?? "未提供") + " / " + (agent.model ?? "未提供")
          : "暂未验证"} theme={theme} />
        <DetailRow label="模式 / 思考" value={agent.ok
          ? (agent.modeId ?? "未提供") + " / " + (agent.thinkingOptionId ?? "未提供")
          : "暂未验证"} theme={theme} />
        <DetailRow label="状态" value={agent.ok ? (agent.status ?? "未提供") : "暂未验证"} theme={theme} />
        <DetailRow label="目录" value={agent.ok ? (agent.cwd ?? "未提供") : "暂未验证"} theme={theme} />
        <DetailRow label="工作区" value={agent.ok ? (agent.workspaceId ?? "未提供") : "暂未验证"} theme={theme} />
        <DetailRow label="后台 / 父会话" value={agent.ok
          ? boolText(agent.background, "是", "否", "未提供") + " / " + (agent.parentAgentId ?? "无")
          : "暂未验证"} theme={theme} />
        <DetailRow label="归档" value={agent.ok ? boolText(agent.archived, "是", "否", "未提供") : "暂未验证"} theme={theme} />
        <DetailRow label="保存的提示词" value={agent.ok
          ? "存在：" + boolText(agent.persistedSystemPrompt.present, "是", "否", "未知")
            + " · 长度：" + String(agent.persistedSystemPrompt.length)
            + " · 角色：" + (agent.persistedSystemPrompt.roleName ?? "未识别")
            + " · sha256：" + (agent.persistedSystemPrompt.sha256 ?? "无")
          : "暂未验证"} theme={theme} />
        <DetailRow label="运行时" value={agent.ok
          ? (agent.runtimeInfo
            ? "模型 " + (agent.runtimeInfo.model ?? "未提供")
              + " · 模式 " + (agent.runtimeInfo.modeId ?? "未提供")
              + " · 思考 " + (agent.runtimeInfo.thinkingOptionId ?? "未提供")
            : "未提供")
          : "暂未验证"} theme={theme} />
        <DetailRow label="能力值" value={agent.ok
          ? (agent.capabilities
            ? Object.entries(agent.capabilities).map(([key, value]) => key + "=" + (value ? "是" : "否")).join("、") || "空"
            : "未提供")
          : "暂未验证"} theme={theme} />
      </DetailSection>

      <DetailSection title="角色与系统提示词" theme={theme}>
        <DetailRow label="读取状态" value={prompt.ok ? "成功" : "失败" + (prompt.error ? "：" + prompt.error : "")} theme={theme} />
        <DetailRow label="角色" value={prompt.ok
          ? (prompt.roleName ?? "未识别") + (prompt.roleKey ? "（" + prompt.roleKey + "）" : "") + " · 声明：" + (prompt.declaredRole ?? "无")
          : "暂未验证"} theme={theme} />
        <DetailRow label="匹配结果" value={prompt.ok
          ? prompt.roleMatch + "（" + (MATCH_LABEL[prompt.roleMatch] ?? "无法确认") + "）"
          : "暂未验证"} theme={theme} />
        <DetailRow label="保存形式 / 来源" value={prompt.ok ? prompt.sourceForm + " / " + prompt.roleMatchSource : "暂未验证"} theme={theme} />
        <DetailRow label="源文件" value={prompt.sourceFile
          ? prompt.sourceFile + (prompt.sourceLength !== null ? " · " + String(prompt.sourceLength) + " 字符" : "")
          : (prompt.ok ? "未定位" : "暂未验证")} theme={theme} />
        <DetailRow label="角色配置" value={prompt.profilesError
          ? "读取失败：" + prompt.profilesError
          : prompt.profile
            ? prompt.profile.id + " · " + prompt.profile.name + " · " + prompt.profile.provider
              + " · 模型 " + (prompt.profile.model ?? "未提供")
              + " · 模式 " + (prompt.profile.modeId ?? "未提供")
              + " · " + prompt.profile.match
              + (prompt.profile.systemPromptLength !== null ? " · " + String(prompt.profile.systemPromptLength) + " 字符" : "")
            : (prompt.ok ? "未找到对应配置" : "暂未验证")} theme={theme} />
        <DetailNote text={prompt.note} theme={theme} />
      </DetailSection>

      <DetailSection title="附加提示词与 daemon 配置" theme={theme}>
        <DetailRow label="配置读取状态" value={daemon.ok ? "成功" : "失败" + (daemon.error ? "：" + daemon.error : "")} theme={theme} />
        <DetailRow label="私人追加" value={daemon.ok
          ? "存在：" + boolText(daemon.appendSystemPrompt.present, "是", "否", "未知")
            + " · 长度：" + String(daemon.appendSystemPrompt.length)
            + " · sha256：" + (daemon.appendSystemPrompt.sha256 ?? "无")
          : "暂未验证"} theme={theme} />
        <DetailRow label="旧 MCP 开关" value={daemon.ok
          ? "enabled=" + boolText(daemon.mcp.enabled, "true", "false", "未声明")
            + " · injectIntoAgents=" + boolText(daemon.mcp.injectIntoAgents, "true", "false", "未声明")
          : "暂未验证"} theme={theme} />
        <DetailNote text={daemon.mcp.note} theme={theme} />
        <DetailRow label="工具总开关" value={daemon.ok ? boolText(daemon.tools.enabled) : "暂未验证"} theme={theme} />
        <DetailRow label="默认工具组" value={!daemon.ok
          ? "暂未验证"
          : Object.keys(daemon.tools.groups).length === 0
            ? "未声明"
            : Object.entries(daemon.tools.groups).map(([key, value]) => key + "=" + (value ? "开" : "关")).join("、")} theme={theme} />
        <DetailRow label="提供方策略" value={daemon.ok ? policyDetail(policy) : "暂未验证"} theme={theme} />
        <DetailRow label="打开时能力" value={daemon.ok ? openingDetail(opening) : "暂未验证"} theme={theme} />
        <DetailNote text={opening.note} theme={theme} />
        <DetailRow label="插件总开关" value={daemon.ok ? boolText(daemon.pluginsEnabled, "开", "关", "未声明") : "暂未验证"} theme={theme} />
        <DetailRow label="已知插件" value={!daemon.ok
          ? "暂未验证"
          : daemon.plugins.length === 0
            ? "无"
            : daemon.plugins.map((plugin) => plugin.id + "（" + (plugin.enabled === false ? "关" : plugin.enabled === true ? "开" : "未声明")
              + (plugin.required ? "，必需" : "") + (plugin.source ? "，" + plugin.source : "")
              + (plugin.path ? "，" + plugin.path : "") + "）").join("、")} theme={theme} />
        <DetailRow label="技能选择" value={daemon.ok
          ? (daemon.skillsSelection.mode ?? "未声明") + (daemon.skillsSelection.skills.length > 0 ? "：" + daemon.skillsSelection.skills.join("、") : "")
          : "暂未验证"} theme={theme} />
        <DetailRow label="环境变量键" value={daemon.ok ? listText(daemon.envOverrideKeys, "无") : "暂未验证"} theme={theme} />
        <DetailRow label="角色配置列表" value={!daemon.ok
          ? "暂未验证"
          : daemon.agentProfiles.length === 0
            ? "无"
            : daemon.agentProfiles.map((p) => p.id + "（" + p.name + "，" + p.provider + "，" + (p.model ?? "未提供")
              + "，" + (p.modeId ?? "未提供") + (p.systemPromptLength !== null ? "，" + String(p.systemPromptLength) + " 字符" : "") + "）").join("、")} theme={theme} />
        <DetailNote text={daemon.note} theme={theme} />
      </DetailSection>

      <DetailSection title="技能目录与命令" theme={theme}>
        <DetailRow label="目录声明" value={declared.ok
          ? "成功 · 已配置：" + (declared.configured ? "是" : "否") + " · 已启用：" + (declared.enabled ? "是" : "否")
          : "失败" + (declared.error ? "：" + declared.error : "")} theme={theme} />
        <DetailRow label="受管根" value={!declared.ok
          ? "暂未验证"
          : declared.configured ? (declared.managedRoot || "未配置") : "未配置"} theme={theme} />
        <DetailRow label="导入根" value={!declared.ok
          ? "暂未验证"
          : declared.configured ? (declared.importedRoot || "未配置") : "未配置"} theme={theme} />
        <DetailRow label="停用名单" value={declared.ok ? listText(declared.disabled, "无") : "暂未验证"} theme={theme} />
        <DetailRow label="受管技能" value={!declared.ok
          ? "暂未验证"
          : declared.managed.length === 0
            ? "无"
            : declared.managed.map((skill) => skill.name + (skill.enabled ? "" : "（停用）") + (skill.description ? "：" + skill.description : "")).join("、")} theme={theme} />
        <DetailRow label="导入技能" value={!declared.ok
          ? "暂未验证"
          : declared.imported.length === 0
            ? "无"
            : declared.imported.map((skill) => skill.name + (skill.enabled ? "" : "（停用）") + (skill.description ? "：" + skill.description : "")).join("、")} theme={theme} />
        <DetailRow label="目录错误" value={!declared.ok
          ? "受管：" + (declared.managedError ?? "未知") + " · 导入：" + (declared.importedError ?? "未知")
          : "无"} theme={theme} />
        <DetailNote text={declared.note} theme={theme} />
        <DetailRow label="实时命令" value={live.ok
          ? "成功 · 技能命令 " + String(live.total) + " 条 / 命令 " + String(live.commands.length) + " 条"
          : "失败" + (live.error ? "：" + live.error : "")} theme={theme} />
        <DetailRow label="技能命令" value={!live.ok
          ? "暂未验证"
          : live.skills.length === 0
            ? "无"
            : live.skills.map((skill) => skill.name + (skill.description ? "：" + skill.description : "")).join("、")} theme={theme} />
        <DetailRow label="全部命令" value={live.ok
          ? listText(live.commands.map((command) => command.name + (command.kind ? "（" + command.kind + "）" : "")), "无")
          : "暂未验证"} theme={theme} />
        <DetailNote text="技能命令口径：provider 返回的 skill 类命令，不证明正文加载，不推断来自插件索引；本插件只配置 MCP，不再注入技能索引。" theme={theme} />
        <DetailNote text={live.note} theme={theme} />
      </DetailSection>

      <DetailSection title="MCP 服务" theme={theme}>
        <DetailRow label="声明状态" value={mcp.declared.ok
          ? (mcp.declared.error
            ? "沿用上一有效设置（诊断：" + mcp.declared.error + "）"
            : "成功")
          : "未验证" + (mcp.declared.error ? "（诊断：" + mcp.declared.error + "）" : "")} theme={theme} />
        {mcp.declared.ok ? mcp.declared.servers.map((server) => (
          <DetailRow
            key={server.id}
            label={"服务 " + server.id}
            value={server.name
              + " · " + (server.enabled ? "已启用" : "已停用")
              + " · " + server.transport
              + " · 认证：" + (server.hasAuth ? "需要" : "无")
              + " · 提供方：" + listText(server.providers, "无")
              + " · 地址：" + (server.url
                ? server.url.scheme + "://" + server.url.host + (server.url.hasQuery ? "（含查询参数）" : "（无查询参数）")
                : "非 URL 或不可投影")}
            theme={theme}
          />
        )) : <DetailRow label="声明服务" value="暂未验证" theme={theme} />}
        <DetailNote text={mcp.declared.note} theme={theme} />
        <DetailRow label="本次捕获" value={mcp.captured.status === "captured"
          ? "已捕获 · 实际追加："
            + (mcp.captured.total === null ? "总数未提供" : String(mcp.captured.total) + " 个")
            + (mcp.captured.truncated ? "（列表仅保留 " + String(mcp.captured.servers.length) + " 个）" : "")
          : "尚未捕获 · 暂未验证"} theme={theme} />
        <DetailRow label="本次目标" value={mcp.captured.status === "captured"
          ? listText(mcp.captured.servers.map((item) => (
              (item.id ?? "未知归属") + " → " + item.name
              + "（" + (item.provider ?? "提供方未记录")
              + (item.providers.length > 0 ? "：" + item.providers.join("/") : "") + "）"
            )), "本次未追加")
          : "暂未验证"} theme={theme} />
        <DetailNote text={mcp.captured.note} theme={theme} />
      </DetailSection>

      <DetailSection title="工具、贡献与提供方" theme={theme}>
        <DetailRow label="贡献状态" value={contributions.status
          + " · 命中受管：" + boolText(contributions.matched, "是", "否", "未捕获")
          + " · 上下文相符：" + boolText(contributions.contextMatches, "是", "否", "未捕获")
          + " · 较早记录：" + (contributions.status === "unverified" && !contributions.capturedAt
            ? "未捕获"
            : contributions.stale ? "是" : "否")} theme={theme} />
        <DetailRow label="捕获信息" value={capturedUnknown
          ? (contributions.status === "unverified" && !contributions.capturedAt
            ? "尚未捕获"
            : "时间：" + (contributions.capturedAt ?? "无")
              + " · 提供方：" + (contributions.provider ?? "无")
              + " · 工作区：" + (contributions.workspaceId ?? "无")
              + " · 原因：" + (contributions.reason ?? "无")
              + " · 目的：" + (contributions.purpose ?? "无"))
          : "时间：" + (contributions.capturedAt ?? "无")
            + " · 提供方：" + (contributions.provider ?? "无")
            + " · 工作区：" + (contributions.workspaceId ?? "无")
            + " · 原因：" + (contributions.reason ?? "无")
            + " · 目的：" + (contributions.purpose ?? "无")} theme={theme} />
        <DetailRow label="贡献提示词" value={capturedUnknown
          ? "暂未验证"
          : "总数 " + String(contributions.totalPrompt)
            + " · " + (contributions.appendSystemPrompt.length === 0
              ? "无"
              : contributions.appendSystemPrompt.map((item) => "长度 " + String(item.length) + " / sha256 " + (item.sha256 ?? "无")).join("；"))
            + " · 已截断：" + (contributions.truncated ? "是" : "否")} theme={theme} />
        <DetailRow label="贡献 MCP" value={capturedUnknown
          ? "暂未验证"
          : "总数 " + String(contributions.totalMcpServers)
            + " · " + listText(contributions.mcpServers.map((item) => (
                (item.id ?? "未知归属") + " → " + item.name
                + "（" + (item.provider ?? "提供方未记录") + "）"
              )), "无")
            + (contributions.totalMcpServers > contributions.mcpServers.length
              ? "（列表仅保留 " + String(contributions.mcpServers.length) + " 个）"
              : "")} theme={theme} />
        <DetailRow label="贡献工具" value={capturedUnknown
          ? "暂未验证"
          : "总数 " + String(contributions.totalTools)
            + " · " + listText(contributions.tools, "无")
            + (contributions.totalTools > contributions.tools.length
              ? "（列表仅保留 " + String(contributions.tools.length) + " 个）"
              : "")} theme={theme} />
        <DetailNote text={contributions.note} theme={theme} />
        <DetailRow label="提供方读取" value={provider.ok ? "成功" : "失败" + (provider.error ? "：" + provider.error : "")} theme={theme} />
        <DetailRow label="提供方条目" value={!provider.ok
          ? "暂未验证"
          : provider.catalog
            ? "found=" + (provider.catalog.found ? "true" : "false")
              + " · provider=" + provider.catalog.provider
              + " · status=" + provider.catalog.status
              + " · enabled=" + (provider.catalog.enabled ? "true" : "false")
              + " · source=" + (provider.catalog.source ?? "无")
              + " · label=" + (provider.catalog.label ?? "无")
              + " · error=" + (provider.catalog.error ?? "无")
              + " · models=" + String(provider.catalog.modelsCount)
              + " · modes=" + listText(provider.catalog.modes, "无")
              + " · defaultMode=" + (provider.catalog.defaultModeId ?? "无")
              + " · launchWrap=" + boolText(provider.catalog.launchWrap, "true", "false", "null")
            : "未提供"} theme={theme} />
        <DetailRow label="提供方能力" value={!provider.ok
          ? "暂未验证"
          : provider.capabilities
            ? provider.capabilities.source + "：" + (Object.entries(provider.capabilities.values)
              .map(([key, value]) => key + "=" + (value ? "是" : "否")).join("、") || "空")
            : "未提供"} theme={theme} />
        <DetailNote text={provider.note} theme={theme} />
      </DetailSection>

      <DetailSection title="说明与证据层级" theme={theme}>
        <DetailNote text="证据层级：配置声明来自 daemon 配置、受信 agent-setup.json 与插件设置；本插件贡献来自 agent.open.before hook 本次打开实际返回的增量；最终可核对结果来自 0.22.4 官方 SDK 快照与命令接口。" theme={theme} />
        <DetailNote text="0.22.4 公共 API 不暴露最终合成后的完整提示词、daemon 私人追加是否实际进入当前会话、MCP 是否被提供方接受并加载，以及其它插件的工具清单；未暴露项不冒充已加载。" theme={theme} />
        <DetailNote text="旧 mcp.enabled 仅作兼容配置，不据此证明第三方 MCP 已加载。本插件贡献中的工具与 MCP 目标仅表示本插件本次打开增量。" theme={theme} />
      </DetailSection>
    </View>
  );
}

function policyDetail(policy: SessionInfo["daemon"]["providerToolPolicy"]): string {
  if (!policy.declared) {
    return "提供方：" + (policy.provider ?? "无") + " · 未声明 paseoTools 策略 · " + policy.note;
  }
  const switchText = policy.enabled === true
    ? "已开启"
    : policy.enabled === false ? "已关闭" : "仅声明（未写开关）";
  return "提供方：" + (policy.provider ?? "无")
    + " · 策略：" + switchText
    + " · 禁用工具=" + (policy.disabledTools === null ? "未列出" : listText(policy.disabledTools, "无"))
    + " · " + policy.note;
}

function openingDetail(opening: SessionInfo["daemon"]["openingCapabilities"]): string {
  if (opening.status !== "captured") {
    return "尚未捕获 · 提供方：" + (opening.provider ?? "无")
      + " · 工作区：" + (opening.workspaceId ?? "无")
      + " · 打开时能力暂未验证";
  }
  return "已捕获 · 时间：" + (opening.capturedAt ?? "无")
    + " · 提供方：" + (opening.provider ?? "无")
    + " · 工作区：" + (opening.workspaceId ?? "无")
    + " · 工具：" + boolText(opening.tools, "支持", "不支持", "未声明")
    + " · 禁用工具：" + (opening.disabledTools === null ? "未列出" : listText(opening.disabledTools, "无"))
    + " · 追加提示词：" + boolText(opening.appendSystemPrompt, "支持", "不支持", "未声明")
    + " · MCP：" + boolText(opening.mcpServers, "支持", "不支持", "未声明");
}

function SessionInfoBody({
  info,
  fallbackWorkspaceId,
  theme,
}: {
  info: SessionInfo;
  fallbackWorkspaceId?: string;
  theme: Theme;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const alerts = useMemo(() => buildAlerts(info), [info]);
  return (
    <>
      <Alerts alerts={alerts} theme={theme} />
      <PromptCard info={info} theme={theme} />
      <SkillsCard skills={info.skills} theme={theme} />
      <McpCard mcp={info.mcp} provider={info.agent.ok ? info.agent.provider : null} theme={theme} />
      <ToolsCard info={info} theme={theme} />
      <SessionBasicsCard info={info} fallbackWorkspaceId={fallbackWorkspaceId} theme={theme} />
      <Card title="更多信息与技术细节" testID="card-details" theme={theme}>
        <Toggle
          label={detailsOpen ? "收起更多信息与技术细节" : "展开更多信息与技术细节"}
          accessibilityLabel={detailsOpen ? "收起更多信息与技术细节" : "展开更多信息与技术细节"}
          onPress={() => setDetailsOpen((value) => !value)}
          theme={theme}
        />
        {detailsOpen ? <Details info={info} theme={theme} /> : null}
      </Card>
    </>
  );
}

function SessionInfoView({
  theme,
  layout,
  agentId,
  workspaceId,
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
  const [error, setError] = useState<string | null>(null);
  const [errorDetailsOpen, setErrorDetailsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const size = fontSizes(theme);

  const requestSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const value = await rpc({ agentId });
      if (seq !== requestSeq.current) return;
      setInfo(value);
      setError(null);
    } catch {
      if (seq !== requestSeq.current) return;
      setInfo(null);
      setError("session_info_rpc_failed");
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
          <Note text="暂时无法读取当前会话信息。可稍后点击重试；若持续失败，请展开诊断信息。" theme={theme} />
          <Toggle
            label={errorDetailsOpen ? "收起诊断信息" : "查看诊断信息"}
            accessibilityLabel={errorDetailsOpen ? "收起诊断信息" : "查看诊断信息"}
            onPress={() => setErrorDetailsOpen((value) => !value)}
            theme={theme}
          />
          {errorDetailsOpen ? <Diagnostic code={error} theme={theme} /> : null}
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
    return <SessionInfoBody info={info} fallbackWorkspaceId={workspaceId} theme={theme} />;
  }, [error, errorDetailsOpen, info, load, loading, theme, workspaceId]);

  return (
    <ScrollView
      style={{ backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding, gap: 10 }}
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", columnGap: 8, rowGap: 6 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: size.title, fontWeight: "700", flexShrink: 1 }}>
            当前会话信息
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: size.sm }}>
            {info ? "按「角色 → 技能 → MCP → 工具 → 会话」查看" : "读取当前会话装配与配置声明"}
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
