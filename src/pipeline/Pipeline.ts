import type { NewsItem, MastodonStatus, SharerStats, PreviewCard, MediaAttachment } from "../domain/models.js";
import type { TimelineSource } from "./stages/TimelineSource.js";
import type { Deduplicator } from "./stages/Deduplicator.js";
import type { ContentFilter } from "./stages/ContentFilter.js";
import { EnrichError, type MetadataEnricher, type PageMetadata } from "./stages/MetadataEnricher.js";
import type { TaggedText, TopicTagger } from "./stages/TopicTagger.js";
import type { TagContext } from "../topics/TopicLinker.js";
import type { TopicId } from "../domain/taxonomy.js";
import type { Ranker } from "./stages/Ranker.js";
import type { BaselineSample, OutletBaselineStore } from "./OutletBaselineStore.js";
import type { TopicHierarchy } from "../topics/TopicHierarchy.js";
import type { TopicScorer } from "../topics/TopicScorer.js";
import type { WikipediaLookup } from "../topics/WikipediaLookup.js";
import type { BlockedOutletStore } from "../app/BlockedOutletStore.js";
import type { OutletLists } from "../app/OutletListStore.js";
import { canonicalUrl, domainOf, hostMatches, textFromHtml, truncate } from "../util/url.js";
import { resolveVideo } from "./VideoResolver.js";
import { isAppeal, isPlea, isPublicUrl, looksLikeArticleUrl, statusTeaser, statusText } from "./statusLinks.js";
import { outletNameFrom, outletNameOf } from "./outletName.js";
import { classifyStory } from "./stages/StoryClassifier.js";
import type { OwnWords } from "./stages/ownAdvert.js";
import { reactionsOf, isBoostedOnly, isFollowed, isMarkedSensitive, sharerStats } from "./sharers.js";
import type { EntityIndex } from "../topics/EntityIndex.js";
import type { RegionMarker } from "../region/RegionService.js";
import { SourceBook } from "../sources/SourceBook.js";
import { cardClaim, claimOf, noNewsPage } from "../sources/pageClaim.js";
import { noNewsKind, siteOf } from "../sources/sourceKind.js";
import type { StoryGate } from "../sources/gate.js";
import { isOtherLanguage, languageCode, languageOfStory, languageOfUrl, type StoryLanguage } from "./storyLanguage.js";
import { prepareDetector } from "./languageDetector.js";
import { breath, inSlices, type Steps } from "../util/breath.js";
import { declaredTime } from "../util/age.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { debug, isDebugEnabled } from "../util/debug.js";

const log = createLogger("pipeline");

export interface PipelineStages {
  source: TimelineSource;
  dedup: Deduplicator;
  filter: ContentFilter;
  enricher: MetadataEnricher;
  tagger: TopicTagger;
  /** Notes what a story says of the user's region (`region/RegionService`); null without one. */
  region?: (dictionary: EntityIndex) => Promise<RegionMarker | null>;
  ranker: Ranker;
  baselines: OutletBaselineStore;
  hierarchy: TopicHierarchy;
  topicScorer: TopicScorer;
  /** Asks what unknown tags mean, after the run; does nothing unless switched on. */
  lookup?: WikipediaLookup;
  blockedOutlets: BlockedOutletStore;
  /** The outlets known as satire, read once per run (`loadOutletLists`). */
  outletLists: () => Promise<OutletLists>;
  /** The languages stories may be in (`app/StoryLanguageStore`), read once per run; null: all. */
  storyLanguages?: () => Promise<ReadonlySet<string> | null>;
  /** The evidence about sources, which every run adds to; without, a run starts from none and keeps none. */
  sources?: () => Promise<SourceBook>;
  /** What of the pool the page leaves out, by what `sources` holds at the moment (`app/loadStoryGate`). */
  gate?: (book: SourceBook) => Promise<StoryGate>;
}

