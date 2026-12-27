import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cacheReadingFor,
  carryUsageRead,
  formatCacheRate,
  formatCoverage,
  formatSpeedSampleCount,
  formatSpeedSampleDuration,
  formatTokenPair,
  missingCacheReason,
  latestCacheSample,
  metricFirstTokenMs,
  observeTurn,
  parseMetricDuration,
  sessionKindOf,
  summarizeFreshSamples,
  summarizeLatestSamples,
} from "../../shared/metrics/metrics.ts";

test("recent samples sum token counts, including cache reads in total input", () => {
  const smaller = latestCacheSample("codex", { inputTokens: 100, cachedInputTokens: 80 });
  const larger = latestCacheSample("codex", { inputTokens: 900, cachedInputTokens: 0 });
  assert.deepEqual(summarizeLatestSamples([smaller, null, larger]), {
    covered: 2,
    input: 1_000,
    cached: 80,
    rate: 0.08,
  });
  assert.equal(summarizeLatestSamples([larger]).rate, 0);
});

test("unknown scope, missing counts, and invalid denominators have no rate", () => {
  const samples = [
    latestCacheSample("codex", null),
    latestCacheSample("codex", { inputTokens: 100 }),
    latestCacheSample("codex", { cachedInputTokens: 1 }),
    latestCacheSample("codex", { inputTokens: 0, cachedInputTokens: 0 }),
    latestCacheSample("codex", { inputTokens: 50, cachedInputTokens: 51 }),
    latestCacheSample("codex", { inputTokens: 50, cachedInputTokens: -1 }),
    latestCacheSample("codex", { inputTokens: Infinity, cachedInputTokens: 1 }),
    latestCacheSample("pi", { inputTokens: 100, cachedInputTokens: 50 }),
    latestCacheSample("claude", { inputTokens: 100, cachedInputTokens: 50 }),
  ];
  assert.deepEqual(samples, Array(samples.length).fill(null));
  assert.deepEqual(summarizeLatestSamples(samples), { covered: 0, input: 0, cached: 0, rate: null });
});

test("provider aliases use the Codex cache basis only with a Codex adapter marker", () => {
  const usage = { inputTokens: 100, cachedInputTokens: 40 };
  const cchp = latestCacheSample("cchp", usage, "codex");
  const gdr = latestCacheSample("gdr", usage, "codex");
  const unknown = latestCacheSample("unknown", usage);
  assert.deepEqual(summarizeLatestSamples([cchp, gdr, unknown]), {
    covered: 2,
    input: 200,
    cached: 80,
    rate: 0.4,
  });
  assert.equal(latestCacheSample("cchp", usage), null);
  assert.equal(latestCacheSample("unknown", usage, "claude"), null);
  assert.equal(latestCacheSample("unknown", usage, { provider: "codex" }), null);
});

const empty = { active: null, last: null };
const start = { kind: "start", turnId: "a", timestamp: 1_000 };
const assistant = { kind: "assistant", turnId: "a", timestamp: 1_120, visible: true };
const complete = { kind: "completed", turnId: "a", timestamp: 3_000, outputTokens: 240 };

test("timing uses the first visible assistant text and matching whole turn only", () => {
  const result = [
    start,
    { ...assistant, turnId: "other", timestamp: 1_050 },
    assistant,
    { ...assistant, timestamp: 1_300 },
    { ...complete, turnId: "other" },
    complete,
    complete,
  ].reduce(observeTurn, empty);
  assert.deepEqual(result.last, {
    turnId: "a",
    firstVisibleMs: 120,
    elapsedMs: 2_000,
    outcome: "completed",
    outputPerSecond: 120,
    providerFirstTokenMs: null,
  });
});

test("observation gaps and missing output do not become measurements", () => {
  assert.deepEqual([assistant, complete].reduce(observeTurn, empty), empty);
  assert.deepEqual([start, assistant, { kind: "gap" }, complete].reduce(observeTurn, empty), empty);
  assert.deepEqual([start, assistant, complete, { kind: "replacement" }].reduce(observeTurn, empty), empty);
  assert.deepEqual([start, { ...complete, outputTokens: null }].reduce(observeTurn, empty).last, {
    turnId: "a",
    firstVisibleMs: null,
    elapsedMs: 2_000,
    outcome: "completed",
    outputPerSecond: null,
    providerFirstTokenMs: null,
  });
});

test("blank, whitespace-only, and non-assistant items are not the first visible text", () => {
  const blanks = [
    { kind: "assistant", turnId: "a", timestamp: 1_050, visible: false },
    { kind: "assistant", turnId: "a", timestamp: 1_060, visible: false },
    assistant,
  ];
  const result = [start, ...blanks].reduce(observeTurn, empty);
  assert.equal(result.active.firstAssistantAt, 1_120);
  assert.equal(result.last, null);
});

