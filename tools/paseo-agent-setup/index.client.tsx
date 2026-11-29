import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AgentSetupSettings } from "./client/settings";

export default function contribute(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: "paseo-agent-setup",
    title: "Paseo 统一会话装配",
    icon: "Settings",
    Component: AgentSetupSettings,
  });
}