/**
 * Streamed pipeline output. `total` announces how many candidates exist (so the
 * UI can gate its first paint on a fraction of them); each `settled` carries one
 * candidate's enrichment result — the finished item, or `null` if the page
 * turned out not to be an article and it was pruned. `known` hands a status of
 * a URL already in the pool to the StatsUpdater; `pendingCard` reports a link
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
 * background refresh); `knownUrls` are canonical URLs already in the pool. The
 * pipeline does not rebuild or re-fold those (it stays additive for the
 * baseline), but it DOES surface each of their fetched statuses as a `known`
 * event so the `StatsUpdater` — the sole updater of known stories — can refresh
 * their engagement without a second timeline fetch.
 */
export interface RunOptions {
  sinceId?: string;
  knownUrls?: Set<string>;
  /**
   * Statuses already counted on an item of the pool: status id -> that item's canonical
   * URL. A post with a shortened link is recognised by this when it comes back
   * (boosted, or after a restart), without opening the link again.
   */
  knownStatuses?: ReadonlyMap<string, string>;
  /** Ids of link posts whose preview card won't be waited for any longer. */
  cardsGivenUp?: ReadonlySet<string>;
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
  /** Plain text of the post it came from. */
  postText: string;
  /**
   * The post had no preview card: the item rests on the post's link and text
   * until the page confirms it. The posts are kept in case the link turns out
   * to lead to a story already in the pool.
   */
  linkOnly: boolean;
  statuses: MastodonStatus[];
  /** Behind a link shortener — the outlet isn't known before the page is opened. */
  shortened: boolean;
  /** The language set on the post it came from. */
  postLanguage: string | null;
}

/** What one enrichment came to. */
interface Enriched {
  item: NewsItem | null;
  /** Posts that belong to a story already in the pool (its canonical URL). */
  known?: { url: string; statuses: MastodonStatus[] };
}

/** One run's shared state for the enrichment tasks. */
interface RunState {
  knownUrls: ReadonlySet<string>;
  blocked: ReadonlySet<string>;
  lists: OutletLists;
  languages: ReadonlySet<string> | null;
  book: SourceBook;
  region: RegionMarker | null;
  gate: StoryGate | null;
  dedup: Deduplicator;
  /** Who represents a URL in this run: the candidate, later its finished item. */
  owners: Map<string, NewsItem>;
}

/**
 * Wires the stages into the LOGIN -> filter -> enrich -> tag -> rank -> render
 * flow. Orchestration only — each stage owns its own logic.
 *
 * Two phases, deliberately NOT card-first: first gather every candidate (no
 * stories shown yet), then reverse-fetch each page concurrently (bounded by the
 * net pool) and emit each result as it settles. Because nothing is painted
 * before enrichment, a candidate the page doesn't confirm as an article is
 * pruned *before* it is ever shown — none appears and is then taken away. The UI
 * decides when to first paint and how to order. Topic tagging happens here;
 * ranking still comes later.
 */
export class Pipeline {
  constructor(private readonly stages: PipelineStages) {}

