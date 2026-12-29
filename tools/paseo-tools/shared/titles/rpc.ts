import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const reconcileRpc = defineRpc({
  name: "chinese-titles.reconcile",
  permissions: ["daemon.manage"],
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    projects: z.number().int().nonnegative(),
    workspaces: z.number().int().nonnegative(),
    agents: z.number().int().nonnegative(),
  }),
});

export const titleCatalogRpc = defineRpc({
  name: "chinese-titles.provider-catalog",
  permissions: ["daemon.manage"],
  input: z.object({}),
  output: z.object({
    providers: z.array(z.object({
      id: z.string(),
      label: z.string(),
      models: z.array(z.object({
        id: z.string(),
        label: z.string(),
        isDefault: z.boolean(),
        defaultThinkingOptionId: z.string().optional(),
        thinkingOptions: z.array(z.object({
          id: z.string(),
          label: z.string(),
          isDefault: z.boolean(),
        })),
      })),
    })),
  }),
});

export const listWorkspaceSessionsRpc = defineRpc({
  name: "chinese-titles.workspace-sessions",
  permissions: ["daemon.manage"],
  input: z.object({
    workspaceId: z.string().trim().min(1).max(200),
  }),
  output: z.object({
    outcome: z.enum(["ok", "empty", "workspace_not_found", "read_failed", "permission_denied"]),
    sessions: z.array(z.object({
      id: z.string(),
      title: z.string().nullable(),
      lastActivityAt: z.string().nullable(),
    })),
  }),
});

/**
 * Where the one generated summary is written. The panel sends "both"; an old
 * client that omits the field keeps the previous workspace-only behaviour.
 */
export const regenerateScopeSchema = z.enum(["both", "workspace", "session"]);

/** The server-side snapshot a preview was built against; apply re-checks it. */
export const titlePreviewSchema = z.object({
  workspaceId: z.string(),
  agentId: z.string(),
  scope: regenerateScopeSchema,
  workspaceOriginal: z.string().nullable(),
  sessionOriginal: z.string().nullable(),
  proposed: z.string(),
  maxChars: z.number().int().positive(),
});

export type TitlePreviewPayload = z.output<typeof titlePreviewSchema>;

export const regenerateResultSchema = z.object({
  status: z.enum(["done", "partial", "busy", "needs_selection", "skipped", "error", "preview"]),
  title: z.string().optional(),
  reason: z.string().optional(),
  /** Each write is independent; the two flags say exactly what was written. */
  workspaceUpdated: z.boolean(),
  sessionUpdated: z.boolean(),
  /** Present only with status "preview"; nothing was written. */
  preview: titlePreviewSchema.optional(),
  /**
   * Present only when some readable turns were not covered (page/entry/char
   * limit, a timeline reset or gap, a read error or the segment budget). The
   * title then describes the covered part, not the whole session.
   */
  coverage: z.object({
    kind: z.literal("partial"),
    reason: z.string().optional(),
    turns: z.number().int().nonnegative(),
  }).optional(),
});

export type RegenerateResultPayload = z.output<typeof regenerateResultSchema>;

/**
 * Starts one manual generation. It returns as soon as the job is registered so
 * the panel can show the running state immediately; the model work happens in
 * the daemon subprocess, outside the 30 s plugin RPC transport.
 */
export const startRegenerationRpc = defineRpc({
  name: "chinese-titles.regenerate-start",
  permissions: ["daemon.manage"],
  input: z.object({
    workspaceId: z.string().trim().min(1).max(200),
    /** The session the user picked; omitted only when the workspace has exactly one eligible session. */
    agentId: z.string().trim().min(1).max(200).optional(),
    scope: regenerateScopeSchema.optional(),
    /**
     * The manual panel always sends true: generate and stop before writing, so
     * a GUI path can never rename anything before the user applies it. Older
     * callers omit it and keep the previous write-on-finish behaviour.
     */
    previewOnly: z.boolean().optional(),
  }),
  output: z.object({
    status: z.enum(["started", "busy", "error"]),
    jobId: z.string().optional(),
    reason: z.string().optional(),
  }),
});

/**
 * Reads the bounded in-memory job state. `jobId` is the precise handle; a panel
 * that remounted can pass its workspace and reattach to that workspace's live
 * job. Finished jobs stay readable for a short time, then report `unknown`.
 */
export const regenerationStatusRpc = defineRpc({
  name: "chinese-titles.regeneration-status",
  permissions: ["daemon.manage"],
  input: z.object({
    jobId: z.string().trim().min(1).max(200).optional(),
    workspaceId: z.string().trim().min(1).max(200).optional(),
  }).refine((value) => Boolean(value.jobId || value.workspaceId), {
    message: "jobId or workspaceId is required",
  }),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("running"), jobId: z.string() }),
    z.object({ status: z.literal("done"), jobId: z.string(), result: regenerateResultSchema }),
    z.object({ status: z.literal("unknown") }),
  ]),
});

/**
 * Writes a preview the user confirmed (possibly after editing the title). It
 * never calls the model; the server re-validates the title and re-reads both
 * targets, refusing to overwrite anything that changed since the preview.
 */
export const applyTitlePreviewRpc = defineRpc({
  name: "chinese-titles.apply-preview",
  permissions: ["daemon.manage"],
  input: z.object({
    workspaceId: z.string().trim().min(1).max(200),
    agentId: z.string().trim().min(1).max(200),
    scope: regenerateScopeSchema,
    workspaceOriginal: z.string().nullable(),
    sessionOriginal: z.string().nullable(),
    /** The edited or accepted title; re-validated server-side. */
    title: z.string().min(1).max(400),
  }),
  output: regenerateResultSchema,
});

/**
 * Holds the caller-scoped Paseo client alive while the title panel is mounted.
 * Paseo 0.23.0 disposes a caller-scoped client as soon as the RPC handler that
 * opened it returns, so manual background jobs need a live subscription to
 * keep using the caller's own identity, permissions and session scope.
 */
export const regenerationCallerSubscription = defineSubscription({
  name: "chinese-titles.caller",
  permissions: ["daemon.manage"],
  input: z.object({
    attempt: z.number().int().nonnegative().optional(),
  }),
  event: z.object({
    ready: z.literal(true),
    /** Echoes the input attempt so a late event cannot acknowledge a newer reconnect. */
    attempt: z.number().int().nonnegative(),
  }),
});
