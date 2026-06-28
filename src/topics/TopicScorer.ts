import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { TopicHierarchy } from "./TopicHierarchy.js";
import type { CooccurrenceStore } from "./CooccurrenceStore.js";
import type { TopicId } from "../domain/taxonomy.js";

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
 *     when the parent is lukewarm.
 *
 * Per-topic interest weights live in the portable PROFILE tier. Actually
 * *learning* those weights from behavior (opens / dwell / dismissals) is Phase 3;
 * this class only defines the read-side seam the Ranker plugs into.
 */
export class TopicScorer {
  constructor(
    private readonly storage: StorageFacade,
    private readonly hierarchy: TopicHierarchy,
    private readonly cooccurrence: CooccurrenceStore,
  ) {}

  /** Aggregate interest across an item's topics. Passed to `Ranker.score`. */
  async score(_topics: TopicId[]): Promise<number> {
    void this.storage;
    void this.hierarchy;
    void this.cooccurrence;
    throw new Error("TopicScorer.score not implemented (Phase 1C)");
  }
}
