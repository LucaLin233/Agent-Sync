import type { PluginServerContext } from "@getpaseo/plugin/server";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG_PATH_ENV, ConfigError, loadConfig, type SetupConfig } from "./server/config";
import { applySetup } from "./server/context";
import { registerDispatch } from "./server/dispatch";
import { createBridgeSockets } from "./server/socket";
import { resolveSettings, setupMetadata } from "./server/overlay";
import { importSkill, removeSkill } from "./server/skills";
import { importSkillRpc, removeSkillRpc } from "./shared/import";
import { emptyMetadata, setupMetadataRpc } from "./shared/metadata";
import { agentSetupSettings, type AgentSetupSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const override = process.env[CONFIG_PATH_ENV];
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const path = override || join(home, "agent-setup.json");

  // 设置页总是注册，但只有受信配置存在时才装配会话；没有配置时 launch 行为与旧版相同。
  const settings = server.registerSettings(agentSetupSettings);
  const configured = Boolean(override) || existsSync(path);
  if (!configured) {
    server.handle(setupMetadataRpc, () => emptyMetadata());
    return () => {};
  }

  const loaded = loadConfig(path);
  // 导入技能固定放在 Paseo home 下的本插件专用目录，独立于插件源目录、设置文档
  // 和受管检出；不嵌套进任何可能由 Paseo 管理的插件目录。
  const importedSkillsRoot = join(home, "paseo-agent-setup", "skills");
  const base: SetupConfig = {
    ...loaded,
    shared: { ...loaded.shared, importedSkillsRoot },
  };
  const importedRoot = importedSkillsRoot;
  const managedRoot = base.shared.skillsRoot;
  // 受信配置决定桥接脚本与所有认证目标；设置文档改不了它，所以桥接器只建一次。
  const bridges = createBridgeSockets(base.mcp.bridgeEntry);

  // 有机会话使用的合并结果。设置保存后由订阅就地替换；已打开的会话保持原指令。
  let config: SetupConfig = resolveSettings(base, {}).config;
  // 保存过的设置值；元数据用它给出当前生效值与首次表单值。
  let stored: AgentSetupSettings = {};
  // 最近一次成功合并采用的 revision；初读迟到或非法更新都不能覆写已有效快照。
  let appliedRevision: string | null = null;
  let diagnostic: string | null = null;
  const report = (code: string) => {
    diagnostic = code;
    console.error("paseo-agent-setup: " + code);
  };
  const adoptState = (state: Awaited<ReturnType<typeof settings.read>>) => {
    if (state.status === "invalid") {
      report("settings_invalid");
      return;
    }
    if (state.status !== "ready") return;
    if (appliedRevision !== null && state.revision === appliedRevision) {
      diagnostic = null;
      return;
    }
    try {
      // 先完成合并，再一次性采用 values/config/revision；非法组合保留上一有效快照。
      const next = resolveSettings(base, state.values);
      stored = state.values;
      config = next.config;
      appliedRevision = state.revision;
      diagnostic = null;
    } catch {
      report("settings_rejected");
    }
  };
  server.handle(setupMetadataRpc, async ({ reload }) => {
    await initialized;
    if (reload) await readSettings();
    const meta = setupMetadata(base, stored);
    return {
      ...meta, settingsError: diagnostic,
      settingsAvailable: appliedRevision !== null, settingsRevision: appliedRevision,
    };
  });
  // 导入只接收公开链接，导入根由 daemon 固定；删除只接受已导入目录名。
  server.handle(importSkillRpc, ({ url }) => importSkill({ managedRoot, importedRoot, url }));
  server.handle(removeSkillRpc, ({ name }) => removeSkill({ managedRoot, importedRoot, name }));
  // 首次读取或手动重载期间，迟到的读回不能覆盖较新的订阅。
  let updates = 0;
  const unsubscribe = settings.subscribe((state) => {
    updates += 1;
    adoptState(state);
  });
  async function readSettings() {
    const before = updates;
    try {
      const state = await settings.read();
      if (before === updates) adoptState(state);
    } catch {
      if (before === updates) report("settings_read_failed");
    }
  }
  const initialized = readSettings();

  // 本请求是否本应由插件装配：受信配置的 base 开关可能为 false 而保存设置开启，
  // 甚至受信 MCP 列表为空也可保存公开 MCP，所以只按受信配置可证明「永不装配」的边界排除：
  // 历史、受信名单外、后台且不允许后台索引。
  const expectsManaged = (request: { purpose?: string; provider: string; background?: boolean }) => {
    if (request.purpose === "history") return false;
    if (!base.providers.includes(request.provider)) return false;
    if (request.background && !base.shared.includeBackground) return false;
    return true;
  };
  // 未命中受管范围的请求不等待初始化；首次装配前等待初读完成，无有效快照时明确失败。
  const remove = server.addHook("agent.open.before", async ({ request }) => {
    if (!expectsManaged(request)) return;
    await initialized;
    if (appliedRevision === null) throw new ConfigError("settings_unavailable");
    return applySetup(config, request, bridges.open);
  });
  const removeDispatch = base.shared.checkout
    ? registerDispatch(server, base.shared.checkout, base.providers)
    : undefined;
  return () => {
    unsubscribe();
    removeDispatch?.();
    remove();
    bridges.close();
  };
}
