import type { TopicId } from "../../domain/taxonomy.js";
import type { TagNormalizer } from "../../topics/TagNormalizer.js";
import type { CooccurrenceStore } from "../../topics/CooccurrenceStore.js";
import type { TopicStore } from "../../topics/TopicStore.js";

/**
 * Pipeline stage 5. Replaces the old fixed-taxonomy classifier. Given an item's
 * raw tags — the union of the post's hashtags and the page's harvested
 * metadata tags — it:
 *
 *   1. normalizes them into canonical topic ids (`TagNormalizer`),
 *   2. records the set in the `CooccurrenceStore` (df/co for the subsumption
 *      tree) and the `TopicStore` (vocabulary + df snapshot), and
 *   3. returns the topic ids for the item.
 *
 * No LLM and no fixed vocabulary — the topic set is open and learned. See the
 * README "Topics" section.
 */
export class TopicTagger {
  constructor(
    private readonly normalizer: TagNormalizer,
    private readonly cooccurrence: CooccurrenceStore,
    private readonly topics: TopicStore,
  ) {}

  /** Normalize for instant display (no recording). */
  normalize(rawTags: string[]): TopicId[] {
    return this.normalizer.normalizeAll(rawTags);
  }

  /** Normalize and record into the co-occurrence stats and the topic tree. */
  async tag(rawTags: string[]): Promise<TopicId[]> {
    const topics = this.normalizer.normalizeAll(rawTags);
    await Promise.all([
      this.cooccurrence.observe(topics),
      this.topics.observe(topics),
    ]);
    return topics;
  }
}
