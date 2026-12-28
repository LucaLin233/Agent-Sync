import { usePaseo, type AgentRef } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { CUMULATIVE_AGENT_LIMIT } from "../../shared/metrics/cumulative.ts";
import { carryUsageRead, latestCacheSample, sessionKindOf, type ReportedUsage, type UsageReadState } from "../../shared/metrics/metrics.ts";

export interface UsageSnapshot {
  cacheSample: ReturnType<typeof latestCacheSample>;
  usage: ReportedUsage | null;
  /** Codex or Claude by the adapter marker, so custom provider IDs still match. */
  kind: "codex" | "claude" | null;
  /** "stale" = this pass failed and the previous reading is shown as old. */
  state: UsageReadState;
}

/** The stable identity of a workspace's recent pass, independent of refresh revision. */
export function workspaceUsageIdentityQueryKey(
  hostId: string,
  workspaceId: string,
  agentIds: readonly string[],
) {
  return ["workspace-metrics", hostId, workspaceId, [...agentIds].sort()] as const;
}

export function workspaceUsageQueryKey(
  hostId: string,
  workspaceId: string,
  agentIds: readonly string[],
  workspaceRevision: number,
) {
  return [...workspaceUsageIdentityQueryKey(hostId, workspaceId, agentIds), workspaceRevision] as const;
}

/** Recent reads follow the same 200-member limit as the cumulative RPC. */
export function recentUsageReadEnabled(agentIds: readonly string[]): boolean {
  return agentIds.length > 0 && agentIds.length <= CUMULATIVE_AGENT_LIMIT;
}

export interface UsagePassMemory {
  key: string;
  snapshots: Map<string, UsageSnapshot>;
  revision: number;
}

/** The mounted panel's same-identity success memory; it cannot be GC'd with TanStack's cache. */
export function mountedUsagePass(memory: UsagePassMemory | null, identityKey: string): Map<string, UsageSnapshot> | undefined {
  return memory?.key === identityKey ? memory.snapshots : undefined;
}

/**
 * Keep one identity's success while the panel stays mounted. A changed identity
 * starts empty, an aborted pass never overwrites, and a newer revision wins.
 */
export function rememberUsagePass(
  current: UsagePassMemory | null,
  identityKey: string,
  snapshots: Map<string, UsageSnapshot>,
  revision: number,
  aborted: boolean,
): UsagePassMemory | null {
  const same = current?.key === identityKey ? current : null;
  if (aborted) return same;
  if (same && same.revision > revision) return same;
  return { key: identityKey, snapshots, revision };
}

/** A superseded read (its signal aborted) must not replace a newer pass's cache. */
export async function readWorkspaceUsagePass(input: {
  hostId: string;
  workspaceId: string;
  agentIds: readonly string[];
  signal: AbortSignal;
  readAgent(agentId: string): Promise<{
    result: unknown;
    workspaceId: string | null;
    archivedAt: string | null;
    lastUsage: ReportedUsage | null;
  }>;
  previous?: Map<string, UsageSnapshot>;
}): Promise<{ snapshots: Map<string, UsageSnapshot>; aborted: boolean }> {
  const { agentIds, workspaceId, signal, previous } = input;
  const snapshots = new Map<string, UsageSnapshot>();
  const batchSize = 6;
  for (let offset = 0; offset < agentIds.length && !signal.aborted; offset += batchSize) {
    const batch = agentIds.slice(offset, offset + batchSize);
    await Promise.allSettled(batch.map(async (agentId) => {
      let usage: ReportedUsage | null = null;
      let cacheSample: ReturnType<typeof latestCacheSample> = null;
      let kind: UsageSnapshot["kind"] = null;
      let state: UsageReadState = "fresh";
      try {
        const read = await input.readAgent(agentId);
        if (!read.result || read.workspaceId !== workspaceId || read.archivedAt) {
          state = "gone";
          snapshots.set(agentId, { usage: null, cacheSample: null, kind: null, state });
          return;
        }
        usage = read.lastUsage;
        const result = read.result as { agent: { provider: string; persistence?: { metadata?: { provider?: string } } } };
        cacheSample = latestCacheSample(result.agent.provider, usage, result.agent.persistence?.metadata?.provider);
        kind = sessionKindOf(result.agent.provider, result.agent.persistence?.metadata?.provider);
      } catch {
        // A real absence stays gone; a transient failure never resurrects it.
        if (previous?.get(agentId)?.state === "gone") {
          snapshots.set(agentId, { usage: null, cacheSample: null, kind: null, state: "gone" });
          return;
        }
        const carried = carryUsageRead(previous?.get(agentId));
        usage = carried.value?.usage ?? null;
        cacheSample = carried.value?.cacheSample ?? null;
        kind = carried.value?.kind ?? null;
        state = carried.state;
      }
      snapshots.set(agentId, { usage, cacheSample, kind, state });
    }));
  }
  return { snapshots, aborted: signal.aborted };
}

