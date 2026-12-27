import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { hostResourcesRpc } from "../../shared/monitor/contract.ts";
import { buildSeries } from "../../shared/monitor/history.ts";

// The official RPC layer validates a handler's return value against the
// declared output schema. A payload that only looks right in TypeScript is
// still rejected at runtime, which is what left the client with no numbers.
test("a real Linux sample satisfies the declared RPC output schema", { skip: process.platform !== "linux" }, async () => {
  const { __test } = await import("../../server/monitor/sample.ts");
  const value = await __test.tick();
  assert.ok(value, "tick() produced a payload");
  const parsed = hostResourcesRpc.output.safeParse(value);
  assert.equal(parsed.success, true, parsed.success ? "" : JSON.stringify(parsed.error.issues));
  assert.ok(Number.isInteger(value.cpuWindowMs), "cpuWindowMs is whole milliseconds");
  assert.ok(value.network === null || Number.isInteger(value.network.windowMs), "network.windowMs is whole milliseconds");
});

test("fractional counter windows are rejected, so the sampler must round them", { skip: process.platform !== "linux" }, async () => {
  const { __test } = await import("../../server/monitor/sample.ts");
  const value = await __test.tick();
  assert.ok(value);
  const bad = { ...value, cpuWindowMs: value.cpuWindowMs + 0.5 };
  assert.equal(hostResourcesRpc.output.safeParse(bad).success, false);
  if (value.network) {
    const badNetwork = { ...value, network: { ...value.network, windowMs: value.network.windowMs + 0.5 } };
    assert.equal(hostResourcesRpc.output.safeParse(badNetwork).success, false);
  }
});

// The client never sees the raw payload: `useRpc` runs it through
// callPluginRpc, which awaits the daemon then validates the contract output.
// This is the exact path that silently failed while every number was "—".
test("the client-side contract decode accepts a real sample", { skip: process.platform !== "linux" }, async () => {
  const { __test } = await import("../../server/monitor/sample.ts");
  const value = await __test.tick();
  assert.ok(value);
  // callPluginRpc() in the official SDK is `contract.output.parseAsync(invoke(...))`;
  // this is that operation without the transport, which is where the client
  // decode used to throw and blank every reading.
  const decoded = await hostResourcesRpc.output.parseAsync(value);
  assert.equal(decoded.cpuWindowMs, value.cpuWindowMs);
  assert.equal(decoded.sampledAt, value.sampledAt);
  assert.equal(decoded.history.intervalMs, value.history.intervalMs);
});

// The loop's timer/ownership rules use a controlled pass and clock, so they
// need neither /proc nor a real wait; the payload contract above still runs
// against real Linux counters.
const sample = (label) => ({ sampledAt: label });

