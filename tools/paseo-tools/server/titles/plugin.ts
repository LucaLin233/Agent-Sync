import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  applyTitlePreviewRpc,
  listWorkspaceSessionsRpc,
  reconcileRpc,
  regenerationStatusRpc,
  startRegenerationRpc,
  titleCatalogRpc,
} from "../../shared/titles/rpc";
import { listTitleProviderOptions } from "./provider";
import { CHINESE_TITLES_SETTINGS } from "../../shared/titles/settings";
import { listAgentIdsViaCli, listProjectIdsViaCli, listWorkspaceIdsViaCli } from "./cli";
import { ChineseTitlesEngine } from "./engine";
import { trackSwitch } from "../toolbox-switches";

/**
 * Chinese titles behind one lazy engine. The hooks and RPCs are registered once
 * when the plugin loads — the daemon records hook names at startup — but every
 * one of them is a thin wrapper that does nothing while the master switch is
 * off. Turning the switch off disposes the engine, which cancels its timers and
 * any running regeneration job so a stopped module never writes a late title.
 */
export function createChineseTitles(server: PluginServerContext) {
  const settings = server.registerSettings(CHINESE_TITLES_SETTINGS);
  const titlesSwitch = trackSwitch(settings, (values) => values.enabled === true);
  let engine: ChineseTitlesEngine | null = null;

  const start = () => {
    // `server.paseo` is the plugin's long-lived service-account client. RPC
    // handlers receive a caller-scoped `context.paseo` that 0.23.0 disposes
    // when the handler returns, so timers and background work must use this.
    const current = engine ?? new ChineseTitlesEngine(settings, { longLivedPaseo: server.paseo });
    engine = current;
    current.startCliPolling();
    // The server contribution has no PaseoApi at load. Baseline through the
    // official CLI when possible; otherwise the first hook/RPC does it.
    void (async () => {
      const state = await settings.read();
      // A stop or immediate restart while the settings read was pending must
      // not launch the three CLI baseline queries for the old instance.
      if (engine !== current || state.status !== "ready") return;
      const [projects, workspaces, agents] = await Promise.all([
        listProjectIdsViaCli(state.values),
        listWorkspaceIdsViaCli(state.values),
        listAgentIdsViaCli(state.values),
      ]);
      if (engine !== current) return;
      if (projects && workspaces && agents) {
        await current.initializeFromCli(projects, workspaces, agents);
      }
    })().catch(() => undefined);
  };

  const stop = () => {
    const current = engine;
    engine = null;
    if (current) void current.dispose();
  };

  server.addHook("workspace.create.before", async ({ request }) => {
    const seed = await engine?.workspaceTitleSeed(request);
    if (!seed) return;
    return { ...request, title: seed.title, metadata: seed.metadata };
  });
  server.addHook("workspace.create.after", async ({ workspace }, context) => {
    await engine?.onWorkspaceCreated(workspace, context.paseo);
  });
  server.addHook("agent.create.after", async ({ agent }, context) => {
    // One instance for both calls: a switch-off during `usePaseo` may have
    // disposed it, and `onAgentCreated` then checks that same instance.
    const current = engine;
    if (!current) return;
    await current.usePaseo(context.paseo);
    await current.onAgentCreated(agent.id, context.paseo);
  });
  server.addHook("agent.turn.before", async ({ agent, turnId }, context) => {
    await engine?.onTurnBefore(agent.id, turnId, context.paseo);
  });
  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, context) => {
    // Only a completed turn is evidence of a finished answer; a failed or
    // canceled turn must not spend the session's one retry.
    await engine?.onTurnAfter(agent.id, turnId, context.paseo, outcome?.kind === "completed");
  });

  server.handle(reconcileRpc, async (_input, { paseo }) =>
    engine ? engine.reconcile(paseo) : { ok: false, projects: 0, workspaces: 0, agents: 0 });
  server.handle(listWorkspaceSessionsRpc, async ({ workspaceId }, { paseo }) => ({
    sessions: engine ? await engine.listWorkspaceSessions(workspaceId, paseo) : [],
  }));
  // The start call only registers the job, so it returns well inside the
  // daemon's 30 s RPC transport. The panel then polls the job state.
  server.handle(startRegenerationRpc, async ({ workspaceId, agentId, scope, previewOnly }, { paseo }) =>
    engine
      ? engine.startRegeneration(workspaceId, paseo, agentId, scope, previewOnly === true)
      : { status: "error" as const, reason: "disabled" });
  server.handle(applyTitlePreviewRpc, async (input, { paseo }) => {
    if (!engine) return { status: "error" as const, reason: "disabled", workspaceUpdated: false, sessionUpdated: false };
    const { title, ...preview } = input;
    return engine.applyPreview(paseo, { ...preview, title });
  });
  server.handle(regenerationStatusRpc, async (input) =>
    engine ? engine.regenerationStatus(input) : { status: "unknown" as const });
  // The catalog is a read-only view of the daemon's providers. When the module
  // is off it returns an empty list without querying providers; when it is on
  // it can answer even before the engine has finished starting.
  server.handle(titleCatalogRpc, async (_input, { paseo }) => {
    const state = await settings.read();
    if (state.status !== "ready" || state.values.enabled !== true) return { providers: [] };
    return listTitleProviderOptions(paseo);
  });

  titlesSwitch.watch((enabled) => (enabled ? start() : stop()));

  return { name: "titles" as const, switch: titlesSwitch, start, stop };
}