  async *run(opts: RunOptions = {}): AsyncGenerator<PipelineEvent> {
    const { dedup, filter } = this.stages;
    const byUrl = new Map<string, Candidate>();
    const candidates: Candidate[] = [];
    const sharersByUrl = new Map<string, Record<string, SharerStats>>();
    const now = Date.now();
    const { descriptionMaxChars: maxDesc, titleMaxChars } = getConfig().ui.story;
    const { shortenerHosts } = getConfig().url;
    // Outlets the user blocked never enter the pipeline — not surfaced, not
    // enriched, and never folded into the per-outlet baseline.
    const blocked = await this.stages.blockedOutlets.getBlocked();
    const lists = await this.stages.outletLists();
    await this.stages.tagger.prepare();
    const book = (await this.stages.sources?.()) ?? SourceBook.empty(now);
    await prepareDetector();
    let seen = 0;

    for await (const status of this.statuses(opts)) {
      seen++;
      debug.sample("status", status);
      if (status.card) debug.sample("card", status.card);
      book.posted(status);
      // A post already counted on a story — whatever its link looks like.
      const knownAs = opts.knownStatuses?.get(status.id);
      if (knownAs !== undefined) {
        if (status.card) book.brought(status, knownAs, false);
        yield { type: "known", url: knownAs, status };
        continue;
      }
      const waiting = { cardGivenUp: opts.cardsGivenUp?.has(status.id) ?? false };
      const link = filter.linkOf(status, waiting, now);
      const url = dedup.add(status, link);
      if (!url) continue;
      if (blocked.has(domainOf(url))) continue;
      const linked = status.card !== null || link !== null;
      // An encyclopedia, a shop, a petition …: no news, whoever shares it.
      const kindOfSite = linked ? noNewsKind(url) : null;
      if (kindOfSite !== null) {
        log.debug("no news site", { url, kind: kindOfSite });
        debug.sample("pruned", { url, title: status.card?.title ?? "", reason: kindOfSite });
        continue;
      }
      if (linked) book.brought(status, url, !byUrl.has(url) && !opts.knownUrls?.has(url));
      const sharers = sharersByUrl.get(url) ?? sharersByUrl.set(url, {}).get(url)!;
      // First sight wins, matching the Deduplicator's once-per-id counting.
      const counted = sharers[status.id];
      if (!counted) sharers[status.id] = sharerStats(status, now);
      else if (isFollowed(status)) counted.followed = true;

      // Already in the pool: hand the status to the StatsUpdater (the sole
      // updater of known stories) instead of folding/enriching it here.
      if (opts.knownUrls?.has(url)) {
        yield { type: "known", url, status };
        continue;
      }

      const kind = filter.classify(status, waiting);
      if (!kind) {
        if (filter.awaitingCard(status)) yield { type: "pendingCard", status };
        continue;
      }

      // A clip that asks for donations is an appeal, not a story.
      if (!status.card && !link && isAppeal(status)) continue;

      const card = status.card;
      const attachments = status.mediaAttachments;
      // One story per article; later sharers still aggregate engagement in the
      // deduplicator, but we only consider the URL once. A later post *with* a
      // card knows more than the bare link we started from, though.
      const existing = byUrl.get(url);
      if (existing) {
        existing.statuses.push(status);
        // Somebody the user follows shares it too: an ordinary story after all.
        if (existing.item.viaTag && !status.viaTag) {
          delete existing.item.viaTag;
          existing.item.postUrl = status.url;
          existing.hashtags = status.hashtags;
        }
        if (card && existing.linkOnly) {
          existing.linkOnly = false;
          existing.card = card;
          existing.item.title = card.title.trim() || existing.item.title;
          existing.item.description = card.description.trim() || existing.item.description;
          existing.item.imageUrl = card.image ?? existing.item.imageUrl;
          const named = outletNameOf(existing.item.outletDomain, { card: card.providerName, accounts: accountsOf(existing.statuses) });
          if (named) existing.item.outletName = named;
        }
        continue;
      }

      const hashtags = status.hashtags;
      const video = resolveVideo({ pageUrl: url, card, attachments, outlet: domainOf(url) });
      if (video) debug.sample("video", { url, stage: "card", video });
      const text = textFromHtml(status.content);
      // A post without a card is named by its own text: by the line that reads
      // like a headline, a native video without one by all of it.
      const own = !card ? statusText(status.content) : null;
      const whole = !card?.title?.trim() && !link && text ? truncate(text, titleMaxChars) : "";
      const ownTitle = own?.title || whole;
      const ownDescription = card
        ? truncate(statusTeaser(status), maxDesc)
        : own?.title || link
          ? truncate(own?.teaser ?? "", maxDesc)
          : ownTitle && ownTitle.length >= text.length
            ? ""
            : truncate(text, maxDesc);
      // A post without any link (a native video) is its account's own story.
      const outletName = card || link ? outletNameOf(domainOf(url), { card: card?.providerName, accounts: accountsOf([status]) }) : outletNameFrom(status.account.displayName);
      const picture = link ? attachments.find((m) => m.type === "image") : undefined;
      const candidate: Candidate = {
        item: {
          canonicalUrl: url,
          // A stranger's post is neither linked nor quoted (docs/HASHTAG-FOLLOW.md §3).
          postUrl: status.viaTag ? null : status.url,
          sharers: {},
          sourcePostCreatedAt: status.createdAt,
          kind,
          title: card?.title?.trim() || ownTitle || domainOf(url),
          // OG description (the card) wins; otherwise fall back to the post
          // text — unless that text already is the whole title.
          description: card?.description?.trim() || (status.viaTag ? "" : ownDescription),
          imageUrl: card?.image ?? video?.poster ?? picture?.previewUrl ?? picture?.url ?? null,
          outletDomain: domainOf(url),
          ...(outletName ? { outletName } : {}),
          // Hashtags give instant topics; page tags merge in after enrichment.
          tags: [...hashtags],
          topics: this.stages.tagger.normalize(hashtags, { outlet: domainOf(url) }),
          engagement: { favourites: 0, reblogs: 0 },
          popularity: 0,
          score: 0,
          interestSignal: 0,
          gatingTopic: null,
          read: false,
          ...(video ? { video } : {}),
          ...(status.viaTag ? { viaTag: status.viaTag } : {}),
        },
        hashtags,
        card,
        attachments,
        postText: text,
        linkOnly: link !== null,
        statuses: [status],
        shortened: hostMatches(url, shortenerHosts),
        postLanguage: status.language ?? null,
      };
      byUrl.set(url, candidate);
      candidates.push(candidate);
    }

    // Engagement + the full sharer set are final once every sharer is seen.
    for (const c of candidates) {
      c.item.engagement = dedup.engagementFor(c.item.canonicalUrl);
      c.item.sharers = sharersByUrl.get(c.item.canonicalUrl) ?? {};
      if (isMarkedSensitive(c.statuses)) c.item.sensitive = true;
    }
    log.info("candidates gathered", { seen, candidates: candidates.length });

    // RANK part 1 — popularity. Engagement is final here, so fold every item's
    // log-engagement into its outlet's ring buffer (keyed by URL, first sight)
    // and z-score each against the freshly-updated baseline.
    const { ranker, baselines, hierarchy, topicScorer } = this.stages;
    const gate = (await this.stages.gate?.(book)) ?? null;
    // A shortened link's outlet is unknown until its page is opened (`settleUrl`
    // records it then); until that it is judged against the pool. And a stranger's post
    // says nothing about how popular the outlet's own usually are — nor does a clip that
    // won't be shown about how popular news is.
    const measures = (c: Candidate): boolean =>
      !c.shortened && !c.item.viaTag && !(c.item.kind === "video" && gate !== null && gate.problem(c.item) !== null);
    const snapshot = await baselines.record(
      candidates.filter(measures).map(({ item }) => this.baselineSample(item)),
      { insertNew: true },
    );
    for (const { item } of candidates) {
      item.popularity = ranker.popularity(snapshot, item.outletDomain, reactionsOf(item));
    }
    sampleEngagement(candidates.map((c) => c.item));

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

    const state: RunState = {
      knownUrls: opts.knownUrls ?? new Set(),
      blocked,
      lists,
      languages: (await this.stages.storyLanguages?.()) ?? null,
      book,
      region: (await this.stages.region?.(this.stages.tagger.dictionary)) ?? null,
      gate,
      dedup,
      owners: new Map(candidates.map((c) => [c.item.canonicalUrl, c.item])),
    };
    const tasks = await inSlices(this.enriching(candidates, state), getConfig().pipeline.language.sliceMs);
    let kept = 0;
    let pruned = 0;
    for await (const { item, known } of asSettled(tasks)) {
      if (item) {
        kept++;
        ranker.applyScore(item, topicScore);
      } else {
        pruned++;
      }
      for (const status of known?.statuses ?? []) yield { type: "known", url: known!.url, status };
      yield { type: "settled", item };
    }
    log.info("enrichment complete", { kept, pruned });

    // Persist this run's buffered topic observations in one write, then fold
    // the harvested page tags back into the tree for next session — once more
    // if some of them turned out to be topics Wikipedia knows.
    await this.stages.tagger.flush();
    await book.close();
    await hierarchy.recompute();
    if (await this.stages.lookup?.learn()) await hierarchy.recompute();
  }

