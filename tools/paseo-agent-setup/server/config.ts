/**
 * Non-secret setup config, normally at PASEO_HOME/agent-setup.json.
 * PASEO_AGENT_SETUP_CONFIG can select an alternate location.
 */
import { readFileSync } from "node:fs";

export const CONFIG_PATH_ENV = "PASEO_AGENT_SETUP_CONFIG";
/** MCP 名只含 [A-Za-z0-9_-]：Codex 与 Claude 都接受，且跨端稳定。 */
export const SERVER_NAME_PREFIX = "mcp_env_";

/** Codex 与 Claude 的 MCP 名都只接受 [A-Za-z0-9_-]；id 已由 SAFE_ID 限定。 */
export function serverName(id: string): string {
  return SERVER_NAME_PREFIX + id.replace(/-/g, "_");
}

export type Transport = "http" | "stdio" | "bridge-http";

export interface ServerSpec {
  id: string;
  enabled: boolean;
  providers: string[];
  transport: Transport;
  url?: string;
  command?: string;
  args: string[];
  tokenEnv?: string;
  tokenHeader: string;
  tokenPrefix: string;
}

export interface SharedConfig {
  enabled: boolean;
  checkout: string;
  startupArtifact: string;
  startupSha256: string | null;
  maxStartupBytes: number;
  skillsRoot: string;
  /** 追加到启动件后的技能索引；关闭后只注入启动件原文。 */
  includeSkillIndex: boolean;
  includeBackground: boolean;
  /** 设置页自定义的启动段；null 表示回读 startupArtifact。 */
  customStartup: string | null;
  /** Paseo home 下本插件专用的导入技能根；由入口注入，不来自受信配置。 */
  importedSkillsRoot: string;
  /** 导入技能的停用名单；未列出的默认启用。 */
  disabledSkills: string[];
}

export interface McpConfig {
  enabled: boolean;
  bridgeEntry: string;
  servers: ServerSpec[];
}

export interface SetupConfig {
  version: 1;
  providers: string[];
  shared: SharedConfig;
  mcp: McpConfig;
}

export class ConfigError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "ConfigError";
    this.code = code;
  }
}

const SAFE_ID = /^[a-z0-9][a-z0-9_-]*$/;
const TOKEN_ENV = /^[A-Z][A-Z0-9_]*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const TRANSPORTS: Transport[] = ["http", "stdio", "bridge-http"];

function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

/** 明文 http 只允许回环：认证头不能被同网段嗅探。 */
function checkedUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("url_invalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ConfigError("url_scheme");
  if (url.username || url.password) throw new ConfigError("url_has_userinfo");
  if (url.protocol === "http:" && !isLoopback(url.hostname)) throw new ConfigError("http_not_loopback");
  return url.toString();
}

function absolutePath(value: unknown, code: string): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.split("/").includes("..")) {
    throw new ConfigError(code);
  }
  return value;
}

function bool(value: unknown, code: string): boolean {
  if (typeof value !== "boolean") throw new ConfigError(code);
  return value;
}

function object(value: unknown, code: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new ConfigError(code);
  return value as Record<string, unknown>;
}

function providerIds(value: unknown, code: string): string[] {
  if (!Array.isArray(value)) throw new ConfigError(code);
  for (const item of value) {
    if (typeof item !== "string" || !SAFE_ID.test(item)) throw new ConfigError(code);
  }
  if (new Set(value).size !== value.length) throw new ConfigError("providers_duplicate");
  return value as string[];
}

function strings(value: unknown, code: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw new ConfigError(code);
  return value as string[];
}

function parseShared(raw: unknown, providers: string[]): SharedConfig {
  const doc = object(raw, "shared_invalid");
  const enabled = bool(doc.enabled ?? true, "shared_enabled_invalid");
  // 关闭时不要求任何共享路径：MCP 可以单独启用。
  // 但如果关闭的同时给出了合法 checkout 与 startupArtifact，就保留这些受信路径参数，
  // 让设置页之后能从关闭切到开启，而不必再改配置文件。
  if (!enabled && doc.checkout === undefined && doc.startupArtifact === undefined) {
    return {
      enabled: false,
      checkout: "",
      startupArtifact: "",
      startupSha256: null,
      maxStartupBytes: 65536,
      skillsRoot: "",
      includeSkillIndex: false,
      includeBackground: false,
      customStartup: null,
      importedSkillsRoot: "",
      disabledSkills: [],
    };
  }
  const checkout = absolutePath(doc.checkout, "checkout_invalid");
  const maxStartupBytes = doc.maxStartupBytes ?? 65536;
  if (typeof maxStartupBytes !== "number" || !Number.isInteger(maxStartupBytes)
      || maxStartupBytes < 1024 || maxStartupBytes > 1048576) {
    throw new ConfigError("max_startup_bytes_invalid");
  }
  const sha = doc.startupSha256 ?? null;
  if (sha !== null && (typeof sha !== "string" || !SHA256.test(sha))) throw new ConfigError("startup_sha_invalid");
  const shared: SharedConfig = {
    enabled,
    checkout,
    startupArtifact: absolutePath(doc.startupArtifact, "startup_artifact_invalid"),
    startupSha256: sha,
    maxStartupBytes,
    skillsRoot: absolutePath(doc.skillsRoot ?? checkout + "/skills", "skills_root_invalid"),
    includeSkillIndex: bool(doc.includeSkillIndex ?? true, "include_skill_index_invalid"),
    includeBackground: bool(doc.includeBackground ?? false, "include_background_invalid"),
    customStartup: null,
    importedSkillsRoot: "",
    disabledSkills: [],
  };
  if (shared.enabled && providers.length === 0) throw new ConfigError("providers_empty_for_shared");
  return shared;
}

