/**
 * 当前会话信息采集：只走官方 SDK / 插件事件，输出白名单投影，不返回秘密值或私人正文。
 *
 * 证据层级：
 *   配置声明：daemon config、受信 agent-setup 与本插件设置（可选技能目录声明只说明来源）；
 *   本插件贡献：agent.open.before 每次打开时实际追加的 appendSystemPrompt / MCP / tools 摘要；
 *   最终可核对结果：官方 SDK 快照（persisted systemPrompt、commands、provider catalog、capabilities）。
 * 当前公共 API 无法证明最终合成 prompt、daemon 私人追加实际注入、MCP 被 provider 加载、
 * 以及其它插件工具，因此这些项在输出与界面中明确标为配置声明或未验证。
 */
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { ConfigError } from "./config";
import type { AppliedMcpServer } from "./mcp";
import type { DeployedRoleHistory } from "./config";
import { providerGatewayFor, roleSources, wrapperPrompt, PROFILE_PREFIX, type RoleKey } from "./roles";
import { listSkills, readImportedSkills, type SkillEntry } from "./shared";
import type { PromptMatch, PromptSummary, SessionInfo } from "../shared/session-info";

const MAX_CAPTURED = 128;
const STALE_MS = 24 * 60 * 60 * 1000;
const MAX_PROMPT_SUMMARIES = 16;
const MAX_MCP_SERVERS = 32;
const MAX_TOOLS = 64;

export interface DeclaredMcp {
  id: string;
  name: string;
  enabled: boolean;
  transport: string;
  hasAuth: boolean;
  providers: string[];
  url: string | null;
}

export interface SessionInfoSettingsContext {
  /** 受信 agent-setup.json 是否存在；不存在时属于正常空声明。 */
  configured: boolean;
  /** 是否已有有效已保存设置快照（appliedRevision !== null）。 */
  available: boolean;
  /** 固定诊断码（如 settings_read_failed / settings_invalid / settings_rejected）。 */
  error: string | null;
}

export interface SessionInfoContext {
  checkout: string;
  /** 只来自受信配置的“已确认部署过”的历史角色正文；缺省时旧会话只按当前部署判不一致。 */
  deployedRoleHistory?: DeployedRoleHistory;
  skills: {
    enabled: boolean;
    managedRoot: string;
    importedRoot: string;
    disabled: string[];
  } | null;
  mcpServers: DeclaredMcp[];
  tracker: ContributionTracker;
  settings: SessionInfoSettingsContext;
}

export interface CapturedMcpServer {
  id: string | null;
  name: string;
  provider: string | null;
  providers: string[];
}

interface CaptureSnapshot {
  appendSystemPrompt: string[];
  mcpServers: string[];
  /** 本插件实际写入的服务归属；缺省时无法按 ID/提供方核对，只能标为未确认。 */
  mcpApplied?: AppliedMcpServer[];
  tools: string[];
}

interface CapturedContribution {
  agentId: string;
  provider: string;
  workspaceId: string | null;
  reason: string;
  purpose: string;
  capturedAt: string;
  matched: boolean;
  capabilities: CapturedCapabilities | null;
  appendSystemPrompt: PromptSummary[];
  totalPrompt: number;
  mcpServers: CapturedMcpServer[];
  totalMcpServers: number;
  tools: string[];
  totalTools: number;
  truncated: boolean;
}

export interface ContributionReadContext {
  provider: string | null;
  workspaceId: string | null;
}

export interface CapturedContributionView extends CapturedContribution {
  contextMatches: boolean;
}