  /** Start on every candidate. What each takes before it asks for its page — its language, above all — adds up. */
  private *enriching(candidates: readonly Candidate[], run: RunState): Steps<Promise<Enriched>[]> {
    const tasks: Promise<Enriched>[] = [];
    for (const c of candidates) {
      const task = this.enrich(c, run);
      task.catch(() => undefined); // one that fails before all have begun is met with below, like any other
      tasks.push(task);
      yield;
    }
    return tasks;
  }

  /** The timeline's statuses, then any re-checked ones. */
  private async *statuses(opts: RunOptions): AsyncGenerator<MastodonStatus> {
    yield* this.stages.source.fetch(opts.sinceId);
    for (const status of opts.recheck ?? []) yield status;
  }

  /**
   * Reverse-fetch one item's page. Yields the finished item, or null if it was
   * pruned: the page doesn't confirm it as an article, or it proved to be a
   * story we already have.
   *
   * A fetch failure keeps a *card* item with its card-only data + hashtag topics
   * (we can't disprove it), unless the page is gone (404, 410). A *link-only* item has to be presentable by itself
   * then: a headline-like line in the post, and a URL that looks like an article
   * (`linkOnlyPresentable`). Videos pass through (already confirmed cheaply).
   *
   * Two kinds of video aren't fetched at all. A native video (no link) has no
   * page of its own beyond the post on its server. And a playable video on a
   * video platform (`contentFilter.videoHosts`): the post already names it, and
   * the platform must not learn of it before the user presses play
   * (docs/PRIVACY.md) — its page would add nothing either (YouTube's are over
   * 1 MB, with the same generic keywords on every video).
   *
   * Nor is the page of a story that is certainly in a language the user doesn't
   * want (`isForeign`): it won't be shown. It keeps what the card says, in case they
   * want that language after all.
   */
  private async enrich(c: Candidate, run: RunState): Promise<Enriched> {
    const { item, hashtags, card, attachments, postText } = c;
    const { videoHosts, postTitlePattern } = getConfig().pipeline.contentFilter;
    // Somebody's post elsewhere in the Fediverse: its page passes for an article or a video.
    if (card && new RegExp(postTitlePattern, "u").test(item.title)) return this.prune(item, "fediverse-post");
    const plays = item.video && [item.video, ...(item.video.fallbacks ?? [])].some((v) => v.kind === "iframe");
    const onPlatform = plays && hostMatches(item.canonicalUrl, videoHosts);
    if (onPlatform || (!card && item.video?.kind === "file")) {
      // Not even a clip is worth a place without a word on what it shows.
      if (!statusTitle(c)) return this.prune(item, "no-title");
      const words = { title: item.title, description: item.description, ...spoken(languageOf(c, item)) };
      const topics = await this.topicsOf(c, words, hashtags, { outlet: item.outletDomain }, item.canonicalUrl, run, this.isLeftOut(item, run));
      const own: NewsItem = { ...item, ...words, topics };
      const isOwnPlea = !card && c.statuses.some(isPlea);
      classifyStory(own, { url: item.canonicalUrl, page: null, postText, ...(isOwnPlea ? { isPlea: true } : {}) }, run.lists, this.stages.tagger.dictionary, run.book);
      run.region?.mark(own);
      run.owners.set(own.canonicalUrl, own);
      debug.sample("item", own);
      return { item: own };
    }
    const expected = run.languages && languageOf(c, item); // with any language, there is no need to know before the page is read
    if (expected && isForeign(c, expected, run.languages)) {
      if (item.viaTag) return this.prune(item, "other-language");
      const known: NewsItem = { ...item, ...spoken(expected), ...declared(null, card) };
      known.topics = this.stages.tagger.normalize(hashtags, { outlet: item.outletDomain }, taggedText(known, item.canonicalUrl));
      classifyStory(known, { url: item.canonicalUrl, page: null, postText, own: ownWords(c, null, run.book) }, run.lists, this.stages.tagger.dictionary);
      run.region?.mark(known);
      run.owners.set(known.canonicalUrl, known);
      debug.sample("language", { url: item.canonicalUrl, title: item.title, lang: expected.lang, page: "not read" });
      return { item: known };
    }
    let meta: PageMetadata | null = null;
    let finalUrl = item.canonicalUrl;
    let gone = false;
    try {
      const page = await this.stages.enricher.enrich(item.canonicalUrl);
      meta = page.meta;
      finalUrl = page.finalUrl;
    } catch (err) {
      if (err instanceof EnrichError) {
        finalUrl = err.finalUrl ?? finalUrl;
        gone = err.status === 404 || err.status === 410;
      }
      log.warn("enrich failed; keeping what the post says", { url: item.canonicalUrl, err: String(err) });
      // Without its page nothing vouches for what a stranger linked to.
      if (item.viaTag) return this.prune(item, "unconfirmed-stranger");
    }
    // Only now is it known whose story it is: what was held back about its source while gathering.
    if (c.shortened && !hostMatches(finalUrl, getConfig().url.shortenerHosts)) {
      const there = canonicalUrl(finalUrl);
      const isNew = !run.knownUrls.has(there) && !run.owners.has(there);
      c.statuses.forEach((status, i) => run.book.landed(status, there, isNew && i === 0));
    }
    // Where the link ends, or what the page is made with, may show what the post didn't.
    const noNews = noNewsKind(finalUrl) ?? (meta && item.kind === "article" ? noNewsPage(meta) : null);
    const isNoArticle = meta !== null && item.kind === "article" && meta.contentKind === null;
    // What a site publishes besides articles says something about the site, too.
    if (meta && !item.viaTag) run.book.read(c.shortened ? finalUrl : item.canonicalUrl, noNews !== null || isNoArticle ? "page" : claimOf(meta));
    if (noNews !== null) return this.prune(item, noNews);

    await breath(); // pages arrive several at a time, and each has been taken apart already
    if (meta) debug.sample("meta", { url: item.canonicalUrl, ...meta });

    if (isNoArticle) return this.prune(item, "not-article");
    // A card may outlive its page: the link would lead nowhere.
    if (gone) return this.prune(item, "gone");
    if (c.linkOnly) {
      if (!meta && !linkOnlyPresentable(c, finalUrl)) return this.prune(item, "unconfirmed-link");
      if (meta && !meta.title?.trim() && !statusTitle(c)) return this.prune(item, "no-title");
    }
    // Shortened although it has a card: a server that didn't follow the link names no outlet either.
    if (c.linkOnly || c.shortened) {
      // The post's own link was public (`articleLink`); where it leads need not be.
      if (!isPublicUrl(finalUrl)) return this.prune(item, "private-address");
      const settled = await this.settleUrl(c, canonicalUrl(finalUrl), meta !== null, run);
      if (settled) return settled;
    }

    const said = declared(meta, card);
    const leftOut = this.isLeftOut({ ...item, ...said, kind: meta?.contentKind ?? item.kind }, run);
    const rawTags = [...new Set([...hashtags, ...(meta?.tags ?? [])])];
    const told = { title: meta?.title?.trim() || item.title, description: meta?.description?.trim() || item.description };
    const words = { ...told, ...spoken(languageOf(c, { ...told, canonicalUrl: finalUrl }, meta)) };
    // Without the page there is nothing to count: hashtags and the post's words alone aren't recorded.
    const topics = meta
      ? await this.topicsOf(c, words, rawTags, { outlet: item.outletDomain, language: meta.language ?? null }, finalUrl, run, leftOut)
      : this.stages.tagger.normalize(hashtags, { outlet: item.outletDomain }, taggedText(words, finalUrl));

    // The page may know a better (or the only) playable source: its own mp4,
    // og:video, twitter:player or JSON-LD embedUrl.
    const video = meta
      ? (resolveVideo({
          pageUrl: item.canonicalUrl,
          card: c.card,
          attachments,
          page: meta.video ?? null,
          outlet: item.outletDomain,
        }) ?? item.video)
      : item.video;
    if (meta?.video || (meta && video)) {
      debug.sample("video", { url: item.canonicalUrl, stage: "page", page: meta.video, video });
    }

    const kind = meta?.contentKind ?? item.kind;
    // A video keeps the picture its instance already serves over the host's own.
    const image = kind === "video" ? (item.imageUrl ?? meta?.imageUrl) : (meta?.imageUrl ?? item.imageUrl);
    // `item` may have gained sharers or a card since the task started: read it last.
    const enriched: NewsItem = {
      ...item,
      ...words,
      ...said,
      kind,
      imageUrl: image ?? video?.poster ?? null,
      tags: rawTags,
      topics,
    };
    if (video) enriched.video = video;
    if (c.card || c.linkOnly) {
      const name = outletNameOf(enriched.outletDomain, { page: meta?.siteNames ?? [], card: c.card?.providerName, accounts: accountsOf(c.statuses) });
      if (name) enriched.outletName = name;
      else delete enriched.outletName;
    }
    classifyStory(enriched, { url: finalUrl, page: meta, postText, own: ownWords(c, meta, run.book) }, run.lists, this.stages.tagger.dictionary, run.book);
    run.region?.mark(enriched);
    run.owners.set(enriched.canonicalUrl, enriched);
    debug.sample("item", enriched);
    return { item: enriched };
  }

