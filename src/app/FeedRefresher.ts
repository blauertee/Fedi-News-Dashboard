import type { Platform } from "./Bootstrap.js";
import type { SettingsStore } from "./SettingsStore.js";
import type { TopicStore } from "../topics/TopicStore.js";
import type { NewsItem, MastodonStatus } from "../domain/models.js";
import { MastodonApi } from "../mastodon/MastodonApi.js";
import { Pipeline, type PipelineEvent } from "../pipeline/Pipeline.js";
import { TimelineSource } from "../pipeline/stages/TimelineSource.js";
import { Deduplicator } from "../pipeline/stages/Deduplicator.js";
import { ContentFilter } from "../pipeline/stages/ContentFilter.js";
import { MetadataEnricher } from "../pipeline/stages/MetadataEnricher.js";
import { TopicTagger } from "../pipeline/stages/TopicTagger.js";
import { Ranker } from "../pipeline/stages/Ranker.js";
import { TagNormalizer } from "../topics/TagNormalizer.js";
import { CooccurrenceStore } from "../topics/CooccurrenceStore.js";
import { TopicHierarchy } from "../topics/TopicHierarchy.js";
import { WikipediaLookup } from "../topics/WikipediaLookup.js";
import { TopicScorer } from "../topics/TopicScorer.js";
import { OutletBaselineStore } from "../pipeline/OutletBaselineStore.js";
import { BlockedOutletStore } from "./BlockedOutletStore.js";
import { loadOutletLists } from "./OutletListStore.js";
import { StoryLanguageStore } from "./StoryLanguageStore.js";
import { openRegionMarker } from "../region/RegionService.js";
import { SourceBook } from "../sources/SourceBook.js";
import { loadStoryGate } from "./loadStoryGate.js";
import { WallCacheStore, type TimelineCursor, type OlderCursor } from "./WallCacheStore.js";
import { PendingCardStore } from "./PendingCardStore.js";
import { TagGate } from "../hashtags/TagGate.js";
import { BoostLog } from "../explain/BoostLog.js";
import type { RequestBudget } from "./RequestBudget.js";
import type { FeedSource } from "../mastodon/MastodonApi.js";
import { isFollowed, sharerStats } from "../pipeline/sharers.js";
import { isGone, isRateLimited } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { debug } from "../util/debug.js";

const log = createLogger("refresh");

/**
 * Builds and runs the pipeline. Deliberately **DOM-free**: it produces and ranks
 * `NewsItem`s and nothing more, so the same unit can drive both the dev-page
 * refresh loop and the Firefox extension's background refresh (an `alarms` tick
 * running `runRefreshCycle` on a `NewsPool`, saving the pool for the
 * next new tab to paint). The view layer (Dashboard) consumes what this returns.
 *
 * Around each run it keeps two small pieces of CACHE state:
 *
 *  - the **delta cursor** — the newest timeline id of the last *complete* fetch
 *    of the current feed source; a delta run asks only for statuses newer than
 *    it (`since_id`). No cursor (first run, source changed, cold pool) means a
 *    full time-window fetch; a partial fetch never advances it, and a new one
 *    is only persisted by `commitCursor()`, after the pool is saved.
 *  - **pending cards** — link posts that arrived before their preview card. A
 *    budgeted run re-fetches the due ones first and feeds those that now have a
 *    card — or won't get one — into the pipeline (`RunOptions.recheck`).
 *  - the **older cursor** — how far back the pool reaches: the oldest raw
 *    timeline id covered so far, when it was posted, and whether the timeline
 *    has nothing older. A delta that stopped above its `since_id` (a night's
 *    worth of posts) adds the skipped stretch as the cursor's `gap`, which is
 *    filled first. Staged and committed together with the delta cursor.
 *
 * **Recent first, then the pool.** A cold load and a delta fetch only the last
 * `pipeline.timelineSource.recentWindowMs`, so there is something to read at
 * once. `backfill` then pages backwards from the older cursor until the pool
 * covers the whole time span (`feed.MIN_TIME_WINDOW_MS`); `fillPool`
 * (`RefreshCycle.ts`) drives it in small, separately saved steps. "Load older"
 * (`loadOlder`) continues from the same cursor beyond that span.
 *
 * A run abandoned at its deadline keeps running for a while; only the latest
 * run may stage cursors, so it can't slip its own under a newer run's commit.
 */
