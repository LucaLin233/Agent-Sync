import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";

export const promptMatch = z.enum(["exact", "trimmed", "older", "mismatch", "pending", "missing", "unverified"]);
export type PromptMatch = z.infer<typeof promptMatch>;

/** Profile 只与当前部署声明包装比较；历史仅用于持久化会话，旧 Profile 仍按 mismatch。 */
export const profileMatchSchema = z.enum(["exact", "trimmed", "mismatch", "missing", "unverified"]);
export type ProfileMatch = z.infer<typeof profileMatchSchema>;

export const promptSummary = z.object({
  present: z.boolean(),
  length: z.number().int(),
  sha256: z.string().nullable(),
});

/** 角色名只用已识别枚举；不返回可能含私人正文的首行。 */
export const promptFingerprint = z.object({
  present: z.boolean(),
  length: z.number().int(),
  sha256: z.string().nullable(),
  roleName: z.string().nullable(),
});

/** 实际写入打开请求的 MCP 服务归属；无法确认归属（旧捕获或缺少元数据）时 id/provider 为 null。 */
export const mcpContribution = z.object({
  id: z.string().nullable(),
  name: z.string(),
  provider: z.string().nullable(),
  providers: z.array(z.string()),
});

export const sessionInfoSchema = z.object({
  generatedAt: z.string(),
  roleCheck: z.object({
    source: z.enum(["draft", "new-workspace", "switch"]),
    workspace: z.enum(["matched", "missing", "mismatch", "unavailable"]).optional(),
    creation: z.enum(["matched", "missing", "mismatch", "unavailable"]),
    persisted: z.enum(["pending", "matched", "missing", "mismatch", "unavailable"]),
  }).optional(),
  agent: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    id: z.string(),
    title: z.string().nullable(),
    provider: z.string().nullable(),
    model: z.string().nullable(),
    modeId: z.string().nullable(),
    thinkingOptionId: z.string().nullable(),
    status: z.string().nullable(),
    cwd: z.string().nullable(),
    /** 官方快照 createdAt；能可靠取得时展示创建时间，不推算。 */
    createdAt: z.string().nullable(),
    /** 仅取官方快照 lastUsage 中当前上下文占用；未报告时省略，不以上一轮或累计值代填。 */
    contextUsage: z.object({
      usedTokens: z.number().int(),
      maxTokens: z.number().int().nullable(),
    }).nullable(),
    workspaceId: z.string().nullable(),
    background: z.boolean().nullable(),
    parentAgentId: z.string().nullable(),
    archived: z.boolean().nullable(),
    capabilities: z.record(z.string(), z.boolean()).nullable(),
    persistedSystemPrompt: promptFingerprint,
    runtimeInfo: z.object({
      model: z.string().nullable(),
      modeId: z.string().nullable(),
      thinkingOptionId: z.string().nullable(),
    }).nullable(),
  }),
  prompt: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    declaredRole: z.string().nullable(),
    roleKey: z.string().nullable(),
    roleName: z.string().nullable(),
    roleMatch: promptMatch,
    /** 实际保存形式：声明包装（受管 Profile 文本）或纯角色正文（正式 SDK 原文）。 */
    sourceForm: z.enum(["wrapped", "bare", "unknown"]),
    /** 任意一种来源形式精确或 trim 后匹配；roleMatch 为最终判定。 */
    /** 仅命中显式可信部署历史证据时才是 history；不读取任意 Git 历史。 */
    roleMatchSource: z.enum(["wrapped", "bare", "history", "ambiguous", "none"]),
    sourceFile: z.string().nullable(),
    sourceLength: z.number().int().nullable(),
    profile: z.object({
      id: z.string(),
      name: z.string(),
      provider: z.string(),
      model: z.string().nullable(),
      modeId: z.string().nullable(),
      match: profileMatchSchema,
      systemPromptLength: z.number().int().nullable(),
    }).nullable(),
    profilesError: z.string().nullable(),
    note: z.string(),
  }),
  daemon: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    /** 0.23.0 `daemon.defaultSystemPrompt`：官方默认提示词开关，缺省关闭。 */
    defaultSystemPrompt: z.boolean().nullable(),
    appendSystemPrompt: promptSummary,
    mcp: z.object({
      /** 旧 mcp.enabled 仅兼容配置；当前公共 API 不证明当前 provider 是否加载 MCP。 */
      enabled: z.boolean().nullable(),
      injectIntoAgents: z.boolean().nullable(),
      note: z.string(),
    }),
    tools: z.object({
      enabled: z.boolean().nullable(),
      groups: z.record(z.string(), z.boolean()),
    }),
    providerToolPolicy: z.object({
      provider: z.string().nullable(),
      /** 配置是否声明了该提供方的 paseoTools 策略。 */
      declared: z.boolean(),
      enabled: z.boolean().nullable(),
      disabledTools: z.array(z.string()).nullable(),
      note: z.string(),
    }),
    openingCapabilities: z.object({
      status: z.enum(["captured", "unverified"]),
      capturedAt: z.string().nullable(),
      provider: z.string().nullable(),
      workspaceId: z.string().nullable(),
      tools: z.boolean().nullable(),
      disabledTools: z.array(z.string()).nullable(),
      appendSystemPrompt: z.boolean().nullable(),
      mcpServers: z.boolean().nullable(),
      note: z.string(),
    }),
    pluginsEnabled: z.boolean().nullable(),
    plugins: z.array(z.object({
      id: z.string(),
      enabled: z.boolean().nullable(),
      required: z.boolean(),
      source: z.string().nullable(),
      path: z.string().nullable(),
    })),
    skillsSelection: z.object({
      mode: z.string().nullable(),
      skills: z.array(z.string()),
    }),
    envOverrideKeys: z.array(z.string()),
    agentProfiles: z.array(z.object({
      id: z.string(),
      name: z.string(),
      provider: z.string(),
      model: z.string().nullable(),
      modeId: z.string().nullable(),
      systemPromptLength: z.number().int().nullable(),
    })),
    note: z.string(),
  }),
  skills: z.object({
    /** 可选技能目录声明；默认 MCP-only 不配置（configured=false），只用于说明来源，不代表已注入。 */
    declared: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      configured: z.boolean(),
      enabled: z.boolean(),
      managedRoot: z.string(),
      importedRoot: z.string(),
      disabled: z.array(z.string()),
      managed: z.array(z.object({
        name: z.string(),
        description: z.string(),
        enabled: z.boolean(),
      })),
      imported: z.array(z.object({
        name: z.string(),
        description: z.string(),
        enabled: z.boolean(),
      })),
      managedError: z.string().nullable(),
      importedError: z.string().nullable(),
      note: z.string(),
    }),
    /** 当前会话提供方返回的实时命令；skill 类命令不证明正文已加载，也不推断来自插件索引。 */
    live: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      total: z.number().int(),
      skills: z.array(z.object({
        name: z.string(),
        description: z.string(),
      })),
      commands: z.array(z.object({
        name: z.string(),
        description: z.string(),
        kind: z.string().nullable(),
      })),
      note: z.string(),
    }),
  }),
  mcp: z.object({
    declared: z.object({
      /** 受信配置存在且尚无有效设置快照时为 false；已有有效快照后更新失败仍为 true，error 保留固定诊断码。 */
      ok: z.boolean(),
      error: z.string().nullable(),
      servers: z.array(z.object({
        id: z.string(),
        name: z.string(),
        enabled: z.boolean(),
        transport: z.string(),
        hasAuth: z.boolean(),
        providers: z.array(z.string()),
        url: z.object({
          scheme: z.string(),
          host: z.string(),
          hasQuery: z.boolean(),
        }).nullable(),
      })),
      note: z.string(),
    }),
    captured: z.object({
      status: z.enum(["captured", "unverified"]),
      /** 本次打开实际追加的服务归属（按服务 ID、规范化目标名、提供方与声明范围记录，最多 32 项）。 */
      servers: z.array(mcpContribution),
      /** 实际追加总数；未捕获时为 null，避免把未捕获显示成确定零。 */
      total: z.number().int().nullable(),
      /** 追加列表超过上限时为 true，列表外目标只能标为未确认。 */
      truncated: z.boolean(),
      note: z.string(),
    }),
  }),
  contributions: z.object({
    status: z.enum(["captured", "unverified", "stale_context"]),
    stale: z.boolean(),
    capturedAt: z.string().nullable(),
    provider: z.string().nullable(),
    workspaceId: z.string().nullable(),
    reason: z.string().nullable(),
    purpose: z.string().nullable(),
    matched: z.boolean().nullable(),
    /** 与当前快照的 provider/workspace 是否相符；不展示历史打开或切换 provider 前的旧捕获。 */
    contextMatches: z.boolean().nullable(),
    appendSystemPrompt: z.array(promptSummary),
    totalPrompt: z.number().int(),
    mcpServers: z.array(mcpContribution),
    totalMcpServers: z.number().int(),
    tools: z.array(z.string()),
    totalTools: z.number().int(),
    truncated: z.boolean(),
    note: z.string(),
  }),
  provider: z.object({
    ok: z.boolean(),
    error: z.string().nullable(),
    catalog: z.object({
      found: z.boolean(),
      provider: z.string(),
      status: z.string(),
      enabled: z.boolean(),
      source: z.string().nullable(),
      label: z.string().nullable(),
      error: z.string().nullable(),
      modelsCount: z.number().int(),
      modes: z.array(z.string()),
      defaultModeId: z.string().nullable(),
      launchWrap: z.boolean().nullable(),
    }).nullable(),
    capabilities: z.object({
      source: z.literal("agent_snapshot"),
      values: z.record(z.string(), z.boolean()),
    }).nullable(),
    note: z.string(),
  }),
});

export type SessionInfo = z.infer<typeof sessionInfoSchema>;
export type PromptSummary = z.infer<typeof promptSummary>;

export const sessionInfoRpc = defineRpc({
  name: "session-info",
  input: z.object({ agentId: z.string().trim().min(1).max(256) }),
  output: sessionInfoSchema,
});
