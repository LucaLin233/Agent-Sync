import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import {
  useRpc,
  type PluginButtonContentProps,
  type PluginButtonRegistration,
  type PluginClientContext,
} from "@getpaseo/plugin/client";
import { Text } from "./fonts/text";
import {
  dispatchShortcutRpc,
  type DispatchCandidate,
  type DispatchShortcutInfo,
} from "../shared/dispatch-shortcut";

type Theme = PluginButtonContentProps["theme"];

interface Workspace {
  id: string;
  archivingAt?: string | null;
}

interface DispatchOperation {
  idempotencyKey: string;
  promise?: Promise<string>;
}

interface PendingOpen {
  agentId: string;
}

// 插件生命周期内的防重状态：按 daemon/workspace/profile 隔离，重挂载和后续点击复用同一次创建。
const operations = new Map<string, DispatchOperation>();
const pendingOpen = new Map<string, PendingOpen>();

function baseKey(hostId: string, workspaceId: string, candidate: DispatchCandidate): string {
  return `${hostId}\u0000${workspaceId}\u0000${candidate.provider}\u0000${candidate.profileId}`;
}

function newIdempotencyKey(workspaceId: string, candidate: DispatchCandidate): string {
  const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  const id = typeof crypto?.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `paseo-agent-setup:dispatch:${workspaceId}:${candidate.profileId}:${id}`;
}

const CREATE_ERROR = "创建总控会话失败，请稍后重试。";
const OPEN_ERROR = "总控已创建，但打开会话失败；请重试打开，不会重复创建。";
const OPEN_UNSUPPORTED = "当前宿主不支持打开会话，未创建总控会话。";

