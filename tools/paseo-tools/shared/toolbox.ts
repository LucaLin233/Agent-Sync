import { defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * The three host-scoped master switches, pushed to every connected client. Each
 * module keeps its own settings document; this is only their combined state, so
 * the client entry can start and stop a module without polling settings.
 */
export const toolboxSwitchesSubscription = defineSubscription({
  name: "toolbox.switches",
  input: z.object({ attempt: z.number().int().nonnegative().optional() }),
  event: z.object({
    titles: z.boolean(),
    metrics: z.boolean(),
    monitor: z.boolean(),
  }),
});

export type ToolboxSwitches = z.infer<typeof toolboxSwitchesSubscription.event>;
