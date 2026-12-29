import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  applyTitlePreviewRpc,
  listWorkspaceSessionsRpc,
  reconcileRpc,
  regenerationCallerSubscription,
  regenerationStatusRpc,
  startRegenerationRpc,
  titleCatalogRpc,
} from "../../shared/titles/rpc";
import { listTitleProviderOptions } from "./provider";
import { CHINESE_TITLES_SETTINGS } from "../../shared/titles/settings";
import { listAgentIdsViaCli, listProjectIdsViaCli, listWorkspaceIdsViaCli } from "./cli";
import { ChineseTitlesEngine } from "./engine";
import { trackSwitch } from "../toolbox-switches";
import {
  CallerLeaseRegistry,
  callerKey,
  checkPermissions,
  isDeniedError,
  type CallerLease,
  type PermissionOutcome,
} from "./caller.ts";
import { isAuthorizationSuccess, type AuthorizationResult, type AuthorizationTarget } from "./regenerate.ts";
import type { PaseoApi } from "./paseo-types";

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
  // One live caller-scoped client per subscribed panel. Paseo 0.23.0 keeps a
  // subscription's client alive until release/disconnect/plugin stop; that
  // client is the manual chain's only credential and scope source.
  const leases = new CallerLeaseRegistry();

  const start = () => {
    // `server.paseo` is the plugin's long-lived service-account client. RPC
    // handlers receive a caller-scoped `context.paseo` that 0.23.0 disposes
    // when the handler returns, so timers and background work must use this.
    const current = engine ?? new ChineseTitlesEngine(settings, { longLivedPaseo: server.paseo });
    engine = current;
    current.startCliPolling();
    // Baseline through the official CLI when possible; otherwise the first
    // hook/RPC does it.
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
    // The panel's subscription outlives a module switch: keep its lease so a
    // restarted engine accepts it, while disposing the old engine cancels its
    // own in-flight jobs. A released subscription still invalidates its jobs
    // through the lease activity probe bound at start.
    if (current) void current.dispose();
  };

  // Keeps the calling account's scoped Paseo client alive while the panel is
  // mounted. The subscription ends (signal aborts) on panel close, disconnect
  // or plugin stop; jobs then lose their caller client and cannot widen.
  server.handle(regenerationCallerSubscription, async (input, context) => {
    const lease: CallerLease = {
      paseo: context.paseo,
      account: context.account as CallerLease["account"],
      origin: context.origin as CallerLease["origin"],
    };
    const key = callerKey(lease.account, lease.origin);
    const registered = leases.add(key, lease);
    const cleanup = () => registered.release();
    context.signal.addEventListener("abort", cleanup, { once: true });
    try {
      await context.push({ ready: true, attempt: input.attempt ?? 0 });
    } catch {
      cleanup();
    }
    if (context.signal.aborted) cleanup();
    return cleanup;
  });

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

  const intersectPermissions = (
    a: readonly string[] | undefined,
    b: readonly string[] | undefined,
  ): readonly string[] | undefined => {
    if (!a) return b;
    if (!b) return a;
    const allowed = new Set(b);
    return a.filter((permission) => allowed.has(permission));
  };

  const manualPaseo = (
    account: { id: string; permissions: readonly string[] } | undefined,
    origin: { sessionId?: string } | undefined,
    handlerPaseo: Parameters<typeof checkPermissions>[0],
    requireLease = false,
  ) => {
    const key = callerKey(account, origin);
    const lease = leases.get(key);
    if (requireLease && !lease) return null;
    if (requireLease && lease) {
      // The background job keeps the subscription's long-lived client, but
      // its permission ceiling is the intersection of the current RPC's
      // caller snapshot and the subscription's own snapshot. A stale wider
      // lease after a reconnect must not widen a narrowed current call.
      return {
        key,
        paseo: lease.paseo,
        lease,
        permissions: intersectPermissions(account?.permissions, lease.account.permissions),
        accountId: account?.id,
        sessionId: origin?.sessionId,
      };
    }
    // Status queries and explicit apply run inside this RPC handler, so they
    // use the current handler's caller-scoped client and permissions directly.
    return {
      key,
      paseo: handlerPaseo,
      permissions: account?.permissions,
      accountId: account?.id,
      sessionId: origin?.sessionId,
    };
  };

  const permissionFailure = (outcome: PermissionOutcome): string | null => {
    if (outcome === "allowed") return null;
    return outcome === "denied" ? "permission_denied" : "read_failed";
  };

  // Verifies the caller's current effective permissions AND that the target
  // is visible under its live scope. Re-run before every write and before a
  // status result is delivered, so a permission revocation or scope change
  // during a background job is observed.
  const accessCheck = (
    paseo: Parameters<typeof checkPermissions>[0],
    permissions: readonly string[] | undefined,
    accountId: string | undefined,
    required: readonly string[],
    workspaceId: string,
    agentId?: string,
  ) => async (agentIdOverride?: string, writeTarget?: AuthorizationTarget): Promise<AuthorizationResult> => {
    const authFailure = permissionFailure(await checkPermissions(paseo, permissions, required, accountId));
    if (authFailure) return authFailure === "permission_denied" ? "permission_denied" : "read_failed";
    const effectiveAgentId = agentIdOverride ?? agentId;
    try {
      // The snapshot of the target being written is read last: a session write
      // validates the workspace first and the session last, a workspace write
      // validates the session first and the workspace last, so a rename that
      // lands during either refresh is still observed by the write comparison.
      const workspaceFirst = writeTarget !== "workspace";
      let workspace: Awaited<ReturnType<ReturnType<PaseoApi["workspaces"]["ref"]>["refresh"]>> | undefined;
      let agentSnapshot: Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>> | undefined;
      const readWorkspace = async () => {
        workspace = await paseo.workspaces.ref(workspaceId).refresh();
        if (!workspace || workspace.archivingAt) return "workspace_not_found" as const;
        return null;
      };
      const readAgent = async () => {
        if (!effectiveAgentId) return null;
        agentSnapshot = await paseo.agents.ref(effectiveAgentId).refresh();
        const agent = agentSnapshot?.agent;
        if (!agent || agent.workspaceId !== workspaceId || agent.archivedAt) return "session_not_found" as const;
        return null;
      };
      if (workspaceFirst) {
        const workspaceFailure = await readWorkspace();
        if (workspaceFailure) return workspaceFailure;
        if (effectiveAgentId) {
          const agentFailure = await readAgent();
          if (agentFailure) return agentFailure;
        }
      } else {
        if (effectiveAgentId) {
          const agentFailure = await readAgent();
          if (agentFailure) return agentFailure;
        }
        const workspaceFailure = await readWorkspace();
        if (workspaceFailure) return workspaceFailure;
      }
      if (!workspace) return "workspace_not_found";
      if (effectiveAgentId && !agentSnapshot) return "session_not_found";
      return {
        ok: true,
        snapshot: {
          workspace,
          ...(agentSnapshot ? { agent: agentSnapshot } : {}),
        },
      };
    } catch (error) {
      return isDeniedError(error) ? "permission_denied" : "read_failed";
    }
  };

  server.handle(listWorkspaceSessionsRpc, async ({ workspaceId }, { paseo }) => {
    if (!engine) return { outcome: "read_failed" as const, sessions: [] };
    return await engine.listWorkspaceSessionsView(workspaceId, paseo);
  });

  // The start call only registers the job, so it returns well inside the
  // daemon's 30 s RPC transport. The panel then polls the job state. In
  // Paseo 0.23.0 a caller-scoped client is disposed when the handler returns,
  // so the job uses the caller's live subscription client, never server.paseo.
  server.handle(startRegenerationRpc, async ({ workspaceId, agentId, scope, previewOnly }, { paseo, account, origin }) => {
    // Pin the engine instance at the RPC entry: the checks below await the
    // caller's permissions and target reads. A close/restart during those
    // awaits must not let this handler register a job on the new instance.
    const current = engine;
    if (!current) return { status: "error" as const, reason: "disabled" };
    const stillCurrent = () => engine === current && current.isActive();
    const wantsWorkspace = (scope ?? "workspace") !== "session";
    const wantsSession = (scope ?? "workspace") !== "workspace";
    // Background work outlives this RPC, so it must use the caller's live
    // subscription client; the handler client is disposed on return.
    const caller = manualPaseo(account, origin, paseo, true);
    if (!caller) return { status: "error" as const, reason: "caller_unavailable" };
    // The naming helper creates and archives a background workspace and agent
    // (workspace.manage + workspace.write) and every manual read needs
    // workspace.read; the model provider config needs daemon.read. The target
    // write permission is also required so a preview cannot promise an apply
    // the caller could not perform.
    const required = [
      ...new Set([
        "daemon.read",
        "workspace.read",
        ...(wantsWorkspace ? ["workspace.manage"] : []),
        ...(wantsSession ? ["workspace.write"] : []),
        "workspace.manage",
        "workspace.write",
      ]),
    ];
    const permissionResult = permissionFailure(await checkPermissions(caller.paseo, caller.permissions, required, caller.accountId));
    if (permissionResult) return { status: "error" as const, reason: permissionResult };
    if (!stillCurrent()) return { status: "error" as const, reason: "disabled" };
    try {
      const workspace = await caller.paseo.workspaces.ref(workspaceId).refresh();
      if (!workspace || workspace.archivingAt) {
        return { status: "error" as const, reason: "workspace_not_found" };
      }
      if (agentId) {
        const session = (await caller.paseo.agents.ref(agentId).refresh())?.agent;
        if (!session || session.workspaceId !== workspaceId) {
          return { status: "error" as const, reason: "session_not_found" };
        }
      }
    } catch (error) {
      // A thrown read is not an empty target: keep denial, empty objects and
      // transport/read failures distinct, without exposing raw error text.
      return {
        status: "error" as const,
        reason: isDeniedError(error) ? "permission_denied" : "read_failed",
      };
    }
    if (!stillCurrent()) return { status: "error" as const, reason: "disabled" };
    const checkAccess = accessCheck(caller.paseo, caller.permissions, caller.accountId, required, workspaceId, agentId);
    return current.startRegeneration(
      workspaceId,
      caller.paseo,
      agentId,
      scope,
      previewOnly === true,
      { key: caller.key, ...(caller.accountId ? { accountId: caller.accountId } : {}), ...(caller.sessionId ? { sessionId: caller.sessionId } : {}) },
      checkAccess,
      caller.lease ? () => caller.lease.isActive() : undefined,
    );
  });

  server.handle(regenerationStatusRpc, async (input, { paseo, account, origin }) => {
    const current = engine;
    if (!current) return { status: "unknown" as const };
    const caller = manualPaseo(account, origin, paseo);
    if (!caller) return { status: "unknown" as const };
    const callerRef = { key: caller.key, ...(caller.accountId ? { accountId: caller.accountId } : {}), ...(caller.sessionId ? { sessionId: caller.sessionId } : {}) };
    const state = current.regenerationStatus({ ...input, caller: callerRef });
    if (state.status === "unknown") return state;
    // A remounted panel may ask by job id or by workspace. In both cases the
    // job must still belong to this caller and to the target it named, and the
    // caller must still be able to see/read that target.
    const job = current.regenerationJob(state.jobId, callerRef);
    if (!job) return { status: "unknown" as const };
    if (input.workspaceId && job.target.workspaceId !== input.workspaceId) return { status: "unknown" as const };
    const ok = await accessCheck(
      caller.paseo,
      caller.permissions,
      caller.accountId,
      ["workspace.read"],
      job.target.workspaceId,
      job.target.agentId,
    )();
    if (!isAuthorizationSuccess(ok)) return { status: "unknown" as const };
    if (engine !== current || !current.isActive()) return { status: "unknown" as const };
    return state;
  });

  server.handle(applyTitlePreviewRpc, async (input, { paseo, account, origin }) => {
    // Pin the engine instance at entry: permission checks and target reads
    // below can suspend while a close/restart replaces it.
    const current = engine;
    if (!current) return { status: "error" as const, reason: "disabled", workspaceUpdated: false, sessionUpdated: false };
    const stillCurrent = () => engine === current && current.isActive();
    const caller = manualPaseo(account, origin, paseo);
    if (!caller) return { status: "error" as const, reason: "disabled", workspaceUpdated: false, sessionUpdated: false };
    // Apply runs inside this handler, so its caller identity and permissions
    // are the current RPC's, never a stale subscription snapshot.
    const required = [
      "workspace.read",
      ...(input.scope !== "session" ? ["workspace.manage"] : []),
      ...(input.scope !== "workspace" ? ["workspace.write"] : []),
    ];
    const permissionResult = permissionFailure(await checkPermissions(caller.paseo, caller.permissions, required, caller.accountId));
    if (permissionResult) return { status: "error" as const, reason: permissionResult, workspaceUpdated: false, sessionUpdated: false };
    if (!stillCurrent()) return { status: "error" as const, reason: "disabled", workspaceUpdated: false, sessionUpdated: false };
    const checkAccess = accessCheck(caller.paseo, caller.permissions, caller.accountId, required, input.workspaceId, input.agentId);
    const { title, ...preview } = input;
    return current.applyPreview(caller.paseo, { ...preview, title }, (target) => checkAccess(undefined, target));
  });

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
