import type { ChineseTitlesSettings } from "../../shared/titles/settings.ts";
import type { ConversationGenerationResult } from "./helper";
import type { PaseoAgent, PaseoApi } from "./paseo-types";
import type { ConversationExcerpt } from "../../shared/titles/transcript.ts";
import { selectableSessionsFor, resolveSessionSelection, isSelectableSession } from "../../shared/titles/session-options.ts";
import { sanitizeConversationTitle, truncateChars } from "../../shared/titles/title.ts";
import { helperDirectory, isInsideDirectory } from "./state.ts";
import { isDeniedError } from "./caller.ts";

/**
 * A manual regeneration runs in the plugin's background job, not inside the
 * daemon's 30 s plugin RPC transport. The panel starts the job, receives an id
 * immediately and reads its state. This deadline therefore bounds the task
 * itself: a long conversation may condense several parts and still write.
 */
const MANUAL_GENERATION_DEADLINE_MS = 120_000;
/** One model step (a digest or the final title) gets its own bounded share. */
const GENERATION_DEADLINE_MS = 35_000;
/** Reserve time for the final read, setTitle/rename and verification. */
const WRITE_RESERVE_MS = 6_000;
/** Two writes plus two verifications need a little more than one. */
const DOUBLE_WRITE_RESERVE_MS = 9_000;

export type RegenerateStatus = "done" | "partial" | "busy" | "needs_selection" | "skipped" | "error" | "preview";

/**
 * What a generation proposed, without having written anything. The originals
 * are the snapshot the preview was built against; the apply step re-reads them
 * and refuses to overwrite a title that changed in the meantime.
 */
export interface TitlePreview {
  workspaceId: string;
  agentId: string;
  scope: RegenerateScope;
  workspaceOriginal: string | null;
  sessionOriginal: string | null;
  proposed: string;
  maxChars: number;
}

/** Where the one generated summary is written. Omitted means the legacy workspace-only action. */
export type RegenerateScope = "both" | "workspace" | "session";

/**
 * Which step the run reached when it failed. Set on a mutable object owned by
 * the background job, so a failure keeps its stage even where the returned
 * result carries no `agentId` (an early deadline check, a thrown error). It is
 * internal diagnostics only: no RPC field, no text, no request id.
 */
export type RegenerationStage =
  | "workspace_read"
  | "agent_list"
  | "session_select"
  | "conversation_read"
  | "model_generation"
  | "write_preflight"
  | "workspace_write"
  | "session_write"
  | "state_save";

/**
 * Which clock stopped a timeout: the task deadline this run measured, the
 * session CLI's own budget, or one of the helper's own clocks (which one is
 * decided inside helper.ts and passed through). A controlled value only; no
 * provider, CLI or exception text is ever stored.
 */
export type TimeoutSource =
  | "task_deadline"
  | "cli"
  /** A helper timeout with no metadata: the generic bucket kept for older runs. */
  | "helper"
  | "helper_start_deadline"
  | "helper_turn_deadline"
  | "helper_turn_cap"
  | "helper_sdk_timeout";

export interface RegenerationDiagnostics {
  stage?: RegenerationStage;
  /** The selected Paseo session, recorded as soon as selection resolves. */
  agentId?: string;
  /** Measured ms a failing timeout compared against; only ever set by a timeout. */
  budgetMs?: number;
  /** Which clock timed out; only ever set by a timeout. */
  timeoutSource?: TimeoutSource;
}

export interface RegenerateResult {
  /** Present only for status "preview": nothing was written. */
  preview?: TitlePreview;
  status: RegenerateStatus;
  /** The summary title, present whenever the model returned one. */
  title?: string;
  reason?: string;
  workspaceUpdated: boolean;
  sessionUpdated: boolean;
  /** The session whose conversation was summarised; internal to the engine. */
  agentId?: string;
  /** Present only when some readable turns were not covered; `reason` names the limit. */
  coverage?: { kind: "partial"; reason?: string; turns: number };
}

export interface SessionRenameResult {
  ok: boolean;
  failure?: string;
}

/**
 * The authorization probe shared by the engine and the RPC handlers. Boolean
 * results stay supported for older/internal callers; named failures preserve
 * an explicit denial, an unconfirmed permission read and a missing target
 * instead of collapsing all three into permission_denied. A successful probe
 * may carry the target snapshots read during that final check so the write
 * compares against the last actual target state without another await.
 */
export interface AuthorizationSnapshot {
  workspace?: Awaited<ReturnType<ReturnType<PaseoApi["workspaces"]["ref"]>["refresh"]>> | null;
  agent?: Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>> | null;
}

export interface AuthorizationSuccess {
  ok: true;
  snapshot?: AuthorizationSnapshot;
}

export type AuthorizationResult =
  | boolean
  | "permission_denied"
  | "read_failed"
  | "workspace_not_found"
  | "session_not_found"
  | AuthorizationSuccess;

export type AuthorizationFailure = "permission_denied" | "read_failed" | "workspace_not_found" | "session_not_found";

/** The target about to be written: its snapshot must be read last. */
export type AuthorizationTarget = "workspace" | "session";

export function isAuthorizationSuccess(result: AuthorizationResult): result is AuthorizationSuccess | true {
  return result === true || (typeof result === "object" && result !== null && result.ok === true);
}

export function authorizationSnapshot(result: AuthorizationResult): AuthorizationSnapshot {
  return typeof result === "object" && result !== null && result.ok === true && result.snapshot
    ? result.snapshot
    : {};
}

/** A successful authorization object can only carry the snapshots read by that check. */
function snapshotWasRead<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined;
}

