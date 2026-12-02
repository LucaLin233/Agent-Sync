import type { PluginServerContext } from "@getpaseo/plugin/server";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG_PATH_ENV, loadConfig, type SetupConfig } from "./server/config";
import { applySetup } from "./server/context";
import { childWaitTool, recordAgentCreation, recordTurnOutcome, shouldOfferChildWait } from "./server/child-wait";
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
  const adopt = (values: AgentSetupSettings) => {
    try {
      config = resolveSettings(base, values).config;
    } catch (error) {
      // 非法组合（例如未配置共享却要求开启）不切换，新会话继续用上一份有效结果。
      console.error("paseo-agent-setup: settings rejected: "
        + (error instanceof Error ? error.message : String(error)));
    }
  };

  // 保存过的设置值；元数据用它给出当前生效值与首次表单值。
  let stored: AgentSetupSettings = {};
  const adoptState = (state: Awaited<ReturnType<typeof settings.read>>) => {
    if (state.status !== "ready") return;
    stored = state.values;
    adopt(stored);
  };
  server.handle(setupMetadataRpc, () => setupMetadata(base, stored));
  // 导入只接收公开链接，导入根由 daemon 固定；删除只接受已导入目录名。
  server.handle(importSkillRpc, ({ url }) => importSkill({ managedRoot, importedRoot, url }));
  server.handle(removeSkillRpc, ({ name }) => removeSkill({ managedRoot, importedRoot, name }));
  void settings.read().then(adoptState).catch(() => undefined);
  const unsubscribe = settings.subscribe(adoptState);

  const remove = server.addHook("agent.open.before", async ({ request }) => (
    applySetup(
      config,
      request,
      bridges.open,
      shouldOfferChildWait(config, request) ? [childWaitTool] : [],
    )
  ));
  // 只记录官方创建时认定的父关系；标签可在运行中改写，所以等待工具要同时核对创建事实。
  // 不持久化；插件重载前未记录的子会话一律返回证据不足。
  const removeCreate = server.addHook("agent.create.after", async ({ agent }) => {
    recordAgentCreation(agent.id, agent.parentAgentId);
  });
  // 只记录官方轮次终态，供工具区分 completed/failed/canceled；不持久化，也不回写会话。
  const removeTurn = server.addHook("agent.turn.after", async ({ agent, turnId, outcome }) => {
    if (!turnId) return;
    recordTurnOutcome(agent.id, turnId, outcome.kind);
  });
  return () => {
    unsubscribe();
    remove();
    removeCreate();
    removeTurn();
    bridges.close();
  };
}
