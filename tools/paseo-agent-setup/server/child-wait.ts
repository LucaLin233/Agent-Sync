import { defineAgentTool } from "@getpaseo/plugin/server";
import type { AgentToolContext, AgentToolResult } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { SetupConfig } from "./config";

/** 官方父关系标签；运行中可被 update_agent 改写，所以只作当前快照复核，授权仍靠创建事实。 */
export const PARENT_AGENT_LABEL = "paseo.parent-agent-id";
export const PARENT_SERVER_LABEL = "paseo.parent-server-id";
/** 受管父会话显式选择加入；没有该标签的会话保持原行为。 */
export const CHILD_WAIT_LABEL = "paseo.child-wait";
export const CHILD_WAIT_TOOL_NAME = "paseo_wait_child";
export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 540_000;
const TIMELINE_LIMIT = 50;
const EVIDENCE_LIMIT = 500;

type PaseoApi = AgentToolContext["paseo"];
type AgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;
type AgentSnapshot = NonNullable<ReturnType<AgentHandle["current"]>>;
type TimelinePage = Awaited<ReturnType<AgentHandle["timeline"]["refetch"]>>;
type TimelineRow = TimelinePage["entries"][number];
type TimelineMessage = Parameters<Parameters<AgentHandle["timeline"]["subscribe"]>[0]>[0];

export type ChildWaitStatus =
  | "completed"
  | "failed"
  | "approval_required"
  | "timeout"
  | "insufficient_evidence"
  | "canceled_observation"
  | "observation_ended";

export interface ChildWaitResult {
  status: ChildWaitStatus;
  childAgentId: string;
  parentTurnId: string | null;
  childTurnId: string | null;
  finalText: string | null;
  permissionId: string | null;
  reason: string;
}

export interface TurnWindow {
  turnId: string;
  startMs: number;
  rows: TimelineRow[];
}

export type TurnTerminal = "completed" | "failed" | "canceled";

/**
 * 插件进程内的子任务证据表：创建时父归属（标签可被 update_agent 改写，必须留创建事实），
 * 以及本轮官方终态。只记录 agent.create.after 见过的子任务，不持久化。
 */
interface ChildEvidence {
  parentAgentId: string;
  outcome?: { turnId: string; kind: TurnTerminal };
}

const EVIDENCE = new Map<string, ChildEvidence>();

export function recordAgentCreation(agentId: string, parentAgentId: string | null): void {
  if (!parentAgentId) return;
  EVIDENCE.set(agentId, { parentAgentId });
  while (EVIDENCE.size > EVIDENCE_LIMIT) {
    const oldest = EVIDENCE.keys().next().value;
    if (oldest === undefined) break;
    EVIDENCE.delete(oldest);
  }
}

export function recordTurnOutcome(agentId: string, turnId: string, kind: TurnTerminal): void {
  const fact = EVIDENCE.get(agentId);
  if (!fact) return;
  fact.outcome = { turnId, kind };
}

/** 仅测试使用。 */
export function resetChildEvidence(): void {
  EVIDENCE.clear();
}

function readEvidence(agentId: string): ChildEvidence | null {
  return EVIDENCE.get(agentId) ?? null;
}

function readOutcome(agentId: string, turnId: string): TurnTerminal | null {
  const outcome = readEvidence(agentId)?.outcome;
  return outcome?.turnId === turnId ? outcome.kind : null;
}

/** 只给受管 provider 的交互式前台会话；后台与历史读取保持原行为。 */
export function shouldOfferChildWait(
  config: Pick<SetupConfig, "providers">,
  request: { provider: string; purpose: string; background: boolean; labels?: Readonly<Record<string, string>> },
): boolean {
  return request.purpose !== "history"
    && !request.background
    && request.labels?.[CHILD_WAIT_LABEL] === "true"
    && config.providers.includes(request.provider);
}

/** 按 turnId 分组；无 turnId 的行不能归轮，直接排除。 */
export function groupTurns(rows: TimelineRow[]): TurnWindow[] {
  const byId = new Map<string, TimelineRow[]>();
  for (const row of rows) {
    if (!row.turnId) continue;
    const list = byId.get(row.turnId) ?? [];
    list.push(row);
    byId.set(row.turnId, list);
  }
  const turns: TurnWindow[] = [];
  for (const [turnId, list] of byId) {
    const times = list.map((row) => Date.parse(row.timestamp)).filter((value) => Number.isFinite(value));
    if (times.length === 0) continue;
    turns.push({ turnId, startMs: Math.min(...times), rows: list });
  }
  return turns.sort((a, b) => a.startMs - b.startMs);
}

export type TurnSelection =
  | { kind: "none" }
  | { kind: "one"; turn: TurnWindow }
  | { kind: "many"; reason: string };

