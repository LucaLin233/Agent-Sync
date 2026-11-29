import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { ScrollView } from "react-native";
import { SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { ChineseTitlesSettingsScreen } from "./titles/settings";
import { WorkspaceMetricsSettings } from "./metrics/settings";
import { SettingsScreen as HostMonitorSettings } from "./monitor/settings-screen";

/**
 * Settings → Plugins → 工具箱: one page for all three modules. Each keeps its own
 * host-scoped document and its own controls; the switch at the top of each
 * section stops the module's background work and its interface entries.
 */
export function ToolboxSettings(props: PluginSurfaceProps) {
  return (
    <ScrollView contentContainerStyle={{ gap: 16, paddingBottom: 24 }}>
      <SettingsSection title="Paseo 工具箱">
        <SettingsCard>
          <SettingsRow
            label="三项功能共用一个插件"
            hint="每个开关只作用于当前 daemon 的这一份安装；关闭后不再注册对应界面入口，并停止该模块的后台工作。"
          />
        </SettingsCard>
      </SettingsSection>
      <ChineseTitlesSettingsScreen {...props} />
      <WorkspaceMetricsSettings {...props} />
      <HostMonitorSettings {...props} />
    </ScrollView>
  );
}
