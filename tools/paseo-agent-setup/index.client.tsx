import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AgentSetupSettings } from "./client/settings";
import { SessionInfoNativePanel, SessionInfoPill } from "./client/session-info";
import { installPluginFonts } from "./client/web";
import { RoleGuardComposerMarker } from "./client/role-guard";
import { addDispatchShortcutHeaderButtons } from "./client/dispatch-shortcut";

export default function contribute(client: PluginClientContext) {
  const stopFonts = installPluginFonts();
  const stopSettings = client.addSettingsScreen({
    id: "paseo-agent-setup",
    title: "Paseo 统一会话装配",
    icon: "Settings",
    Component: AgentSetupSettings,
  });
  const stopRoleMarker = client.addComposerItem?.({
    id: "role-guard-marker",
    Component: RoleGuardComposerMarker,
  });
  const stopPill = client.addComposerPillItem({
    id: "current-session-info",
    title: "当前会话信息",
    Component: SessionInfoPill,
  });
  const stopDispatchShortcut = addDispatchShortcutHeaderButtons(client);
  const stopPanel = client.addAgentPanel({
    id: "current-session-info",
    title: "当前会话信息",
    icon: "Info",
    minWidth: 320,
    Component: SessionInfoNativePanel,
  });
  return () => {
    stopFonts();
    stopDispatchShortcut();
    stopPanel();
    stopPill();
    stopRoleMarker?.();
    stopSettings();
  };
}
