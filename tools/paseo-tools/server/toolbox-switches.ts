import type { PluginSettings } from "@getpaseo/plugin/server";
import type { ZodType, output as ZodOutput } from "zod";

/**
 * One host-scoped document's master switch, kept current through that
 * document's own change stream. Nothing registers or unregisters dynamically:
 * the daemon records hook and method names when the plugin loads, so handlers
 * stay registered and ask this reader instead.
 */
export interface MasterSwitch {
  enabled(): boolean;
  /** Calls `listener` now and on every later change; returns the unsubscribe. */
  watch(listener: (enabled: boolean) => void): () => void;
}

export function trackSwitch<Schema extends ZodType>(
  settings: PluginSettings<Schema>,
  pick: (values: ZodOutput<Schema>) => boolean,
): MasterSwitch {
  let value = false;
  let settled = false;
  const listeners = new Set<(enabled: boolean) => void>();

  const set = (next: boolean) => {
    const changed = !settled || next !== value;
    value = next;
    settled = true;
    if (!changed) return;
    for (const listener of listeners) {
      try {
        listener(next);
      } catch {
        // A listener failure must not break the settings stream.
      }
    }
  };
  const apply = (state: { status: string; values?: unknown }) =>
    set(state.status === "ready" && pick(state.values as ZodOutput<Schema>) === true);

  // A stored switch is honoured as soon as it is read, without a toggle.
  void settings.read().then(apply).catch(() => undefined);
  settings.subscribe(apply);

  return {
    enabled: () => value,
    watch(listener) {
      listeners.add(listener);
      if (settled) {
        try {
          listener(value);
        } catch {
          // Same isolation as above.
        }
      }
      return () => listeners.delete(listener);
    },
  };
}
