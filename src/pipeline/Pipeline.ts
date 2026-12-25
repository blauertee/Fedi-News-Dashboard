import type { NewsItem, MastodonStatus, SharerStats, PreviewCard, MediaAttachment } from "../domain/models.js";
import type { TimelineSource } from "./stages/TimelineSource.js";
import type { Deduplicator } from "./stages/Deduplicator.js";
import type { ContentFilter } from "./stages/ContentFilter.js";
import type { MetadataEnricher } from "./stages/MetadataEnricher.js";
import type { TopicTagger } from "./stages/TopicTagger.js";
import type { Ranker } from "./stages/Ranker.js";
import type { OutletBaselineStore } from "./OutletBaselineStore.js";
import type { TopicHierarchy } from "../topics/TopicHierarchy.js";
import type { TopicScorer } from "../topics/TopicScorer.js";
import type { BlockedOutletStore } from "../app/BlockedOutletStore.js";
import { domainOf, hostMatches, textFromHtml, truncate } from "../util/url.js";
import { resolveVideo } from "./VideoResolver.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { debug } from "../util/debug.js";

const log = createLogger("pipeline");

export interface PipelineStages {
  source: TimelineSource;
  dedup: Deduplicator;
  filter: ContentFilter;
  enricher: MetadataEnricher;
  tagger: TopicTagger;
  ranker: Ranker;
  baselines: OutletBaselineStore;
  hierarchy: TopicHierarchy;
  topicScorer: TopicScorer;
  blockedOutlets: BlockedOutletStore;
}

/**
 * Streamed pipeline output. `total` announces how many candidates exist (so the
 * UI can gate its first paint on a fraction of them); each `settled` carries one
 * candidate's enrichment result — the finished item, or `null` if the page
 * turned out not to be an article and it was pruned. `known` hands a status of
 * a URL already on the wall to the StatsUpdater; `pendingCard` reports a link
 * post whose preview card doesn't exist yet (see `ContentFilter.awaitingCard`),
 * so the refresher can re-check it later instead of losing it.
 */
export type PipelineEvent =
  | { type: "total"; count: number }
  | { type: "settled"; item: NewsItem | null }
  | { type: "known"; url: string; status: MastodonStatus }
  | { type: "pendingCard"; status: MastodonStatus };

/**
 * Options for a run. `sinceId` asks the instance for only newer statuses (a
 * background refresh); `knownUrls` are canonical URLs already on the wall. The
 * pipeline does not rebuild or re-fold those (it stays additive for the
 * baseline), but it DOES surface each of their fetched statuses as a `known`
 * event so the `StatsUpdater` — the sole updater of existing tiles — can refresh
 * their engagement without a second timeline fetch.
 */
export interface RunOptions {
  sinceId?: string;
  knownUrls?: Set<string>;
  /**
   * Statuses re-fetched outside the timeline (pending-card posts whose card has
   * since appeared). They enter after the timeline's statuses and go through
   * exactly the same path.
   */
  recheck?: MastodonStatus[];
}

/** One candidate between gathering and enrichment, with what the video resolver needs. */
interface Candidate {
  item: NewsItem;
  hashtags: string[];
  card: PreviewCard | null;
  attachments: MediaAttachment[];
}

/**
 * Wires the stages into the LOGIN -> filter -> enrich -> tag -> rank -> render
 * flow. Orchestration only — each stage owns its own logic.
 *
 * Two phases, deliberately NOT card-first: first gather every candidate (no
 * tiles painted yet), then reverse-fetch each page concurrently (bounded by the
 * net pool) and emit each result as it settles. Because nothing is painted
 * before enrichment, a candidate the page doesn't confirm as an article is
 * pruned *before* it is ever shown — no tile is painted and then yanked. The UI
 * decides when to first paint and how to order. Topic tagging happens here;
 * ranking still comes later.
 */
export class Pipeline {
  constructor(private readonly stages: PipelineStages) {}

