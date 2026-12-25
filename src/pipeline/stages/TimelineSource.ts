import type { FeedSource, MastodonApi } from "../../mastodon/MastodonApi.js";
import type { MastodonStatus } from "../../domain/models.js";
import { getConfig } from "../../config/Config.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("timeline");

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
 *
 * **Partial results.** Only a failure on the *first* page fails the fetch. A
 * later page failing (timeout, 5xx, rate limit) ends paging with what was
 * already yielded and sets `partial`, so one flaky page doesn't throw away a
 * whole refresh. The caller should not advance the cursor past a partial fetch.
 */
export class TimelineSource {
  private newest: string | undefined;
  private wasPartial = false;

  constructor(
    private readonly api: MastodonApi,
    private readonly source: FeedSource,
    private readonly minWindowMs: number,
  ) {}

  /** Raw id of the newest timeline entry fetched by the last `fetch` (undefined if none). */
  get newestId(): string | undefined {
    return this.newest;
  }

  /** Whether the last `fetch` stopped early because a page after the first failed. */
  get partial(): boolean {
    return this.wasPartial;
  }

  async *fetch(sinceId?: string): AsyncGenerator<MastodonStatus> {
    let maxId: string | undefined;
    let newestMs: number | undefined;
    let total = 0;
    this.newest = undefined;
    this.wasPartial = false;

    const maxPages = getConfig().pipeline.timelineSource.maxPages;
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
      if (statuses.length === 0) break;
      // The raw entry id (a boost's own id, not the original's) is what
      // `since_id` compares against on the next refresh.
      this.newest ??= statuses[0]!.id;

      for (const status of statuses) {
        yield status.reblog ? await this.api.resolveAnnounce(status) : status;
      }
      total += statuses.length;

      newestMs ??= Date.parse(statuses[0]!.createdAt);
      const oldest = statuses[statuses.length - 1]!;
      const spanMs = newestMs - Date.parse(oldest.createdAt);
      maxId = oldest.id;

      if (spanMs >= this.minWindowMs) {
        log.info("time window covered", { pages: page + 1, total, spanMs, delta: !!sinceId });
        return;
      }
      if (sinceId && statuses.length < pageLimit) {
        // A short page under a since_id bound means the cursor was reached —
        // asking for the next page would only return an empty one.
        log.info("delta complete", { pages: page + 1, total });
        return;
      }
    }
    log.info("backfill stopped (page cap or end of feed)", { total, delta: !!sinceId });
  }
}
