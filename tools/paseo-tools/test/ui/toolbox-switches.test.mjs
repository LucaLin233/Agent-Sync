import assert from "node:assert/strict";
import test from "node:test";
import { trackSwitch } from "../../server/toolbox-switches.ts";

function fakeSettings(initial) {
  let state = { status: "ready", values: { enabled: initial } };
  const listeners = new Set();
  return {
    read: async () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(enabled) {
      state = { status: "ready", values: { enabled } };
      for (const listener of listeners) listener(state);
    },
  };
}

test("immediate:false lets the caller push the first snapshot while later changes still notify", async () => {
  const settings = fakeSettings(true);
  const sw = trackSwitch(settings, (values) => values.enabled);
  await new Promise((resolve) => setImmediate(resolve));
  const seen = [];
  const off = sw.watch((enabled) => seen.push(enabled), { immediate: false });
  assert.deepEqual(seen, [], "no initial duplicate notification");
  settings.set(false);
  assert.deepEqual(seen, [false], "later changes are still delivered");
  off();
  settings.set(true);
  assert.deepEqual(seen, [false], "unsubscribe stops delivery");
});

test("the default watch still replays the settled value once", async () => {
  const settings = fakeSettings(true);
  const sw = trackSwitch(settings, (values) => values.enabled);
  await new Promise((resolve) => setImmediate(resolve));
  const seen = [];
  const off = sw.watch((enabled) => seen.push(enabled));
  assert.deepEqual(seen, [true]);
  off();
});
