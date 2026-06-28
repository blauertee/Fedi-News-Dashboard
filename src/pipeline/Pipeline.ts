import type { NewsItem } from "../domain/models.js";
import type { TimelineSource } from "./stages/TimelineSource.js";
import type { Deduplicator } from "./stages/Deduplicator.js";
import type { ContentFilter } from "./stages/ContentFilter.js";
import type { MetadataEnricher } from "./stages/MetadataEnricher.js";
import type { TopicClassifier } from "./stages/TopicClassifier.js";
import type { Ranker } from "./stages/Ranker.js";

export interface PipelineStages {
  source: TimelineSource;
  dedup: Deduplicator;
  filter: ContentFilter;
  enricher: MetadataEnricher;
  classifier: TopicClassifier;
  ranker: Ranker;
}

/**
 * Wires the stages into the LOGIN -> filter -> enrich -> classify -> rank ->
 * render flow. Emits NewsItems as they resolve (card fields first, enrichment
 * and score later) so the UI can render progressively. Orchestration only —
 * each stage owns its own logic.
 */
export class Pipeline {
  constructor(private readonly stages: PipelineStages) {}

  async *run(_sinceId?: string): AsyncGenerator<NewsItem> {
    void this.stages;
    // TODO (Phase 1B-1C): for each status from `source`, dedup -> filter ->
    // (emit card-only tile) -> enrich -> classify -> rank -> (re-emit upgraded).
    return;
  }
}
