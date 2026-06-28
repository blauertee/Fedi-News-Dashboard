import type { Topic } from "../../domain/taxonomy.js";
import type { PageMetadata } from "./MetadataEnricher.js";
import type { StorageFacade } from "../../platform/storage/StorageFacade.js";

/**
 * Pipeline stage 5. Maps an item onto the fixed topic taxonomy so topics are
 * comparable across outlets. Falls back to a tiny title+description LLM call
 * when section/tags are missing; results are cached by URL in tier CACHE.
 */
export class TopicClassifier {
  constructor(private readonly storage: StorageFacade) {}

  async classify(_url: string, _meta: PageMetadata): Promise<Topic> {
    void this.storage;
    throw new Error("TopicClassifier.classify not implemented (Phase 1C)");
  }
}
