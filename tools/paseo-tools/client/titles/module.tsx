import type { PluginClientContext } from "@getpaseo/plugin/client";
import { reconcileRpc } from "../../shared/titles/rpc";
import { ChineseTitlePanel } from "./regenerate";
import { addChineseTitleHeaderButtons } from "./header-button";

/** How often the client asks the daemon to reconcile; the same 20 s as before. */
const INTERVAL_MS = 20_000;

/**
 * Everything the Chinese-titles module adds to the app: the workspace panel,
 * the header buttons and the reconcile tick. `stop` removes every registration
 * and clears the tick, so a module that is switched off leaves no timer behind.
 */
export function startChineseTitles(client: PluginClientContext): () => void {
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    void client.rpc(reconcileRpc, {}).catch(() => undefined);
  };
  tick();
  const timer = setInterval(tick, INTERVAL_MS);
  const panel = client.addWorkspacePanel({
    id: "chinese-title",
    title: "中文标题",
    icon: "Languages",
    Component: ChineseTitlePanel,
  });
  const headerButtons = addChineseTitleHeaderButtons(client, (workspaceId) => {
    client.openPanel("chinese-title", { workspaceId });
  });
  return () => {
    stopped = true;
    clearInterval(timer);
    headerButtons();
    panel();
  };
}