/** Same title rule as the preflight; a snapshot must be compared, not re-read. */
function snapshotTitleChanged(original: string | null, value: string | null | undefined): boolean {
  return value !== undefined && normalizedTitle(value) !== original;
}

export function authorizationFailure(result: AuthorizationResult): AuthorizationFailure | null {
  if (isAuthorizationSuccess(result)) return null;
  if (result === false) return "permission_denied";
  return typeof result === "string" ? result : "read_failed";
}

/** Raised by a caller-scoped read/write when the daemon denied access. */
export class CallerAccessDeniedError extends Error {
  constructor(message = "caller_access_denied") {
    super(message);
    this.name = "CallerAccessDeniedError";
  }
}

interface SessionRenameContext {
  paseo: PaseoApi;
  agentId: string;
  title: string;
  timeoutMs: number;
  renameSession: (agentId: string, title: string, timeoutMs: number) => Promise<SessionRenameResult>;
  isCancelled: () => boolean;
}

/**
 * Writes a session title through the caller's own scoped client when the host
 * exposes `agent.update`; older hosts fall back to the official CLI after
 * proving the target is still inside the caller's scope. Either path keeps the
 * caller's permission and scope checks authoritative.
 */
async function renameSessionForCaller(context: SessionRenameContext): Promise<SessionRenameResult & { reason?: string }> {
  const { paseo, agentId, title } = context;
  const handle = paseo.agents.ref(agentId) as unknown as { update?: (patch: { title: string }) => Promise<void> };
  if (typeof handle.update === "function") {
    try {
      await handle.update({ title });
      return { ok: true };
    } catch (error) {
      return { ok: false, failure: isDeniedError(error) ? "permission_denied" : "failed" };
    }
  }
  // Older hosts have no scoped agent update. Never fall back to the CLI's
  // daemon-owner credential: the caller's own writer (if injected) may run,
  // otherwise the write is explicitly unavailable.
  if (context.isCancelled()) return { ok: false, failure: "cancelled" };
  try {
    return await context.renameSession(agentId, title, context.timeoutMs);
  } catch (error) {
    return { ok: false, failure: isDeniedError(error) ? "permission_denied" : "failed" };
  }
}

export interface RegenerateOptions {
  paseo: PaseoApi;
  settings: ChineseTitlesSettings;
  workspaceId: string;
  /** Explicit user choice. Omitted only when the workspace has exactly one eligible session. */
  agentId?: string;
  /** Defaults to "workspace" so an older client keeps its previous behaviour. */
  scope?: RegenerateScope;
  /**
   * Stop right before the first write and return the proposal instead. The
   * manual panel uses this so a GUI generation can never rename anything until
   * the user explicitly applies the preview.
   */
  previewOnly?: boolean;
  /** Shared with the automatic first-task path so both cannot write at once. */
  claims: Set<string>;
  /** Shared with the automatic session path so a manual rename cannot race it. */
  agentClaims: Set<string>;
  generateConversation: (
    request: {
      transcript: string;
      segments?: readonly string[];
      projectName?: string | null;
      baseName?: string | null;
      projectId?: string | null;
      maxChars: number;
    },
    timeoutMs: number,
    deadlineAt: number,
  ) => Promise<ConversationGenerationResult>;
  listAgents: () => Promise<PaseoAgent[]>;
  readConversation: (agentId: string) => Promise<ConversationExcerpt | null>;
  /** Official CLI rename for one session; the caller owns credential use. */
  renameSession: (agentId: string, title: string, timeoutMs: number) => Promise<SessionRenameResult>;
  /** Absolute epoch milliseconds; defaults to now + the manual job deadline. */
  deadlineAt?: number;
  now?: () => number;
  generationTimeoutMs?: number;
  /**
   * Checked immediately before every write. The plugin sets it when the plugin
   * is disposed or reloaded, so work that outlived its job never writes late.
   */
  isCancelled?: () => boolean;
  /** Re-checks the caller's live permission and target scope before continuing. */
  isAuthorized?: (target?: AuthorizationTarget) => Promise<AuthorizationResult>;
  /** Called once the actual session (explicit or the only eligible one) is selected. */
  onSelected?: (agentId: string) => void;
  /** Internal failure context for the job's one diagnostic line; never returned. */
  diagnostics?: RegenerationDiagnostics;
}

function normalizedTitle(value: string | null | undefined): string | null {
  const title = value?.trim();
  return title ? title : null;
}

function isExcludedAgent(agent: PaseoAgent): boolean {
  return !isSelectableSession({
    id: agent.id,
    workspaceId: agent.workspaceId,
    background: agent.background,
    internal: agent.internal,
    archivedAt: agent.archivedAt,
    labels: agent.labels,
    metadata: agent.metadata,
  }) || isInsideDirectory(agent.cwd, helperDirectory());
}

function statusFor(wantsWorkspace: boolean, wantsSession: boolean, workspaceUpdated: boolean, sessionUpdated: boolean): RegenerateStatus {
  const updated = (wantsWorkspace ? 1 : 0) * Number(workspaceUpdated) + (wantsSession ? 1 : 0) * Number(sessionUpdated);
  const requested = Number(wantsWorkspace) + Number(wantsSession);
  if (updated === requested) return "done";
  return updated > 0 ? "partial" : "error";
}

/**
 * Regenerates one workspace's and/or one session's display title from the
 * conversation the user picked. The summary describes what the session
 * actually discussed, so a later topic change is reflected rather than the
 * first request being repeated.
 *
 * There is no deterministic substitute for a conversation summary: if the
 * model is unavailable, times out or answers without a valid Chinese title,
 * the existing titles are kept. One generated title is reused for both
 * requested targets. A short conversation needs one model turn; a long one is
 * condensed part by part first, all inside the same request's deadline.
 *
 * The manual panel runs this as a background job instead of one long RPC, so
 * the deadline is the job's own budget rather than the daemon's 30 s plugin
 * transport. The check immediately before each write, plus the caller's
 * cancellation probe, keeps a late model answer from writing after the job was
 * abandoned, reloaded or replaced.
 */
