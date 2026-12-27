import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ToolboxSettings } from "./client/settings";
import { startChineseTitles } from "./client/titles/module";
import { startWorkspaceMetrics } from "./client/metrics/module";
import { startHostMonitor } from "./client/monitor/module";
import { toolboxSwitchesSubscription, type ToolboxSwitches } from "./shared/toolbox";
import { createSubscriptionRetry } from "./client/metrics/subscription-retry";
import { installPluginFonts } from "./client/web";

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
  const stopFonts = installPluginFonts();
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

  // The host releases a subscription on an explicit close or an initial
  // rejection and does not reopen it; only plain transport reconnects are
  // restored by its owned observer. Reuse the shared backoff on onClosed only,
  // releasing the old handle before opening a new attempt identity.
  let releaseSwitches: (() => void) | null = null;
  let attempt = 0;
  const retry = createSubscriptionRetry({
    schedule(callback, delayMs) {
      const timer = setTimeout(callback, delayMs);
      return { cancel: () => clearTimeout(timer) };
    },
    retry() {
      attempt += 1;
      openSwitches();
    },
  });
  const openSwitches = () => {
    if (disposed) return;
    releaseSwitches?.();
    releaseSwitches = null;
    const handle = client.subscribe(
      toolboxSwitchesSubscription,
      { attempt },
      (event) => {
        retry.opened();
        sync(event);
      },
      {
        onClosed: () => {
          if (!disposed) retry.closed();
        },
      },
    );
    releaseSwitches = () => {
      handle();
    };
  };
  openSwitches();

  const removeSettings = client.addSettingsScreen({
    id: "toolbox-settings",
    title: "Paseo 工具箱",
    icon: "Wrench",
    Component: ToolboxSettings,
  });

  return () => {
    stopFonts();
    disposed = true;
    retry.dispose();
    releaseSwitches?.();
    releaseSwitches = null;
    removeSettings();
    for (const stop of running.values()) stop();
    running.clear();
  };
}
