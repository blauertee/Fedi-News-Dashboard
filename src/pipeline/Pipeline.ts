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
 * Card-first: emit a card-only tile per canonical URL for an instant paint,
 * then reverse-fetch each page (concurrently, bounded by the net pool) and
 * re-emit the upgraded item so the tile updates in place. Topic tagging and
 * ranking still come later.
 */
export class Pipeline {
  constructor(private readonly stages: PipelineStages) {}

  async *run(sinceId?: string): AsyncGenerator<NewsItem> {
    const { source, dedup, filter } = this.stages;
    const emitted = new Set<string>();
    const enrichTasks: Promise<NewsItem | null>[] = [];
    let seen = 0;
    let kept = 0;

    for await (const status of source.fetch(sinceId)) {
      seen++;
      const url = dedup.add(status);
      if (!url) continue;

      const kind = filter.classify(status);
      if (!kind) continue;

      // One tile per article; later sharers still aggregate engagement in the
      // deduplicator, but we only paint the URL once.
      if (emitted.has(url)) continue;
      emitted.add(url);
      kept++;

      const card = status.card;
      const item: NewsItem = {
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
      yield item;
      enrichTasks.push(this.enrichUpgrade(item));
    }
    log.info("card pass complete", { seen, kept });

    for (const settled of await Promise.allSettled(enrichTasks)) {
      if (settled.status === "fulfilled" && settled.value) yield settled.value;
    }
    log.info("enrichment pass complete", { items: enrichTasks.length });
  }

  /** Reverse-fetch one item's page and merge richer metadata over the card. */
  private async enrichUpgrade(item: NewsItem): Promise<NewsItem | null> {
    try {
      const meta = await this.stages.enricher.enrich(item.canonicalUrl);
      return {
        ...item,
        title: meta.title?.trim() || item.title,
        description: meta.description?.trim() || item.description,
        imageUrl: meta.imageUrl ?? item.imageUrl,
        tags: meta.tags,
      };
    } catch (err) {
      log.warn("enrich failed", { url: item.canonicalUrl, err: String(err) });
      return null;
    }
  }
}