  /**
   * A link-only item's page was reached at `url`. If that is another website
   * than the link named (a shortener), the item takes the real address and
   * outlet — or, if that story is already here, hands over its posts and goes.
   * The same on the outlet's own site, where a post often has a short form of the
   * address (`taz.de/!6238508`) and a preview card the long one — but only for a
   * page that was read (`confirmed`) and still looks like one article, and not
   * when nothing but the query differs. Null when the item stays.
   */
  private async settleUrl(c: Candidate, url: string, confirmed: boolean, run: RunState): Promise<Enriched | null> {
    const { item } = c;
    const sameSite = domainOf(url) === item.outletDomain;
    if (url === item.canonicalUrl) return null;
    if (sameSite && !(confirmed && looksLikeArticleUrl(url) && pageOf(url) !== pageOf(item.canonicalUrl))) return null;
    if (run.blocked.has(domainOf(url))) return this.prune(item, "blocked-outlet");
    if (run.knownUrls.has(url)) {
      log.debug("shortened link leads to a story in the pool", { link: item.canonicalUrl, url });
      return { item: null, known: { url, statuses: c.statuses } };
    }
    const owner = run.owners.get(url);
    if (owner) {
      Object.assign(owner.sharers, item.sharers);
      if (item.sensitive && isBoostedOnly(owner)) owner.sensitive = true;
      run.dedup.merge(item.canonicalUrl, url);
      owner.engagement = run.dedup.engagementFor(url);
      return { item: null };
    }
    run.dedup.merge(item.canonicalUrl, url);
    run.owners.delete(item.canonicalUrl);
    run.owners.set(url, item);
    const was = { domain: item.outletDomain, url: item.canonicalUrl };
    item.canonicalUrl = url;
    item.outletDomain = domainOf(url);
    const { baselines, ranker } = this.stages;
    const snapshot = await baselines.record([{ ...this.baselineSample(item), was }], { insertNew: true });
    item.popularity = ranker.popularity(snapshot, item.outletDomain, reactionsOf(item));
    return null;
  }