/** 仅展示网关、提供方与 Profile 名，不返回或渲染角色正文。 */
export function createDispatchShortcutContent(paseo: PluginClientContext["paseo"]) {
  return function DispatchShortcutContent(props: PluginButtonContentProps) {
    const { workspaceId, theme, layout, navigation, close, host } = props;
    const hostId = host.id;
    const [info, setInfo] = useState<DispatchShortcutInfo | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [opened, setOpened] = useState(false);
    const rpc = useRpc(dispatchShortcutRpc);
    const mounted = useRef(true);

    useEffect(() => {
      mounted.current = true;
      return () => { mounted.current = false; };
    }, []);

    const reload = useCallback(async () => {
      try {
        const result = await rpc({ workspaceId });
        if (!mounted.current) return;
        setInfo(result);
        setError(null);
      } catch {
        if (!mounted.current) return;
        setError("无法读取当前网关与总控 Profile，请稍后重试。");
      }
    }, [rpc, workspaceId]);

    useEffect(() => { void reload(); }, [reload]);

    const open = useCallback((agentId: string, key: string): boolean => {
      if (typeof navigation?.openAgent !== "function") {
        pendingOpen.set(key, { agentId });
        setError(OPEN_UNSUPPORTED);
        return false;
      }
      try {
        navigation.openAgent({ agentId, serverId: hostId });
      } catch {
        pendingOpen.set(key, { agentId });
        setError(OPEN_ERROR);
        return false;
      }
      pendingOpen.delete(key);
      operations.delete(key);
      setError(null);
      setOpened(true);
      close();
      return true;
    }, [navigation, close, hostId]);

    // 已由重挂载前的创建完成但尚未打开时，只恢复打开，不再次创建。
    useEffect(() => {
      if (!info) return;
      const candidate = info.autoCandidate;
      if (!candidate) return;
      const key = baseKey(hostId, workspaceId, candidate);
      const pending = pendingOpen.get(key);
      if (pending) open(pending.agentId, key);
    }, [info, hostId, workspaceId, open]);

    const create = useCallback(async (candidate: DispatchCandidate) => {
      const key = baseKey(hostId, workspaceId, candidate);
      if (typeof navigation?.openAgent !== "function") {
        setError(OPEN_UNSUPPORTED);
        return;
      }
      setError(null);
      const pending = pendingOpen.get(key);
      if (pending) {
        open(pending.agentId, key);
        return;
      }
      let operation = operations.get(key);
      if (!operation) {
        operation = { idempotencyKey: newIdempotencyKey(workspaceId, candidate) };
        operations.set(key, operation);
      }
      const current = operation;
      if (!current.promise) {
        const promise = (async () => {
          const handle = await paseo.workspaces.ref(workspaceId).agents.create({
            idempotencyKey: current.idempotencyKey,
            config: candidate.config,
          });
          return handle.id;
        })();
        current.promise = promise;
        promise.then(
          (agentId) => {
            if (current.promise === promise) current.promise = undefined;
            pendingOpen.set(key, { agentId });
          },
          () => {
            // 保留同一幂等键供下一次重试，避免超时或丢失响应时重复创建。
            if (current.promise === promise) current.promise = undefined;
          },
        );
      }
      setBusy(key);
      try {
        const agentId = await current.promise;
        if (!mounted.current) return;
        const unresolved = pendingOpen.get(key) ?? { agentId };
        if (open(unresolved.agentId, key)) operations.delete(key);
      } catch {
        if (!mounted.current) return;
        setError(CREATE_ERROR);
      } finally {
        if (mounted.current) setBusy((current) => current === key ? null : current);
      }
    }, [paseo, workspaceId, open, navigation, hostId]);

    const buttons: Array<{ candidate: DispatchCandidate; primary: boolean }> =
      info?.autoCandidate
        ? [{ candidate: info.autoCandidate, primary: true }]
        : (info?.candidates ?? []).map((candidate) => ({ candidate, primary: false }));

    const palette = theme.colors;
    return (
      <View style={{ minWidth: layout.compact ? undefined : 300, maxWidth: 420, gap: 10 }}>
        <Text style={{ color: palette.foreground, fontSize: 16, fontWeight: "600" }}>
          新建总控
        </Text>
        <Text style={{ color: palette.foregroundMuted, fontSize: 13 }}>
          打开入口后，点击下方按钮在当前工作区新建并打开一个空的顶层总控会话（不发送任务）。
        </Text>
        {info ? (
          <Text testID="dispatch-gateways" style={{ color: palette.foregroundMuted, fontSize: 13 }}>
            {info.activeGateways.length
              ? `当前活跃网关：${info.activeGateways.join("、")}`
              : "当前工作区没有活跃顶层会话"}
          </Text>
        ) : null}
        {info?.reason ? (
          <Text testID="dispatch-reason" style={{ color: palette.statusWarning, fontSize: 13 }}>
            {info.reason}
          </Text>
        ) : null}
        {error ? (
          <Text testID="dispatch-error" style={{ color: palette.statusDanger, fontSize: 13 }}>
            {error}
          </Text>
        ) : null}
        {!info && !error ? (
          <Text style={{ color: palette.foregroundMuted, fontSize: 13 }}>正在核对当前网关与总控 Profile…</Text>
        ) : null}
        {info?.autoCandidate ? (
          <Text testID="dispatch-gateway-used" style={{ color: palette.foreground, fontSize: 14 }}>
            网关：{info.autoCandidate.gateway}（{info.autoCandidate.provider}）· {info.autoCandidate.profileName}
          </Text>
        ) : null}
        {opened && !error ? (
          <Text testID="dispatch-opened" style={{ color: palette.statusSuccess, fontSize: 13 }}>
            已打开新建的总控会话。
          </Text>
        ) : null}
        {info && !info.autoCandidate && !buttons.length ? (
          <Text style={{ color: palette.foregroundMuted, fontSize: 13 }}>
            没有可用于新建总控的受管 Profile。
          </Text>
        ) : null}
        {buttons.map(({ candidate, primary }) => {
          const key = baseKey(hostId, workspaceId, candidate);
          const isBusy = busy === key;
          const pending = pendingOpen.has(key);
          return (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={primary ? "新建总控" : `使用网关 ${candidate.gateway}`}
              disabled={isBusy}
              onPress={() => { void create(candidate); }}
              style={{
                paddingVertical: 10,
                paddingHorizontal: 12,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: primary ? palette.accent : palette.border,
                backgroundColor: primary ? palette.accent : palette.surface2,
                opacity: isBusy ? 0.6 : 1,
              }}
            >
              <Text
                testID={primary ? "dispatch-create" : `dispatch-choice-${candidate.gateway}`}
                style={{
                  color: primary ? palette.accentForeground : palette.foreground,
                  fontSize: 14,
                  fontWeight: "600",
                }}
              >
                {primary
                  ? (isBusy ? "正在创建…" : "新建总控")
                  : `${pending ? "打开" : "新建总控"} · 网关 ${candidate.gateway}（${candidate.provider}）`}
              </Text>
              {!primary ? (
                <Text style={{ color: palette.foregroundMuted, fontSize: 12, marginTop: 2 }}>
                  {candidate.profileName}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
        {error ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重试核对"
            onPress={() => { setError(null); void reload(); }}
            style={{ paddingVertical: 6 }}
          >
            <Text style={{ color: palette.accent, fontSize: 13 }}>重试核对</Text>
          </Pressable>
        ) : null}
      </View>
    );
  };
}

type HeaderHost = Pick<PluginClientContext, "paseo" | "addHeaderButton">;

/** 每个工作区一个「新建总控」入口；沿用工作区列表订阅，无自建定时器。 */
export function addDispatchShortcutHeaderButtons(client: HeaderHost): () => void {
  const buttons = new Map<string, PluginButtonRegistration>();
  const Content = createDispatchShortcutContent(client.paseo);
  let stopped = false;
  let stop = () => {};

  const remove = (workspaceId: string) => {
    buttons.get(workspaceId)?.remove();
    buttons.delete(workspaceId);
  };
  const add = (workspace: Workspace) => {
    const workspaceId = workspace.id.trim();
    if (stopped || !workspaceId) return;
    if (workspace.archivingAt) {
      remove(workspaceId);
      return;
    }
    if (buttons.has(workspaceId)) return;
    buttons.set(workspaceId, client.addHeaderButton({
      id: "dispatch-shortcut",
      workspaceId,
      button: {
        title: "新建总控",
        icon: "Plus",
        label: "新建总控",
        behavior: { kind: "popover", Content },
      },
    }));
  };
  const reconcile = (workspaces: readonly Workspace[]) => {
    const live = new Set<string>();
    for (const workspace of workspaces) {
      if (!workspace.archivingAt && workspace.id.trim()) live.add(workspace.id);
      add(workspace);
    }
    for (const workspaceId of [...buttons.keys()]) {
      if (!live.has(workspaceId)) remove(workspaceId);
    }
  };

  client.paseo.workspaces
    .list({ subscribe: {} })
    .then(({ subscription }) => {
      if (stopped) {
        void subscription.release();
        return;
      }
      const unsubscribe = subscription.subscribe({
        snapshot: (snapshot) => reconcile(snapshot.entries),
        update: (message) => {
          if (message.type !== "workspace_update") return;
          const update = message.payload;
          if (update.kind === "upsert") add(update.workspace);
          else remove(update.id);
        },
      });
      stop = () => {
        unsubscribe();
        void subscription.release();
      };
    })
    .catch(() => {
      if (!stopped) console.warn("paseo-agent-setup: workspace list unavailable");
    });

  return () => {
    stopped = true;
    stop();
    for (const workspaceId of [...buttons.keys()]) remove(workspaceId);
    buttons.clear();
  };
}
