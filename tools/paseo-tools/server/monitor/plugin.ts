import type { PluginServerContext } from "@getpaseo/plugin/server";
import { hostResourcesRpc } from "../../shared/monitor/contract";
import { monitorSettings } from "../../shared/monitor/settings";
import { applySettings, emptyReading, readHostResources, stopSampler } from "./sample";
import { trackSwitch } from "../toolbox-switches";

/**
 * Host resources. The RPC is registered once; while the master switch is off
 * it answers an empty reading and the sampling loop is stopped, so a closed
 * module neither samples nor keeps a timer alive.
 */
export function createHostMonitor(server: PluginServerContext) {
  const settings = server.registerSettings(monitorSettings);
  const monitorSwitch = trackSwitch(settings, (values) => values.enabled);

  const apply = (state: Awaited<ReturnType<typeof settings.read>>) => {
    if (state.status !== "ready" || !state.values.enabled) return;
    applySettings({ intervalMs: state.values.intervalMs });
  };
  void settings.read().then(apply).catch(() => undefined);
  settings.subscribe((state) => apply(state));

  server.handle(hostResourcesRpc, (input, context) =>
    monitorSwitch.enabled() ? readHostResources(input, context) : emptyReading());

  monitorSwitch.watch((enabled) => {
    if (enabled) return;
    stopSampler();
  });

  return {
    name: "monitor" as const,
    switch: monitorSwitch,
    start() {
      // The loop is demand-driven: the first RPC read starts it.
    },
    stop() {
      stopSampler();
    },
  };
}