export interface ContributionTracker {
  capture(
    request: PluginSessionOpenRequest,
    before: Omit<CaptureSnapshot, "mcpApplied">,
    after: CaptureSnapshot,
    matched: boolean,
  ): void;
  /** 真实装配步骤完成后记录工具增量，不改变原准入条件。 */
  recordTools(request: PluginSessionOpenRequest, tools: string[]): void;
  read(agentId: string, context?: ContributionReadContext): CapturedContributionView | undefined;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function summarizePrompt(text: string): PromptSummary {
  return {
    present: text.length > 0,
    length: text.length,
    sha256: text.length > 0 ? sha256(text) : null,
  };
}

export function snapshotRequestForCapture(request: PluginSessionOpenRequest): CaptureSnapshot {
  return {
    appendSystemPrompt: [...(request.appendSystemPrompt ?? [])],
    mcpServers: Object.keys(request.mcpServers ?? {}),
    tools: (request.tools ?? []).map((tool) => tool.name),
  };
}

export function snapshotResultForCapture(
  result: {
    appendSystemPrompt?: string[];
    mcpServers?: Record<string, unknown>;
    tools?: { name: string }[];
  },
  appliedMcp?: AppliedMcpServer[],
): CaptureSnapshot {
  return {
    appendSystemPrompt: [...(result.appendSystemPrompt ?? [])],
    mcpServers: Object.keys(result.mcpServers ?? {}),
    ...(appliedMcp ? { mcpApplied: appliedMcp.map((item) => ({ ...item, providers: [...item.providers] })) } : {}),
    tools: (result.tools ?? []).map((tool) => tool.name),
  };
}

/**
 * 本次 MCP 贡献：有可信 `mcpApplied` 时以“实际写入且仍存在于返回请求”的归属记录为准
 * （包含覆盖请求中已有的同名目标），不把未写入的原请求目标算作贡献；缺少归属元数据时
 * 退回键名差集并保留未确认归属。
 */
function capturedMcpServers(
  before: CaptureSnapshot,
  after: CaptureSnapshot,
  provider: string,
): { servers: CapturedMcpServer[]; total: number } {
  if (after.mcpApplied !== undefined) {
    const returned = new Set(after.mcpServers);
    const servers: CapturedMcpServer[] = [];
    const seen = new Set<string>();
    for (const item of after.mcpApplied) {
      if (item.provider !== provider) continue;
      if (!returned.has(item.name)) continue;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      servers.push({ id: item.id, name: item.name, provider, providers: [...item.providers] });
    }
    return { servers, total: servers.length };
  }
  const beforeMcp = new Set(before.mcpServers);
  const added = after.mcpServers.filter((name) => !beforeMcp.has(name));
  return {
    servers: added.map((name) => ({ id: null, name, provider: null, providers: [] })),
    total: added.length,
  };
}

type CapturedCapabilities = {
  tools: boolean | null;
  disabledTools: string[] | null;
  appendSystemPrompt: boolean | null;
  mcpServers: boolean | null;
};

function capturedCapabilities(request: PluginSessionOpenRequest): CapturedCapabilities | null {
  const value = request.capabilities;
  if (!value || typeof value !== "object") return null;
  return {
    tools: typeof value.tools === "boolean" ? value.tools : null,
    disabledTools: Array.isArray(value.disabledTools)
      ? [...value.disabledTools.filter((item): item is string => typeof item === "string").slice(0, 64)]
      : null,
    appendSystemPrompt: typeof value.appendSystemPrompt === "boolean" ? value.appendSystemPrompt : null,
    mcpServers: typeof value.mcpServers === "boolean" ? value.mcpServers : null,
  };
}


export function createContributionTracker(): ContributionTracker {
  const entries = new Map<string, CapturedContribution>();
  const put = (request: PluginSessionOpenRequest, entry: CapturedContribution) => {
    entries.delete(request.agentId);
    entries.set(request.agentId, entry);
    while (entries.size > MAX_CAPTURED) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  };
  return {
    capture(request, before, after, matched) {
      // 历史打开不覆盖当前交互会话的捕获；历史只读不参与本次装配。
      if (request.purpose === "history") return;
      const beforePrompt = before.appendSystemPrompt.length;
      const addedPrompt = after.appendSystemPrompt.slice(beforePrompt);
      const capturedMcp = capturedMcpServers(before, after, request.provider);
      const beforeTools = new Set(before.tools);
      const addedTools = after.tools.filter((name) => !beforeTools.has(name));
      const prompt = addedPrompt.slice(0, MAX_PROMPT_SUMMARIES).map(summarizePrompt);
      const mcpServers = capturedMcp.servers.slice(0, MAX_MCP_SERVERS);
      const tools = addedTools.slice(0, MAX_TOOLS);
      const entry: CapturedContribution = {
        agentId: request.agentId,
        provider: request.provider,
        workspaceId: request.workspaceId,
        reason: request.reason,
        purpose: request.purpose,
        capturedAt: new Date().toISOString(),
        matched,
        capabilities: capturedCapabilities(request),
        appendSystemPrompt: prompt,
        totalPrompt: addedPrompt.length,
        mcpServers,
        totalMcpServers: capturedMcp.total,
        tools,
        totalTools: addedTools.length,
        truncated: addedPrompt.length > prompt.length
          || capturedMcp.total > mcpServers.length
          || addedTools.length > tools.length,
      };
      put(request, entry);
    },
    recordTools(request, tools) {
      if (request.purpose === "history") return;
      const existing = entries.get(request.agentId);
      const names = tools.filter((name, index) => typeof name === "string" && tools.indexOf(name) === index);
      if (names.length === 0) return;
      const sameContext = existing !== undefined
        && existing.purpose === request.purpose
        && existing.provider === request.provider
        && existing.workspaceId === request.workspaceId;
      if (!existing || !sameContext) {
        put(request, {
          agentId: request.agentId,
          provider: request.provider,
          workspaceId: request.workspaceId,
          reason: request.reason,
          purpose: request.purpose,
          capturedAt: new Date().toISOString(),
          matched: true,
          capabilities: capturedCapabilities(request),
          appendSystemPrompt: [],
          totalPrompt: 0,
          mcpServers: [],
          totalMcpServers: 0,
          tools: names.slice(0, MAX_TOOLS),
          totalTools: names.length,
          truncated: names.length > MAX_TOOLS,
        });
        return;
      }
      const merged = [...existing.tools];
      let added = 0;
      for (const name of names) {
        if (!merged.includes(name)) {
          merged.push(name);
          added += 1;
        }
      }
      if (added === 0) return;
      put(request, {
        ...existing,
        tools: merged.slice(0, MAX_TOOLS),
        totalTools: existing.totalTools + added,
        truncated: existing.truncated || merged.length > MAX_TOOLS,
      });
    },
    read(agentId, context) {
      const entry = entries.get(agentId);
      if (!entry) return undefined;
      const contextMatches = context === undefined
        ? true
        : entry.purpose === "interactive"
          && entry.provider === context.provider
          && entry.workspaceId === context.workspaceId;
      return { ...entry, contextMatches };
    },
  };
}

interface RoleSource {
  key: RoleKey;
  name: string;
  file: string;
  body: string;
  wrapper: string;
}

function readRoleSources(checkout: string): {
  sources: RoleSource[];
  missing: RoleKey[];
  unavailable: boolean;
} {
  const keys = Object.keys(roleSources) as RoleKey[];
  if (!checkout) return { sources: [], missing: keys, unavailable: true };
  const sources: RoleSource[] = [];
  const missing: RoleKey[] = [];
  for (const key of keys) {
    const [name, sourcePath] = roleSources[key];
    const file = join(checkout, sourcePath);
    try {
      if (!statSync(file).isFile()) {
        missing.push(key);
        continue;
      }
      const body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
      sources.push({ key, name, file, body, wrapper: wrapperPrompt(name, body) });
    } catch {
      missing.push(key);
    }
  }
  return { sources, missing, unavailable: sources.length === 0 };
}

/** 与会话信息共用当前检出。新工作区只接受完整 Profile，历史版本仅供查看。 */
function matchProfile(actual: string, source: RoleSource): "exact" | "trimmed" | "mismatch" {
  if (actual === source.wrapper) return "exact";
  // Only the dispatch source carries the SOUL line ending.
  return source.key === "dispatch" && /[^\s]\n$/u.test(source.body) &&
    actual === source.wrapper.slice(0, -1) ? "trimmed" : "mismatch";
}

export function inspectWorkspaceProfile(checkout: string, prompt?: string): {
  status: "matched" | "missing" | "mismatch" | "unavailable";
  role?: RoleKey;
} {
  if (!prompt?.trim()) return { status: "missing" };
  const { sources, missing } = readRoleSources(checkout);
  const source = sources.find(item => item.body.trim() && matchProfile(prompt, item) !== "mismatch");
  if (source) return { status: "matched", role: source.key };
  if (missing.length || sources.some(({ body }) => !body.trim())) return { status: "unavailable" };
  return { status: "mismatch" };
}

export function verifyWorkspaceProfile({ status }: ReturnType<typeof inspectWorkspaceProfile>): void {
  if (status === "matched") return;
  if (status === "missing") {
    throw new Error("未收到角色提示词，请重新选择受管 Profile 后发送（workspace_profile_missing）");
  }
  if (status === "unavailable") {
    throw new Error("无法读取完整角色源，请检查受管检出（workspace_profile_unavailable）");
  }
  throw new Error("角色正文与当前版本不一致，请核对受管 Profile 后重试（workspace_profile_mismatch）");
}

function comparePrompt(actual: string | null | undefined, expected: string): "exact" | "trimmed" | "mismatch" | "missing" {
  if (!actual) return "missing";
  if (actual === expected) return "exact";
  if (actual.trim() === expected.trim()) return "trimmed";
  return "mismatch";
}

type WrapperDetection =
  | { kind: "known"; roleKey: RoleKey; roleName: string }
  | { kind: "unknown" }
  | null;

function detectWrapper(prompt: string | null | undefined): WrapperDetection {
  if (!prompt) return null;
  // 声明检测只对副本去掉前导空白；全文匹配仍保持原内容，仅按 comparePrompt 的口径判定。
  const trimmed = prompt.trimStart();
  if (!trimmed) return null;
  const line = trimmed.split(/\r?\n/, 1)[0];
  if (!line.startsWith(PROFILE_PREFIX)) return null;
  if (!line.endsWith("。")) return { kind: "unknown" };
  const roleName = line.slice(PROFILE_PREFIX.length, -1);
  for (const [key, [name]] of Object.entries(roleSources) as [RoleKey, readonly [string, string]][]) {
    if (name === roleName) return { kind: "known", roleKey: key, roleName };
  }
  return { kind: "unknown" };
}

type ConfigProfile = {
  id: string;
  name: string;
  provider: string;
  model: string | null;
  modeId: string | null;
  prompt: string | null;
};

function pickConfig(cfg: Record<string, unknown>, key: string): unknown {
  if (Object.hasOwn(cfg, key)) return cfg[key];
  for (const section of ["daemon", "agents"]) {
    const value = cfg[section];
    if (value && typeof value === "object" && !Array.isArray(value)
      && Object.hasOwn(value as Record<string, unknown>, key)) {
      return (value as Record<string, unknown>)[key];
    }
  }
  return undefined;
}

function safeConfigCode(error: unknown, fallback: string): string {
  if (error instanceof ConfigError && ["skills_root_unreadable", "import_root_invalid", "import_root_unreadable"].includes(error.code)) {
    return error.code;
  }
  return fallback;
}

function projectUrl(raw: string | null): SessionInfo["mcp"]["declared"]["servers"][number]["url"] {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return null;
    return { scheme: url.protocol.replace(/:$/, ""), host: url.hostname, hasQuery: Boolean(url.search) };
  } catch {
    return null;
  }
}