  async *run(opts: RunOptions = {}): AsyncGenerator<PipelineEvent> {
    const { dedup, filter } = this.stages;
    const emitted = new Set<string>();
    const candidates: Candidate[] = [];
    const sharersByUrl = new Map<string, Record<string, SharerStats>>();
    const now = Date.now();
    const { descriptionMaxChars: maxDesc, titleMaxChars } = getConfig().ui.tile;
    // Outlets the user blocked never enter the pipeline — not surfaced, not
    // enriched, and never folded into the per-outlet baseline.
    const blocked = await this.stages.blockedOutlets.getBlocked();
    let seen = 0;

    for await (const status of this.statuses(opts)) {
      seen++;
      debug.sample("status", status);
      if (status.card) debug.sample("card", status.card);
      const url = dedup.add(status);
      if (!url) continue;
      if (blocked.has(domainOf(url))) continue;
      const sharers = sharersByUrl.get(url) ?? sharersByUrl.set(url, {}).get(url)!;
      // First sight wins, matching the Deduplicator's once-per-id counting.
      sharers[status.id] ??= {
        favourites: status.favouritesCount,
        reblogs: status.reblogsCount,
        at: now,
      };

      // Already on the wall: hand the status to the StatsUpdater (the sole
      // updater of existing tiles) instead of folding/enriching it here.
      if (opts.knownUrls?.has(url)) {
        yield { type: "known", url, status };
        continue;
      }

      const kind = filter.classify(status);
      if (!kind) {
        if (filter.awaitingCard(status)) yield { type: "pendingCard", status };
        continue;
      }

      // One tile per article; later sharers still aggregate engagement in the
      // deduplicator, but we only consider the URL once.
      if (emitted.has(url)) continue;
      emitted.add(url);

      const card = status.card;
      const hashtags = status.hashtags;
      const attachments = status.mediaAttachments;
      const video = resolveVideo({ pageUrl: url, card, attachments, outlet: domainOf(url) });
      if (video) debug.sample("video", { url, stage: "card", video });
      // A post without a card (a native video) is named by its own text.
      const text = textFromHtml(status.content);
      const ownTitle = !card?.title?.trim() && text ? truncate(text, titleMaxChars) : "";
      candidates.push({
        item: {
          canonicalUrl: url,
          postUrl: status.url,
          sharers: {},
          sourcePostCreatedAt: status.createdAt,
          kind,
          title: card?.title?.trim() || ownTitle || domainOf(url),
          // OG description (the card) wins; otherwise fall back to the post
          // text — unless that text already is the whole title.
          description:
            card?.description?.trim() ||
            (ownTitle && ownTitle.length >= text.length ? "" : truncate(text, maxDesc)),
          imageUrl: card?.image ?? video?.poster ?? null,
          outletDomain: domainOf(url),
          // Hashtags give instant topics; page tags merge in after enrichment.
          tags: [...hashtags],
          topics: this.stages.tagger.normalize(hashtags),
          engagement: { favourites: 0, reblogs: 0 },
          popularity: 0,
          score: 0,
          interestSignal: 0,
          gatingTopic: null,
          read: false,
          ...(video ? { video } : {}),
        },
        hashtags,
        card,
        attachments,
      });
    }

    // Engagement + the full sharer set are final once every sharer is seen.
    for (const c of candidates) {
      c.item.engagement = dedup.engagementFor(c.item.canonicalUrl);
      c.item.sharers = sharersByUrl.get(c.item.canonicalUrl) ?? {};
    }
    log.info("candidates gathered", { seen, candidates: candidates.length });

    // RANK part 1 — popularity. Engagement is final here, so fold every item's
    // log-engagement into its outlet's ring buffer (keyed by URL, first sight)
    // and z-score each against the freshly-updated baseline.
    const { ranker, baselines, hierarchy, topicScorer } = this.stages;
    const snapshot = await baselines.record(
      candidates.map(({ item }) => ({
        domain: item.outletDomain,
        url: item.canonicalUrl,
        value: ranker.logEngagement(item.engagement),
      })),
      { insertNew: true },
    );
    for (const { item } of candidates) {
      item.popularity = ranker.popularity(snapshot, item.outletDomain, item.engagement);
    }

    // RANK part 2 — interest. Recompute the tree from accumulated co-occurrence
    // (a batch op, not per item) and snapshot the scorer, so every item is scored
    // against the same vocabulary. Hashtag topics are already known; page tags
    // merge in as each item enriches, and `score` is recomputed then.
    await hierarchy.recompute();
    const topicScore = await topicScorer.snapshot();
    for (const { item } of candidates) {
      ranker.applyScore(item, topicScore);
    }

    yield { type: "total", count: candidates.length };

    const tasks = candidates.map((c) => this.enrich(c));
    let kept = 0;
    let pruned = 0;
    for await (const item of asSettled(tasks)) {
      if (item) {
        kept++;
        ranker.applyScore(item, topicScore);
      } else {
        pruned++;
      }
      yield { type: "settled", item };
    }
    log.info("enrichment complete", { kept, pruned });

    // Persist this run's buffered topic observations in one write, then fold
    // the harvested page tags back into the tree for next session.
    await this.stages.tagger.flush();
    await hierarchy.recompute();
  }

