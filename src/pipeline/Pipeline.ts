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

/** What the UI does with a streamed result: paint/upgrade a tile, or drop it. */
export type PipelineEvent =
  | { type: "upsert"; item: NewsItem }
  | { type: "remove"; url: string };

/**
 * Wires the stages into the LOGIN -> filter -> enrich -> tag -> rank ->
 * render flow. Orchestration only — each stage owns its own logic.
 *
 * Card-first: emit a card-only tile per canonical URL for an instant paint,
 * then reverse-fetch each page (concurrently, bounded by the net pool) and
 * either re-emit the upgraded item or remove it. The content filter only
 * marks link/rich cards as *candidate* articles; enrichment confirms the
 * article/video via structured data and prunes anything it can't. Topic
 * tagging and ranking still come later.
 */
export class Pipeline {
  constructor(private readonly stages: PipelineStages) {}

  async *run(sinceId?: string): AsyncGenerator<PipelineEvent> {
    const { source, dedup, filter } = this.stages;
    const emitted = new Set<string>();
    const enrichTasks: Promise<PipelineEvent | null>[] = [];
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
      const hashtags = status.hashtags;
      const item: NewsItem = {
        canonicalUrl: url,
        postUrl: status.url,
        kind,
        title: card?.title?.trim() || domainOf(url),
        description: card?.description ?? "",
        imageUrl: card?.image ?? null,
        outletDomain: domainOf(url),
        // Hashtags give instant topics; page tags merge in after enrichment.
        tags: [...hashtags],
        topics: this.stages.tagger.normalize(hashtags),
        engagement: dedup.engagementFor(url),
        popularity: 0,
        score: 0,
        read: false,
      };
      yield { type: "upsert", item };
      enrichTasks.push(this.enrich(item, hashtags));
    }
    log.info("card pass complete", { seen, kept });

    let pruned = 0;
    for (const settled of await Promise.allSettled(enrichTasks)) {
      if (settled.status !== "fulfilled" || !settled.value) continue;
      if (settled.value.type === "remove") pruned++;
      yield settled.value;
    }
    log.info("enrichment pass complete", { items: enrichTasks.length, pruned });
  }

  /**
   * Reverse-fetch one item's page. Prune link-card candidates the page doesn't
   * confirm as an article (or video); otherwise merge the richer metadata over
   * the card, and merge the post's hashtags with the page's tags into the
   * item's topics. A fetch failure keeps the card-only tile (we can't disprove
   * it) with its hashtag-only topics.
   */
  private async enrich(
    item: NewsItem,
    hashtags: string[],
  ): Promise<PipelineEvent | null> {
    let meta;
    try {
      meta = await this.stages.enricher.enrich(item.canonicalUrl);
    } catch (err) {
      log.warn("enrich failed; keeping card-only tile", {
        url: item.canonicalUrl,
        err: String(err),
      });
      return null;
    }

    // Candidate articles must be confirmed by structured data; videos were
    // already confirmed cheaply (card/native/host), so they pass through.
    if (item.kind === "article" && meta.contentKind === null) {
      log.info("pruned: page not confirmed as article", { url: item.canonicalUrl });
      return { type: "remove", url: item.canonicalUrl };
    }

    const rawTags = [...new Set([...hashtags, ...meta.tags])];
    const topics = await this.stages.tagger.tag(rawTags);

    return {
      type: "upsert",
      item: {
        ...item,
        kind: meta.contentKind ?? item.kind,
        title: meta.title?.trim() || item.title,
        description: meta.description?.trim() || item.description,
        imageUrl: meta.imageUrl ?? item.imageUrl,
        tags: rawTags,
        topics,
      },
    };
  }
}
