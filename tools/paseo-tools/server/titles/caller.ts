import type { PaseoApi } from "./paseo-types";

/** The identity fields Paseo puts on a plugin RPC/subscription call. */
export interface CallerAccountLike {
  id: string;
  permissions: readonly string[];
}
export interface CallerOriginLike {
  sessionId?: string;
}

/** One live subscription that owns a caller-scoped Paseo client. */
export interface CallerLease {
  paseo: PaseoApi;
  account: CallerAccountLike;
  origin: CallerOriginLike;
}

export interface RegisteredCallerLease extends CallerLease {
  /** True until this exact subscription is released. */
  isActive(): boolean;
  release(): void;
}

/**
 * The caller key binds a background job and status reads to one calling
 * account and one client session. A different account or another client
 * session (even of the same account) must not see or continue the job.
 */
export function callerKey(account: CallerAccountLike | undefined, origin: CallerOriginLike | undefined): string {
  return `${account?.id ?? ""}::${origin?.sessionId ?? ""}`;
}

/** True for the daemon's permission/scope denial shapes, without storing their text. */
export function isDeniedError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object" && !seen.has(current); depth += 1) {
    seen.add(current);
    const record = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof record.code === "string") {
      const code = record.code.toLowerCase();
      if (code === "access_denied" || code === "permission_denied" || code === "account_revoked") return true;
    }
    if (typeof record.message === "string" &&
      /access_denied|permission_denied|account_revoked|outside session scope|not permitted|permission denied/i.test(record.message)) {
      return true;
    }
    current = record.cause;
  }
  return false;
}

/**
 * The daemon's operation table gates different calls with different
 * permissions: for example `agent.update` needs `workspace.write` and
 * `workspace.create` needs `workspace.manage`, where `hub.execute` is not an
 * alternative. Require the actual permission instead of widening it.
 */
export function allowsPermission(permissions: ReadonlySet<string> | readonly string[], permission: string): boolean {
  const set = permissions instanceof Set ? permissions : new Set(permissions);
  return set.has(permission);
}

export const GENERATION_PERMISSIONS = [
  "daemon.read",
  "workspace.read",
  "workspace.write",
  "workspace.manage",
] as const;

export function missingPermissions(permissions: ReadonlySet<string> | readonly string[], required: readonly string[]): string[] {
  return required.filter((permission) => !allowsPermission(permissions, permission));
}

/**
 * Reads the caller's live effective permissions from its scoped client.
 *
 * `access.status` reports the account's own permissions, not the session
 * ceiling: the handler's `account.permissions` already carries the daemon's
 * live-intersect-with-ceiling snapshot. The effective set is therefore the
 * intersection of the live account status and that handler snapshot, so a
 * session ceiling can only narrow and never be widened by `access.status`.
 * When the client has no `access.status` (older hosts), the handler snapshot
 * is the best available check. `null` means the state cannot be confirmed.
 */
export type PermissionOutcome = "allowed" | "denied" | "unreadable";

export type LivePermissionResult =
  | { status: "confirmed"; permissions: ReadonlySet<string> }
  | { status: "denied" }
  | { status: "unreadable" };

/**
 * Reads the caller's live effective permissions, keeping an explicit denial
 * separate from an ordinary read failure or an account that cannot be
 * confirmed. Callers that cannot prove permission must refuse the operation,
 * but the refusal reason stays truthful for the panel.
 */
export async function livePermissions(
  paseo: PaseoApi,
  fallback: readonly string[] | undefined,
  expectedAccountId?: string,
): Promise<LivePermissionResult> {
  const access = (paseo as unknown as { access?: { status?: () => Promise<{ currentAccount?: { id?: string; permissions?: readonly string[] } }> } }).access;
  if (access && typeof access.status === "function") {
    try {
      const status = await access.status();
      // The live status must describe the same account the call was bound to;
      // a missing or different account cannot confirm this caller's permissions.
      if (expectedAccountId && status.currentAccount?.id && status.currentAccount.id !== expectedAccountId) {
        return { status: "unreadable" };
      }
      const live = status.currentAccount?.permissions;
      if (live === undefined) {
        return fallback
          ? { status: "confirmed", permissions: new Set(fallback) }
          : { status: "unreadable" };
      }
      if (!fallback) return { status: "confirmed", permissions: new Set(live) };
      return {
        status: "confirmed",
        permissions: new Set(live.filter((permission) => fallback.includes(permission))),
      };
    } catch (error) {
      // An explicit access denial is a decision; any other failure only means
      // the current permissions could not be confirmed.
      return isDeniedError(error) ? { status: "denied" } : { status: "unreadable" };
    }
  }
  return fallback
    ? { status: "confirmed", permissions: new Set(fallback) }
    : { status: "unreadable" };
}

export async function checkPermissions(
  paseo: PaseoApi,
  fallback: readonly string[] | undefined,
  required: readonly string[],
  expectedAccountId?: string,
): Promise<PermissionOutcome> {
  const result = await livePermissions(paseo, fallback, expectedAccountId);
  if (result.status !== "confirmed") return result.status;
  return missingPermissions(result.permissions, required).length === 0 ? "allowed" : "denied";
}

/** A long-lived view of the caller's current subscription client. */
export function createDynamicPaseo(resolve: () => PaseoApi | null): PaseoApi {
  return new Proxy({} as PaseoApi, {
    get(_target, property) {
      const paseo = resolve();
      if (!paseo) throw new Error("caller_scope_unavailable");
      const value = (paseo as unknown as Record<PropertyKey, unknown>)[property];
      return typeof value === "function" ? value.bind(paseo) : value;
    },
  });
}

/** Tracks live caller subscriptions, keyed by account + client session. */
export class CallerLeaseRegistry {
  private readonly leases = new Map<string, RegisteredCallerLease[]>();

  add(key: string, lease: CallerLease): RegisteredCallerLease {
    let released = false;
    const entry: RegisteredCallerLease = {
      ...lease,
      isActive: () => !released,
      release: () => {
        if (released) return;
        released = true;
        const list = this.leases.get(key);
        if (!list) return;
        const index = list.indexOf(entry);
        if (index >= 0) list.splice(index, 1);
        if (list.length === 0) this.leases.delete(key);
      },
    };
    const list = this.leases.get(key) ?? [];
    list.push(entry);
    this.leases.set(key, list);
    return entry;
  }

  get(key: string): RegisteredCallerLease | undefined {
    const list = this.leases.get(key);
    return list && list.length > 0 ? list[list.length - 1] : undefined;
  }

  clear(): void {
    for (const list of this.leases.values()) for (const lease of list) lease.release();
    this.leases.clear();
  }
}
