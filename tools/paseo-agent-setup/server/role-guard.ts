import type { PaseoApi } from "@getpaseo/client";
import { PROFILE_PREFIX } from "./roles";
import { randomUUID } from "node:crypto";
import type { PluginSessionOpenRequest, PluginServerContext } from "@getpaseo/plugin/server";
import type { SessionInfo } from "../shared/session-info";
import type { AgentSetupSettings } from "../shared/settings";
import { inspectWorkspaceProfile, readAgentSnapshot, verifyWorkspaceProfile } from "./session-info";
import { guardMarker } from "../shared/settings";

type Guard = NonNullable<AgentSetupSettings["roleGuard"]>;
type Check = NonNullable<SessionInfo["roleCheck"]>;
type Result = ReturnType<typeof inspectWorkspaceProfile>;

// 草稿标记由客户端随原生 agent.metadata 传递，仅用于关联各阶段，不能授权或替代正文校验。
function marker(value: unknown) {
  if (typeof value !== "string") return;
  const match = /^(draft|new-workspace):[a-z0-9-]{8,64}$/.exec(value);
  if (match) return { key: value, source: match[1] as Check["source"] };
}

function keep<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 128) map.delete(map.keys().next().value!);
}

export function registerRoleGuard(
  server: PluginServerContext, checkout: string, initialized: Promise<void>, current: () => Guard,
) {
  // 同一草稿可能并发提交。只有唯一的工作区记录能作为阶段证据。
  type Pending = { count: number; result?: Result };
  type Entry = { check: Check; role?: string; provider: string; workspaceId: string | null };
  const workspaces = new Map<string, Pending>();
  const creations = new Map<string, Entry>();
  const opened = new Map<string, Entry>();
  // Claude 允许普通会话。只有显式声明或工作区已见到受管正文才执行严格检查。
  function ordinary(provider: string, prompt?: string) {
    return provider.startsWith("claude-") && !prompt?.trimStart().startsWith(PROFILE_PREFIX);
  }
  type Switch = { provider: string; role?: string; status: Result["status"] };
  const switches = new Map<string, Switch>();
  const attempts = new Map<string, Switch>();
  // 打开钩子返回后，目标启动仍可能失败。只有真实快照能确认切换。
  function confirmed(id: string, provider: string | null) {
    const attempt = attempts.get(id);
    if (attempt && attempt.provider === provider) {
      keep(switches, id, attempt);
      attempts.delete(id);
    }
    const active = switches.get(id);
    return active?.provider === provider ? active : undefined;
  }
  const reports = new Map<string, { provider: string; check: Check; role?: string }>();

  // 持久化结果随每次面板刷新按当前快照重算；创建时的阶段证据（source/workspace/creation）保持不动。
  // 无 persistence 只说明当前待核验，不能据此推断首条消息是否已发送，也不引入永久等待。
  function persistedStatus(info: SessionInfo, role: string | undefined, requireRole: boolean): Check["persisted"] {
    if (!info.agent.ok) return "unavailable";
    const { ok, roleKey, roleMatch, roleMatchSource } = info.prompt;
    if (roleMatch === "pending") return "pending";
    if (!ok || roleMatch === "unverified") return "unavailable";
    if (!info.agent.persistedSystemPrompt.present) return "missing";
    if (requireRole && !role) return "unavailable";
    return (roleMatch === "exact" || roleMatch === "trimmed")
      && roleMatchSource === "wrapped" && (!role || roleKey === role)
      ? "matched" : "mismatch";
  }

  const workspace = server.addHook("workspace.create.before", async ({ request }) => {
    const { agent } = request;
    if (!agent) return request;
    const tag = marker(agent.metadata?.[guardMarker]);
    if (!tag && !agent.clientMessageId?.endsWith(":initial-message")) return request;
    await initialized;
    const guard = current();
    const provider = agent.config.provider;
    if (!(guard.enabled || guard.diagnostics) || !guard.providers.includes(provider)) return request;
    if (ordinary(provider, agent.config.systemPrompt)) return request;
    const excluded = Boolean(request.background || request.callerAgentId || agent.background ||
      agent.callerAgentId || agent.labels?.["paseo.parent-agent-id"]);
    const result = excluded ? undefined : inspectWorkspaceProfile(checkout, agent.config.systemPrompt);
    if (result && guard.diagnostics) console.info("paseo-agent-setup role", "workspace", result.status);
    if (result && guard.enabled) verifyWorkspaceProfile(result);
    if (tag) {
      const key = provider + "/" + tag.key;
      const previous = workspaces.get(key);
      keep(workspaces, key, previous
        ? { count: previous.count + 1, result: { status: "unavailable" } }
        : { count: 1, result });
    }
    return request;
  });

  const before = server.addHook("agent.create.before", async ({ request }) => {
    const tag = marker(request.metadata?.[guardMarker]);
    if (!tag) return request;
    await initialized;
    const guard = current();
    const { provider, systemPrompt } = request.config;
    if (!(guard.enabled || guard.diagnostics) || !guard.providers.includes(provider)) return request;
    const key = provider + "/" + tag.key;
    const pending = workspaces.get(key);
    if (pending && --pending.count === 0) workspaces.delete(key);
    const first = pending?.result;
    if (!first && ordinary(provider, systemPrompt)) return request;
    const result = inspectWorkspaceProfile(checkout, systemPrompt);
    const changed = first?.role && result.role && first.role !== result.role;
    const check: Check = {
      source: first ? "new-workspace" : tag.source,
      ...(first ? { workspace: first.status } : {}),
      creation: changed ? "mismatch" : result.status, persisted: "pending",
    };
    // 宿主将返回的 metadata 交给 open。每次创建单独分配关联键，不能沿用草稿 ID。
    const token = "create:" + randomUUID();
    keep(creations, token, { provider, workspaceId: request.workspaceId, role: result.role, check });
    return { ...request, metadata: { ...request.metadata, [guardMarker]: token } };
  });

  // create.before 尚无父会话和后台字段。等到 provider 启动前才能决定是否拦截。
  async function verifyOpen(request: PluginSessionOpenRequest, paseo?: PaseoApi) {
    if (request.reason !== "create" || request.purpose !== "interactive") return;
    const token = request.metadata?.[guardMarker];
    if (typeof token !== "string" || !token.startsWith("create:")) return;
    await initialized;
    const entry = creations.get(token);
    const guard = current();
    // 排除条件只使用当前打开请求。已标记前台创建丢失记录时不能静默启动。
    if (request.background || request.labels?.["paseo.parent-agent-id"]) return;
    // 0.22.4 的跨提供方切换也以 create 打开。原会话在目标启动前仍可读。
    // 只接受同一工作区、同一会话、同一标记且来源不同的快照。
    if (!entry && paseo?.agents && (guard.enabled || guard.diagnostics) && guard.providers.includes(request.provider)) {
      const agent = await readAgentSnapshot(paseo, request.agentId).catch(() => null);
      if (agent && agent.id === request.agentId && agent.workspaceId === request.workspaceId &&
          agent.provider !== request.provider && agent.metadata?.[guardMarker] === token) {
        const prompt = agent.persistence?.metadata?.systemPrompt;
        const result = agent.persistence
          ? inspectWorkspaceProfile(checkout, typeof prompt === "string" ? prompt : undefined)
          : { status: "unavailable" as const };
        const previous = confirmed(agent.id, agent.provider);
        const role = previous?.role ?? reports.get(agent.id)?.role ?? result.role;
        const status = role && result.role && role !== result.role ? "mismatch" : result.status;
        keep(attempts, agent.id, { provider: request.provider, role, status });
        if (guard.diagnostics) console.info("paseo-agent-setup role", "switch", status);
        return;
      }
    }
    if (!entry || entry.provider !== request.provider || entry.workspaceId !== request.workspaceId) {
      if (guard.enabled && guard.providers.includes(request.provider)) {
        throw new Error("角色核验记录失效，请重新选择 Profile（workspace_profile_expired）");
      }
      return;
    }
    creations.delete(token);
    if (!guard.providers.includes(request.provider) || !(guard.enabled || guard.diagnostics)) return;
    if (guard.diagnostics) console.info("paseo-agent-setup role", "agent", entry.check.creation);
    if (guard.enabled) verifyWorkspaceProfile({ status: entry.check.creation });
    attempts.delete(request.agentId);
    switches.delete(request.agentId);
    keep(opened, request.agentId, entry);
  }

  const after = server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
    const entry = opened.get(agent.id);
    if (!entry || entry.provider !== agent.provider || entry.workspaceId !== agent.workspaceId) return;
    opened.delete(agent.id);
    if (agent.background || agent.parentAgentId) return;
    const active = current();
    if (!(active.enabled || active.diagnostics) || !active.providers.includes(agent.provider)) return;
    const { check } = entry;
    keep(reports, agent.id, { provider: agent.provider, check, role: entry.role });
    // provider 首轮可能尚未写入 persistence，有限次回读，不阻塞会话。
    for (const delay of [0, 400, 1600]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      const guard = current();
      if (!(guard.enabled || guard.diagnostics) || !guard.providers.includes(agent.provider) ||
          reports.get(agent.id)?.check !== check) return;
      try {
        const snapshot = await readAgentSnapshot(paseo, agent.id);
        if (!snapshot || snapshot.workspaceId !== entry.workspaceId || snapshot.provider !== agent.provider) {
          check.persisted = "unavailable";
          continue;
        }
        if (!snapshot.persistence) {
          // persistence 可能尚未写入，属于待验证而非缺失；有限回读后仍保持 pending。
          check.persisted = "pending";
          continue;
        }
        const prompt = snapshot.persistence.metadata?.systemPrompt;
        const result = inspectWorkspaceProfile(checkout, typeof prompt === "string" ? prompt : undefined);
        check.persisted = entry.role && result.role && entry.role !== result.role ? "mismatch" : result.status;
        if (check.persisted !== "missing") break;
      } catch {
        check.persisted = "unavailable";
      }
    }
    const guard = current();
    if (guard.diagnostics && guard.providers.includes(agent.provider)) {
      console.info("paseo-agent-setup role", "persisted", check.persisted);
    }
  });

  function clear() {
    workspaces.clear();
    creations.clear();
    opened.clear();
    switches.clear();
    attempts.clear();
    reports.clear();
  }
  return {
    verifyOpen,
    read(id: string, info: SessionInfo): Check | undefined {
      const guard = current();
      const target = confirmed(id, info.agent.provider);
      if (target && target.provider === info.agent.provider && guard.providers.includes(target.provider) &&
          (guard.enabled || guard.diagnostics)) {
        // 切换不触发 create.after。使用本次面板刷新读到的目标端持久化结果。
        return { source: "switch", creation: target.status, persisted: persistedStatus(info, target.role, true) };
      }
      const report = reports.get(id);
      if (info.agent.provider !== report?.provider) return;
      if ((guard.enabled || guard.diagnostics) && report && guard.providers.includes(report.provider)) {
        return { ...report.check, persisted: persistedStatus(info, report.role, false) };
      }
    },
    clearReports() { reports.clear(); switches.clear(); attempts.clear(); },
    close() { clear(); after(); before(); workspace(); },
  };
}