test("a completed turn keeps its rollout-independent timing only", () => {
  const result = [start, assistant, complete].reduce(observeTurn, empty);
  assert.equal("startedAt" in result.last, false);
  assert.equal("endedAt" in result.last, false);
});

test("the SDK TTFT metric is read back from Paseo's formatted duration", () => {
  assert.equal(parseMetricDuration("<0.1s"), 0);
  assert.equal(parseMetricDuration("1.2s"), 1_200);
  assert.equal(parseMetricDuration("1m 5s"), 65_000);
  assert.equal(parseMetricDuration("fast"), null);
  assert.equal(metricFirstTokenMs([{ label: "Elapsed", value: "9.0s" }, { label: "TTFT", value: "0.8s" }]), 800);
  assert.equal(metricFirstTokenMs(undefined), null);
});

test("a completed Claude turn carries the provider first token into the measurement", () => {
  const empty = { active: null, last: null };
  const result = [
    { kind: "start", turnId: "a", timestamp: 1_000 },
    { kind: "completed", turnId: "a", timestamp: 3_000, outputTokens: 100, providerFirstTokenMs: 700 },
  ].reduce(observeTurn, empty);
  assert.equal(result.last.providerFirstTokenMs, 700);
  assert.equal(result.last.outputPerSecond, 50);
});

test("custom providers are classified by the adapter marker", () => {
  assert.equal(sessionKindOf("claude-cchp", "claude"), "claude");
  assert.equal(sessionKindOf("cchp", "codex"), "codex");
  assert.equal(sessionKindOf("claude"), "claude");
  assert.equal(sessionKindOf("opencode", "opencode"), null);
});

test("cache read / total input share one decimal unit chosen by the larger count", () => {
  const million = formatTokenPair(134_200_000, 136_400_000);
  assert.equal(million.unit, "M");
  assert.equal(million.left.text, "134.2");
  assert.equal(million.right.text, "136.4");
  assert.equal(million.left.exact, "134,200,000");

  const thousand = formatTokenPair(438_200, 443_200);
  assert.equal(thousand.unit, "K");
  assert.equal(thousand.left.text, "438.2");
  assert.equal(thousand.right.text, "443.2");

  // Below 1000 both stay raw integers, and the pair never gains a unit.
  const small = formatTokenPair(12, 640);
  assert.equal(small.unit, "");
  assert.equal(small.left.text, "12");
  assert.equal(small.right.text, "640");

  // A real zero is 0, not a dash; null stays absent.
  const zero = formatTokenPair(0, 1_200_000);
  assert.equal(zero.left.text, "0.0");
  assert.equal(formatTokenPair(null, 1_200_000).left.text, "—");
  assert.equal(formatTokenPair(null, null).right.exact, null);

  // A real but tiny count next to a large one is never silently "0.0".
  const tiny = formatTokenPair(42, 136_400_000);
  assert.equal(tiny.left.text, "<0.1");
  assert.equal(tiny.left.belowPrecision, true);
  assert.equal(tiny.left.exact, "42");

  // Rounding at the boundary keeps one decimal and a shared unit.
  assert.equal(formatTokenPair(999_950, 999_960).right.text, "1000.0");
});

test("a gone session never borrows a cached Claude sample", () => {
  const claude = { input: 1000, cached: 900 };
  // Regression: a left/archived session must not reappear through the still
  // loaded cumulative Claude transcript map.
  assert.deepEqual(cacheReadingFor({ cacheSample: null, state: "gone" }, claude), { sample: null, stale: false, source: null });
  // A transient failure keeps only its own carried snapshot, marked stale.
  const own = { input: 400, cached: 100 };
  assert.deepEqual(cacheReadingFor({ cacheSample: own, state: "stale" }, claude, true), { sample: own, stale: true, source: "live" });
  // A sample read on this pass outranks a live value carried from an earlier
  // pass, even when that old live value still exists.
  assert.deepEqual(cacheReadingFor({ cacheSample: own, state: "stale" }, claude), { sample: claude, stale: false, source: "rollout" });
  // A fresh live sample wins; the roll-out sample fills in only without one.
  assert.deepEqual(cacheReadingFor({ cacheSample: own, state: "fresh" }, claude), { sample: own, stale: false, source: "live" });
  assert.deepEqual(cacheReadingFor({ cacheSample: null, state: "fresh" }, claude), { sample: claude, stale: false, source: "rollout" });
});

