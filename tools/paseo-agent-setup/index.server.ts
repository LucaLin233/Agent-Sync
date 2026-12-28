import type { PluginServerContext } from "@getpaseo/plugin/server";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG_PATH_ENV, ConfigError, loadConfigWithCheckout, serverName, type SetupConfig } from "./server/config";
import { applySetupDetailed } from "./server/context";
import { createBridgeSockets } from "./server/socket";
import { resolveSettings, setupMetadata } from "./server/overlay";
import { registerRoleGuard } from "./server/role-guard";
import { collectSessionInfo, createContributionTracker, snapshotRequestForCapture, snapshotResultForCapture } from "./server/session-info";
import { emptyMetadata, setupMetadataRpc } from "./shared/metadata";
import { sessionInfoRpc } from "./shared/session-info";
import { dispatchShortcutRpc } from "./shared/dispatch-shortcut";
import { collectDispatchShortcut } from "./server/dispatch-shortcut";
import { agentSetupSettings, type AgentSetupSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const override = process.env[CONFIG_PATH_ENV];
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const path = override || join(home, "agent-setup.json");

  // 设置页总是注册，但只有受信配置存在时才装配会话；没有配置时 launch 行为与旧版相同。
  const settings = server.registerSettings(agentSetupSettings);
  const configured = Boolean(override) || existsSync(path);
  const tracker = createContributionTracker();
  if (!configured) {
    server.handle(setupMetadataRpc, () => emptyMetadata());
    server.handle(sessionInfoRpc, ({ agentId }, { paseo }) => collectSessionInfo(paseo, agentId, {
      checkout: "", deployedRoleHistory: {}, skills: null, mcpServers: [], tracker,
      settings: { configured: false, available: false, error: null },
    }));
    server.handle(dispatchShortcutRpc, ({ workspaceId }, { paseo }) =>
      collectDispatchShortcut(paseo, workspaceId, ""));
    const removeHook = server.addHook("agent.open.before", async ({ request }) => {
      const before = snapshotRequestForCapture(request);
      tracker.capture(request, before, before, false);
      return request;
    });
    return () => { removeHook(); };
  }

  const { config: base, checkout, deployedRoleHistory } = loadConfigWithCheckout(path);
  // 受信配置决定桥接脚本与所有认证目标；设置文档改不了它，所以桥接器只建一次。
  const bridges = createBridgeSockets(base.mcp.bridgeEntry);

  // 有机会话使用的合并结果。设置保存后由订阅就地替换；不中断正在运行的会话，
  // 新设置在下一次交互式打开会话时装配（旧会话重开也可能采用、切换提供方后按目标 provider 重开；
  // 历史打开 purpose=history 不注入）。
  let config: SetupConfig = resolveSettings(base, {}).config;
  // 保存过的设置值；元数据用它给出当前生效值与首次表单值。
  let stored: AgentSetupSettings = {};
  // 最近一次成功合并采用的 revision；初读迟到或非法更新都不能覆写已有效快照。
  let appliedRevision: string | null = null;
  let diagnostic: string | null = null;
  const guardSettings = () => {
    const guard = stored.roleGuard;
    const providers = guard?.providers ?? base.requireWorkspaceProfile ?? [];
    return {
      enabled: guard?.enabled ?? !!providers.length,
      diagnostics: guard?.diagnostics ?? false,
      providers: base.providers.filter((id) => providers.includes(id)),
    };
  };
  let guard: ReturnType<typeof registerRoleGuard> | undefined;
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
      if (JSON.stringify(stored.roleGuard) !== JSON.stringify(state.values.roleGuard)) guard?.clearReports();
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
    if (checkout) meta.settings.roleGuard = guardSettings();
    return {
      ...meta, configured: true, settingsError: diagnostic,
      settingsAvailable: appliedRevision !== null, settingsRevision: appliedRevision,
    };
  });
  server.handle(sessionInfoRpc, async ({ agentId }, { paseo }) => {
    await initialized;
    const effective = config;
    const info = await collectSessionInfo(paseo, agentId, {
      checkout,
      deployedRoleHistory,
      skills: null,
      mcpServers: effective.mcp.servers.map((spec) => ({
        id: spec.id,
        name: serverName(spec.id),
        enabled: spec.enabled,
        transport: spec.transport,
        hasAuth: Boolean(spec.tokenEnv),
        providers: [...spec.providers],
        url: spec.url ?? null,
      })),
      tracker,
      settings: {
        configured: true,
        available: appliedRevision !== null,
        error: diagnostic,
      },
    });
    const roleCheck = guard?.read(agentId, info);
    return roleCheck ? { ...info, roleCheck } : info;
  });
  server.handle(dispatchShortcutRpc, ({ workspaceId }, { paseo }) =>
    collectDispatchShortcut(paseo, workspaceId, checkout));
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
  // 历史会话与受信名单外；后台隐藏会话与前台新建同为 interactive，正常参与装配。
  const expectsManaged = (request: { purpose?: string; provider: string }) => {
    if (request.purpose === "history") return false;
    if (!base.providers.includes(request.provider)) return false;
    return true;
  };
  // 带创建标记的请求先核对角色；首次装配前等待初读完成，无有效快照时明确失败。
  const remove = server.addHook("agent.open.before", async ({ request }, context) => {
    if (guard) await guard.verifyOpen(request, context?.paseo);
    const before = snapshotRequestForCapture(request);
    if (!expectsManaged(request)) {
      tracker.capture(request, before, before, false);
      return request;
    }
    // 打开请求明确不支持 MCP 时不等待设置、不创建桥、不贡献 MCP，原请求与能力捕获保持不变。
    if (request.capabilities?.mcpServers === false) {
      tracker.capture(request, before, { ...before, mcpApplied: [] }, true);
      return request;
    }
    await initialized;
    if (appliedRevision === null) throw new ConfigError("settings_unavailable");
    const applied = await applySetupDetailed(config, request, bridges.open);
    const after = applied.request
      ? snapshotResultForCapture(applied.request, applied.mcp)
      : { ...before, mcpApplied: applied.mcp };
    tracker.capture(request, before, after, true);
    return applied.request;
  });
  if (checkout) {
    guard = registerRoleGuard(server, checkout, initialized, guardSettings);
  }
  return () => {
    guard?.close();
    unsubscribe();
    remove();
    bridges.close();
  };
}
