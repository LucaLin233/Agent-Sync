export interface ReportedUsage {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  contextWindowUsedTokens?: number;
  contextWindowMaxTokens?: number;
}

export interface CacheSample {
  input: number;
  cached: number;
}

export function tokenCount(value: number | undefined): number | null {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** In 0.17.1, Codex reports its latest request. Its input already includes cache reads. */
export function latestCacheSample(
  provider: string,
  usage: ReportedUsage | null | undefined,
  persistenceProvider?: unknown,
): CacheSample | null {
  if (provider !== "codex" && persistenceProvider !== "codex") return null;
  const input = tokenCount(usage?.inputTokens);
  const cached = tokenCount(usage?.cachedInputTokens);
  if (input === null || input === 0 || cached === null || cached > input) return null;
  return { input, cached };
}

/** The native runtime behind an agent; custom providers keep the adapter marker. */
export function sessionKindOf(provider: unknown, persistenceProvider?: unknown): "codex" | "claude" | null {
  if (provider === "codex" || persistenceProvider === "codex") return "codex";
  if (provider === "claude" || persistenceProvider === "claude") return "claude";
  return null;
}

export interface CacheSummary {
  input: number;
  cached: number;
  covered: number;
  rate: number | null;
}

const cachePercent = new Intl.NumberFormat("zh-CN", {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** The one format shared by the panel and the composer pill. */
export function formatCacheRate(rate: number | null | undefined): string {
  return rate === null || rate === undefined || !Number.isFinite(rate) ? "—" : cachePercent.format(rate);
}

/** How the latest pass obtained one session's usage snapshot. */
export type UsageReadState = "fresh" | "stale" | "failed" | "gone";

/**
 * A transient read failure may reuse the last snapshot, but it is marked stale
 * and never counts as this pass's coverage. No snapshot at all stays failed
 * instead of becoming a zero or an empty reading. A session that left or was
 * archived is "gone": a real absence that must not replay an old row.
 */
export function carryUsageRead<T>(previous: T | undefined): { value: T | null; state: "stale" | "failed" } {
  return previous === undefined ? { value: null, state: "failed" } : { value: previous, state: "stale" };
}

/** One visible session's latest cache sample, plus whether it is stale. */
export interface CacheReading {
  sample: CacheSample | null;
  stale: boolean;
  /**
   * Where the sample came from: the live reported usage, or the same rollout's
   * newest last_token_usage (a closed Codex session's last real request).
   */
  source: "live" | "rollout" | null;
}

/** Why a visible, readable session has no cache sample at all. */
export function missingCacheReason(status: string | undefined): string {
  if (status === "running") return "本轮尚未读到可用的用量快照。";
  if (status === "closed") return "会话已关闭，本轮未读到最近一次用量";
  if (status === "error") return "本轮未读到用量快照；不计为 0%，也不使用累计率替代。";
  return "本轮未读到用量快照；不计为 0%，也不使用累计率替代。";
}

/**
 * Pick one row's cache reading. A session that left, was archived or moved is a
 * real absence and gets no sample at all, not even a still-cached Claude
 * transcript reading. Priority is by freshness, then source: this pass's live
 * sample, this pass's historical sample, a live sample carried from an earlier
 * pass (stale), and finally a historical sample from an earlier pass (stale).
 */
export function cacheReadingFor(
  snapshot: { cacheSample: CacheSample | null; state: UsageReadState } | undefined,
  /**
   * The newest per-request sample from the same rollout (Codex) or transcript
   * (Claude), keyed by this exact session. Never the cumulative rate.
   */
  cumulativeSample: CacheSample | null,
  /** The cumulative sample is the last successful cumulative pass, not this one. */
  cumulativeStale = false,
): CacheReading {
  if (snapshot?.state === "gone") return { sample: null, stale: false, source: null };
  // This pass's live usage is authoritative over every fallback.
  if (snapshot?.state === "fresh" && snapshot.cacheSample) {
    return { sample: snapshot.cacheSample, stale: false, source: "live" };
  }
  // A sample read on this pass is newer than a live snapshot carried from an
  // earlier pass; only freshness decides between the two sources.
  if (cumulativeSample && !cumulativeStale) {
    return { sample: cumulativeSample, stale: false, source: "rollout" };
  }
  if (snapshot?.cacheSample) {
    return { sample: snapshot.cacheSample, stale: true, source: "live" };
  }
  if (cumulativeSample) {
    return { sample: cumulativeSample, stale: true, source: "rollout" };
  }
  return { sample: null, stale: false, source: null };
}

/**
 * Coverage and totals count only this pass's fresh samples. A stale row stays
 * visible in its own row, but it cannot inflate the shared coverage figure.
 */
export function summarizeFreshSamples(readings: readonly CacheReading[]): CacheSummary {
  return summarizeLatestSamples(readings.map((reading) => (reading.stale ? null : reading.sample)));
}

/** One latest sample per conversation. Repeated snapshots are never added over time. */
export function summarizeLatestSamples(samples: readonly (CacheSample | null)[]): CacheSummary {
  let input = 0;
  let cached = 0;
  let covered = 0;
  for (const sample of samples) {
    if (sample === null) continue;
    input += sample.input;
    cached += sample.cached;
    covered += 1;
  }
  return {
    input,
    cached,
    covered,
    rate: input > 0 && Number.isSafeInteger(input) ? cached / input : null,
  };
}

export type TurnSignal =
  | { kind: "start" | "failed" | "canceled"; turnId: string; timestamp: number }
  | { kind: "assistant"; turnId: string; timestamp: number; visible: boolean }
  | { kind: "completed"; turnId: string; timestamp: number; outputTokens: number | null; providerFirstTokenMs?: number | null }
  | { kind: "gap" }
  | { kind: "replacement" };

export interface TurnMeasurement {
  turnId: string;
  /** First assistant event with non-blank visible text; never a provider TTFT. */
  firstVisibleMs: number | null;
  elapsedMs: number;
  outcome: "completed" | "failed" | "canceled";
  /** Only when that same turn reported a usable output count (Claude). */
  outputPerSecond: number | null;
  /** The provider's own first-token time for this turn (Claude SDK `TTFT`), if reported. */
  providerFirstTokenMs: number | null;
}

/**
 * Reads Paseo's formatted turn duration metric back into milliseconds:
 * "<0.1s", "1.2s" (tenths) or "1m 5s". Anything else is not a reading.
 */
export function parseMetricDuration(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "<0.1s") return 0;
  let match = /^(\d+(?:\.\d+)?)s$/.exec(text);
  if (match) return Math.round(Number(match[1]) * 1_000);
  match = /^(\d+)m (\d+)s$/.exec(text);
  if (match) return (Number(match[1]) * 60 + Number(match[2])) * 1_000;
  return null;
}

/** The "TTFT" entry of a turn's metrics, in milliseconds. */
export function metricFirstTokenMs(metrics: unknown): number | null {
  if (!Array.isArray(metrics)) return null;
  for (const metric of metrics) {
    if (metric && typeof metric === "object" && (metric as { label?: unknown }).label === "TTFT") {
      return parseMetricDuration((metric as { value?: unknown }).value);
    }
  }
  return null;
}

export interface TurnObservation {
  active: { id: string; startedAt: number; firstAssistantAt: number | null } | null;
  last: TurnMeasurement | null;
}

export function observeTurn(state: TurnObservation, signal: TurnSignal): TurnObservation {
  switch (signal.kind) {
    case "gap":
      return { ...state, active: null };
    case "replacement":
      return { active: null, last: null };
  }
  if (!Number.isFinite(signal.timestamp)) return state;
  const active = state.active;
  if (signal.kind === "start") {
    if (active?.id === signal.turnId || state.last?.turnId === signal.turnId) return state;
    return {
      ...state,
      active: { id: signal.turnId, startedAt: signal.timestamp, firstAssistantAt: null },
    };
  }
  if (active?.id !== signal.turnId) return state;
  if (signal.kind === "assistant") {
    if (active.firstAssistantAt !== null || signal.timestamp < active.startedAt) return state;
    // Only a boolean projection of the item text is kept; the message text
    // itself never enters observation state.
    if (!signal.visible) return state;
    return { ...state, active: { ...active, firstAssistantAt: signal.timestamp } };
  }
  if (signal.timestamp < (active.firstAssistantAt ?? active.startedAt)) {
    return { ...state, active: null };
  }
  const elapsedMs = signal.timestamp - active.startedAt;
  const outputPerSecond = signal.kind === "completed" && signal.outputTokens !== null && elapsedMs > 0
    ? signal.outputTokens * 1_000 / elapsedMs
    : null;
  return {
    active: null,
    last: {
      turnId: signal.turnId,
      firstVisibleMs: active.firstAssistantAt === null
        ? null
        : active.firstAssistantAt - active.startedAt,
      elapsedMs,
      outcome: signal.kind,
      outputPerSecond,
      providerFirstTokenMs: signal.kind === "completed" ? signal.providerFirstTokenMs ?? null : null,
    },
  };
}

/** Tokens per second from one turn's output count and whole-turn duration. */
export function tokensPerSecond(
  outputTokens: number | null | undefined,
  elapsedMs: number | null | undefined,
): number | null {
  if (outputTokens === null || outputTokens === undefined || !Number.isSafeInteger(outputTokens) || outputTokens < 0) return null;
  if (elapsedMs === null || elapsedMs === undefined || !Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;
  return outputTokens * 1_000 / elapsedMs;
}

const speedFormat = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** The exact one-decimal number used by panel headlines and tooltips. */
export function formatTokenSpeedNumber(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "—" : speedFormat.format(value);
}

/** One decimal, shared by the panel details, tooltip and composer pill. */
export function formatTokenSpeed(value: number | null | undefined, unit: "short" | "full" = "short"): string {
  const formatted = formatTokenSpeedNumber(value);
  return formatted === "—" ? formatted : formatted + (unit === "full" ? " token/s" : " t/s");
}

/**
 * The composer pill's cumulative cache reading. It is never filled from any
 * other basis: `unavailable` carries why the reading is missing, and `loading`
 * means the read is still in flight. `ready` with a null rate is a finished
 * read that found no valid snapshot, which is distinct from zero.
 */
export type PillCacheBasis =
  | { kind: "loading" }
  | { kind: "unavailable"; reason: string }
  | { kind: "ready"; rate: number | null };

function pillRateText(slot: PillCacheBasis): string {
  if (slot.kind === "loading") return "…";
  if (slot.kind === "unavailable") return "—";
  return formatCacheRate(slot.rate);
}

function pillTitleText(slot: PillCacheBasis, label: string, missing: string): string {
  if (slot.kind === "loading") return label + " …";
  if (slot.kind === "unavailable") return label + " —（" + slot.reason + "）";
  const rate = formatCacheRate(slot.rate);
  return rate === "—" ? label + " —（" + missing + "）" : label + " " + rate;
}

/**
 * Visible composer-pill label: "98.9%". The host keeps it on one line and
 * the label shows only the cumulative rate from the cumulative RPC, using the
 * same one-decimal percent format as the panel. The recent sample stays in the
 * panel, so it never appears here or stands in for a missing cumulative rate.
 */
export function formatPillLabel(cumulative: PillCacheBasis): string {
  return pillRateText(cumulative);
}

/** Full tooltip: open action, the cumulative cache base, and why it is missing. */
export function formatPillTitle(cumulative: PillCacheBasis): string {
  return "打开工作区用量 · "
    + pillTitleText(cumulative, "当前 provider 会话缓存", "尚无有效累计快照");
}

const countFormat = new Intl.NumberFormat("zh-CN");
const secondsFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

export function formatTokenCount(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isSafeInteger(value) ? "—" : countFormat.format(value);
}

export interface TokenPairValue {
  /** Abbreviated or raw text without a unit. */
  text: string;
  /** "K" or "M" in decimal units, empty when the raw count is shown. */
  unit: string;
  /** Full grouped integer for the exact-value affordance; null when absent. */
  exact: string | null;
  /** True when `text` is a deliberate "<0.1" stand-in and must be explained. */
  belowPrecision: boolean;
}

export interface TokenPairDisplay {
  left: TokenPairValue;
  right: TokenPairValue;
  /** One shared unit chosen by the larger of the two counts. */
  unit: string;
}

function tokenPairValue(value: number | null | undefined, scale: number, unit: string): TokenPairValue {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) {
    return { text: "—", unit: "", exact: null, belowPrecision: false };
  }
  const exact = countFormat.format(Math.round(value));
  if (scale === 1) return { text: exact, unit: "", exact, belowPrecision: false };
  const scaled = value / scale;
  if (value > 0 && scaled < 0.05) {
    // A real but tiny count must not read as 0 next to a large partner.
    return { text: "<0.1", unit, exact, belowPrecision: true };
  }
  return { text: scaled.toFixed(1), unit, exact, belowPrecision: false };
}

/**
 * A cache-read / total-input pair shares one decimal unit chosen by the larger
 * count, as the artboard does (`134.2 M / 136.4 M`). Below 1000 both stay raw
 * integers, so a small pair never gains a fake decimal; a real zero stays "0"
 * and a missing value stays an em dash. The exact integer always travels with
 * the value for the panel's exact-count affordance.
 */
export function formatTokenPair(left: number | null | undefined, right: number | null | undefined): TokenPairDisplay {
  const usable = [left, right].filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0);
  const largest = usable.length > 0 ? Math.max(...usable) : 0;
  const [scale, unit] = largest >= 1_000_000 ? [1_000_000, "M"] : largest >= 1_000 ? [1_000, "K"] : [1, ""];
  return {
    left: tokenPairValue(left, scale, unit),
    right: tokenPairValue(right, scale, unit),
    unit,
  };
}

export function formatDurationMs(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return "—";
  return value < 1_000 ? countFormat.format(value) + " ms" : secondsFormat.format(value / 1_000) + " 秒";
}

/** Cumulative coverage is meaningful only with a positive covered/total pair. */
export function formatCoverage(covered: number | null | undefined, eligible: number | null | undefined): string {
  if (
    covered === null || covered === undefined ||
    eligible === null || eligible === undefined ||
    !Number.isSafeInteger(covered) || !Number.isSafeInteger(eligible) ||
    covered <= 0 || eligible <= 0
  ) return "—";
  return "覆盖 " + covered + " / " + eligible;
}

/** Whole-turn elapsed is a speed-sample value; no samples means no value. */
export function formatSpeedSampleDuration(elapsedMs: number | null | undefined, speedSamples: number | null | undefined): string {
  if (!speedSamples || speedSamples <= 0 || elapsedMs === null || elapsedMs === undefined) return "—";
  return formatDurationMs(elapsedMs);
}

/** Output tokens in the same bucket; no samples means no value. */
export function formatSpeedSampleCount(outputTokens: number | null | undefined, speedSamples: number | null | undefined): string {
  if (!speedSamples || speedSamples <= 0 || outputTokens === null || outputTokens === undefined) return "—";
  return formatTokenCount(outputTokens);
}

/** A completed turn selected only by its own completion time. */
export interface CompletedTurnSample {
  completedAt: number;
  outputTokens: number | null;
  elapsedMs: number | null;
  firstTokenMs: number | null;
}

/** Newer wins even without a speed; an older faster turn never displaces it. */
export function latestCompletedTurn(
  current: CompletedTurnSample | null,
  candidate: CompletedTurnSample | null,
): CompletedTurnSample | null {
  if (!candidate) return current;
  if (!current || candidate.completedAt > current.completedAt) return candidate;
  return current;
}

/** Constant-space sums with independent denominators for speed and first token. */
export interface TurnTotals {
  /** Successful turns with a sane start and completion boundary. */
  completed: number;
  /** Turns contributing to the weighted speed (output delta and a positive duration). */
  speedSamples: number;
  outputTokens: number;
  elapsedMs: number;
  /** Turns with a reported first-token time, independent of output availability. */
  firstTokenSamples: number;
  firstTokenTotalMs: number;
}

export function emptyTurnTotals(): TurnTotals {
  return {
    completed: 0,
    speedSamples: 0,
    outputTokens: 0,
    elapsedMs: 0,
    firstTokenSamples: 0,
    firstTokenTotalMs: 0,
  };
}

export function addTurn(totals: TurnTotals, turn: CompletedTurnSample): TurnTotals {
  const output = turn.outputTokens;
  const elapsed = turn.elapsedMs;
  const canWeight = output !== null && elapsed !== null && elapsed > 0;
  return {
    completed: totals.completed + 1,
    speedSamples: totals.speedSamples + (canWeight ? 1 : 0),
    outputTokens: totals.outputTokens + (canWeight ? output : 0),
    elapsedMs: totals.elapsedMs + (canWeight ? elapsed : 0),
    firstTokenSamples: totals.firstTokenSamples + (turn.firstTokenMs !== null ? 1 : 0),
    firstTokenTotalMs: totals.firstTokenTotalMs + (turn.firstTokenMs ?? 0),
  };
}

export function mergeTurnTotals(left: TurnTotals, right: TurnTotals): TurnTotals {
  return {
    completed: left.completed + right.completed,
    speedSamples: left.speedSamples + right.speedSamples,
    outputTokens: left.outputTokens + right.outputTokens,
    elapsedMs: left.elapsedMs + right.elapsedMs,
    firstTokenSamples: left.firstTokenSamples + right.firstTokenSamples,
    firstTokenTotalMs: left.firstTokenTotalMs + right.firstTokenTotalMs,
  };
}

/** Weighted by whole-turn duration, never an average of per-turn rates. */
export function weightedTurnSpeed(totals: Pick<TurnTotals, "speedSamples" | "outputTokens" | "elapsedMs">): number | null {
  return totals.speedSamples > 0 && totals.elapsedMs > 0
    ? totals.outputTokens * 1_000 / totals.elapsedMs
    : null;
}

export function averageFirstTokenMs(
  totals: Pick<TurnTotals, "firstTokenSamples" | "firstTokenTotalMs">,
): number | null {
  return totals.firstTokenSamples > 0 ? totals.firstTokenTotalMs / totals.firstTokenSamples : null;
}
