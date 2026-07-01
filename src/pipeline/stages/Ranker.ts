import type { Engagement, NewsItem, OutletBaselineStats } from "../../domain/models.js";
import type { RankingKnobs } from "../../config/settings.js";
import { OutletBaseline } from "../OutletBaseline.js";

/**
 * Pipeline stage 6. Turns engagement + per-topic interest into a bounded,
 * transparent ranking score:
 *
 *   E  = favourites + K_BOOST · reblogs
 *   x  = ln(1 + E)                          // tame the heavy tail (few virals, broad middle, long tail)
 *   z  = (x − μ) / σ    per-outlet Welford baseline (global baseline as fallback)
 *   p  = σ(z) ∈ (0,1)                       // normalized popularity
 *   S  = p + BETA · r                       // r ∈ [−1,1] is the topic-interest response
 *
 * Both terms are bounded, so `S ∈ [−BETA, 1+BETA]` — interest can promote or
 * demote an item but never runs away. `r` is supplied by `TopicScorer`.
 */
export class Ranker {
  constructor(private readonly knobs: RankingKnobs) {}

  engagementScore(engagement: Engagement): number {
    return engagement.favourites + this.knobs.K_BOOST * engagement.reblogs;
  }

  /** The value folded into (and compared against) the baseline: log-engagement. */
  logEngagement(engagement: Engagement): number {
    return Math.log1p(this.engagementScore(engagement));
  }

  /**
   * Normalized popularity `p ∈ (0,1)`: the sigmoid of the log-engagement z-score
   * against the outlet's own baseline, or the pooled `global` baseline while the
   * outlet is below `MIN_SAMPLE`. If neither has enough data yet, popularity is
   * neutral (0.5) so ordering falls back to interest until a baseline forms.
   */
  popularity(
    outlet: OutletBaselineStats,
    global: OutletBaselineStats,
    engagement: Engagement,
  ): number {
    const x = this.logEngagement(engagement);
    const base =
      outlet.count >= this.knobs.MIN_SAMPLE
        ? outlet
        : global.count >= this.knobs.MIN_SAMPLE
          ? global
          : null;
    if (!base) return 0.5;
    return sigmoid(OutletBaseline.zscore(base, x));
  }

  /**
   * Final ranking score `S = p + BETA · r`, where `p = item.popularity` (already
   * normalized to [0,1]) and `r = topicResponse(item.topics) ∈ [−1,1]`.
   */
  score(
    item: Pick<NewsItem, "popularity" | "topics">,
    topicResponse: (topics: NewsItem["topics"]) => number,
  ): number {
    return item.popularity + this.knobs.BETA * topicResponse(item.topics);
  }
}

/** Logistic squashing function, mapping any real to (0,1). */
function sigmoid(z: number): number {
  return 1 / (1 + Math.exp(-z));
}
