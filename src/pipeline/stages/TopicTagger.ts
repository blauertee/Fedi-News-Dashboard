import type { NewsItem } from "../../domain/models.js";
import type { PageMetadata } from "./MetadataEnricher.js";
import type { TagNormalizer } from "../../topics/TagNormalizer.js";
import type { CooccurrenceStore } from "../../topics/CooccurrenceStore.js";

/**
 * Pipeline stage 5. Replaces the old fixed-taxonomy classifier. Instead of
 * mapping each item onto a closed set (with an LLM fallback), it:
 *
 *   1. normalizes the item's raw tags into canonical topic ids (`TagNormalizer`),
 *   2. returns that set as the item's `topics`, and
 *   3. records the set in the `CooccurrenceStore` so the hierarchy
 *      (`TopicHierarchy`) can later be derived from how tags co-occur.
 *
 * No LLM and no fixed vocabulary — the topic set is open and learned. See the
 * README "Topics" section.
 */
export class TopicTagger {
  constructor(
    private readonly normalizer: TagNormalizer,
    private readonly cooccurrence: CooccurrenceStore,
  ) {}

  async tag(_meta: PageMetadata): Promise<NewsItem["topics"]> {
    void this.normalizer;
    void this.cooccurrence;
    throw new Error("TopicTagger.tag not implemented (Phase 1C)");
  }
}
