import type { OutletBaselineStats } from "../domain/models.js";

/**
 * Statistics over an outlet's log-engagement **ring buffer** (the last N
 * samples, see `OutletBaselineStore`). A rolling window — rather than a
 * one-pass Welford accumulator — is what lets the baseline be *updated*: a
 * refresh overwrites an item's buffered sample with its matured engagement, so
 * the baseline always reflects the same items it is judging (see docs/SCORING.md
 * §1). At ≤ N (default 50) floats per outlet, recomputing μ/σ on demand is
 * trivially cheap and numerically exact.
 */
export class OutletBaseline {
  static empty(): OutletBaselineStats {
    return { count: 0, mean: 0, variance: 0 };
  }

  /** Mean + sample variance over a buffer of log-engagement values. */
  static stats(values: readonly number[]): OutletBaselineStats {
    const count = values.length;
    if (count === 0) return OutletBaseline.empty();
    let mean = 0;
    for (const v of values) mean += v;
    mean /= count;
    if (count < 2) return { count, mean, variance: 0 };
    let sq = 0;
    for (const v of values) {
      const d = v - mean;
      sq += d * d;
    }
    return { count, mean, variance: sq / (count - 1) };
  }

  /**
   * Shrinkage blend of an outlet's stats toward the pooled all-outlets stats,
   * weighting the pool by `k` pseudo-samples. A fresh outlet (count 0) is judged
   * entirely against the pool; as its buffer fills, its own stats take over
   * smoothly — no hard sample-count switch. The returned σ is floored at
   * `sigmaMin` so a near-constant outlet can't yield an exploding z-score.
   */
  static blend(
    outlet: OutletBaselineStats,
    pooled: OutletBaselineStats,
    k: number,
    sigmaMin: number,
  ): { mean: number; sd: number } {
    const n = outlet.count;
    const denom = n + k;
    if (denom <= 0) return { mean: 0, sd: sigmaMin };
    const mean = (n * outlet.mean + k * pooled.mean) / denom;
    const variance = (n * outlet.variance + k * pooled.variance) / denom;
    return { mean, sd: Math.max(Math.sqrt(Math.max(variance, 0)), sigmaMin) };
  }
}
