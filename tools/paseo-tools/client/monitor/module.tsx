import type { PluginClientContext } from "@getpaseo/plugin/client";
import { HostMonitorItem } from "./monitor";

/**
 * The host-resources sidebar row. Sampling happens on the daemon and only while
 * a mounted row or popover asks for it, so removing the row is the whole
 * client-side stop.
 */
export function startHostMonitor(client: PluginClientContext): () => void {
  return client.addSidebarFooterItem({
    id: "host-resources",
    title: "宿主机资源",
    Component: HostMonitorItem,
  });
}
