import type { PluginServerContext } from "@getpaseo/plugin/server";
import { cumulativeUsageRpc, turnOutputRpc } from "../../shared/metrics/cumulative";
import { metricsSettings } from "../../shared/metrics/settings";
import { workspaceScopeRpc, workspaceSettingsSubscription } from "../../shared/metrics/scope";
import {
  createCumulativeHandler,
  createScopeSubscriptionHandler,
  createTurnOutputHandler,
  disabledCumulative,
  workspaceScope,
} from "./cumulative";
import { trackSwitch } from "../toolbox-switches";

const OFF_SCOPE = { enabled: false, workspaceIds: [], allWorkspaces: false, codexHomeConfigured: false, error: null };

/**
 * Workspace usage. Handlers and the scope subscription are registered once; a
 * closed master switch answers from shapes that read no rollout data, so a
 * stopped module never touches the Codex or Claude data roots.
 */
export function createWorkspaceMetrics(server: PluginServerContext) {
  const settings = server.registerSettings(metricsSettings);
  const metricsSwitch = trackSwitch(settings, (values) => values.enabled === true);
  const cumulative = createCumulativeHandler(settings);
  const turnOutput = createTurnOutputHandler(settings);
  const scopeSubscription = createScopeSubscriptionHandler(settings);

  server.handle(cumulativeUsageRpc, (input, context) =>
    metricsSwitch.enabled() ? cumulative(input, context) : disabledCumulative(input.workspaceId));
  server.handle(turnOutputRpc, (input, context) =>
    metricsSwitch.enabled()
      ? turnOutput(input, context)
      : { outputTokens: null, elapsedMs: null, firstTokenMs: null, reason: "scope" as const, source: null });
  server.handle(workspaceScopeRpc, async () =>
    metricsSwitch.enabled() ? workspaceScope(settings) : OFF_SCOPE);
  server.handle(workspaceSettingsSubscription, (input, context) =>
    metricsSwitch.enabled() ? scopeSubscription(input, context) : closedScope(context));

  return { name: "metrics" as const, switch: metricsSwitch, start() {}, stop() {} };
}

/** Off: one event says so and the stream ends without watching settings. */
async function closedScope(context: { push(event: typeof OFF_SCOPE): Promise<void> }) {
  await context.push(OFF_SCOPE);
}