  /** The timeline's statuses, then any re-checked ones. */
  private async *statuses(opts: RunOptions): AsyncGenerator<MastodonStatus> {
    yield* this.stages.source.fetch(opts.sinceId);
    for (const status of opts.recheck ?? []) yield status;
  }

  /**
   * Reverse-fetch one item's page. Returns the finished item, or `null` if it's
   * a link-card candidate the page doesn't confirm as an article (pruned).
   * A fetch failure keeps the item with its card-only data + hashtag topics
   * (we can't disprove it). Videos pass through (already confirmed cheaply).
   * A native video (no link card) has no page of its own beyond the post on
   * its server, so it isn't fetched at all. Neither is a playable video on a
   * video platform (`contentFilter.videoHosts`): the card already names it, and
   * the platform must not learn of it before the user presses play
   * (docs/PRIVACY.md) — its page would add nothing either (YouTube's are over
   * 1 MB, with the same generic keywords on every video).
   */
  private async enrich({ item, hashtags, card, attachments }: Candidate): Promise<NewsItem | null> {
    const { videoHosts } = getConfig().pipeline.contentFilter;
    const onPlatform = item.video?.kind === "iframe" && hostMatches(item.canonicalUrl, videoHosts);
    if (onPlatform || (!card && item.video?.kind === "file")) {
      const own = { ...item, topics: await this.stages.tagger.tag(hashtags) };
      debug.sample("item", own);
      return own;
    }
    let meta;
    try {
      meta = await this.stages.enricher.enrich(item.canonicalUrl);
    } catch (err) {
      log.warn("enrich failed; keeping card-only item", {
        url: item.canonicalUrl,
        err: String(err),
      });
      return item;
    }

    debug.sample("meta", { url: item.canonicalUrl, ...meta });

    if (item.kind === "article" && meta.contentKind === null) {
      log.info("pruned: page not confirmed as article", { url: item.canonicalUrl });
      debug.sample("pruned", { url: item.canonicalUrl, title: item.title, reason: "not-article" });
      return null;
    }

    const rawTags = [...new Set([...hashtags, ...meta.tags])];
    const topics = await this.stages.tagger.tag(rawTags);

    // The page may know a better (or the only) playable source: its own mp4,
    // og:video, twitter:player or JSON-LD embedUrl.
    const video =
      resolveVideo({
        pageUrl: item.canonicalUrl,
        card,
        attachments,
        page: meta.video ?? null,
        outlet: item.outletDomain,
      }) ?? item.video;
    if (meta.video || video) debug.sample("video", { url: item.canonicalUrl, stage: "page", page: meta.video, video });

    const kind = meta.contentKind ?? item.kind;
    // A video keeps the picture its instance already serves over the host's own.
    const image = kind === "video" ? (item.imageUrl ?? meta.imageUrl) : (meta.imageUrl ?? item.imageUrl);
    const enriched: NewsItem = {
      ...item,
      kind,
      title: meta.title?.trim() || item.title,
      description: meta.description?.trim() || item.description,
      imageUrl: image ?? video?.poster ?? null,
      tags: rawTags,
      topics,
    };
    if (video) enriched.video = video;
    debug.sample("item", enriched);
    return enriched;
  }
}

/** Yield each promise's value in completion order. Inputs must not reject. */
async function* asSettled<T>(promises: Promise<T>[]): AsyncGenerator<T> {
  const pending = new Map<number, Promise<{ i: number; v: T }>>();
  promises.forEach((p, i) => pending.set(i, p.then((v) => ({ i, v }))));
  while (pending.size > 0) {
    const { i, v } = await Promise.race(pending.values());
    pending.delete(i);
    yield v;
  }
}