export async function regenerateWorkspaceTitle(options: RegenerateOptions): Promise<RegenerateResult> {
  const coverageOut: { value?: RegenerateResult["coverage"] } = {};
  const result = await runRegeneration(options, coverageOut);
  // A preview read the same bounded conversation as a write, so its partial
  // coverage must travel with the proposal too: the user decides before any
  // title is written and needs the same caveat on screen.
  const reported = result.status === "done" || result.status === "partial" || result.status === "preview";
  return coverageOut.value && reported ? { ...result, coverage: coverageOut.value } : result;
}

async function runRegeneration(
  options: RegenerateOptions,
  coverageOut: { value?: RegenerateResult["coverage"] },
): Promise<RegenerateResult> {
  const scope: RegenerateScope = options.scope ?? "workspace";
  const wantsWorkspace = scope !== "session";
  const wantsSession = scope !== "workspace";
  const { paseo, workspaceId, claims } = options;
  const now = options.now ?? Date.now;
  const deadlineAt = options.deadlineAt ?? now() + MANUAL_GENERATION_DEADLINE_MS;
  const cancelled = options.isCancelled ?? (() => false);
  const authorized = options.isAuthorized ?? (async () => true);
  const reserve = wantsWorkspace && wantsSession ? DOUBLE_WRITE_RESERVE_MS : WRITE_RESERVE_MS;

  if (wantsWorkspace && claims.has(workspaceId)) {
    return { status: "busy", workspaceUpdated: false, sessionUpdated: false };
  }
  let claimedWorkspace = false;
  let claimedAgentId: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const diagnostics = options.diagnostics;
  // A stage on its own never carries a budget or a source: those belong to the
  // timeout branch that actually measured them, so an earlier model slice can
  // never be read against a later stage or a non-timeout failure.
  const atStage = (stage: RegenerationStage) => {
    if (!diagnostics) return;
    diagnostics.stage = stage;
    diagnostics.budgetMs = undefined;
    diagnostics.timeoutSource = undefined;
  };
  const atTimeout = (stage: RegenerationStage, source: TimeoutSource, budgetMs?: number) => {
    if (!diagnostics) return;
    diagnostics.stage = stage;
    diagnostics.budgetMs = budgetMs;
    diagnostics.timeoutSource = source;
  };
  try {
    if (wantsWorkspace) {
      claims.add(workspaceId);
      claimedWorkspace = true;
    }
    atStage("workspace_read");
    if (cancelled()) return { status: "error", reason: "cancelled", workspaceUpdated: false, sessionUpdated: false };
    const firstAuthFailure = authorizationFailure(await authorized());
    if (firstAuthFailure) {
      if (firstAuthFailure === "workspace_not_found") {
        return { status: "skipped", reason: "not_found", workspaceUpdated: false, sessionUpdated: false };
      }
      return { status: "error", reason: firstAuthFailure, workspaceUpdated: false, sessionUpdated: false };
    }
    let workspace: Awaited<ReturnType<ReturnType<PaseoApi["workspaces"]["ref"]>["refresh"]>>;
    try {
      workspace = await paseo.workspaces.ref(workspaceId).refresh();
    } catch (error) {
      if (isDeniedError(error)) {
        return { status: "error", reason: "permission_denied", workspaceUpdated: false, sessionUpdated: false };
      }
      return { status: "error", reason: "read_failed", workspaceUpdated: false, sessionUpdated: false };
    }
    if (!workspace || workspace.archivingAt) {
      return { status: "skipped", reason: "not_found", workspaceUpdated: false, sessionUpdated: false };
    }
    if (workspace.background || isInsideDirectory(workspace.workspaceDirectory, helperDirectory())) {
      return { status: "skipped", reason: "excluded", workspaceUpdated: false, sessionUpdated: false };
    }

    if (cancelled()) return { status: "error", reason: "cancelled", workspaceUpdated: false, sessionUpdated: false };
    const secondAuthFailure = authorizationFailure(await authorized());
    if (secondAuthFailure) {
      if (secondAuthFailure === "workspace_not_found") {
        return { status: "skipped", reason: "not_found", workspaceUpdated: false, sessionUpdated: false };
      }
      return { status: "error", reason: secondAuthFailure, workspaceUpdated: false, sessionUpdated: false };
    }
    atStage("agent_list");
    let listed: PaseoAgent[];
    try {
      listed = await options.listAgents();
    } catch (error) {
      if (isDeniedError(error)) {
        return { status: "error", reason: "permission_denied", workspaceUpdated: false, sessionUpdated: false };
      }
      return { status: "error", reason: "read_failed", workspaceUpdated: false, sessionUpdated: false };
    }
    const agents = listed.filter(
      (agent) => agent.workspaceId === workspace.id && !isExcludedAgent(agent),
    );
    const selected = options.agentId
      ? agents.find((agent) => agent.id === options.agentId)
      : undefined;
    if (options.agentId && !selected) {
      return { status: "skipped", reason: "session_not_selectable", workspaceUpdated: false, sessionUpdated: false };
    }

    const sessions = selectableSessionsFor(agents, workspace.id);
    const agentId = resolveSessionSelection(sessions, selected?.id);
    if (!agentId) {
      return {
        status: "needs_selection",
        reason: sessions.length ? "choose_session" : "no_session",
        workspaceUpdated: false,
        sessionUpdated: false,
      };
    }
    // Bind the actually selected session to the job before any late result is
    // delivered, including when the caller omitted agentId.
    options.onSelected?.(agentId);
    // Recorded here, before any early deadline return or throw can lose it.
    if (diagnostics) diagnostics.agentId = agentId;
    atStage("session_select");
    const targetAgent = agents.find((agent) => agent.id === agentId);
    if (!targetAgent) {
      return { status: "skipped", reason: "session_not_selectable", workspaceUpdated: false, sessionUpdated: false };
    }

    // The manual session write shares the automatic path's claim so the two
    // cannot rename the same session concurrently in this process.
    if (wantsSession) {
      if (options.agentClaims.has(agentId)) {
        return { status: "busy", agentId, workspaceUpdated: false, sessionUpdated: false };
      }
      options.agentClaims.add(agentId);
      claimedAgentId = agentId;
    }

    // Reading the chosen session is bounded, but it still spends the shared RPC
    // budget; re-check the deadline before the model is even started.
    if (cancelled()) {
      return { status: "error", reason: "cancelled", workspaceUpdated: false, sessionUpdated: false };
    }
    const remainingBeforeRead = deadlineAt - reserve - now();
    if (remainingBeforeRead <= 0) {
      atTimeout("conversation_read", "task_deadline", remainingBeforeRead);
      return { status: "error", reason: "timeout", workspaceUpdated: false, sessionUpdated: false };
    }
    atStage("conversation_read");
    let conversation: ConversationExcerpt | null;
    try {
      conversation = await options.readConversation(agentId);
    } catch (error) {
      if (error instanceof CallerAccessDeniedError || isDeniedError(error)) {
        return { status: "error", reason: "permission_denied", agentId, workspaceUpdated: false, sessionUpdated: false };
      }
      return { status: "error", reason: "read_failed", agentId, workspaceUpdated: false, sessionUpdated: false };
    }
    if (cancelled()) return { status: "error", reason: "cancelled", agentId, workspaceUpdated: false, sessionUpdated: false };
    if (conversation === null) {
      // A null read is a read failure, never an empty conversation: the two
      // get separate reasons so the panel can tell the user what happened.
      return { status: "error", reason: "read_failed", agentId, workspaceUpdated: false, sessionUpdated: false };
    }
    const transcript = conversation.text.trim();
    if (!transcript) {
      return { status: "skipped", reason: "empty_conversation", agentId, workspaceUpdated: false, sessionUpdated: false };
    }

    // A summary built from a bounded read of a longer or partly unreadable
    // session is still useful, but the caller must be able to say that some
    // turns were not covered instead of presenting it as complete.
    // Only an incomplete read is reported; a full read needs no caveat.
    const coverage = conversation.coverage ?? { kind: "full" as const };
    if (coverage.kind === "partial") {
      coverageOut.value = {
        kind: "partial",
        turns: conversation.coveredTurns ?? conversation.turns,
        ...(coverage.reason ? { reason: coverage.reason } : {}),
      };
    }
    const startWorkspaceTitle = normalizedTitle(workspace.title);
    const startSessionTitle = normalizedTitle(targetAgent.title);
    const maxChars = options.settings.titleMaxChars;
    const remaining = deadlineAt - now() - reserve;
    if (remaining <= 0) {
      atTimeout("model_generation", "task_deadline", remaining);
      return { status: "error", reason: "timeout", agentId, workspaceUpdated: false, sessionUpdated: false };
    }
    if (cancelled()) return { status: "error", reason: "cancelled", agentId, workspaceUpdated: false, sessionUpdated: false };
    const generationBudget = Math.min(
      options.generationTimeoutMs ?? GENERATION_DEADLINE_MS,
      remaining,
    );
    atStage("model_generation");
    const generation: Promise<ConversationGenerationResult | null> = options.generateConversation({
      transcript,
      ...(conversation.segments && conversation.segments.length > 1 ? { segments: conversation.segments } : {}),
      projectName: workspace.projectDisplayName,
      baseName: workspace.name,
      projectId: workspace.projectId,
      maxChars,
    }, generationBudget, deadlineAt - reserve).catch(() => null);
    // The timer's own measured value, so the line can say how much of the task
    // deadline was actually left when that clock fired.
    const timerMs = Math.max(0, deadlineAt - now());
    const expired = Symbol("expired");
    const timeout = new Promise<typeof expired>((resolve) => {
      timer = setTimeout(() => resolve(expired), timerMs);
    });
    const generated = await Promise.race([generation, timeout]);
    if (!generated || generated === expired) {
      // Only the task timer is a deadline this run measured. A generator that
      // returned no title keeps its previous timeout reason without claiming a
      // clock it never observed.
      if (generated === expired) atTimeout("model_generation", "task_deadline", timerMs);
      else atStage("model_generation");
      return { status: "error", reason: "timeout", agentId, workspaceUpdated: false, sessionUpdated: false };
    }
    if (cancelled()) {
      return { status: "error", reason: "cancelled", agentId, workspaceUpdated: false, sessionUpdated: false };
    }
    const remainingAfterModel = deadlineAt - reserve - now();
    if (remainingAfterModel <= 0) {
      // Not the model slice that ran out, but the whole task deadline: report
      // it as the remaining budget that was actually measured, not the slice.
      // The helper may already have named the clock that stopped it; cleanup
      // crossing the deadline afterwards must not relabel that known failure.
      if (generated.errorCode === "timeout" && generated.timeout) {
        atTimeout("model_generation", generated.timeout.source, generated.timeout.capMs);
      } else {
        atTimeout("model_generation", "task_deadline", remainingAfterModel);
      }
      return { status: "error", reason: "timeout", agentId, workspaceUpdated: false, sessionUpdated: false };
    }
    if (!generated.title) {
      // The helper decides which of its own clocks timed out and whether a turn
      // cap was measured. Without that metadata a helper timeout keeps the
      // previous generic source; any other code (provider, helper terminal,
      // invalid title) is no timeout at all.
      if (generated.errorCode === "timeout") {
        const source = generated.timeout?.source ?? "helper";
        const cap = generated.timeout?.capMs;
        atTimeout("model_generation", source, cap);
      } else {
        atStage("model_generation");
      }
      return {
        status: "error",
        reason: generated.errorCode ?? "model_failed",
        agentId,
        workspaceUpdated: false,
        sessionUpdated: false,
      };
    }

    // The model output was already validated and truncated as a Chinese title
    // by the generator. Both targets reuse this exact one summary, so the
    // success message always names the value actually written to each target.
    const summary = truncateChars(generated.title, maxChars);

    // Re-read every target before the first write: a manual rename that landed
    // while the model was running must win, and no target is touched then.
    atStage("write_preflight");
    if (cancelled()) return { status: "error", reason: "cancelled", agentId, workspaceUpdated: false, sessionUpdated: false };
    const preflightAuthFailure = authorizationFailure(await authorized());
    if (preflightAuthFailure) return { status: "error", reason: preflightAuthFailure, agentId, workspaceUpdated: false, sessionUpdated: false };
    if (cancelled()) return { status: "error", reason: "cancelled", agentId, workspaceUpdated: false, sessionUpdated: false };
    if (wantsWorkspace) {
      let current: Awaited<ReturnType<ReturnType<PaseoApi["workspaces"]["ref"]>["refresh"]>>;
      try {
        current = await paseo.workspaces.ref(workspaceId).refresh();
      } catch (error) {
        if (isDeniedError(error)) return { status: "error", reason: "permission_denied", agentId, workspaceUpdated: false, sessionUpdated: false };
        return { status: "error", reason: "read_failed", agentId, workspaceUpdated: false, sessionUpdated: false };
      }
      if (!current || current.archivingAt) {
        return { status: "skipped", reason: "not_found", agentId, workspaceUpdated: false, sessionUpdated: false };
      }
      if (normalizedTitle(current.title) !== startWorkspaceTitle) {
        return { status: "skipped", reason: "manual_change", agentId, workspaceUpdated: false, sessionUpdated: false };
      }
    }
    if (wantsSession) {
      let refreshed: Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>>;
      try {
        refreshed = await paseo.agents.ref(agentId).refresh();
      } catch (error) {
        if (isDeniedError(error)) return { status: "error", reason: "permission_denied", agentId, workspaceUpdated: false, sessionUpdated: false };
        return { status: "error", reason: "read_failed", agentId, workspaceUpdated: false, sessionUpdated: false };
      }
      const current = refreshed?.agent;
      if (!current) {
        return { status: "skipped", reason: "session_not_found", agentId, workspaceUpdated: false, sessionUpdated: false };
      }
      if (current.archivedAt) {
        return { status: "skipped", reason: "session_archived", agentId, workspaceUpdated: false, sessionUpdated: false };
      }
      if (current.workspaceId !== workspaceId) {
        return { status: "skipped", reason: "session_moved", agentId, workspaceUpdated: false, sessionUpdated: false };
      }
      if (normalizedTitle(current.title) !== startSessionTitle) {
        return { status: "skipped", reason: "session_manual_change", agentId, workspaceUpdated: false, sessionUpdated: false };
      }
    }
    if (cancelled()) {
      return { status: "error", reason: "cancelled", agentId, workspaceUpdated: false, sessionUpdated: false };
    }
    const remainingBeforeWrite = deadlineAt - reserve - now();
    if (remainingBeforeWrite <= 0) {
      atTimeout("write_preflight", "task_deadline", remainingBeforeWrite);
      return { status: "error", reason: "timeout", agentId, workspaceUpdated: false, sessionUpdated: false };
    }
    if (options.previewOnly) {
      // Everything above is read-only. Returning here is the guarantee that a
      // preview can never rename a target; the explicit apply call owns writes.
      return {
        status: "preview",
        title: summary,
        workspaceUpdated: false,
        sessionUpdated: false,
        agentId,
        preview: {
          workspaceId,
          agentId,
          scope,
          workspaceOriginal: startWorkspaceTitle,
          sessionOriginal: startSessionTitle,
          proposed: summary,
          maxChars,
        },
      };
    }

    // The two writes are independent; there is no cross-object transaction.
    // Each one reports its own verified outcome so a partial result is visible.
    let workspaceUpdated = false;
    let sessionUpdated = false;
    let reason: string | undefined;
    // A target that changed under us was skipped, not failed; with nothing
    // written and no write failure the request reports "skipped". A real write
    // failure is never downgraded to a skip.
    let skipped = false;
    let writeFailed = false;
    // The first write failure is the one the final `reason` reports, and the
    // session block below always runs its own `atStage`. Keep the deciding
    // stage with its budget so the line cannot name a later step.
    let decidingWrite: {
      stage?: RegenerationStage;
      budgetMs?: number;
      timeoutSource?: TimeoutSource;
    } | null = null;

    if (wantsWorkspace) {
      atStage("workspace_write");
      // Same order as before: nothing is sampled once the run is cancelled.
      if (cancelled()) {
        reason = "cancelled";
        skipped = true;
      } else {
        const authResult = await authorized("workspace");
        const authFailure = authorizationFailure(authResult);
        const snapshot = authorizationSnapshot(authResult);
        if (authFailure) {
          reason = authFailure;
          writeFailed = true;
        } else if (cancelled()) {
          reason = "cancelled";
          skipped = true;
        } else if (snapshotWasRead(snapshot.workspace) &&
          snapshotTitleChanged(startWorkspaceTitle, snapshot.workspace.title)) {
          reason = "manual_change";
          skipped = true;
        } else if (cancelled()) {
          reason = "cancelled";
        } else {
        const remainingForWrite = deadlineAt - WRITE_RESERVE_MS - now();
        if (remainingForWrite <= 0) {
          // Its own measured shortfall, so this write timeout is not read as a
          // model timeout that merely ran out of time earlier.
          atTimeout("workspace_write", "task_deadline", remainingForWrite);
          reason = "timeout";
        } else {
          try {
            await paseo.workspaces.ref(workspaceId).setTitle(summary);
          } catch (error) {
            reason = isDeniedError(error) ? "permission_denied" : "workspace_write_failed";
            writeFailed = true;
          }
          const verified = await paseo.workspaces.ref(workspaceId).refresh().catch(() => null);
          if (verified && normalizedTitle(verified.title) === summary) {
            workspaceUpdated = true;
          } else if (!writeFailed) {
            reason = "workspace_verification_failed";
            writeFailed = true;
          }
        }
        }
      }
      // Snapshot once, right here: a timeout keeps its measured shortfall and a
      // write failure keeps no budget, both from the workspace stage.
      if (reason !== undefined && diagnostics) {
        decidingWrite = {
          stage: diagnostics.stage,
          budgetMs: diagnostics.budgetMs,
          timeoutSource: diagnostics.timeoutSource,
        };
      }
    }

    if (wantsSession) {
      atStage("session_write");
      // The workspace write above is a separate object. Re-read the session
      // immediately before the CLI so a manual rename, archive or move that
      // landed in between is never overwritten; the workspace write already
      // happened and is reported as a verified partial result.
      let latest: Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>> | null;
      try {
        latest = await paseo.agents.ref(agentId).refresh();
      } catch (error) {
        if (isDeniedError(error)) {
          reason ??= "permission_denied";
          latest = null;
        } else {
          reason ??= "session_read_failed";
          latest = null;
        }
        writeFailed = true;
        skipped = false;
      }
      const latestAgent = latest?.agent;
      if (writeFailed && reason === "permission_denied") {
        // already recorded a permission refusal for this session write
      } else if (!latestAgent || latestAgent.archivedAt || latestAgent.workspaceId !== workspaceId ||
        normalizedTitle(latestAgent.title) !== startSessionTitle) {
        skipped = true;
        reason ??= !latestAgent
          ? "session_not_found"
          : latestAgent.archivedAt
            ? "session_archived"
            : latestAgent.workspaceId !== workspaceId
              ? "session_moved"
              : "session_manual_change";
      } else if (cancelled()) {
        skipped = true;
        reason ??= "cancelled";
      } else {
        const authResult = await authorized("session");
        const authFailure = authorizationFailure(authResult);
        const snapshot = authorizationSnapshot(authResult);
        if (authFailure) {
          reason ??= authFailure;
          writeFailed = true;
        } else if (cancelled()) {
          skipped = true;
          reason ??= "cancelled";
        } else if (snapshotWasRead(snapshot.agent) &&
          snapshotTitleChanged(startSessionTitle, snapshot.agent.agent?.title)) {
          skipped = true;
          reason ??= "session_manual_change";
        } else if (cancelled()) {
          skipped = true;
          reason ??= "cancelled";
        } else {
        // The same single sample as before for the check itself; the rename
        // branch then samples once more for the budget it hands to the CLI.
        const remainingForRename = deadlineAt - 1_000 - now();
        if (remainingForRename <= 0) {
          atTimeout("session_write", "task_deadline", remainingForRename);
          reason ??= "timeout";
        } else if (cancelled()) {
          skipped = true;
          reason ??= "cancelled";
        } else {
          const renameBudget = Math.max(1_000, deadlineAt - now() - 1_000);
          let renamed: SessionRenameResult & { reason?: string } = { ok: false, failure: "failed" };
          try {
            renamed = await renameSessionForCaller({
              paseo,
              agentId,
              title: summary,
              timeoutMs: renameBudget,
              renameSession: options.renameSession,
              isCancelled: cancelled,
            });
          } catch (error) {
            renamed = { ok: false, failure: isDeniedError(error) ? "permission_denied" : "failed" };
          }
          const verified = await paseo.agents.ref(agentId).refresh().catch(() => null);
          if (verified?.agent && normalizedTitle(verified.agent.title) === summary) {
            sessionUpdated = true;
          } else if (!renamed.ok) {
            // The CLI's own budget can be what failed; keep the existing reason,
            // and record the budget actually handed to it and its source only
            // when this is the failure the line will report.
            if (renamed.failure === "permission_denied") {
              reason ??= "permission_denied";
            } else {
              if (reason === undefined && renamed.failure === "timeout") {
                atTimeout("session_write", "cli", renameBudget);
              }
              reason ??= "session_write_failed";
            }
            writeFailed = true;
          } else {
            reason ??= "session_verification_failed";
            writeFailed = true;
          }
        }
        }
      }
    }

    // Restore the deciding write's stage on the normal path only: an unexpected
    // throw keeps the stage the run actually reached in the catch below.
    if (decidingWrite && diagnostics) {
      diagnostics.stage = decidingWrite.stage;
      diagnostics.budgetMs = decidingWrite.budgetMs;
      diagnostics.timeoutSource = decidingWrite.timeoutSource;
    }

    const written = statusFor(wantsWorkspace, wantsSession, workspaceUpdated, sessionUpdated);
    const status: RegenerateStatus = skipped && !writeFailed && written === "error" ? "skipped" : written;
    if (status === "done") reason = undefined;
    return {
      status,
      title: summary,
      ...(reason ? { reason } : {}),
      workspaceUpdated,
      sessionUpdated,
      agentId,
    };
  } catch (error) {
    return {
      status: "error",
      reason: isDeniedError(error) ? "permission_denied" : "internal_failed",
      workspaceUpdated: false,
      sessionUpdated: false,
    };
  } finally {
    if (timer) clearTimeout(timer);
    if (claimedAgentId) options.agentClaims.delete(claimedAgentId);
    if (claimedWorkspace) claims.delete(workspaceId);
  }
}


