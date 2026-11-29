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
import { lstatSync } from "node:fs";
import { readStartup, listSkills } from "./shared";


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

  // 旧版只有一对开关：索引跟随共享启动且尊重受信 includeSkillIndex。保存过
  // `skillsEnabled` 后两项独立；共享可单开、索引可单开，互不读取对方内容。
  const startupEnabled = values.sharedEnabled ?? base.shared.enabled;
  const indexEnabled = values.skillsEnabled !== undefined
    ? values.skillsEnabled
    : startupEnabled && (values.includeSkillIndex ?? base.shared.includeSkillIndex);
  if (indexEnabled && !base.shared.skillsRoot) throw new ConfigError("skills_not_configured");
  // 省略字段表示「不改动」；显式空白才恢复受信启动件，避免旧客户端保存时清掉自定义。
  // 只按空白判定默认，正文本身不 trim，保留用户写的首尾换行和缩进。
  const custom = values.sharedPrompt;
  if (custom !== undefined && Buffer.byteLength(custom, "utf8") > base.shared.maxStartupBytes) {
    throw new ConfigError("shared_prompt_too_large");
  }
  const config: SetupConfig = {
    version: 1,
    providers,
    shared: {
      ...base.shared,
      enabled: startupEnabled,
      includeSkillIndex: indexEnabled,
      // 空白恢复默认：不把默认大段原文固化成设置覆盖。
      customStartup: custom === undefined
        ? base.shared.customStartup
        : (custom.trim() === "" ? null : custom),
      disabledSkills: dedupe(values.disabledSkills ?? []),
    },
    // 任一服务启用即允许注入；旧总开关 false 下没有显式打开的项时保持全关。
    mcp: { ...base.mcp, enabled: servers.some((spec) => spec.enabled), servers },
  };
  const effective: AgentSetupSettings = {
    providers,
    sharedEnabled: config.shared.enabled,
    skillsEnabled: config.shared.includeSkillIndex,
    includeSkillIndex: config.shared.includeSkillIndex,
    sharedPrompt: config.shared.customStartup ?? undefined,
    disabledSkills: [...config.shared.disabledSkills],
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

/**
 * 元数据是同步 RPC：已导入根还没建视为空；存在但读不了时返回错误码，
 * 界面如实显示，不能把已有技能静默当成「没有」。
 */
function importedView(importedRoot: string) {
  if (importedRoot === "") return { imported: [], importedError: null as string | null };
  try {
    const info = lstatSync(importedRoot);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      return { imported: [], importedError: "import_root_invalid" };
    }
  } catch (error) {
    // 尚未导入时目录不存在，是正常的空列表；其它错误如实上报。
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { imported: [], importedError: null as string | null };
    }
    return { imported: [], importedError: "import_root_unreadable" };
  }
  try {
    return {
      imported: listSkills(importedRoot, { strict: true, rejectSymlinks: true }).map((skill) => ({
        name: skill.name, path: skill.skillMd, description: skill.description,
      })),
      importedError: null as string | null,
    };
  } catch (error) {
    return {
      imported: [],
      importedError: error instanceof ConfigError ? error.code : "import_root_unreadable",
    };
  }
}

/**
 * 设置页要展示的启动正文：自定义优先，否则读受信启动件。只为已配置的宿主返回
 * 文本；读取失败给错误码，不回半段，也不涉及 GLOBAL 或其它 prompt。
 */
function startupView(config: SetupConfig): SetupMetadata["shared"]["startup"] {
  let defaultText = "";
  let error: string | null = null;
  if (config.shared.startupArtifact !== "") {
    try {
      defaultText = readStartup(config.shared);
    } catch (failure) {
      error = failure instanceof ConfigError ? failure.code : "startup_unreadable";
    }
  }
  if (config.shared.customStartup) {
    return { source: "custom", text: config.shared.customStartup, defaultText, error };
  }
  return { source: "artifact", text: defaultText, defaultText, error };
}

/** 供 RPC 输出的公开元数据：受信配置里的固定路径、服务目标与变量名，不含任何认证值。 */
export function setupMetadata(base: SetupConfig, values: AgentSetupSettings = {}): SetupMetadata {
  const resolved = resolveSettings(base, values);
  const imported = importedView(base.shared.importedSkillsRoot);
  let managed: SetupMetadata["shared"]["managed"] = [];
  let managedError: string | null = null;
  if (base.shared.skillsRoot) {
    try {
      managed = listSkills(base.shared.skillsRoot, { strict: true }).map(({ name, description }) => ({ name, description }));
    } catch {
      managedError = "skills_root_unreadable";
    }
  }
  return {
    providers: [...base.providers],
    effectiveProviders: [...resolved.config.providers],
    settings: {
      providers: [...(resolved.effective.providers ?? [])],
      sharedEnabled: resolved.effective.sharedEnabled ?? false,
      skillsEnabled: resolved.effective.skillsEnabled ?? false,
      includeSkillIndex: resolved.effective.includeSkillIndex ?? false,
      mcpEnabled: resolved.effective.mcpEnabled ?? false,
      servers: (resolved.effective.servers ?? []).map((entry) => ({
        id: entry.id, enabled: entry.enabled, providers: entry.providers ?? [],
      })),
      publicServers: (resolved.effective.publicServers ?? []).map((entry) => ({
        id: entry.id, enabled: entry.enabled, providers: entry.providers ?? [], url: entry.url,
      })),
      disabledSkills: [...(resolved.effective.disabledSkills ?? [])],
      ...(resolved.effective.sharedPrompt === undefined ? {} : { sharedPrompt: resolved.effective.sharedPrompt }),
    },
    ignored: resolved.ignored,
    shared: {
      enabled: resolved.config.shared.enabled,
      includeSkillIndex: resolved.config.shared.includeSkillIndex,
      includeBackground: base.shared.includeBackground,
      checkout: base.shared.checkout,
      skillsRoot: base.shared.skillsRoot,
      configured: base.shared.checkout !== "",
      startupArtifact: base.shared.startupArtifact,
      maxStartupBytes: base.shared.maxStartupBytes,
      startup: startupView(resolved.config),
      importedRoot: base.shared.importedSkillsRoot,
      managed,
      managedError,
      importedError: imported.importedError,
      imported: imported.imported.map((skill) => ({
        ...skill,
        enabled: !resolved.config.shared.disabledSkills.includes(skill.name),
      })),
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
