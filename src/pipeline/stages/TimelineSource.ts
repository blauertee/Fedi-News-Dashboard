import type { FeedSource, MastodonApi } from "../../mastodon/MastodonApi.js";
import type { MastodonStatus } from "../../domain/models.js";
import { getConfig } from "../../config/Config.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("timeline");

/** Checks a page of raw timeline entries before they go on (`hashtags/TagGate`). */
export interface TimelineGate {
  admit(entries: MastodonStatus[]): Promise<MastodonStatus[]>;
}

/**
 * Pipeline stage 1. Pulls Create + Announce statuses from the chosen feed
 * source and resolves boosts, so "articles boosted by actors" are included.
 * Pages backwards (`max_id`) until the loaded statuses span at least
 * `minWindowMs` of time, bounded by a hard page cap so an idle feed can't
 * backfill forever.
 *
 * **Deltas.** Given a `sinceId` (the newest status id seen by the last
 * successful refresh of this source), every page is bounded below by it, so a
 * refresh only transfers what is new: paging stops at the first short page
 * (the cursor was reached), the time window, or the page cap — whichever comes
 * first. After iteration, `newestId` is the id to persist as the next cursor.
 * If the window or the cap stopped it first (the browser was closed overnight),
 * `gapLeft` says that statuses between `sinceId` and `oldestId` weren't fetched;
 * advancing the cursor passes them by, so the caller keeps the stretch for
 * "Load older".
 *
 * **Partial results.** Only a failure on the *first* page fails the fetch. A
 * later page failing (timeout, 5xx, rate limit) ends paging with what was
 * already yielded and sets `partial`, so one flaky page doesn't throw away a
 * whole refresh. The caller should not advance the cursor past a partial fetch.
 *
 * **Older pages ("Load older").** Constructed with `older: { maxId, maxPages }`
 * it pages backwards from below `maxId` for at most `maxPages` pages, ignoring
 * the time window (down to `sinceId` when filling such a gap); `untilMs` stops
 * it earlier, once a page reaches back to that time. Every fetch records `oldestId` (where the next older page
 * starts) and `endReached` (an empty page with no `since_id` bound — the
 * timeline has nothing older; a merely short page doesn't prove it, since the
 * server may drop deleted statuses from a page).
 */
export class TimelineSource {
  private newest: string | undefined;
  private oldest: string | undefined;
  private oldestMs: number | undefined;
  private pages = 0;
  private wasPartial = false;
  private reachedEnd = false;
  private leftGap = false;

  constructor(
    private readonly api: MastodonApi,
    private readonly source: FeedSource,
    private readonly minWindowMs: number,
    private readonly older?: { maxId: string; maxPages: number; untilMs?: number },
    private readonly gate?: TimelineGate,
  ) {}

  /** Raw id of the newest timeline entry fetched by the last `fetch` (undefined if none). */
  get newestId(): string | undefined {
    return this.newest;
  }

  /** Whether the last `fetch` stopped early because a page after the first failed. */
  get partial(): boolean {
    return this.wasPartial;
  }

  /** Raw id of the oldest timeline entry the last `fetch` got (the next `max_id`). */
  get oldestId(): string | undefined {
    return this.oldest;
  }

  /** When that oldest entry was posted (epoch ms). */
  get oldestAt(): number | undefined {
    return this.oldestMs;
  }

  /** Timeline requests the last `fetch` got an answer to. */
  get pagesFetched(): number {
    return this.pages;
  }

  /** Whether the last `fetch` hit the bottom of the timeline (nothing older exists). */
  get endReached(): boolean {
    return this.reachedEnd;
  }

  /** Whether the last `fetch` stopped (window, page cap or failure) above its `sinceId`. */
  get gapLeft(): boolean {
    return this.leftGap;
  }

  async *fetch(sinceId?: string): AsyncGenerator<MastodonStatus> {
    let maxId: string | undefined = this.older?.maxId;
    let newestMs: number | undefined;
    let total = 0;
    this.newest = undefined;
    this.oldest = undefined;
    this.oldestMs = undefined;
    this.pages = 0;
    this.wasPartial = false;
    this.reachedEnd = false;
    this.leftGap = !!sinceId; // until the cursor is reached

    const maxPages = this.older?.maxPages ?? getConfig().pipeline.timelineSource.maxPages;
    const windowMs = this.older ? Infinity : this.minWindowMs;
    const pageLimit = getConfig().mastodon.timelinePageLimit;
    for (let page = 0; page < maxPages; page++) {
      let statuses: MastodonStatus[];
      try {
        statuses = await this.api.timeline(this.source, { sinceId, maxId });
      } catch (err) {
        if (page === 0) throw err;
        this.wasPartial = true;
        log.warn("timeline page failed; continuing with a partial result", {
          page: page + 1,
          total,
          err: String(err),
        });
        return;
      }
      this.pages++;
      if (statuses.length === 0) {
        this.leftGap = false;
        if (!sinceId) {
          this.reachedEnd = true;
          log.info("end of timeline reached", { pages: page + 1, total });
        }
        break;
      }
      // The raw entry id (a boost's own id, not the original's) is what
      // `since_id` compares against on the next refresh.
      this.newest ??= statuses[0]!.id;

      // Paging goes by the raw page; the gate only decides what goes on.
      for (const status of this.gate ? await this.gate.admit(statuses) : statuses) {
        yield status.reblog ? await this.api.resolveAnnounce(status) : status;
      }
      total += statuses.length;

      newestMs ??= Date.parse(statuses[0]!.createdAt);
      const oldest = statuses[statuses.length - 1]!;
      const oldestMs = Date.parse(oldest.createdAt);
      const spanMs = newestMs - oldestMs;
      maxId = oldest.id;
      this.oldest = oldest.id;
      this.oldestMs = oldestMs;

      if (spanMs >= windowMs) {
        log.info("time window covered", { pages: page + 1, total, spanMs, delta: !!sinceId });
        return;
      }
      if (this.older?.untilMs !== undefined && oldestMs <= this.older.untilMs) return;
      if (sinceId && statuses.length < pageLimit) {
        // A short page under a since_id bound means the cursor was reached —
        // asking for the next page would only return an empty one.
        this.leftGap = false;
        log.info("delta complete", { pages: page + 1, total });
        return;
      }
    }
    log.info("backfill stopped (page cap or end of feed)", { total, delta: !!sinceId });
  }
}