export class FeedRefresher {
  constructor(
    private readonly platform: Platform,
    private readonly settings: SettingsStore,
    private readonly topicStore: TopicStore,
    private readonly instance: string,
  ) {
    this.cursors = new WallCacheStore(platform.storage);
    this.pending = new PendingCardStore(platform.storage);
  }

  private readonly cursors: WallCacheStore;
  private readonly pending: PendingCardStore;
  /** The cursor the last `stream` earned, awaiting `commitCursor`. */
  private staged: TimelineCursor | null = null;
  /** The older cursor the last full fetch / `loadOlder` earned, awaiting `commitCursor`. */
  private stagedOlder: OlderCursor | null = null;
  /** Counts `stream`/`loadOlder` runs; only the latest may stage a cursor. */
  private runs = 0;

  /** A fresh pipeline (stages rebuilt per run; persistent stores reload state). */
  buildPipeline(source: TimelineSource = this.buildSource()): Pipeline {
    const cooccurrence = new CooccurrenceStore(this.platform.storage, Date.now, { forOneRun: true });
    const hierarchy = new TopicHierarchy(this.topicStore, cooccurrence, getConfig().topics);
    return new Pipeline({
      source,
      dedup: new Deduplicator(),
      filter: new ContentFilter(),
      enricher: new MetadataEnricher(this.platform.net),
      tagger: new TopicTagger(new TagNormalizer(this.platform.storage), cooccurrence),
      lookup: new WikipediaLookup(this.platform.net, this.platform.storage),
      ranker: new Ranker(getConfig().ranking),
      baselines: new OutletBaselineStore(this.platform.storage),
      hierarchy,
      topicScorer: new TopicScorer(hierarchy, cooccurrence),
      blockedOutlets: new BlockedOutletStore(this.platform.storage),
      outletLists: () => loadOutletLists(this.platform.storage),
      storyLanguages: () => new StoryLanguageStore(this.platform.storage).load(),
      sources: () => SourceBook.open(this.platform.storage),
      region: (dictionary) => openRegionMarker(this.platform.storage, () => dictionary),
      gate: (book) => loadStoryGate(this.platform.storage, book),
    });
  }