  /**
   * A story's topics, counted — unless a followed hashtag brought it: the statistics
   * describe the user's own sources, and would otherwise feed on themselves. Nor is a
   * story counted that the page won't show, because of its language or its source
   * (`leftOut`): its topics would turn up among the interests, although nothing on the
   * page is ever about them.
   */
  private async topicsOf({ item, hashtags }: Candidate, words: StoryWords, rawTags: string[], context: TagContext, url: string, run: RunState, leftOut: boolean): Promise<TopicId[]> {
    const { tagger } = this.stages;
    const text = taggedText(words, url);
    const counts = !item.viaTag && !leftOut && !isOtherLanguage(words, run.languages);
    return counts ? tagger.tag(rawTags, context, hashtags, text) : tagger.normalize(rawTags, context, text);
  }

  private baselineSample(item: NewsItem): BaselineSample {
    return {
      domain: item.outletDomain,
      url: item.canonicalUrl,
      value: this.stages.ranker.logEngagement(reactionsOf(item)),
    };
  }

  /** Whether the page would leave the story out because of where it comes from, as far as is known now. */
  private isLeftOut(item: NewsItem, { gate }: RunState): boolean {
    return gate !== null && gate.problem(item) !== null;
  }

  private prune(item: NewsItem, reason: string): Enriched {
    log.info("pruned", { url: item.canonicalUrl, reason });
    debug.sample("pruned", { url: item.canonicalUrl, title: item.title, reason });
    return { item: null };
  }
}