/** 只接受父轮开始后开始的轮次；窗口截断也按多轮处理。 */
export function selectDispatchTurn(turns: TurnWindow[], parentStartMs: number, hasOlder: boolean): TurnSelection {
  const inWindow = turns.filter((turn) => turn.startMs >= parentStartMs);
  if (inWindow.length === 0) return { kind: "none" };
  if (inWindow.length > 1) return { kind: "many", reason: "multiple_turns_since_dispatch" };
  if (hasOlder && turns[0].startMs >= parentStartMs) return { kind: "many", reason: "turn_window_truncated" };
  return { kind: "one", turn: inWindow[0] };
}

/** 最后一轮里的最后一条非空 assistant_message 才是本轮最终回复。 */
export function finalReply(turn: TurnWindow): string | null {
  let text: string | null = null;
  for (const row of turn.rows) {
    if (row.item.type !== "assistant_message") continue;
    const value = row.item.text.trim();
    if (value) text = value;
  }
  return text;
}

export type RelationCheck = { ok: true } | { ok: false; reason: string };

/** 创建事实属于调用者、同 daemon、且子会话不早于父轮。当前标签不作为授权依据。 */
export function checkRelation(
  callerId: string,
  callerServerId: string | null,
  childServerId: string,
  child: AgentSnapshot,
  parentStartMs: number,
): RelationCheck {
  const creation = readEvidence(child.id);
  if (child.archivedAt) return { ok: false, reason: "child_archived" };
  if (!creation) return { ok: false, reason: "creation_evidence_unavailable" };
  if (creation.parentAgentId !== callerId) return { ok: false, reason: "creation_parent_mismatch" };
  if (childServerId !== callerServerId) return { ok: false, reason: "child_server_mismatch" };
  // 当前标签也要指向调用者：离开调用者直接父子关系（detach/改签）后不再返回内容。
  if (child.labels[PARENT_AGENT_LABEL] !== callerId) return { ok: false, reason: "not_direct_child" };
  const parentServer = child.labels[PARENT_SERVER_LABEL];
  if (parentServer && parentServer !== callerServerId) return { ok: false, reason: "parent_server_mismatch" };
  const created = Date.parse(child.createdAt);
  if (!Number.isFinite(created) || created < parentStartMs) {
    return { ok: false, reason: "child_older_than_parent_turn" };
  }
  return { ok: true };
}

function result(
  childAgentId: string,
  status: ChildWaitStatus,
  reason: string,
  extra: Partial<ChildWaitResult> = {},
): ChildWaitResult {
  return {
    status,
    childAgentId,
    parentTurnId: null,
    childTurnId: null,
    finalText: null,
    permissionId: null,
    reason,
    ...extra,
  };
}

async function readParentTurn(paseo: PaseoApi, callerId: string) {
  const handle = paseo.agents.ref(callerId);
  const page = await handle.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
  const turns = groupTurns(page.entries);
  if (turns.length !== 1) return null;
  if (handle.activeTurn?.turnId && handle.activeTurn.turnId !== turns[0].turnId) return null;
  return { turnId: turns[0].turnId, startMs: turns[0].startMs };
}

interface ChildRead {
  child: AgentSnapshot | null;
  relation: RelationCheck;
  selection: TurnSelection;
}

/** 先 refresh 并核创建事实/关系，通过后才读子时间线；首次与复核共用。 */
async function readChild(
  paseo: PaseoApi,
  callerId: string,
  callerServerId: string | null,
  childId: string,
  parentStartMs: number,
): Promise<ChildRead> {
  const handle = paseo.agents.ref(childId);
  const child = (await handle.refresh())?.agent ?? null;
  if (!child) return { child: null, relation: { ok: false, reason: "child_unavailable" }, selection: { kind: "none" } };
  const relation = checkRelation(callerId, callerServerId, handle.address.serverId, child, parentStartMs);
  if (!relation.ok) return { child, relation, selection: { kind: "none" } };
  const page = await handle.timeline.refetch({ direction: "tail", limit: TIMELINE_LIMIT, wholeTurns: true });
  // 时间线响应自带的 agent 快照与 current 取最新，再用它复核关系。
  const latest = page.agent ?? handle.current() ?? child;
  const latestRelation = checkRelation(callerId, callerServerId, handle.address.serverId, latest, parentStartMs);
  if (!latestRelation.ok) return { child: latest, relation: latestRelation, selection: { kind: "none" } };
  return { child: latest, relation: latestRelation, selection: selectDispatchTurn(groupTurns(page.entries), parentStartMs, page.hasOlder) };
}

type Observed =
  | { kind: "completed" }
  | { kind: "failed" }
  | { kind: "canceled" }
  | { kind: "permission"; permissionId: string }
  | { kind: "ambiguous" }
  | { kind: "timeout" }
  | { kind: "aborted" }
  | { kind: "ended" };