export function useWorkspaceUsage(
  hostId: string,
  workspaceId: string,
  agents: readonly AgentRef[],
  workspaceRevision: number,
) {
  const paseo = usePaseo();
  const refs = [...agents].sort((left, right) => left.id.localeCompare(right.id));
  const identityKey = workspaceUsageIdentityQueryKey(hostId, workspaceId, refs.map(({ id }) => id));
  const identityRefKey = JSON.stringify(identityKey);
  // A successful pass for this exact identity survives TanStack's 301 s
  // unobserved-cache GC while the panel stays mounted; a changed member set
  // clears it, and a gone row is still written as absent, never revived.
  const latestSuccess = useRef<UsagePassMemory | null>(null);
  const mountedIdentity = useRef(identityRefKey);
  mountedIdentity.current = identityRefKey;
  if (latestSuccess.current?.key !== identityRefKey) latestSuccess.current = null;
  const queryKey = workspaceUsageQueryKey(hostId, workspaceId, refs.map(({ id }) => id), workspaceRevision);
  return useQuery({
    queryKey,
    enabled: recentUsageReadEnabled(refs.map(({ id }) => id)),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    queryFn: async ({ signal, client }) => {
      // The previous pass for this exact host + workspace + session set. A
      // failed refresh reuses only its own row, so a transient error never
      // blanks a table that the user is still reading. A refresh moves the
      // key, so the last successful pass for this same identity is carried
      // from cache or the mounted memory; a changed member set has another
      // identity and never reuses an older row.
      const previous =
        client.getQueryData<Map<string, UsageSnapshot>>(queryKey) ??
        client.getQueryData<Map<string, UsageSnapshot>>(identityKey) ??
        mountedUsagePass(latestSuccess.current, identityRefKey);
      const { snapshots, aborted } = await readWorkspaceUsagePass({
        hostId,
        workspaceId,
        agentIds: refs.map(({ id }) => id),
        signal,
        previous,
        readAgent: async (agentId) => {
          const handle = paseo.agents.ref(agentId);
          const result = await handle.refresh();
          return { result, workspaceId: handle.workspaceId, archivedAt: handle.archivedAt, lastUsage: handle.lastUsage };
        },
      });
      // A superseded pass (old 40% arriving after the new 87% started) must
      // never write its snapshot over the newer cache or mounted memory, and a
      // pass whose member identity has since changed is dropped entirely.
      if (mountedIdentity.current !== identityRefKey) return snapshots;
      const remembered = rememberUsagePass(latestSuccess.current, identityRefKey, snapshots, workspaceRevision, aborted);
      if (remembered) latestSuccess.current = remembered;
      if (aborted || remembered?.snapshots !== snapshots) return snapshots;
      client.setQueryData(identityKey, snapshots);
      return snapshots;
    },
  });
}