test("coverage counts only this pass's fresh samples", () => {
  const fresh = { input: 100, cached: 80 };
  const old = { input: 900, cached: 100 };
  const readings = [
    { sample: fresh, stale: false },
    { sample: old, stale: true },
    { sample: null, stale: false },
  ];
  // The stale row stays visible but cannot enlarge coverage or totals.
  assert.deepEqual(summarizeFreshSamples(readings), { covered: 1, input: 100, cached: 80, rate: 0.8 });
  assert.deepEqual(carryUsageRead(undefined), { value: null, state: "failed" });
  assert.deepEqual(carryUsageRead({ usage: null }), { value: { usage: null }, state: "stale" });
});

test("a Claude sample kept across a refresh is old, not fresh coverage", () => {
  const claude = { input: 1000, cached: 600 };
  // Pending or a transient cumulative failure: the remembered sample is shown
  // for this exact scope, but it is marked old.
  assert.deepEqual(cacheReadingFor(undefined, claude, true), { sample: claude, stale: true, source: "rollout" });
  // A fresh cumulative pass is not old.
  assert.deepEqual(cacheReadingFor(undefined, claude, false), { sample: claude, stale: false, source: "rollout" });
  // Gone beats every source, even a remembered Claude sample.
  assert.deepEqual(cacheReadingFor({ cacheSample: null, state: "gone" }, claude, true), { sample: null, stale: false, source: null });
});

test("the latest live snapshot wins over a roll-out fallback, and 0% cache is real", () => {
  const fresh = { input: 1_000, cached: 800 };
  const rollout = { input: 120, cached: 0 };
  // Live first: a mismatch between the two is expected, and live is authoritative.
  assert.deepEqual(cacheReadingFor({ cacheSample: fresh, state: "fresh" }, rollout), {
    sample: fresh, stale: false, source: "live",
  });
  // The roll-out figure is only a fallback for a session with no live snapshot.
  assert.deepEqual(cacheReadingFor({ cacheSample: null, state: "fresh" }, rollout), {
    sample: rollout, stale: false, source: "rollout",
  });
  // A fresh historical sample beats a live snapshot marked stale by a failed
  // refresh; the stale live value is newer only within its own source.
  assert.deepEqual(cacheReadingFor({ cacheSample: fresh, state: "stale" }, rollout), {
    sample: rollout, stale: false, source: "rollout",
  });
  // Both stale: keep the live value, then the historical one only if no live.
  assert.deepEqual(cacheReadingFor({ cacheSample: fresh, state: "stale" }, rollout, true), {
    sample: fresh, stale: true, source: "live",
  });
  assert.deepEqual(cacheReadingFor({ cacheSample: null, state: "fresh" }, rollout, true), {
    sample: rollout, stale: true, source: "rollout",
  });
  // A real zero cache reads as 0.0%, never as a missing sample.
  assert.equal(formatCacheRate(rollout.cached / rollout.input), "0.0%");
  assert.equal(summarizeLatestSamples([rollout]).covered, 1);
  // With neither source there is no sample and no invented rate.
  assert.deepEqual(cacheReadingFor({ cacheSample: null, state: "fresh" }, null), {
    sample: null, stale: false, source: null,
  });
});

test("an active and a closed session explain a missing sample differently", () => {
  assert.equal(missingCacheReason("closed"), "会话已关闭，本轮未读到最近一次用量");
  assert.match(missingCacheReason("running"), /本轮尚未读到可用的用量快照/);
  // The generic answer never turns a missing sample into a percentage.
  assert.match(missingCacheReason("idle"), /不计为 0%/);
  // Missing-sample copy describes this pass only: no storage terms, no claim
  // that history is absent, and no promise about a later reading.
  for (const status of ["closed", "running", "error", "idle", undefined]) {
    assert.doesNotMatch(missingCacheReason(status), /rolled|last_token_usage|下一轮|下一次|结束后会有|历史/);
  }
});

test("zero cumulative coverage is not drawn as 0 / 0 and a real zero hit stays 0.0%", () => {
  assert.equal(formatCacheRate(0), "0.0%");
  assert.equal(formatCoverage(0, 0), "—");
  assert.equal(formatCoverage(0, 3), "—");
  assert.equal(formatCoverage(null, 3), "—");
  assert.equal(formatCoverage(2, 3), "覆盖 2 / 3");
});

test("cumulative duration and output are speed-sample values only", () => {
  assert.equal(formatSpeedSampleDuration(0, 0), "—");
  assert.equal(formatSpeedSampleCount(0, 0), "—");
  assert.equal(formatSpeedSampleDuration(null, 1), "—");
  assert.equal(formatSpeedSampleCount(null, 1), "—");
  assert.equal(formatSpeedSampleDuration(10_000, 1), "10 秒");
  assert.equal(formatSpeedSampleCount(600, 1), "600");
});