  /**
   * Run the pipeline and stream its events, keeping the delta cursor and the
   * pending-card list up to date around it. `delta: false` ignores the delta
   * cursor (the cold load); a `budget` enables pending-card re-checks, charged
   * to it (capped by `refresh.pendingCards.maxPerTick`). `pool` lets posts with
   * shortened links be recognised (`RunOptions.knownStatuses`).
   */
  async *stream(
    opts: { knownUrls?: Set<string>; pool?: NewsItem[]; delta?: boolean; budget?: RequestBudget } = {},
  ): AsyncGenerator<PipelineEvent> {
    const run = this.beginRun();
    const sourceKey = feedSourceKey(this.settings.feedSource);
    const sinceId = opts.delta ? await this.cursors.loadCursor(sourceKey) : null;
    const recheck = opts.budget
      ? await this.recheckPending(opts.budget)
      : { statuses: [], retried: [], resolved: [], final: [] };
    const cardsGivenUp = new Set([...(await this.pending.givenUp()), ...recheck.final]);

    const source = this.buildSource();
    const added: { id: string; postedAt: number }[] = [];
    for await (const event of this.buildPipeline(source).run({
      ...(sinceId ? { sinceId } : {}),
      ...(opts.knownUrls ? { knownUrls: opts.knownUrls } : {}),
      ...(opts.pool ? { knownStatuses: statusIndex(opts.pool) } : {}),
      cardsGivenUp,
      recheck: recheck.statuses,
    })) {
      if (event.type === "pendingCard") {
        const postedAt = Date.parse(event.status.createdAt);
        added.push({ id: event.status.id, postedAt: Number.isFinite(postedAt) ? postedAt : Date.now() });
      }
      yield event;
    }

    await this.pending.update({ added, retried: recheck.retried, resolved: recheck.resolved });
    // Advance the cursor only past a complete fetch: after a partial one the
    // missing pages would otherwise never be fetched. It is staged, not saved:
    // the caller commits it once the resulting pool is persisted, so a crash in
    // between re-fetches the delta instead of losing its items.
    const older = await this.olderCursorAfter(source, sourceKey, sinceId);
    if (run === this.runs) {
      this.staged =
        source.newestId && !source.partial ? { source: sourceKey, sinceId: source.newestId } : null;
      this.stagedOlder = older;
    }
    const summary = {
      stage: "timeline",
      delta: !!sinceId,
      partial: source.partial,
      pendingAdded: added.length,
      recheckRequests: recheck.retried.length + recheck.resolved.length,
      recheckAdmitted: recheck.statuses.length,
    };
    log.info("timeline run complete", summary);
    debug.sample("refresh", summary);
  }

  /** A new run starts: whatever an earlier one staged or still stages is void. */
  private beginRun(): number {
    this.staged = null;
    this.stagedOlder = null;
    return ++this.runs;
  }

  /**
   * The older cursor a `stream` run earned, or null to leave the stored one: a
   * fetch without `sinceId` says where paging backwards starts; a delta that
   * stopped above `sinceId` leaves a gap to fill (joined with an unfilled one).
   */
  private async olderCursorAfter(
    source: TimelineSource,
    sourceKey: string,
    sinceId: string | null,
  ): Promise<OlderCursor | null> {
    if (!source.oldestId) return null;
    const oldestAt = source.oldestAt ?? 0;
    if (!sinceId) {
      // Normally the start of coverage. But a pool without news (nobody followed
      // posts any) has no delta cursor to go by either, and what was already
      // searched further back needn't be searched again on every refresh.
      const before = await this.cursors.loadOlderCursor(sourceKey);
      const seen = await this.cursors.lastSeenId(sourceKey);
      if (before && seen && before.oldestAt > 0 && before.oldestAt < oldestAt) {
        if (compareIds(source.oldestId, seen) <= 0) return null; // joins up with it
        return { ...before, gap: { maxId: source.oldestId, oldestAt, sinceId: before.gap?.sinceId ?? seen } };
      }
      return { source: sourceKey, maxId: source.oldestId, oldestAt, exhausted: source.endReached };
    }
    // A partial delta isn't committed: the next one starts from `sinceId` again.
    if (source.partial || !source.gapLeft) return null;
    const stored = await this.cursors.loadOlderCursor(sourceKey);
    return {
      source: sourceKey,
      maxId: stored?.maxId ?? sinceId,
      oldestAt: stored?.oldestAt ?? 0,
      exhausted: stored?.exhausted ?? false,
      gap: { maxId: source.oldestId, oldestAt, sinceId: stored?.gap?.sinceId ?? sinceId },
    };
  }