function parseServers(raw: unknown, providers: string[]): ServerSpec[] {
  const servers = object(raw, "servers_invalid");
  const specs: ServerSpec[] = [];
  const scopes = new Map<string, string[]>();
  for (const [id, value] of Object.entries(servers)) {
    if (!SAFE_ID.test(id)) throw new ConfigError("server_id_invalid");
    const doc = object(value, "server_invalid");
    const transport = doc.transport;
    if (typeof transport !== "string" || !TRANSPORTS.includes(transport as Transport)) {
      throw new ConfigError("transport_invalid");
    }
    const bound = providerIds(doc.providers ?? providers, "server_providers_invalid");
    if (bound.length === 0) throw new ConfigError("server_providers_empty");
    // 只能绑定顶层已列出的 provider，避免任意服务被随手挂到别的 agent 上。
    for (const provider of bound) {
      if (!providers.includes(provider)) throw new ConfigError("server_provider_not_allowed");
    }
    const tokenEnv = doc.tokenEnv;
    if (tokenEnv !== undefined && (typeof tokenEnv !== "string" || !TOKEN_ENV.test(tokenEnv))) {
      throw new ConfigError("token_env_invalid");
    }
    if (tokenEnv !== undefined && transport !== "bridge-http") throw new ConfigError("token_requires_bridge");
    if (transport === "bridge-http" && tokenEnv === undefined) throw new ConfigError("bridge_requires_token_env");
    const tokenHeader = doc.tokenHeader ?? "Authorization";
    const tokenPrefix = doc.tokenPrefix ?? "Bearer ";
    if (typeof tokenHeader !== "string" || !/^[A-Za-z0-9-]+$/.test(tokenHeader)) {
      throw new ConfigError("token_header_invalid");
    }
    if (typeof tokenPrefix !== "string" || /[^\x20-\x7e]/.test(tokenPrefix)) {
      throw new ConfigError("token_prefix_invalid");
    }
    const name = serverName(id);
    const overlap = bound.filter((provider) =>
      (scopes.get(provider) ?? []).some((existing) => serverName(existing) === name));
    if (overlap.length > 0) throw new ConfigError("server_scope_conflict");
    for (const provider of bound) {
      scopes.set(provider, [...(scopes.get(provider) ?? []), id]);
    }
    const spec: ServerSpec = {
      id,
      enabled: bool(doc.enabled ?? false, "enabled_invalid"),
      providers: bound,
      transport: transport as Transport,
      args: strings(doc.args ?? [], "args_invalid"),
      tokenHeader,
      tokenPrefix,
      ...(tokenEnv === undefined ? {} : { tokenEnv }),
    };
    if (transport === "http" || transport === "bridge-http") {
      if (typeof doc.url !== "string") throw new ConfigError("url_missing");
      spec.url = checkedUrl(doc.url);
    } else {
      if (typeof doc.command !== "string" || !doc.command.startsWith("/")) throw new ConfigError("command_invalid");
      if (doc.url !== undefined) throw new ConfigError("url_unexpected");
      spec.command = doc.command;
    }
    specs.push(spec);
  }
  return specs;
}

export function parseConfig(raw: unknown): SetupConfig {
  const doc = object(raw, "config_not_object");
  if (doc.version !== 1) throw new ConfigError("config_version");
  const providers = providerIds(doc.providers ?? [], "providers_invalid");
  const shared = parseShared(doc.shared ?? { enabled: false }, providers);
  const mcpDoc = object(doc.mcp ?? { enabled: false }, "mcp_invalid");
  const mcpEnabled = bool(mcpDoc.enabled ?? false, "mcp_enabled_invalid");
  const servers = parseServers(mcpDoc.servers ?? {}, providers);
  // 桥接脚本是受信元数据：即使当前没有启用 bridge-http 服务也保留已配置的值，
  // 否则界面之后启用一个已登记的认证服务时就没有可用的入口。缺失时仍按原规则报错。
  const needsBridge = mcpEnabled && servers.some((spec) => spec.enabled && spec.transport === "bridge-http");
  const bridgeEntry = mcpDoc.bridgeEntry === undefined
    ? (needsBridge ? absolutePath(undefined, "bridge_entry_invalid") : "")
    : absolutePath(mcpDoc.bridgeEntry, "bridge_entry_invalid");
  return {
    version: 1,
    providers,
    shared,
    mcp: { enabled: mcpEnabled, bridgeEntry, servers },
  };
}

export function loadConfig(path: string): SetupConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new ConfigError("config_unreadable");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError("config_not_json");
  }
  return parseConfig(raw);
}

/**
 * 客户端可新增的普通服务地址：只允许 HTTPS、无 userinfo。认证服务不经过这里，
 * 它的 scheme/host/port/path/query/header/prefix 只能来自 daemon 受信配置。
 */
export function checkedPublicUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("public_url_invalid");
  }
  if (url.protocol !== "https:") throw new ConfigError("public_url_requires_https");
  // userinfo、query、fragment 都不允许：这个路径只承载一个稳定的无认证端点。
  if (url.username || url.password) throw new ConfigError("public_url_has_userinfo");
  if (url.search) throw new ConfigError("public_url_has_query");
  if (url.hash) throw new ConfigError("public_url_has_fragment");
  return url.toString();
}
