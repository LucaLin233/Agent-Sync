import type {
  PluginButtonContentProps,
  PluginClientContext,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { MetricsPanel, MetricsSheet } from "./panel";
import { createCumulativeHub } from "./cumulative-hub";
import { CumulativeHubContext } from "./cumulative-hub-context";
import { createPillIcon } from "./pill-icon";
import { createSharedStore } from "./shared-store";
import { SharedStoreProvider } from "./shared-store-context";
import { startPillRuntime } from "./pill-runtime";
import { matchChatPolishMetricsPill } from "../web";
import { cumulativeUsageRpc } from "../../shared/metrics/cumulative";
import { workspaceScopeRpc, workspaceSettingsSubscription, type WorkspaceScope } from "../../shared/metrics/scope";

/**
 * Everything the workspace-usage module adds to the app: the workspace panel,
 * the composer pill and its runtime. `stop` releases the runtime, which clears
 * its timers, subscriptions and pills, and removes every registration.
 */
export function startWorkspaceMetrics(client: PluginClientContext): () => void {
  const native = Platform.OS === "ios" || Platform.OS === "android";
  // One hub per loaded client: the composer pill and every panel of this client
  // publish and read the same cumulative reading.
  const hub = createCumulativeHub();
  // The scope, refresh revision and read ownership the pill runtime and every
  // surface of this client share, so their cumulative queries are one key.
  const shared = createSharedStore();
  const PanelWithHub = (props: PluginWorkspacePanelProps) => (
    <CumulativeHubContext.Provider value={hub}>
      <SharedStoreProvider store={shared}>
        <MetricsPanel {...props} />
      </SharedStoreProvider>
    </CumulativeHubContext.Provider>
  );
  const SheetWithHub = (props: PluginButtonContentProps) => (
    <CumulativeHubContext.Provider value={hub}>
      <SharedStoreProvider store={shared}>
        <MetricsSheet {...props} />
      </SharedStoreProvider>
    </CumulativeHubContext.Provider>
  );
  // The pill icon owns the workspace's shared cumulative query, so the label can
  // appear on mount without opening the panel or waiting for a runtime read. It
  // is created before the runtime that hands it the scope, but only runs once
  // mounted; `surface.runtime` is set right after the runtime exists.
  const surface: { runtime: { adoptScope(scope: WorkspaceScope): boolean } | null } = { runtime: null };
  const PillIcon = createPillIcon(hub, shared, {
    adoptScope: (scope) => surface.runtime?.adoptScope(scope) ?? false,
  });
  // Native host sheets show their own title; the top stays fixed as 「工作区用量」.
  // Desktop keeps the full open-action tooltip from the runtime.
  const SHEET_TITLE = "工作区用量";
  const runtime = startPillRuntime({
    addPill({ workspaceId, agentId, title, label, onPress }) {
      const registration = client.addComposerPill({
        id: "open-metrics",
        workspaceId,
        agentId,
        button: {
          title: native ? SHEET_TITLE : title,
          icon: PillIcon,
          label,
          behavior: native
            ? { kind: "popover", Content: SheetWithHub }
            : { kind: "action", onPress },
        },
      });
      return {
        update(patch) {
          const next: { title?: string; label?: string } = {};
          if (patch.label !== undefined) next.label = patch.label;
          if (native) next.title = SHEET_TITLE;
          else if (patch.title !== undefined) next.title = patch.title;
          if (next.title !== undefined || next.label !== undefined) registration.update(next);
        },
        remove() {
          registration.remove();
        },
      };
    },
    openPanel(workspaceId, agentId) {
      client.openPanel("metrics", { workspaceId, agentId });
    },
    requestCumulative: (input) => client.rpc(cumulativeUsageRpc, input),
    requestScope: () => client.rpc(workspaceScopeRpc, {}),
    subscribeAgents(handlers) {
      const lifetime = new AbortController();
      void client.paseo.agents
        .list({ subscribe: {}, signal: lifetime.signal })
        .then(({ subscription }) => {
          subscription.subscribe({
            snapshot: ({ entries }) => {
              handlers.snapshot(entries.map(({ agent }) => agent));
            },
            update: (message) => {
              if (message.type !== "agent_update") return;
              handlers.update(message);
            },
          });
          return undefined;
        })
        .catch((error) => {
          if (!lifetime.signal.aborted) console.error("Agent observation failed", error);
        });
      return () => lifetime.abort();
    },
    subscribeSettings({ next, closed }) {
      return client.subscribe(workspaceSettingsSubscription, {}, (event) => next(event), {
        onClosed: closed,
      });
    },
  }, hub, shared);
  surface.runtime = runtime;

  const removePanel = client.addWorkspacePanel({
    id: "metrics",
    title: "工作区用量",
    icon: "Activity",
    Component: PanelWithHub,
  });
  const removeCommand = client.addCommandCenterItem({
    id: "open-metrics",
    title: "打开工作区用量",
    icon: "Activity",
    context: "workspace",
    keywords: ["cache", "tokens", "metrics", "缓存", "会话"],
    onSelect({ openPanel }) {
      openPanel("metrics");
    },
  });
  const removeSlashCommand = client.addSlashCommand({
    name: "metrics",
    description: "打开当前工作区用量面板",
    argumentHint: "",
    context: "workspace",
    onSubmit({ openPanel }) {
      openPanel("metrics");
    },
  });
  const removePillStyle = matchChatPolishMetricsPill();

  return () => {
    removePillStyle();
    runtime.dispose();
    removeSlashCommand();
    removeCommand();
    removePanel();
  };
}
