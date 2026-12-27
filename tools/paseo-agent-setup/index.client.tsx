import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AgentSetupSettings } from "./client/settings";
import { SessionInfoPill } from "./client/session-info";

export default function contribute(client: PluginClientContext) {
  const stopSettings = client.addSettingsScreen({
    id: "paseo-agent-setup",
    title: "Paseo 统一会话装配",
    icon: "Settings",
    Component: AgentSetupSettings,
  });
  const stopPill = client.addComposerPillItem({
    id: "current-session-info",
    title: "当前会话信息",
    Component: SessionInfoPill,
  });
  return () => {
    stopPill();
    stopSettings();
  };
}
