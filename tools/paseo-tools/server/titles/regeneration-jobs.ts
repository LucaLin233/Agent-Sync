import type { RegenerateResult, RegenerationDiagnostics } from "./regenerate";

/**
 * One manual title generation running in the plugin process. The job exists
 * because the daemon's plugin RPC transport abandons a call after 30 s; the
 * model work is therefore started here and the panel watches this state
 * instead of holding one long RPC.
 */
export type RegenerationJobState =
  | { status: "running"; jobId: string }
  | { status: "done"; jobId: string; result: RegenerateResult };

export type StartRegenerationOutcome =
  | { status: "started"; jobId: string }
  | { status: "busy" }
  | { status: "error"; reason: "permission_denied" | "workspace_not_found" | "session_not_found" | "read_failed" | "disabled" | "caller_unavailable" };

export type RegenerationStatusOutcome =
  | { status: "running"; jobId: string }
  | { status: "done"; jobId: string; result: RegenerateResult }
  | { status: "unknown" };

export interface RegenerationJobTarget {
  workspaceId: string;
  agentId?: string;
  scope: "both" | "workspace" | "session";
}

export interface RegenerationCaller {
  /** Opaque account + client-session binding; never shown in logs. */
  key: string;
  accountId?: string;
  sessionId?: string;
}

interface JobRecord {
  jobId: string;
  /** The mutual-exclusion key: a workspace, or one selected session. */
  claimKey: string;
  workspaceId: string;
  target: RegenerationJobTarget;
  caller: RegenerationCaller;
  /** Filled in place by the run: the step reached and the selected session. */
  diagnostics: RegenerationDiagnostics;
  startedAt: number;
  finishedAt: number | null;
  result: RegenerateResult | null;
  cancelled: boolean;
}

export interface RegenerationJobOptions {
  now?: () => number;
  /** How long a finished job stays readable, so a remounted panel sees the result. */
  retentionMs?: number;
  /** Upper bound on retained jobs; the oldest finished job is dropped first. */
  maxRetained?: number;
  /** Creates the sampling id; injectable for deterministic tests. */
  id?: () => string;
}

const DEFAULT_RETENTION_MS = 5 * 60 * 1000;
const DEFAULT_MAX_RETAINED = 50;

/**
 * One line per failed job, keyed by its jobId so it can be matched with the
 * panel's request. It carries identifiers, the step reached, the terminal
 * reason and the elapsed time only: never conversation text, titles, prompts
 * or raw exception text.
 *
 * `agentId` and `stage` come from the run's own diagnostics when the returned
 * result has no session (an early deadline check or a throw): both are recorded
 * while the run happens, never inferred from text. A failing timeout also
 * carries the budget it compared against and which clock stopped it, which is
 * what separates "no time left before reading", "no time left for the model",
 * the helper's own turn cap and the session CLI's own budget.
 */
function logFailure(job: JobRecord, result: RegenerateResult): void {
  try {
    // One argument, so the line stays a single searchable record in stderr and plugin logs.
    const agentId = result.agentId ?? job.diagnostics.agentId;
    const fields = {
      jobId: job.jobId,
      workspaceId: job.workspaceId,
      ...(agentId ? { agentId } : {}),
      status: result.status,
      reason: result.reason ?? "unspecified",
      ...(job.diagnostics.stage ? { stage: job.diagnostics.stage } : {}),
      ...(job.diagnostics.timeoutSource ? { timeoutSource: job.diagnostics.timeoutSource } : {}),
      ...(job.diagnostics.budgetMs !== undefined ? { budgetMs: job.diagnostics.budgetMs } : {}),
      elapsedMs: job.finishedAt !== null ? job.finishedAt - job.startedAt : null,
    };
    console.warn(`[paseo-chinese-titles] regeneration job failed ${JSON.stringify(fields)}`);
  } catch {
    // Diagnostics must never change the job's outcome.
  }
}

/**
 * In-memory job registry. It is deliberately not a persistent queue: a daemon
 * or plugin restart drops the job, the panel shows `unknown`, and no stale work
 * writes a title after its owner is gone.
 */
export class RegenerationJobs {
  private readonly jobs = new Map<string, JobRecord>();
  private readonly now: () => number;
  private readonly retentionMs: number;
  private readonly maxRetained: number;
  private readonly makeId: () => string;
  private disposed = false;

  constructor(options: RegenerationJobOptions = {}) {
    this.now = options.now ?? Date.now;
    this.retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;
    this.maxRetained = options.maxRetained ?? DEFAULT_MAX_RETAINED;
    this.makeId = options.id ?? (() => `rg_${this.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`);
  }

