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

interface InFlight {
  key: string;
  promise: Promise<string>;
}

interface OpenFailed {
  agentId: string;
}

// 插件生命周期内的防重状态：弹层重挂载或连点时复用同一次创建。
const inFlight = new Map<string, InFlight>();
const openFailed = new Map<string, OpenFailed>();

function baseKey(workspaceId: string, candidate: DispatchCandidate): string {
  return `${workspaceId}\u0000${candidate.provider}\u0000${candidate.profileId}`;
}

function newIdempotencyKey(workspaceId: string, candidate: DispatchCandidate): string {
  const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  const id = typeof crypto?.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `paseo-agent-setup:dispatch:${workspaceId}:${candidate.profileId}:${id}`;
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "创建或打开总控会话失败。";
}

function notifyOpenFailure(agentId: string) {
  console.warn("paseo-agent-setup: dispatch created but open failed", agentId);
}

/** 仅展示网关、提供方与 Profile 名，不返回或渲染角色正文。 */
export function createDispatchShortcutContent(paseo: PluginClientContext["paseo"]) {
  return function DispatchShortcutContent(props: PluginButtonContentProps) {
    const { workspaceId, theme, layout, navigation, close } = props;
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
      } catch (cause) {
        if (!mounted.current) return;
        setError(errorText(cause));
      }
    }, [rpc, workspaceId]);

    useEffect(() => { void reload(); }, [reload]);

    const open = useCallback((agentId: string) => {
      if (!navigation?.openAgent) {
        setError("当前宿主不支持打开会话；总控已创建，请在会话列表中打开。");
        return false;
      }
      try {
        navigation.openAgent({ agentId });
      } catch (cause) {
        setError(`总控已创建，但打开会话失败：${errorText(cause)}`);
        return false;
      }
      setOpened(true);
      close();
      return true;
    }, [navigation, close]);

    const create = useCallback(async (candidate: DispatchCandidate) => {
      const key = baseKey(workspaceId, candidate);
      const pendingOpen = openFailed.get(key);
      if (pendingOpen) {
        // 已创建但上次打开失败：只重试打开，绝不再次创建。
        setError(null);
        if (open(pendingOpen.agentId)) openFailed.delete(key);
        return;
      }
      setError(null);
      let flight = inFlight.get(key);
      if (!flight) {
        const promise = (async () => {
          const handle = await paseo.workspaces.ref(workspaceId).agents.create({
            idempotencyKey: newIdempotencyKey(workspaceId, candidate),
            config: candidate.config as unknown as Parameters<ReturnType<typeof paseo.workspaces.ref>["agents"]["create"]>[0]["config"],
          });
          return handle.id;
        })();
        flight = { key, promise };
        inFlight.set(key, flight);
      }
      setBusy(key);
      try {
        const agentId = await flight.promise;
        if (inFlight.get(key) === flight) inFlight.delete(key);
        if (!mounted.current) return;
        if (!open(agentId)) {
          openFailed.set(key, { agentId });
        }
      } catch (cause) {
        if (inFlight.get(key) === flight) inFlight.delete(key);
        if (!mounted.current) return;
        setError(errorText(cause));
      } finally {
        if (mounted.current) setBusy((current) => current === key ? null : current);
      }
    }, [paseo, workspaceId, open]);

    const buttons: Array<{ candidate: DispatchCandidate; primary: boolean }> =
      info?.autoCandidate
        ? [{ candidate: info.autoCandidate, primary: true }]
        : (info?.candidates ?? [])
            .filter((candidate) => info?.activeGateways.length
              ? info.activeGateways.includes(candidate.gateway) || info.missingGateways.includes(candidate.gateway)
              : true)
            .map((candidate) => ({ candidate, primary: false }));

    const palette = theme.colors;
    return (
      <View style={{ minWidth: layout.compact ? undefined : 300, maxWidth: 420, gap: 10 }}>
        <Text style={{ color: palette.foreground, fontSize: 16, fontWeight: "600" }}>
          新建总控
        </Text>
        <Text style={{ color: palette.foregroundMuted, fontSize: 13 }}>
          在当前工作区新建并打开一个空的顶层总控会话（不发送任务）。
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
          const key = baseKey(workspaceId, candidate);
          const isBusy = busy === key;
          const pendingOpen = openFailed.has(key);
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
                  : `${pendingOpen ? "打开" : "新建总控"} · 网关 ${candidate.gateway}（${candidate.provider}）`}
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
    .catch((error: unknown) => {
      if (!stopped) console.warn("paseo-agent-setup: workspace list unavailable", error);
    });

  return () => {
    stopped = true;
    stop();
    for (const workspaceId of [...buttons.keys()]) remove(workspaceId);
    buttons.clear();
  };
}
