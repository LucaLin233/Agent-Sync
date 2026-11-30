import { usePaseo, type AgentRef } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { carryUsageRead, latestCacheSample, sessionKindOf, type ReportedUsage, type UsageReadState } from "../../shared/metrics/metrics";

export interface UsageSnapshot {
  cacheSample: ReturnType<typeof latestCacheSample>;
  usage: ReportedUsage | null;
  /** Codex or Claude by the adapter marker, so custom provider IDs still match. */
  kind: "codex" | "claude" | null;
  /** "stale" = this pass failed and the previous reading is shown as old. */
  state: UsageReadState;
}

export function useWorkspaceUsage(
  hostId: string,
  workspaceId: string,
  agents: readonly AgentRef[],
) {
  const paseo = usePaseo();
  const refs = [...agents].sort((left, right) => left.id.localeCompare(right.id));
  const queryKey = ["workspace-metrics", hostId, workspaceId, refs.map(({ id }) => id)] as const;
  return useQuery({
    queryKey,
    enabled: refs.length > 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    queryFn: async ({ signal, client }) => {
      const snapshots = new Map<string, UsageSnapshot>();
      // The previous pass for this exact host + workspace + session set. A
      // failed refresh reuses only its own row, so a transient error never
      // blanks a table that the user is still reading.
      const previous = client.getQueryData<Map<string, UsageSnapshot>>(queryKey);
      // A large workspace should not start all exact-ID requests at once.
      const batchSize = 6;
      for (let offset = 0; offset < refs.length && !signal.aborted; offset += batchSize) {
        const batch = refs.slice(offset, offset + batchSize);
        await Promise.allSettled(batch.map(async (agentRef) => {
          let usage: ReportedUsage | null = null;
          let cacheSample: ReturnType<typeof latestCacheSample> = null;
          let kind: UsageSnapshot["kind"] = null;
          let state: UsageReadState = "fresh";
          try {
            const handle = paseo.agents.ref(agentRef);
            const result = await handle.refresh();
            // Gone, archived or moved out of this workspace is not a transient
            // error: it is a real absence and must not resurrect an old row.
            if (!result || handle.workspaceId !== workspaceId || handle.archivedAt) {
              // Left, archived or moved: not a transient error, so no old row.
              state = "gone";
              snapshots.set(agentRef.id, { usage: null, cacheSample: null, kind: null, state });
              return;
            }
            const reported = handle.lastUsage;
            usage = reported && {
              inputTokens: reported.inputTokens,
              cachedInputTokens: reported.cachedInputTokens,
              outputTokens: reported.outputTokens,
              contextWindowUsedTokens: reported.contextWindowUsedTokens,
              contextWindowMaxTokens: reported.contextWindowMaxTokens,
            };
            // Custom providers rewrite the outer provider ID. Codex retains its adapter marker here.
            cacheSample = latestCacheSample(
              result.agent.provider,
              usage,
              result.agent.persistence?.metadata?.provider,
            );
            kind = sessionKindOf(result.agent.provider, result.agent.persistence?.metadata?.provider);
          } catch {
            // A transient read failure: keep this session's last reading for
            // this same host + workspace, explicitly marked old.
            const carried = carryUsageRead(previous?.get(agentRef.id));
            usage = carried.value?.usage ?? null;
            cacheSample = carried.value?.cacheSample ?? null;
            kind = carried.value?.kind ?? null;
            state = carried.state;
          }
          snapshots.set(agentRef.id, { usage, cacheSample, kind, state });
        }));
      }
      return snapshots;
    },
  });
}
