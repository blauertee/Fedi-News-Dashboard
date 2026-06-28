import type { NewsItem } from "../domain/models.js";
import type { TimelineSource } from "./stages/TimelineSource.js";
import type { Deduplicator } from "./stages/Deduplicator.js";
import type { ContentFilter } from "./stages/ContentFilter.js";
import type { MetadataEnricher } from "./stages/MetadataEnricher.js";
import type { TopicTagger } from "./stages/TopicTagger.js";
import type { Ranker } from "./stages/Ranker.js";
import { domainOf } from "../util/url.js";
import { createLogger } from "../util/log.js";

const log = createLogger("pipeline");

export interface PipelineStages {
  source: TimelineSource;
  dedup: Deduplicator;
  filter: ContentFilter;
  enricher: MetadataEnricher;
  tagger: TopicTagger;
  ranker: Ranker;
}

/**
 * Wires the stages into the LOGIN -> filter -> enrich -> tag -> rank ->
 * render flow. Emits NewsItems as they resolve (card fields first, enrichment
 * and score later) so the UI can render progressively. Orchestration only —
 * each stage owns its own logic.
 *
 * 1B emits card-only items (no enrichment/ranking yet): fetch -> dedup ->
 * filter -> emit one tile per canonical URL.
 */
export class Pipeline {
  constructor(private readonly stages: PipelineStages) {}

  async *run(sinceId?: string): AsyncGenerator<NewsItem> {
    const { source, dedup, filter } = this.stages;
    const emitted = new Set<string>();
    let seen = 0;
    let kept = 0;

    for await (const status of source.fetch(sinceId)) {
      seen++;
      const url = dedup.add(status);
      if (!url) continue;

      const kind = filter.classify(status);
      if (!kind) continue;

      // One tile per article; later sharers still aggregate engagement in the
      // deduplicator, but we only paint the URL once for the card-only phase.
      if (emitted.has(url)) continue;
      emitted.add(url);
      kept++;

      const card = status.card;
      yield {
        canonicalUrl: url,
        kind,
        title: card?.title?.trim() || domainOf(url),
        description: card?.description ?? "",
        imageUrl: card?.image ?? null,
        outletDomain: domainOf(url),
        tags: [],
        topics: [],
        engagement: dedup.engagementFor(url),
        popularity: 0,
        score: 0,
        read: false,
      };
    }

    log.info("pipeline run complete", { seen, kept });
  }
}