  /**
   * Run a delta refresh. Returns the **new** ranked items (URLs not yet on the
   * pool) plus the statuses fetched for **known** URLs, grouped by URL — handed
   * to the `StatsUpdater` so it can refresh existing stories from this same fetch
   * without a second timeline request. New URLs are folded into the baseline
   * once; known URLs are never re-folded.
   */
  async refresh(
    knownUrls: Set<string> = new Set(),
    budget?: RequestBudget,
    onProgress?: (done: number, total: number) => void,
    pool: NewsItem[] = [],
    onItem?: (item: NewsItem) => void,
  ): Promise<{ newItems: NewsItem[]; knownStatuses: Map<string, MastodonStatus[]> }> {
    const newItems: NewsItem[] = [];
    const knownStatuses = new Map<string, MastodonStatus[]>();
    let total = 0;
    let done = 0;
    for await (const event of this.stream({ knownUrls, pool, delta: true, ...(budget ? { budget } : {}) })) {
      if (event.type === "total") {
        total = event.count;
        onProgress?.(done, total);
      } else if (event.type === "settled") {
        onProgress?.(++done, total);
        if (event.item) {
          newItems.push(event.item);
          onItem?.(event.item);
        }
      } else if (event.type === "known") {
        (knownStatuses.get(event.url) ?? knownStatuses.set(event.url, []).get(event.url)!).push(
          event.status,
        );
      }
    }
    log.info("refresh complete", {
      known: knownUrls.size,
      new: newItems.length,
      knownStatuses: knownStatuses.size,
    });
    return { newItems, knownStatuses };
  }

  /**
   * Persist the delta cursor earned by the last `stream`/`refresh` — call after
   * the pool built from it has been saved. No-op if that run earned none.
   */
  async commitCursor(): Promise<void> {
    const cursor = this.staged;
    const older = this.stagedOlder;
    this.staged = null;
    this.stagedOlder = null;
    if (cursor) await this.cursors.saveCursor(cursor);
    if (older) await this.cursors.saveOlderCursor(older);
  }

  /** Persist only the older cursor `loadOlder` earned (the delta cursor is left alone). */
  async commitOlderCursor(): Promise<void> {
    const older = this.stagedOlder;
    this.stagedOlder = null;
    if (older) await this.cursors.saveOlderCursor(older);
  }

  /** Whether "Load older" already knows the current feed has nothing older. */
  async olderExhausted(): Promise<boolean> {
    const cursor = await this.cursors.loadOlderCursor(feedSourceKey(this.settings.feedSource));
    return (cursor?.exhausted ?? false) && !cursor?.gap;
  }

  /**
   * "Load older": page backwards (`max_id`) below the oldest status the pool has
   * covered — at most `pipeline.timelineSource.olderPagesPerClick` pages — and
   * run what comes back through the same pipeline. Returns the items new to the
   * pool (marked `backfilledAt`) and whether the timeline has nothing older.
   * The cursor is staged; `commitOlderCursor()` persists it once the pool is saved.
   *
   * Without a stored cursor (e.g. the pool predates it) paging starts below the
   * oldest sharer status id in the pool. A gap a refresh left is filled first,
   * down to where the pool was covered before. An exhausted cursor makes no request.
   */
  async loadOlder(pool: NewsItem[]): Promise<{ newItems: NewsItem[]; exhausted: boolean }> {
    const { newItems, exhausted } = await this.pageBackwards(pool, new Set(pool.map((i) => i.canonicalUrl)), {
      maxPages: getConfig().pipeline.timelineSource.olderPagesPerClick,
    });
    const now = Date.now();
    return { newItems: newItems.map((i) => ({ ...i, backfilledAt: now })), exhausted };
  }

  /**
   * Whether the pool doesn't reach back over the whole time span yet — after a
   * cold load, or when more was posted since the last refresh than a refresh
   * fetches at once. An unknown end (a cursor from elsewhere) counts as covered.
   * Asked between a fetch and `commitCursor`, it answers for that fetch.
   */
  async needsBackfill(now = Date.now()): Promise<boolean> {
    const cursor = this.stagedOlder ?? (await this.cursors.loadOlderCursor(feedSourceKey(this.settings.feedSource)));
    if (!cursor) return false;
    const horizon = now - this.poolSpanMs();
    if (cursor.gap && cursor.gap.oldestAt > horizon) return true;
    return !cursor.exhausted && cursor.oldestAt > horizon;
  }