function emptyMcpConfigNote(): string {
  return "旧 mcp.enabled 仅作兼容配置；当前公共 API 不据此证明第三方 MCP 已加载。";
}

// 0.22.4 插件连接未声明 projectless_workspaces，普通查询会对无项目会话返回 null。
// 仅空结果时使用官方时间线接口的附带快照。limit 为 0 会读取全部，不能用作空页。
export async function readAgentSnapshot(paseo: PaseoApi, id: string) {
  const ref = paseo.agents.ref(id);
  const result = await ref.refresh();
  if (result) return result.agent?.id === id ? result.agent : null;
  if (!ref.timeline) return null;
  const page = await ref.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: false });
  if (page.error || page.agentId !== id || page.agent?.id !== id) return null;
  return page.agent;
}

export async function collectSessionInfo(
  paseo: PaseoApi,
  agentId: string,
  context: SessionInfoContext,
): Promise<SessionInfo> {
  const generatedAt = new Date().toISOString();

  // 各分段独立容错：任一段失败只填该段 ok:false/error，不让整个 RPC 失败。
  const agentPromise = readAgentSnapshot(paseo, agentId)
    .then((value) => ({ ok: true as const, value }))
    .catch(() => ({ ok: false as const }));
  const commandsPromise = paseo.agents.ref(agentId).commands()
    .then((value) => ({ ok: true as const, value }))
    .catch(() => ({ ok: false as const }));
  const configPromise = paseo.config.get()
    .then((value) => ({ ok: true as const, config: value.config as unknown as Record<string, unknown> }))
    .catch(() => ({ ok: false as const }));
  const providersPromise = Promise.resolve()
    .then(async () => {
      const agent = await agentPromise;
      const cwd = agent.ok ? agent.value?.cwd : undefined;
      return paseo.providers.snapshot(cwd ? { cwd } : undefined);
    })
    .then((value) => ({ ok: true as const, value }))
    .catch(() => ({ ok: false as const }));

  const [agentRes, commandsRes, configRes, providersRes] = await Promise.all([
    agentPromise, commandsPromise, configPromise, providersPromise,
  ]);

  const agentSnapshot = agentRes.ok ? agentRes.value : null;
  const persistedPrompt = typeof agentSnapshot?.persistence?.metadata?.systemPrompt === "string"
    ? agentSnapshot.persistence.metadata.systemPrompt
    : null;

  const config = configRes.ok ? configRes.config : {};
  // 0.22.4 config.get() 把旧版顶层配置归一到 daemon/agents 分区；部分部署或测试也可能给顶层。
  const profilesRaw = pickConfig(config, "agentProfiles");
  const rawProfiles = Array.isArray(profilesRaw) ? profilesRaw as unknown[] : [];
  const configProfiles: ConfigProfile[] = rawProfiles.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const p = entry as Record<string, unknown>;
    if (typeof p.id !== "string" || typeof p.provider !== "string") return [];
    return [{
      id: p.id,
      name: typeof p.name === "string" ? p.name : p.id,
      provider: p.provider,
      model: typeof p.model === "string" ? p.model : null,
      modeId: typeof p.modeId === "string" ? p.modeId : null,
      prompt: typeof p.systemPrompt === "string" ? p.systemPrompt : null,
    }];
  });

  const capabilities: Record<string, boolean> = {};
  const hasCapabilities = Boolean(agentSnapshot?.capabilities && typeof agentSnapshot.capabilities === "object");
  if (hasCapabilities) {
    for (const [key, value] of Object.entries(agentSnapshot!.capabilities as Record<string, unknown>)) {
      if (typeof value === "boolean") capabilities[key] = value;
    }
  }
  const runtimeInfo = agentSnapshot?.runtimeInfo && typeof agentSnapshot.runtimeInfo === "object"
    ? {
        model: typeof agentSnapshot.runtimeInfo.model === "string" ? agentSnapshot.runtimeInfo.model : null,
        modeId: typeof agentSnapshot.runtimeInfo.modeId === "string" ? agentSnapshot.runtimeInfo.modeId : null,
        thinkingOptionId: typeof agentSnapshot.runtimeInfo.thinkingOptionId === "string"
          ? agentSnapshot.runtimeInfo.thinkingOptionId : null,
      }
    : null;

  // 角色 / Profile 系统提示词比对
  const wrapper = detectWrapper(persistedPrompt);
  const sourceRead = readRoleSources(context.checkout);
  let roleKey: RoleKey | null = null;
  let roleName: string | null = null;
  let declaredRole: string | null = null;
  let roleMatch: PromptMatch = "unverified";
  let sourceForm: SessionInfo["prompt"]["sourceForm"] = wrapper ? "wrapped" : "unknown";
  let roleMatchSource: SessionInfo["prompt"]["roleMatchSource"] = "none";
  let sourceFile: string | null = null;
  let sourceLength: number | null = null;
  let promptOk = true;
  let promptError: string | null = null;
  let promptNote = "";
  let profileMatch: SessionInfo["prompt"]["profile"] = null;

  const historyFor = (key: RoleKey): string | null => {
    const body = context.deployedRoleHistory?.[key];
    return typeof body === "string" && body.trim().length > 0 ? body : null;
  };
  const findProfile = (provider: string | null, key: RoleKey): ConfigProfile | null => {
    if (!provider) return null;
    const gateway = providerGatewayFor(provider);
    if (!gateway) return null;
    const expectedId = `${gateway}-${key}`;
    const matches = configProfiles.filter((profile) => (
      profile.id === expectedId && profile.provider === provider
    ));
    return matches.length === 1 ? matches[0] : null;
  };
  const compareProfile = (source: RoleSource) => {
    const profile = findProfile(agentSnapshot?.provider ?? null, source.key);
    if (!profile) return;
    const systemPromptLength = profile.prompt === null ? null : profile.prompt.length;
    // 先按 ID 与 provider 唯一定位 Profile，再区分“正文缺失”与“未找到配置”。
    if (profile.prompt === null || profile.prompt.trim().length === 0) {
      profileMatch = {
        id: profile.id,
        name: profile.name,
        provider: profile.provider,
        model: profile.model,
        modeId: profile.modeId,
        match: "missing",
        systemPromptLength,
      };
      return;
    }
    // 保存的受管 Profile 始终按声明包装全文比较；持久化会话才允许正式 SDK 纯角色正文。
    const profileResult = matchProfile(profile.prompt, source);
    profileMatch = {
      id: profile.id,
      name: profile.name,
      provider: profile.provider,
      model: profile.model,
      modeId: profile.modeId,
      // Profile 始终只与当前部署 wrapper 比较；历史证据只影响持久化会话。
      match: profileResult,
      systemPromptLength,
    };
  };
  const historicalMatch = (actual: string, expected: string): boolean => {
    const result = comparePrompt(actual, expected);
    return result === "exact" || result === "trimmed";
  };

  if (!agentRes.ok || !agentSnapshot) {
    promptOk = false;
    promptError = agentRes.ok ? "agent_not_found" : "agent_read_failed";
    roleMatch = "unverified";
    promptNote = "会话快照读取失败，暂时无法确认角色提示词。";
  } else if (!configRes.ok) {
    promptOk = false;
    promptError = "config_read_failed";
    roleMatch = "unverified";
    if (wrapper?.kind === "known") {
      roleKey = wrapper.roleKey;
      roleName = wrapper.roleName;
      declaredRole = wrapper.roleName;
    }
    promptNote = "配置读取失败，暂时无法确认角色提示词与角色配置。";
  } else if (!context.checkout) {
    // 没有受信 checkout 时不能把未知正文当作“普通会话”：无法确认角色来源。
    promptOk = false;
    promptError = "role_sources_unavailable";
    roleMatch = "unverified";
    sourceForm = wrapper?.kind === "known" ? "wrapped" : "unknown";
    roleMatchSource = "none";
    if (wrapper?.kind === "known") {
      roleKey = wrapper.roleKey;
      roleName = wrapper.roleName;
      declaredRole = wrapper.roleName;
    }
    promptNote = "未配置受管检出，无法确认角色提示词是否与当前部署一致。";
  } else if (persistedPrompt === null || persistedPrompt.length === 0) {
    // 无项目 Codex 等提供方在切换后可能尚未写入 persistence；
    // 与“已写入持久化但缺少角色提示词”的真实缺失分开，后续刷新按当前快照重新核验。
    const hasPersistence = agentSnapshot?.persistence !== null && agentSnapshot?.persistence !== undefined;
    promptOk = true;
    roleMatch = hasPersistence ? "missing" : "pending";
    sourceForm = "unknown";
    roleMatchSource = "none";
    promptNote = hasPersistence ? "当前会话未保存角色提示词。" : "当前会话尚未写入持久化记录，待首条消息后核验角色提示词。";
  } else if (wrapper?.kind === "known") {
    roleKey = wrapper.roleKey;
    roleName = wrapper.roleName;
    declaredRole = wrapper.roleName;
    sourceForm = "wrapped";
    const source = sourceRead.sources.find((item) => item.key === wrapper.roleKey);
    if (!source) {
      promptOk = false;
      promptError = "role_source_unavailable";
      roleMatch = "unverified";
      roleMatchSource = "none";
      promptNote = "当前部署角色源不可读，暂时无法核对角色提示词。";
      sourceFile = context.checkout ? join(context.checkout, roleSources[wrapper.roleKey][1]) : null;
    } else {
      sourceFile = source.file;
      sourceLength = source.body.length;
      roleMatch = matchProfile(persistedPrompt, source);
      roleMatchSource = roleMatch === "exact" || roleMatch === "trimmed" ? "wrapped" : "none";
      compareProfile(source);
      if (roleMatch === "mismatch") {
        const historyBody = historyFor(wrapper.roleKey);
        if (historyBody && historicalMatch(persistedPrompt, wrapperPrompt(wrapper.roleName, historyBody))) {
          roleMatch = "older";
          roleMatchSource = "history";
        }
      }
      promptNote = roleMatch === "exact"
        ? "保存的角色提示词与当前部署逐字节一致。"
        : roleMatch === "trimmed"
          ? "保存的总控提示词仅省略已登记的一个末尾 LF。"
          : roleMatch === "older"
            ? "保存的角色提示词与已确认部署的历史版本一致，当前部署已更新。"
            : "保存的角色提示词与当前部署不一致。";
    }
  } else if (wrapper?.kind === "unknown") {
    promptOk = true;
    sourceForm = "wrapped";
    roleMatch = "mismatch";
    roleMatchSource = "none";
    promptNote = "已保存的角色声明不在已登记的三角色中。";
  } else if (sourceRead.unavailable) {
    promptOk = false;
    promptError = "role_sources_unavailable";
    roleMatch = "unverified";
    sourceForm = "unknown";
    roleMatchSource = "none";
    promptNote = "部署角色源不可读，无法确认是否使用受管角色。";
  } else {
    // 正式 SDK 可能保存纯角色正文：按全文唯一匹配识别，不把“无声明”直接当普通会话。
    const exact = sourceRead.sources.filter((item) => persistedPrompt === item.body);
    const trimmed = sourceRead.sources.filter((item) => persistedPrompt.trim() === item.body.trim());
    const matches = exact.length > 0 ? exact : trimmed;
    // 不同角色 trim 后重合时必须保守，即使其中恰好一个逐字节相等也不能用 exact 盖过歧义。
    const ambiguous = matches.length > 1
      || (matches.length === 1 && (trimmed.length > 1 || sourceRead.missing.length > 0));
    if (matches.length > 0 && ambiguous) {
      promptOk = true;
      roleMatch = "unverified";
      sourceForm = "bare";
      roleMatchSource = "ambiguous";
      promptNote = "多个角色正文相同或角色源不完整，无法唯一识别角色。";
    } else if (matches.length === 1) {
      const source = matches[0];
      roleKey = source.key;
      roleName = source.name;
      sourceFile = source.file;
      sourceLength = source.body.length;
      roleMatch = exact.length === 1 ? "exact" : "mismatch";
      sourceForm = "bare";
      roleMatchSource = roleMatch === "exact" ? "bare" : "none";
      compareProfile(source);
      promptNote = roleMatch === "exact"
        ? "保存的角色提示词与当前部署逐字节一致（纯角色正文，未写入声明）。"
        : "纯角色正文首尾空白与部署原文不一致。";
    } else if (sourceRead.missing.length > 0) {
      // 部分角色源缺失时不能把无匹配直接当普通会话。
      promptOk = false;
      promptError = "role_sources_unavailable";
      roleMatch = "unverified";
      sourceForm = "unknown";
      roleMatchSource = "none";
      promptNote = "部分部署角色源不可读，无法确认是否使用受管角色。";
    } else {
      // 当前部署无匹配后，才核对受信配置中已确认部署过的历史原文；任意 Git 历史不算证据。
      const historyEntries = (Object.keys(roleSources) as RoleKey[]).flatMap((key) => {
        const oldBody = historyFor(key);
        return oldBody ? [{ key, name: roleSources[key][0], oldBody }] : [];
      });
      const oldExact = historyEntries.filter((item) => persistedPrompt === item.oldBody);
      const oldTrimmed = historyEntries.filter((item) => persistedPrompt.trim() === item.oldBody.trim());
      const oldCandidates = oldExact.length > 0 ? oldExact : oldTrimmed;
      const oldAmbiguous = oldCandidates.length > 1
        || (oldCandidates.length === 1 && oldTrimmed.length > 1);
      if (oldAmbiguous) {
        promptOk = true;
        roleMatch = "unverified";
        sourceForm = "bare";
        roleMatchSource = "ambiguous";
        promptNote = "多个角色历史正文相同，无法唯一识别角色。";
      } else if (oldCandidates.length === 1) {
        const found = oldCandidates[0];
        const source = sourceRead.sources.find((item) => item.key === found.key);
        if (source) {
          roleKey = source.key;
          roleName = source.name;
          sourceFile = source.file;
          sourceLength = source.body.length;
          roleMatch = "older";
          sourceForm = "bare";
          roleMatchSource = "history";
          compareProfile(source);
          promptNote = "保存的角色提示词与已确认部署的历史版本一致（纯角色正文，未写入声明），当前部署已更新。";
        } else {
          promptOk = false;
          promptError = "role_sources_unavailable";
          roleMatch = "unverified";
          sourceForm = "bare";
          roleMatchSource = "none";
          promptNote = "历史角色正文可匹配，但当前部署角色源不可读，暂无法确认版本。";
        }
      } else {
        promptOk = true;
        roleMatch = "missing";
        sourceForm = "unknown";
        roleMatchSource = "none";
        promptNote = "未找到受管角色匹配（可能是普通会话）。";
      }
    }
  }

  const prompt: SessionInfo["prompt"] = {
    ok: promptOk,
    error: promptError,
    declaredRole,
    roleKey,
    roleName,
    roleMatch,
    sourceForm,
    roleMatchSource,
    sourceFile,
    sourceLength,
    profile: profileMatch,
    profilesError: configRes.ok ? null : "config_read_failed",
    note: promptNote,
  };

  // 会话基础信息
  const rawUsage = agentSnapshot?.lastUsage && typeof agentSnapshot.lastUsage === "object"
    ? agentSnapshot.lastUsage as Record<string, unknown>
    : null;
  const usedTokens = rawUsage && typeof rawUsage.contextWindowUsedTokens === "number"
    && Number.isFinite(rawUsage.contextWindowUsedTokens) && rawUsage.contextWindowUsedTokens >= 0
    ? Math.round(rawUsage.contextWindowUsedTokens)
    : null;
  const maxTokens = rawUsage && typeof rawUsage.contextWindowMaxTokens === "number"
    && Number.isFinite(rawUsage.contextWindowMaxTokens) && rawUsage.contextWindowMaxTokens > 0
    ? Math.round(rawUsage.contextWindowMaxTokens)
    : null;
  const contextUsage = usedTokens !== null ? { usedTokens, maxTokens } : null;
  const agent: SessionInfo["agent"] = {
    ok: agentRes.ok && agentSnapshot !== null,
    error: !agentRes.ok ? "agent_read_failed" : agentSnapshot === null ? "agent_not_found" : null,
    id: agentSnapshot?.id ?? agentId,
    title: agentSnapshot?.title ?? null,
    provider: agentSnapshot?.provider ?? null,
    model: agentSnapshot?.model ?? null,
    modeId: agentSnapshot?.currentModeId ?? null,
    thinkingOptionId: agentSnapshot?.effectiveThinkingOptionId ?? agentSnapshot?.thinkingOptionId ?? null,
    status: agentSnapshot?.status ?? null,
    cwd: agentSnapshot?.cwd ?? null,
    createdAt: typeof agentSnapshot?.createdAt === "string" && !Number.isNaN(Date.parse(agentSnapshot.createdAt))
      ? agentSnapshot.createdAt : null,
    contextUsage,
    workspaceId: agentSnapshot?.workspaceId ?? null,
    background: typeof agentSnapshot?.background === "boolean" ? agentSnapshot.background : null,
    parentAgentId: typeof agentSnapshot?.labels?.["paseo.parent-agent-id"] === "string"
      ? agentSnapshot.labels["paseo.parent-agent-id"]
      : null,
    archived: agentSnapshot?.archivedAt !== undefined ? agentSnapshot.archivedAt !== null : null,
    capabilities: agentSnapshot && hasCapabilities ? capabilities : null,
    persistedSystemPrompt: {
      present: Boolean(persistedPrompt),
      length: persistedPrompt?.length ?? 0,
      sha256: persistedPrompt ? sha256(persistedPrompt) : null,
      roleName: roleName,
    },
    runtimeInfo,
  };

  // 贡献与本插件打开捕获
  const captured = context.tracker.read(agentId, {
    provider: agentSnapshot?.provider ?? null,
    workspaceId: agentSnapshot?.workspaceId ?? null,
  });
  const contextMatches = captured?.contextMatches ?? null;
  const capturedAt = captured?.capturedAt ?? null;
  const stale = capturedAt !== null && Date.now() - Date.parse(capturedAt) > STALE_MS;
  const contributionStatus: SessionInfo["contributions"]["status"] = !captured
    ? "unverified"
    : captured.contextMatches ? "captured" : "stale_context";

  // 配置声明（白名单投影）
  const defaultSystemPromptRaw = pickConfig(config, "defaultSystemPrompt");
  const defaultSystemPrompt = configRes.ok && typeof defaultSystemPromptRaw === "boolean"
    ? defaultSystemPromptRaw
    : configRes.ok ? false : null;
  const appendRaw = pickConfig(config, "appendSystemPrompt");
  const daemonAppend = typeof appendRaw === "string" ? appendRaw : "";
  const mcpRaw = pickConfig(config, "mcp");
  const toolsRaw = pickConfig(config, "tools");
  const pluginsRaw = pickConfig(config, "plugins");
  const skillsSelRaw = pickConfig(config, "skills");
  const envOverridesRaw = pickConfig(config, "envOverrides");
  const providersRaw = pickConfig(config, "providers");

  const toolGroups: Record<string, boolean> = {};
  if (toolsRaw && typeof toolsRaw === "object") {
    const groups = (toolsRaw as Record<string, unknown>).groups;
    if (groups && typeof groups === "object") {
      for (const [key, value] of Object.entries(groups as Record<string, unknown>)) {
        if (typeof value === "boolean") toolGroups[key] = value;
      }
    }
  }
  // 当前 daemon 把浏览器工具开关放在 daemon.browserTools；仅作配置声明，不证明会话已加载。
  const browserToolsRaw = pickConfig(config, "browserTools");
  if (browserToolsRaw && typeof browserToolsRaw === "object"
    && typeof (browserToolsRaw as Record<string, unknown>).enabled === "boolean"
    && !Object.hasOwn(toolGroups, "browser")) {
    toolGroups.browser = (browserToolsRaw as Record<string, unknown>).enabled as boolean;
  }
  const plugins = pluginsRaw && typeof pluginsRaw === "object" && !Array.isArray(pluginsRaw)
    ? Object.entries(pluginsRaw as Record<string, unknown>).flatMap(([id, entry]) => {
        if (!entry || typeof entry !== "object") return [];
        const p = entry as Record<string, unknown>;
        return [{
          id,
          enabled: typeof p.enabled === "boolean" ? p.enabled : null,
          required: p.required === true,
          source: typeof p.source === "string" ? p.source : null,
          path: typeof p.path === "string" ? p.path : null,
        }];
      })
    : [];
  const selectionRaw = skillsSelRaw && typeof skillsSelRaw === "object"
    ? (skillsSelRaw as Record<string, unknown>).selection
    : undefined;
  const selectionObj = selectionRaw && typeof selectionRaw === "object"
    ? selectionRaw as Record<string, unknown>
    : {};
  const skillsSelection = {
    mode: typeof selectionObj.mode === "string" ? selectionObj.mode : null,
    skills: Array.isArray(selectionObj.skills)
      ? selectionObj.skills.filter((value): value is string => typeof value === "string").slice(0, 64)
      : [],
  };
  const envOverrideKeys = envOverridesRaw && typeof envOverridesRaw === "object" && !Array.isArray(envOverridesRaw)
    ? Object.keys(envOverridesRaw as Record<string, unknown>).sort().slice(0, 64)
    : [];

  let providerPolicy: SessionInfo["daemon"]["providerToolPolicy"] = {
    provider: agentSnapshot?.provider ?? null,
    declared: false,
    enabled: null,
    disabledTools: null,
    note: configRes.ok
      ? "当前提供方未声明 paseoTools 工具策略；不推断工具可用性。"
      : "配置读取失败，暂时无法确认提供方工具策略。",
  };
  if (configRes.ok && providersRaw && typeof providersRaw === "object" && !Array.isArray(providersRaw) && agentSnapshot?.provider) {
    const policyEntry = (providersRaw as Record<string, unknown>)[agentSnapshot.provider];
    const policy = policyEntry && typeof policyEntry === "object"
      ? (policyEntry as Record<string, unknown>).paseoTools
      : undefined;
    if (policy && typeof policy === "object") {
      const p = policy as Record<string, unknown>;
      providerPolicy = {
        provider: agentSnapshot.provider,
        declared: true,
        enabled: typeof p.enabled === "boolean" ? p.enabled : null,
        disabledTools: Array.isArray(p.disabledTools)
          ? p.disabledTools.filter((item): item is string => typeof item === "string").slice(0, 64)
          : null,
        note: "来自 provider 配置的 paseoTools 策略；只作声明，provider 实际生效以会话为准。",
      };
    }
  }

  const openingCapabilities: SessionInfo["daemon"]["openingCapabilities"] = captured && captured.contextMatches
    ? {
        status: "captured",
        capturedAt: captured.capturedAt,
        provider: captured.provider,
        workspaceId: captured.workspaceId,
        tools: captured.capabilities?.tools ?? null,
        disabledTools: captured.capabilities?.disabledTools ?? null,
        appendSystemPrompt: captured.capabilities?.appendSystemPrompt ?? null,
        mcpServers: captured.capabilities?.mcpServers ?? null,
        note: "来自本次会话打开请求的能力声明；不证明 provider 已接收并加载全部内容。",
      }
    : {
        status: "unverified",
        capturedAt: captured?.capturedAt ?? null,
        provider: captured?.provider ?? null,
        workspaceId: captured?.workspaceId ?? null,
        tools: null,
        disabledTools: null,
        appendSystemPrompt: null,
        mcpServers: null,
        note: captured
          ? "上次打开记录与当前会话的提供方/工作区不一致，暂不使用。"
          : "尚未捕获本次会话打开能力（重载后需下一次打开）；不代表为空或未加载。",
      };

  const daemon: SessionInfo["daemon"] = {
    ok: configRes.ok,
    error: configRes.ok ? null : "config_read_failed",
    defaultSystemPrompt,
    appendSystemPrompt: summarizePrompt(daemonAppend),
    mcp: {
      enabled: mcpRaw && typeof mcpRaw === "object" && typeof (mcpRaw as Record<string, unknown>).enabled === "boolean"
        ? (mcpRaw as Record<string, unknown>).enabled as boolean : null,
      injectIntoAgents: mcpRaw && typeof mcpRaw === "object"
        && typeof (mcpRaw as Record<string, unknown>).injectIntoAgents === "boolean"
        ? (mcpRaw as Record<string, unknown>).injectIntoAgents as boolean : null,
      note: emptyMcpConfigNote(),
    },
    tools: {
      enabled: toolsRaw && typeof toolsRaw === "object" && typeof (toolsRaw as Record<string, unknown>).enabled === "boolean"
        ? (toolsRaw as Record<string, unknown>).enabled as boolean : null,
      groups: toolGroups,
    },
    providerToolPolicy: providerPolicy,
    openingCapabilities,
    pluginsEnabled: typeof pickConfig(config, "pluginsEnabled") === "boolean"
      ? pickConfig(config, "pluginsEnabled") as boolean : null,
    plugins,
    skillsSelection,
    envOverrideKeys,
    agentProfiles: configProfiles.map((p) => ({
      id: p.id, name: p.name, provider: p.provider, model: p.model, modeId: p.modeId,
      systemPromptLength: p.prompt === null ? null : p.prompt.length,
    })),
    note: "来自 paseo.config.get() 的配置投影；只列声明与长度，不含 env 值。官方默认提示词与私人追加独立，均只适用于该 daemon 的非内部交互式会话；当前公共 API 不证明已进入当前会话。",
  };

  // 技能声明（复用导入边界）与实时命令/技能
  let managedScan: { ok: boolean; error: string | null; skills: SkillEntry[] };
  let importedScan: { ok: boolean; error: string | null; skills: SkillEntry[] };
  if (!context.skills) {
    managedScan = { ok: true, error: null, skills: [] };
    importedScan = { ok: true, error: null, skills: [] };
  } else {
    const skills = context.skills;
    if (!skills.managedRoot) {
      managedScan = skills.enabled
        ? { ok: false, error: "skills_root_unreadable", skills: [] }
        : { ok: true, error: null, skills: [] };
    } else {
      try {
        managedScan = { ok: true, error: null, skills: listSkills(skills.managedRoot, { strict: true }) };
      } catch (error) {
        managedScan = { ok: false, error: safeConfigCode(error, "skills_root_unreadable"), skills: [] };
      }
    }
    if (!skills.importedRoot) {
      importedScan = { ok: true, error: null, skills: [] };
    } else {
      try {
        importedScan = { ok: true, error: null, skills: readImportedSkills(skills.importedRoot) };
      } catch (error) {
        importedScan = { ok: false, error: safeConfigCode(error, "import_root_unreadable"), skills: [] };
      }
    }
  }
  const disabled = new Set(context.skills?.disabled ?? []);
  const skillsDeclared: SessionInfo["skills"]["declared"] = {
    ok: managedScan.ok && importedScan.ok,
    error: managedScan.error ?? importedScan.error ?? null,
    configured: context.skills !== null,
    enabled: Boolean(context.skills?.enabled),
    managedRoot: context.skills?.managedRoot ?? "",
    importedRoot: context.skills?.importedRoot ?? "",
    disabled: [...disabled],
    managed: managedScan.skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      enabled: !disabled.has(skill.name),
    })),
    imported: importedScan.skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      enabled: !disabled.has(skill.name),
    })),
    managedError: managedScan.error,
    importedError: importedScan.error,
    note: context.skills
      ? "来自受信配置声明的可选技能目录；只表示目录声明与启停，不代表已注入当前会话。"
      : "本插件不单独维护技能清单（由提供方原生发现承担），仅显示提供方返回的实时技能命令。",
  };

  let skillsLive: SessionInfo["skills"]["live"];
  if (commandsRes.ok && commandsRes.value.error === null) {
    const commands = commandsRes.value.commands ?? [];
    const all = commands.map((command) => ({
      name: command.name,
      description: command.description,
      kind: typeof command.kind === "string" ? command.kind : null,
    }));
    const skillCommands = all.filter((command) => command.kind === "skill")
      .map((command) => ({ name: command.name, description: command.description }));
    skillsLive = {
      ok: true,
      error: null,
      total: skillCommands.length,
      skills: skillCommands,
      commands: all,
      note: "来自当前会话提供方返回的 skill 类命令；不证明技能正文已加载，也不推断来自插件索引。",
    };
  } else if (commandsRes.ok) {
    skillsLive = {
      ok: false, error: "provider_commands_error", total: 0, skills: [], commands: [],
      note: "提供方返回了命令读取错误，结果未确认。",
    };
  } else {
    skillsLive = {
      ok: false, error: "commands_read_failed", total: 0, skills: [], commands: [],
      note: "当前会话命令读取失败，结果未确认。",
    };
  }

  // MCP 声明 + 本插件注入捕获
  const settingsState = context.settings;
  const declared = !settingsState.configured
    ? {
        ok: true,
        error: null,
        servers: [],
        note: "未配置受信 agent-setup.json；本插件不声明 MCP 服务。",
      }
    : !settingsState.available
      ? {
          ok: false,
          error: settingsState.error ?? "settings_unavailable",
          servers: [],
          note: "尚未取得有效的已保存设置快照，暂无法确认本插件声明的 MCP 服务；不代表未配置。",
        }
      : {
          ok: true,
          error: settingsState.error,
          servers: context.mcpServers.map((server) => ({
            id: server.id,
            name: server.name,
            enabled: server.enabled,
            transport: server.transport,
            hasAuth: server.hasAuth,
            providers: server.providers,
            url: projectUrl(server.url),
          })),
          note: settingsState.error
            ? "来自受信 agent-setup.json 与上一有效已保存设置（最近一次读取或更新未生效，沿用上一有效快照）；只表示本插件声明，当前公共 API 不证明提供方已接受并加载。"
            : "来自受信 agent-setup.json 与已保存设置；只表示本插件声明，当前公共 API 不证明提供方已接受并加载。",
        };
  const mcp = {
    declared,
    captured: captured && captured.contextMatches
      ? {
          status: "captured" as const,
          servers: captured.mcpServers.map((item) => ({ ...item, providers: [...item.providers] })),
          total: captured.totalMcpServers,
          truncated: captured.totalMcpServers > captured.mcpServers.length,
          note: captured.capabilities?.mcpServers === false
            ? "本次打开明确不支持 MCP（capabilities.mcpServers=false），本插件未写入服务；不证明 provider 已接受并加载。"
            : "来自本插件本次打开实际写入的服务 ID、目标名与提供方归属；超过列表上限时保留实际总数，未列出的目标标为未确认；不证明 provider 已接受并加载。",
        }
      : {
          status: "unverified" as const,
          servers: [],
          total: null,
          truncated: false,
          note: captured
            ? "上次打开记录与当前会话的提供方/工作区不一致，暂不使用。"
            : "尚未在本次会话打开时捕获本插件 MCP 注入；不代表为空或未加载。",
        },
  };

  const contributions: SessionInfo["contributions"] = captured
    ? {
        status: contributionStatus,
        stale,
        capturedAt: captured.capturedAt,
        provider: captured.provider,
        workspaceId: captured.workspaceId,
        reason: captured.reason,
        purpose: captured.purpose,
        matched: captured.matched,
        contextMatches,
        appendSystemPrompt: captured.appendSystemPrompt,
        totalPrompt: captured.totalPrompt,
        mcpServers: captured.mcpServers.map((item) => ({ ...item, providers: [...item.providers] })),
        totalMcpServers: captured.totalMcpServers,
        tools: captured.tools,
        totalTools: captured.totalTools,
        truncated: captured.truncated,
        note: !captured.contextMatches
          ? "上次打开记录与当前会话的提供方/工作区不一致，不当作当前会话证据。"
          : stale
            ? "采集时间较早，仅供参考；重载插件后需下一次打开才重新捕获。"
            : "来自本插件本次会话打开时实际返回的增量；重载插件后需下一次打开才重新捕获。",
      }
    : {
        status: "unverified",
        stale: false,
        capturedAt: null,
        provider: null,
        workspaceId: null,
        reason: null,
        purpose: null,
        matched: null,
        contextMatches: null,
        appendSystemPrompt: [],
        totalPrompt: 0,
        mcpServers: [],
        totalMcpServers: 0,
        tools: [],
        totalTools: 0,
        truncated: false,
        note: "尚未捕获本插件在本次会话打开时的贡献（重载后需下一次打开）；不能据此推断为空或未加载。",
      };

  // Provider catalog 与 capabilities
  const providerId = agentSnapshot?.provider ?? "";
  let provider: SessionInfo["provider"];
  if (providersRes.ok) {
    const entry = providersRes.value.entries.find((item) => item.provider === providerId);
    provider = {
      ok: true,
      error: null,
      catalog: entry
        ? {
            found: true,
            provider: entry.provider,
            status: entry.status,
            enabled: entry.enabled,
            source: entry.source ?? null,
            label: entry.label ?? null,
            error: entry.error ? "provider_catalog_error" : null,
            modelsCount: entry.models?.length ?? 0,
            modes: (entry.modes ?? []).map((mode) => mode.id),
            defaultModeId: entry.defaultModeId ?? null,
            launchWrap: typeof entry.launchWrap === "boolean" ? entry.launchWrap : null,
          }
        : {
            found: false,
            provider: providerId,
            status: "unknown",
            enabled: false,
            source: null,
            label: null,
            error: null,
            modelsCount: 0,
            modes: [],
            defaultModeId: null,
            launchWrap: null,
          },
      capabilities: agentSnapshot && hasCapabilities
        ? { source: "agent_snapshot" as const, values: capabilities }
        : null,
      note: "目录来自 providers.snapshot({cwd})，只证明该目录状态，不证明当前会话已成功加载；能力来自当前会话快照。",
    };
  } else {
    provider = {
      ok: false,
      error: "providers_read_failed",
      catalog: null,
      capabilities: agentSnapshot && hasCapabilities ? { source: "agent_snapshot" as const, values: capabilities } : null,
      note: "提供方目录读取失败；能力若存在则仍来自当前会话快照。",
    };
  }

  return {
    generatedAt,
    agent,
    prompt,
    daemon,
    skills: { declared: skillsDeclared, live: skillsLive },
    mcp,
    contributions,
    provider,
  };
}
