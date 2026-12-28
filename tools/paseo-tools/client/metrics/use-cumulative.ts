import { useRpc, type AgentRef } from "@getpaseo/plugin/client";
import { useQuery, type QueryFunctionContext, type QueryState } from "@tanstack/react-query";
import { cumulativeAgentLimitError, cumulativeUsageRpc, CUMULATIVE_AGENT_LIMIT, type CumulativeUsage } from "../../shared/metrics/cumulative.ts";
import { workspaceInScope, type WorkspaceScope } from "../../shared/metrics/scope.ts";
import type { CumulativeHub } from "./cumulative-hub.ts";

/**
 * The key one cumulative read is cached under. The composer pill and the panel
 * derive it from the same host, workspace, visible members, effective settings
 * and manual refresh, so TanStack makes them one observer of one request
 * instead of two reads of the same data.
 */
export function cumulativeQueryKey(
  hostId: string,
  workspaceId: string,
  agentIds: readonly string[],
  scopeKey: string,
  settingsRevision: number,
  workspaceRevision: number,
) {
  return [
    "workspace-metrics-cumulative",
    hostId,
    workspaceId,
    [...agentIds].sort(),
    scopeKey,
    settingsRevision,
    workspaceRevision,
  ] as const;
}

/**
 * Whether a surface may issue the read at all: settings resolved and open for
 * this workspace. The hook separately needs at least one visible member.
 */
export function cumulativeReadEnabled(
  scope: WorkspaceScope | null,
  workspaceId: string,
): boolean {
  return scope !== null && workspaceInScope(scope, workspaceId);
}

/**
 * One cumulative read, published into the client's hub so whichever surface
 * issues it moves the composer label. Every reply lands there — a rate, a real
 * zero, or no valid snapshot — and a failure lands too, so the label leaves
 * "…" for its real reason instead of waiting for another surface to answer.
 */
export async function readCumulativeIntoHub(input: {
  run(request: { workspaceId: string; agentIds: string[]; refresh?: boolean }): Promise<CumulativeUsage>;
  hub: CumulativeHub;
  workspaceId: string;
  agentIds: readonly string[];
  refresh: boolean;
}): Promise<CumulativeUsage> {
  const { hub, workspaceId } = input;
  const ticket = hub.begin(workspaceId);
  const limitError = cumulativeAgentLimitError(input.agentIds);
  if (limitError) {
    hub.publish(workspaceId, ticket, { rate: null, error: limitError });
    throw new Error(limitError);
  }
  try {
    const result = await input.run({
      workspaceId,
      agentIds: [...input.agentIds],
      refresh: input.refresh,
    });
    hub.publish(workspaceId, ticket, { rate: result.rate, error: result.error });
    return result;
  } catch (error) {
    hub.publish(workspaceId, ticket, { rate: null, error: "累计用量读取失败" });
    throw error;
  }
}

/** Delay before retrying a failed or empty cumulative read. */
export const CUMULATIVE_ERROR_RETRY_MS = 15_000;

const STARTUP_READ_LIMIT = 3;

export interface CumulativeQueryInput {
  hostId: string;
  workspaceId: string;
  agentIds: readonly string[];
  enabled: boolean;
  scopeKey: string;
  settingsRevision: number;
  workspaceRevision: number;
  hub: CumulativeHub;
  run(request: { workspaceId: string; agentIds: string[]; refresh?: boolean }): Promise<CumulativeUsage>;
  /** A manual or terminal refresh additionally bypasses the server's cache. */
  bypassCache?: boolean;
}

/**
 * The query both surfaces run. Kept as plain options so the exact object the
 * hooks use can be driven by a real TanStack `QueryObserver` in tests.
 */
export function cumulativeQueryOptions(input: CumulativeQueryInput) {
  const ids = [...input.agentIds].sort();
  const overLimit = ids.length > CUMULATIVE_AGENT_LIMIT;
  const enabled = input.enabled && ids.length > 0 && !overLimit;
  const queryKey = cumulativeQueryKey(
    input.hostId,
    input.workspaceId,
    ids,
    input.scopeKey,
    input.settingsRevision,
    input.workspaceRevision,
  );
  return {
    queryKey,
    enabled,
    retry: false,
    // A cold RPC can resolve before session data is available. Give an empty
    // result a short recovery window, then leave genuinely empty workspaces quiet.
    // An over-limit member set is never requested, split, or retried.
    refetchInterval: ({ state }: { state: QueryState<CumulativeUsage> }) => {
      if (!enabled || overLimit) return false;
      const retryEmpty = state.data?.rate === null && state.dataUpdateCount < STARTUP_READ_LIMIT;
      return state.status === "error" || retryEmpty ? CUMULATIVE_ERROR_RETRY_MS : false;
    },
    staleTime: 15_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ client }: QueryFunctionContext<typeof queryKey>) => {
      const previous = client.getQueryData<CumulativeUsage>(queryKey);
      return readCumulativeIntoHub({
        run: input.run,
        hub: input.hub,
        workspaceId: input.workspaceId,
        agentIds: ids,
        // The daemon caches missing transcript paths, so retrying the same
        // request needs to bypass its negative cache as well as its aggregate.
        refresh: input.bypassCache === true || previous?.rate === null,
      });
    },
  };
}

/**
 * The cumulative read both surfaces share. Both revision numbers come from the
 * shared store: the settings generation, and this one workspace's refresh
 * revision. Both surfaces pass the same pair, so they agree on the key; a
 * refresh or finished turn in this workspace moves only this workspace.
 */
export function useCumulativeUsage(
  hostId: string,
  workspaceId: string,
  agents: readonly AgentRef[],
  enabled: boolean,
  scopeKey: string,
  settingsRevision: number,
  workspaceRevision: number,
  hub: CumulativeHub,
  /** A manual or terminal refresh additionally bypasses the server's cache. */
  bypassCache = false,
) {
  const run = useRpc(cumulativeUsageRpc);
  return useQuery(cumulativeQueryOptions({
    hostId,
    workspaceId,
    agentIds: [...agents].map(({ id }) => id),
    enabled,
    scopeKey,
    settingsRevision,
    workspaceRevision,
    hub,
    run,
    bypassCache,
  }));
}
