import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Cumulative Codex usage for one visible workspace. The server only returns
 * aggregate counts and coverage; no session paths, IDs, or content cross the RPC.
 */
/** The cumulative RPC accepts at most this many workspace members in one read. */
export const CUMULATIVE_AGENT_LIMIT = 200;

/** Explicit over-limit reason: never split into batches or silently truncate. */
export function cumulativeAgentLimitError(agentIds: readonly string[]): string | null {
  if (agentIds.length <= CUMULATIVE_AGENT_LIMIT) return null;
  return `累计会话超限：${agentIds.length} 个，超过上限 ${CUMULATIVE_AGENT_LIMIT} 个（不分批、不截断；累计、详情与最近样本停止读取）`;
}

export const cumulativeUsageRpc = defineRpc({
  name: "workspace-metrics.cumulative",
  input: z.object({
    workspaceId: z.string().min(1).max(128),
    agentIds: z.array(z.string().min(1).max(128)).min(1).max(CUMULATIVE_AGENT_LIMIT),
    /** Manual refresh bypasses the short aggregation cache. */
    refresh: z.boolean().optional(),
  }),
  output: z.object({
    workspaceId: z.string(),
    inputTokens: z.number().int().nonnegative(),
    cachedInputTokens: z.number().int().nonnegative(),
    covered: z.number().int().nonnegative(),
    eligible: z.number().int().nonnegative(),
    missing: z.number().int().nonnegative(),
    unavailable: z.number().int().nonnegative(),
    rate: z.number().min(0).max(1).nullable(),
    error: z.string().nullable(),
    /**
     * Claude sessions' newest main-chain request (input includes cache writes
     * and reads), keyed by the requesting agent ID. Paseo's reported Claude
     * usage has no cache-write count, so the recent card takes these instead.
     */
    latestSamples: z.array(z.object({
      agentId: z.string(),
      input: z.number().int().nonnegative(),
      cached: z.number().int().nonnegative(),
    })),
    /**
     * Latest successful Codex or Claude turn across the matched sessions, ordered by its
     * own completion time. Numbers are passed through as read; the client
     * derives the speed with the same formula as the panel.
     */
    recentTurn: z.object({
      completedAt: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative().nullable(),
      elapsedMs: z.number().int().nonnegative().nullable(),
      firstTokenMs: z.number().int().nonnegative().nullable(),
    }).nullable(),
    /** Constant-space turn observations, summed over matched sessions. */
    turns: z.object({
      sessions: z.number().int().nonnegative(),
      completed: z.number().int().nonnegative(),
      speedSamples: z.number().int().nonnegative(),
      firstTokenSamples: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      elapsedMs: z.number().int().nonnegative(),
      firstTokenTotalMs: z.number().int().nonnegative(),
    }),
  }),
});

export type CumulativeUsage = z.infer<typeof cumulativeUsageRpc.output>;

/**
 * One completed turn's output count for a Codex-backed agent, taken from the
 * same rollout the cumulative reader is allowed to touch. Only a same-turn
 * cumulative output delta is returned; no paths, IDs, or message text cross
 * the RPC.
 */
export const turnOutputRpc = defineRpc({
  name: "workspace-metrics.turn-output",
  input: z.object({
    workspaceId: z.string().min(1).max(128),
    agentId: z.string().min(1).max(128),
    refresh: z.boolean().optional(),
  }),
  output: z.object({
    outputTokens: z.number().int().nonnegative().nullable(),
    /** From the rollout's own task_started -> task_complete timestamps. */
    elapsedMs: z.number().int().nonnegative().nullable(),
    /** Codex's reported time_to_first_token_ms; not the Paseo first-text time. */
    firstTokenMs: z.number().int().nonnegative().nullable(),
    reason: z.enum(["not-codex", "scope", "missing-samples", "read-failed"]).nullable(),
    /** Which native record produced the turn; null when the agent is neither. */
    source: z.enum(["codex", "claude"]).nullable(),
  }),
});

export type TurnOutput = z.infer<typeof turnOutputRpc.output>;