/** What the user will read of a story, and in which language that is. */
type StoryWords = Pick<NewsItem, "title" | "description" | "lang">;

/** What the tagger may read topics out of, if the tags name none. */
function taggedText({ title, description, lang }: StoryWords, url: string): TaggedText {
  return { url, title, teaser: description, language: lang ?? null };
}

/** The language of a story by all that is known: of its post, its card and, once it was read, its page. */
function languageOf(c: Candidate, { title, description, canonicalUrl }: Pick<NewsItem, "title" | "description" | "canonicalUrl">, meta: PageMetadata | null = null): StoryLanguage {
  return languageOfStory({
    title,
    description,
    url: canonicalUrl,
    page: meta?.languages ?? [],
    card: c.card?.language ?? null,
    status: c.postLanguage,
    post: c.postText,
  });
}

function spoken({ lang }: StoryLanguage): { lang?: string } {
  return lang === null ? {} : { lang };
}

/**
 * Whether the page needn't be read, because the story is in another language than the
 * user wants and there is no doubt about it: the card gives headline and teaser, their
 * words settle it, and neither the card nor the address names a wanted language.
 */
function isForeign(c: Candidate, { lang, sure }: StoryLanguage, allowed: ReadonlySet<string> | null): boolean {
  if (allowed === null || !sure || lang === null || allowed.has(lang)) return false;
  if (!c.card?.title.trim() || c.linkOnly || c.shortened) return false;
  return ![languageCode(c.card.language), languageOfUrl(c.item.canonicalUrl)].some((l) => l !== null && allowed.has(l));
}