  /** True while a job holding this exact claim is running. */
  isRunning(claimKey: string): boolean {
    for (const job of this.jobs.values()) {
      if (job.claimKey === claimKey && job.result === null && !job.cancelled) return true;
    }
    return false;
  }

  /**
   * Registers a job and starts `run`. `run` receives a cancellation probe the
   * worker must check before every write; it is true once the registry is
   * disposed (plugin reload or stop).
   */
  start(
    input: {
      workspaceId: string;
      claimKey: string;
      diagnostics?: RegenerationDiagnostics;
      target?: RegenerationJobTarget;
      caller?: RegenerationCaller;
    },
    run: (isCancelled: () => boolean) => Promise<RegenerateResult>,
  ): StartRegenerationOutcome {
    this.prune();
    if (this.disposed || this.isRunning(input.claimKey)) return { status: "busy" };
    const job: JobRecord = {
      jobId: this.makeId(),
      claimKey: input.claimKey,
      workspaceId: input.workspaceId,
      target: input.target ?? { workspaceId: input.workspaceId, scope: "workspace" },
      caller: input.caller ?? { key: "" },
      diagnostics: input.diagnostics ?? {},
      startedAt: this.now(),
      finishedAt: null,
      result: null,
      cancelled: false,
    };
    this.jobs.set(job.jobId, job);
    void run(() => job.cancelled || this.disposed)
      .then((result) => {
        if (job.cancelled || this.disposed) return;
        job.result = result;
        job.finishedAt = this.now();
        if (result.status === "error" || result.reason === "state_save_failed") logFailure(job, result);
      })
      .catch(() => {
        if (job.cancelled || this.disposed) return;
        job.result = { status: "error", reason: "internal_failed", workspaceUpdated: false, sessionUpdated: false };
        job.finishedAt = this.now();
        logFailure(job, job.result);
      })
      .finally(() => this.prune());
    return { status: "started", jobId: job.jobId };
  }

  /**
   * Reads a job by id, or the newest job of one workspace so a remounted panel
   * can reattach to work that is still running.
   */
  status(input: {
    jobId?: string;
    workspaceId?: string;
    caller?: RegenerationCaller;
    workspaceIdFilter?: string;
  }): RegenerationStatusOutcome {
    this.prune();
    const job = input.jobId
      ? this.jobs.get(input.jobId)
      : this.newestForWorkspace(input.workspaceId ?? "", input.caller);
    if (!job || job.cancelled) return { status: "unknown" };
    // A job belongs to the caller that started it and to the target it named.
    // A different caller, another client session or another workspace gets
    // `unknown`, never the first caller's result.
    if (input.caller && job.caller.key !== input.caller.key) return { status: "unknown" };
    if (input.workspaceIdFilter && job.workspaceId !== input.workspaceIdFilter) return { status: "unknown" };
    if (!job.result) return { status: "running", jobId: job.jobId };
    return { status: "done", jobId: job.jobId, result: job.result };
  }

  callerOf(jobId: string): RegenerationCaller | null {
    const job = this.jobs.get(jobId);
    return job && !job.cancelled ? job.caller : null;
  }

  /** The target recorded for a job; lets the RPC verify it against live objects. */
  targetOf(jobId: string, caller?: RegenerationCaller): RegenerationJobTarget | null {
    const job = this.jobs.get(jobId);
    if (!job || job.cancelled) return null;
    if (caller && job.caller.key !== caller.key) return null;
    return job.target;
  }

  /** Stops retaining state and makes every running job refuse its next write. */
  dispose(): void {
    this.disposed = true;
    for (const job of this.jobs.values()) job.cancelled = true;
    this.jobs.clear();
  }

  private newestForWorkspace(workspaceId: string, caller?: RegenerationCaller): JobRecord | null {
    let newest: JobRecord | null = null;
    for (const job of this.jobs.values()) {
      if (job.workspaceId !== workspaceId || job.cancelled) continue;
      if (caller && job.caller.key !== caller.key) continue;
      if (!newest || job.startedAt >= newest.startedAt) newest = job;
    }
    return newest;
  }

  private prune(): void {
    const cutoff = this.now() - this.retentionMs;
    for (const [id, job] of this.jobs) {
      if (job.finishedAt !== null && job.finishedAt < cutoff) this.jobs.delete(id);
    }
    if (this.jobs.size <= this.maxRetained) return;
    const finished = [...this.jobs.values()]
      .filter((job) => job.result !== null)
      .sort((left, right) => left.startedAt - right.startedAt);
    for (const job of finished) {
      if (this.jobs.size <= this.maxRetained) break;
      this.jobs.delete(job.jobId);
    }
  }
}