function fake() {
  let now = 1_000_000;
  let passes = 0;
  let pending = [];
  const sampler = () => {
    passes += 1;
    return new Promise((resolve) => pending.push(() => resolve(sample(`s${passes}`))));
  };
  return {
    sampler,
    clock: () => now,
    advance: (ms) => { now += ms; },
    get passes() { return passes; },
    settleAll() {
      const current = pending;
      pending = [];
      for (const resolve of current) resolve();
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

async function withLoop(run) {
  const { __test, readHostResources, stopSampler, applySettings } = await import("../../server/monitor/sample.ts");
  const control = fake();
  __test.setSampler(control.sampler);
  __test.setClock(control.clock);
  applySettings({ intervalMs: 2_000 });
  try {
    await run({ control, readHostResources, stopSampler, loop: __test.loop });
  } finally {
    stopSampler();
    __test.setSampler(null);
    __test.setClock(null);
  }
}

test("a timer that lands on a direct read skips one beat and the chain still resumes", async () => {
  mock.timers.enable({ apis: ["setTimeout"], now: 0 });
  try {
    await withLoop(async ({ control, readHostResources, loop }) => {
      // The first caller's direct pass is still running when the loop timer
      // fires: the old code returned there and never re-armed the chain.
      const first = readHostResources({}, {});
      await flush();
      assert.equal(control.passes, 1, "the direct read owns the sampler");
      assert.equal(loop().timer, true, "the loop armed its first beat");
      mock.timers.tick(2_000);
      await flush();
      assert.equal(control.passes, 1, "no overlapping pass while the direct read runs");
      assert.equal(loop().timer, true, "the skipped beat re-armed the chain");

      control.settleAll();
      await first;
      await flush();
      // The next beat samples normally.
      mock.timers.tick(2_000);
      await flush();
      assert.equal(control.passes, 2, "sampling resumed on the following beat");
      control.settleAll();
      await flush();
      assert.equal(loop().running, true);
      assert.equal(loop().timer, true);
    });
  } finally {
    mock.timers.reset();
  }
});

test("stop and restart during an in-flight pass leave exactly one timer chain", async () => {
  mock.timers.enable({ apis: ["setTimeout"], now: 0 });
  try {
    await withLoop(async ({ control, readHostResources, stopSampler, loop }) => {
      // Warm the shared payload so later reads can be served from it.
      const first = readHostResources({}, {});
      await flush();
      control.settleAll();
      await first;
      assert.equal(control.passes, 1);
      // A loop pass is in flight when the module is stopped and started.
      mock.timers.tick(2_000);
      await flush();
      assert.equal(control.passes, 2);
      stopSampler();
      assert.equal(loop().running, false);
      assert.equal(loop().timer, false);
      // The restart waits for the old pass (a 50 ms poll), then makes its own.
      const restarted = readHostResources({}, {});
      await flush();
      assert.equal(control.passes, 2, "the restart never overlaps the old pass");
      control.settleAll();
      await flush();
      // Let the restart's bounded wait observe the settled pass.
      for (let poll = 0; poll < 4 && control.passes < 3; poll += 1) {
        mock.timers.tick(50);
        await flush();
      }
      assert.equal(control.passes, 3, "the restart makes the next pass");
      control.settleAll();
      await restarted;
      await flush();
      assert.equal(loop().running, true);
      assert.equal(loop().timer, true, "exactly one pending timer after the restart");
      // One beat drives one pass: the stopped chain's late settle did not arm
      // a second timer.
      const before = control.passes;
      mock.timers.tick(2_000);
      await flush();
      assert.equal(control.passes, before + 1);
      assert.equal(loop().timer, false, "the running pass holds the only chain");
      control.settleAll();
      await flush();
      assert.equal(loop().timer, true);
    });
  } finally {
    mock.timers.reset();
  }
});

test("an idle stop still ends the loop after the grace window", async () => {
  mock.timers.enable({ apis: ["setTimeout"], now: 0 });
  try {
    await withLoop(async ({ control, readHostResources, loop }) => {
      const first = readHostResources({}, {});
      await flush();
      control.settleAll();
      await first;
      // No further demand: the next beats pass the 30 s idle window and the
      // loop stops itself instead of sampling forever.
      for (let beat = 0; beat < 20; beat += 1) {
        control.advance(2_000);
        mock.timers.tick(2_000);
        await flush();
        control.settleAll();
        await flush();
        if (!loop().running) break;
      }
      assert.equal(loop().running, false, "the loop stops without demand");
      assert.equal(loop().timer, false, "and leaves no pending timer");

      // The idle stop keeps the last payload. Once it is older than the
      // freshness window, the next caller must get a fresh pass, not that
      // stale reading.
      const before = control.passes;
      control.advance(7_000);
      const refresh = readHostResources({}, {});
      await flush();
      assert.equal(control.passes, before + 1, "a stale payload forces a fresh pass");
      control.settleAll();
      const value = await refresh;
      assert.equal(value.sampledAt, `s${before + 1}`, "the caller gets the new sample");
    });
  } finally {
    mock.timers.reset();
  }
});

test("a direct RPC pass invalidated by stopSampler commits no latest, history, disk or baseline", async () => {
  await withLoop(async ({ control, readHostResources }) => {
    const { __test } = await import("../../server/monitor/sample.ts");
    const before = __test.state();
    const pending = readHostResources({}, {});
    await flush();
    assert.equal(control.passes, 1);
    // Stop while the first pass is still in flight.
    const { stopSampler } = await import("../../server/monitor/sample.ts");
    stopSampler();
    control.settleAll();
    const value = await pending;
    assert.notEqual(value.sampledAt, "s1", "the stale pass is never returned as fresh");
    assert.deepEqual(__test.state(), before, "no stale commit after the stop");
  });
});

test("a loop pass invalidated by stopSampler does not resurrect latest or history", async () => {
  mock.timers.enable({ apis: ["setTimeout"], now: 0 });
  try {
    await withLoop(async ({ control, readHostResources }) => {
      const { __test, stopSampler } = await import("../../server/monitor/sample.ts");
      const first = readHostResources({}, {});
      await flush();
      control.settleAll();
      await first;
      const committed = __test.state();
      assert.equal(committed.latest, "s1");
      // Let the chained loop start its own pass.
      mock.timers.tick(2_000);
      await flush();
      assert.equal(control.passes, 2);
      stopSampler();
      control.settleAll();
      await flush();
      const after = __test.state();
      assert.equal(after.latest, null, "stopped state stays cleared");
      assert.deepEqual(after.history, [], "the old pass added no history point");
      assert.equal(after.baseline, false, "the old pass left no baseline");
      assert.equal(control.passes, 2, "the stale pass did not start another");
    });
  } finally {
    mock.timers.reset();
  }
});

test("a waiting direct RPC returns empty after stop even if a new generation publishes first", async () => {
  mock.timers.enable({ apis: ["setTimeout"], now: 0 });
  try {
    await withLoop(async ({ control, readHostResources }) => {
      const { stopSampler, __test } = await import("../../server/monitor/sample.ts");
      // Loop pass in flight; a direct RPC waits on it.
      const first = readHostResources({}, {});
      await flush();
      control.settleAll();
      await first;
      mock.timers.tick(2_000);
      await flush();
      assert.equal(control.passes, 2, "loop pass in flight");
      control.advance(6_001);
      let waiting = true;
      const waiter = readHostResources({}, {}).then((value) => {
        waiting = false;
        return value;
      });
      await flush();
      assert.equal(waiting, true, "the caller is waiting on the in-flight sample");
      stopSampler();
      control.settleAll();
      await flush();
      const fresh = readHostResources({}, {});
      await flush();
      assert.equal(control.passes, 3);
      control.settleAll();
      const value = await fresh;
      assert.equal(value.sampledAt, "s3");
      mock.timers.tick(50);
      const abandoned = await waiter;
      assert.equal(abandoned.cpuPercent, null, "the old caller gets an empty reading");
      assert.notEqual(abandoned.sampledAt, "s3");
      assert.equal(control.passes, 3, "the old caller starts no sample");
      assert.equal(__test.loop().running, true);
    });
  } finally {
    mock.timers.reset();
  }
});

test("tick itself refuses to commit when its generation predicate turns false", async () => {
  const { __test, stopSampler } = await import("../../server/monitor/sample.ts");
  stopSampler();
  const before = __test.state();
  const value = await __test.tick(() => false);
  assert.equal(value, null);
  assert.deepEqual(__test.state(), before, "no latest, history, disk or baseline from a stale tick");
});


const DISK_BASE = Date.UTC(2030, 0, 1);
const diskEntry = (used, available) => [{
  mountPoint: "/",
  source: "/dev/sda1",
  fstype: "ext4",
  totalBytes: used + available,
  usedBytes: used,
  availableBytes: available,
  percent: (100 * used) / (used + available),
}];
const systemDisk = (used, available) => ({
  blocks: used + available,
  bfree: available,
  bavail: available,
  bsize: 1,
});

test("disk refresh runs every 30 s, reuses its reading between passes and records a step curve", async () => {
  mock.timers.enable({ apis: ["Date"], now: DISK_BASE });
  const { __test, stopSampler } = await import("../../server/monitor/sample.ts");
  stopSampler();
  let mono = 10_000;
  __test.setClock(() => mono);
  let localCalls = 0;
  let rootCalls = 0;
  let used = 25;
  __test.setDiskReaders({
    readLocalDisks: async () => {
      localCalls += 1;
      return diskEntry(used, 100 - used);
    },
    readSystemDisk: async () => {
      rootCalls += 1;
      return systemDisk(used, 100 - used);
    },
  });
  try {
    const first = await __test.tick();
    assert.ok(first, "the first tick produced a sample");
    assert.equal(first.diskTotal?.percent, 25);
    assert.equal(first.diskStale, false);
    assert.equal(first.history.samples.at(-1).diskPercent, 25);
    assert.equal(localCalls, 1);
    assert.equal(rootCalls, 1);

    used = 40;
    mono += 2_000;
    mock.timers.tick(2_000);
    const carried = await __test.tick();
    assert.ok(carried);
    assert.equal(localCalls, 1, "the 2 s pass must not repeat local statfs");
    assert.equal(rootCalls, 1, "the 2 s pass must not repeat the root statfs");
    assert.equal(carried.diskTotal?.percent, 25, "the last disk reading is carried between refreshes");
    assert.equal(carried.diskStale, false);
    assert.equal(carried.history.samples.at(-1).diskPercent, 25, "the carried value stays a step curve in history");

    mono += 28_000;
    mock.timers.tick(28_000);
    const refreshed = await __test.tick();
    assert.ok(refreshed);
    assert.equal(localCalls, 2, "the next 30 s pass refreshes disks");
    assert.equal(rootCalls, 2);
    assert.equal(refreshed.diskTotal?.percent, 40);
    assert.equal(refreshed.diskStale, false);
    assert.equal(refreshed.history.samples.at(-1).diskPercent, 40);
    assert.equal(hostResourcesRpc.output.safeParse(refreshed).success, true);

    const withoutFlag = { ...refreshed };
    delete withoutFlag.diskStale;
    assert.equal(hostResourcesRpc.output.safeParse(withoutFlag).success, false, "diskStale is part of the output contract");
    assert.equal(hostResourcesRpc.output.safeParse({ ...refreshed, diskStale: "yes" }).success, false);
  } finally {
    stopSampler();
    __test.setDiskReaders(null);
    __test.setClock(null);
    mock.timers.reset();
  }
});

test("a failed disk refresh marks reused figures stale, breaks history, and recovers on a later pass", async () => {
  mock.timers.enable({ apis: ["Date"], now: DISK_BASE });
  const { __test, stopSampler } = await import("../../server/monitor/sample.ts");
  stopSampler();
  let mono = 20_000;
  __test.setClock(() => mono);
  let localCalls = 0;
  let rootCalls = 0;
  let failing = false;
  let used = 25;
  __test.setDiskReaders({
    readLocalDisks: async () => {
      localCalls += 1;
      if (failing) throw new Error("local disk read failed");
      return diskEntry(used, 100 - used);
    },
    readSystemDisk: async () => {
      rootCalls += 1;
      if (failing) throw new Error("system disk read failed");
      return systemDisk(used, 100 - used);
    },
  });
  try {
    const first = await __test.tick();
    assert.ok(first);
    assert.equal(first.diskTotal?.percent, 25);
    assert.equal(first.diskStale, false);

    failing = true;
    mono += 30_000;
    mock.timers.tick(30_000);
    const failed = await __test.tick();
    assert.ok(failed);
    assert.equal(localCalls, 2);
    assert.equal(rootCalls, 2);
    assert.equal(failed.diskTotal?.percent, 25, "the last good disk figures are kept");
    assert.equal(failed.diskStale, true, "kept figures are marked stale");
    assert.equal(failed.history.samples.at(-1).diskPercent, null, "a failed refresh is a gap in disk history");
    assert.equal(hostResourcesRpc.output.safeParse(failed).success, true);

    mono += 2_000;
    mock.timers.tick(2_000);
    const stillStale = await __test.tick();
    assert.ok(stillStale);
    assert.equal(localCalls, 2, "a carried stale pass does not probe disks again");
    assert.equal(rootCalls, 2);
    assert.equal(stillStale.diskTotal?.percent, 25);
    assert.equal(stillStale.diskStale, true);
    assert.equal(stillStale.history.samples.at(-1).diskPercent, null);

    mono += 28_000;
    mock.timers.tick(28_000);
    const failedAgain = await __test.tick();
    assert.ok(failedAgain);
    assert.equal(localCalls, 3);
    assert.equal(rootCalls, 3);
    assert.equal(failedAgain.diskTotal?.percent, 25);
    assert.equal(failedAgain.diskStale, true);
    assert.equal(failedAgain.history.samples.at(-1).diskPercent, null);

    failing = false;
    used = 60;
    mono += 30_000;
    mock.timers.tick(30_000);
    const recovered = await __test.tick();
    assert.ok(recovered);
    assert.equal(localCalls, 4);
    assert.equal(rootCalls, 4);
    assert.equal(recovered.diskTotal?.percent, 60);
    assert.equal(recovered.diskStale, false);
    assert.equal(recovered.history.samples.at(-1).diskPercent, 60);

    const samples = recovered.history.samples;
    assert.deepEqual(samples.slice(1, -1).map((point) => point.diskPercent), [null, null, null], "failed and carried passes stay missing");
    const runs = buildSeries(samples, (point) => point.diskPercent, Date.parse(recovered.sampledAt), undefined, 45_000);
    assert.deepEqual(runs.map((run) => run.map((point) => point.v)), [[25], [60]], "the disk curve breaks across the failed refresh and resumes after recovery");
  } finally {
    stopSampler();
    __test.setDiskReaders(null);
    __test.setClock(null);
    mock.timers.reset();
  }
});
