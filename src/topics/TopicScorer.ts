import type { TopicHierarchy } from "./TopicHierarchy.js";
import type { CooccurrenceStore } from "./CooccurrenceStore.js";
import type { TopicId, TopicTree } from "../domain/taxonomy.js";
import { getConfig } from "../config/Config.js";

/** A resolved, synchronous topic-response function over an item's topics. */
export type TopicScoreFn = (topics: TopicId[]) => number;

/**
 * Turns a user's per-topic affinity into the single interest **response**
 * `r ∈ [−1,1]` the `Ranker` adds to popularity (`S = p + BETA·r`). Two ideas
 * keep a broad tag from drowning a niche one and keep the response bounded:
 *
 *   - **Specificity weighting (idf).** Each topic's affinity is weighted by
 *     `idf(t) = ln(N / df(t))`, so `politics` (almost everywhere) barely counts
 *     versus the rare `socialDemocrats`.
 *   - **Bounded convex response.** The idf-weighted mean affinity `a ∈ [−1,1]`
 *     (centred so 0.5 → 0) is shaped by `r = (a + c·a³)/(1+c)`: near neutral it
 *     is ~linear (so one click nudges an item ≈1 rank), near the extremes the
 *     cubic term makes a "loved"/"hidden" topic disproportionately strong — and
 *     `r` can never leave `[−1,1]`, so interest can't run away.
 *
 * Affinities live in the portable PROFILE tier (`TopicStore`); they are updated
 * by `InterestLearner` (opens / dismissals) and the Interests dialog.
 */
export class TopicScorer {
  constructor(
    private readonly hierarchy: TopicHierarchy,
    private readonly cooccurrence: CooccurrenceStore,
  ) {}

  /**
   * Load the tree + idf basis once and return a synchronous scorer. The Ranker
   * scores many items per run, so it reads the storage-backed state a single
   * time rather than per item.
   */
  async snapshot(): Promise<TopicScoreFn> {
    const tree = await this.hierarchy.current();
    const { n, df } = await this.cooccurrence.snapshot();
    const total = Math.max(n, 1);
    const { neutral } = getConfig().ui.interests;
    const { CONVEXITY } = getConfig().ranking;
    return (topics: TopicId[]) => topicResponse(topics, tree, df, total, neutral, CONVEXITY);
  }

  /** The interest response for one item's topics. Convenience over `snapshot`. */
  async score(topics: TopicId[]): Promise<number> {
    return (await this.snapshot())(topics);
  }
}

function topicResponse(
  topics: TopicId[],
  tree: TopicTree,
  df: Record<TopicId, number>,
  total: number,
  neutral: number,
  convexity: number,
): number {
  let weight = 0;
  let acc = 0;
  for (const t of new Set(topics)) {
    const node = tree[t];
    const d = df[t] ?? node?.df ?? 0;
    if (d <= 0) continue;
    const idf = Math.max(0, Math.log(total / d));
    if (idf <= 0) continue; // a topic on ~every item carries no signal
    const u = node?.interest ?? neutral;
    const centered = 2 * u - 1; // 0..1 affinity → −1..1
    weight += idf;
    acc += idf * centered;
  }
  if (weight <= 0) return 0;
  const a = acc / weight; // idf-weighted mean affinity ∈ [−1,1]
  // Cubic emphasis: ~linear near 0, disproportionate near ±1; stays in [−1,1].
  return (a + convexity * a * a * a) / (1 + convexity);
}