/** 只观察本轮；任何结束路径都释放订阅，不向子任务发送任何东西。 */
async function observeTurn(
  paseo: PaseoApi,
  childId: string,
  turnId: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<Observed> {
  const handle = paseo.agents.ref(childId);
  let release: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  return await new Promise<Observed>((resolve) => {
    let settled = false;
    const finish = (value: Observed) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      try { release?.(); } catch { /* 释放尽力而为 */ }
      resolve(value);
    };
    const onAbort = () => finish({ kind: "aborted" });
    if (signal.aborted) return finish({ kind: "aborted" });
    signal.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => finish({ kind: "timeout" }), timeoutMs);
    try {
      const subscription = handle.timeline.subscribe((message: TimelineMessage) => {
        const event = message.event;
        if (event.type === "subscription_restored") return finish({ kind: "ended" });
        if (event.type === "error" || event.type === "replacement") return finish({ kind: "ended" });
        if (event.type === "permission_requested") return finish({ kind: "permission", permissionId: event.request.id });
        if (event.type === "turn_started" && event.turnId && event.turnId !== turnId) return finish({ kind: "ambiguous" });
        if (event.type === "turn_completed" || event.type === "turn_failed" || event.type === "turn_canceled") {
          if (!event.turnId || event.turnId !== turnId) return;
          const kind: TurnTerminal = event.type === "turn_completed" ? "completed"
            : event.type === "turn_failed" ? "failed" : "canceled";
          recordTurnOutcome(childId, turnId, kind);
          finish({ kind });
        }
      });
      release = () => subscription();
      // live-only 订阅不补发建立前的事件：ready 后查一次已记录终态，再 refresh 核权限/换轮。
      void subscription.ready.then(async () => {
        if (settled) return;
        const recorded = readOutcome(childId, turnId);
        if (recorded) return finish({ kind: recorded });
        const snapshot = (await handle.refresh())?.agent ?? null;
        if (settled) return;
        const afterRefresh = readOutcome(childId, turnId);
        if (afterRefresh) return finish({ kind: afterRefresh });
        if (!snapshot) return;
        if (snapshot.status === "running" && snapshot.activeTurn?.turnId && snapshot.activeTurn.turnId !== turnId) {
          return finish({ kind: "ambiguous" });
        }
        const pending = snapshot.pendingPermissions[0];
        if (pending) return finish({ kind: "permission", permissionId: pending.id });
      }).catch(() => finish({ kind: "ended" }));
    } catch {
      finish({ kind: "ended" });
    }
  });
}

