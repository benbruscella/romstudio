/** Frame pacing statistics for browser measurements (issue #11).
 *
 * Inputs are timestamps in milliseconds, one per frame, in order. Averages hide
 * the stutter a player sees, so the summary reports interval percentiles, the
 * worst interval, frames that took longer than 1.5 nominal periods and the
 * slowest and fastest whole seconds. Shared by the page and the Node CLI.
 */
export interface IntervalSummary {
  frames: number;
  seconds: number;
  fps: number;
  /** Interval percentiles in milliseconds. */
  p50: number;
  p95: number;
  p99: number;
  max: number;
  /** Intervals longer than 1.5 × the nominal period. */
  long: number;
  /** Frames in the slowest and fastest complete one-second windows. */
  worstSecond: number;
  bestSecond: number;
}

/** Nearest-rank percentile of sorted values. */
export function percentile(sorted: readonly number[], fraction: number): number {
  if (!sorted.length) {
    return 0;
  }
  const rank = Math.ceil(fraction * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

export function summarizeIntervals(
  times: readonly number[],
  nominalPeriod: number,
): IntervalSummary {
  const intervals: number[] = [];
  for (let i = 1; i < times.length; i++) {
    intervals.push(times[i]! - times[i - 1]!);
  }
  const sorted = [...intervals].sort((a, b) => a - b);
  const span = times.length > 1 ? times[times.length - 1]! - times[0]! : 0;
  // Complete one-second windows starting at each frame.
  let worst = Infinity,
    best = 0,
    end = 0;
  for (let start = 0; start < times.length; start++) {
    if (times[start]! + 1000 > times[times.length - 1]!) {
      break;
    }
    while (end < times.length && times[end]! < times[start]! + 1000) {
      end++;
    }
    worst = Math.min(worst, end - start);
    best = Math.max(best, end - start);
  }
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    frames: times.length,
    seconds: round(span / 1000),
    fps: span ? round(((times.length - 1) * 1000) / span) : 0,
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    p99: round(percentile(sorted, 0.99)),
    max: round(sorted[sorted.length - 1] ?? 0),
    long: intervals.filter((interval) => interval > nominalPeriod * 1.5).length,
    worstSecond: Number.isFinite(worst) ? worst : 0,
    bestSecond: best,
  };
}
