import type { PluginServerContext } from "@getpaseo/plugin/server";
import { toolboxSwitchesSubscription } from "./shared/toolbox";
import { createChineseTitles } from "./server/titles/plugin";
import { createWorkspaceMetrics } from "./server/metrics/plugin";
import { createHostMonitor } from "./server/monitor/plugin";

/**
 * One plugin for the three former tools. Every hook, RPC and subscription is
 * registered here once, because the daemon records their names when the plugin
 * loads; each handler then checks its module's host-scoped master switch, and
 * the switch stream starts and stops that module's own background work.
 */
export default function contribute(server: PluginServerContext) {
  const modules = [createChineseTitles(server), createWorkspaceMetrics(server), createHostMonitor(server)];
  const state = () => ({
    titles: modules[0].switch.enabled(),
    metrics: modules[1].switch.enabled(),
    monitor: modules[2].switch.enabled(),
  });

  server.handle(toolboxSwitchesSubscription, async (input, context) => {
    // `attempt` only changes a client's subscription identity after a drop.
    void input;
    // Watch and abort handling come first: a toggle during the snapshot push
    // is not lost, and an already-aborted signal never waits for one. The
    // initial snapshot is pushed once below; the watches only report changes.
    const unsubscribers = modules.map((module) =>
      module.switch.watch(() => void context.push(state()), { immediate: false }),
    );
    try {
      await context.push(state());
      if (context.signal.aborted) return;
      await new Promise<void>((resolve) => context.signal.addEventListener("abort", () => resolve(), { once: true }));
    } finally {
      for (const unsubscribe of unsubscribers) unsubscribe();
    }
  });

  return () => {
    for (const module of modules) module.stop();
  };
}
