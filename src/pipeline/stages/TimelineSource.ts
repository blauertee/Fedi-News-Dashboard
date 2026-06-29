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
 */
export class TimelineSource {
  constructor(
    private readonly api: MastodonApi,
    private readonly source: FeedSource,
    private readonly minWindowMs: number,
  ) {}

  async *fetch(sinceId?: string): AsyncGenerator<MastodonStatus> {
    let maxId: string | undefined;
    let newestMs: number | undefined;
    let total = 0;

    const maxPages = getConfig().pipeline.timelineSource.maxPages;
    for (let page = 0; page < maxPages; page++) {
      const statuses = await this.api.timeline(this.source, { sinceId, maxId });
      if (statuses.length === 0) break;

      for (const status of statuses) {
        yield status.reblog ? await this.api.resolveAnnounce(status) : status;
      }
      total += statuses.length;

      newestMs ??= Date.parse(statuses[0]!.createdAt);
      const oldest = statuses[statuses.length - 1]!;
      const spanMs = newestMs - Date.parse(oldest.createdAt);
      maxId = oldest.id;

      if (spanMs >= this.minWindowMs) {
        log.info("time window covered", { pages: page + 1, total, spanMs });
        return;
      }
    }
    log.info("backfill stopped (page cap or end of feed)", { total });
  }
}
