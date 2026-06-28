import type { TopicHierarchy } from "./TopicHierarchy.js";
import type { CooccurrenceStore } from "./CooccurrenceStore.js";
import type { TopicId, TopicTree } from "../domain/taxonomy.js";

/** A resolved, synchronous scoring function over an item's topics. */
export type TopicScoreFn = (topics: TopicId[]) => number;

/**
 * Turns a user's per-topic interest into the single `topicScore(topics)` value
 * the `Ranker` consumes. Two ideas keep a broad tag from drowning a niche one
 * (the core problem with a flat topic list):
 *
 *   - **Specificity weighting (idf).** A topic on nearly every item carries
 *     almost no signal, so each topic's contribution is weighted by
 *     idf(t) = log(N / df(t)). `politics` is naturally damped versus the rare
 *     `socialDemocrats`.
 *   - **Conditional preference.** Interest in a child is measured *relative to
 *     its parent* in the tree — "does the user open `socialDemocrats` items more
 *     than the average `politics` item?" — so a niche interest shows through even
 *     when the parent is lukewarm. Concretely each topic contributes
 *     `interest(t) - interest(parent(t))`.
 *
 * Per-topic interest weights live in the portable PROFILE tier. Actually
 * *learning* those weights from behavior (opens / dwell / dismissals) is Phase 3;
 * until then every interest is 0, so `topicScore` is 0 and the wall orders by
 * popularity alone — but the seam the learner plugs into is fully in place.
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
    return (topics: TopicId[]) => scoreTopics(topics, tree, df, total);
  }

  /** Aggregate interest across an item's topics. Convenience over `snapshot`. */
  async score(topics: TopicId[]): Promise<number> {
    return (await this.snapshot())(topics);
  }
}

function scoreTopics(
  topics: TopicId[],
  tree: TopicTree,
  df: Record<TopicId, number>,
  total: number,
): number {
  let sum = 0;
  for (const t of new Set(topics)) {
    const node = tree[t];
    const d = df[t] ?? node?.df ?? 0;
    if (d <= 0) continue;
    const idf = Math.max(0, Math.log(total / d));
    const interest = node?.interest ?? 0;
    const parentId = node?.parents[0];
    const parentInterest = parentId ? (tree[parentId]?.interest ?? 0) : 0;
    sum += idf * (interest - parentInterest);
  }
  return sum;
}
