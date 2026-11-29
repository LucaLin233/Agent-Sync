import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ToolboxSettings } from "./client/settings";
import { startChineseTitles } from "./client/titles/module";
import { startWorkspaceMetrics } from "./client/metrics/module";
import { startHostMonitor } from "./client/monitor/module";
import { toolboxSwitchesSubscription, type ToolboxSwitches } from "./shared/toolbox";

/** One starter per module; a module starts once and its cleanup stops it. */
const STARTERS = {
  titles: startChineseTitles,
  metrics: startWorkspaceMetrics,
  monitor: startHostMonitor,
} as const;

type ModuleName = keyof typeof STARTERS;

/**
 * The daemon registers hook and method names when the plugin loads, so the
 * server side keeps its registrations and checks the switch per call. The app
 * side has no such limit: each module starts only while its switch is on, and
 * stopping it releases its timer, subscriptions and UI entries.
 *
 * The settings page is always present — it is where the switches are turned on.
 */
export default function contribute(client: PluginClientContext) {
  const running = new Map<ModuleName, () => void>();
  let disposed = false;

  const sync = (switches: ToolboxSwitches) => {
    if (disposed) return;
    for (const name of Object.keys(STARTERS) as ModuleName[]) {
      const active = running.has(name);
      if (switches[name] && !active) {
        running.set(name, STARTERS[name](client));
      } else if (!switches[name] && active) {
        running.get(name)?.();
        running.delete(name);
      }
    }
  };

  const switches = client.subscribe(toolboxSwitchesSubscription, {}, (event) => sync(event));

  const removeSettings = client.addSettingsScreen({
    id: "toolbox-settings",
    title: "Paseo 工具箱",
    icon: "Wrench",
    Component: ToolboxSettings,
  });

  return () => {
    disposed = true;
    switches();
    removeSettings();
    for (const stop of running.values()) stop();
    running.clear();
  };
}