  /**
   * One step of filling the pool: up to `maxPages` timeline pages backwards from
   * where the pool's coverage ends, not beyond the time span. Unlike "Load
   * older" results these are ordinary items — they belong to the span the pool
   * is meant to show. The cursor is staged (`commitOlderCursor`).
   */
  async backfill(
    pool: NewsItem[],
    knownUrls: Set<string>,
    maxPages: number,
    now = Date.now(),
  ): Promise<{ newItems: NewsItem[]; pages: number }> {
    const { newItems, pages } = await this.pageBackwards(pool, knownUrls, {
      maxPages,
      untilMs: now - this.poolSpanMs(),
    });
    return { newItems, pages };
  }

  /** The span the pool should cover; never more than items are kept for. */
  private poolSpanMs(): number {
    return Math.min(this.settings.feedKnobs.MIN_TIME_WINDOW_MS, getConfig().cache.maxItemAgeMs);
  }

  /** Page backwards from the older cursor (its gap first) through the pipeline; stages the moved cursor. */
  private async pageBackwards(
    pool: NewsItem[],
    knownUrls: Set<string>,
    limit: { maxPages: number; untilMs?: number },
  ): Promise<{ newItems: NewsItem[]; exhausted: boolean; pages: number }> {
    const run = this.beginRun();
    const sourceKey = feedSourceKey(this.settings.feedSource);
    const cursor = await this.cursors.loadOlderCursor(sourceKey);
    const gap = cursor?.gap;
    if (cursor?.exhausted && !gap) return { newItems: [], exhausted: true, pages: 0 };
    const maxId = gap?.maxId ?? cursor?.maxId ?? oldestSharerId(pool);
    if (!maxId) return { newItems: [], exhausted: true, pages: 0 };

    const source = this.buildSource({ maxId, ...limit });
    const newItems: NewsItem[] = [];
    const postponed: { id: string; postedAt: number }[] = [];
    for await (const event of this.buildPipeline(source).run({
      knownUrls,
      knownStatuses: statusIndex(pool),
      ...(gap ? { sinceId: gap.sinceId } : {}),
    })) {
      if (event.type === "settled" && event.item) newItems.push(event.item);
      else if (event.type === "known") noteFollowed(pool, newItems, event);
      else if (event.type === "pendingCard") {
        postponed.push({ id: event.status.id, postedAt: Date.parse(event.status.createdAt) });
      }
    }
    if (postponed.length > 0) await this.pending.update({ added: postponed });
    // A page after the first failing keeps what was fetched and continues
    // from there next time; nothing fetched means the cursor stays put.
    const reached = { maxId: source.oldestId ?? maxId, oldestAt: source.oldestAt ?? gap?.oldestAt ?? cursor?.oldestAt ?? 0 };
    let next: OlderCursor;
    if (cursor && gap) {
      const { gap: _filled, ...below } = cursor;
      next = source.gapLeft ? { ...below, gap: { ...reached, sinceId: gap.sinceId } } : below;
    } else {
      next = { source: sourceKey, ...reached, exhausted: source.endReached && !source.partial };
    }
    const exhausted = next.exhausted && !next.gap;
    if (run === this.runs) this.stagedOlder = next;
    const summary = {
      stage: limit.untilMs === undefined ? "older" : "backfill",
      maxId,
      pages: source.pagesFetched,
      newItems: newItems.length,
      exhausted,
      partial: source.partial,
    };
    log.info("paged backwards", summary);
    debug.sample("refresh", summary);
    return { newItems, exhausted, pages: source.pagesFetched };
  }

  private buildSource(older?: { maxId: string; maxPages: number; untilMs?: number }): TimelineSource {
    const span = this.settings.feedKnobs.MIN_TIME_WINDOW_MS;
    const api = new MastodonApi(this.platform.net, this.instance);
    return new TimelineSource(
      api,
      this.settings.feedSource,
      Math.min(span, getConfig().pipeline.timelineSource.recentWindowMs),
      older,
      new BoostLog(this.platform.storage).watch(new TagGate(api, this.platform.storage)),
    );
  }

