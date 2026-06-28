import type { OutletBaselineStats } from "../domain/models.js";

/**
 * Welford's online algorithm for a rolling per-outlet engagement baseline. A
 * per-outlet z-score (not a raw mean) is what stops one viral post from
 * poisoning an outlet, and judges feed-bots and staffed accounts each against
 * themselves (see README "Ranking").
 */
export class OutletBaseline {
  static empty(): OutletBaselineStats {
    return { count: 0, mean: 0, m2: 0 };
  }

  static update(stats: OutletBaselineStats, value: number): OutletBaselineStats {
    const count = stats.count + 1;
    const delta = value - stats.mean;
    const mean = stats.mean + delta / count;
    const m2 = stats.m2 + delta * (value - mean);
    return { count, mean, m2 };
  }

  static stddev(stats: OutletBaselineStats): number {
    return stats.count > 1 ? Math.sqrt(stats.m2 / (stats.count - 1)) : 0;
  }

  static zscore(stats: OutletBaselineStats, value: number): number {
    const sd = OutletBaseline.stddev(stats);
    return sd > 0 ? (value - stats.mean) / sd : 0;
  }
}