/** What the page declares about itself, and since when it is there — or, unread, what the user's server had noted on the card. */
function declared(meta: PageMetadata | null, card: PreviewCard | null): Pick<NewsItem, "claim" | "publishedAt"> {
  const claim = meta ? claimOf(meta) : cardClaim(card);
  const publishedAt = meta?.publishedAt ?? declaredTime(card?.publishedAt);
  return { ...(claim ? { claim } : {}), ...(publishedAt ? { publishedAt } : {}) };
}

/** Who posted a story, by the names they go by. */
const accountsOf = (statuses: readonly MastodonStatus[]): string[] => statuses.map((s) => s.account.displayName);

/** What the site itself says of its page: the page, else its card. The headline a post gave it only if the site's own account wrote that; what it adds is about more than the page. */
function ownWords({ item, card, statuses }: Candidate, page: PageMetadata | null, book: SourceBook): OwnWords {
  const isVoice = statuses.some((s) => book.voiceOf(s.account.acct) === siteOf(item.outletDomain));
  return {
    title: page?.title?.trim() || card?.title.trim() || (isVoice ? item.title : ""),
    teaser: page?.description?.trim() || card?.description.trim() || "",
  };
}

/** An address without its query. */
function pageOf(url: string): string {
  return url.split("?", 1)[0]!;
}

/** The headline a link post's own text gave ("" when none; the item then shows the domain). */
function statusTitle({ item }: Candidate): string {
  return item.title === domainOf(item.canonicalUrl) ? "" : item.title;
}

/**
 * The minimum for showing a link post whose page couldn't be read: its text has
 * a headline, its address looks like one article's, and we know whose site it
 * is (an unopened short link doesn't say).
 */
function linkOnlyPresentable(c: Candidate, finalUrl: string): boolean {
  return (
    statusTitle(c) !== "" &&
    looksLikeArticleUrl(finalUrl) &&
    !hostMatches(finalUrl, getConfig().url.shortenerHosts)
  );
}

/**
 * How much engagement this run's items carry — the reading the popularity
 * caveat in docs/SCORING.md is about: a small home server sees few of the
 * favourites and boosts a large one sees, often mostly zeros.
 */
function sampleEngagement(items: NewsItem[]): void {
  if (!isDebugEnabled() || items.length === 0) return;
  const values = items.map((i) => i.engagement.favourites + i.engagement.reblogs).sort((a, b) => a - b);
  const share = (n: number): number => Math.round((values.filter((v) => v <= n).length / values.length) * 100);
  debug.sample("engagement", {
    items: values.length,
    zeroPercent: share(0),
    atMostOnePercent: share(1),
    median: values[Math.floor(values.length / 2)],
    max: values.at(-1),
    distinctPopularity: new Set(items.map((i) => i.popularity.toFixed(3))).size,
  });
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
