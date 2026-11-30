/**
 * History windowing for the detail charts. Pure: the client passes the samples
 * the daemon returned and gets back polyline runs already cut at nulls and at
 * gaps. Each point's `x` is 0..1 across the window, `v` is the raw value.
 */

export interface TimePoint {
  at: string;
}

export type SeriesRun = { x: number; v: number }[];

export const CHART_WINDOW_MS = 3 * 60_000;

/**
 * Cut a series into runs. A sample breaks the line when its value is missing,
 * when its timestamp is unparsable, or when the gap to the previous kept sample
 * is longer than `maxGapMs` (an idle stop leaves a visible hole).
 */
export function buildSeries<T extends TimePoint>(
  samples: readonly T[],
  value: (sample: T) => number | null | undefined,
  endMs: number,
  windowMs: number = CHART_WINDOW_MS,
  maxGapMs: number = 6_000,
): SeriesRun[] {
  const startMs = endMs - windowMs;
  const runs: SeriesRun[] = [];
  let run: SeriesRun | null = null;
  let previousMs: number | null = null;

  for (const sample of samples) {
    const at = Date.parse(sample.at);
    if (Number.isNaN(at)) {
      run = null;
      previousMs = null;
      continue;
    }
    if (at < startMs || at > endMs) continue;
    const numeric = value(sample);
    if (numeric === null || numeric === undefined || !Number.isFinite(numeric)) {
      run = null;
      previousMs = at;
      continue;
    }
    if (previousMs !== null && at - previousMs > maxGapMs) run = null;
    previousMs = at;
    const point = { x: (at - startMs) / windowMs, v: numeric };
    if (!run) {
      run = [];
      runs.push(run);
    }
    run.push(point);
  }
  return runs;
}

/** Number of points that would be drawn (used for the "waiting" placeholder). */
export function drawnPoints(runs: readonly SeriesRun[]): number {
  return runs.reduce((total, run) => total + run.length, 0);
}

/**
 * Largest sampled value in a series: the real peak used to normalise a track.
 * 0 means there is no usable sample, so callers must leave the track empty
 * rather than invent a percentage.
 */
export function seriesPeak(runs: readonly SeriesRun[]): number {
  let peak = 0;
  for (const run of runs) {
    for (const point of run) {
      if (Number.isFinite(point.v) && point.v > peak) peak = point.v;
    }
  }
  return peak;
}

/**
 * Position of `current` inside a sampled window, as a 0..100 relative track.
 * This is not a utilisation: it only says where the current reading sits
 * against the peak actually seen in the three-minute samples.
 */
export function relativePeakPercent(current: number | null | undefined, peak: number): number | null {
  if (current === null || current === undefined || !Number.isFinite(current)) return null;
  if (!Number.isFinite(peak) || peak <= 0) return null;
  return Math.min(100, Math.max(0, (current / peak) * 100));
}

/** Last real value in the window, or null when nothing was sampled. */
export function seriesLatest(runs: readonly SeriesRun[]): number | null {
  for (let run = runs.length - 1; run >= 0; run -= 1) {
    const points = runs[run];
    if (points && points.length > 0) return points[points.length - 1].v;
  }
  return null;
}
