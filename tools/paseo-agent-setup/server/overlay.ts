/**
 * 设置文档只覆盖可安全变更的字段，其余一律来自 daemon 受信配置 `agent-setup.json`。
 *
 * 受信字段——认证服务的 url/tokenEnv/tokenHeader/tokenPrefix、stdio 的 command/args、
 * 共享原文与技能根路径、桥接脚本——只从受信配置读。设置 schema 里根本没有这些键，
 * 因此即便有人绕过 UI 直接写设置文档，也无法扩大认证目的地、换用别的变量或读出别的宿主文件。
 */
import { ConfigError, checkedPublicUrl, serverName, type ServerSpec, type SetupConfig } from "./config";
import type { AgentSetupSettings } from "../shared/settings";
import type { SetupMetadata } from "../shared/metadata";

function dedupe(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export interface Resolved {
  config: SetupConfig;
  /** 实际生效的设置值（供设置页做首次表单值）。 */
  effective: AgentSetupSettings;
  /** 被忽略的客户端条目及原因；界面照实反馈，不当成已保存。 */
  ignored: { id: string; reason: string }[];
}

/**
 * MCP 的 provider 范围与共享提示词完全分开：新版界面只写开关，缺省绑定就是
 * 该服务在受信配置里的全部允许项，不再受共享 provider 选择影响。
 * 旧版逐服务 `providers` 仍按原许可与已登记名单取交集，保留旧停用结果。
 */
function trustedBinding(spec: ServerSpec, selected: string[], registered: string[]): string[] {
  return dedupe(selected).filter((id) => registered.includes(id) && spec.providers.includes(id));
}

export function resolveSettings(base: SetupConfig, values: AgentSetupSettings): Resolved {
  // 共享 provider 名单只影响共享提示词/技能索引；只能取自受信名单。
  const providers = dedupe(values.providers ?? base.providers).filter((id) => base.providers.includes(id));
  const registered = dedupe(base.providers);

  if (values.sharedEnabled === true && !base.shared.checkout) throw new ConfigError("shared_not_configured");

  const chosenMap = new Map((values.servers ?? []).map((entry) => [entry.id, entry]));
  // 旧总开关 false 是旧版全量设置的停机信号：它必须压过同一次保存里的逐项 enabled:true，
  // 否则打开新 UI 会把旧版已关掉的服务整体复活。新 UI 保存时省略 mcpEnabled，
  // 以逐项 bool 为准；初次安装的 host 级 mcp.enabled=false 仍作为逐项默认值。
  const masterOff = values.mcpEnabled === false;
  const defaultOn = values.mcpEnabled ?? base.mcp.enabled;

  // 元数据里的有效值始终带具体 provider 列表，供设置页只读展示注入范围。
  const trustedEffective: { id: string; enabled: boolean; providers: string[] }[] = [];
  const servers: ServerSpec[] = base.mcp.servers.map((spec) => {
    const override = chosenMap.get(spec.id);
    // 新版不写 providers：采用该服务在受信配置里的全部允许项（∩ 已登记名单）。
    const bound = override?.providers === undefined
      ? spec.providers.filter((id) => registered.includes(id))
      : trustedBinding(spec, override.providers, registered);
    // 空绑定意味着不再挂载，不是「回退到原绑定」。
    const enabled = !masterOff && (override?.enabled ?? (defaultOn && spec.enabled)) && bound.length > 0;
    trustedEffective.push({ id: spec.id, enabled, providers: bound });
    return { ...spec, enabled, providers: bound };
  });

  // 界面可以启停已登记服务，但不能把认证请求交给一个未登记的桥接入口。
  const wantsBridge = servers.some((spec) => spec.enabled && spec.transport === "bridge-http");
  if (wantsBridge && !base.mcp.bridgeEntry) throw new ConfigError("bridge_entry_missing");

  // MCP 名会把 `-` 归一为 `_`：`foo-bar` 与 `foo_bar` 在两端是同一个名字。
  // 受信服务优先；客户端新增项占用同名就忽略，绝不覆盖已存在服务。
  const names = new Set(servers.map((spec) => serverName(spec.id)));
  const ids = new Set(servers.map((spec) => spec.id));
  const ignored: { id: string; reason: string }[] = [];
  const publicServers: { id: string; enabled: boolean; providers: string[]; url: string }[] = [];
  for (const entry of values.publicServers ?? []) {
    if (ids.has(entry.id)) {
      ignored.push({ id: entry.id, reason: "id_conflicts_with_trusted_server" });
      continue;
    }
    const name = serverName(entry.id);
    if (names.has(name)) {
      ignored.push({ id: entry.id, reason: "server_name_conflicts:" + name });
      continue;
    }
    // 新版无认证服务默认挂到全部已登记 provider；旧版显式绑定按原意取交集。
    const bound = entry.providers === undefined
      ? [...registered]
      : dedupe(entry.providers).filter((id) => registered.includes(id));
    if (bound.length === 0) {
      ignored.push({ id: entry.id, reason: "no_provider_selected" });
      continue;
    }
    names.add(name);
    ids.add(entry.id);
    const enabled = !masterOff && entry.enabled;
    publicServers.push({ ...entry, enabled, providers: bound });
    servers.push({
      id: entry.id,
      enabled,
      providers: bound,
      transport: "http",
      url: checkedPublicUrl(entry.url),
      args: [],
      tokenHeader: "Authorization",
      tokenPrefix: "",
    });
  }

  const config: SetupConfig = {
    version: 1,
    providers,
    shared: {
      ...base.shared,
      enabled: values.sharedEnabled ?? base.shared.enabled,
      includeSkillIndex: values.includeSkillIndex ?? base.shared.includeSkillIndex,
    },
    // 任一服务启用即允许注入；旧总开关 false 下没有显式打开的项时保持全关。
    mcp: { ...base.mcp, enabled: servers.some((spec) => spec.enabled), servers },
  };
  const effective: AgentSetupSettings = {
    providers,
    sharedEnabled: config.shared.enabled,
    includeSkillIndex: config.shared.includeSkillIndex,
    mcpEnabled: config.mcp.enabled,
    servers: trustedEffective,
    publicServers,
  };
  return { config, effective, ignored };
}

/** 兼容旧调用点：只要合并结果。 */
export function overlaySettings(base: SetupConfig, values: AgentSetupSettings): SetupConfig {
  return resolveSettings(base, values).config;
}

/** 未保存设置时的有效值：与 `agent-setup.json` 自身取值一致。 */
export function effectiveSettings(base: SetupConfig, values: AgentSetupSettings = {}): AgentSetupSettings {
  return resolveSettings(base, values).effective;
}

/** 供 RPC 输出的公开元数据：受信配置里的固定路径、服务目标与变量名，不含任何认证值。 */
export function setupMetadata(base: SetupConfig, values: AgentSetupSettings = {}): SetupMetadata {
  const resolved = resolveSettings(base, values);
  return {
    providers: [...base.providers],
    effectiveProviders: [...resolved.config.providers],
    settings: {
      providers: [...(resolved.effective.providers ?? [])],
      sharedEnabled: resolved.effective.sharedEnabled ?? false,
      includeSkillIndex: resolved.effective.includeSkillIndex ?? false,
      mcpEnabled: resolved.effective.mcpEnabled ?? false,
      servers: (resolved.effective.servers ?? []).map((entry) => ({
        id: entry.id, enabled: entry.enabled, providers: entry.providers ?? [],
      })),
      publicServers: (resolved.effective.publicServers ?? []).map((entry) => ({
        id: entry.id, enabled: entry.enabled, providers: entry.providers ?? [], url: entry.url,
      })),
    },
    ignored: resolved.ignored,
    shared: {
      enabled: resolved.config.shared.enabled,
      includeSkillIndex: resolved.config.shared.includeSkillIndex,
      includeBackground: base.shared.includeBackground,
      checkout: base.shared.checkout,
      skillsRoot: base.shared.skillsRoot,
      configured: base.shared.checkout !== "",
    },
    mcp: {
      enabled: resolved.config.mcp.enabled,
      bridgeConfigured: base.mcp.bridgeEntry !== "",
      servers: base.mcp.servers.map((spec) => ({
        id: spec.id,
        name: serverName(spec.id),
        transport: spec.transport,
        auth: spec.tokenEnv && spec.url
          ? { tokenEnv: spec.tokenEnv, header: spec.tokenHeader, prefix: spec.tokenPrefix, url: spec.url }
          : null,
        url: spec.url ?? null,
        command: spec.command ?? null,
        /** 该服务原本许可的 provider；界面的绑定选择不能超出它。 */
        allowedProviders: [...spec.providers],
        editable: { enabled: true, providers: true, target: false },
      })),
    },
  };
}