async function execute(
  input: { agentId: string; timeoutMs?: number },
  context: AgentToolContext,
): Promise<ChildWaitResult> {
  const callerId = context.agent.id;
  const childId = input.agentId;
  if (childId === callerId) return result(childId, "insufficient_evidence", "self_wait_rejected");

  const paseo = context.paseo;
  const timeoutMs = Math.min(input.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
  let callerServerId: string | null = null;
  try {
    callerServerId = paseo.agents.ref(callerId).address.serverId;
  } catch {
    callerServerId = null;
  }

  let parentTurn: { turnId: string; startMs: number } | null = null;
  try {
    parentTurn = await readParentTurn(paseo, callerId);
  } catch {
    parentTurn = null;
  }
  if (!parentTurn) return result(childId, "insufficient_evidence", "parent_turn_unavailable");
  const parentTurnId = parentTurn.turnId;

  let first: ChildRead;
  try {
    first = await readChild(paseo, callerId, callerServerId, childId, parentTurn.startMs);
  } catch {
    return result(childId, "insufficient_evidence", "child_read_failed", { parentTurnId });
  }
  if (!first.child) return result(childId, "insufficient_evidence", "child_unavailable", { parentTurnId });
  if (!first.relation.ok) return result(childId, "insufficient_evidence", first.relation.reason, { parentTurnId });
  if (first.selection.kind === "many") {
    return result(childId, "insufficient_evidence", first.selection.reason, { parentTurnId });
  }

  const pending = first.child.pendingPermissions[0];
  if (pending) {
    return result(childId, "approval_required", "permission_pending", {
      parentTurnId,
      childTurnId: first.selection.kind === "one" ? first.selection.turn.turnId : (first.child.activeTurn?.turnId ?? null),
      permissionId: pending.id,
    });
  }

  let child = first.child;
  let turn = first.selection.kind === "one" ? first.selection.turn : null;
  const activeInWindow = Boolean(child.activeTurn && Date.parse(child.activeTurn.startedAt ?? "") >= parentTurn.startMs);
  const expectedTurnId = turn?.turnId ?? child.activeTurn?.turnId ?? null;
  const running = child.status === "running" || activeInWindow;
  if (running) {
    if (!expectedTurnId) return result(childId, "insufficient_evidence", "turn_identity_unavailable", { parentTurnId });
    const observed = await observeTurn(paseo, childId, expectedTurnId, timeoutMs, context.signal);
    if (observed.kind === "aborted") {
      return result(childId, "canceled_observation", "tool_call_aborted", { parentTurnId, childTurnId: expectedTurnId });
    }
    if (observed.kind === "ended") {
      return result(childId, "observation_ended", "observation_ended", { parentTurnId, childTurnId: expectedTurnId });
    }
    if (observed.kind === "ambiguous") {
      return result(childId, "insufficient_evidence", "interleaved_turn_started", { parentTurnId, childTurnId: expectedTurnId });
    }
    if (observed.kind === "permission") {
      return result(childId, "approval_required", "permission_pending", {
        parentTurnId,
        childTurnId: expectedTurnId,
        permissionId: observed.permissionId,
      });
    }
    if (observed.kind === "timeout") {
      return result(childId, "timeout", "turn_still_running", { parentTurnId, childTurnId: expectedTurnId });
    }
    if (observed.kind === "failed" || observed.kind === "canceled") {
      return result(childId, "failed", observed.kind === "failed" ? "turn_failed" : "turn_canceled", {
        parentTurnId,
        childTurnId: expectedTurnId,
      });
    }

    // 实际观察过后复核：先核关系，再确认仍是观察的那一轮，最后取回复。
    let second: ChildRead;
    try {
      second = await readChild(paseo, callerId, callerServerId, childId, parentTurn.startMs);
    } catch {
      return result(childId, "insufficient_evidence", "child_read_failed", { parentTurnId });
    }
    if (!second.child) return result(childId, "insufficient_evidence", "child_unavailable", { parentTurnId });
    if (!second.relation.ok) return result(childId, "insufficient_evidence", second.relation.reason, { parentTurnId });
    if (second.selection.kind !== "one") {
      return result(childId, "insufficient_evidence", second.selection.kind === "many" ? second.selection.reason : "no_turn_since_dispatch", { parentTurnId });
    }
    if (second.selection.turn.turnId !== expectedTurnId) {
      return result(childId, "insufficient_evidence", "observed_turn_changed", {
        parentTurnId,
        childTurnId: second.selection.turn.turnId,
      });
    }
    child = second.child;
    turn = second.selection.turn;
  }

  if (!turn) {
    return result(childId, "insufficient_evidence", "no_turn_since_dispatch", { parentTurnId });
  }
  const pendingAfter = child.pendingPermissions[0];
  if (pendingAfter) {
    return result(childId, "approval_required", "permission_pending", {
      parentTurnId,
      childTurnId: turn.turnId,
      permissionId: pendingAfter.id,
    });
  }

  const outcome = readOutcome(childId, turn.turnId);
  if (outcome === "failed" || outcome === "canceled") {
    return result(childId, "failed", outcome === "failed" ? "turn_failed" : "turn_canceled", {
      parentTurnId,
      childTurnId: turn.turnId,
    });
  }
  if (child.status === "error") {
    return result(childId, "failed", "child_error", { parentTurnId, childTurnId: turn.turnId });
  }
  // 只有实际等待计时到期才报 timeout；复核时仍在运行只能说明证据不足。
  if (child.status === "running") {
    return result(childId, "insufficient_evidence", "turn_still_running", { parentTurnId, childTurnId: turn.turnId });
  }
  if (outcome !== "completed") {
    return result(childId, "insufficient_evidence", "turn_outcome_unavailable", { parentTurnId, childTurnId: turn.turnId });
  }
  const text = finalReply(turn);
  if (!text) return result(childId, "insufficient_evidence", "no_final_reply", { parentTurnId, childTurnId: turn.turnId });
  return result(childId, "completed", "turn_completed", { parentTurnId, childTurnId: turn.turnId, finalText: text });
}

export const childWaitTool = defineAgentTool({
  name: CHILD_WAIT_TOOL_NAME,
  title: "Wait for a direct child agent turn",
  description:
    "Wait once, within the current parent turn, for a direct child agent dispatched by this session. "
    + "Returns completed with the child turn's final reply, or failed, approval_required, timeout, "
    + "insufficient_evidence, canceled_observation, or observation_ended. It never re-dispatches, "
    + "cancels, or answers the child. On timeout or cancellation the child keeps running; keep using "
    + "the normal completion notification.",
  input: z.object({
    agentId: z.string().trim().min(1).max(128).describe("Direct child agent ID returned by create_agent."),
    timeoutMs: z.number().int().min(1_000).max(MAX_TIMEOUT_MS).optional()
      .describe("Maximum wait in milliseconds. Defaults to 120000; capped at 540000."),
  }),
  async execute(input, context): Promise<AgentToolResult> {
    const output = await execute(input, context);
    return { text: JSON.stringify(output, null, 2), structuredContent: output, isError: false };
  },
});
