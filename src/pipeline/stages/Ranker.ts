import type { Engagement, NewsItem, OutletBaselineStats } from "../../domain/models.js";
import type { RankingKnobs } from "../../config/settings.js";
import { OutletBaseline } from "../OutletBaseline.js";

/**
 * Pipeline stage 6. Turns engagement into a transparent, linear score — the
 * substrate a future learner just nudges (no rewrite):
 *
 *   E          = favourites + K_BOOST * reblogs
 *   popularity = zscore(E) vs the per-outlet rolling baseline
 *   score      = W_POP * popularity + W_TOPIC * topicScore(topics)
 *
 * `topicScore` aggregates the user's interest across the item's normalized
 * topics, specificity-weighted so a broad tag can't drown a niche one
 * (see `TopicScorer`).
 */
export class Ranker {
  constructor(private readonly knobs: RankingKnobs) {}

  engagementScore(engagement: Engagement): number {
    return engagement.favourites + this.knobs.K_BOOST * engagement.reblogs;
  }

  popularity(stats: OutletBaselineStats, engagement: Engagement): number {
    const value = this.engagementScore(engagement);
    // Below MIN_SAMPLE, the baseline is untrustworthy — fall back to raw E.
    if (stats.count < this.knobs.MIN_SAMPLE) return value;
    return OutletBaseline.zscore(stats, value);
  }

  score(
    item: Pick<NewsItem, "popularity" | "topics">,
    topicScore: (topics: NewsItem["topics"]) => number,
  ): number {
    return (
      this.knobs.W_POP * item.popularity +
      this.knobs.W_TOPIC * topicScore(item.topics)
    );
  }
}
