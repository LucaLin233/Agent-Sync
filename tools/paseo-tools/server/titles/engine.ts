import { promises as fs } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { PaseoAgent, PaseoApi, PaseoProject, PaseoWorkspace } from "./paseo-types";
import type { PluginSettings } from "@getpaseo/plugin/server";
import type { ChineseTitlesSettings } from "../../shared/titles/settings";
import { distinctWorkspaceTitle, isProvisional } from "../../shared/titles/title.ts";
import {
  createBootstrapWorkspaceViaCli,
  listAgentIdsViaCli,
  listProjectIdsViaCli,
  listProjectsViaCli,
  listWorkspaceIdsViaCli,
  renameAgentViaCli,
  renameProjectViaCli,
} from "./cli.ts";
import { pickFirstTask, type FirstTaskFact } from "../../shared/titles/first-task.ts";
import { selectableSessionsFor } from "../../shared/titles/session-options.ts";
import { isDiscontinuous, readSessionConversation, readSessionNamingMaterial } from "./conversation.ts";
import {
  generateConversationTitle,
  generateSessionTitle,
  generateTitle,
  HELPER_WORKSPACE_TITLE,
  isHelperAgent,
  type GenerationResult,
} from "./helper.ts";
import {
  afterSessionFailure,
  afterSessionSuccess,
  isLegacyRepairCandidate,
  isUnrepairedLegacyEntry,
  planSessionNaming,
  type SessionNamingState,
} from "../../shared/titles/session-naming.ts";
import { planWorkspaceTitleSeed, seededWorkspaceTitle, type WorkspaceMetadata, type WorkspaceSeedPlan } from "./seed.ts";
import {
  isRecordedFallback,
  pickFirstTaskOwner,
  planWorkspaceRepair,
  planWorkspaceRetry,
} from "../../shared/titles/workspace-repair.ts";
import {
  regenerateWorkspaceTitle as runWorkspaceRegeneration,
  applyTitlePreview as runApplyPreview,
  type AuthorizationResult,
  type AuthorizationTarget,
  MANUAL_GENERATION_DEADLINE_MS,
  type RegenerateResult,
  type RegenerateScope,
  type RegenerationDiagnostics,
} from "./regenerate.ts";
import { RegenerationJobs, type RegenerationStatusOutcome, type StartRegenerationOutcome, type RegenerationJobTarget, type RegenerationCaller } from "./regeneration-jobs.ts";
import { CallerAccessDeniedError } from "./regenerate.ts";
import { isDeniedError } from "./caller.ts";
import { helperDirectory, isInsideDirectory, loadState, markBaseline, safePluginPath, saveState, type ChineseTitlesState } from "./state.ts";

const STALE_GENERATING_MS = 3 * 60 * 1000;
/**
 * The workspace fallback retry runs inside the same turn hook as session
 * naming. Session naming may already have spent most of the 30 s hook budget,
 * so the retry gets its own short, fixed budget: model + write + verify.
 */
const WORKSPACE_RETRY_BUDGET_MS = 8_000;
const WORKSPACE_RETRY_MODEL_MS = 6_000;
const WORKSPACE_RETRY_WRITE_RESERVE_MS = 1_500;
/** Passive repair sweep bounds: a reconcile tick must stay short. */
const SWEEP_BUDGET_MS = 20_000;
const SWEEP_WORKSPACE_CAP = 5;
/**
 * A session gets the first naming attempt after its first substantive answer
 * and at most one more on a later completed turn. Exhausting both stops.
 */
const MAX_SESSION_ATTEMPTS = 2;
/**
 * Paseo runs lifecycle hooks with a 30 s transport timeout. Keep the whole
 * naming step (scan + model + one rename + verification) below it so a slow
 * model still returns an enum failure instead of being abandoned mid-write.
 */
const SESSION_NAMING_BUDGET_MS = 20_000;
const SESSION_MODEL_TIMEOUT_MS = 15_000;
/**
 * Applying a confirmed preview is one synchronous RPC with no model call. It
 * still runs two reads, two writes and their verification, so it gets its own
 * bound well inside the daemon's 30 s RPC transport; the independent preview
 * generation and the manual background job keep their longer budgets.
 */
const APPLY_PREVIEW_BUDGET_MS = 25_000;
/** Below this the CLI rename plus its verification cannot finish in budget. */
const RENAME_MIN_BUDGET_MS = 3_000;
/** Keep enough of the rename budget for the post-write refresh. */
const RENAME_VERIFY_RESERVE_MS = 1_000;
const RENAME_MAX_TIMEOUT_MS = 10_000;
const BOOTSTRAP_TITLE = "中文标题引导";
const bootstrapDirectory = () => safePluginPath("helper", "bootstrap");

function isExactDirectory(path: string | null | undefined, directory: string): boolean {
  if (!path) return false;
  return resolve(path) === resolve(directory);
}

type Settings = PluginSettings<typeof import("../../shared/titles/settings").settingsSchema>;

/**
 * The one write the tests need to substitute: the official CLI is the only
 * way to rename a session, and a unit test has no daemon to call. Production
 * always uses the default.
 */
export interface EngineDependencies {
  renameAgent?: (
    settings: ChineseTitlesSettings,
    agentId: string,
    title: string,
    timeoutMs?: number,
  ) => Promise<{ ok: boolean; failure?: string }>;
  /**
   * The plugin's long-lived `server.paseo` client. Paseo 0.23.0 disposes a
   * caller-scoped `context.paseo` when its RPC handler returns, so background
   * timers must not keep the client from the call that happened to start them.
   */
  longLivedPaseo?: PaseoApi;
}

export interface ReconcileSummary {
  ok: boolean;
  projects: number;
  workspaces: number;
  agents: number;
}

function now(): string {
  return new Date().toISOString();
}

/**
 * The sessions that can own a workspace's first task, judged from list
 * metadata only. Archived sessions stay in: an archived session may have owned
 * the first task, and dropping it would hand ownership to a later one. Only
 * background sessions, sub-agents and this plugin's own helpers are never user
 * tasks.
 */
function ownershipCandidates<T extends {
  id: string;
  workspaceId?: string;
  cwd: string;
  background?: boolean;
  labels?: Readonly<Record<string, string>>;
}>(agents: readonly T[], workspaceId: string): T[] {
  return agents.filter((candidate) =>
    candidate.workspaceId === workspaceId &&
    !candidate.background &&
    !isSubagent(candidate) &&
    !isHelperAgent(candidate) &&
    !isInsideDirectory(candidate.cwd, helperDirectory()));
}

function isSubagent(agent: { labels?: Readonly<Record<string, string>> }): boolean {
  const parent = agent.labels?.["paseo.parent-agent-id"];
  return typeof parent === "string" && parent.length > 0;
}

const LIST_PAGE_LIMIT = 200;
const MAX_LIST_PAGES = 50;

interface ListPage {
  pageInfo?: {
    hasMore?: boolean;
    nextCursor?: string | null;
  };
}

/**
 * Reads every page of a directory list. Legacy daemons without pageInfo are
 * treated as one complete page; any pagination that cannot prove completion is
 * an error, so callers never record a partial directory as the baseline.
 */
async function collectListPages<TEntry, T>(
  label: string,
  isDisposed: () => boolean,
  fetchPage: (page: { limit: number; cursor?: string }) => Promise<ListPage & { entries?: readonly TEntry[] }>,
  unwrap: (entry: TEntry) => T,
): Promise<T[]> {
  const out: T[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; ; page += 1) {
    if (isDisposed()) return [];
    if (page >= MAX_LIST_PAGES) {
      throw new Error(`${label} pagination did not finish within ${MAX_LIST_PAGES} pages`);
    }
    const result = await fetchPage({ limit: LIST_PAGE_LIMIT, ...(cursor ? { cursor } : {}) });
    if (isDisposed()) return [];
    for (const entry of result.entries ?? []) out.push(unwrap(entry));
    const info = result.pageInfo;
    if (!info?.hasMore) return out;
    const next = info.nextCursor;
    if (typeof next !== "string" || !next) {
      throw new Error(`${label} pagination has more pages without a next cursor`);
    }
    if (seenCursors.has(next)) {
      throw new Error(`${label} pagination repeated a cursor`);
    }
    seenCursors.add(next);
    cursor = next;
  }
}


export class ChineseTitlesEngine {
  private state: ChineseTitlesState | null = null;
  private readonly ready: Promise<void>;
  private paseo: PaseoApi | null = null;
  private readonly longLivedPaseo: PaseoApi | null;
  private sdkTimer: ReturnType<typeof setInterval> | null = null;
  private cliTimer: ReturnType<typeof setInterval> | null = null;
  private reconciling = false;
  private readonly processingProjects = new Set<string>();
  private readonly processingWorkspaces = new Set<string>();
  /** Workspaces already swept for a stuck placeholder in this process. */
  private readonly repairScanned = new Set<string>();
  private readonly processingAgents = new Set<string>();
  /**
   * A real completed-turn hook that arrives while this engine already holds
   * the per-agent claim (for example during a reconcile scan). Dropping it
   * would lose the only event carrying the real turn id, so the latest event
   * waits here and runs as soon as the claim is released.
   */
  private readonly pendingCompletedTurns = new Map<string, {
    turnId: string;
    paseo: PaseoApi;
    phase: "before" | "after";
    completed: boolean;
    waiters: Array<() => void>;
  }>();
  private readonly bootstrapWorkspaceIds = new Set<string>();
  private readonly regenerationJobs = new RegenerationJobs();
  private bootstrapSucceeded = false;
  private bootstrapProjectId: string | null = null;
  private disposed = false;
  /**
   * Fixed identity of this engine instance. Every async entry point captures
   * this token before its first await and refuses to register work, write
   * state or launch helpers if the instance was disposed or replaced while
   * the read was suspended.
   */
  private readonly instanceToken = { active: true };

