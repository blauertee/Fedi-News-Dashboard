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
import { TopicScorer } from "../topics/TopicScorer.js";
import { OutletBaselineStore } from "../pipeline/OutletBaselineStore.js";
import { BlockedOutletStore } from "./BlockedOutletStore.js";
import { loadOutletLists } from "./OutletListStore.js";
import { WallCacheStore, type TimelineCursor, type OlderCursor } from "./WallCacheStore.js";
import { PendingCardStore } from "./PendingCardStore.js";
import type { RequestBudget } from "./RequestBudget.js";
import type { FeedSource } from "../mastodon/MastodonApi.js";
import { isGone, isRateLimited } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { debug } from "../util/debug.js";

const log = createLogger("refresh");

/**
 * Builds and runs the pipeline. Deliberately **DOM-free**: it produces and ranks
 * `NewsItem`s and nothing more, so the same unit can drive both the dev-page
 * refresh loop and the Firefox extension's background refresh (an `alarms` tick
 * running `runRefreshCycle` on a `HeadlessWall`, writing the wall cache for the
 * next new tab to paint). The view layer (Dashboard) consumes what this returns.
 *
 * Around each run it keeps two small pieces of CACHE state:
 *
 *  - the **delta cursor** — the newest timeline id of the last *complete* fetch
 *    of the current feed source; a delta run asks only for statuses newer than
 *    it (`since_id`). No cursor (first run, source changed, cold wall) means a
 *    full time-window fetch; a partial fetch never advances it, and a new one
 *    is only persisted by `commitCursor()`, after the wall is saved.
 *  - **pending cards** — link posts that arrived before their preview card. A
 *    budgeted run re-fetches the due ones first and feeds those that now have a
 *    card into the pipeline (`RunOptions.recheck`).
 *  - the **older cursor** — where "Load older" continues (`loadOlder`): the
 *    oldest raw timeline id a full-window fetch or a previous "Load older"
 *    covered, and whether the timeline has nothing older. A delta that stopped
 *    above its `since_id` (a night's worth of posts) adds the skipped stretch as
 *    the cursor's `gap`, which "Load older" fills first. Staged and committed
 *    together with the delta cursor.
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
    const cooccurrence = new CooccurrenceStore(this.platform.storage);
    const hierarchy = new TopicHierarchy(this.topicStore, cooccurrence, getConfig().topics);
    return new Pipeline({
      source,
      dedup: new Deduplicator(),
      filter: new ContentFilter(),
      enricher: new MetadataEnricher(this.platform.net),
      tagger: new TopicTagger(new TagNormalizer(), cooccurrence, this.topicStore),
      ranker: new Ranker(getConfig().ranking),
      baselines: new OutletBaselineStore(this.platform.storage),
      hierarchy,
      topicScorer: new TopicScorer(hierarchy, cooccurrence),
      blockedOutlets: new BlockedOutletStore(this.platform.storage),
      outletLists: () => loadOutletLists(this.platform.storage),
    });
  }

  /**
   * Run the pipeline and stream its events, keeping the delta cursor and the
   * pending-card list up to date around it. `delta: false` ignores the delta
   * cursor (the cold load); a `budget` enables pending-card re-checks, charged
   * to it (capped by `refresh.pendingCards.maxPerTick`). `wall` lets posts with
   * shortened links be recognised (`RunOptions.knownStatuses`).
   */
  async *stream(
    opts: { knownUrls?: Set<string>; wall?: NewsItem[]; delta?: boolean; budget?: RequestBudget } = {},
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
      ...(opts.wall ? { knownStatuses: statusIndex(opts.wall) } : {}),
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
    // the caller commits it once the resulting wall is persisted, so a crash in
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
   * full-window fetch says where "Load older" continues; a delta that stopped
   * above `sinceId` leaves a gap for it to fill (joined with an unfilled one).
   */
  private async olderCursorAfter(
    source: TimelineSource,
    sourceKey: string,
    sinceId: string | null,
  ): Promise<OlderCursor | null> {
    if (!source.oldestId) return null;
    if (!sinceId) return { source: sourceKey, maxId: source.oldestId, exhausted: source.endReached };
    // A partial delta isn't committed: the next one starts from `sinceId` again.
    if (source.partial || !source.gapLeft) return null;
    const stored = await this.cursors.loadOlderCursor(sourceKey);
    return {
      source: sourceKey,
      maxId: stored?.maxId ?? sinceId,
      exhausted: stored?.exhausted ?? false,
      gap: { maxId: source.oldestId, sinceId: stored?.gap?.sinceId ?? sinceId },
    };
  }

  /**
   * Run a delta refresh. Returns the **new** ranked items (URLs not yet on the
   * wall) plus the statuses fetched for **known** URLs, grouped by URL — handed
   * to the `StatsUpdater` so it can refresh existing tiles from this same fetch
   * without a second timeline request. New URLs are folded into the baseline
   * once; known URLs are never re-folded.
   */
  async refresh(
    knownUrls: Set<string> = new Set(),
    budget?: RequestBudget,
    onProgress?: (done: number, total: number) => void,
    wall: NewsItem[] = [],
  ): Promise<{ newItems: NewsItem[]; knownStatuses: Map<string, MastodonStatus[]> }> {
    const newItems: NewsItem[] = [];
    const knownStatuses = new Map<string, MastodonStatus[]>();
    let total = 0;
    let done = 0;
    for await (const event of this.stream({ knownUrls, wall, delta: true, ...(budget ? { budget } : {}) })) {
      if (event.type === "total") {
        total = event.count;
        onProgress?.(done, total);
      } else if (event.type === "settled") {
        onProgress?.(++done, total);
        if (event.item) newItems.push(event.item);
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
   * the wall built from it has been saved. No-op if that run earned none.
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
   * "Load older": page backwards (`max_id`) below the oldest status the wall has
   * covered — at most `pipeline.timelineSource.olderPagesPerClick` pages — and
   * run what comes back through the same pipeline. Returns the items new to the
   * wall (marked `backfilledAt`) and whether the timeline has nothing older.
   * The cursor is staged; `commitCursor()` persists it once the wall is saved.
   *
   * Without a stored cursor (e.g. the wall predates it) paging starts below the
   * oldest sharer status id on the wall. A gap a refresh left is filled first,
   * down to where the wall was covered before. An exhausted cursor makes no request.
   */
  async loadOlder(wall: NewsItem[]): Promise<{ newItems: NewsItem[]; exhausted: boolean }> {
    const run = this.beginRun();
    const sourceKey = feedSourceKey(this.settings.feedSource);
    const cursor = await this.cursors.loadOlderCursor(sourceKey);
    const gap = cursor?.gap;
    if (cursor?.exhausted && !gap) return { newItems: [], exhausted: true };
    const maxId = gap?.maxId ?? cursor?.maxId ?? oldestSharerId(wall);
    if (!maxId) return { newItems: [], exhausted: true };

    const source = this.buildSource({
      maxId,
      maxPages: getConfig().pipeline.timelineSource.olderPagesPerClick,
    });
    const knownUrls = new Set(wall.map((i) => i.canonicalUrl));
    const newItems: NewsItem[] = [];
    const now = Date.now();
    for await (const event of this.buildPipeline(source).run({
      knownUrls,
      ...(gap ? { sinceId: gap.sinceId } : {}),
    })) {
      if (event.type === "settled" && event.item) newItems.push({ ...event.item, backfilledAt: now });
    }
    // A page after the first failing keeps what was fetched and continues
    // from there next time; nothing fetched means the cursor stays put.
    let next: OlderCursor;
    if (cursor && gap) {
      const { gap: _filled, ...below } = cursor;
      next = source.gapLeft
        ? { ...below, gap: { maxId: source.oldestId ?? maxId, sinceId: gap.sinceId } }
        : below;
    } else {
      next = {
        source: sourceKey,
        maxId: source.oldestId ?? maxId,
        exhausted: source.endReached && !source.partial,
      };
    }
    const exhausted = next.exhausted && !next.gap;
    if (run === this.runs) this.stagedOlder = next;
    const summary = { stage: "older", maxId, newItems: newItems.length, exhausted, partial: source.partial };
    log.info("load older complete", summary);
    debug.sample("refresh", summary);
    return { newItems, exhausted };
  }

  private buildSource(older?: { maxId: string; maxPages: number }): TimelineSource {
    return new TimelineSource(
      new MastodonApi(this.platform.net, this.instance),
      this.settings.feedSource,
      this.settings.feedKnobs.MIN_TIME_WINDOW_MS,
      older,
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

/** Which wall item each counted post belongs to: status id -> canonical URL. */
function statusIndex(items: NewsItem[]): Map<string, string> {
  return new Map(items.flatMap((i) => Object.keys(i.sharers).map((id) => [id, i.canonicalUrl] as const)));
}

/** The smallest (oldest) sharer status id on the wall — Mastodon ids are numeric strings. */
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