export interface ApplyPreviewOptions {
  paseo: PaseoApi;
  settings: ChineseTitlesSettings;
  preview: TitlePreview;
  /** The title the user kept or edited in the preview; validated server-side. */
  title: string;
  claims: Set<string>;
  agentClaims: Set<string>;
  renameSession: (agentId: string, title: string, timeoutMs: number) => Promise<SessionRenameResult>;
  deadlineAt?: number;
  now?: () => number;
  /** Checked immediately before every write, like the generation path. */
  isCancelled?: () => boolean;
  /** Re-checks the caller's live permission and target scope before continuing. */
  isAuthorized?: (target?: AuthorizationTarget) => Promise<AuthorizationResult>;
  diagnostics?: RegenerationDiagnostics;
}

/**
 * Writes a preview the user explicitly confirmed. No model call: the title is
 * the one shown in the preview, re-validated with the same cleaning and length
 * rules the generator uses. Both targets are re-read first, so a manual rename
 * that landed while the preview sat open wins and nothing is overwritten.
 */
export async function applyTitlePreview(options: ApplyPreviewOptions): Promise<RegenerateResult> {
  const { preview, paseo } = options;
  const now = options.now ?? Date.now;
  const deadlineAt = options.deadlineAt ?? now() + MANUAL_GENERATION_DEADLINE_MS;
  const cancelled = options.isCancelled ?? (() => false);
  const authorized = options.isAuthorized ?? (async () => true);
  const wantsWorkspace = preview.scope !== "session";
  const wantsSession = preview.scope !== "workspace";
  const notWritten = { workspaceUpdated: false, sessionUpdated: false } as const;
  const diagnostics = options.diagnostics;
  const atStage = (stage: RegenerationStage) => {
    if (!diagnostics) return;
    diagnostics.stage = stage;
    diagnostics.budgetMs = undefined;
    diagnostics.timeoutSource = undefined;
  };

  // The user may have edited the field: apply the generator's own rules, never
  // a raw string. An invalid edit writes nothing and says why.
  const accepted = sanitizeConversationTitle(options.title, options.settings.titleMaxChars);
  if (!accepted) {
    return { status: "error", reason: "invalid_title", ...notWritten };
  }
  // The accepted form may differ from the raw field (trimmed/shortened); all
  // writes below use it, so the panel can echo what was actually written.
  const title = accepted;

  if (wantsWorkspace && options.claims.has(preview.workspaceId)) {
    return { status: "busy", ...notWritten };
  }
  if (wantsSession && options.agentClaims.has(preview.agentId)) {
    return { status: "busy", ...notWritten };
  }
  if (wantsWorkspace) options.claims.add(preview.workspaceId);
  if (wantsSession) options.agentClaims.add(preview.agentId);

  let workspaceUpdated = false;
  let sessionUpdated = false;
  let reason: string | undefined;
  let skipped = false;
  let writeFailed = false;
  try {
    atStage("write_preflight");
    if (cancelled()) return { status: "error", reason: "cancelled", ...notWritten };
    const preflightAuthFailure = authorizationFailure(await authorized());
    // Apply already reports a vanished workspace/session as a stale preview
    // skip; keep that shape while still distinguishing it from a permission
    // refusal (error/permission_denied) and an unreadable check (error/read_failed).
    if (preflightAuthFailure === "workspace_not_found") {
      return { status: "skipped", reason: "not_found", ...notWritten };
    }
    if (preflightAuthFailure === "session_not_found") {
      return { status: "skipped", reason: "session_not_found", ...notWritten };
    }
    if (preflightAuthFailure) return { status: "error", reason: preflightAuthFailure, ...notWritten };
    if (cancelled()) return { status: "error", reason: "cancelled", ...notWritten };
    // Every scope owns its target(s), but an archived or missing workspace
    // makes the whole preview stale, including a session-only apply: the
    // workspace can be archived while the preview sits open. Check that first
    // for all scopes; only a workspace write also compares the old title.
    let currentWorkspace: Awaited<ReturnType<ReturnType<PaseoApi["workspaces"]["ref"]>["refresh"]>>;
    try {
      currentWorkspace = await paseo.workspaces.ref(preview.workspaceId).refresh();
    } catch (error) {
      if (isDeniedError(error)) return { status: "error", reason: "permission_denied", ...notWritten };
      return { status: "error", reason: "read_failed", ...notWritten };
    }
    if (!currentWorkspace || currentWorkspace.archivingAt) {
      return { status: "skipped", reason: "not_found", ...notWritten };
    }
    if (wantsWorkspace && normalizedTitle(currentWorkspace.title) !== preview.workspaceOriginal) {
      return { status: "skipped", reason: "manual_change", ...notWritten };
    }
    if (wantsSession) {
      let refreshed: Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>>;
      try {
        refreshed = await paseo.agents.ref(preview.agentId).refresh();
      } catch (error) {
        if (isDeniedError(error)) return { status: "error", reason: "permission_denied", ...notWritten };
        return { status: "error", reason: "read_failed", ...notWritten };
      }
      const current = refreshed?.agent;
      if (!current) return { status: "skipped", reason: "session_not_found", ...notWritten };
      if (current.archivedAt) return { status: "skipped", reason: "session_archived", ...notWritten };
      if (current.workspaceId !== preview.workspaceId) return { status: "skipped", reason: "session_moved", ...notWritten };
      if (normalizedTitle(current.title) !== preview.sessionOriginal) {
        return { status: "skipped", reason: "session_manual_change", ...notWritten };
      }
    }
    if (cancelled()) return { status: "error", reason: "cancelled", ...notWritten };

    if (wantsWorkspace) {
      atStage("workspace_write");
      if (cancelled()) {
        reason = "cancelled";
      } else {
        const authResult = await authorized("workspace");
        const authFailure = authorizationFailure(authResult);
        const snapshot = authorizationSnapshot(authResult);
        if (authFailure) {
          reason = authFailure;
          writeFailed = true;
        } else if (cancelled()) {
          reason = "cancelled";
        } else if (snapshotWasRead(snapshot.workspace) &&
          snapshotTitleChanged(preview.workspaceOriginal, snapshot.workspace.title)) {
          reason = "manual_change";
          skipped = true;
        } else if (cancelled()) {
          reason = "cancelled";
        } else {
        const remaining = deadlineAt - WRITE_RESERVE_MS - now();
        if (remaining <= 0) {
          reason = "timeout";
        } else {
        try {
          await paseo.workspaces.ref(preview.workspaceId).setTitle(title);
        } catch (error) {
          reason = isDeniedError(error) ? "permission_denied" : "workspace_write_failed";
          writeFailed = true;
        }
        const verified = await paseo.workspaces.ref(preview.workspaceId).refresh().catch(() => null);
        if (verified && normalizedTitle(verified.title) === title) workspaceUpdated = true;
        else {
          reason ??= "workspace_verification_failed";
          writeFailed = true;
        }
        }
        }
      }
    }

    if (wantsSession) {
      atStage("session_write");
      let latest: Awaited<ReturnType<ReturnType<PaseoApi["agents"]["ref"]>["refresh"]>> | null;
      let latestDenied = false;
      try {
        latest = await paseo.agents.ref(preview.agentId).refresh();
      } catch (error) {
        if (isDeniedError(error)) {
          reason ??= "permission_denied";
          latestDenied = true;
        } else {
          reason ??= "session_read_failed";
          latestDenied = true;
        }
        writeFailed = true;
        latest = null;
      }
      const latestAgent = latest?.agent;
      if (latestDenied) {
        // permission refusal recorded above
      } else if (!latestAgent || latestAgent.archivedAt || latestAgent.workspaceId !== preview.workspaceId ||
        normalizedTitle(latestAgent.title) !== preview.sessionOriginal) {
        reason ??= !latestAgent
          ? "session_not_found"
          : latestAgent.archivedAt
            ? "session_archived"
            : latestAgent.workspaceId !== preview.workspaceId
              ? "session_moved"
              : "session_manual_change";
      } else if (cancelled()) {
        reason ??= "cancelled";
      } else {
        const authResult = await authorized("session");
        const authFailure = authorizationFailure(authResult);
        const snapshot = authorizationSnapshot(authResult);
        if (authFailure) {
          reason ??= authFailure;
          writeFailed = true;
        } else if (cancelled()) {
          reason ??= "cancelled";
        } else if (snapshotWasRead(snapshot.agent) &&
          snapshotTitleChanged(preview.sessionOriginal, snapshot.agent.agent?.title)) {
          reason ??= "session_manual_change";
          skipped = true;
        } else if (cancelled()) {
          reason ??= "cancelled";
        } else {
        // The re-read above already spent time. Only a positive remainder may
        // start the CLI: the old 1 s floor could launch a write after the
        // deadline and leave a late rename outside this RPC's bound. The
        // reserve still covers the post-write verification.
        const remainingForRename = deadlineAt - 1_000 - now();
        if (remainingForRename <= 0) {
          reason ??= "timeout";
        } else if (cancelled()) {
          reason ??= "cancelled";
        } else {
          const renameBudget = remainingForRename;
          let renamed: SessionRenameResult & { reason?: string } = { ok: false, failure: "failed" };
          try {
            renamed = await renameSessionForCaller({
              paseo,
              agentId: preview.agentId,
              title,
              timeoutMs: renameBudget,
              renameSession: options.renameSession,
              isCancelled: cancelled,
            });
          } catch (error) {
            renamed = { ok: false, failure: isDeniedError(error) ? "permission_denied" : "failed" };
          }
          const verified = await paseo.agents.ref(preview.agentId).refresh().catch(() => null);
          if (verified?.agent && normalizedTitle(verified.agent.title) === title) sessionUpdated = true;
          else {
            reason ??= renamed.ok
              ? "session_verification_failed"
              : renamed.failure === "permission_denied"
                ? "permission_denied"
                : renamed.failure === "timeout"
                  ? "timeout"
                  : "session_write_failed";
            writeFailed = true;
          }
        }
        }
      }
    }

    const written = statusFor(wantsWorkspace, wantsSession, workspaceUpdated, sessionUpdated);
    const status: RegenerateStatus = skipped && !writeFailed && written === "error"
      ? "skipped"
      : written === "done" || written === "partial"
        ? written
        : "error";
    return {
      status,
      title,
      ...(status === "done" ? {} : reason ? { reason } : { reason: "internal_failed" }),
      workspaceUpdated,
      sessionUpdated,
      agentId: preview.agentId,
    };
  } catch (error) {
    return { status: "error", reason: isDeniedError(error) ? "permission_denied" : "internal_failed", ...notWritten };
  } finally {
    if (wantsWorkspace) options.claims.delete(preview.workspaceId);
    if (wantsSession) options.agentClaims.delete(preview.agentId);
  }
}

export { MANUAL_GENERATION_DEADLINE_MS };