  private readonly settings: Settings;
  private readonly renameAgent: NonNullable<EngineDependencies["renameAgent"]>;
  private readonly injectedRenameAgent: EngineDependencies["renameAgent"] | null;

  constructor(settings: Settings, dependencies: EngineDependencies = {}) {
    this.settings = settings;
    this.longLivedPaseo = dependencies.longLivedPaseo ?? null;
    this.injectedRenameAgent = dependencies.renameAgent ?? null;
    this.renameAgent = dependencies.renameAgent ??
      ((values, agentId, title, timeoutMs) => renameAgentViaCli(values, agentId, title, timeoutMs));
    this.ready = this.load();
  }

  private async load(): Promise<void> {
    this.state = await loadState();
    // A workspace left `generating` by an engine that was switched off can be
    // recovered immediately by this fresh instance. A live engine never
    // reloads its own state, so this only touches an interrupted run.
    if (this.state) {
      const at = now();
      for (const entry of Object.values(this.state.workspaces)) {
        if (entry.status === "generating") {
          entry.status = "pending";
          entry.at = at;
        }
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.instanceToken.active = false;
    // A job that outlived its owner may not write a late title; its next write
    // guard sees this and the panel reads `unknown` after a reload.
    this.regenerationJobs.dispose();
    if (this.sdkTimer) clearInterval(this.sdkTimer);
    if (this.cliTimer) clearInterval(this.cliTimer);
    this.sdkTimer = null;
    this.cliTimer = null;
    // Any turn waiting behind the current claim can never run here anymore.
    for (const pending of this.pendingCompletedTurns.values()) {
      for (const resolve of pending.waiters) resolve();
    }
    this.pendingCompletedTurns.clear();
  }

  /** True only for this exact engine instance, while it is not disposed. */
  isActive(): boolean {
    return this.instanceToken.active && !this.disposed;
  }

  private live(token: { active: boolean }): boolean {
    return token === this.instanceToken && token.active && !this.disposed;
  }

  private async currentSettings(): Promise<ChineseTitlesSettings | null> {
    if (this.disposed) return null;
    const result = await this.settings.read();
    // A stopped module must not proceed on a settings read that resolved late.
    if (this.disposed) return null;
    if (result.status !== "ready") {
      console.warn("[paseo-chinese-titles] settings invalid");
      return null;
    }
    return result.values;
  }

  /**
   * Saves the current state only while this engine is live. Passing the guard
   * into `saveState` also stops a snapshot queued before dispose from landing
   * after a fresh engine has already written its own state.
   */
  private save(): Promise<void> {
    if (!this.state || this.disposed) return Promise.resolve();
    return saveState(this.state, () => !this.disposed);
  }

  private attach(paseo: PaseoApi): void {
    this.paseo = paseo;
    if (!this.sdkTimer && !this.disposed) {
      this.sdkTimer = setInterval(() => {
        // Prefer the plugin's long-lived server.paseo: a caller-scoped
        // context.paseo is disposed as soon as its RPC handler returns, and
        // this timer outlives that handler.
        const current = this.longLivedPaseo ?? this.paseo;
        if (current) void this.reconcile(current).catch(() => undefined);
      }, 20_000);
    }
  }

  /**
   * Detects a new project through the official CLI when no SDK context exists.
   * A background workspace in our neutral directory is attached to that
   * project, which gives the create hook a same-daemon PaseoApi. It is archived
   * immediately and never receives a user task.
   */
  startCliPolling(): void {
    if (this.cliTimer || this.disposed) return;
    this.cliTimer = setInterval(() => {
      void (async () => {
        const settings = await this.currentSettings();
        if (settings) await this.bootstrapFromCliOnce(settings);
      })().catch(() => undefined);
    }, 20_000);
  }

  async usePaseo(paseo: PaseoApi): Promise<void> {
    const token = this.instanceToken;
    await this.ready;
    if (!this.live(token)) return;
    this.attach(paseo);
  }

  async initializeFromCli(projectIds: readonly string[], workspaceIds: readonly string[], agentIds: readonly string[]): Promise<void> {
    await this.ready;
    if (!this.state || this.state.initialized || this.disposed) return;
    markBaseline(this.state, projectIds, workspaceIds, agentIds);
    await this.save();
  }

  /**
   * Runs inside workspace.create.before. Paseo v0.17.3's native auto-name
   * replaces a title that is empty or exactly the first-prompt title, so seed a
   * different Chinese fallback before the asynchronous native summary starts.
   */
  async workspaceTitleSeed(request: {
    title?: string | null;
    background?: boolean;
    metadata?: WorkspaceMetadata | null;
    firstAgentContext?: { prompt?: string } | null;
    source?: { kind: string; path?: string } | null;
  }): Promise<WorkspaceSeedPlan | null> {
    try {
      await this.ready;
      const settings = await this.currentSettings();
      if (!settings?.autoNameWorkspaces) return null;
      if (request.background) return null;
      if (request.title?.trim() === HELPER_WORKSPACE_TITLE) return null;
      if (request.source?.kind === "directory" && request.source.path &&
        isInsideDirectory(request.source.path, helperDirectory())) return null;
      return planWorkspaceTitleSeed({
        title: request.title,
        prompt: request.firstAgentContext?.prompt,
        metadata: request.metadata,
        maxChars: settings.titleMaxChars,
      });
    } catch {
      // Seeding is best-effort and must never block workspace creation.
      return null;
    }
  }

  /**
   * Starts one manual per-workspace and/or per-session regeneration.
   *
   * The job runs outside the plugin RPC transport, so a long conversation can
   * condense several parts and still write; the caller gets its id at once and
   * polls `regenerationStatus`. The automatic and manual paths share the claim
   * sets, so a duplicate click or a concurrent automatic naming is refused.
   */
  startRegeneration(
    workspaceId: string,
    paseo: PaseoApi,
    agentId?: string,
    scope?: RegenerateScope,
    previewOnly = false,
    caller: RegenerationCaller = { key: "" },
    checkAccess?: (agentIdOverride?: string, target?: AuthorizationTarget) => Promise<AuthorizationResult>,
    callerActive?: () => boolean,
  ): StartRegenerationOutcome {
    if (!this.isActive()) return { status: "busy" };
    const token = this.instanceToken;
    const resolvedScope: RegenerateScope = scope ?? "workspace";
    const wantsWorkspace = resolvedScope !== "session";
    const wantsSession = (scope ?? "workspace") !== "workspace";
    // A repeated click must not start the work again. The key mirrors the
    // automatic/manual claim the worker takes, so the two paths stay exclusive.
    const claimKey = wantsWorkspace ? `workspace:${workspaceId}` : `session:${agentId ?? workspaceId}`;
    const target: RegenerationJobTarget = { workspaceId, scope: resolvedScope, ...(agentId ? { agentId } : {}) };
    if (this.regenerationJobs.isRunning(claimKey)) return { status: "busy" };
    if (wantsWorkspace && this.processingWorkspaces.has(workspaceId)) return { status: "busy" };
    if (wantsSession && agentId && this.processingAgents.has(agentId)) return { status: "busy" };
    // The job's diagnostic line can name the step and the selected session even
    // when the run fails before the result carries an agentId.
    const diagnostics: RegenerationDiagnostics = {};
    const started = this.regenerationJobs.start({ workspaceId, claimKey, diagnostics, target, caller }, async (isCancelled) => {
      // The job owns its own deadline; nothing here depends on the RPC transport.
      const deadlineAt = Date.now() + MANUAL_GENERATION_DEADLINE_MS;
      const stopped = () => isCancelled() || !this.live(token) || (callerActive ? !callerActive() : false);
      await this.ready;
      if (!this.live(token)) return { status: "error", reason: "cancelled", workspaceUpdated: false, sessionUpdated: false };
      const settings = await this.currentSettings();
      if (!settings || !this.live(token)) {
        return { status: "error", reason: this.live(token) ? "settings_unavailable" : "cancelled", workspaceUpdated: false, sessionUpdated: false };
      }
      // Manual work always runs through the caller's own scoped client: the
      // handler passes the client held by the live caller subscription, so it
      // keeps the caller's identity, scope and live permissions after the RPC
      // returns. `server.paseo` is only the plugin's privileged background
      // client for automatic timers, never for a manual chain.
      const jobPaseo = paseo;
      if (!this.live(token)) return { status: "error", reason: "cancelled", workspaceUpdated: false, sessionUpdated: false };
      this.attach(jobPaseo);
      const result = await runWorkspaceRegeneration({
        paseo: jobPaseo,
        settings,
        workspaceId,
        ...(agentId ? { agentId } : {}),
        ...(scope ? { scope } : {}),
        previewOnly,
        claims: this.processingWorkspaces,
        agentClaims: this.processingAgents,
        deadlineAt,
        isCancelled: stopped,
        // Every re-check after selection verifies the actually bound session
        // too, including when the caller omitted agentId.
        isAuthorized: checkAccess ? (writeTarget) => checkAccess(target.agentId, writeTarget) : undefined,
        onSelected: (selectedId) => { target.agentId = selectedId; },
        diagnostics,
        generateConversation: (request, timeoutMs, generateDeadlineAt) =>
          generateConversationTitle(jobPaseo, settings, request, {
            timeoutMs,
            deadlineAt: generateDeadlineAt,
            isActive: () => !stopped(),
          }),
        listAgents: () => this.listAgents(jobPaseo),
        readConversation: (sessionId) => readSessionConversation(jobPaseo, sessionId, {
          deadlineAt,
          isActive: () => !stopped(),
        }),
        renameSession: async (sessionId, title, timeoutMs) => {
          // The caller-scoped agent.update is tried first by the worker.
          // Without one, only an explicitly injected writer may run; the
          // plugin never borrows the CLI's daemon-owner credential for a
          // manual caller.
          if (!this.injectedRenameAgent) return { ok: false, failure: "write_unavailable" };
          const renamed = await this.injectedRenameAgent(settings, sessionId, title, timeoutMs);
          return renamed.ok ? { ok: true } : { ok: false, failure: renamed.failure ?? "failed" };
        },
      });
      return await this.recordRegeneration(workspaceId, result, diagnostics, token);
    });
    return started;
  }


  /**
   * Applies one confirmed preview. It runs synchronously inside the RPC because
   * it makes no model call, only two reads, two writes and their verification;
   * the claim sets and the pre-write re-read keep it from racing an automatic
   * naming or another concurrent confirm.
   */
  async applyPreview(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      agentId: string;
      scope: RegenerateScope;
      workspaceOriginal: string | null;
      sessionOriginal: string | null;
      title: string;
    },
    checkAccess?: (target?: AuthorizationTarget) => Promise<AuthorizationResult>,
  ): Promise<RegenerateResult> {
    const token = this.instanceToken;
    await this.ready;
    if (!this.live(token)) return { status: "error", reason: "cancelled", workspaceUpdated: false, sessionUpdated: false };
    const settings = await this.currentSettings();
    if (!settings || !this.live(token)) {
      return { status: "error", reason: this.live(token) ? "settings_unavailable" : "cancelled", workspaceUpdated: false, sessionUpdated: false };
    }
    this.attach(paseo);
    const diagnostics: RegenerationDiagnostics = {};
    const result = await runApplyPreview({
      paseo,
      settings,
      preview: {
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        scope: input.scope,
        workspaceOriginal: input.workspaceOriginal,
        sessionOriginal: input.sessionOriginal,
        proposed: input.title,
        maxChars: settings.titleMaxChars,
      },
      title: input.title,
      claims: this.processingWorkspaces,
      agentClaims: this.processingAgents,
      deadlineAt: Date.now() + APPLY_PREVIEW_BUDGET_MS,
      isCancelled: () => !this.live(token),
      isAuthorized: checkAccess,
      diagnostics,
      // The engine's one substitutable rename (defaults to the official CLI),
      // so the synchronous apply path is exercisable without a daemon.
      renameSession: async (sessionId, title, timeoutMs) => {
        if (!this.injectedRenameAgent) return { ok: false, failure: "write_unavailable" };
        const renamed = await this.injectedRenameAgent(settings, sessionId, title, timeoutMs);
        return renamed.ok ? { ok: true } : { ok: false, failure: renamed.failure ?? "failed" };
      },
    });
    return await this.recordRegeneration(input.workspaceId, result, diagnostics, token);
  }

  /** Reads the bounded live job state the panel polls after starting. */
  regenerationStatus(input: {
    jobId?: string;
    workspaceId?: string;
    caller?: RegenerationCaller;
  }): RegenerationStatusOutcome {
    return this.regenerationJobs.status(input);
  }

  /** The target and caller binding of one job, used by the RPC before delivery. */
  regenerationJob(jobId: string, caller?: RegenerationCaller): { target: RegenerationJobTarget; caller: RegenerationCaller } | null {
    const target = this.regenerationJobs.targetOf(jobId, caller);
    if (!target) return null;
    return { target, caller: this.regenerationJobs.callerOf(jobId) ?? { key: "" } };
  }

  private async recordRegeneration(
    workspaceId: string,
    result: RegenerateResult,
    diagnostics: RegenerationDiagnostics,
    token = this.instanceToken,
  ): Promise<RegenerateResult> {
    // After a reload the old process must not rewrite the state file over the
    // new process's view; the title itself was already written and verified.
    if (!this.state || !this.live(token)) return result;
    let changed = false;
    if (result.status === "done" || result.status === "partial") {
      if (result.workspaceUpdated && result.title) {
        this.state.workspaces[workspaceId] = { status: "done", at: now(), title: result.title };
        changed = true;
      }
      if (result.sessionUpdated && result.agentId && result.title) {
        this.state.agents[result.agentId] = { status: "done", at: now(), title: result.title };
        changed = true;
      }
    }
    if (!changed) return result;
    // The titles are already written and verified; only the bookkeeping write is
    // left. Name that step for the one failure line and drop the model budget
    // and timeout source, which belong to an earlier stage. A save failure is
    // reported without discarding the verified write flags, so the panel never
    // asks the user to regenerate titles that are already live.
    diagnostics.stage = "state_save";
    diagnostics.budgetMs = undefined;
    diagnostics.timeoutSource = undefined;
    try {
      await this.save();
      if (!this.live(token)) return result;
      return result;
    } catch {
      return {
        ...result,
        status: "partial",
        reason: "state_save_failed",
        workspaceUpdated: result.workspaceUpdated,
        sessionUpdated: result.sessionUpdated,
      };
    }
  }

  /**
   * The sessions the panel may offer for this workspace. The list is display
   * metadata only; the selection itself is validated again by
   * regenerateWorkspaceTitle before any text is read.
   */
  async listWorkspaceSessions(
    workspaceId: string,
    paseo: PaseoApi,
  ): Promise<Array<{ id: string; title: string | null; lastActivityAt: string | null }>> {
    return (await this.listWorkspaceSessionsView(workspaceId, paseo)).sessions;
  }

  /**
   * The same list with an explicit outcome, so an empty list, a failed read
   * and an access refusal stay distinguishable up to the panel without ever
   * forwarding the daemon's own error text.
   */
  async listWorkspaceSessionsView(
    workspaceId: string,
    paseo: PaseoApi,
  ): Promise<{
    outcome: "ok" | "empty" | "workspace_not_found" | "read_failed" | "permission_denied";
    sessions: Array<{ id: string; title: string | null; lastActivityAt: string | null }>;
  }> {
    const token = this.instanceToken;
    if (!this.live(token)) return { outcome: "read_failed", sessions: [] };
    this.attach(paseo);
    let workspace: Awaited<ReturnType<ReturnType<PaseoApi["workspaces"]["ref"]>["refresh"]>>;
    try {
      workspace = await paseo.workspaces.ref(workspaceId).refresh();
    } catch (error) {
      if (!this.live(token)) return { outcome: "read_failed", sessions: [] };
      return { outcome: isDeniedError(error) ? "permission_denied" : "read_failed", sessions: [] };
    }
    if (!this.live(token)) return { outcome: "read_failed", sessions: [] };
    // Never expose another workspace's sessions, a background workspace or the
    // plugin's own helper directory through this list.
    if (!workspace || workspace.archivingAt) return { outcome: "workspace_not_found", sessions: [] };
    if (workspace.background || isInsideDirectory(workspace.workspaceDirectory, helperDirectory())) {
      return { outcome: "empty", sessions: [] };
    }
    let agents: PaseoAgent[];
    try {
      agents = await this.listAgents(paseo);
    } catch (error) {
      if (!this.live(token)) return { outcome: "read_failed", sessions: [] };
      return { outcome: isDeniedError(error) ? "permission_denied" : "read_failed", sessions: [] };
    }
    if (!this.live(token)) return { outcome: "read_failed", sessions: [] };
    const sessions = selectableSessionsFor(
      agents.filter((agent) => !isInsideDirectory(agent.cwd, helperDirectory())).map((agent) => ({
        id: agent.id,
        workspaceId: agent.workspaceId,
        title: agent.title,
        background: agent.background,
        internal: agent.internal,
        archivedAt: agent.archivedAt,
        labels: agent.labels,
        metadata: agent.metadata,
        lastActivityAt: agent.lastUserMessageAt ?? agent.updatedAt ?? null,
        createdAt: agent.createdAt,
      })),
      workspaceId,
    );
    return { outcome: sessions.length === 0 ? "empty" : "ok", sessions };
  }

  async onWorkspaceCreated(workspace: { id: string; projectId: string | null }, paseo: PaseoApi): Promise<void> {
    const token = this.instanceToken;
    await this.ready;
    if (!this.state || !this.live(token)) return;
    this.attach(paseo);
    await this.ensureBaseline(paseo, { workspaceId: workspace.id });
    if (this.disposed) return;
    const snapshot = await paseo.workspaces.ref(workspace.id).refresh();
    if (!snapshot || this.disposed) return;
    const isBootstrap =
      snapshot.background === true &&
      isExactDirectory(snapshot.workspaceDirectory, bootstrapDirectory()) &&
      this.bootstrapProjectId !== null &&
      workspace.projectId === this.bootstrapProjectId &&
      (this.bootstrapWorkspaceIds.has(workspace.id) || snapshot.title === BOOTSTRAP_TITLE);
    if (isBootstrap) {
      this.bootstrapWorkspaceIds.delete(workspace.id);
      this.bootstrapProjectId = null;
      delete this.state.workspaces[workspace.id];
      await paseo.workspaces.ref(workspace.id).archive().catch(() => undefined);
      await this.reconcile(paseo);
      return;
    }
    if (snapshot.background || isInsideDirectory(snapshot.workspaceDirectory, helperDirectory())) return;
    this.state.workspaces[workspace.id] ??= { status: "pending", at: now() };
    await this.save();
  }

  async onAgentCreated(agentId: string, paseo: PaseoApi): Promise<void> {
    const token = this.instanceToken;
    await this.ready;
    if (!this.state || !this.live(token)) return;
    this.attach(paseo);
    await this.ensureBaseline(paseo, { agentId });
    if (this.disposed) return;
    const snapshot = await paseo.agents.ref(agentId).refresh();
    if (this.disposed) return;
    const agent = snapshot?.agent;
    if (!agent || agent.background || isSubagent(agent) || isHelperAgent(agent) || isInsideDirectory(agent.cwd, helperDirectory())) return;
    this.state.agents[agentId] ??= { status: "pending", at: now() };
    await this.save();
  }

  /**
   * Before a turn only the workspace may be named, from its first task. Session
   * naming waits for a finished answer, so it is not attempted here.
   */
  async onTurnBefore(agentId: string, turnId: string | null, paseo: PaseoApi): Promise<void> {
    const token = this.instanceToken;
    await this.ready;
    if (!this.state || !this.live(token)) return;
    this.attach(paseo);
    await this.ensureBaseline(paseo, { agentId });
    if (this.disposed) return;
    await this.processAgent(agentId, turnId, paseo, "before", false);
  }

  /**
   * After a turn, session naming runs only when the turn completed and its
   * answer is substantive. A failed, canceled or tool-only turn never spends a
   * naming attempt.
   */
  async onTurnAfter(agentId: string, turnId: string | null, paseo: PaseoApi, completed: boolean): Promise<void> {
    const token = this.instanceToken;
    await this.ready;
    if (!this.state || !this.live(token)) return;
    this.attach(paseo);
    await this.ensureBaseline(paseo, { agentId });
    if (this.disposed) return;
    await this.processAgent(agentId, turnId, paseo, "after", completed);
  }

  async reconcile(paseo: PaseoApi): Promise<ReconcileSummary> {
    const token = this.instanceToken;
    await this.ready;
    if (!this.state || this.reconciling || !this.live(token)) return { ok: false, projects: 0, workspaces: 0, agents: 0 };
    this.attach(paseo);
    this.reconciling = true;
    let projects = 0;
    let workspaces = 0;
    let agents = 0;
    try {
      await this.ensureBaseline(paseo);
      if (!this.live(token)) return { ok: false, projects, workspaces, agents };
      await this.recoverStaleGenerating();
      const settings = await this.currentSettings();
      if (!settings || !this.live(token)) return { ok: false, projects, workspaces, agents };

      const allProjects = await this.listProjects(paseo);
      // Each list is a separate daemon read; a switch-off during one of them
      // must stop the chain before the next request is issued.
      if (!this.live(token)) return { ok: false, projects, workspaces, agents };
      const allWorkspaces = await this.listWorkspaces(paseo);
      if (!this.live(token)) return { ok: false, projects, workspaces, agents };
      const allAgents = await this.listAgents(paseo);
      if (!this.live(token)) return { ok: false, projects, workspaces, agents };
      const workspaceById = new Map(allWorkspaces.map((workspace) => [workspace.id, workspace]));

      for (const workspace of allWorkspaces) {
        if (workspace.background || isInsideDirectory(workspace.workspaceDirectory, helperDirectory())) continue;
        this.state.workspaces[workspace.id] ??= { status: "pending", at: now() };
      }
      for (const agent of allAgents) {
        if (agent.background || isSubagent(agent) || isHelperAgent(agent) || isInsideDirectory(agent.cwd, helperDirectory())) continue;
        this.state.agents[agent.id] ??= { status: "pending", at: now() };
      }

      if (settings.autoNameProjects) {
        for (const project of allProjects) {
          if (!this.live(token)) break;
          if (this.state.projects[project.projectId]?.status === "legacy") continue;
          if (isInsideDirectory(project.projectRootPath, helperDirectory())) {
            this.state.projects[project.projectId] = { status: "skipped", at: now() };
            continue;
          }
          if (await this.processProject(project, settings, paseo)) projects += 1;
        }
      }

      for (const agent of allAgents) {
        if (!this.live(token)) break;
        if (agent.background || isSubagent(agent) || isHelperAgent(agent) || isInsideDirectory(agent.cwd, helperDirectory())) continue;
        if (!agent.workspaceId || !agent.lastUserMessageAt) continue;
        // A reconcile scan has no turn id and no outcome. It may still trigger
        // workspace first-task naming, but session naming requires a real
        // completed turn and is skipped inside processAgent/nameSession.
        if (this.state.agents[agent.id]?.status !== "pending") continue;
        if ((this.state.agents[agent.id]?.attempts ?? 0) > 0) continue;
        if (!workspaceById.has(agent.workspaceId)) continue;
        const before = this.state.agents[agent.id]?.status;
        await this.processAgent(agent.id, null, paseo, "after", false);
        if (before === "pending" && this.state.agents[agent.id]?.status !== "pending") agents += 1;
      }

      if (this.live(token) && settings.autoNameWorkspaces) await this.repairPlaceholderWorkspaces(paseo, settings, allAgents);

      if (!this.live(token)) return { ok: false, projects, workspaces, agents };
      await this.save();
      if (!this.live(token)) return { ok: false, projects, workspaces, agents };
      return { ok: true, projects, workspaces, agents };
    } catch {
      console.warn("[paseo-chinese-titles] reconcile failed");
      return { ok: false, projects, workspaces, agents };
    } finally {
      this.reconciling = false;
    }
  }

  private async bootstrapFromCliOnce(settings: ChineseTitlesSettings): Promise<void> {
    await this.ready;
    if (!this.state || this.disposed || this.paseo || this.bootstrapSucceeded) return;
    if (!settings.autoNameProjects) return;
    if (!this.state.initialized) {
      const [projects, workspaces, agents] = await Promise.all([
        listProjectIdsViaCli(settings),
        listWorkspaceIdsViaCli(settings),
        listAgentIdsViaCli(settings),
      ]);
      if (this.disposed) return;
      if (projects && workspaces && agents) await this.initializeFromCli(projects, workspaces, agents);
      return;
    }
    const projects = await listProjectsViaCli(settings);
    // The CLI query can outlive a switch-off; never inspect or create after it.
    if (!projects || this.disposed) return;
    const target = projects.find((project) =>
      !this.state?.projects[project.projectId] && !isInsideDirectory(project.path, helperDirectory()));
    if (!target || this.disposed) return;
    const directory = safePluginPath("helper", "bootstrap");
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    if (this.disposed) return;
    this.bootstrapProjectId = target.projectId;
    if (this.disposed) return;
    const created = await createBootstrapWorkspaceViaCli(settings, target.projectId, directory, BOOTSTRAP_TITLE);
    if (!created.ok) {
      this.bootstrapProjectId = null;
      return;
    }
    this.bootstrapSucceeded = true;
    if (created.workspaceId) this.bootstrapWorkspaceIds.add(created.workspaceId);
  }

  private async ensureBaseline(paseo: PaseoApi, except?: { workspaceId?: string; agentId?: string }): Promise<void> {
    if (!this.state || this.state.initialized || this.disposed) return;
    const projects = await this.listProjects(paseo);
    if (this.disposed) return;
    const workspaces = await this.listWorkspaces(paseo);
    if (this.disposed) return;
    const agents = await this.listAgents(paseo);
    // The three reads above may outlive a switch-off; never seed or save then.
    if (this.disposed) return;
    markBaseline(
      this.state,
      projects.map((project) => project.projectId),
      workspaces.filter((workspace) => workspace.id !== except?.workspaceId).map((workspace) => workspace.id),
      agents.filter((agent) => agent.id !== except?.agentId).map((agent) => agent.id),
    );
    if (except?.workspaceId) this.state.workspaces[except.workspaceId] ??= { status: "pending", at: now() };
    if (except?.agentId) this.state.agents[except.agentId] ??= { status: "pending", at: now() };
    await this.save();
  }

  private async recoverStaleGenerating(): Promise<void> {
    if (!this.state) return;
    const cutoff = Date.now() - STALE_GENERATING_MS;
    for (const group of [this.state.projects, this.state.workspaces, this.state.agents]) {
      for (const entry of Object.values(group)) {
        if (entry.status === "generating" && Date.parse(entry.at) < cutoff) {
          entry.status = "pending";
          entry.at = now();
        }
      }
    }
  }

  private async listProjects(paseo: PaseoApi): Promise<PaseoProject[]> {
    const result = await paseo.projects.list();
    return [...(result.projects ?? [])] as PaseoProject[];
  }

  private async listWorkspaces(paseo: PaseoApi): Promise<PaseoWorkspace[]> {
    // Keep the SDK's original workspace filter: includeBackground would widen
    // the directory query and requires a host capability this plugin cannot add.
    return await collectListPages(
      "workspace",
      () => this.disposed,
      (page) => paseo.workspaces.list({ page }),
      (entry) => entry as PaseoWorkspace,
    );
  }

  private async listAgents(paseo: PaseoApi): Promise<PaseoAgent[]> {
    return await collectListPages(
      "agent",
      () => this.disposed,
      (page) => paseo.agents.list({ includeBackground: true, page }),
      (entry) => entry.agent as PaseoAgent,
    );
  }

  private async processProject(project: PaseoProject, settings: ChineseTitlesSettings, paseo: PaseoApi): Promise<boolean> {
    if (!this.state || this.disposed || this.processingProjects.has(project.projectId)) return false;
    const existing = this.state.projects[project.projectId];
    if (existing && existing.status !== "pending" && existing.status !== "error") return false;
    if (project.projectCustomName?.trim()) {
      this.state.projects[project.projectId] = { status: "skipped", at: now() };
      await this.save();
      return false;
    }
    this.processingProjects.add(project.projectId);
    try {
      this.state.projects[project.projectId] = { status: "generating", at: now() };
      await this.save();
      if (this.disposed) return false;
      const generated = await generateTitle(paseo, settings, {
        kind: "project",
        projectName: project.projectDisplayName,
        baseName: basename(project.projectRootPath),
        projectId: project.projectId,
        maxChars: settings.projectMaxChars,
      }, {
        isActive: () => !this.disposed,
      });
      // A stopped module must not rename after its model call resolves.
      if (this.disposed) return false;
      // Re-read the original override immediately before the only write.
      const latest = (await this.listProjects(paseo)).find((entry) => entry.projectId === project.projectId);
      if (this.disposed) return false;
      if (!latest || latest.projectCustomName?.trim()) {
        this.state.projects[project.projectId] = { status: "skipped", at: now() };
        return false;
      }
      const renamed = await renameProjectViaCli(settings, project.projectId, generated.title);
      // The rename was already sent; always verify its real result, even if
      // the module was stopped meanwhile. Only a live engine records state.
      const verified = (await this.listProjects(paseo)).find((entry) => entry.projectId === project.projectId);
      if (this.disposed) return false;
      if (!renamed.ok) {
        this.state.projects[project.projectId] = { status: "error", at: now(), error: renamed.failure ?? "failed" };
        console.warn("[paseo-chinese-titles] project rename CLI failed", { projectId: project.projectId, code: renamed.failure ?? "failed" });
        return false;
      }
      if (verified?.projectCustomName?.trim() !== generated.title) {
        this.state.projects[project.projectId] = { status: "error", at: now(), error: "verification_failed" };
        return false;
      }
      this.state.projects[project.projectId] = {
        status: "done",
        at: now(),
        title: generated.title,
        ...(generated.errorCode ? { error: generated.errorCode } : {}),
      };
      return true;
    } catch {
      if (!this.disposed) {
        this.state.projects[project.projectId] = { status: "error", at: now(), error: "internal_failed" };
      }
      return false;
    } finally {
      this.processingProjects.delete(project.projectId);
      if (!this.disposed && this.state) await this.save();
    }
  }

  private async processAgent(
    agentId: string,
    turnId: string | null,
    paseo: PaseoApi,
    phase: "before" | "after",
    completed: boolean,
  ): Promise<void> {
    if (this.disposed) return;
    if (this.processingAgents.has(agentId)) {
      // A real completion can arrive while reconcile or a hook already holds
      // the agent claim. Keep the newest real turn and let its caller await
      // the follow-up run instead of silently dropping the turn id.
      if (phase === "after" && completed && typeof turnId === "string" && turnId.trim()) {
        const existing = this.pendingCompletedTurns.get(agentId);
        const waiter = new Promise<void>((resolve) => {
          if (existing) {
            existing.turnId = turnId.trim();
            existing.paseo = paseo;
            existing.phase = phase;
            existing.completed = completed;
            existing.waiters.push(resolve);
          } else {
            this.pendingCompletedTurns.set(agentId, {
              turnId: turnId.trim(),
              paseo,
              phase,
              completed,
              waiters: [resolve],
            });
          }
        });
        return waiter;
      }
      return;
    }
    if (!this.state) return;
    // A finished entity does no more work on later turns: no extra refresh,
    // timeline read or model call. Only a not-yet-repaired legacy
    // `done + model_failed|provider_unavailable` entry is still inspected,
    // because whether it may be repaired depends on the live title.
    const prior = this.state.agents[agentId];
    if (prior && prior.status !== "pending" && prior.status !== "error" &&
      !isUnrepairedLegacyEntry(prior)) {
      // Nothing left to name for this session. Only a workspace still waiting
      // for its own first task, or one stuck on our fallback while this session
      // already holds a verified title, can need this turn. The cheap state
      // check avoids extra reads on ordinary later turns; the live title and
      // first-task ownership are verified again before any write.
      const workspaceId = prior.workspaceId;
      const workspacePending = workspaceId !== undefined &&
        this.isWorkspaceFirstTaskOpen(this.state.workspaces[workspaceId]);
      const repairable = workspaceId !== undefined &&
        this.needsTurnRepair(this.state.workspaces[workspaceId]) &&
        (prior.status === "done" || prior.status === "skipped");
      if (workspaceId !== undefined && !workspacePending && !repairable) return;
    }
    // Claim before any await so two hooks cannot both pass the state check.
    this.processingAgents.add(agentId);
    try {
      const settings = await this.currentSettings();
      if (!settings || this.disposed) return;
      const refreshed = await paseo.agents.ref(agentId).refresh();
      if (this.disposed) return;
      const agent = refreshed?.agent;
      if (!agent || agent.background || isSubagent(agent) || isHelperAgent(agent) || isInsideDirectory(agent.cwd, helperDirectory())) {
        this.state.agents[agentId] = { ...this.state.agents[agentId], status: "skipped", at: now() };
        return;
      }
      if (!agent.workspaceId) {
        this.state.agents[agentId] = { ...this.state.agents[agentId], status: "skipped", at: now() };
        return;
      }
      const workspace = await paseo.workspaces.ref(agent.workspaceId).refresh();
      if (this.disposed) return;
      if (!workspace || workspace.background || isInsideDirectory(workspace.workspaceDirectory, helperDirectory())) {
        this.state.agents[agentId] = { ...this.state.agents[agentId], status: "skipped", at: now() };
        return;
      }
      // Remember the workspace so a named session can skip later turns without
      // another refresh or timeline read. Persist once for an older state file.
      const remembered = this.state.agents[agentId]?.workspaceId === agent.workspaceId;
      this.state.agents[agentId] = {
        ...(this.state.agents[agentId] ?? { status: "pending", at: now() }),
        workspaceId: agent.workspaceId,
      };
      if (!remembered) await this.save();
      const prompt = await this.readFirstPrompt(paseo, agent.id);
      if (!prompt || this.disposed) return;

      // The workspace keeps its existing first-task behaviour: it is named from
      // the workspace's first task, on that first turn (or a reconcile scan).
      const onFirstTurn = turnId === null || prompt.turnId === null || prompt.turnId === turnId;
      if (onFirstTurn) {
        await this.nameWorkspaceFromFirstTask(paseo, settings, agent, workspace, prompt);
      }

      // A session is named only after a completed turn produced a real answer,
      // from the first question and that answer together.
      const attemptsBeforeNaming = this.state.agents[agentId]?.attempts ?? 0;
      await this.nameSession(paseo, settings, agent, workspace, prompt, turnId, phase, completed);
      // A session that now has a verified title can unstick a workspace whose
      // own first-task naming ended on a fallback. Adoption is free. The
      // fallback's model retry must not add a second model call to a hook that
      // session naming already spent one in, so it waits for a later turn in
      // that case (and is unaffected when session naming is disabled).
      const sessionNamingSpentModel = (this.state.agents[agentId]?.attempts ?? 0) > attemptsBeforeNaming;
      if (settings.autoNameWorkspaces) {
        const allowModelRetry = phase === "after" && completed && !sessionNamingSpentModel;
        await this.repairWorkspaceFromSession(paseo, settings, agent, prompt, turnId, allowModelRetry);
      }
    } catch {
      if (this.state && !this.disposed) {
        this.state.agents[agentId] = { ...this.state.agents[agentId], status: "error", at: now(), error: "internal_failed" };
        await this.save();
      }
    } finally {
      this.processingAgents.delete(agentId);
      this.drainPendingCompletedTurn(agentId);
    }
  }

  /**
   * Runs the newest real completion that waited behind this engine's agent
   * claim. A disposed engine only releases its waiters and runs nothing.
   */
  private drainPendingCompletedTurn(agentId: string): void {
    const pending = this.pendingCompletedTurns.get(agentId);
    if (!pending) return;
    this.pendingCompletedTurns.delete(agentId);
    const done = () => {
      for (const resolve of pending.waiters) resolve();
    };
    if (this.disposed) {
      done();
      return;
    }
    void this.processAgent(agentId, pending.turnId, pending.paseo, pending.phase, pending.completed)
      .catch(() => undefined)
      .finally(done);
  }

  /** Workspace first-task naming; unchanged apart from living in its own step. */
  private async nameWorkspaceFromFirstTask(
    paseo: PaseoApi,
    settings: ChineseTitlesSettings,
    agent: PaseoAgent,
    workspace: PaseoWorkspace,
    prompt: { text: string; turnId: string | null; at: string },
  ): Promise<void> {
    if (!this.state || this.disposed) return;
    if (this.processingWorkspaces.has(workspace.id)) return;
    const workspaceState = this.state.workspaces[workspace.id];
    if (!settings.autoNameWorkspaces || !this.isWorkspaceFirstTaskOpen(workspaceState)) return;
    this.processingWorkspaces.add(workspace.id);
    let workspaceResult: GenerationResult | null = null;
    try {
      const winner = await this.pickWorkspaceFirstTask(paseo, workspace.id, agent.id, prompt);
      if (this.disposed) return;
      const workspacePrompt = winner?.text ?? prompt.text;
      const seededTitle = seededWorkspaceTitle(workspace.metadata);
      const eligible = Boolean(
        winner !== null &&
        (isProvisional(workspace.title, workspacePrompt) ||
          (seededTitle !== null && workspace.title === seededTitle)),
      );
      if (!eligible) return;
      this.state.workspaces[workspace.id] = { status: "generating", at: now(), previousTitle: workspace.title ?? null };
      await this.save();
      if (this.disposed) return;
      // The first-task naming shares the hook's bounded budget: an explicit
      // model timeout and one absolute deadline keep a slow model from leaving
      // the workspace in `generating` past the transport timeout.
      workspaceResult = await generateTitle(paseo, settings, {
        kind: "workspace",
        prompt: workspacePrompt,
        projectName: workspace.projectDisplayName,
        baseName: workspace.name,
        projectId: workspace.projectId,
        maxChars: settings.titleMaxChars,
      }, {
        timeoutMs: SESSION_MODEL_TIMEOUT_MS,
        deadlineAt: Date.now() + SESSION_NAMING_BUDGET_MS,
        isActive: () => !this.disposed,
      });
      if (this.disposed) return;
      // Re-read the original override. Only one final write; no placeholder.
      const current = await paseo.workspaces.ref(workspace.id).refresh();
      // A stopped module must not write after its model/refresh awaits.
      if (this.disposed) return;
      const previous = this.state.workspaces[workspace.id]?.previousTitle ?? null;
      const finalTitle = distinctWorkspaceTitle(workspaceResult.title, workspacePrompt, settings.titleMaxChars);
      if (current && (current.title === previous || current.title === null || current.title === "" || isProvisional(current.title, workspacePrompt))) {
        await paseo.workspaces.ref(workspace.id).setTitle(finalTitle);
        const verified = await paseo.workspaces.ref(workspace.id).refresh();
        if (this.disposed) return;
        if (verified?.title !== finalTitle) {
          this.state.workspaces[workspace.id] = { status: "error", at: now(), error: "verification_failed" };
        } else {
          this.state.workspaces[workspace.id] = {
            status: "done",
            at: now(),
            title: finalTitle,
            previousTitle: previous,
            ...(workspaceResult.errorCode ? { error: workspaceResult.errorCode } : {}),
          };
        }
      } else {
        // A manual rename won the race; never clobber it.
        this.state.workspaces[workspace.id] = { status: "skipped", at: now(), previousTitle: previous };
      }
    } finally {
      this.processingWorkspaces.delete(workspace.id);
      if (!this.disposed && this.state) await this.save();
    }
  }

  /**
   * Automatic session naming. The material is the first user question plus the
   * substantive answer of the completed turn, so the title reflects what the
   * session actually did instead of Paseo's first-sentence provisional text.
   *
   * One model failure keeps the provisional title and spends one attempt; only
   * a later, different completed turn may spend the second. A duplicate event,
   * a restart, a failed or tool-only turn and concurrent hooks never spend an
   * attempt they have not been recorded as spending.
   */
  private async nameSession(
    paseo: PaseoApi,
    settings: ChineseTitlesSettings,
    agent: PaseoAgent,
    workspace: PaseoWorkspace,
    prompt: { text: string; turnId: string | null; at: string },
    turnId: string | null,
    phase: "before" | "after",
    completed: boolean,
  ): Promise<void> {
    if (!this.state) return;
    // Sending a prompt is not an answer. Only the after-turn hook may name.
    if (phase !== "after") return;
    // Automatic session naming stays opt-in; a disabled setting leaves any
    // recorded state untouched for when the user enables it again.
    if (!settings.autoNameSessions) return;
    const agentState = this.state.agents[agent.id];
    // A legacy baseline entry is never touched, and a skipped entry has already
    // stopped. `done` is handled by the repair rule below.
    if (agentState?.status === "legacy" || agentState?.status === "skipped") return;

    const provisional = isProvisional(agent.title, prompt.text);
    // A named session is an explicit choice unless it still equals the title we
    // recorded for a not-yet-verified repair candidate.
    const repairCandidate = isLegacyRepairCandidate(agentState, agent.title);
    if (!provisional && !repairCandidate) {
      if (agentState?.status === "pending" || agentState?.status === "error" || agentState?.status === "generating") {
        this.state.agents[agent.id] = { ...agentState, status: "skipped", at: now() };
        await this.save();
      } else if (isUnrepairedLegacyEntry(agentState)) {
        // The live title differs from the recorded fallback: the user renamed
        // it. Close the one-time repair question so later turns do no work.
        this.state.agents[agent.id] = { ...agentState, repairUsed: true, at: now() };
        await this.save();
      }
      return;
    }

    // Automatic session naming requires a real completed turn with a real turn
    // id. A reconcile scan has neither, and a running, failed or canceled turn
    // may still stream long text: none of them may read material or call the
    // model, and none may infer success from text alone.
    const realTurnId = typeof turnId === "string" && turnId.trim().length > 0 ? turnId.trim() : null;
    if (this.disposed) return;
    if (!completed || realTurnId === null) return;

    // One deadline covers the scan, the model and the single write, so a slow
    // step cannot push the others past the daemon's hook timeout.
    const namingDeadlineAt = Date.now() + SESSION_NAMING_BUDGET_MS;
    const material = await readSessionNamingMaterial(paseo, agent.id, {
      turnId: realTurnId,
      deadlineAt: namingDeadlineAt,
      isActive: () => !this.disposed,
    });
    if (this.disposed) return;
    const hasAnswer = Boolean(material?.answer);
    const plan = planSessionNaming({
      state: agentState,
      currentTitle: agent.title,
      prompt: prompt.text,
      hasAnswer,
      turnId: realTurnId,
      completed,
      maxAttempts: MAX_SESSION_ATTEMPTS,
      provisional,
    });
    if (plan.kind === "generate") {
      // Persist the spent attempt before the model call. A crash or restart
      // during generation must not hand the same turn a fresh attempt, and a
      // duplicate event for this turn is then recognised by `lastTurnId`.
      this.state.agents[agent.id] = {
        status: "pending",
        at: now(),
        attempts: plan.attempt,
        lastTurnId: realTurnId,
        workspaceId: agent.workspaceId,
        ...(plan.repair ? { repairUsed: true } : {}),
      };
      await this.save();
      if (this.disposed) return;
      const generated = await generateSessionTitle(paseo, settings, {
        question: material?.question ?? prompt.text,
        answer: material?.answer ?? "",
        projectName: workspace.projectDisplayName,
        baseName: workspace.name,
        projectId: workspace.projectId,
        maxChars: settings.titleMaxChars,
      }, {
        timeoutMs: SESSION_MODEL_TIMEOUT_MS,
        deadlineAt: namingDeadlineAt,
        isActive: () => !this.disposed,
      });
      if (this.disposed) return;
      // Keep the workspace on every recorded outcome so a finished session can
      // skip later turns without another refresh.
      const record = (state: SessionNamingState) => {
        this.state!.agents[agent.id] = { ...state, workspaceId: agent.workspaceId };
      };
      if (!generated.title) {
        // No usable model title: the live provisional title stays as it is.
        record(afterSessionFailure({
          errorCode: generated.errorCode ?? "model_failed",
          attempt: plan.attempt,
          maxAttempts: MAX_SESSION_ATTEMPTS,
          turnId: realTurnId,
          repair: plan.repair,
          at: now(),
        }));
        await this.save();
        return;
      }
      // Re-read immediately before the only write: a manual rename that landed
      // during generation must win, and an agent that disappeared, was archived
      // or moved to another workspace must not be renamed through a stale ref.
      const current = (await paseo.agents.ref(agent.id).refresh())?.agent;
      if (this.disposed) return;
      const liveTitle = current?.title?.trim() ?? "";
      // A missing agent refreshes to `undefined`; the provisional check would
      // treat that as "still ours", so existence is checked first.
      const stillOurs = current !== undefined &&
        (current.workspaceId ?? null) === (agent.workspaceId ?? null) &&
        !current.archivedAt &&
        (isProvisional(current.title, prompt.text) ||
          (plan.repair && liveTitle === agentState?.title?.trim()));
      if (!stillOurs) {
        this.state.agents[agent.id] = {
          status: "skipped",
          at: now(),
          attempts: plan.attempt,
          lastTurnId: realTurnId,
          workspaceId: agent.workspaceId,
          ...(plan.repair ? { repairUsed: true } : {}),
        };
        await this.save();
        return;
      }
      // The whole naming step shares one deadline. If the refresh and the model
      // used it up, the CLI write would outlive the hook timeout, so record a
      // timeout instead of starting a rename that cannot be verified in time.
      const remainingMs = namingDeadlineAt - Date.now();
      if (remainingMs < RENAME_MIN_BUDGET_MS) {
        record(afterSessionFailure({
          errorCode: "timeout",
          attempt: plan.attempt,
          maxAttempts: MAX_SESSION_ATTEMPTS,
          turnId: realTurnId,
          repair: plan.repair,
          at: now(),
        }));
        await this.save();
        return;
      }
      const renameTimeoutMs = Math.min(remainingMs - RENAME_VERIFY_RESERVE_MS, RENAME_MAX_TIMEOUT_MS);
      // The turn hook can outlive a switch-off; never rename for a stopped module.
      if (this.disposed) return;
      const renamed = await this.renameAgent(settings, agent.id, generated.title, renameTimeoutMs);
      const verified = renamed.ok ? await paseo.agents.ref(agent.id).refresh() : null;
      if (this.disposed) return;
      if (!renamed.ok || verified?.agent.title?.trim() !== generated.title) {
        // A failed or unverified write is not a model failure: spend this
        // attempt but keep the remaining one for a later completed turn, so a
        // transient CLI timeout does not strand the session forever.
        const error = renamed.ok ? "verification_failed" : renamed.failure ?? "failed";
        record(afterSessionFailure({
          errorCode: error,
          attempt: plan.attempt,
          maxAttempts: MAX_SESSION_ATTEMPTS,
          turnId: realTurnId,
          repair: plan.repair,
          at: now(),
        }));
        if (!renamed.ok) {
          console.warn("[paseo-chinese-titles] agent rename CLI failed", { agentId: agent.id, code: error });
        }
        await this.save();
        return;
      }
      record(afterSessionSuccess({
        title: generated.title,
        attempt: plan.attempt,
        turnId: realTurnId,
        repair: plan.repair,
        at: now(),
      }));
      await this.save();
      return;
    }
    if (plan.kind === "blocked" && plan.reason === "exhausted") {
      if (this.disposed) return;
      // Both attempts are spent: stop looking at this session.
      this.state.agents[agent.id] = {
        status: "skipped",
        at: now(),
        workspaceId: agent.workspaceId,
        ...(agentState?.error ? { error: agentState.error } : {}),
        ...(agentState?.attempts !== undefined ? { attempts: agentState.attempts } : {}),
        ...(agentState?.lastTurnId !== undefined ? { lastTurnId: agentState.lastTurnId } : {}),
      };
      await this.save();
    }
  }

  /**
   * Adopts a verified session title for a workspace that the plugin itself left
   * on a fallback, but only when that session owns the workspace's first task
   * and the workspace is still showing exactly the placeholder written. Every
   * other case leaves the workspace alone; the panel's manual action remains
   * the explicit way to name anything else.
   */
  private async repairWorkspaceFromSession(
    paseo: PaseoApi,
    settings: ChineseTitlesSettings,
    agent: PaseoAgent,
    /** This session's own first prompt, when its own hook supplied it. */
    ownPrompt: { text: string; turnId: string | null; at: string } | null,
    turnId: string | null,
    allowModelRetry: boolean,
  ): Promise<boolean> {
    if (!this.state || this.disposed || !agent.workspaceId) return false;
    const workspaceId = agent.workspaceId;
    const workspaceState = this.state.workspaces[workspaceId];
    if (!workspaceState || !this.adoptableFallback(workspaceState)) return false;
    if (this.processingWorkspaces.has(workspaceId)) return false;
    this.processingWorkspaces.add(workspaceId);
    try {
      const workspace = await paseo.workspaces.ref(workspaceId).refresh();
      if (this.disposed) return false;
      if (!workspace || workspace.background || workspace.archivingAt ||
        isInsideDirectory(workspace.workspaceDirectory, helperDirectory())) return false;
      // The same turn may have just renamed the session, so the caller's copy
      // can still hold the provisional title. Read the live one.
      const session = (await paseo.agents.ref(agent.id).refresh())?.agent;
      if (this.disposed) return false;
      if (!session || session.archivedAt || session.workspaceId !== workspaceId) return false;
      // Cheap metadata pre-check: a session created after the fallback was
      // recorded cannot own the task that produced it, so its later turns skip
      // this path without listing the workspace's sessions at all.
      const sessionCreatedAt = Date.parse(session.createdAt ?? "");
      const fallbackAt = Date.parse(workspaceState.at);
      if (Number.isFinite(sessionCreatedAt) && Number.isFinite(fallbackAt) && sessionCreatedAt > fallbackAt) return false;
      // The title this run is allowed to replace, as confirmed by the first
      // read. Everything below must still match it before any write.
      const expectedTitle = workspace.title ?? null;
      // Ownership comes from list metadata only: this path never reads another
      // session's messages. A session created after the fallback was recorded
      // cannot have owned the task that produced it, and an unprovable owner
      // leaves the placeholder alone.
      const owner = await this.firstTaskOwnerOf(paseo, workspaceId, workspaceState.at);
      if (this.disposed) return false;
      const isOwner = owner.kind === "owner" && owner.id === agent.id;
      const firstTask = isOwner ? ownPrompt?.text ?? null : null;
      const decision = planWorkspaceRepair({
        workspaceState: this.state.workspaces[workspaceId],
        liveTitle: workspace.title,
        firstTask,
        sessionTitle: session.title,
        sessionState: this.state.agents[agent.id],
        firstTaskOwner: isOwner,
        idle: true,
        maxChars: settings.titleMaxChars,
      });
      if (decision.kind !== "repair") {
        // No verified session title to adopt. The fallback itself still gets
        // its one model retry, but only from the session that owns the first
        // task and only on a provably later completed turn: repeating the same
        // failing call on the turn that just produced the fallback would only
        // spend tokens. A later conversation can never re-title the workspace.
        const laterTurn = turnId !== null && ownPrompt !== null && turnId !== ownPrompt.turnId;
        if (allowModelRetry && isOwner && laterTurn && firstTask !== null && planWorkspaceRetry({
          workspaceState: this.state.workspaces[workspaceId],
          liveTitle: workspace.title,
        }).kind === "retry") {
          return await this.retryWorkspaceFallback(paseo, settings, workspace, firstTask);
        }
        return false;
      }
      // Ownership lookup (and the model retry path) reads the daemon more than
      // once, so a manual rename can land in between. Re-read both objects
      // immediately before the only write: the workspace must still exist, be
      // writable in the same form, and still show exactly the placeholder this
      // run confirmed; the donating session must still be live and unchanged.
      const current = await paseo.workspaces.ref(workspaceId).refresh().catch(() => null);
      if (this.disposed) return false;
      if (!current || current.background || current.archivingAt ||
        isInsideDirectory(current.workspaceDirectory, helperDirectory())) return false;
      if ((current.title ?? null) !== expectedTitle || expectedTitle !== workspaceState.title?.trim()) return false;
      const liveSession = (await paseo.agents.ref(agent.id).refresh().catch(() => null))?.agent;
      if (this.disposed) return false;
      if (!liveSession || liveSession.archivedAt || liveSession.workspaceId !== workspaceId) return false;
      if (liveSession.title?.trim() !== decision.title) return false;
      if (this.disposed) return false;
      const previous = expectedTitle;
      try {
        await paseo.workspaces.ref(workspaceId).setTitle(decision.title);
      } catch {
        // A failed write leaves the recorded fallback in place, so a later
        // turn or process may try once more; nothing else is changed.
        return false;
      }
      const verified = await paseo.workspaces.ref(workspaceId).refresh().catch(() => null);
      if (this.disposed) return false;
      if (verified?.title !== decision.title) {
        this.state.workspaces[workspaceId] = { status: "error", at: now(), error: "verification_failed", previousTitle: previous };
        return false;
      }
      this.state.workspaces[workspaceId] = {
        status: "done",
        at: now(),
        title: decision.title,
        previousTitle: previous,
        repairUsed: true,
      };
      await this.save();
      return true;
    } finally {
      this.processingWorkspaces.delete(workspaceId);
    }
  }

  /**
   * The fallback's single model retry. It runs only from the first-task owner
   * and only on a later completed turn, inside its own short budget, and writes
   * nothing when the model has no usable title: the recorded fallback stays.
   */
  private async retryWorkspaceFallback(
    paseo: PaseoApi,
    settings: ChineseTitlesSettings,
    workspace: PaseoWorkspace,
    firstTask: string,
  ): Promise<boolean> {
    if (!this.state || this.disposed) return false;
    const entry = this.state.workspaces[workspace.id];
    if (!entry) return false;
    // Spending the retry closes the turn path: later turns must not re-read
    // this workspace's timelines on every prompt. A verified session title that
    // appears later is still adopted by the reconcile sweep.
    this.state.workspaces[workspace.id] = { ...entry, retryUsed: true };
    await this.save();
    // A switch-off while the bookkeeping save was queued must not reach the
    // model (or let a freshly reopened engine's helper run be duplicated).
    if (this.disposed) return false;
    const deadlineAt = Date.now() + WORKSPACE_RETRY_BUDGET_MS;
    const generated = await generateTitle(paseo, settings, {
      kind: "workspace",
      prompt: firstTask,
      projectName: workspace.projectDisplayName,
      baseName: workspace.name,
      projectId: workspace.projectId,
      maxChars: settings.titleMaxChars,
    }, {
      timeoutMs: WORKSPACE_RETRY_MODEL_MS,
      deadlineAt: deadlineAt - WORKSPACE_RETRY_WRITE_RESERVE_MS,
      isActive: () => !this.disposed,
    });
    if (this.disposed) return false;
    const current = await paseo.workspaces.ref(workspace.id).refresh().catch(() => null);
    if (this.disposed) return false;
    // A manual rename (or any other writer) during the model call wins.
    if (!current || current.title !== entry.title) return false;
    if (!generated.title || generated.errorCode) return false;
    if (Date.now() >= deadlineAt - WORKSPACE_RETRY_WRITE_RESERVE_MS) return false;
    const finalTitle = distinctWorkspaceTitle(generated.title, firstTask, settings.titleMaxChars);
    if (this.disposed) return false;
    try {
      await paseo.workspaces.ref(workspace.id).setTitle(finalTitle);
    } catch {
      return false;
    }
    const verified = await paseo.workspaces.ref(workspace.id).refresh().catch(() => null);
    if (this.disposed) return false;
    if (verified?.title !== finalTitle) {
      this.state.workspaces[workspace.id] = { ...entry, status: "error", at: now(), error: "verification_failed", retryUsed: true };
      await this.save();
      return false;
    }
    this.state.workspaces[workspace.id] = {
      status: "done",
      at: now(),
      title: finalTitle,
      previousTitle: entry.title ?? null,
      retryUsed: true,
    };
    await this.save();
    return true;
  }

  /**
   * One bounded sweep for workspaces that were stuck before this process
   * started. Without a hook for their old sessions nothing else would revisit
   * them. Each workspace is attempted once per process; later sessions are
   * handled by their own turn hook. The sweep has a deadline and a workspace
   * cap so a passive reconcile can never turn into a long background scan.
   */
  private async repairPlaceholderWorkspaces(
    paseo: PaseoApi,
    settings: ChineseTitlesSettings,
    allAgents: readonly PaseoAgent[],
  ): Promise<void> {
    if (!this.state || this.disposed) return;
    const deadlineAt = Date.now() + SWEEP_BUDGET_MS;
    let budget = SWEEP_WORKSPACE_CAP;
    for (const [workspaceId, entry] of Object.entries(this.state.workspaces)) {
      if (this.disposed || budget <= 0 || Date.now() >= deadlineAt) break;
      if (!this.adoptableFallback(entry) || this.repairScanned.has(workspaceId)) continue;
      const owners = ownershipCandidates(allAgents, workspaceId);
      // Only the one session metadata proves to own the first task may donate,
      // and only when this plugin already verified its title. No message text
      // is read: the sweep has no session hook to supply a prompt.
      const owner = pickFirstTaskOwner(
        owners.map((candidate) => ({
          id: candidate.id,
          createdAt: candidate.createdAt,
          lastUserMessageAt: candidate.lastUserMessageAt,
        })),
        entry.at,
      );
      // Nothing is settled while the owner has no verified title yet: naming
      // may finish in a later tick. Deciding ownership costs no I/O because the
      // agent list is already in hand, so an unknown owner is simply retried.
      if (owner.kind !== "owner") continue;
      const donor = owners.find((candidate) => candidate.id === owner.id);
      const donorState = donor ? this.state.agents[donor.id] : undefined;
      if (!donor || !donorState || donorState.status !== "done" || donorState.error ||
        donorState.title?.trim() !== donor.title?.trim()) continue;
      this.repairScanned.add(workspaceId);
      budget -= 1;
      if (Date.now() >= deadlineAt) break;
      // The sweep never spends a model call: it only adopts an existing
      // verified session title, and it has no prompt to compare it against.
      await this.repairWorkspaceFromSession(paseo, settings, donor, null, null, false);
    }
  }

  /** A workspace whose first-task naming has not reached a terminal state. */
  private isWorkspaceFirstTaskOpen(entry: ChineseTitlesState["workspaces"][string] | undefined): boolean {
    return entry?.status === "pending" || entry?.status === "generating";
  }

  /** A workspace still showing the fallback this plugin wrote, not yet adopted. */
  private adoptableFallback(entry: ChineseTitlesState["workspaces"][string]): boolean {
    return isRecordedFallback(entry) && entry.repairUsed !== true;
  }

  /**
   * Whether an ordinary turn should revisit this workspace at all. A spent
   * model retry closes the turn path; the cheaper reconcile sweep still adopts
   * a verified session title that appears afterwards.
   */
  private needsTurnRepair(entry: ChineseTitlesState["workspaces"][string]): boolean {
    return this.adoptableFallback(entry) && entry.retryUsed !== true;
  }

  /**
   * The workspace's first-task owner, from agent list metadata only.
   *
   * The repair path must not read another session's messages, so it cannot use
   * the timeline-based `pickWorkspaceFirstTask`. Only metadata decides: the
   * session must have received a user message, it must have existed when the
   * fallback was recorded, and it must be the only such session. Two possible
   * owners cannot be separated without reading text, so the workspace is left
   * alone rather than attributed to a guess.
   */
  private async firstTaskOwnerOf(
    paseo: PaseoApi,
    workspaceId: string,
    fallbackRecordedAt: string,
  ): Promise<ReturnType<typeof pickFirstTaskOwner>> {
    const agents = ownershipCandidates(await this.listAgents(paseo), workspaceId);
    return pickFirstTaskOwner(
      agents.map((candidate) => ({
        id: candidate.id,
        createdAt: candidate.createdAt,
        lastUserMessageAt: candidate.lastUserMessageAt,
      })),
      fallbackRecordedAt,
    );
  }

  private async pickWorkspaceFirstTask(
    paseo: PaseoApi,
    workspaceId: string,
    currentAgentId: string,
    currentPrompt: { text: string; turnId: string | null; at: string },
  ): Promise<FirstTaskFact | null> {
    if (this.disposed) return null;
    const agents = (await this.listAgents(paseo)).filter((candidate) =>
      candidate.workspaceId === workspaceId &&
      !candidate.background &&
      !isSubagent(candidate) &&
      !isHelperAgent(candidate));
    if (this.disposed) return null;
    const facts: FirstTaskFact[] = [];
    for (const candidate of agents) {
      if (this.disposed) return null;
      if (candidate.id === currentAgentId) {
        facts.push({ id: candidate.id, text: currentPrompt.text, turnId: currentPrompt.turnId, at: currentPrompt.at });
        continue;
      }
      if (!candidate.lastUserMessageAt) continue;
      const first = await this.readFirstPrompt(paseo, candidate.id).catch(() => null);
      // A switch-off stops the scan; an unreadable candidate (for example a
      // reset timeline) is skipped so it cannot hide the real first task.
      if (this.disposed) return null;
      if (!first) continue;
      facts.push({ id: candidate.id, text: first.text, turnId: first.turnId, at: first.at });
    }
    return pickFirstTask(facts);
  }

  /**
   * The first visible user message. It is read forward from the head with a
   * small page and time budget: the hook that calls it must stay inside the
   * daemon's hook timeout, and a discontinuity page proves nothing about the
   * real opening.
   */
  private async readFirstPrompt(paseo: PaseoApi, agentId: string): Promise<{ text: string; turnId: string | null; at: string } | null> {
    const timeline = paseo.agents.ref(agentId).timeline;
    const deadlineAt = Date.now() + 5_000;
    let cursor: { epoch: string; seq: number } | undefined;
    for (let page = 0; page < 50; page += 1) {
      if (this.disposed) return null;
      if (Date.now() >= deadlineAt) return null;
      const result = await timeline.refetch({
        direction: "after",
        projection: "projected",
        limit: 20,
        ...(cursor ? { cursor } : {}),
      });
      // A page that resolved after dispose must not trigger another page.
      if (this.disposed) return null;
      if (result.error) return null;
      // A stale cursor or sequence gap makes the daemon return a tail page.
      // That page may start mid-session, so it can never prove the real first
      // prompt, and a first page that is already such a reset is no exception.
      if (isDiscontinuous(result)) return null;
      for (const entry of result.entries ?? []) {
        if (entry.item.type === "user_message" && entry.item.text.trim()) {
          return { text: entry.item.text, turnId: entry.turnId ?? null, at: entry.timestamp };
        }
      }
      if (!result.hasNewer || !result.endCursor) return null;
      cursor = result.endCursor;
    }
    return null;
  }
}