  /**
   * Re-fetch the due pending-card posts (oldest first, at most
   * `refresh.pendingCards.maxPerTick`, charged to `budget`). Posts that now
   * have a card are returned for the pipeline — as are those still without one
   * on their last look (`final`), to be judged by their link; deleted ones are
   * resolved; the rest count an attempt. A rate limit stops the re-checks (and
   * the budget).
   */
  private async recheckPending(
    budget: RequestBudget,
  ): Promise<{ statuses: MastodonStatus[]; retried: string[]; resolved: string[]; final: string[] }> {
    const statuses: MastodonStatus[] = [];
    const retried: string[] = [];
    const resolved: string[] = [];
    const final: string[] = [];
    const due = await this.pending.due();
    if (due.length === 0) return { statuses, retried, resolved, final };
    const { maxPerTick, maxAttempts } = getConfig().refresh.pendingCards;
    const n = budget.take(Math.min(due.length, maxPerTick));
    const api = new MastodonApi(this.platform.net, this.instance);
    let limited = false;
    await Promise.all(
      due.slice(0, n).map(async (entry) => {
        const { id } = entry;
        try {
          const status = await api.status(id);
          if (status.card) {
            statuses.push(status);
            resolved.push(id);
          } else {
            const last = this.pending.lastLook(entry);
            if (last) {
              statuses.push(status);
              final.push(id);
            }
            // Out of attempts it stays as a tombstone; merely too old it is done with.
            (last && entry.attempts + 1 < maxAttempts ? resolved : retried).push(id);
          }
        } catch (err) {
          if (isRateLimited(err)) {
            if (!limited) budget.exhaust();
            limited = true;
          } else if (isGone(err)) {
            resolved.push(id);
          } else {
            retried.push(id);
          }
        }
      }),
    );
    return { statuses, retried, resolved, final };
  }
}

/**
 * Further back, a followed account turns out to have posted a story itself that a later
 * boost had brought already: it is no merely boosted one, then. (A refresh leaves this to
 * the `StatsUpdater`; nobody hands it what filling the pool finds.)
 */
function noteFollowed(pool: NewsItem[], newItems: NewsItem[], { url, status }: Extract<PipelineEvent, { type: "known" }>): void {
  if (!isFollowed(status)) return;
  const item = pool.find((i) => i.canonicalUrl === url) ?? newItems.find((i) => i.canonicalUrl === url);
  if (!item || item.sharers[status.id]?.followed) return;
  const isCounted = status.id in item.sharers;
  item.sharers = { ...item.sharers, [status.id]: sharerStats(status, Date.now(), item.sharers[status.id]) };
  if (!isCounted) {
    const { favourites, reblogs } = item.engagement;
    item.engagement = { favourites: favourites + status.favouritesCount, reblogs: reblogs + status.reblogsCount };
  }
}

/** Which pool item each counted post belongs to: status id -> canonical URL. */
function statusIndex(items: NewsItem[]): Map<string, string> {
  return new Map(items.flatMap((i) => Object.keys(i.sharers).map((id) => [id, i.canonicalUrl] as const)));
}

/** The smallest (oldest) sharer status id in the pool — Mastodon ids are numeric strings. */
function oldestSharerId(items: NewsItem[]): string | null {
  let oldest: string | null = null;
  for (const item of items) {
    for (const id of Object.keys(item.sharers)) {
      if (!/^\d+$/.test(id)) continue;
      if (oldest === null || compareIds(id, oldest) < 0) oldest = id;
    }
  }
  return oldest;
}

/** Order of two numeric string ids, too long for a `number`. */
function compareIds(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** Stable identity of a feed source, for keying its delta cursor. */
export function feedSourceKey(source: FeedSource): string {
  return source.kind === "list" ? `list:${source.listId}` : "home";
}
